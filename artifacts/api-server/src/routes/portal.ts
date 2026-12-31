import { acquisitionSettings, processAcquisitionRewards } from "../lib/acquisitionRewards";
import { publicAppUrl } from "../lib/publicSite";
import { recordDocumentView } from "../lib/customerViewTracking";
import { displayedPortalAddress, tenantPortalHref } from "../lib/tenantPortalUrl";
import { createCustomerPushRouter } from "../lib/customerPush";
import { readEstimateDepositSettings, schedulePaymentConfigured } from "../lib/companyDepositRules";
import { estimatePaymentTerms } from "../lib/paymentPolicy";
import { acceptanceAmount, lineExtendedPrice } from "../lib/customLineItems";
import { paymentGuardedJobInsert } from "../lib/paymentPolicy";
import { invoiceBalance } from "../lib/customerCredit";
import { chemicalRecordsForInvoice } from "../lib/invoiceChemicalApplications";
import { invoiceCheckout } from "../lib/invoiceCheckout";
import { settleInvoiceCheckout } from "../lib/invoiceSettlement";
import { recordInvoiceBankEvent, recordInvoiceBankReturn } from "../lib/invoiceBankEvents";
import { invoicePaymentOptions } from "../lib/invoicePaymentOptions";
import { validCardChoice, authorizeSavedCard, CARD_AUTHORIZATION_VERSION } from "../lib/cardAuthorization";
import { portalAutopayLocals } from "./autopay";
import { cancelAutopay, recordConsent, wordingForTenant } from "../lib/autopayStore";
import { clientIp } from "../lib/autopayConsent";
import { activeHostedProcessor, processorAdapter } from "../lib/paymentProcessors/registry";
import { storedPhone } from "@workspace/phone-format";
import { mockCheckout } from "../lib/paymentProcessors/mock";
import { mockProcessorsEnabled } from "../lib/paymentProcessors/http";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, pool, customersTable, propertiesTable, jobsTable, invoicesTable, customerOtpSessionsTable, customerAlertsTable, mediaAttachmentsTable, tenantsTable, communicationsLogTable, customerPlansTable, usersTable, planCancelRequestsTable, estimatesTable, taskNotificationsTable, portalMessagesTable, internalTasksTable, chemicalApplicationsTable, activityLogTable, servicesTable } from "@workspace/db";
import { calendarDateInZone, parseOptionalCalendarDate, parseOptionalMonthDay, parseOptionalRemindDays, yearlyWindowForDate } from "../lib/waitlistDates";
import { invoiceMeasurementNote, measuredPropertiesForInvoice, measurementNote, usableMeasuredZones } from "../lib/customerMeasurements";
import { eq, and, gt, desc, lte, isNotNull, ne, sql, isNull, inArray, or } from "drizzle-orm";
import { objectStorageService } from "./storage";
import crypto from "crypto";
import { sendEmail, buildOtpEmailHtml, type EmailProviderConfig } from "../lib/emailProvider";
import { logger } from "../lib/logger";
import { syncInvoicePaymentToQBO } from "../lib/quickbooksSync";
import PDFDocument from "pdfkit";
import { getStripeClient } from "../lib/stripeClient";
import { platformPaymentMetadata } from "../lib/platformBillingPolicy";
import { cardFeeCents, cardFeeRule } from "../lib/cardFee";
import { allowedInvoiceMethods, readAchPolicy } from "../lib/achPolicy";
import { handlePlatformBillingEvent } from "../lib/platformBillingEvents";
import { recordPlatformPayment } from "../lib/platformPayouts";
import { resolveStaffSession } from "./auth";

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// Upload-intent registry
// Tracks objectPaths minted by /portal/storage/uploads/request-url so the
// subsequent /portal/property/:id/media POST can verify the caller is the
// same tenant that minted the URL. Entries expire after 15 minutes (matching
// the presigned upload URL TTL) and are consumed on first use.
// ---------------------------------------------------------------------------

interface UploadIntent {
  tenantId: number;
  expiresAt: number; // ms epoch
}

const uploadIntents = new Map<string, UploadIntent>();

function registerUploadIntent(objectPath: string, tenantId: number): void {
  uploadIntents.set(objectPath, { tenantId, expiresAt: Date.now() + 15 * 60 * 1000 });
  // Opportunistically sweep expired entries to prevent unbounded growth
  const now = Date.now();
  for (const [key, intent] of uploadIntents) {
    if (intent.expiresAt <= now) uploadIntents.delete(key);
  }
}

function consumeUploadIntent(objectPath: string, tenantId: number): boolean {
  const intent = uploadIntents.get(objectPath);
  if (!intent) return false;
  if (intent.expiresAt <= Date.now()) { uploadIntents.delete(objectPath); return false; }
  if (intent.tenantId !== tenantId) return false;
  uploadIntents.delete(objectPath); // one-time use
  return true;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function generateOtp(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

async function resolvePortalTenantSelector(req: Request): Promise<number | null> {
  const queryTenant = typeof req.query.tenant === "string"
    ? req.query.tenant
    : typeof req.query.tenantId === "string"
      ? req.query.tenantId
      : undefined;
  const rawHeader = req.headers["x-tenant-id"];
  const headerTenant = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const selector = queryTenant ?? headerTenant;
  if (!selector) return null;

  const numericTenantId = Number(selector);
  if (Number.isInteger(numericTenantId) && numericTenantId > 0) return numericTenantId;

  const [tenant] = await db
    .select({ id: tenantsTable.id })
    .from(tenantsTable)
    .where(eq(tenantsTable.slug, selector))
    .limit(1);
  return tenant?.id ?? null;
}

// Middleware that reads x-portal-token and attaches customer info to req
interface PortalLocals {
  portalCustomerId: number;
  portalTenantId: number;
}

async function requirePortalAuth(
  req: Request & { portalLocals?: PortalLocals },
  res: Response,
  next: NextFunction,
): Promise<void> {
  const raw = req.headers["x-portal-token"];
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (!token) {
    res.status(401).json({ error: "Missing portal token" });
    return;
  }
  const hashed = hashToken(token);
  const [session] = await db
    .select()
    .from(customerOtpSessionsTable)
    .where(
      and(
        eq(customerOtpSessionsTable.sessionToken, hashed),
        gt(customerOtpSessionsTable.expiresAt, new Date()),
      ),
    )
    .limit(1);

  if (!session) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }
  req.portalLocals = { portalCustomerId: session.customerId, portalTenantId: session.tenantId };
  next();
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// GET /portal/tenant-info  (public — resolves slug or tenantId to branding)
// ---------------------------------------------------------------------------
router.get("/portal/tenant-info", async (req, res): Promise<void> => {
  const slugParam = req.query.slug as string | undefined;
  const idParam = req.query.tenantId as string | undefined;

  let tenantRow: typeof tenantsTable.$inferSelect | undefined;

  if (slugParam) {
    [tenantRow] = await db.select().from(tenantsTable).where(eq(tenantsTable.slug, slugParam)).limit(1) as any;
  } else if (idParam) {
    const id = Number(idParam);
    if (Number.isInteger(id) && id > 0) {
      [tenantRow] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, id)).limit(1) as any;
    }
  } else if (req.headers["x-staff-session"] || req.headers.authorization) {
    const session = await resolveStaffSession(req);
    if (session) {
      const [activeUser] = await db.select({ id: usersTable.id }).from(usersTable).where(and(eq(usersTable.id, session.userId), eq(usersTable.tenantId, session.tenantId), eq(usersTable.isActive, true))).limit(1);
      if (activeUser) [tenantRow] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, session.tenantId)).limit(1);
    }
  } else if (req.headers["x-portal-token"]) {
    let authorized = false;
    await requirePortalAuth(req, res, () => { authorized = true; });
    if (!authorized) return;
    const tenantId = (req as Request & { portalLocals: PortalLocals }).portalLocals.portalTenantId;
    [tenantRow] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId)).limit(1);
  }

  if (!tenantRow) {
    res.status(404).json({ error: "Tenant not found" });
    return;
  }

  res.json({
    tenantId: tenantRow.id,
    slug: tenantRow.slug ?? null,
    name: tenantRow.name,
    logoUrl: tenantRow.logoUrl ?? null,
    customerReferralsEnabled: acquisitionSettings(tenantRow.acquisitionSettings).customerReferralsEnabled,
    portalShowMeasurements: tenantRow.portalShowMeasurements??true,
    customerMeasurementHover: tenantRow.customerMeasurementHover === "sqft" || tenantRow.customerMeasurementHover === "linear" ? tenantRow.customerMeasurementHover : "both",
  });
});

router.get("/portal/business/:slug",async(req,res):Promise<void>=>{
 const [tenant]=await db.select({id:tenantsTable.id,name:tenantsTable.name,slug:tenantsTable.slug,logoUrl:tenantsTable.logoUrl,portalUrl:tenantsTable.portalUrl})
  .from(tenantsTable).where(eq(tenantsTable.slug,String(req.params.slug))).limit(1);
 if(!tenant){res.status(404).json({error:"Business not found"});return;}
 res.json({tenantId:tenant.id,companyName:tenant.name,logoUrl:tenant.logoUrl,
  portalUrl:displayedPortalAddress(tenant, req)});
});
// POST /portal/auth/login  (email + last 4 digits of phone on file)
// ---------------------------------------------------------------------------
router.post("/portal/auth/login", async (req, res): Promise<void> => {
  // The tenant value selects the customer authentication realm; it does not
  // authorize access. Successful login still requires matching customer
  // credentials, and every later portal request is bound to the issued token.
  const tenantId = await resolvePortalTenantSelector(req);
  if (tenantId === null) {
    res.status(400).json({ error: "A valid tenant is required" });
    return;
  }
  if(req.body?.businessSlug!==undefined){
    const [business]=await db.select({id:tenantsTable.id}).from(tenantsTable).where(eq(tenantsTable.slug,String(req.body.businessSlug))).limit(1);
    if(!business||business.id!==tenantId||(req.body.tenantId!==undefined&&Number(req.body.tenantId)!==tenantId)){
      res.status(400).json({error:"Business link does not match this sign-in"});return;
    }
  }
  const { email, last4Phone } = req.body as { email?: string; last4Phone?: string };

  if (!email || !last4Phone) {
    res.status(400).json({ error: "email and last4Phone required" });
    return;
  }

  const trimmedLast4 = last4Phone.replace(/\D/g, "").slice(-4);
  if (trimmedLast4.length !== 4) {
    res.status(400).json({ error: "last4Phone must be 4 digits" });
    return;
  }

  const [customer] = await db
    .select()
    .from(customersTable)
    .where(
      and(
        eq(customersTable.tenantId, tenantId),
        eq(customersTable.email, email.toLowerCase().trim()),
        isNull(customersTable.mergedIntoCustomerId),
      ),
    )
    .limit(1);

  if (!customer) {
    // Return the same generic error for both not-found and wrong phone
    // so we don't leak which emails are registered.
    res.status(401).json({ error: "Email or phone number does not match our records." });
    return;
  }

  // Strip non-digits from the stored phone and check the last 4
  const storedDigits = (customer.phone ?? "").replace(/\D/g, "");
  if (storedDigits.length < 4 || !storedDigits.endsWith(trimmedLast4)) {
    res.status(401).json({ error: "Email or phone number does not match our records." });
    return;
  }

  // Issue a session token valid for 30 days (reuse the OTP sessions table)
  const sessionToken = generateToken();
  const sessionHash = hashToken(sessionToken);
  const sessionExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  // Clear any pre-existing sessions for this customer
  await db
    .delete(customerOtpSessionsTable)
    .where(
      and(
        eq(customerOtpSessionsTable.email, email.toLowerCase().trim()),
        eq(customerOtpSessionsTable.tenantId, tenantId),
      ),
    );

  await db.insert(customerOtpSessionsTable).values({
    tenantId,
    customerId: customer.id,
    email: email.toLowerCase().trim(),
    otpHash: "",           // no OTP used in this flow
    sessionToken: sessionHash,
    expiresAt: sessionExpiry,
  });

  res.json({
    token: sessionToken,
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      phone: customer.phone,
      company: customer.company ?? null,
    },
  });
});

// ---------------------------------------------------------------------------
// POST /portal/auth/request-otp
// ---------------------------------------------------------------------------
router.post("/portal/auth/request-otp", async (req, res): Promise<void> => {
  const tenantId = await resolvePortalTenantSelector(req);
  if (tenantId === null) {
    res.status(400).json({ error: "A valid tenant is required" });
    return;
  }
  const { email } = req.body as { email?: string };
  if (!email) {
    res.status(400).json({ error: "email required" });
    return;
  }

  const [customer] = await db
    .select()
    .from(customersTable)
    .where(and(eq(customersTable.tenantId,tenantId),eq(customersTable.email,email.toLowerCase().trim()),isNull(customersTable.mergedIntoCustomerId)))
    .limit(1);

  if (!customer) {
    res.status(404).json({ error: "Email not found" });
    return;
  }

  const otp = generateOtp();
  const otpHash = hashToken(otp);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

  // Invalidate any existing un-verified sessions for this email
  await db
    .delete(customerOtpSessionsTable)
    .where(
      and(
        eq(customerOtpSessionsTable.email, email.toLowerCase().trim()),
        eq(customerOtpSessionsTable.tenantId, tenantId),
      ),
    );

  await db.insert(customerOtpSessionsTable).values({
    tenantId,
    customerId: customer.id,
    email: email.toLowerCase().trim(),
    otpHash,
    expiresAt,
  });

  // Fetch tenant for email provider config and branding
  const [tenant] = await db
    .select()
    .from(tenantsTable)
    .where(eq(tenantsTable.id, tenantId))
    .limit(1);

  const companyName = tenant?.name ?? "Your Service Provider";

  const emailProviderConfig: EmailProviderConfig = {
    provider: (tenant?.emailProvider as "smtp" | "sendgrid" | "mailgun" | "resend" | "gmail" | null) ?? null,
    config: (tenant?.emailProviderConfig as Record<string, string>) ?? {},
    fromAddress: tenant?.businessEmail ?? (tenant?.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
  };

  const subject = `Your ${companyName} login code`;
  const body = [
    `Hi ${customer.name ?? "there"},`,
    "",
    `Your one-time login code for the ${companyName} client portal is:`,
    "",
    `  ${otp}`,
    "",
    "This code expires in 10 minutes. If you didn't request this, you can safely ignore this email.",
    "",
    `Thank you,`,
    companyName,
  ].join("\n");

  const htmlBody = buildOtpEmailHtml({
    customerName: customer.name ?? null,
    otp,
    companyName,
  });

  const emailResult = await sendEmail(emailProviderConfig, email.toLowerCase().trim(), subject, body, htmlBody);

  if (!emailResult.success) {
    logger.error({ to: email, error: emailResult.error }, "Failed to send portal OTP email");
    // Log the failed attempt
    await db.insert(communicationsLogTable).values({
      tenantId,
      customerId: customer.id,
      direction: "outbound",
      channel: "email",
      fromAddress: emailProviderConfig.fromAddress ?? null,
      toAddress: email.toLowerCase().trim(),
      subject,
      body,
      status: "failed",
      messageType: "portal_otp",
    }).catch(() => { /* best-effort logging */ });
    res.status(500).json({ error: "Failed to send login code. Please try again or contact support." });
    return;
  }

  // Log the sent OTP email in the communications log
  await db.insert(communicationsLogTable).values({
    tenantId,
    customerId: customer.id,
    direction: "outbound",
    channel: "email",
    fromAddress: emailProviderConfig.fromAddress ?? null,
    toAddress: email.toLowerCase().trim(),
    subject,
    body,
    status: "sent",
    externalId: emailResult.externalId ?? null,
    messageType: "portal_otp",
  }).catch((err) => {
    logger.warn({ err }, "Failed to write portal OTP to communications log");
  });

  // Return previewOtp only in development so engineers can test without a real email service.
  // Return emailDelivered: false when no real email provider is configured so the frontend
  // can show a meaningful warning instead of "Check your email" (which would never arrive).
  const isDev = process.env.NODE_ENV !== "production";
  const emailDelivered = !emailResult.devOnly;
  res.json({
    message: "OTP sent to your email",
    previewOtp: isDev ? otp : undefined,
    emailDelivered,
  });
});

// ---------------------------------------------------------------------------
// POST /portal/auth/verify-otp
// ---------------------------------------------------------------------------
router.post("/portal/auth/verify-otp", async (req, res): Promise<void> => {
  const tenantId = await resolvePortalTenantSelector(req);
  if (tenantId === null) {
    res.status(400).json({ error: "A valid tenant is required" });
    return;
  }
  const { email, otp } = req.body as { email?: string; otp?: string };
  if (!email || !otp) {
    res.status(400).json({ error: "email and otp required" });
    return;
  }

  const otpHash = hashToken(otp);
  const now = new Date();

  const [session] = await db
    .select()
    .from(customerOtpSessionsTable)
    .where(
      and(
        eq(customerOtpSessionsTable.email, email.toLowerCase().trim()),
        eq(customerOtpSessionsTable.tenantId, tenantId),
        eq(customerOtpSessionsTable.otpHash, otpHash),
        gt(customerOtpSessionsTable.expiresAt, now),
      ),
    )
    .limit(1);

  if (!session) {
    res.status(401).json({ error: "Invalid or expired OTP" });
    return;
  }

  // Issue a session token valid for 30 days
  const sessionToken = generateToken();
  const sessionHash = hashToken(sessionToken);
  const sessionExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  await db
    .update(customerOtpSessionsTable)
    .set({ sessionToken: sessionHash, otpHash: "", expiresAt: sessionExpiry })
    .where(eq(customerOtpSessionsTable.id, session.id));

  const [customer] = await db
    .select()
    .from(customersTable)
    .where(eq(customersTable.id, session.customerId))
    .limit(1);

  if (!customer) {
    res.status(500).json({ error: "Customer not found" });
    return;
  }

  res.json({
    token: sessionToken,
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      phone: customer.phone,
      company: customer.company ?? null,
      profilePhotoUrl: null,
    },
  });
});

// ---------------------------------------------------------------------------
// GET /portal/me
// ---------------------------------------------------------------------------
router.get("/portal/me", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId } = req.portalLocals as PortalLocals;
  const [customer] = await db
    .select()
    .from(customersTable)
    .where(eq(customersTable.id, portalCustomerId))
    .limit(1);

  if (!customer) {
    res.status(404).json({ error: "Customer not found" });
    return;
  }

  res.json({
    id: customer.id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    company: customer.company ?? null,
    profilePhotoUrl: null,
  });
});
router.use(createCustomerPushRouter(requirePortalAuth));

router.get("/portal/referrals",requirePortalAuth,async(req:any,res)=>{
  const {portalCustomerId,portalTenantId}=req.portalLocals as PortalLocals;
  const [tenant]=await db.select().from(tenantsTable).where(eq(tenantsTable.id,portalTenantId));
  const settings=acquisitionSettings(tenant?.acquisitionSettings);
  if(!settings.customerReferralsEnabled){res.json({enabled:false});return;}
  await processAcquisitionRewards(portalTenantId);
  const tokenResult=await db.execute(sql`UPDATE customers SET referral_share_token=COALESCE(referral_share_token,gen_random_uuid()::text)
    WHERE id=${portalCustomerId} AND tenant_id=${portalTenantId} RETURNING referral_share_token`);
  const rewards=await db.execute(sql`SELECT id,amount::float AS amount,earned_at AS "earnedAt" FROM acquisition_rewards
    WHERE tenant_id=${portalTenantId} AND recipient_customer_id=${portalCustomerId} AND kind='referral_credit' ORDER BY id DESC`);
  const counts=await db.execute(sql`SELECT count(*)::int AS count FROM customers WHERE tenant_id=${portalTenantId} AND referring_customer_id=${portalCustomerId}`);
  const balance=await db.execute(sql`SELECT COALESCE(SUM(amount),0)::float AS amount FROM customer_credits WHERE tenant_id=${portalTenantId} AND customer_id=${portalCustomerId}`);
  res.json({enabled:true,tenantId:portalTenantId,shareToken:tokenResult.rows[0]?.referral_share_token,rewardType:settings.referralRewardType,
    rewardValue:settings.referralRewardValue,creditBalance:Number(balance.rows[0]?.amount??0),referralCount:Number(counts.rows[0]?.count??0),rewards:rewards.rows,publicAppUrl});
});

// ---------------------------------------------------------------------------
// PATCH /portal/me  — let customers update their own contact info
// ---------------------------------------------------------------------------
router.patch("/portal/me", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const { name, phone } = req.body as { name?: string; phone?: string };

  const updates: Record<string, string> = {};
  if (name !== undefined) updates.name = name.trim();
  if (phone !== undefined) updates.phone = storedPhone(phone);

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No fields to update" });
    return;
  }

  const [updated] = await db
    .update(customersTable)
    .set(updates)
    .where(and(eq(customersTable.id, portalCustomerId), eq(customersTable.tenantId, portalTenantId)))
    .returning();

  if (!updated) {
    res.status(404).json({ error: "Customer not found" });
    return;
  }

  res.json({
    id: updated.id,
    name: updated.name,
    email: updated.email,
    phone: updated.phone,
    company: updated.company ?? null,
    profilePhotoUrl: null,
  });
});

// ---------------------------------------------------------------------------
// GET  /portal/me/payment-method  — customer's saved card
// POST /portal/me/setup-intent    — start Stripe card setup
// POST /portal/me/attach-payment-method — save confirmed card
// DELETE /portal/me/payment-method — remove saved card
// ---------------------------------------------------------------------------

router.get("/portal/me/payment-method", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, portalCustomerId), eq(customersTable.tenantId, portalTenantId)));
  if (!customer?.stripeDefaultPaymentMethodId) { res.json({ paymentMethod: null }); return; }

  const stripe = getStripeClient();
  if (!stripe) { res.json({ paymentMethod: null }); return; }

  try {
    const pm = await stripe.paymentMethods.retrieve(customer.stripeDefaultPaymentMethodId);
    res.json({ paymentMethod: pm.card ? {
      id:pm.id,type:"card",automaticPaymentAuthorized:!!customer.automaticPaymentAuthorizedAt && customer.paymentAuthorizationMethodId===pm.id,
      label: `${pm.card.brand} ···· ${pm.card.last4}`,
      last4: pm.card.last4,
      brand: pm.card.brand,
      expMonth: pm.card.exp_month,
      expYear: pm.card.exp_year,
    } : pm.us_bank_account ? {
      id:pm.id,type:"us_bank_account",automaticPaymentAuthorized:!!customer.automaticPaymentAuthorizedAt && customer.paymentAuthorizationMethodId===pm.id,
      label:`${pm.us_bank_account.bank_name ?? "Bank account"} ···· ${pm.us_bank_account.last4}`,
      bankName:pm.us_bank_account.bank_name ?? "Bank account",brand:"Bank account",
      last4:pm.us_bank_account.last4,expMonth:null,expYear:null,
    } : null });
  } catch {
    res.json({ paymentMethod: null });
  }
});

router.post("/portal/me/setup-intent", requirePortalAuth, async (req: any, res): Promise<void> => {
  if(!validCardChoice(req.body)){res.status(400).json({error:"Review the saved-card authorization."});return;}
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, portalCustomerId), eq(customersTable.tenantId, portalTenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  const stripe = getStripeClient();
  if (!stripe) { res.status(503).json({ error: "Stripe not configured" }); return; }

  const { ensureStripeCustomer, getStripePublishableKey } = await import("../lib/stripe");
  const stripeCustomerId = await ensureStripeCustomer(portalCustomerId, customer.name, customer.email, customer.stripeCustomerId);

  const setupIntent = await stripe.setupIntents.create({
    customer: stripeCustomerId,
    payment_method_types: ["card"],
    usage: req.body.saveCard ? "off_session" : "on_session",
    metadata:{tenantId:String(portalTenantId),customerId:String(portalCustomerId),saveCard:req.body.saveCard?"true":"false",
      authorizationVersion:req.body.saveCard?CARD_AUTHORIZATION_VERSION:"none"},
  });

  const publishableKey = getStripePublishableKey();
  if (!publishableKey) { res.status(503).json({ error: "Stripe publishable key not configured" }); return; }

  res.json({ clientSecret: setupIntent.client_secret, publishableKey });
});

router.post("/portal/me/attach-payment-method", requirePortalAuth, async (req: any, res): Promise<void> => {
  if(!validCardChoice(req.body)||req.body.saveCard!==true){res.status(400).json({error:"Accept the authorization to save this card."});return;}
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const { paymentMethodId } = req.body as { paymentMethodId?: string };
  if (!paymentMethodId) { res.status(400).json({ error: "paymentMethodId required" }); return; }

  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, portalCustomerId), eq(customersTable.tenantId, portalTenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  const stripe = getStripeClient();
  if (!stripe) { res.status(503).json({ error: "Stripe not configured" }); return; }

  const { ensureStripeCustomer } = await import("../lib/stripe");
  const stripeCustomerId = await ensureStripeCustomer(portalCustomerId, customer.name, customer.email, customer.stripeCustomerId);

  // Retrieve the PM to validate expiry BEFORE attaching
  const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
  if (!pm.card) { res.status(400).json({ error: "Only card payment methods are supported" }); return; }

  const now = new Date();
  const threeMonthsLater = new Date(now.getFullYear(), now.getMonth() + 3, now.getDate());
  const cardExpiry = new Date(pm.card.exp_year, pm.card.exp_month, 0); // last day of expiry month
  if (cardExpiry < threeMonthsLater) {
    const exp = `${String(pm.card.exp_month).padStart(2, "0")}/${pm.card.exp_year}`;
    res.status(400).json({ error: `This card expires ${exp}. Please use a card with at least 3 months remaining.` });
    return;
  }

  const owner=typeof pm.customer==="string"?pm.customer:pm.customer?.id;
  if(owner!==stripeCustomerId){res.status(422).json({error:"Card setup does not belong to this customer."});return;}
  const setups=await stripe.setupIntents.list({customer:stripeCustomerId,limit:20});
  const confirmed=setups.data.some(setup=>setup.status==="succeeded" &&
    (typeof setup.payment_method==="string"?setup.payment_method:setup.payment_method?.id)===paymentMethodId &&
    setup.metadata?.authorizationVersion===CARD_AUTHORIZATION_VERSION && setup.metadata?.saveCard==="true");
  if(!confirmed){res.status(422).json({error:"Confirmed card setup and authorization are required."});return;}
  await authorizeSavedCard(portalTenantId,portalCustomerId,paymentMethodId,"customer-profile");

  res.json({ success: true });
});

router.delete("/portal/me/payment-method", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const [customer]=await db.select().from(customersTable).where(and(eq(customersTable.id,portalCustomerId),eq(customersTable.tenantId,portalTenantId)));
  const stripe=getStripeClient();
  if(customer?.stripeDefaultPaymentMethodId){
    if(!stripe){res.status(503).json({error:"The payment provider is unavailable; card removal was not completed."});return;}
    await stripe.paymentMethods.detach(customer.stripeDefaultPaymentMethodId);
    if(customer.stripeCustomerId)await stripe.customers.update(customer.stripeCustomerId,{invoice_settings:{default_payment_method:""},metadata:{automatic_payment_authorization:"revoked",automatic_payment_method:""}});
  }
  await db.update(customersTable)
    .set({ stripeDefaultPaymentMethodId: null, cardExpiresAt: null, cardExpiryReminderSentAt: null,automaticPaymentAuthorizedAt:null,paymentAuthorizationMethodId:null })
    .where(and(eq(customersTable.id, portalCustomerId), eq(customersTable.tenantId, portalTenantId)));
  res.sendStatus(204);
});

// ---------------------------------------------------------------------------
// GET /portal/summary
// ---------------------------------------------------------------------------
router.get("/portal/summary", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const now = new Date();

  const [upcomingJobs, recentInvoices, pendingAlerts, openRequests, pendingEstimates, tenant, unreadMessages] = await Promise.all([
    db
      .select({ job: jobsTable, propertyAddress: propertiesTable.address, assignedToName: usersTable.name })
      .from(jobsTable)
      .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
      .leftJoin(usersTable, eq(jobsTable.assigneeId, usersTable.id))
      .where(
        and(
          eq(jobsTable.customerId, portalCustomerId),
          eq(jobsTable.tenantId, portalTenantId),
        ),
      )
      .orderBy(jobsTable.scheduledAt)
      .limit(5),
    db
      .select()
      .from(invoicesTable)
      .where(
        and(
          eq(invoicesTable.customerId, portalCustomerId),
          eq(invoicesTable.tenantId, portalTenantId),
        ),
      )
      .orderBy(desc(invoicesTable.createdAt))
      .limit(5),
    db
      .select()
      .from(customerAlertsTable)
      .where(
        and(
          eq(customerAlertsTable.customerId, portalCustomerId),
          eq(customerAlertsTable.tenantId, portalTenantId),
          eq(customerAlertsTable.status, "pending"),
        ),
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(jobsTable)
      .where(
        and(
          eq(jobsTable.customerId, portalCustomerId),
          eq(jobsTable.tenantId, portalTenantId),
          eq(jobsTable.source, "portal"),
          ne(jobsTable.status, "completed"),
          ne(jobsTable.status, "cancelled"),
        ),
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(estimatesTable)
      .where(
        and(
          eq(estimatesTable.customerId, portalCustomerId),
          eq(estimatesTable.tenantId, portalTenantId),
          eq(estimatesTable.status, "sent"),
        ),
      ),
    db.select().from(tenantsTable).where(eq(tenantsTable.id, portalTenantId)).limit(1),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(portalMessagesTable)
      .where(
        and(
          eq(portalMessagesTable.customerId, portalCustomerId),
          eq(portalMessagesTable.tenantId, portalTenantId),
          eq(portalMessagesTable.direction, "outbound"),
          isNull(portalMessagesTable.readAt),
        ),
      ),
  ]);

  const tenantRecord = tenant[0];
  res.json({
    upcomingJobs: upcomingJobs.map(r => formatPortalJob(r.job, r.propertyAddress, r.assignedToName)),
    recentInvoices: recentInvoices.map(formatPortalInvoice),
    unreadAlertCount: pendingAlerts.length,
    openRequestCount: openRequests[0]?.count ?? 0,
    pendingEstimateCount: pendingEstimates[0]?.count ?? 0,
    unreadMessageCount: unreadMessages[0]?.count ?? 0,
    tenantPhone: tenantRecord?.businessPhone ?? null,
    tenantEmail: tenantRecord?.businessEmail ?? null,
  });
});

// ---------------------------------------------------------------------------
// GET /portal/jobs/:id  — full job detail for a single job
// ---------------------------------------------------------------------------
router.get("/portal/jobs/:id", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const jobId = parseInt(req.params.id, 10);
  if (isNaN(jobId)) { res.status(400).json({ error: "Invalid job id" }); return; }

  const [row] = await db
    .select({ job: jobsTable, propertyAddress: propertiesTable.address, assignedToName: usersTable.name })
    .from(jobsTable)
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .leftJoin(usersTable, eq(jobsTable.assigneeId, usersTable.id))
    .where(and(
      eq(jobsTable.id, jobId),
      eq(jobsTable.customerId, portalCustomerId),
      eq(jobsTable.tenantId, portalTenantId),
    ))
    .limit(1);

  if (!row) { res.status(404).json({ error: "Job not found" }); return; }

  const chemApps = await db
    .select({
      id: chemicalApplicationsTable.id,
      productName: chemicalApplicationsTable.productName,
      mixtureName: chemicalApplicationsTable.mixtureName,
      volumeApplied: chemicalApplicationsTable.volumeApplied,
      volumeUnit: chemicalApplicationsTable.volumeUnit,
      treatedArea: chemicalApplicationsTable.treatedArea,
      areaUnit: chemicalApplicationsTable.areaUnit,
      treatedZoneName: chemicalApplicationsTable.treatedZoneName,
      appliedAt: chemicalApplicationsTable.appliedAt,
      rainfastUntil: (chemicalApplicationsTable as any).rainfastUntil,
      reentryUntil: (chemicalApplicationsTable as any).reentryUntil,
    })
    .from(chemicalApplicationsTable)
    .where(and(
      eq(chemicalApplicationsTable.jobId, jobId),
      eq(chemicalApplicationsTable.tenantId, portalTenantId),
    ))
    .orderBy(chemicalApplicationsTable.appliedAt);

  // Strip pricing from job parts — customers see name/quantity/unit only
  const rawParts = (row.job.jobParts as any[]) ?? [];
  const parts = rawParts.map((p: any) => ({
    name: p.name ?? null,
    quantity: p.quantity ?? null,
    unit: p.unit ?? null,
  }));

  res.json({
    ...formatPortalJob(row.job, row.propertyAddress, row.assignedToName),
    clockInAt: (row.job as any).clockInAt ? new Date((row.job as any).clockInAt).toISOString() : null,
    parts,
    chemicalApplications: chemApps.map(c => ({
      id: c.id,
      productName: c.productName ?? null,
      mixtureName: c.mixtureName ?? null,
      volumeApplied: c.volumeApplied,
      volumeUnit: c.volumeUnit,
      treatedArea: c.treatedArea ?? null,
      areaUnit: c.areaUnit ?? null,
      treatedZoneName: c.treatedZoneName ?? null,
      appliedAt: c.appliedAt.toISOString(),
      rainfastUntil: c.rainfastUntil ? new Date(c.rainfastUntil).toISOString() : null,
      reentryUntil: c.reentryUntil ? new Date(c.reentryUntil).toISOString() : null,
    })),
  });
});

// GET /portal/active-timers — returns chemical application records with active rainfast/re-entry windows
// ---------------------------------------------------------------------------
router.get("/portal/active-timers", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  // Fetch all applications for this customer's jobs that have at least one timer set
  const rows = await db
    .select({
      id: chemicalApplicationsTable.id,
      jobId: chemicalApplicationsTable.jobId,
      productName: chemicalApplicationsTable.productName,
      mixtureName: chemicalApplicationsTable.mixtureName,
      appliedAt: chemicalApplicationsTable.appliedAt,
      rainfastUntil: (chemicalApplicationsTable as any).rainfastUntil,
      reentryUntil: (chemicalApplicationsTable as any).reentryUntil,
      propertyAddress: propertiesTable.address,
      jobTitle: jobsTable.title,
    })
    .from(chemicalApplicationsTable)
    .innerJoin(jobsTable, eq(chemicalApplicationsTable.jobId, jobsTable.id))
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .where(and(
      eq(jobsTable.customerId, portalCustomerId),
      eq(jobsTable.tenantId, portalTenantId),
      sql`(${(chemicalApplicationsTable as any).rainfastUntil} > now() OR ${(chemicalApplicationsTable as any).reentryUntil} > now())`,
    ))
    .orderBy(desc(chemicalApplicationsTable.appliedAt));

  res.json(rows.map(r => ({
    id: r.id,
    jobId: r.jobId,
    jobTitle: r.jobTitle ?? null,
    productName: r.productName ?? null,
    mixtureName: r.mixtureName ?? null,
    appliedAt: r.appliedAt.toISOString(),
    rainfastUntil: r.rainfastUntil ? new Date(r.rainfastUntil).toISOString() : null,
    reentryUntil: r.reentryUntil ? new Date(r.reentryUntil).toISOString() : null,
    propertyAddress: r.propertyAddress ?? null,
  })));
});

// GET /portal/services — active catalog services for waitlist and requests
router.get("/portal/services", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalTenantId } = req.portalLocals as PortalLocals;
  const rows = await db
    .select({ id: servicesTable.id, name: servicesTable.name })
    .from(servicesTable)
    .where(and(eq(servicesTable.tenantId, portalTenantId), eq(servicesTable.isActive, true)))
    .orderBy(servicesTable.name);
  res.json(rows);
});

// GET /portal/waitlist
router.get("/portal/waitlist", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const rows = await db
    .select({ job: jobsTable, propertyAddress: propertiesTable.address, assignedToName: usersTable.name, serviceName: servicesTable.name })
    .from(jobsTable)
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .leftJoin(usersTable, eq(jobsTable.assigneeId, usersTable.id))
    .leftJoin(servicesTable, and(eq(jobsTable.serviceId, servicesTable.id), eq(servicesTable.tenantId, portalTenantId)))
    .where(and(
      eq(jobsTable.customerId, portalCustomerId),
      eq(jobsTable.tenantId, portalTenantId),
      eq(jobsTable.status, "waitlist"),
      isNull(jobsTable.archivedAt),
    ))
    .orderBy(desc(jobsTable.createdAt));
  res.json(rows.map(r => formatPortalJob(r.job, r.propertyAddress, r.assignedToName, r.serviceName)));
});

// POST /portal/waitlist — customer adds a waitlist job on the existing jobs table
router.post("/portal/waitlist", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const { propertyId, title, description, serviceId } = req.body as {
    propertyId?: number;
    title?: string;
    description?: string;
    serviceId?: number;
  };
  if (!propertyId || !title?.trim()) {
    res.status(400).json({ error: "propertyId and title are required" });
    return;
  }
  const [ownedProperty] = await db.select().from(propertiesTable).where(and(
    eq(propertiesTable.id, propertyId),
    eq(propertiesTable.customerId, portalCustomerId),
    eq(propertiesTable.tenantId, portalTenantId),
  )).limit(1);
  if (!ownedProperty) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  let waitlistDeadline: string | null | undefined;
  let waitlistCompleteAfter: string | null | undefined;
  let waitlistRemindDaysBefore: number | null | undefined;
  try {
    waitlistDeadline = parseOptionalCalendarDate(req.body.waitlistDeadline, "waitlistDeadline");
    waitlistCompleteAfter = parseOptionalCalendarDate(req.body.waitlistCompleteAfter, "waitlistCompleteAfter");
    waitlistRemindDaysBefore = parseOptionalRemindDays(req.body.waitlistRemindDaysBefore);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid waitlist date" });
    return;
  }
  const waitlistRecursYearly = req.body.waitlistRecursYearly === true;
  let waitlistWindowStart: string | null | undefined;
  let waitlistWindowEnd: string | null | undefined;
  try {
    waitlistWindowStart = parseOptionalMonthDay(req.body.waitlistWindowStart, "waitlistWindowStart");
    waitlistWindowEnd = parseOptionalMonthDay(req.body.waitlistWindowEnd, "waitlistWindowEnd");
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid waitlist window" });
    return;
  }
  if (waitlistRecursYearly) {
    if (!waitlistWindowStart || !waitlistWindowEnd) {
      res.status(400).json({ error: "A yearly waitlist job needs a window start and window end." });
      return;
    }
    const [tenant] = await db.select({ timezone: tenantsTable.timezone }).from(tenantsTable).where(eq(tenantsTable.id, portalTenantId));
    const today = calendarDateInZone(new Date(), tenant?.timezone || "UTC");
    const window = yearlyWindowForDate(waitlistWindowStart, waitlistWindowEnd, today);
    if (waitlistCompleteAfter == null) waitlistCompleteAfter = window.completeAfter;
    if (waitlistDeadline == null) waitlistDeadline = window.deadline;
  }
  if (waitlistDeadline && waitlistRemindDaysBefore === undefined) waitlistRemindDaysBefore = 1;

  let resolvedServiceId: number | null = null;
  let serviceName: string | null = null;
  if (serviceId) {
    const [service] = await db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable).where(and(
      eq(servicesTable.id, serviceId),
      eq(servicesTable.tenantId, portalTenantId),
      eq(servicesTable.isActive, true),
    )).limit(1);
    if (!service) {
      res.status(400).json({ error: "Selected service is not available" });
      return;
    }
    resolvedServiceId = service.id;
    serviceName = service.name;
  }

  const [job] = await paymentGuardedJobInsert(db).values({
    tenantId: portalTenantId,
    title: title.trim(),
    description: description?.trim() || null,
    status: "waitlist",
    priority: "normal",
    customerId: portalCustomerId,
    propertyId,
    serviceId: resolvedServiceId,
    scheduledAt: new Date(),
    totalAmount: 0,
    source: "portal",
    waitlistDeadline: waitlistDeadline ?? null,
    waitlistCompleteAfter: waitlistCompleteAfter ?? null,
    waitlistRemindDaysBefore: waitlistRemindDaysBefore ?? null,
    ...(waitlistRecursYearly ? {
      waitlistRecursYearly: true,
      waitlistWindowStart: waitlistWindowStart ?? null,
      waitlistWindowEnd: waitlistWindowEnd ?? null,
    } : {}),
  }).returning();

  let savedJob = job;
  if (waitlistRecursYearly) {
    const [withSeries] = await db.update(jobsTable).set({ waitlistSeriesId: job.id }).where(and(eq(jobsTable.id, job.id), eq(jobsTable.tenantId, portalTenantId))).returning();
    if (withSeries) savedJob = withSeries;
  }

  const [customerRow, staffUsers] = await Promise.all([
    db.select({ name: customersTable.name }).from(customersTable).where(eq(customersTable.id, portalCustomerId)).limit(1),
    db.select({ id: usersTable.id }).from(usersTable).where(and(eq(usersTable.tenantId, portalTenantId), ne(usersTable.role, "technician"))),
  ]);
  const customerName = customerRow[0]?.name ?? "A customer";
  if (staffUsers.length > 0) {
    db.insert(taskNotificationsTable).values(staffUsers.map(u => ({
      tenantId: portalTenantId,
      recipientUserId: u.id,
      taskId: null,
      type: "portal_waitlist",
      message: `${customerName} added "${savedJob.title}" to the waitlist (Job #${savedJob.id})`,
      linkPath: `/waitlist?jobId=${savedJob.id}`,
      isRead: false,
    }))).catch(err => logger.error({ err, jobId: savedJob.id }, "Waitlist notification failed"));
  }

  res.status(201).json(formatPortalJob(savedJob, ownedProperty.address, null, serviceName));
});

// GET /portal/jobs
// ---------------------------------------------------------------------------
router.get("/portal/jobs", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const rows = await db
    .select({ job: jobsTable, propertyAddress: propertiesTable.address, assignedToName: usersTable.name, serviceName: servicesTable.name })
    .from(jobsTable)
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .leftJoin(usersTable, eq(jobsTable.assigneeId, usersTable.id))
    .leftJoin(servicesTable, and(eq(jobsTable.serviceId, servicesTable.id), eq(servicesTable.tenantId, portalTenantId)))
    .where(
      and(
        eq(jobsTable.customerId, portalCustomerId),
        eq(jobsTable.tenantId, portalTenantId),
      ),
    )
    .orderBy(desc(jobsTable.scheduledAt));

  res.json(rows.map(r => formatPortalJob(r.job, r.propertyAddress, r.assignedToName, r.serviceName)));
});

// ---------------------------------------------------------------------------
// GET /portal/invoices
// ---------------------------------------------------------------------------
router.get("/portal/invoices", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const rows = await db
    .select()
    .from(invoicesTable)
    .where(
      and(
        eq(invoicesTable.customerId, portalCustomerId),
        eq(invoicesTable.tenantId, portalTenantId),
        isNull(invoicesTable.archivedAt),
      ),
    )
    .orderBy(desc(invoicesTable.createdAt));

  res.json(rows.map(formatPortalInvoice));
});

// ---------------------------------------------------------------------------
// GET /portal/invoices/:id
// ---------------------------------------------------------------------------
router.get("/portal/invoices/:id", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const invoiceId = parseInt(req.params.id, 10);

  const [invoice] = await db
    .select()
    .from(invoicesTable)
    .where(
      and(
        eq(invoicesTable.id, invoiceId),
        eq(invoicesTable.customerId, portalCustomerId),
        eq(invoicesTable.tenantId, portalTenantId),
        isNull(invoicesTable.archivedAt),
      ),
    )
    .limit(1);

  if (!invoice) {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }
  await recordDocumentView(req, { tenantId: portalTenantId, documentType: "invoice", documentId: invoice.id, customerId: portalCustomerId, source: "portal" });

  const [note, chemicalApplications, tenant] = await Promise.all([
    invoiceMeasurementNote(invoice),
    chemicalRecordsForInvoice(portalTenantId, invoice),
    db.select().from(tenantsTable).where(eq(tenantsTable.id, portalTenantId)).then(rows => rows[0]),
  ]);
  const balanceCents = Math.max(0, Math.round(invoiceBalance(invoice) * 100));
  const methods = tenant?.stripeEnabled ? allowedInvoiceMethods(readAchPolicy(tenant.paymentPolicy), balanceCents) : [];
  res.set("Cache-Control", "private, no-store").json({
    ...formatPortalInvoice(invoice),
    cardFee: methods.includes("card") ? cardFeeRule(tenant) : null,
    chemicalApplications,
    measurementNote: note,
  });
});

// ---------------------------------------------------------------------------
// GET /portal/invoices/:id/pdf
// ---------------------------------------------------------------------------
router.get("/portal/invoices/:id/pdf", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const invoiceId = parseInt(req.params.id, 10);

  const [[invoice], [tenant], [customer]] = await Promise.all([
    db
      .select()
      .from(invoicesTable)
      .where(
        and(
          eq(invoicesTable.id, invoiceId),
          eq(invoicesTable.customerId, portalCustomerId),
          eq(invoicesTable.tenantId, portalTenantId),
        ),
      )
      .limit(1),
    db.select().from(tenantsTable).where(eq(tenantsTable.id, portalTenantId)).limit(1),
    db.select().from(customersTable).where(eq(customersTable.id, portalCustomerId)).limit(1),
  ]);

  if (!invoice) {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }
  await recordDocumentView(req, { tenantId: portalTenantId, documentType: "invoice", documentId: invoice.id, customerId: portalCustomerId, source: "portal_pdf" });

  const measured = await measuredPropertiesForInvoice(invoice);
  const companyName = tenant?.name ?? "Your Service Provider";
  const safeInvoiceNumber = invoice.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, "_");

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="invoice-${safeInvoiceNumber}.pdf"`,
  );

  const doc = new PDFDocument({ margin: 50, size: "LETTER" });
  doc.pipe(res);

  // ── Header: company name & branding ──────────────────────────────────────
  const brandColor = "#16a34a"; // green-600
  doc
    .fontSize(22)
    .fillColor(brandColor)
    .font("Helvetica-Bold")
    .text(companyName, 50, 50, { align: "left" });

  // Company contact info (right-aligned)
  const contactLines: string[] = [];
  const physicalAddress = [tenant?.businessAddress, tenant?.businessCity, tenant?.businessState, tenant?.businessZip]
    .filter(Boolean).join(", ") || null;
  const contactAddress = tenant?.businessMailingSameAsPhysical
    ? physicalAddress
    : [tenant?.businessMailingAddress, tenant?.businessMailingCity, tenant?.businessMailingState, tenant?.businessMailingZip]
        .filter(Boolean).join(", ") || physicalAddress;
  if (contactAddress) contactLines.push(contactAddress);
  if (tenant?.businessPhone) contactLines.push(tenant.businessPhone);
  if (tenant?.businessEmail) contactLines.push(tenant.businessEmail);
  if (contactLines.length > 0) {
    doc
      .fontSize(9)
      .fillColor("#555555")
      .font("Helvetica")
      .text(contactLines.join("\n"), 50, 55, { align: "right" });
  }

  // ── Invoice title bar ─────────────────────────────────────────────────────
  const titleY = 110;
  doc.rect(50, titleY, 512, 30).fill(brandColor);
  doc
    .fontSize(14)
    .fillColor("#ffffff")
    .font("Helvetica-Bold")
    .text("INVOICE", 60, titleY + 8, { align: "left", width: 496 });

  // Invoice number (right side of title bar)
  doc.text(`#${invoice.invoiceNumber}`, 60, titleY + 8, { align: "right", width: 496 });

  // ── Bill to / Invoice details ─────────────────────────────────────────────
  const detailsY = 155;
  doc
    .fontSize(9)
    .fillColor("#888888")
    .font("Helvetica-Bold")
    .text("BILL TO", 50, detailsY);

  doc
    .fontSize(10)
    .fillColor("#222222")
    .font("Helvetica")
    .text(customer?.name ?? "Customer", 50, detailsY + 14);

  if (customer?.email) {
    doc.fontSize(9).fillColor("#555555").text(customer.email, 50, detailsY + 28);
  }

  // Right column: dates & status
  const metaX = 380;
  const metaLabelColor = "#888888";
  const metaValueColor = "#222222";

  const formatDate = (d: Date | null | undefined): string => {
    if (!d) return "—";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const metaRows: Array<[string, string]> = [
    ["Issue Date", formatDate(invoice.createdAt)],
    ["Due Date", formatDate(invoice.dueDate ?? null)],
    ["Status", (invoice.status ?? "draft").toUpperCase()],
  ];
  if (invoice.paidAt) {
    metaRows.push(["Paid On", formatDate(invoice.paidAt)]);
  }

  let metaY = detailsY;
  for (const [label, value] of metaRows) {
    doc.fontSize(9).fillColor(metaLabelColor).font("Helvetica-Bold").text(label, metaX, metaY, { width: 80 });
    doc.fontSize(9).fillColor(metaValueColor).font("Helvetica").text(value, metaX + 90, metaY, { width: 132 });
    metaY += 14;
  }

  // ── Line items table ──────────────────────────────────────────────────────
  const tableTop = detailsY + 85;
  const colDesc = 50;
  const colQty = 340;
  const colUnit = 390;
  const colTotal = 460;
  const tableWidth = 512;

  // Table header
  doc.rect(50, tableTop, tableWidth, 22).fill("#f3f4f6");
  doc.fontSize(9).fillColor("#444444").font("Helvetica-Bold");
  doc.text("Description", colDesc + 4, tableTop + 6, { width: 280 });
  doc.text("Qty", colQty + 4, tableTop + 6, { width: 44, align: "right" });
  doc.text("Unit Price", colUnit + 4, tableTop + 6, { width: 60, align: "right" });
  doc.text("Total", colTotal + 4, tableTop + 6, { width: 100, align: "right" });

  const formatCurrency = (n: number) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

  type LineItem = { description?: string; quantity?: number; unitPrice?: number; total?: number };
  const lineItems = (invoice.lineItems as LineItem[]) ?? [];

  let rowY = tableTop + 22;
  let rowIndex = 0;
  for (const item of lineItems) {
    const rowHeight = 22;
    if (rowIndex % 2 === 1) {
      doc.rect(50, rowY, tableWidth, rowHeight).fill("#f9fafb");
    }
    doc.fontSize(9).fillColor("#222222").font("Helvetica");
    doc.text(item.description ?? "", colDesc + 4, rowY + 6, { width: 280 });
    doc.text(String(item.quantity ?? 1), colQty + 4, rowY + 6, { width: 44, align: "right" });
    doc.text(formatCurrency(item.unitPrice ?? 0), colUnit + 4, rowY + 6, { width: 60, align: "right" });
    doc.text(formatCurrency(item.total ?? 0), colTotal + 4, rowY + 6, { width: 100, align: "right" });
    rowY += rowHeight;
    rowIndex++;
  }

  if (lineItems.length === 0) {
    doc.fontSize(9).fillColor("#888888").font("Helvetica")
      .text("No line items", colDesc + 4, rowY + 6, { width: 500 });
    rowY += 22;
  }

  // Bottom border of table
  doc.moveTo(50, rowY).lineTo(562, rowY).strokeColor("#e5e7eb").lineWidth(1).stroke();

  // ── Totals ────────────────────────────────────────────────────────────────
  rowY += 12;
  const totalsX = 380;

  const subtotal = invoice.subtotal ?? 0;
  const tax = invoice.tax ?? 0;
  const total = invoice.total ?? 0;
  if (invoice.creditApplied > 0) {
    doc.text(`Prepaid credit: $${invoice.creditApplied.toFixed(2)} — Balance due: $${invoiceBalance(invoice).toFixed(2)}`, 50, rowY, { width: 320 });
  }

  doc.fontSize(9).fillColor("#555555").font("Helvetica");
  doc.text("Subtotal", totalsX, rowY, { width: 80 });
  doc.text(formatCurrency(subtotal), totalsX + 90, rowY, { width: 92, align: "right" });
  rowY += 16;

  if (tax !== 0) {
    doc.text("Tax", totalsX, rowY, { width: 80 });
    doc.text(formatCurrency(tax), totalsX + 90, rowY, { width: 92, align: "right" });
    rowY += 16;
  }

  // Total row
  doc.rect(totalsX - 4, rowY - 4, 192, 24).fill(brandColor);
  doc.fontSize(11).fillColor("#ffffff").font("Helvetica-Bold");
  doc.text("TOTAL", totalsX, rowY + 2, { width: 80 });
  doc.text(formatCurrency(total), totalsX + 90, rowY + 2, { width: 92, align: "right" });
  rowY += 32;

  const chemicalApplications = await chemicalRecordsForInvoice(portalTenantId, invoice);
  if (chemicalApplications.length) {
    const stamp = (value: string | null) => value
      ? new Date(value).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
      : "Not recorded";
    rowY += 8;
    if (rowY > 680) { doc.addPage(); rowY = 50; }
    doc.fontSize(9).fillColor("#888888").font("Helvetica-Bold").text("Chemical applications", 50, rowY);
    rowY += 14;
    for (const app of chemicalApplications) {
      if (rowY > 700) { doc.addPage(); rowY = 50; }
      const line = `Chemical: ${app.chemical}    Applied: ${stamp(app.appliedAt)}    Re-entry: ${stamp(app.reentryUntil)}    Water timer: ${stamp(app.rainfastUntil)}`;
      doc.fontSize(9).fillColor("#222222").font("Helvetica").text(line, 50, rowY, { width: 512 });
      rowY += doc.heightOfString(line, { width: 512 }) + 8;
    }
  }

  // ── Notes ─────────────────────────────────────────────────────────────────
  if (invoice.notes) {
    rowY += 12;
    doc.fontSize(9).fillColor("#888888").font("Helvetica-Bold").text("Notes", 50, rowY);
    rowY += 14;
    doc.fontSize(9).fillColor("#444444").font("Helvetica").text(invoice.notes, 50, rowY, { width: 512 });
    rowY = doc.y;
  }

  if (measured.length > 0) {
    rowY += 16;
    if (rowY > 680) { doc.addPage(); rowY = 50; }
    doc.fontSize(9).fillColor("#888888").font("Helvetica-Bold").text("What we measured", 50, rowY);
    rowY += 14;
    const measuredNote = `${measurementNote(measured)?.text ?? ""} ${measured.map(property => property.address).join("; ")}.`;
    doc.fontSize(9).fillColor("#444444").font("Helvetica").text(measuredNote, 50, rowY, { width: 512 });
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  doc
    .fontSize(8)
    .fillColor("#aaaaaa")
    .font("Helvetica")
    .text(`Thank you for your business — ${companyName}`, 50, 730, {
      align: "center",
      width: 512,
    });

  doc.end();
});

// ---------------------------------------------------------------------------
// GET /portal/properties
// ---------------------------------------------------------------------------
router.get('/portal/property/:id',requirePortalAuth,async(req:any,res)=>{
 const {portalCustomerId,portalTenantId}=req.portalLocals as PortalLocals;
 const [property]=await db.select().from(propertiesTable).where(and(eq(propertiesTable.id,Number(req.params.id)),eq(propertiesTable.tenantId,portalTenantId),eq(propertiesTable.customerId,portalCustomerId)));
 if(!property){res.status(404).json({error:'Property not found'});return;}
 const [tenant]=await db.select().from(tenantsTable).where(eq(tenantsTable.id,portalTenantId));
 const show=tenant?.portalShowMeasurements!==false;
 res.set('Cache-Control','private, no-store').json({
  id:property.id,
  portalShowMeasurements:show,
  lat:property.lat??null,
  lng:property.lng??null,
  measurementZones:show?property.measurementPolygons??[]:[],
 });
});

router.post("/portal/property/:id/measurement-review", requirePortalAuth, async (req: any, res): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const opinion = req.body?.opinion;
  if (opinion !== "too_small" && opinion !== "too_large") {
    res.status(400).json({ error: "Say whether the measurement looks too small or too large" });
    return;
  }
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const propertyId = Number(req.params.id);
  if (!Number.isInteger(propertyId) || propertyId <= 0) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  const [property] = await db.select().from(propertiesTable).where(and(
    eq(propertiesTable.id, propertyId),
    eq(propertiesTable.tenantId, portalTenantId),
    eq(propertiesTable.customerId, portalCustomerId),
  ));
  if (!property) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, portalTenantId));
  if (tenant?.portalShowMeasurements === false || usableMeasuredZones(property.measurementPolygons).length === 0) {
    res.status(404).json({ error: "No shared measurement to review" });
    return;
  }
  const phrase = opinion === "too_small" ? "too small" : "too large";
  const address = [property.address, property.city, property.state, property.zip].filter(Boolean).join(", ");
  const body = `The measurement at ${address} looks ${phrase}. Please adjust the dots on the property map.`;
  await db.insert(portalMessagesTable).values({
    tenantId: portalTenantId, customerId: portalCustomerId, direction: "inbound", body,
  });
  await db.insert(activityLogTable).values({
    tenantId: portalTenantId,
    type: "measurement_size_review",
    message: `Customer says the measurement at ${address} looks ${phrase}.`,
    entityId: property.id,
  });
  const adminUsers = await db.select({ id: usersTable.id }).from(usersTable).where(and(
    eq(usersTable.tenantId, portalTenantId),
    eq(usersTable.isActive, true),
    inArray(usersTable.role, ["company_owner", "office_manager", "department_manager"]),
  ));
  const [customer] = await db.select({ name: customersTable.name }).from(customersTable).where(eq(customersTable.id, portalCustomerId));
  await Promise.all(adminUsers.map(user => db.insert(taskNotificationsTable).values({
    tenantId: portalTenantId,
    recipientUserId: user.id,
    taskId: null,
    type: "portal_message",
    message: `${customer?.name ?? "A customer"} says the measurement looks ${phrase}`,
    linkPath: `/properties/${property.id}`,
    isRead: false,
  }).catch(() => { /* best-effort */ })));
  res.status(201).json({ ok: true, message: "We sent that to the office. They can adjust the dots." });
});
router.get("/portal/properties", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const [tenant]=await db.select().from(tenantsTable).where(eq(tenantsTable.id,portalTenantId));
  const show=tenant?.portalShowMeasurements!==false;

  const rows = await db
    .select()
    .from(propertiesTable)
    .where(
      and(
        eq(propertiesTable.customerId, portalCustomerId),
        eq(propertiesTable.tenantId, portalTenantId),
        eq(propertiesTable.isArchived, false),
        isNull(propertiesTable.archivedAt),
      ),
    )
    .orderBy(propertiesTable.address);

  res.json(
    rows.map(p => ({
      id: p.id,
      address: p.address,
      nickname: p.nickname ?? null,
      city: p.city ?? null,
      state: p.state ?? null,
      zip: p.zip ?? null,
      type: p.type ?? null,
      notes: p.notes ?? null,
      lat: p.lat ?? null,
      lng: p.lng ?? null,
      portalShowMeasurements:show,
      measurementPolygons: show?(p.measurementPolygons as unknown[])??[]:[],
      measurementZones: show?(p.measurementPolygons as unknown[])??[]:[],
      serviceableAreaSqft: show?p.serviceableAreaSqft??null:null,
      sizeUnit: p.sizeUnit ?? "sqft",
    })),
  );
});

// ---------------------------------------------------------------------------
// GET /portal/alerts
// ---------------------------------------------------------------------------
router.get("/portal/alerts", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const rows = await db
    .select({ alert: customerAlertsTable, jobTitle: jobsTable.title })
    .from(customerAlertsTable)
    .leftJoin(jobsTable, eq(customerAlertsTable.jobId, jobsTable.id))
    .where(
      and(
        eq(customerAlertsTable.customerId, portalCustomerId),
        eq(customerAlertsTable.tenantId, portalTenantId),
      ),
    )
    .orderBy(desc(customerAlertsTable.createdAt));

  res.json(rows.map(r => formatPortalAlert(r.alert, r.jobTitle)));
});

// ---------------------------------------------------------------------------
// PATCH /portal/alerts/:id/respond
// ---------------------------------------------------------------------------
router.patch("/portal/alerts/:id/respond", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const alertId = parseInt(req.params.id, 10);
  const { action, customerResponse } = req.body as { action?: string; customerResponse?: string };

  if (!action || !["accept", "decline"].includes(action)) {
    res.status(400).json({ error: "action must be accept or decline" });
    return;
  }

  const [existing] = await db
    .select()
    .from(customerAlertsTable)
    .where(
      and(
        eq(customerAlertsTable.id, alertId),
        eq(customerAlertsTable.customerId, portalCustomerId),
        eq(customerAlertsTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!existing) {
    res.status(404).json({ error: "Alert not found" });
    return;
  }

  const [updated] = await db
    .update(customerAlertsTable)
    .set({
      status: action === "accept" ? "accepted" : "declined",
      customerResponse: customerResponse ?? null,
    })
    .where(eq(customerAlertsTable.id, alertId))
    .returning();

  const [job] = await db.select({ title: jobsTable.title }).from(jobsTable).where(eq(jobsTable.id, updated.jobId)).limit(1);

  // Notify the company by email — fire-and-forget, never blocks the response
  (async () => {
    try {
      const [tenantRow, customerRow] = await Promise.all([
        db.select().from(tenantsTable).where(eq(tenantsTable.id, portalTenantId)).limit(1),
        db.select({ name: customersTable.name, email: customersTable.email }).from(customersTable).where(eq(customersTable.id, portalCustomerId)).limit(1),
      ]);

      const tenant = tenantRow[0];
      const notifyTo = tenant?.businessEmail ?? null;
      if (!notifyTo) {
        logger.info({ tenantId: portalTenantId, alertId }, "No businessEmail configured — skipping alert-response notification");
        return;
      }

      const emailProviderConfig: EmailProviderConfig = {
        provider: (tenant?.emailProvider as "smtp" | "sendgrid" | "mailgun" | "resend" | "gmail" | null) ?? null,
        config: (tenant?.emailProviderConfig as Record<string, string>) ?? {},
        fromAddress: tenant?.businessEmail ?? (tenant?.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
      };

      const companyName = tenant?.name ?? "Your Company";
      const customerName = customerRow[0]?.name ?? "A customer";
      const customerEmail = customerRow[0]?.email ?? null;
      const jobTitle = job?.title ?? `Alert #${alertId}`;
      const responseLabel = action === "accept" ? "Accepted" : "Declined";

      const subject = `Customer ${responseLabel} an Alert — ${jobTitle}`;
      const body = [
        `A customer has responded to a job alert.`,
        "",
        `Customer:  ${customerName}${customerEmail ? ` <${customerEmail}>` : ""}`,
        `Job:       ${jobTitle}`,
        `Response:  ${responseLabel}`,
        customerResponse ? `Comments:  ${customerResponse}` : null,
        "",
        `— ${companyName} Portal`,
      ].filter(l => l !== null).join("\n");

      const result = await sendEmail(emailProviderConfig, notifyTo, subject, body);
      if (!result.success) {
        logger.warn({ tenantId: portalTenantId, alertId, error: result.error }, "Failed to send alert-response notification email");
      } else {
        logger.info({ tenantId: portalTenantId, alertId, to: notifyTo }, "Alert-response notification email sent");
      }
    } catch (err) {
      logger.error({ err }, "Unexpected error sending alert-response notification email");
    }
  })();

  res.json(formatPortalAlert(updated, job?.title ?? null));
});

// ---------------------------------------------------------------------------
// GET /portal/service-requests
// ---------------------------------------------------------------------------
router.get("/portal/service-requests", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const rows = await db
    .select({ job: jobsTable, propertyAddress: propertiesTable.address })
    .from(jobsTable)
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .where(
      and(
        eq(jobsTable.customerId, portalCustomerId),
        eq(jobsTable.tenantId, portalTenantId),
        eq(jobsTable.source, "portal"),
      ),
    )
    .orderBy(desc(jobsTable.createdAt));

  res.json(rows.map(r => formatPortalJob(r.job, r.propertyAddress)));
});

// ---------------------------------------------------------------------------
// GET /portal/schedule-deposit
router.get("/portal/schedule-deposit", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalTenantId } = req.portalLocals as PortalLocals;
  const [tenant] = await db.select({ paymentPolicy: tenantsTable.paymentPolicy }).from(tenantsTable).where(eq(tenantsTable.id, portalTenantId));
  const settings = readEstimateDepositSettings(tenant?.paymentPolicy);
  const enabled = schedulePaymentConfigured(settings);
  const requirement = settings.schedulePaymentRequirement === "prepayment" ? "prepayment before the work is done" : "deposit to get on the schedule";
  const threshold = (settings.schedulePaymentThreshold ?? 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const message = !enabled ? null
    : settings.schedulePaymentMode === "block"
      ? `Jobs of ${threshold} or more are not scheduled until the ${requirement} is paid. Jobs under that amount are scheduled without it.`
      : `Jobs of ${threshold} or more are held for ${settings.scheduleHoldHours} hours so the ${requirement} can be paid. Payment locks the time. If it is missed, the time reopens.`;
  res.json({ enabled, mode: settings.schedulePaymentMode, requirement: settings.schedulePaymentRequirement, threshold: settings.schedulePaymentThreshold, holdHours: settings.scheduleHoldHours, message });
});

// POST /portal/service-requests
// ---------------------------------------------------------------------------
router.post("/portal/service-requests", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const { propertyId, description, preferredDateStart, priority } = req.body as {
    propertyId?: number;
    description?: string;
    preferredDateStart?: string;
    priority?: string;
  };

  if (!propertyId || !description) {
    res.status(400).json({ error: "propertyId and description required" });
    return;
  }

  // Verify the property belongs to this portal customer and tenant (prevents IDOR)
  const [ownedProperty] = await db
    .select()
    .from(propertiesTable)
    .where(
      and(
        eq(propertiesTable.id, propertyId),
        eq(propertiesTable.customerId, portalCustomerId),
        eq(propertiesTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!ownedProperty) {
    res.status(404).json({ error: "Property not found" });
    return;
  }

  const validPriorities = ["low", "normal", "high", "urgent"];
  const resolvedPriority = priority && validPriorities.includes(priority) ? priority : "normal";
  // When no preferred date is given, use a far-future placeholder so the NOT NULL
  // constraint is satisfied. The job stays in pending status and won't appear on
  // the scheduled calendar; staff will set the real date when they assign it.
  const scheduledAt = preferredDateStart
    ? new Date(preferredDateStart)
    : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

  const [job] = await paymentGuardedJobInsert(db)
    .values({
      tenantId: portalTenantId,
      title: "Service Request",
      description: description ?? null,
      status: "pending",
      priority: resolvedPriority,
      customerId: portalCustomerId,
      propertyId,
      scheduledAt,
      totalAmount: 0,
      source: "portal",
    })
    .returning();

  // Fetch property address, tenant config, customer name, and staff users in parallel
  const [propRow, tenantRow, customerRow, staffUsers] = await Promise.all([
    db.select({ address: propertiesTable.address }).from(propertiesTable).where(eq(propertiesTable.id, propertyId)).limit(1),
    db.select().from(tenantsTable).where(eq(tenantsTable.id, portalTenantId)).limit(1),
    db.select({ name: customersTable.name, email: customersTable.email }).from(customersTable).where(eq(customersTable.id, portalCustomerId)).limit(1),
    db.select({ id: usersTable.id }).from(usersTable).where(and(eq(usersTable.tenantId, portalTenantId), ne(usersTable.role, "technician"))),
  ]);

  const propertyAddress = propRow[0]?.address ?? null;
  const customerName = customerRow[0]?.name ?? "A customer";

  // Fire-and-forget in-app notifications to all non-technician staff
  if (staffUsers.length > 0) {
    db.insert(taskNotificationsTable).values(
      staffUsers.map(u => ({
        tenantId: portalTenantId,
        recipientUserId: u.id,
        taskId: null,
        type: "portal_request",
        message: `${customerName} submitted a service request${propertyAddress ? ` for ${propertyAddress}` : ""} (Job #${job.id})`,
        linkPath: `/schedule?jobId=${job.id}`,
        isRead: false,
      }))
    ).catch(err => logger.error({ err }, "Failed to insert portal request notifications"));
    void import("../lib/staffWebPush").then(({ notifyStaffAlertPhones }) => notifyStaffAlertPhones({
      tenantId: portalTenantId,
      recipientUserIds: staffUsers.map((u) => u.id),
      eventKey: `portal-request:${job.id}`,
      title: `${customerName} requested information`,
      body: `Service request for Job #${job.id}`,
      url: `/schedule?jobId=${job.id}`,
      data: { type: "portal_request", jobId: job.id },
    })).catch((err) => logger.error({ err }, "Failed to send portal request phone alerts"));
  }

  // Create an internal task for admin_office so the request shows in the task list (fire-and-forget)
  if (staffUsers.length > 0) {
    db.insert(internalTasksTable).values({
      tenantId: portalTenantId,
      title: `Portal Request — ${customerName}`,
      description: `${propertyAddress ? `Property: ${propertyAddress}\n` : ""}${description}`,
      taskType: "custom",
      createdById: staffUsers[0].id,
      assignedToRole: "admin_office",
      priority: resolvedPriority,
      status: "open",
      contextType: "job",
      contextId: job.id,
    }).catch(err => logger.error({ err }, "Failed to create internal task for portal request"));
  }

  // Send notification email to the tenant — fire-and-forget, never blocks the response
  (async () => {
    try {
      const tenant = tenantRow[0];
      const notifyTo = tenant?.businessEmail ?? null;
      if (!notifyTo) {
        logger.info({ tenantId: portalTenantId, jobId: job.id }, "No businessEmail configured — skipping service-request notification");
        return;
      }

      const emailProviderConfig: EmailProviderConfig = {
        provider: (tenant?.emailProvider as "smtp" | "sendgrid" | "mailgun" | "resend" | "gmail" | null) ?? null,
        config: (tenant?.emailProviderConfig as Record<string, string>) ?? {},
        fromAddress: tenant?.businessEmail ?? (tenant?.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
      };

      const companyName = tenant?.name ?? "Your Company";
      const customerEmail = customerRow[0]?.email ?? null;
      const preferredDate = preferredDateStart
        ? new Date(preferredDateStart).toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })
        : "No preference specified";

      const subject = `New Service Request — ${customerName}`;
      const body = [
        `A new service request has been submitted through the customer portal.`,
        "",
        `Customer:         ${customerName}${customerEmail ? ` <${customerEmail}>` : ""}`,
        `Property Address: ${propertyAddress ?? "Not specified"}`,
        `Preferred Date:   ${preferredDate}`,
        "",
        "Request Details:",
        description,
        "",
        `This request has been saved as Job #${job.id} in ${companyName}.`,
        "",
        `— ${companyName} Portal`,
      ].join("\n");

      const result = await sendEmail(emailProviderConfig, notifyTo, subject, body);
      if (!result.success) {
        logger.warn({ tenantId: portalTenantId, jobId: job.id, error: result.error }, "Failed to send service-request notification email");
      } else {
        logger.info({ tenantId: portalTenantId, jobId: job.id, to: notifyTo }, "Service-request notification email sent");
      }
    } catch (err) {
      logger.error({ err }, "Unexpected error sending service-request notification email");
    }
  })();

  res.status(201).json(formatPortalJob(job, propertyAddress));
});

// ---------------------------------------------------------------------------
// POST /portal/storage/uploads/request-url
// ---------------------------------------------------------------------------
router.post("/portal/storage/uploads/request-url", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalTenantId } = req.portalLocals as PortalLocals;
  const { name, size, contentType } = req.body as { name?: string; size?: number; contentType?: string };

  if (!name || !size || !contentType) {
    res.status(400).json({ error: "name, size, and contentType are required" });
    return;
  }

  if (!contentType.startsWith("image/")) {
    res.status(400).json({ error: "Only image uploads are allowed from the portal" });
    return;
  }

  const MAX_SIZE = 10 * 1024 * 1024; // 10 MB
  if (size > MAX_SIZE) {
    res.status(400).json({ error: "File size must not exceed 10 MB" });
    return;
  }

  try {
    const uploadURL = await objectStorageService.getObjectEntityUploadURL();
    const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);

    // Record the intent BEFORE returning the URL so the subsequent media POST
    // can verify this tenant is the one that minted the path.
    registerUploadIntent(objectPath, portalTenantId);

    // Stamp tenant ownership at mint time (best-effort — object doesn't exist yet)
    try {
      await objectStorageService.trySetObjectEntityAclPolicy(objectPath, {
        owner: String(portalTenantId),
        visibility: "private",
      });
    } catch {
      // Non-fatal: ObjectNotFoundError is expected before the PUT completes
    }

    res.json({ uploadURL, objectPath, metadata: { name, size, contentType } });
  } catch (err) {
    logger.error({ err }, "Error generating portal upload URL");
    res.status(500).json({ error: "Failed to generate upload URL" });
  }
});

// ---------------------------------------------------------------------------
// POST /portal/property/:id/media
// ---------------------------------------------------------------------------
router.post("/portal/property/:id/media", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const propertyId = Number(req.params.id);

  // Verify property belongs to this customer
  const [property] = await db
    .select({ id: propertiesTable.id })
    .from(propertiesTable)
    .where(and(
      eq(propertiesTable.id, propertyId),
      eq(propertiesTable.tenantId, portalTenantId),
      eq(propertiesTable.customerId, portalCustomerId),
    ))
    .limit(1);

  if (!property) {
    res.status(404).json({ error: "Property not found" });
    return;
  }

  const { fileKey, fileUrl, mimeType, sizeBytes, caption } = req.body as {
    fileKey?: string; fileUrl?: string; mimeType?: string;
    sizeBytes?: number; caption?: string;
  };

  if (!fileKey || !fileUrl || !mimeType || !sizeBytes) {
    res.status(400).json({ error: "fileKey, fileUrl, mimeType, sizeBytes are required" });
    return;
  }

  if (!mimeType.startsWith("image/")) {
    res.status(400).json({ error: "Only image uploads are allowed from the portal" });
    return;
  }

  const MAX_SIZE = 10 * 1024 * 1024;
  if (Number(sizeBytes) > MAX_SIZE) {
    res.status(400).json({ error: "File size must not exceed 10 MB" });
    return;
  }

  // Normalize the fileKey (client may send the raw GCS URL or the /objects/... path)
  const normalizedFileKey = objectStorageService.normalizeObjectEntityPath(fileKey);

  // Verify this objectPath was minted by this tenant's portal upload session.
  // consumeUploadIntent is one-time-use and checks tenantId, preventing cross-tenant
  // object registration and replay attacks.
  if (!consumeUploadIntent(normalizedFileKey, portalTenantId)) {
    logger.warn({ portalTenantId, fileKey: normalizedFileKey }, "Portal media POST: fileKey not found in upload intents — possible cross-tenant or stale upload attempt");
    res.status(403).json({ error: "Upload not authorized. Please retry the upload." });
    return;
  }

  const [attachment] = await db
    .insert(mediaAttachmentsTable)
    .values({
      tenantId: portalTenantId,
      entityType: "property",
      entityId: propertyId,
      fileKey: normalizedFileKey,
      fileUrl: normalizedFileKey,
      mimeType,
      sizeBytes: Number(sizeBytes),
      caption: caption ?? null,
      isCover: false,
      createdBy: null,
      source: "customer",
    })
    .returning();

  res.status(201).json(attachment);
});

// ---------------------------------------------------------------------------
// GET /portal/property/:id/media
// ---------------------------------------------------------------------------
router.get("/portal/property/:id/media", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals;
  const propertyId = Number(req.params.id);

  // Verify property belongs to this customer
  const [property] = await db
    .select({ id: propertiesTable.id })
    .from(propertiesTable)
    .where(and(
      eq(propertiesTable.id, propertyId),
      eq(propertiesTable.tenantId, portalTenantId),
      eq(propertiesTable.customerId, portalCustomerId),
    ))
    .limit(1);

  if (!property) {
    res.status(404).json({ error: "Property not found" });
    return;
  }

  const media = await db
    .select()
    .from(mediaAttachmentsTable)
    .where(and(
      eq(mediaAttachmentsTable.tenantId, portalTenantId),
      eq(mediaAttachmentsTable.entityType, "property"),
      eq(mediaAttachmentsTable.entityId, propertyId),
    ))
    .orderBy(mediaAttachmentsTable.createdAt);

  // Include signed read URLs so portal <img> elements can display without custom headers
  const mediaWithUrls = await Promise.all(
    media.map(async (row) => {
      let signedUrl: string | null = null;
      try {
        signedUrl = await objectStorageService.generateSignedReadUrl(row.fileKey);
      } catch { /* non-fatal in local dev */ }
      return { ...row, signedUrl };
    }),
  );

  res.json(mediaWithUrls);
});

// ---------------------------------------------------------------------------
// GET /portal/plans
// ---------------------------------------------------------------------------
router.get("/portal/plans", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const rows = await db
    .select({ plan: customerPlansTable, propertyAddress: propertiesTable.address })
    .from(customerPlansTable)
    .leftJoin(propertiesTable, eq(customerPlansTable.propertyId, propertiesTable.id))
    .where(
      and(
        eq(customerPlansTable.customerId, portalCustomerId),
        eq(customerPlansTable.tenantId, portalTenantId),
        ne(customerPlansTable.status, "cancelled"),
      ),
    )
    .orderBy(desc(customerPlansTable.createdAt));

  res.json(rows.map(r => formatPortalPlan(r.plan, r.propertyAddress)));
});

// ---------------------------------------------------------------------------
// GET /portal/plans/:id
// ---------------------------------------------------------------------------
router.get("/portal/plans/:id", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const planId = Number(req.params.id);

  const [row] = await db
    .select({ plan: customerPlansTable, propertyAddress: propertiesTable.address })
    .from(customerPlansTable)
    .leftJoin(propertiesTable, eq(customerPlansTable.propertyId, propertiesTable.id))
    .where(
      and(
        eq(customerPlansTable.id, planId),
        eq(customerPlansTable.customerId, portalCustomerId),
        eq(customerPlansTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!row) {
    res.status(404).json({ error: "Plan not found" });
    return;
  }

  const visits = await db
    .select({ job: jobsTable, assigneeName: usersTable.name })
    .from(jobsTable)
    .leftJoin(usersTable, eq(jobsTable.assigneeId, usersTable.id))
    .where(and(eq(jobsTable.tenantId, portalTenantId), eq(jobsTable.planId, planId)))
    .orderBy(jobsTable.scheduledAt);

  const billingHistory = await db
    .select()
    .from(invoicesTable)
    .where(and(eq(invoicesTable.tenantId, portalTenantId), eq(invoicesTable.planId, planId)))
    .orderBy(sql`${invoicesTable.createdAt} DESC`);

  res.json({
    ...formatPortalPlan(row.plan, row.propertyAddress),
    visits: visits.map(v => ({
      id: v.job.id,
      title: v.job.title,
      status: v.job.status,
      scheduledAt: v.job.scheduledAt.toISOString(),
      assigneeName: v.assigneeName ?? null,
    })),
    billingHistory: billingHistory.map(i => ({
      id: i.id,
      invoiceNumber: i.invoiceNumber,
      status: i.status,
      total: i.total,
      dueDate: i.dueDate?.toISOString() ?? null,
      paidAt: i.paidAt?.toISOString() ?? null,
      createdAt: i.createdAt.toISOString(),
      // Include the first line item description so the customer can see
      // area-resolved pricing notes (e.g. "Resolved from property area (8,200 sqft)").
      lineItemNote: (() => {
        const items = (i.lineItems as Array<{ description?: string }> | null) ?? [];
        return items[0]?.description ?? null;
      })(),
    })),
  });
});

// ---------------------------------------------------------------------------
// PATCH /portal/plans/:id — toggle autoRenew only
// ---------------------------------------------------------------------------
router.patch("/portal/plans/:id", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const planId = Number(req.params.id);
  const { autoRenew } = req.body as { autoRenew?: boolean };

  if (typeof autoRenew !== "boolean") {
    res.status(400).json({ error: "autoRenew (boolean) is required" });
    return;
  }

  const [existing] = await db
    .select({ id: customerPlansTable.id })
    .from(customerPlansTable)
    .where(
      and(
        eq(customerPlansTable.id, planId),
        eq(customerPlansTable.customerId, portalCustomerId),
        eq(customerPlansTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!existing) {
    res.status(404).json({ error: "Plan not found" });
    return;
  }

  const [updated] = await db
    .update(customerPlansTable)
    .set({ autoRenew })
    .where(eq(customerPlansTable.id, planId))
    .returning();

  const [prop] = await db
    .select({ address: propertiesTable.address })
    .from(propertiesTable)
    .where(eq(propertiesTable.id, updated.propertyId))
    .limit(1);

  res.json(formatPortalPlan(updated, prop?.address ?? null));
});

// ---------------------------------------------------------------------------
// POST /portal/invoices/:id/pay-session
// Creates a Stripe Checkout session for a pending/overdue invoice.
// ---------------------------------------------------------------------------
router.get("/portal/invoices/:id/payment-options", requirePortalAuth, async (req: any,res):Promise<void> => {
  const {portalCustomerId,portalTenantId}=req.portalLocals as PortalLocals;
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<=0){res.status(400).json({error:"Invalid invoice"});return;}
  const [invoice]=await db.select().from(invoicesTable).where(and(eq(invoicesTable.id,id),eq(invoicesTable.tenantId,portalTenantId),eq(invoicesTable.customerId,portalCustomerId)));
  if(!invoice || invoice.status==="draft" || ["void","cancelled"].includes(invoice.status)){res.status(404).json({error:"Invoice not found"});return;}
  res.json(await invoicePaymentOptions(invoice));
});
router.post("/portal/invoices/:id/pay-session", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const invoiceId = parseInt(req.params.id, 10);
  if (req.body.saveCard !== undefined && typeof req.body.saveCard !== "boolean") {res.status(400).json({error:"Invalid save-card choice"});return;}
  const saveCard = req.body.saveCard !== false;
  if(!validCardChoice(req.body)){res.status(400).json({error:"Choose whether to save your card and authorize future invoice payments."});return;}
  const method = req.body.method;
  if (method !== undefined && method !== "card" && method !== "us_bank_account") {
    res.status(400).json({ error: "Choose card or bank." }); return;
  }
  const { returnUrl } = req.body as { returnUrl?: string };

  if (!returnUrl) {
    res.status(400).json({ error: "returnUrl is required" });
    return;
  }

  // Verify invoice belongs to this customer and is unpaid
  const [invoice] = await db
    .select()
    .from(invoicesTable)
    .where(
      and(
        eq(invoicesTable.id, invoiceId),
        eq(invoicesTable.customerId, portalCustomerId),
        eq(invoicesTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!invoice) {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }

  if (invoice.status !== "sent" && invoice.status !== "overdue") {
    res.status(400).json({ error: "Invoice is not payable" });
    return;
  }

  const stripe = getStripeClient();
  if (!stripe) {
    res.status(402).json({ error: "Online payments are not configured. Please contact the office." });
    return;
  }

  const amountCents = Math.round(invoiceBalance(invoice) * 100);
  if (amountCents <= 0) {
    res.status(400).json({ error: "Invoice total must be greater than zero" });
    return;
  }

  const successUrl = returnUrl.includes("?")
    ? `${returnUrl}&payment=success`
    : `${returnUrl}?payment=success`;

  try {
    const [payer] = await db.select().from(customersTable).where(and(eq(customersTable.id,portalCustomerId),eq(customersTable.tenantId,portalTenantId)));
    if (!payer) {res.status(404).json({error:"Customer not found"});return;}
    const {ensureStripeCustomer} = await import("../lib/stripe");
    const stripeCustomerId = await ensureStripeCustomer(payer.id,payer.name,payer.email,payer.stripeCustomerId);
    const session = await invoiceCheckout(portalTenantId,portalCustomerId,invoiceId,saveCard,await tenantPortalHref(portalTenantId, `/portal/invoices/${invoiceId}`, req), method);
    res.json(session);
  } catch (err) {
    logger.error({ err, invoiceId }, "Stripe Checkout session creation failed");
    res.status(500).json({ error: "Failed to create payment session. Please try again." });
  }
});

// ---------------------------------------------------------------------------
// POST /portal/stripe-webhook
// Stripe sends signed events here. No portal auth — verified by signature.
// ---------------------------------------------------------------------------
router.post("/portal/stripe-webhook", async (req: any, res): Promise<void> => {
  const webhookSecret = process.env["STRIPE_WEBHOOK_SECRET"];
  if (!webhookSecret) {
    logger.warn("STRIPE_WEBHOOK_SECRET not set — rejecting webhook");
    res.status(400).json({ error: "Webhook not configured" });
    return;
  }

  const sig = req.headers["stripe-signature"] as string | undefined;
  if (!sig) {
    res.status(400).json({ error: "Missing stripe-signature header" });
    return;
  }

  const rawBody: Buffer | undefined = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!rawBody) {
    res.status(400).json({ error: "Raw body unavailable" });
    return;
  }

  const stripe = getStripeClient();
  if (!stripe) {
    res.status(400).json({ error: "Stripe not configured" });
    return;
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
  } catch (err) {
    logger.warn({ err }, "Stripe webhook signature verification failed");
    res.status(400).json({ error: "Invalid webhook signature" });
    return;
  }

  try {
    if(event.account){res.json({received:true});return;}
    if(await handlePlatformBillingEvent(event)){res.json({received:true});return;}
    if(event.type==="payment_intent.processing" || event.type==="payment_intent.payment_failed" || event.type==="payment_intent.canceled") {
      const intent=event.data.object;
      await recordInvoiceBankEvent({metadata:intent.metadata,payment_intent:intent.id},
        event.type==="payment_intent.processing"?"processing":"failed");
    }
    if(event.type==="checkout.session.async_payment_failed")await recordInvoiceBankEvent(event.data.object,"failed");
    if(event.type==="charge.dispute.created")await recordInvoiceBankReturn(event.data.object);
  } catch(error) {
    logger.error({error},"Invoice bank payment event needs retry");
    res.status(500).json({error:"Payment update needs retry"});return;
  }
  if(event.type==="payment_intent.succeeded"){
    const intent=event.data.object;
    if(intent.metadata?.invoiceId){
      try {
        await settleInvoiceCheckout({
          id:`intent:${intent.id}`,payment_status:"paid",payment_intent:intent.id,customer:intent.customer,
          amount_total:intent.amount_received,metadata:{...intent.metadata,saveCard:"false"},
        });
      }catch(error){logger.error({error},"Invoice payment settlement needs retry");res.status(500).json({error:"Settlement needs retry"});return;}
    }
    if(intent.metadata?.platform_payments==="v1"){
      try{await recordPlatformPayment(intent.id);}catch(error){logger.error({error},"Platform payout recording needs retry");res.status(500).json({error:"Payout recording needs retry"});return;}
    }
  }
  if(event.type==="checkout.session.expired"){
    await db.execute(sql`UPDATE invoice_card_attempts SET status='failed',updated_at=now()
      WHERE checkout_session_id=${event.data.object.id} AND status='checkout_open'`);
  }
  if (event.type === "checkout.session.completed" || event.type==="checkout.session.async_payment_succeeded") {
    const session = event.data.object;
    const invoiceId = session.metadata?.invoiceId ? parseInt(session.metadata.invoiceId, 10) : null;
    const tenantId = session.metadata?.tenantId ? parseInt(session.metadata.tenantId, 10) : null;

    if (!invoiceId || !tenantId) {
      logger.warn({ sessionId: session.id }, "Stripe webhook: missing invoiceId/tenantId in metadata");
      res.json({ received: true });
      return;
    }

    if (session.payment_status === "paid") {
      try {
        await settleInvoiceCheckout(session);

        // Fire-and-forget: push payment record to QuickBooks if connected
        syncInvoicePaymentToQBO(tenantId, invoiceId).catch(err =>
          logger.error({ err, invoiceId }, "QB sync fire-and-forget error (Stripe webhook)"),
        );
      } catch (err) {
        logger.error({ err, invoiceId }, "Failed to mark invoice as paid");
        // Settlement and saved-card writes are idempotent; let Stripe retry a
        // transient failure instead of silently losing the payment/card record.
        res.status(500).json({error:"Payment settlement needs retry"});
        return;
      }
    } else {
      try { await recordInvoiceBankEvent(session,"processing"); }
      catch(error){logger.error({error},"Pending bank payment update needs retry");res.status(500).json({error:"Payment update needs retry"});return;}
    }
  }

  res.json({ received: true });
});

// ---------------------------------------------------------------------------
// POST /portal/plans/:id/cancel-request
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// GET /portal/estimates
// ---------------------------------------------------------------------------
router.get("/portal/estimates", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const storedRows = await db
    .select()
    .from(estimatesTable)
    .where(
      and(
        eq(estimatesTable.customerId, portalCustomerId),
        eq(estimatesTable.tenantId, portalTenantId),
        ne(estimatesTable.status, "draft" as string),
        isNull(estimatesTable.archivedAt),
      ),
    )
    .orderBy(desc(estimatesTable.createdAt));

  const rows = await Promise.all(storedRows.map(estimate => estimatePaymentTerms(db, estimate)));
  res.json(
    rows.map(e => ({
      id: e.id,
      title: `Estimate #${e.id}`,
      status: e.status,
      total: e.total,
      subtotal: e.subtotal,
      tax: e.tax,
      createdAt: e.createdAt.toISOString(),
      expiresAt: e.expiresAt ? e.expiresAt.toISOString() : null,
      publicToken: e.approvalToken,
      paymentRequirement: e.paymentRequirement ?? "none",
      depositValue: e.depositValue ?? null,
      depositPaidAt: e.depositPaidAt ? e.depositPaidAt.toISOString() : null,
    })),
  );
});

// ---------------------------------------------------------------------------
// GET /portal/estimates/:id  — full detail with optional line-item flags
// ---------------------------------------------------------------------------
router.get("/portal/estimates/:id", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const estimateId = parseInt(req.params.id, 10);
  if (isNaN(estimateId)) { res.status(400).json({ error: "Invalid id" }); return; }

  let [estimate] = await db
    .select()
    .from(estimatesTable)
    .where(and(
      eq(estimatesTable.id, estimateId),
      eq(estimatesTable.customerId, portalCustomerId),
      eq(estimatesTable.tenantId, portalTenantId),
      ne(estimatesTable.status, "draft" as string),
      isNull(estimatesTable.archivedAt),
    ))
    .limit(1);

  if (!estimate) { res.status(404).json({ error: "Estimate not found" }); return; }
  await recordDocumentView(req, { tenantId: portalTenantId, documentType: "estimate", documentId: estimate.id, customerId: portalCustomerId, source: "portal" });
  estimate = await estimatePaymentTerms(db, estimate);

  type RawItem = { id?: string; description?: string; qty?: number; quantity?: number; unitPrice?: number; markup?: number; discount?: number; isOptional?: boolean; optionalPitchLine?: string | null; acceptedByCustomer?: boolean; groupId?: string | null; kind?: string | null; unit?: string | null };
  const lineItems = ((estimate.lineItems as RawItem[]) ?? []).map((item, idx) => {
    const qty = item.qty ?? item.quantity ?? 1;
    const unit = item.unitPrice ?? 0;
    return {
      idx,
      itemId: item.id ?? null,
      description: item.description ?? "",
      quantity: qty,
      unit: item.kind === "custom" ? item.unit ?? null : null,
      unitPrice: unit,
      total: Math.round(lineExtendedPrice(item) * 100) / 100,
      isOptional: item.isOptional ?? false,
      optionalPitchLine: item.optionalPitchLine ?? null,
      acceptedByCustomer: item.acceptedByCustomer ?? true,
      groupId: item.groupId ?? null,
    };
  });

  const paymentRequirement = estimate.paymentRequirement ?? "none";
  const depositValue = estimate.depositValue ?? null;
  const total = estimate.total ?? 0;
  const depositAmount = acceptanceAmount(paymentRequirement, depositValue, total);

  res.json({
    id: estimate.id,
    title: `Estimate #${estimate.id}`,
    declineReasonOptions: (await db.select({ reasons: tenantsTable.estimateDeclineReasons }).from(tenantsTable).where(eq(tenantsTable.id, estimate.tenantId)))[0]?.reasons ?? [],
    status: estimate.status,
    description: null,
    subtotal: estimate.subtotal,
    tax: estimate.tax,
    total: estimate.total,
    lineItems,
    estimatedDurationMin: estimate.estimatedDurationMin ?? null,
    expiresAt: estimate.expiresAt ? estimate.expiresAt.toISOString() : null,
    createdAt: estimate.createdAt.toISOString(),
    publicToken: estimate.approvalToken ?? null,
    paymentRequirement,
    depositValue,
    depositPaidAt: estimate.depositPaidAt ? estimate.depositPaidAt.toISOString() : null,
    depositAmount,
  });
});

// ---------------------------------------------------------------------------
// PATCH /portal/estimates/:id/optional-items  — save customer's opt-in choices
// ---------------------------------------------------------------------------
router.patch("/portal/estimates/:id/optional-items", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const estimateId = parseInt(req.params.id, 10);
  if (isNaN(estimateId)) { res.status(400).json({ error: "Invalid id" }); return; }

  const { selections } = req.body as { selections: boolean[] };
  if (!Array.isArray(selections)) { res.status(400).json({ error: "selections must be an array" }); return; }

  const [estimate] = await db
    .select({ lineItems: estimatesTable.lineItems, depositPaidAt: estimatesTable.depositPaidAt })
    .from(estimatesTable)
    .where(and(
      eq(estimatesTable.id, estimateId),
      eq(estimatesTable.customerId, portalCustomerId),
      eq(estimatesTable.tenantId, portalTenantId),
      eq(estimatesTable.status, "sent" as string),
    ))
    .limit(1);

  if (!estimate) { res.status(404).json({ error: "Estimate not found or not editable" }); return; }

  // Once a deposit has been collected the optional-item selection is locked to the
  // snapshot used when computing the charge. Any change would create a mismatch
  // between what was paid and what is ultimately approved.
  if (estimate.depositPaidAt) {
    res.status(409).json({ error: "Optional items cannot be changed after payment has been collected for this estimate." });
    return;
  }

  type RawItem = Record<string, unknown> & { isOptional?: boolean; groupId?: string | null; acceptedByCustomer?: boolean };
  // Apply the customer's boolean selections
  const withSelections = ((estimate.lineItems as RawItem[]) ?? []).map((item, idx) => {
    if (item.isOptional && idx < selections.length) {
      return { ...item, acceptedByCustomer: selections[idx] };
    }
    return item;
  });

  // Enforce mutual exclusivity: for each group, keep only the first accepted item
  const acceptedGroups = new Set<string>();
  const updated = withSelections.map(item => {
    if (!item.isOptional || !item.groupId || !item.acceptedByCustomer) return item;
    if (acceptedGroups.has(item.groupId)) return { ...item, acceptedByCustomer: false };
    acceptedGroups.add(item.groupId);
    return item;
  });

  // Use raw SQL to bypass Drizzle jsonb mapper quirks.
  // Gate on status = 'sent' AND deposit_paid_at IS NULL so a stale in-flight PATCH
  // cannot overwrite an already-approved estimate or one whose deposit was just collected.
  const result = await db.execute(
    sql`UPDATE estimates SET line_items = ${JSON.stringify(updated)}::jsonb WHERE id = ${estimateId} AND tenant_id = ${portalTenantId} AND status = 'sent' AND deposit_paid_at IS NULL`
  );
  const rowsAffected = (result as any).rowCount ?? 0;
  if (rowsAffected === 0) {
    res.status(409).json({ error: "Estimate is no longer open for editing" });
    return;
  }

  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// POST /portal/estimates/:id/pay-deposit
// Charges the customer's saved card for the deposit/full amount required on
// acceptance.  Call this BEFORE the /public/estimates/:token/respond endpoint.
// ---------------------------------------------------------------------------
export const payEstimateDeposit = async (req: any, res: import("express").Response): Promise<void> => {
  if(req.body?.saveCard!==undefined && !validCardChoice(req.body)){res.status(400).json({error:"Review the card-saving authorization."});return;}
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const estimateId = parseInt(req.params.id, 10);
  if (isNaN(estimateId)) { res.status(400).json({ error: "Invalid id" }); return; }

  let [estimate] = await db
    .select()
    .from(estimatesTable)
    .where(and(
      eq(estimatesTable.id, estimateId),
      eq(estimatesTable.customerId, portalCustomerId),
      eq(estimatesTable.tenantId, portalTenantId),
      eq(estimatesTable.status, "sent" as string),
    ))
    .limit(1);

  if (!estimate) { res.status(404).json({ error: "Estimate not found or not open" }); return; }
  estimate = await estimatePaymentTerms(db, estimate);
  if (estimate.expiresAt && estimate.expiresAt < new Date()) {
    res.status(410).json({ error: "Estimate has expired" });
    return;
  }
  if (estimate.depositPaidAt) {
    // A retry after provider cleanup/save failed must finish that work without
    // collecting the deposit a second time.
    const [payer]=await db.select().from(customersTable).where(and(eq(customersTable.id,portalCustomerId),eq(customersTable.tenantId,portalTenantId)));
    const methodId=req.body?.paymentMethodId;
    if(methodId && req.body?.saveCard===false && methodId!==payer?.stripeDefaultPaymentMethodId){
      const provider=getStripeClient();
      if(!provider){res.status(503).json({error:"Payment was collected; card cleanup needs retry."});return;}
      const method=await provider.paymentMethods.retrieve(methodId);
      const owner=typeof method.customer==="string"?method.customer:method.customer?.id;
      if(owner===payer?.stripeCustomerId)await provider.paymentMethods.detach(methodId);
    }
    if(methodId && req.body?.saveCard===true && req.body?.authorizationAccepted===true)
      await authorizeSavedCard(portalTenantId,portalCustomerId,methodId,`estimate-deposit:${estimateId}`);
    res.json({ ok: true, alreadyPaid: true,chargedAmount:estimate.depositChargedAmount??0,paymentIntentId:estimate.depositPaymentIntentId??undefined });
    return;
  }

  const paymentRequirement = estimate.paymentRequirement ?? "none";
  if (paymentRequirement === "none") {
    res.status(400).json({ error: "This estimate has no payment requirement" });
    return;
  }

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, portalTenantId));
  if (!tenant?.stripeEnabled) {
    res.status(400).json({ error: "Payments are not enabled for this account. Contact your service provider." });
    return;
  }

  const stripe = getStripeClient();
  if (!stripe) { res.status(503).json({ error: "Payment system unavailable" }); return; }

  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, portalCustomerId), eq(customersTable.tenantId, portalTenantId)));
  if (!customer) { res.status(404).json({ error: "Customer not found" }); return; }

  // Recompute totals from the current accepted line-item selections rather than
  // the stale stored estimate.total.  The customer may have toggled optional add-ons
  // since the estimate was last saved, so the stored total can be outdated.
  // This mirrors the same logic used by the public respond endpoint so the deposit
  // matches the amount the customer will actually be invoiced.
  type RawLineItem = Record<string, unknown> & {
    isOptional?: boolean; groupId?: string | null; acceptedByCustomer?: boolean;
    qty?: number; unitPrice?: number; markup?: number; discount?: number;
  };
  const rawItems = (estimate.lineItems as RawLineItem[]) ?? [];
  const countedDepositGroups = new Set<string>();
  let computedTotal = 0;
  for (const item of rawItems) {
    if (item.isOptional && !item.acceptedByCustomer) continue;
    if (item.isOptional && item.groupId) {
      if (countedDepositGroups.has(item.groupId)) continue;
      countedDepositGroups.add(item.groupId);
    }
    computedTotal += lineExtendedPrice({ ...item, qty: item.qty ?? 1 });
  }

  const depositAmount = acceptanceAmount(paymentRequirement, estimate.depositValue, computedTotal);

  if (depositAmount <= 0) {
    res.status(400).json({ error: "Deposit amount is zero — nothing to charge" });
    return;
  }

  // Get or create the Stripe customer
  const { ensureStripeCustomer } = await import("../lib/stripe");
  const stripeCustomerId = await ensureStripeCustomer(portalCustomerId, customer.name, customer.email, customer.stripeCustomerId);

  const paymentMethodId = req.body?.paymentMethodId ?? customer.stripeDefaultPaymentMethodId;
  if (!paymentMethodId) {
    res.status(422).json({ error: "No saved payment method. Please add a card first.", requiresCard: true });
    return;
  }

  // Attach payment method to the stripe customer if needed (in case a new PM was just set up)
  try {
    const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
    if (!pm.customer) {
      await stripe.paymentMethods.attach(paymentMethodId, { customer: stripeCustomerId });
    } else if (pm.customer !== stripeCustomerId) {
      res.status(422).json({ error: "Payment method belongs to a different customer" });
      return;
    }
  } catch (err: any) {
    logger.error({ err, estimateId }, "Failed to retrieve/attach payment method for deposit");
    res.status(422).json({ error: "Invalid payment method" });
    return;
  }

  // Snapshot the accepted line-items now (before charging) so the idempotency key
  // encodes the exact selection set and the atomic conditional UPDATE can verify
  // the DB hasn't changed between our read and write.
  const lineItemsSnapshot = JSON.stringify(rawItems);

  // Build an idempotency key that includes a hash of the current line-items
  // snapshot so each selection is keyed independently.  This means a retry after
  // a selection-race refund with the *same* selections will return Stripe's cached
  // (but refunded) PI — we detect that below and re-issue with a fresh key.
  const lineItemsHash = crypto.createHash("sha256").update(lineItemsSnapshot).digest("hex").slice(0, 12);
  const depositCents = Math.round(depositAmount * 100);
  const feeCents = cardFeeCents(cardFeeRule(tenant), depositCents);
  const chargeCents = depositCents + feeCents;
  const baseIdempotencyKey = `deposit-est-${estimateId}-cust-${portalCustomerId}-${lineItemsHash}-fee${feeCents}`;

  const piParams = {
    amount: chargeCents,
    currency: "usd",
    customer: stripeCustomerId,
    payment_method: paymentMethodId,
    confirm: true,
    off_session: true,
    description: feeCents > 0 ? `Deposit for Estimate #${estimateId} plus card fee` : `Deposit for Estimate #${estimateId}`,
    metadata: { estimateId: String(estimateId), tenantId: String(portalTenantId), cardFeeCents: String(feeCents),
      ...await platformPaymentMetadata(portalTenantId, chargeCents) },
    expand: ["latest_charge"],
  } as const;

  let pi: Awaited<ReturnType<typeof stripe.paymentIntents.create>>;
  try {
    pi = await stripe.paymentIntents.create(piParams as any, { idempotencyKey: baseIdempotencyKey });
  } catch (err: any) {
    logger.error({ err, estimateId }, "Stripe PaymentIntent creation failed for deposit");
    const msg = err?.raw?.message ?? err?.message ?? "Payment failed";
    res.status(402).json({ error: msg });
    return;
  }

  // The idempotency cache may return a PI that was previously refunded (when the
  // conditional DB update failed and we issued a refund).  Detect this via the
  // expanded latest_charge.refunded flag and re-issue with a fresh, non-cached key.
  const lc = pi.latest_charge;
  const wasRefunded = lc && typeof lc === "object" && "refunded" in lc && (lc as { refunded: boolean }).refunded;
  if (wasRefunded) {
    const freshKey = `${baseIdempotencyKey}-reissue-${Date.now()}`;
    try {
      pi = await stripe.paymentIntents.create(piParams as any, { idempotencyKey: freshKey });
    } catch (err: any) {
      logger.error({ err, estimateId }, "Stripe PI re-issue failed after refund detection");
      const msg = err?.raw?.message ?? err?.message ?? "Payment failed";
      res.status(402).json({ error: msg });
      return;
    }
  }

  if (pi.status !== "succeeded") {
    res.status(402).json({ error: "Payment did not succeed. Please check your card details.", stripeStatus: pi.status });
    return;
  }

  // Persist deposit collected using an atomic conditional UPDATE that validates the
  // line-items snapshot hasn't changed since we computed the charge amount.
  // This closes the race between pay-deposit reading selections and an optional-items
  // PATCH that commits just before our write.  The JSONB equality operator normalises
  // key order, so the comparison is reliable regardless of serialisation order.
  const now = new Date();
  const updateResult = await db.execute(
    sql`UPDATE estimates
        SET deposit_paid_at = ${now.toISOString()}::timestamptz,
            deposit_payment_intent_id = ${pi.id},
            deposit_charged_amount = ${depositAmount},
            payment_requirement = ${paymentRequirement},
            deposit_value = ${estimate.depositValue}
        WHERE id = ${estimateId}
          AND tenant_id = ${portalTenantId}
          AND status = 'sent'
          AND deposit_paid_at IS NULL
          AND line_items = ${lineItemsSnapshot}::jsonb`
  );
  const rowsUpdated = (updateResult as any).rowCount ?? 0;

  if (rowsUpdated === 0) {
    // Either selections changed between our read and the UPDATE, or a concurrent
    // request already recorded the payment.  Determine which case we're in.
    const [fresh] = await db
      .select({ depositPaidAt: estimatesTable.depositPaidAt })
      .from(estimatesTable)
      .where(and(eq(estimatesTable.id, estimateId), eq(estimatesTable.tenantId, portalTenantId)))
      .limit(1);

    if (fresh?.depositPaidAt) {
      // Concurrent payment already recorded — return idempotent success
      // (the same idempotency key ensures Stripe returned the same PI).
      res.json({ ok: true, chargedAmount: chargeCents / 100, paymentIntentId: pi.id, alreadyPaid: true });
      return;
    }

    // Selections changed after we charged — issue a full refund and ask the
    // customer to retry so they confirm the updated amount.
    try {
      await stripe.refunds.create({ payment_intent: pi.id, reason: "requested_by_customer" });
    } catch (refundErr) {
      logger.error({ refundErr, estimateId, paymentIntentId: pi.id }, "Failed to auto-refund deposit after selection race");
    }
    res.status(409).json({
      error: "Your selection changed while payment was processing. The charge has been refunded. Please review your choices and try again.",
    });
    return;
  }

  if(req.body?.saveCard===true && req.body?.authorizationAccepted===true) {
    await authorizeSavedCard(portalTenantId,portalCustomerId,paymentMethodId,`estimate-deposit:${estimateId}`);
  } else if(req.body?.saveCard===false && paymentMethodId!==customer.stripeDefaultPaymentMethodId) {
    await stripe.paymentMethods.detach(paymentMethodId);
  }

  res.json({ ok: true, chargedAmount: chargeCents / 100, paymentIntentId: pi.id });
};
router.post("/portal/estimates/:id/pay-deposit", requirePortalAuth, payEstimateDeposit);

router.post("/portal/plans/:id/cancel-request", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const planId = Number(req.params.id);
  const { reason } = req.body as { reason?: string };

  // Verify the plan belongs to this customer and is cancellable
  const [row] = await db
    .select({ id: customerPlansTable.id, status: customerPlansTable.status })
    .from(customerPlansTable)
    .where(
      and(
        eq(customerPlansTable.id, planId),
        eq(customerPlansTable.customerId, portalCustomerId),
        eq(customerPlansTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!row) {
    res.status(404).json({ error: "Plan not found" });
    return;
  }

  if (row.status === "cancelled") {
    res.status(409).json({ error: "Plan is already cancelled" });
    return;
  }

  // Check for an existing pending request for this plan
  const [existing] = await db
    .select({ id: planCancelRequestsTable.id })
    .from(planCancelRequestsTable)
    .where(
      and(
        eq(planCancelRequestsTable.planId, planId),
        eq(planCancelRequestsTable.tenantId, portalTenantId),
        eq(planCancelRequestsTable.status, "pending"),
      ),
    )
    .limit(1);

  if (existing) {
    res.status(409).json({ error: "A cancellation request is already pending for this plan" });
    return;
  }

  try {
    await db.insert(planCancelRequestsTable).values({
      tenantId: portalTenantId,
      customerId: portalCustomerId,
      planId,
      reason: reason?.trim() || null,
      status: "pending",
    });
  } catch (err: any) {
    // Unique index violation means a pending request already exists (concurrent submission)
    if (err?.code === "23505") {
      res.status(409).json({ error: "A cancellation request is already pending for this plan" });
      return;
    }
    throw err;
  }

  res.status(201).json({ message: "Cancellation request submitted" });
});

// ---------------------------------------------------------------------------
// POST /portal/messages  — customer sends a message to staff
// ---------------------------------------------------------------------------
router.post("/portal/messages", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const { body } = req.body as { body?: string };
  if (!body?.trim()) {
    res.status(400).json({ error: "body is required" });
    return;
  }

  const [msg] = await db
    .insert(portalMessagesTable)
    .values({ tenantId: portalTenantId, customerId: portalCustomerId, direction: "inbound", body: body.trim() })
    .returning();

  // Notify all admin/office users for this tenant
  const adminUsers = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(
      eq(usersTable.tenantId, portalTenantId),
      eq(usersTable.isActive, true),
      inArray(usersTable.role, ["company_owner", "office_manager", "department_manager"]),
    ));

  const [customer] = await db
    .select({ name: customersTable.name })
    .from(customersTable)
    .where(eq(customersTable.id, portalCustomerId));

  const notifMessage = `New portal message from ${customer?.name ?? "a customer"}`;
  const linkPath = `/portal-inbox/${portalCustomerId}`;

  await Promise.all(
    adminUsers.map(u =>
      db.insert(taskNotificationsTable).values({
        tenantId: portalTenantId,
        recipientUserId: u.id,
        taskId: null,
        type: "portal_message",
        message: notifMessage,
        linkPath,
        isRead: false,
      }).catch(() => { /* best-effort */ }),
    ),
  );

  const { notifyStaffAlertPhones } = await import("../lib/staffWebPush");
  void notifyStaffAlertPhones({
    tenantId: portalTenantId,
    recipientUserIds: adminUsers.map((u) => u.id),
    eventKey: `portal-message:${msg.id}`,
    title: notifMessage,
    body: body.trim().slice(0, 180),
    url: linkPath,
    data: { type: "portal_message", customerId: portalCustomerId },
  });

  res.status(201).json({
    id: msg.id,
    direction: msg.direction,
    body: msg.body,
    readAt: null,
    createdAt: msg.createdAt.toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /portal/messages  — customer reads their full thread
// ---------------------------------------------------------------------------
router.get("/portal/messages", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;

  const messages = await db
    .select()
    .from(portalMessagesTable)
    .where(and(eq(portalMessagesTable.customerId, portalCustomerId), eq(portalMessagesTable.tenantId, portalTenantId)))
    .orderBy(portalMessagesTable.createdAt);

  // Mark all unread outbound (staff replies) messages as read since the customer is viewing
  const now = new Date();
  await db
    .update(portalMessagesTable)
    .set({ readAt: now })
    .where(
      and(
        eq(portalMessagesTable.customerId, portalCustomerId),
        eq(portalMessagesTable.tenantId, portalTenantId),
        eq(portalMessagesTable.direction, "outbound"),
        isNull(portalMessagesTable.readAt),
      ),
    );

  res.json(messages.map(m => ({
    id: m.id,
    direction: m.direction,
    body: m.body,
    readAt: m.readAt?.toISOString() ?? null,
    createdAt: m.createdAt.toISOString(),
  })));
});

// ---------------------------------------------------------------------------
// POST /portal/jobs/:id/cancel-request
// ---------------------------------------------------------------------------
router.post("/portal/jobs/:id/cancel-request", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const jobId = parseInt(req.params.id, 10);
  const { reason } = req.body as { reason?: string };

  // Verify the job belongs to this customer and is in a cancellable state
  const [job] = await db
    .select()
    .from(jobsTable)
    .where(
      and(
        eq(jobsTable.id, jobId),
        eq(jobsTable.customerId, portalCustomerId),
        eq(jobsTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }

  if (job.status !== "scheduled") {
    res.status(409).json({ error: "Only scheduled jobs can have a cancellation requested" });
    return;
  }

  // Block only if a cancel request is actively pending (not if it was already declined).
  const cancelStatus: string | null = (job as any).cancelRequestStatus ?? null;
  const rescheduleStatus: string | null = (job as any).rescheduleRequestStatus ?? null;
  const cancelIsPending = cancelStatus === "pending" || (!cancelStatus && !!(job as any).cancellationRequestedAt);
  const rescheduleIsPending = rescheduleStatus === "pending" || (!rescheduleStatus && !!(job as any).rescheduleRequestedAt);

  if (cancelIsPending) {
    res.status(409).json({ error: "A cancellation request is already pending for this job" });
    return;
  }

  // Cancellation and reschedule are mutually exclusive pending states.
  if (rescheduleIsPending) {
    res.status(409).json({ error: "A reschedule request is already pending for this job. Please contact us to change your request." });
    return;
  }

  // ── Atomically mark cancellation requested ─────────────────────────────────
  // Allows a new request when the previous one was declined (status = 'declined').
  // WHERE rejects concurrent racing requests and any actively-pending request.
  const hoursUntilJob = (new Date(job.scheduledAt).getTime() - Date.now()) / (1000 * 60 * 60);

  const [claimedJob] = await db
    .update(jobsTable)
    .set({
      cancellationRequestedAt: new Date(),
      cancellationReason: reason?.trim() || null,
      cancelRequestStatus: "pending",
    } as any)
    .where(
      and(
        eq(jobsTable.id, jobId),
        eq(jobsTable.tenantId, portalTenantId),
        // Allow only when no active pending cancel exists
        or(
          isNull((jobsTable as any).cancellationRequestedAt),
          eq((jobsTable as any).cancelRequestStatus, "declined"),
        ),
        // Block while a reschedule is pending
        or(
          isNull((jobsTable as any).rescheduleRequestedAt),
          eq((jobsTable as any).rescheduleRequestStatus, "declined"),
          eq((jobsTable as any).rescheduleRequestStatus, "approved"),
        ),
      ),
    )
    .returning();

  if (!claimedJob) {
    res.status(409).json({ error: "A cancellation or reschedule request is already pending for this job" });
    return;
  }

  // The cancellation fee (if enabled) is applied when staff *approves* the
  // request so that a denied request never leaves the customer charged.

  // Notify all non-technician staff (fire-and-forget is safe here — notifications are non-critical)
  (async () => {
    try {
      const staffUsers = await db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(and(eq(usersTable.tenantId, portalTenantId), ne(usersTable.role, "technician")));

      if (staffUsers.length > 0) {
        await db.insert(taskNotificationsTable).values(
          staffUsers.map(u => ({
            tenantId: portalTenantId,
            recipientUserId: u.id,
            type: "job_cancel_requested" as string,
            message: `Customer requested cancellation of job "${job.title}"${reason ? `: "${reason.trim()}"` : ""}`,
            linkPath: `/schedule?jobId=${jobId}`,
          })),
        );
      }
    } catch (err) {
      logger.error({ err }, "Failed to insert job cancellation request notifications");
    }
  })();

  res.status(201).json({ message: "Cancellation request submitted" });
});

// ---------------------------------------------------------------------------
// POST /portal/jobs/:id/reschedule-request
// ---------------------------------------------------------------------------
router.post("/portal/jobs/:id/reschedule-request", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  const jobId = parseInt(req.params.id, 10);
  const { preferredDate, reason } = req.body as { preferredDate?: string; reason?: string };

  const [job] = await db
    .select()
    .from(jobsTable)
    .where(
      and(
        eq(jobsTable.id, jobId),
        eq(jobsTable.customerId, portalCustomerId),
        eq(jobsTable.tenantId, portalTenantId),
      ),
    )
    .limit(1);

  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }

  if (job.status !== "scheduled") {
    res.status(409).json({ error: "Only scheduled jobs can have a reschedule requested" });
    return;
  }

  // Block only if a reschedule request is actively pending (not if it was already declined/approved).
  const rCancelStatus: string | null = (job as any).cancelRequestStatus ?? null;
  const rRescheduleStatus: string | null = (job as any).rescheduleRequestStatus ?? null;
  const rCancelIsPending = rCancelStatus === "pending" || (!rCancelStatus && !!(job as any).cancellationRequestedAt);
  const rRescheduleIsPending = rRescheduleStatus === "pending" || (!rRescheduleStatus && !!(job as any).rescheduleRequestedAt);

  if (rRescheduleIsPending) {
    res.status(409).json({ error: "A reschedule request is already pending for this job" });
    return;
  }

  // Cancellation and reschedule are mutually exclusive pending states.
  if (rCancelIsPending) {
    res.status(409).json({ error: "A cancellation request is already pending for this job. Please contact us to change your request." });
    return;
  }

  // Validate optional preferred date: must be a strict YYYY-MM-DD string and a valid calendar date.
  let cleanPreferredDate: string | null = null;
  if (preferredDate !== undefined && preferredDate !== null && preferredDate !== "") {
    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!isoDateRe.test(preferredDate)) {
      res.status(400).json({ error: "preferredDate must be in YYYY-MM-DD format" });
      return;
    }
    const d = new Date(`${preferredDate}T12:00:00Z`);
    if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== preferredDate) {
      res.status(400).json({ error: "preferredDate is not a valid calendar date" });
      return;
    }
    cleanPreferredDate = preferredDate;
  }

  const [claimedJob] = await db
    .update(jobsTable)
    .set({
      rescheduleRequestedAt: new Date(),
      reschedulePreferredDate: cleanPreferredDate,
      rescheduleRequestStatus: "pending",
    } as any)
    .where(
      and(
        eq(jobsTable.id, jobId),
        eq(jobsTable.tenantId, portalTenantId),
        // Allow only when no active pending reschedule exists
        or(
          isNull((jobsTable as any).rescheduleRequestedAt),
          eq((jobsTable as any).rescheduleRequestStatus, "declined"),
          eq((jobsTable as any).rescheduleRequestStatus, "approved"),
        ),
        // Block while a cancel is pending
        or(
          isNull((jobsTable as any).cancellationRequestedAt),
          eq((jobsTable as any).cancelRequestStatus, "declined"),
          eq((jobsTable as any).cancelRequestStatus, "approved"),
        ),
      ),
    )
    .returning();

  if (!claimedJob) {
    res.status(409).json({ error: "A cancellation or reschedule request is already pending for this job" });
    return;
  }

  // Notify all non-technician staff (fire-and-forget)
  (async () => {
    try {
      const staffUsers = await db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(and(eq(usersTable.tenantId, portalTenantId), ne(usersTable.role, "technician")));

      if (staffUsers.length > 0) {
        const preferredDateLabel = cleanPreferredDate
          ? ` — preferred new date: ${cleanPreferredDate}`
          : "";
        const reasonLabel = reason?.trim() ? `: "${reason.trim()}"` : "";
        await db.insert(taskNotificationsTable).values(
          staffUsers.map(u => ({
            tenantId: portalTenantId,
            recipientUserId: u.id,
            type: "job_reschedule_requested" as string,
            message: `Customer requested reschedule of job "${job.title}"${reasonLabel}${preferredDateLabel}`,
            linkPath: `/schedule?jobId=${jobId}`,
          })),
        );
      }
    } catch (err) {
      logger.error({ err }, "Failed to insert job reschedule request notifications");
    }
  })();

  res.status(201).json({ message: "Reschedule request submitted" });
});

// ---------------------------------------------------------------------------
// Format helpers
// ---------------------------------------------------------------------------

function formatPortalPlan(p: typeof customerPlansTable.$inferSelect, propertyAddress: string | null | undefined) {
  return {
    id: p.id,
    templateName: p.templateName,
    startDate: p.startDate.toISOString(),
    endDate: p.endDate.toISOString(),
    billingCycle: p.billingCycle,
    customCycleDays: p.customCycleDays ?? null,
    billingPrice: p.billingPrice,
    autoRenew: p.autoRenew,
    status: p.status,
    nextBillingDate: p.nextBillingDate,
    lastBilledAt: p.lastBilledAt?.toISOString() ?? null,
    propertyAddress: propertyAddress ?? null,
    serviceState: (p.serviceState as unknown[]) ?? [],
    createdAt: p.createdAt.toISOString(),
  };
}

function formatPortalJob(j: typeof jobsTable.$inferSelect, propertyAddress: string | null | undefined, assignedToName?: string | null, serviceName?: string | null) {
  return {
    id: j.id,
    title: j.title,
    description: j.description ?? null,
    status: j.status,
    scheduledAt: j.scheduledAt.toISOString(),
    completedAt: j.completedAt?.toISOString() ?? null,
    propertyAddress: propertyAddress ?? null,
    totalAmount: j.totalAmount,
    planId: j.planId ?? null,
    assignedToName: assignedToName ?? null,
    serviceId: j.serviceId ?? null,
    serviceName: serviceName ?? null,
    waitlistDeadline: j.waitlistDeadline ?? null,
    waitlistCompleteAfter: j.waitlistCompleteAfter ?? null,
    waitlistRemindDaysBefore: j.waitlistRemindDaysBefore ?? null,
    waitlistRecursYearly: j.waitlistRecursYearly ?? null,
    waitlistWindowStart: j.waitlistWindowStart ?? null,
    waitlistWindowEnd: j.waitlistWindowEnd ?? null,
    waitlistSeriesId: j.waitlistSeriesId ?? null,
    cancellationRequestedAt: (j as any).cancellationRequestedAt ? new Date((j as any).cancellationRequestedAt).toISOString() : null,
    cancellationReason: (j as any).cancellationReason ?? null,
    cancelRequestStatus: (j as any).cancelRequestStatus ?? null,
    cancelRequestReply: (j as any).cancelRequestReply ?? null,
    rescheduleRequestedAt: (j as any).rescheduleRequestedAt ? new Date((j as any).rescheduleRequestedAt).toISOString() : null,
    reschedulePreferredDate: (j as any).reschedulePreferredDate ?? null,
    rescheduleRequestStatus: (j as any).rescheduleRequestStatus ?? null,
    rescheduleRequestReply: (j as any).rescheduleRequestReply ?? null,
  };
}

function formatPortalInvoice(inv: typeof invoicesTable.$inferSelect) {
  return {
    creditApplied: inv.creditApplied,
    depositApplied: inv.depositApplied,
    balanceDue: invoiceBalance(inv),
    id: inv.id,
    invoiceNumber: inv.invoiceNumber,
    status: inv.status,
    subtotal: inv.subtotal,
    tax: inv.tax,
    total: inv.total,
    dueDate: inv.dueDate?.toISOString() ?? null,
    paidAt: inv.paidAt?.toISOString() ?? null,
    paymentMethod: inv.paymentMethod ?? null,
    paymentReference: inv.paymentReference ?? null,
    paymentCardBrand: inv.paymentCardBrand ?? null,
    paymentCardLast4: inv.paymentCardLast4 ?? null,
    lineItems: (inv.lineItems as unknown[]) ?? [],
    jobParts: [],
    createdAt: inv.createdAt.toISOString(),
  };
}

function formatPortalAlert(alert: typeof customerAlertsTable.$inferSelect, jobTitle: string | null | undefined) {
  return {
    id: alert.id,
    jobId: alert.jobId,
    jobTitle: jobTitle ?? null,
    type: alert.type,
    message: alert.message,
    status: alert.status,
    customerResponse: alert.customerResponse ?? null,
    photoUrl: alert.photoUrl ?? null,
    createdAt: alert.createdAt.toISOString(),
  };
}

router.get("/portal/me/autopay", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  res.json(await portalAutopayLocals(portalTenantId, portalCustomerId));
});

router.post("/portal/me/autopay/consent", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  if (req.body?.authorizationAccepted !== true) {
    res.status(400).json({ error: "Check the autopay authorization before choosing autopay or prepay." });
    return;
  }
  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, portalCustomerId), eq(customersTable.tenantId, portalTenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }
  const methodPreference = req.body?.methodPreference === "card" ? "card" : "bank";
  const purpose = req.body?.purpose === "prepay" ? "prepay" : req.body?.purpose === "update" ? "update" : "autopay";
  const wording = await wordingForTenant(portalTenantId, {
    businessName: (await pool.query<{ name: string }>(`SELECT name FROM tenants WHERE id = $1`, [portalTenantId])).rows[0]?.name ?? "the business",
    planOrService: "your service plan or invoices",
    amountText: "each invoice amount, or the prepaid amount shown at checkout",
    frequency: "when an invoice is due, or when you prepay",
    methodPreference,
  });
  await recordConsent({
    tenantId: portalTenantId,
    customerId: portalCustomerId,
    planName: "your service plan or invoices",
    frequency: "when an invoice is due, or when you prepay",
    amountText: "each invoice amount, or the prepaid amount shown at checkout",
    wording: wording.wording,
    agreementVersion: wording.version,
    ipAddress: clientIp(req),
    signature: typeof req.body?.signature === "string" ? req.body.signature.slice(0, 200) : null,
    methodPreference,
  });
  const hosted = await activeHostedProcessor(portalTenantId);
  if (!hosted) {
    res.json({ recorded: true, processor: "stripe", checkoutUrl: null, hosted: "stripe" });
    return;
  }
  const sessionId = crypto.randomUUID();
  const adapter = processorAdapter(hosted.processor);
  if (!adapter) { res.status(503).json({ error: "Payment processor is not available" }); return; }
  const requestOrigin = typeof req.get("origin") === "string" && /^https?:\/\//i.test(req.get("origin")!)
    ? req.get("origin")!.replace(/\/$/, "")
    : null;
  const origin = requestOrigin ?? `${(req.headers["x-forwarded-proto"] as string | undefined) ?? req.protocol ?? "http"}://${req.get("host") ?? "localhost:4000"}`;
  const checkoutRequest = {
    tenantId: portalTenantId,
    customerId: portalCustomerId,
    customerName: customer.name,
    customerEmail: customer.email,
    amountCents: 0,
    currency: "USD",
    purpose: purpose === "prepay" ? "prepay" as const : purpose === "update" ? "update" as const : "autopay" as const,
    methodPreference: methodPreference as "card" | "bank",
    returnUrl: `${origin}/api/public/payments/return/${sessionId}`,
    sessionId,
  };
  const session = mockProcessorsEnabled()
    ? mockCheckout(hosted.processor, checkoutRequest, origin)
    : await adapter.createCheckout(hosted.credentials, checkoutRequest);
  await pool.query(
    `INSERT INTO payment_checkout_sessions (id, tenant_id, customer_id, processor, purpose, method_preference, amount_cents, checkout_token, secret_token, processor_checkout_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [sessionId, portalTenantId, portalCustomerId, hosted.processor, purpose, methodPreference, 0, session.checkoutToken, session.secretToken, session.processorCheckoutId],
  );
  res.json({ recorded: true, processor: hosted.processor, sessionId, checkoutUrl: session.checkoutUrl, checkoutToken: session.checkoutToken, hosted: session.hosted });
});

router.post("/portal/me/autopay/cancel", requirePortalAuth, async (req: any, res): Promise<void> => {
  const { portalCustomerId, portalTenantId } = req.portalLocals as PortalLocals;
  await cancelAutopay(portalTenantId, portalCustomerId, "customer", clientIp(req));
  res.json(await portalAutopayLocals(portalTenantId, portalCustomerId));
});

export default router;
