import { Router, type IRouter, type Request, type Response as ExpressResponse } from "express";
import crypto from "node:crypto";
import { pool } from "@workspace/db";
import { recordDocumentView } from "../lib/customerViewTracking";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { isAdminRole, isOwnerRole } from "../lib/roles";
import { clientIp, last4Only } from "../lib/autopayConsent";
import {
  agreementEditorView,
  appendChange,
  cancelAutopay,
  listAutopayChanges,
  loadAgreement,
  presentAutopay,
  previewAgreement,
  readCustomerAutopay,
  recordConsent,
  requireMatchingConsent,
  resetAgreement,
  saveAgreement,
  saveAutopayMethod,
  wordingForTenant,
} from "../lib/autopayStore";
import { activeHostedProcessor, listProcessors, loadProcessor, processorAdapter, publicProcessorView, saveProcessor, PROCESSOR_IDS } from "../lib/paymentProcessors/registry";
import { mockCheckout } from "../lib/paymentProcessors/mock";
import { mockProcessorsEnabled } from "../lib/paymentProcessors/http";
import { getHelcimCardTransaction, parseHelcimSavedMethod, verifyHelcimPayResponse } from "../lib/paymentProcessors/helcim";
import { markAutopayFailed } from "../lib/autopayStore";
import { parseSquareSavedMethod } from "../lib/paymentProcessors/square";
import type { MethodType, ProcessorId } from "../lib/paymentProcessors/types";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const CUSTOM_RISK_TEXT = "I understand that connecting another payment processor by API is at this company's own risk. Divine Edge OS will store the credentials encrypted and open a checkout URL when the remote API returns one. Token vaulting, webhook signatures, refunds, and saved-method charges are not guaranteed for a custom processor.";

function originOf(req: Request): string {
  const origin = req.get("origin");
  if (origin && /^https?:\/\//i.test(origin)) return origin.replace(/\/$/, "");
  const referer = req.get("referer");
  if (referer) {
    try { return new URL(referer).origin; } catch { /* keep the request host */ }
  }
  const forwardedHost = req.get("x-forwarded-host");
  if (forwardedHost) {
    const proto = (req.get("x-forwarded-proto") ?? req.protocol ?? "http").split(",")[0]!.trim();
    return `${proto}://${forwardedHost.split(",")[0]!.trim()}`;
  }
  const proto = (req.headers["x-forwarded-proto"] as string | undefined) ?? req.protocol ?? "http";
  const host = req.get("host") ?? "localhost:4000";
  return `${proto}://${host}`;
}

function asProcessor(value: unknown): ProcessorId | null {
  return PROCESSOR_IDS.includes(value as ProcessorId) ? value as ProcessorId : null;
}

router.get("/payment-processors", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await isAdminRole(tenantId, getUserId(req))) { res.status(403).json({ error: "Office access required" }); return; }
  const tenant = await pool.query<{ stripe_enabled: boolean }>(`SELECT stripe_enabled FROM tenants WHERE id = $1`, [tenantId]);
  const stripeEnabled = tenant.rows[0]?.stripe_enabled === true;
  const views = [];
  for (const id of PROCESSOR_IDS) {
    views.push(publicProcessorView(await loadProcessor(tenantId, id), id, stripeEnabled));
  }
  res.json({ processors: views, mock: mockProcessorsEnabled(), customRiskText: CUSTOM_RISK_TEXT });
});

router.put("/payment-processors/:processor", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const processor = asProcessor(req.params.processor);
  if (!processor) { res.status(400).json({ error: "Unknown processor" }); return; }
  if (processor === "custom") {
    if (!await isOwnerRole(tenantId, userId)) { res.status(403).json({ error: "Only the company owner can add another processor" }); return; }
    if (req.body?.riskAcknowledged !== true) { res.status(400).json({ error: "Acknowledge that a custom processor is at your own risk" }); return; }
  } else if (!await isAdminRole(tenantId, userId)) {
    res.status(403).json({ error: "Office access required" }); return;
  }
  const credentials: Record<string, string> = {};
  if (typeof req.body?.apiToken === "string" && req.body.apiToken.trim()) credentials.apiToken = req.body.apiToken.trim();
  if (typeof req.body?.verifierToken === "string" && req.body.verifierToken.trim()) credentials.verifierToken = req.body.verifierToken.trim();
  if (typeof req.body?.accessToken === "string" && req.body.accessToken.trim()) credentials.accessToken = req.body.accessToken.trim();
  if (typeof req.body?.locationId === "string" && req.body.locationId.trim()) credentials.locationId = req.body.locationId.trim();
  if (typeof req.body?.webhookSignatureKey === "string" && req.body.webhookSignatureKey.trim()) credentials.webhookSignatureKey = req.body.webhookSignatureKey.trim();
  if (typeof req.body?.environment === "string") credentials.environment = req.body.environment === "sandbox" ? "sandbox" : "production";
  if (typeof req.body?.apiKey === "string" && req.body.apiKey.trim()) credentials.apiKey = req.body.apiKey.trim();
  if (typeof req.body?.apiBase === "string" && req.body.apiBase.trim()) credentials.apiBase = req.body.apiBase.trim();
  const discountType = req.body?.bankDiscountType === "percent" || req.body?.bankDiscountType === "flat" ? req.body.bankDiscountType : "none";
  const discountAmount = Number(req.body?.bankDiscountAmount ?? 0);
  await saveProcessor({
    tenantId,
    processor,
    enabled: req.body?.enabled === true,
    credentials,
    bankDiscountType: discountType,
    bankDiscountAmount: Number.isFinite(discountAmount) ? discountAmount : 0,
    preferredMethod: req.body?.preferredMethod === "card" ? "card" : "bank",
    customName: typeof req.body?.customName === "string" ? req.body.customName.trim() || null : undefined,
    customApiBase: typeof req.body?.apiBase === "string" ? req.body.apiBase.trim() || null : undefined,
    riskAcknowledgedBy: processor === "custom" ? userId : null,
    riskAcknowledgmentText: processor === "custom" ? CUSTOM_RISK_TEXT : null,
  });
  const tenant = await pool.query<{ stripe_enabled: boolean }>(`SELECT stripe_enabled FROM tenants WHERE id = $1`, [tenantId]);
  res.json(publicProcessorView(await loadProcessor(tenantId, processor), processor, tenant.rows[0]?.stripe_enabled === true));
});

async function agreementBusinessName(tenantId: number): Promise<string> {
  return (await pool.query<{ name: string }>(`SELECT name FROM tenants WHERE id = $1`, [tenantId])).rows[0]?.name ?? "the business";
}

router.get("/autopay-agreement", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await isAdminRole(tenantId, getUserId(req))) { res.status(403).json({ error: "Office access required" }); return; }
  const agreement = await loadAgreement(tenantId);
  const preview = await previewAgreement(tenantId, agreement.template, await agreementBusinessName(tenantId));
  res.json(agreementEditorView(agreement, preview));
});

router.post("/autopay-agreement/preview", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await isAdminRole(tenantId, getUserId(req))) { res.status(403).json({ error: "Office access required" }); return; }
  const template = typeof req.body?.template === "string" ? req.body.template : "";
  res.json({ preview: await previewAgreement(tenantId, template, await agreementBusinessName(tenantId)) });
});

router.put("/autopay-agreement", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!await isAdminRole(tenantId, userId)) { res.status(403).json({ error: "Office access required" }); return; }
  try {
    const agreement = await saveAgreement(tenantId, typeof req.body?.template === "string" ? req.body.template : "", userId);
    const preview = await previewAgreement(tenantId, agreement.template, await agreementBusinessName(tenantId));
    res.json(agreementEditorView(agreement, preview));
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    res.status(status).json({ error: error instanceof Error ? error.message : "Could not save authorization wording" });
  }
});

router.post("/autopay-agreement/reset", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!await isAdminRole(tenantId, userId)) { res.status(403).json({ error: "Office access required" }); return; }
  const agreement = await resetAgreement(tenantId, userId);
  const preview = await previewAgreement(tenantId, agreement.template, await agreementBusinessName(tenantId));
  res.json(agreementEditorView(agreement, preview));
});

router.get("/customers/:id/autopay", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Invalid customer" }); return; }
  const customer = await pool.query(`SELECT id FROM customers WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
  if (!customer.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
  const autopay = presentAutopay(await readCustomerAutopay(tenantId, id));
  res.json({ ...autopay, changes: await listAutopayChanges(tenantId, id) });
});

async function estimateContext(token: string) {
  const result = await pool.query<{
    id: number; tenant_id: number; customer_id: number | null; notes: string | null; total: number | null; status: string;
    payment_requirement: string | null; name: string; email: string | null; business: string;
  }>(
    `SELECT e.id, e.tenant_id, e.customer_id, e.notes, e.total, e.status, e.payment_requirement, c.name, c.email, t.name AS business
     FROM estimates e
     JOIN tenants t ON t.id = e.tenant_id
     LEFT JOIN customers c ON c.id = e.customer_id
     WHERE e.approval_token = $1`,
    [token],
  );
  return result.rows[0] ?? null;
}

router.get("/public/estimates/:token/autopay", async (req, res): Promise<void> => {
  const row = await estimateContext(req.params.token);
  if (!row?.customer_id) { res.status(404).json({ error: "Estimate not found" }); return; }
  await recordDocumentView(req, { tenantId: Number(row.tenant_id), documentType: "estimate", documentId: Number(row.id), customerId: Number(row.customer_id), source: "autopay" });
  const amountText = row.total != null ? `$${Number(row.total).toFixed(2)} for this quote, then each invoice for the accepted work` : "the accepted quote amount, then each invoice for the accepted work";
  const wording = await wordingForTenant(row.tenant_id, {
    businessName: row.business,
    planOrService: row.notes?.trim() || `estimate #${row.id}`,
    amountText,
    frequency: "when an invoice is due, or as a prepay at acceptance",
    methodPreference: "bank",
  });
  res.json({
    ...wording,
    hostedCheckout: wording.processor !== "stripe",
    customerId: row.customer_id,
  });
});

router.post("/public/estimates/:token/autopay-consent", async (req, res): Promise<void> => {
  const row = await estimateContext(req.params.token);
  if (!row?.customer_id) { res.status(404).json({ error: "Estimate not found" }); return; }
  if (row.status !== "sent") { res.status(409).json({ error: `Estimate already ${row.status}` }); return; }
  if (req.body?.authorizationAccepted !== true) {
    res.status(400).json({ error: "Check the autopay authorization before choosing autopay or prepay." });
    return;
  }
  const purpose = req.body?.purpose === "prepay" ? "prepay" : "autopay";
  const methodPreference: MethodType = req.body?.methodPreference === "card" ? "card" : "bank";
  const amountText = row.total != null ? `$${Number(row.total).toFixed(2)} for this quote, then each invoice for the accepted work` : "the accepted quote amount, then each invoice for the accepted work";
  const wording = await wordingForTenant(row.tenant_id, {
    businessName: row.business,
    planOrService: row.notes?.trim() || `estimate #${row.id}`,
    amountText,
    frequency: "when an invoice is due, or as a prepay at acceptance",
    methodPreference,
  });
  if (typeof req.body?.wording === "string" && req.body.wording !== wording.wording) {
    res.status(409).json({ error: "The authorization wording changed. Review it and check the box again." });
    return;
  }
  await recordConsent({
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    estimateId: row.id,
    planName: row.notes?.trim() || `estimate #${row.id}`,
    frequency: "when an invoice is due, or as a prepay at acceptance",
    amountText,
    wording: wording.wording,
    agreementVersion: wording.version,
    ipAddress: clientIp(req),
    signature: typeof req.body?.signature === "string" ? req.body.signature.slice(0, 200) : null,
    methodPreference,
  });
  await appendChange({
    tenantId: row.tenant_id, customerId: row.customer_id, action: "consent", actor: "customer", ipAddress: clientIp(req),
  });

  const hosted = await activeHostedProcessor(row.tenant_id);
  if (!hosted) {
    res.json({ recorded: true, processor: "stripe", checkoutUrl: null, hosted: "stripe" });
    return;
  }
  const sessionId = crypto.randomUUID();
  const amountCents = purpose === "prepay" ? Math.round(Number(row.total ?? 0) * 100) : 0;
  const adapter = processorAdapter(hosted.processor);
  if (!adapter) { res.status(503).json({ error: "Payment processor is not available" }); return; }
  const checkoutRequest = {
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    customerName: row.name || "Customer",
    customerEmail: row.email,
    amountCents,
    currency: "USD",
    purpose: purpose as "autopay" | "prepay",
    methodPreference,
    returnUrl: `${originOf(req)}/api/public/payments/return/${sessionId}`,
    sessionId,
    existingCustomerRef: (await readCustomerAutopay(row.tenant_id, row.customer_id)).processorCustomerRef,
  };
  try {
    const session = mockProcessorsEnabled()
      ? mockCheckout(hosted.processor, checkoutRequest, originOf(req))
      : await adapter.createCheckout(hosted.credentials, checkoutRequest);
    await pool.query(
      `INSERT INTO payment_checkout_sessions (id, tenant_id, customer_id, estimate_id, processor, purpose, method_preference, amount_cents, checkout_token, secret_token, processor_checkout_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [sessionId, row.tenant_id, row.customer_id, row.id, hosted.processor, purpose, methodPreference, amountCents, session.checkoutToken, session.secretToken, session.processorCheckoutId],
    );
    res.json({
      recorded: true,
      processor: hosted.processor,
      sessionId,
      checkoutUrl: session.checkoutUrl,
      checkoutToken: session.checkoutToken,
      hosted: session.hosted,
    });
  } catch (error) {
    logger.error({ err: error }, "Hosted checkout could not start");
    res.status(502).json({ error: error instanceof Error ? error.message : "Could not start payment checkout" });
  }
});

router.post("/public/estimates/:token/respond-autopay-check", async (req, res): Promise<void> => {
  const row = await estimateContext(req.params.token);
  if (!row?.customer_id) { res.status(404).json({ error: "Estimate not found" }); return; }
  const wantsPay = req.body?.purpose === "prepay" || req.body?.purpose === "autopay";
  if (!wantsPay) { res.json({ ok: true }); return; }
  if (req.body?.authorizationAccepted !== true) {
    res.status(400).json({ error: "Check the autopay authorization before choosing autopay or prepay." });
    return;
  }
  res.json({ ok: true });
});

async function completeSession(sessionId: string, saved: { customerRef: string; paymentToken: string; methodType: MethodType; last4: string }, actor: string, ip: string | null) {
  const found = await pool.query<{ tenant_id: number; customer_id: number; processor: ProcessorId; status: string }>(
    `SELECT tenant_id, customer_id, processor, status FROM payment_checkout_sessions WHERE id = $1`,
    [sessionId],
  );
  const session = found.rows[0];
  if (!session) return null;
  if (session.status === "completed") return session;
  await saveAutopayMethod({
    tenantId: session.tenant_id,
    customerId: session.customer_id,
    processor: session.processor,
    customerRef: saved.customerRef,
    paymentToken: saved.paymentToken,
    methodType: saved.methodType,
    last4: saved.last4,
    actor,
    ipAddress: ip,
  });
  await pool.query(`UPDATE payment_checkout_sessions SET status = 'completed', completed_at = now() WHERE id = $1 AND status <> 'completed'`, [sessionId]);
  return session;
}

router.get("/public/payments/mock-checkout/:sessionId", async (req, res): Promise<void> => {
  if (!mockProcessorsEnabled()) { res.status(404).json({ error: "Not found" }); return; }
  const found = await pool.query(`SELECT id, processor, purpose, method_preference, amount_cents, status FROM payment_checkout_sessions WHERE id = $1`, [req.params.sessionId]);
  const session = found.rows[0];
  if (!session) { res.status(404).send("Checkout not found"); return; }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html><head><title>Save payment method</title>
    <style>body{font-family:sans-serif;max-width:420px;margin:40px auto;padding:0 16px}label{display:block;margin:12px 0 4px}input,select,button{width:100%;padding:8px}button{margin-top:16px}</style>
    </head><body>
    <h1>Enter your payment details</h1>
    <p>This mock processor page stands in for Helcim or Square. Staff never type these details.</p>
    <form method="post" action="/api/public/payments/mock-checkout/${session.id}">
      <label>Method</label>
      <select name="methodType"><option value="bank" ${session.method_preference !== "card" ? "selected" : ""}>Bank account (preferred)</option><option value="card">Card</option></select>
      <label>Last 4 digits only</label>
      <input name="last4" maxlength="4" pattern="[0-9]{4}" required placeholder="6789" />
      <button type="submit">Save and continue</button>
    </form></body></html>`);
});

router.post("/public/payments/mock-checkout/:sessionId", async (req, res): Promise<void> => {
  if (!mockProcessorsEnabled()) { res.status(404).json({ error: "Not found" }); return; }
  const last4 = last4Only(req.body?.last4);
  const methodType: MethodType = req.body?.methodType === "card" ? "card" : "bank";
  if (!last4 || last4.length !== 4) { res.status(400).send("Enter the last 4 digits"); return; }
  const found = await pool.query<{ customer_id: number }>(`SELECT customer_id FROM payment_checkout_sessions WHERE id = $1`, [req.params.sessionId]);
  if (!found.rows[0]) { res.status(404).send("Checkout not found"); return; }
  await completeSession(req.params.sessionId, {
    customerRef: `mock-cust-${found.rows[0].customer_id}`,
    paymentToken: `mock-tok-${req.params.sessionId}`,
    methodType,
    last4,
  }, "customer", clientIp(req));
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html><body><h1>Payment method saved</h1><p>Autopay is on file. You can close this page.</p></body></html>`);
});

router.post("/public/payments/helcim-complete", async (req, res): Promise<void> => {
  const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : "";
  const found = await pool.query<{ tenant_id: number; customer_id: number; secret_token: string | null; processor: string }>(
    `SELECT tenant_id, customer_id, secret_token, processor FROM payment_checkout_sessions WHERE id = $1`,
    [sessionId],
  );
  const session = found.rows[0];
  if (!session || session.processor !== "helcim") { res.status(404).json({ error: "Checkout not found" }); return; }
  const rawData = req.body?.rawDataResponse ?? req.body?.data;
  const data = typeof rawData === "string" ? (() => { try { return JSON.parse(rawData) as Record<string, unknown>; } catch { return {}; } })() : rawData;
  const hash = req.body?.hash;
  if (!mockProcessorsEnabled()) {
    if (!session.secret_token || !verifyHelcimPayResponse(rawData ?? data, hash, session.secret_token)) {
      res.status(400).json({ error: "Helcim payment response could not be verified" });
      return;
    }
  }
  const parsed = parseHelcimSavedMethod((data ?? {}) as Record<string, unknown>, `VX${session.tenant_id}C${session.customer_id}`);
  if (!parsed) { res.status(400).json({ error: "Helcim did not return a saved payment token" }); return; }
  await completeSession(sessionId, parsed, "customer", clientIp(req));
  res.json({ ok: true, last4: parsed.last4, methodType: parsed.methodType });
});

router.get("/public/payments/return/:sessionId", async (req, res): Promise<void> => {
  const found = await pool.query<{ status: string; processor: string; tenant_id: number; processor_checkout_id: string | null; customer_id: number }>(
    `SELECT status, processor, tenant_id, processor_checkout_id, customer_id FROM payment_checkout_sessions WHERE id = $1`,
    [req.params.sessionId],
  );
  const session = found.rows[0];
  if (!session) { res.status(404).send("Checkout not found"); return; }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html><body><h1>${session.status === "completed" ? "Payment method saved" : "Waiting for payment confirmation"}</h1><p>You can return to the estimate or customer portal.</p></body></html>`);
});

async function handleHelcimWebhook(req: Request & { rawBody?: Buffer }, res: ExpressResponse): Promise<void> {
  const tenantId = Number(req.params.tenantId);
  const processor = await loadProcessor(tenantId, "helcim");
  if (!processor?.enabled) { res.status(404).json({ error: "Not found" }); return; }
  const raw = req.rawBody;
  if (!raw || !processorAdapter("helcim")?.verifyWebhook(processor.credentials, raw, req.headers as Record<string, string | string[] | undefined>, "")) {
    res.status(400).json({ error: "Invalid webhook signature" });
    return;
  }
  const event = req.body as { id?: string; type?: string };
  if (event.type === "cardTransaction" && event.id && !mockProcessorsEnabled()) {
    try {
      const transaction = await getHelcimCardTransaction(processor.credentials, String(event.id));
      const customerCode = typeof transaction.customerCode === "string" ? transaction.customerCode : "";
      if (transaction.status === "DECLINED" && customerCode) {
        const customer = await pool.query<{ id: number }>(
          `SELECT id FROM customers WHERE tenant_id = $1 AND processor_customer_ref = $2`,
          [tenantId, customerCode],
        );
        if (customer.rows[0]) await markAutopayFailed(tenantId, customer.rows[0].id);
      }
    } catch (error) {
      logger.error({ err: error }, "Helcim card transaction lookup failed");
    }
  }
  res.json({ ok: true });
}

// Helcim rejects webhook URLs that contain the word "Helcim".
router.post("/public/payments/card-events/:tenantId", (req, res) => { void handleHelcimWebhook(req as Request & { rawBody?: Buffer }, res); });
router.post("/public/payments/helcim-webhook/:tenantId", (req, res) => { void handleHelcimWebhook(req as Request & { rawBody?: Buffer }, res); });

router.post("/public/payments/square-webhook/:tenantId", async (req: Request & { rawBody?: Buffer }, res): Promise<void> => {
  const tenantId = Number(req.params.tenantId);
  const processor = await loadProcessor(tenantId, "square");
  if (!processor?.enabled) { res.status(404).json({ error: "Not found" }); return; }
  const raw = req.rawBody;
  const notificationUrl = `${originOf(req)}/api/public/payments/square-webhook/${tenantId}`;
  if (!raw || !processorAdapter("square")?.verifyWebhook(processor.credentials, raw, req.headers as Record<string, string | string[] | undefined>, notificationUrl)) {
    res.status(400).json({ error: "Invalid webhook signature" });
    return;
  }
  const event = req.body as { type?: string; data?: { object?: { payment?: Record<string, unknown> } } };
  const payment = event.data?.object?.payment;
  if (payment && (payment.status === "COMPLETED" || payment.status === "APPROVED")) {
    const note = typeof payment.note === "string" ? payment.note : "";
    const match = note.match(/vx-session:([0-9a-f-]{36})/);
    if (match) {
      const customerRef = typeof payment.customer_id === "string" ? payment.customer_id : "";
      const saved = parseSquareSavedMethod(payment, customerRef);
      if (saved) await completeSession(match[1]!, saved, "system", null);
    }
  }
  if (payment && (payment.status === "FAILED" || payment.status === "CANCELED")) {
    const customerRef = typeof payment.customer_id === "string" ? payment.customer_id : "";
    if (customerRef) {
      const customer = await pool.query<{ id: number }>(
        `SELECT id FROM customers WHERE tenant_id = $1 AND processor_customer_ref = $2`,
        [tenantId, customerRef],
      );
      if (customer.rows[0]) await markAutopayFailed(tenantId, customer.rows[0].id);
    }
  }
  res.json({ ok: true });
});

export default router;

export async function portalAutopayLocals(tenantId: number, customerId: number) {
  const autopay = presentAutopay(await readCustomerAutopay(tenantId, customerId));
  const wording = await wordingForTenant(tenantId, {
    businessName: (await pool.query<{ name: string }>(`SELECT name FROM tenants WHERE id = $1`, [tenantId])).rows[0]?.name ?? "the business",
    planOrService: "your service plan or invoices",
    amountText: "each invoice amount, or the prepaid amount shown at checkout",
    frequency: "when an invoice is due, or when you prepay",
    methodPreference: "bank",
  });
  return { ...autopay, ...wording, changes: await listAutopayChanges(tenantId, customerId) };
}

export { requireMatchingConsent, CUSTOM_RISK_TEXT };
