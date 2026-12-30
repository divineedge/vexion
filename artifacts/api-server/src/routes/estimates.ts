import { sendDocumentEmail } from "../lib/documentDelivery";
import { publicAppUrl } from "../lib/publicSite";
import { companyDocumentLink } from "../lib/documentLinks";
import { validCardChoice, authorizeSavedCard, CARD_AUTHORIZATION_VERSION } from "../lib/cardAuthorization";
import { wordingForTenant, requireMatchingConsent } from "../lib/autopayStore";
import { activeHostedProcessor } from "../lib/paymentProcessors/registry";
import { payEstimateDeposit } from "./portal";
import { paymentGuardedJobInsert, effectivePaymentPolicy, estimatePaymentTerms } from "../lib/paymentPolicy";
import { acceptanceFlags, acceptancePaymentRequired, readEstimateDepositSettings } from "../lib/companyDepositRules";
import { creditedInvoiceInsert } from "../lib/customerCredit";
import { Router, type IRouter } from "express";
import { db, estimatesTable, visitsTable, jobsTable, customersTable, propertiesTable, usersTable, tenantsTable, blueprintsTable, communicationsLogTable, estimateTemplatesTable, invoicesTable } from "@workspace/db";
import { eq, and, sql, desc, isNull } from "drizzle-orm";
import { getStripeClient, getStripePublishableKey, ensureStripeCustomer } from "../lib/stripe";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { applyCallContacts } from "../lib/customerContacts";
import { getCallerRole, isAdminRole, isOwnerRole } from "../lib/roles";
import { requireVerifiedStaff } from "../lib/verifiedStaff";
import { sendReviewRequest } from "../lib/reviewService";
import { sendEmail, buildEstimateResponseNotificationHtml, type EmailProviderConfig } from "../lib/emailProvider";
import { logger } from "../lib/logger";
import { chargeDeliveryMethod } from "../lib/deliveryFee";
import { omitViewFields, recordDocumentView } from "../lib/customerViewTracking";
import crypto from "crypto";
import {
  importUpload,
  handleExportRequest,
  handleImportPreview,
  handleImportCommit,
  requireString,
  optionalString,
  optionalNumber,
  optionalDate,
  registerImportExportConfig,
  encodeLineItemsCell,
  decodeLineItemsCell,
  sumLineItems,
  type ImportExportEntityConfig,
  type LineItemCsvShape,
} from "../lib/importExport";
import { acceptanceAmount, lineExtendedPrice, LineItemError } from "../lib/customLineItems";
import { cardFeeRule } from "../lib/cardFee";
import { prepareStoredLineItems } from "../lib/attachedParts";
import { applyCatalogPrices, billableTemplateLines, callerSuppliedLines } from "../lib/templateLinePrice";
import { promoteLeadAfterAcceptedWork } from "../lib/leadRelationship";

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// Supply item validation
// Only keeps items with a positive-integer inventoryItemId and a positive finite
// quantity. Strips anything that could not have come from a legitimate picker.
function normaliseSupplies(raw: unknown): { inventoryItemId: number; name: string; quantity: number; unit: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { inventoryItemId: number; name: string; quantity: number; unit: string }[] = [];
  for (const s of raw) {
    if (typeof s !== "object" || s === null) continue;
    const { inventoryItemId, name, quantity, unit } = s as Record<string, unknown>;
    // Reject any non-integer value — parseInt("1.5") → 1 and parseInt("1abc") → 1
    // would both pass an isInteger check, so we only accept already-integer numbers.
    if (!Number.isInteger(inventoryItemId) || (inventoryItemId as number) <= 0) continue;
    const id = inventoryItemId as number;
    const qty = typeof quantity === "number" ? quantity : (typeof quantity === "string" && /^\d+(\.\d+)?$/.test(quantity.trim()) ? parseFloat(quantity) : NaN);
    if (!isFinite(qty) || qty <= 0) continue;
    if (typeof name !== "string" || !name.trim()) continue;
    out.push({ inventoryItemId: id, name: String(name).trim(), quantity: qty, unit: typeof unit === "string" ? unit.trim() : "" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Bulk import / export
// ---------------------------------------------------------------------------

const estimatesImportExportConfig: ImportExportEntityConfig = {
  entityKey: "estimates",
  fields: [
    { key: "id", header: "ID", hint: "Include to update an existing estimate instead of creating a new one" },
    { key: "customerEmail", header: "Customer Email", required: true, hint: "Looked up against existing customers" },
    { key: "propertyAddress", header: "Property Address", hint: "Looked up within the matched customer's properties" },
    { key: "status", header: "Status", hint: "draft, sent, approved, declined, expired" },
    { key: "scheduledAt", header: "Scheduled At" },
    { key: "expiresAt", header: "Expires At" },
    { key: "subtotal", header: "Subtotal" },
    { key: "tax", header: "Tax" },
    { key: "total", header: "Total" },
    { key: "notes", header: "Notes" },
    {
      key: "lineItems",
      header: "Line Items",
      hint: 'Optional. Format: "description=Aerate lawn|qty=1|unitprice=150; description=Overseed|qty=1|unitprice=200|optional=true". Subtotal/Total auto-computed if left blank. See docs for full syntax.',
    },
  ],
  exportColumns: [
    { key: "id", header: "ID" },
    { key: "customerName", header: "Customer Name" },
    { key: "customerEmail", header: "Customer Email" },
    { key: "propertyAddress", header: "Property Address" },
    { key: "status", header: "Status" },
    { key: "scheduledAt", header: "Scheduled At" },
    { key: "expiresAt", header: "Expires At" },
    { key: "subtotal", header: "Subtotal" },
    { key: "tax", header: "Tax" },
    { key: "total", header: "Total" },
    { key: "notes", header: "Notes" },
    { key: "lineItems", header: "Line Items" },
    { key: "createdAt", header: "Created At" },
  ],
  buildExportRows: async (tenantId, query) => {
    let where = eq(estimatesTable.tenantId, tenantId) as ReturnType<typeof eq>;
    if (query.status) where = and(where, eq(estimatesTable.status, query.status)) as typeof where;
    if (query.customerId) where = and(where, eq(estimatesTable.customerId, parseInt(query.customerId, 10))) as typeof where;
    if (query.startDate) where = and(where, sql`${estimatesTable.scheduledAt} >= ${query.startDate}::timestamptz`) as typeof where;
    if (query.endDate) where = and(where, sql`${estimatesTable.scheduledAt} <= ${query.endDate}::timestamptz`) as typeof where;

    const rows = await db
      .select({
        estimate: estimatesTable,
        customerName: customersTable.name,
        customerEmail: customersTable.email,
        propertyAddress: propertiesTable.address,
      })
      .from(estimatesTable)
      .leftJoin(customersTable, eq(estimatesTable.customerId, customersTable.id))
      .leftJoin(propertiesTable, eq(estimatesTable.propertyId, propertiesTable.id))
      .where(where)
      .orderBy(desc(estimatesTable.createdAt));

    return rows.map((r) => ({
      id: r.estimate.id,
      customerName: r.customerName ?? "",
      customerEmail: r.customerEmail ?? "",
      propertyAddress: r.propertyAddress ?? "",
      status: r.estimate.status,
      scheduledAt: r.estimate.scheduledAt?.toISOString() ?? "",
      expiresAt: r.estimate.expiresAt?.toISOString() ?? "",
      subtotal: r.estimate.subtotal,
      tax: r.estimate.tax,
      total: r.estimate.total,
      notes: r.estimate.notes ?? "",
      lineItems: encodeLineItemsCell((r.estimate.lineItems as LineItemCsvShape[]) ?? []),
      createdAt: r.estimate.createdAt.toISOString(),
    }));
  },
  parseRow: async (tenantId, raw) => {
    const errors: string[] = [];
    const customerEmail = requireString(raw.customerEmail, "Customer Email", errors);
    let lineItems: ReturnType<typeof decodeLineItemsCell> = [];
    try { lineItems = await prepareStoredLineItems(tenantId, decodeLineItemsCell(raw.lineItems, errors), "estimate"); }
    catch (error) { errors.push(error instanceof Error ? error.message : "Invalid line items"); }
    if (errors.length > 0 || !customerEmail) return { ok: false, errors };

    const [customer] = await db
      .select({ id: customersTable.id })
      .from(customersTable)
      .where(and(eq(customersTable.tenantId, tenantId), sql`lower(${customersTable.email}) = lower(${customerEmail})`))
      .limit(1);
    if (!customer) return { ok: false, errors: [`No customer found with email "${customerEmail}"`] };

    let propertyId: number | null = null;
    if (raw.propertyAddress?.trim()) {
      const [property] = await db
        .select({ id: propertiesTable.id })
        .from(propertiesTable)
        .where(and(
          eq(propertiesTable.tenantId, tenantId),
          eq(propertiesTable.customerId, customer.id),
          sql`lower(${propertiesTable.address}) = lower(${raw.propertyAddress.trim()})`,
        ))
        .limit(1);
      if (!property) return { ok: false, errors: [`No property found at "${raw.propertyAddress}" for that customer`] };
      propertyId = property.id;
    }

    const idNum = optionalNumber(raw.id, "ID", errors);
    const computedSubtotal = lineItems.length > 0 ? sumLineItems(lineItems) : 0;
    const subtotal = optionalNumber(raw.subtotal, "Subtotal", errors) ?? computedSubtotal;
    const tax = optionalNumber(raw.tax, "Tax", errors) ?? 0;
    const total = optionalNumber(raw.total, "Total", errors) ?? subtotal + tax;
    const scheduledAt = optionalDate(raw.scheduledAt, "Scheduled At", errors);
    const expiresAt = optionalDate(raw.expiresAt, "Expires At", errors);
    if (errors.length > 0) return { ok: false, errors };

    return {
      ok: true,
      values: {
        ...(idNum != null ? { id: idNum } : {}),
        customerId: customer.id,
        propertyId,
        status: optionalString(raw.status) ?? "draft",
        scheduledAt: scheduledAt ?? null,
        expiresAt: expiresAt ?? null,
        subtotal,
        tax,
        total,
        notes: optionalString(raw.notes) ?? null,
        ...(lineItems.length > 0 ? { lineItems } : {}),
      },
    };
  },
  findExisting: async (tenantId, values) => {
    if (values.id == null) return null;
    const id = Number(values.id);
    if (Number.isNaN(id)) return null;
    const [existing] = await db.select({ id: estimatesTable.id }).from(estimatesTable)
      .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId))).limit(1);
    return existing?.id ?? null;
  },
  insert: async (tenantId, values) => {
    const { id: _ignoredId, ...rest } = values;
    const [row] = await db.insert(estimatesTable).values({ tenantId, ...rest } as typeof estimatesTable.$inferInsert).returning({ id: estimatesTable.id });
    return row.id;
  },
  update: async (tenantId, id, values) => {
    const { id: _ignoredId, ...rest } = values;
    await db.update(estimatesTable).set(rest as Partial<typeof estimatesTable.$inferInsert>)
      .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  },
  getById: async (tenantId, id) => {
    const [row] = await db.select().from(estimatesTable).where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId))).limit(1);
    if (!row) return null;
    const { id: _id, tenantId: _t, createdAt: _c, ...rest } = row;
    return rest;
  },
  deleteById: async (tenantId, id) => {
    await db.delete(estimatesTable).where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  },
};
registerImportExportConfig(estimatesImportExportConfig);

router.get("/estimates/export", async (req, res): Promise<void> => {
  await handleExportRequest(req, res, getTenantId(req), estimatesImportExportConfig);
});

router.post("/estimates/import/preview", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportPreview(req, res, getTenantId(req), estimatesImportExportConfig);
});

router.post("/estimates/import/commit", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportCommit(req, res, getTenantId(req), estimatesImportExportConfig);
});

function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * For each mutual-exclusion group, keep only the first accepted item and
 * deselect the rest. Safe to call on items with no groupId (no-op for them).
 */
function normalizeGroupedSelections(items: EstimateLineItem[]): EstimateLineItem[] {
  const acceptedGroups = new Set<string>();
  return items.map(item => {
    if (!item.isOptional || !item.groupId || !item.acceptedByCustomer) return item;
    if (acceptedGroups.has(item.groupId)) {
      return { ...item, acceptedByCustomer: false };
    }
    acceptedGroups.add(item.groupId);
    return item;
  });
}

/**
 * Compute totals from line items.
 * Only required items (isOptional=false) and accepted optional items
 * (isOptional=true AND acceptedByCustomer=true) are counted.
 * Unaccepted optional add-ons are excluded so totals reflect billable value.
 */
function qtyNote(item: EstimateLineItem) {
  const unit = item.unit?.trim();
  if (item.qty === 1 && !unit) return "";
  return ` (qty ${item.qty}${unit ? ` ${unit}` : ""})`;
}

function estimateLinesFromTemplate(raw: unknown): EstimateLineItem[] {
  return billableTemplateLines(raw).map(row => ({
    ...row,
    id: typeof row.id === "string" ? row.id : crypto.randomUUID(),
    description: typeof row.description === "string" ? row.description : "",
    qty: Number(row.qty ?? row.quantity ?? 1) || 1,
    unitPrice: Number(row.unitPrice) || 0,
    markup: Number(row.markup) || 0,
    discount: Number(row.discount) || 0,
    isOptional: row.isOptional === true,
    acceptedByCustomer: row.isOptional === true ? row.acceptedByCustomer === true : true,
  })) as EstimateLineItem[];
}

function calcTotals(lineItems: EstimateLineItem[]) {
  // For grouped optional items, only the first accepted item per group is counted.
  const countedGroups = new Set<string>();
  let subtotal = 0;
  for (const item of lineItems) {
    // Skip optional items that the customer has not accepted
    if (item.isOptional && !item.acceptedByCustomer) continue;
    // For grouped optional items, only count one per group
    if (item.isOptional && item.groupId) {
      if (countedGroups.has(item.groupId)) continue;
      countedGroups.add(item.groupId);
    }
    subtotal += lineExtendedPrice(item);
  }
  const tax = 0; // tax handled separately if needed
  return { subtotal, tax, total: subtotal + tax };
}

/** Allowed status transitions for the PATCH endpoint (admin use) */
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  draft:    ["sent", "expired"],
  sent:     ["draft", "expired", "approved", "declined"],
  approved: [],   // terminal — use /convert to progress further
  declined: [],   // terminal
  expired:  [],   // terminal
};

interface EstimateLineItem {
  id: string;
  serviceId?: number | null;
  description: string;
  qty: number;
  unitPrice: number;
  markup: number;
  discount: number;
  isOptional: boolean;
  optionalPitchLine?: string | null;
  acceptedByCustomer: boolean;
  /** If set, items sharing this groupId are mutually exclusive (radio set) */
  groupId?: string | null;
  /** custom = pass-through. Absent on existing service and part lines. */
  kind?: "service" | "part" | "custom" | null;
  unit?: string | null;
  internalCost?: number | null;
  inventoryItemId?: number | null;
}

function formatEstimate(
  e: typeof estimatesTable.$inferSelect,
  extras?: { customerName?: string | null; assigneeName?: string | null; propertyAddress?: string | null; templateName?: string | null }
) {
  return {
    ...e,
    lineItems: (e.lineItems as unknown[]) ?? [],
    scheduledAt: e.scheduledAt?.toISOString() ?? null,
    expiresAt: e.expiresAt?.toISOString() ?? null,
    sentAt: e.sentAt?.toISOString() ?? null,
    approvedAt: e.approvedAt?.toISOString() ?? null,
    declinedAt: e.declinedAt?.toISOString() ?? null,
    archivedAt: e.archivedAt?.toISOString() ?? null,
    depositPaidAt: e.depositPaidAt?.toISOString() ?? null,
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
    viewCount: e.viewCount ?? 0,
    firstViewedAt: e.firstViewedAt?.toISOString() ?? null,
    lastViewedAt: e.lastViewedAt?.toISOString() ?? null,
    customerName: extras?.customerName ?? null,
    assigneeName: extras?.assigneeName ?? null,
    propertyAddress: extras?.propertyAddress ?? null,
    templateName: extras?.templateName ?? null,
  };
}

/** Compute the deposit amount in dollars given estimate totals and payment requirement. */
function calcDepositAmount(paymentRequirement: string | null, depositValue: number | null, total: number): number {
  return acceptanceAmount(paymentRequirement, depositValue, total);
}

const VALID_PAYMENT_REQUIREMENTS = ["none", "full", "deposit_pct", "deposit_fixed"] as const;

/**
 * Validates payment-term fields.
 * Returns a human-readable error string on failure, or null when valid.
 */
function validatePaymentTerms(
  req: string | null | undefined,
  val: number | null | undefined,
): string | null {
  const r = req ?? "none";
  if (!(VALID_PAYMENT_REQUIREMENTS as readonly string[]).includes(r)) {
    return `paymentRequirement must be one of: ${VALID_PAYMENT_REQUIREMENTS.join(", ")}`;
  }
  if (r === "deposit_pct") {
    const n = typeof val === "number" ? val : (val != null ? parseFloat(String(val)) : NaN);
    if (!isFinite(n) || n <= 0 || n > 100) {
      return "depositValue must be a number in (0, 100] for deposit_pct";
    }
  }
  if (r === "deposit_fixed") {
    const n = typeof val === "number" ? val : (val != null ? parseFloat(String(val)) : NaN);
    if (!isFinite(n) || n <= 0) {
      return "depositValue must be a finite positive number for deposit_fixed";
    }
  }
  return null;
}

// ── LIST ──────────────────────────────────────────────────────────────────────
router.get("/estimates", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { status, assigneeId, customerId, startDate, endDate, includeArchived } = req.query as Record<string, string>;

  let where = includeArchived === "true"
    ? eq(estimatesTable.tenantId, tenantId)
    : and(eq(estimatesTable.tenantId, tenantId), isNull(estimatesTable.archivedAt));
  if (status) where = and(where, eq(estimatesTable.status, status)) as typeof where;
  if (assigneeId) where = and(where, eq(estimatesTable.assigneeId, parseInt(assigneeId, 10))) as typeof where;
  if (customerId) where = and(where, eq(estimatesTable.customerId, parseInt(customerId, 10))) as typeof where;
  if (startDate) where = and(where, sql`${estimatesTable.scheduledAt} >= ${startDate}::timestamptz`) as typeof where;
  if (endDate) where = and(where, sql`${estimatesTable.scheduledAt} <= ${endDate}::timestamptz`) as typeof where;

  const rows = await db
    .select({
      estimate: estimatesTable,
      customerName: customersTable.name,
      assigneeName: usersTable.name,
      propertyAddress: propertiesTable.address,
    })
    .from(estimatesTable)
    .leftJoin(customersTable, eq(estimatesTable.customerId, customersTable.id))
    .leftJoin(usersTable, eq(estimatesTable.assigneeId, usersTable.id))
    .leftJoin(propertiesTable, eq(estimatesTable.propertyId, propertiesTable.id))
    .where(where)
    .orderBy(desc(estimatesTable.createdAt));

  res.json(await applyCallContacts(tenantId, rows.map(r => formatEstimate(r.estimate, {
    customerName: r.customerName,
    assigneeName: r.assigneeName,
    propertyAddress: r.propertyAddress,
  }))));
});

// ── PIPELINE STATS ────────────────────────────────────────────────────────────
router.get("/estimates/pipeline", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);

  const rows = await db
    .select({ status: estimatesTable.status, total: estimatesTable.total, lineItems: estimatesTable.lineItems })
    .from(estimatesTable)
    .where(and(eq(estimatesTable.tenantId, tenantId), isNull(estimatesTable.archivedAt)));

  let pipelineValue = 0;
  let upsellRevenue = 0;

  for (const r of rows) {
    if (r.status === "sent") pipelineValue += r.total ?? 0;
    if (r.status === "approved") {
      const items = (r.lineItems as EstimateLineItem[]) ?? [];
      for (const item of items) {
        if (item.isOptional && item.acceptedByCustomer) {
          upsellRevenue += lineExtendedPrice(item);
        }
      }
    }
  }

  res.json({ pipelineValue, upsellRevenue });
});

// ── CREATE ────────────────────────────────────────────────────────────────────
router.post("/estimates", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { customerId, propertyId, blueprintId, assigneeId, visitMode, scheduledAt, expiresAt, notes, lineItems, templateId, estimatedDurationMin, suppliesNeeded, paymentRequirement, depositValue } = req.body;

  let items: EstimateLineItem[] = [];
  let resolvedTemplateId: number | null = null;
  const [wordingDefaults] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  let resolvedNotes = wordingDefaults?.defaultEstimateNotes ?? null;
  let resolvedTerms = wordingDefaults?.defaultEstimateTerms ?? null;

  // Caller lines win. A blank request uses the chosen template, or the tenant default.
  const explicitTemplateId = templateId != null && String(templateId).trim() !== "" ? parseInt(String(templateId), 10) : null;
  const requestedTemplateId = explicitTemplateId && Number.isInteger(explicitTemplateId)
    ? explicitTemplateId
    : wordingDefaults?.defaultEstimateTemplateId ?? null;
  const supplied = callerSuppliedLines(lineItems);
  if (requestedTemplateId) {
    const [tmpl] = await db.select().from(estimateTemplatesTable).where(and(eq(estimateTemplatesTable.id, requestedTemplateId), eq(estimateTemplatesTable.tenantId, tenantId)));
    if (tmpl) {
      resolvedTemplateId = tmpl.id;
      resolvedNotes = tmpl.notes ?? resolvedNotes;
      resolvedTerms = tmpl.termsText ?? resolvedTerms;
      if (!notes && !tmpl.notes) {
        const intro = (Array.isArray(tmpl.lineItems) ? tmpl.lineItems : []).find(item =>
          item && typeof item === "object" && (item as { type?: string; role?: string }).type === "text_block" && (item as { role?: string }).role === "intro");
        const content = intro && typeof (intro as { content?: unknown }).content === "string" ? (intro as { content: string }).content.trim() : "";
        if (content) resolvedNotes = content;
      }
      if (!supplied) items = estimateLinesFromTemplate(tmpl.lineItems);
    }
  }
  if (supplied) items = estimateLinesFromTemplate(lineItems);

  try { items = await prepareStoredLineItems(tenantId, items, "estimate"); }
  catch (error) {
    res.status(error instanceof LineItemError ? error.status : 400).json({ error: error instanceof Error ? error.message : "Invalid line items" });
    return;
  }
  const estimatePropertyId = propertyId ? parseInt(String(propertyId), 10) : null;
  items = await applyCatalogPrices(
    tenantId,
    items as Array<EstimateLineItem & Record<string, unknown>>,
    () => Number.isInteger(estimatePropertyId) ? estimatePropertyId : null,
  ) as EstimateLineItem[];
  const { subtotal, tax, total } = calcTotals(items);
  const { policy: depositPolicy, depositConfigured } = await effectivePaymentPolicy(db, tenantId, customerId, req.body.serviceId,
    { total, serviceIds: items.filter(item => !item.isOptional || item.acceptedByCustomer).map(item => item.serviceId!).filter(Boolean) });
  const depositSettings = readEstimateDepositSettings(wordingDefaults?.paymentPolicy);
  const customized = depositSettings.enabled && depositSettings.allowEstimateOverrides && req.body.depositOverride === true;
  const policyRequirement = depositPolicy.requirePrepay || depositPolicy.depositType === "full" ? "full" : depositPolicy.depositType === "fixed"
    ? "deposit_fixed" : depositPolicy.depositType === "percent" ? "deposit_pct" : "none";

  // Validate payment terms before persisting
  const payTermErr = validatePaymentTerms(paymentRequirement, depositValue != null ? parseFloat(String(depositValue)) : undefined);
  if (payTermErr) { res.status(400).json({ error: payTermErr }); return; }

  // Default expiry 30 days
  const defaultExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  const [estimate] = await db.insert(estimatesTable).values({
    tenantId,
    customerId: customerId ? parseInt(customerId, 10) : null,
    propertyId: propertyId ? parseInt(propertyId, 10) : null,
    blueprintId: blueprintId ? parseInt(blueprintId, 10) : null,
    templateId: resolvedTemplateId,
    assigneeId: assigneeId ? parseInt(assigneeId, 10) : null,
    visitMode: visitMode ?? "scheduled",
    scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
    expiresAt: expiresAt ? new Date(expiresAt) : defaultExpiry,
    notes: notes ?? resolvedNotes,
    termsText: req.body.termsText ?? resolvedTerms,
    lineItems: items,
    subtotal,
    tax,
    total,
    estimatedDurationMin: estimatedDurationMin != null ? parseInt(String(estimatedDurationMin), 10) : null,
    suppliesNeeded: normaliseSupplies(suppliesNeeded),
    paymentRequirement: customized
      ? (total > 0 ? paymentRequirement ?? "none" : "none")
      : depositConfigured || depositPolicy.requirePrepay ? (total > 0 ? policyRequirement : "none") : paymentRequirement ?? "none",
    depositValue: customized
      ? (paymentRequirement === "deposit_fixed" ? Math.min(parseFloat(String(depositValue ?? 0)) || 0, total) : paymentRequirement === "deposit_pct" ? parseFloat(String(depositValue)) : null)
      : depositConfigured || depositPolicy.requirePrepay ? (policyRequirement === "deposit_fixed" ? Math.min(depositPolicy.depositValue ?? 0, total) : depositPolicy.depositValue) : depositValue != null ? parseFloat(String(depositValue)) : null,
    depositOverride: customized,
    status: "draft",
  }).returning();

  res.status(201).json(formatEstimate(estimate));
});

// ── GET ONE ───────────────────────────────────────────────────────────────────
router.get("/estimates/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(String(req.params.id), 10);

  const [row] = await db
    .select({
      estimate: estimatesTable,
      customerName: customersTable.name,
      assigneeName: usersTable.name,
      propertyAddress: propertiesTable.address,
      templateName: estimateTemplatesTable.name,
    })
    .from(estimatesTable)
    .leftJoin(customersTable, eq(estimatesTable.customerId, customersTable.id))
    .leftJoin(usersTable, eq(estimatesTable.assigneeId, usersTable.id))
    .leftJoin(propertiesTable, eq(estimatesTable.propertyId, propertiesTable.id))
    .leftJoin(estimateTemplatesTable, eq(estimatesTable.templateId, estimateTemplatesTable.id))
    .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));

  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  const estimatePayload = formatEstimate(row.estimate, { customerName: row.customerName, assigneeName: row.assigneeName, propertyAddress: row.propertyAddress, templateName: row.templateName });
  res.json((await applyCallContacts(tenantId, [estimatePayload]))[0]);
});

// ── UPDATE ────────────────────────────────────────────────────────────────────
router.patch("/estimates/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const id = parseInt(req.params.id, 10);
  const { customerId, propertyId, assigneeId, visitMode, scheduledAt, expiresAt, notes, lineItems, status, estimatedDurationMin, suppliesNeeded, paymentRequirement, depositValue } = req.body;
  if (status && !(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }

  // Always fetch the current record upfront — needed for status-transition
  // validation, deposit-paid guard, and payment-term validation on partial updates.
  const [current] = await db
    .select({ status: estimatesTable.status, depositPaidAt: estimatesTable.depositPaidAt, paymentRequirement: estimatesTable.paymentRequirement, depositValue: estimatesTable.depositValue })
    .from(estimatesTable)
    .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  if (!current) { res.status(404).json({ error: "Not found" }); return; }

  // Once a deposit or full payment has been collected, lock the fields that
  // determine the charged amount. Allowing staff to change line items or payment
  // terms after the customer has paid would either break the 409 integrity check
  // at approval time (full/pct) or silently change the approved scope (fixed).
  if (current.depositPaidAt) {
    const lockedFields = ["lineItems", "paymentRequirement", "depositValue", "status"] as const;
    const attempted = lockedFields.filter(f => req.body[f] !== undefined);
    if (attempted.length > 0) {
      res.status(409).json({
        error: `Cannot change ${attempted.join(", ")} after a deposit has been collected for this estimate. Issue a refund first if the scope needs to change.`,
      });
      return;
    }
  }

  const updateData: Partial<typeof estimatesTable.$inferInsert> = {};
  if (customerId !== undefined) updateData.customerId = customerId ? parseInt(customerId, 10) : null;
  if (propertyId !== undefined) updateData.propertyId = propertyId ? parseInt(propertyId, 10) : null;
  if (assigneeId !== undefined) updateData.assigneeId = assigneeId ? parseInt(assigneeId, 10) : null;
  if (visitMode) updateData.visitMode = visitMode;
  if (scheduledAt !== undefined) updateData.scheduledAt = scheduledAt ? new Date(scheduledAt) : null;
  if (expiresAt !== undefined) updateData.expiresAt = expiresAt ? new Date(expiresAt) : null;
  if (notes !== undefined) updateData.notes = notes;
  if (req.body.termsText !== undefined) updateData.termsText = req.body.termsText;
  if (status) {
    const allowed = ALLOWED_TRANSITIONS[current.status] ?? [];
    if (!allowed.includes(status)) {
      res.status(409).json({ error: `Cannot transition estimate from '${current.status}' to '${status}'` });
      return;
    }
    updateData.status = status;
    if (status === "approved") updateData.approvedAt = new Date();
    if (status === "declined") updateData.declinedAt = new Date();
  }
  if (estimatedDurationMin !== undefined) updateData.estimatedDurationMin = estimatedDurationMin != null ? parseInt(String(estimatedDurationMin), 10) : null;
  if (suppliesNeeded !== undefined) (updateData as any).suppliesNeeded = normaliseSupplies(suppliesNeeded);
  if (paymentRequirement !== undefined || depositValue !== undefined) {
    // Resolve the effective term set: use the incoming value if provided, otherwise
    // fall back to the value already persisted.  This prevents partial updates from
    // silently bypassing validation (e.g. sending only depositValue=0 with an existing
    // deposit_pct requirement).
    const effectiveReq = paymentRequirement !== undefined ? (paymentRequirement ?? "none") : (current.paymentRequirement ?? "none");
    const rawVal = depositValue !== undefined ? depositValue : current.depositValue;
    const effectiveVal = rawVal != null ? parseFloat(String(rawVal)) : undefined;
    const payTermErr = validatePaymentTerms(effectiveReq, effectiveVal);
    if (payTermErr) { res.status(400).json({ error: payTermErr }); return; }
    if (paymentRequirement !== undefined) updateData.paymentRequirement = effectiveReq;
    if (depositValue !== undefined) updateData.depositValue = effectiveVal != null ? effectiveVal : null;
  }
  if (lineItems !== undefined) {
    let items: EstimateLineItem[];
    try { items = await prepareStoredLineItems(tenantId, lineItems, "estimate"); }
    catch (error) {
      res.status(error instanceof LineItemError ? error.status : 400).json({ error: error instanceof Error ? error.message : "Invalid line items" });
      return;
    }
    const { subtotal, tax, total } = calcTotals(items);
    updateData.lineItems = items;
    updateData.subtotal = subtotal;
    updateData.tax = tax;
    updateData.total = total;
  }

  const [updated] = await db.update(estimatesTable)
    .set(updateData)
    .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)))
    .returning();

  if (!updated) { res.status(404).json({ error: "Not found" }); return; }

  // Same archive-on-decline side effect as the public respond endpoint — status can also transition
  // to declined from here (staff manually marking an estimate declined), so the blueprint must be
  // archived from this path too, not just the customer-facing token respond flow.
  if (updateData.status === "declined" && updated.blueprintId) {
    await db.update(blueprintsTable)
      .set({ isArchived: true, archivedAt: new Date() })
      .where(and(eq(blueprintsTable.id, updated.blueprintId), eq(blueprintsTable.tenantId, updated.tenantId)));
  }
  if (updateData.status === "approved") await promoteLeadAfterAcceptedWork(tenantId, updated.customerId);

  res.json(formatEstimate(updated));
});

// ── LIFECYCLE ──────────────────────────────────────────────────────────────────
router.post("/estimates/:id/archive", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  const [updated] = await db.update(estimatesTable)
    .set({ isArchived: true, archivedAt: new Date() })
    .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  res.json(formatEstimate(updated));
});

router.post("/estimates/:id/restore", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  const [updated] = await db.update(estimatesTable)
    .set({ isArchived: false, archivedAt: null })
    .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  res.json(formatEstimate(updated));
});

// Permanent deletion is intentionally stricter than archiving. The explicit
// body confirmation also prevents accidental deletes from generic clients.
router.delete("/estimates/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isOwnerRole(tenantId, userId))) {
    res.status(403).json({ error: "Permanent deletion is restricted to the company owner" });
    return;
  }
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: "Explicit confirmation is required to permanently delete an estimate" });
    return;
  }
  const id = parseInt(req.params.id, 10);
  const [estimate] = await db.select({
    id: estimatesTable.id,
    status: estimatesTable.status,
    convertedToJobId: estimatesTable.convertedToJobId,
    depositPaidAt: estimatesTable.depositPaidAt,
    blueprintId: estimatesTable.blueprintId,
  }).from(estimatesTable).where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  if (!estimate) { res.status(404).json({ error: "Not found" }); return; }
  if (estimate.convertedToJobId) {
    res.status(409).json({ error: "Converted estimates must be archived so job history is preserved" });
    return;
  }
  if (estimate.status === "approved") {
    res.status(409).json({ error: "Approved estimates must be archived so approval history is preserved" });
    return;
  }
  if (estimate.depositPaidAt) {
    res.status(409).json({ error: "Estimates with collected deposits must be archived so payment history is preserved" });
    return;
  }
  await db.delete(estimatesTable).where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  res.sendStatus(204);
});

router.post("/estimates/:id/delivery-fee", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);
  const channel = req.body?.channel;
  if (channel !== "email" && channel !== "sms" && channel !== "mail" && channel !== "portal") {
    res.status(400).json({ error: "channel must be email, sms, mail, or portal" });
    return;
  }
  try {
    const priced = await chargeDeliveryMethod(tenantId, "estimate", id, channel, typeof req.body?.deliveryMethodId === "string" ? req.body.deliveryMethodId : null);
    res.json(priced);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500) { res.status(status).json({ error: (error as Error).message }); return; }
    throw error;
  }
});

// ── SEND ──────────────────────────────────────────────────────────────────────
router.post("/estimates/:id/send", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);

  const [current] = await db.select().from(estimatesTable).where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  if (!current) { res.status(404).json({ error: "Not found" }); return; }
  if (!["draft"].includes(current.status)) {
    res.status(409).json({ error: `Cannot send estimate in status: ${current.status}` });
    return;
  }
  try {
    await chargeDeliveryMethod(tenantId, "estimate", id, "email", typeof req.body?.deliveryMethodId === "string" ? req.body.deliveryMethodId : null);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500) { res.status(status).json({ error: (error as Error).message }); return; }
    throw error;
  }

  const token = current.approvalToken ?? generateToken();
  const [updated] = await db.update(estimatesTable)
    .set({ status: "sent", sentAt: new Date(), approvalToken: token })
    .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)))
    .returning();

  // ── Email the customer ─────────────────────────────────────────────────────
  let emailSent = false;
  let emailError: string | undefined;

  try {
    const [tenant, customer, property] = await Promise.all([
      db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId)).then(r => r[0]),
      updated.customerId
        ? db.select().from(customersTable).where(eq(customersTable.id, updated.customerId)).then(r => r[0])
        : Promise.resolve(undefined),
      updated.propertyId
        ? db.select({ address: propertiesTable.address }).from(propertiesTable).where(eq(propertiesTable.id, updated.propertyId)).then(r => r[0])
        : Promise.resolve(undefined),
    ]);

    if (tenant && customer?.email && !customer.emailOptOut) {
      const domain = new URL(publicAppUrl).host;

      if (domain) {
        const approvalUrl = await companyDocumentLink(tenantId, "estimate", token);
        const companyName = tenant.name ?? "Your service provider";
        const firstName = customer.name.split(" ")[0] ?? customer.name;

        const items = (updated.lineItems as EstimateLineItem[]) ?? [];
        const requiredItems = items.filter(i => !i.isOptional);
        const optionalItems = items.filter(i => i.isOptional);

        const formatMoney = (n: number) => `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const expiryLine = updated.expiresAt
          ? `This estimate expires on ${updated.expiresAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.`
          : null;

        const serviceLines = requiredItems.map(item => {
          const lineTotal = lineExtendedPrice(item);
          return `  • ${item.description}${qtyNote(item)} — ${formatMoney(lineTotal)}`;
        });
        const optionalLines = optionalItems.map(item => {
          const lineTotal = lineExtendedPrice(item);
          return `  • ${item.description} — ${formatMoney(lineTotal)} (optional add-on)${item.optionalPitchLine ? `\n    ${item.optionalPitchLine}` : ""}`;
        });

        const subject = `Your estimate from ${companyName} — ${formatMoney(updated.total ?? 0)}`;
        const body = [
          `Hi ${firstName},`,
          "",
          `${companyName} has prepared an estimate for you.`,
          "",
          property?.address ? `Property: ${property.address}` : null,
          "",
          "── Services ──",
          ...serviceLines,
          ...(optionalLines.length > 0 ? ["", "── Optional Add-Ons ──", ...optionalLines] : []),
          "",
          `Total: ${formatMoney(updated.total ?? 0)}`,
          "",
          expiryLine,
          "",
          "To review and approve your estimate, visit:",
          approvalUrl,
          "",
          "If you have any questions, feel free to reply to this email.",
          "",
          `Thank you,`,
          companyName,
        ].filter(l => l !== null).join("\n");

        // ── HTML email ─────────────────────────────────────────────────────────
        const accentColor = "#2d6a4f";
        const logoHtml = tenant.logoUrl
          ? `<img src="${tenant.logoUrl}" alt="${companyName}" style="max-height:60px;max-width:200px;display:block;margin:0 auto 12px;">`
          : "";

        const buildItemRow = (item: EstimateLineItem, badge?: string) => {
          const lineTotal = lineExtendedPrice(item);
          const badgeHtml = badge
            ? ` <span style="font-size:11px;color:#6b7280;background:#f3f4f6;border-radius:4px;padding:1px 6px;">${badge}</span>`
            : "";
          return `
            <tr>
              <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;color:#374151;">
                ${item.description}${badgeHtml}
                ${item.optionalPitchLine ? `<div style="font-size:12px;color:#6b7280;margin-top:3px;">${item.optionalPitchLine}</div>` : ""}
              </td>
              <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;color:#374151;text-align:center;white-space:nowrap;">${item.qty !== 1 ? `×${item.qty}` : "—"}</td>
              <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;color:#374151;text-align:right;white-space:nowrap;">${formatMoney(lineTotal)}</td>
            </tr>`;
        };

        const requiredRows = requiredItems.map(i => buildItemRow(i)).join("");
        const optionalRows = optionalItems.map(i => buildItemRow(i, "optional add-on")).join("");
        const optionalSection = optionalItems.length > 0 ? `
          <tr>
            <td colspan="3" style="padding:14px 12px 6px;font-weight:600;color:#4b5563;font-size:13px;text-transform:uppercase;letter-spacing:0.05em;">Optional Add-Ons</td>
          </tr>
          ${optionalRows}` : "";

        const propertyRow = property?.address
          ? `<p style="margin:0 0 16px;color:#6b7280;font-size:14px;">📍 ${property.address}</p>`
          : "";

        const expiryHtml = updated.expiresAt
          ? `<p style="margin:16px 0 0;font-size:13px;color:#9ca3af;">This estimate expires on ${updated.expiresAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.</p>`
          : "";

        const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;padding:32px 16px;">
    <tr><td align="center">
      <table width="100%" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.08);">

        <!-- Header -->
        <tr>
          <td style="background:${accentColor};padding:32px 24px;text-align:center;">
            ${logoHtml}
            <p style="margin:0;font-size:20px;font-weight:700;color:#ffffff;">${companyName}</p>
            <p style="margin:6px 0 0;font-size:14px;color:rgba(255,255,255,0.8);">Estimate for Services</p>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="padding:28px 28px 0;">
            <p style="margin:0 0 8px;font-size:16px;color:#111827;">Hi ${firstName},</p>
            <p style="margin:0 0 20px;color:#4b5563;font-size:15px;">${companyName} has prepared an estimate for you. Please review the details below and click the button to approve.</p>
            ${propertyRow}
          </td>
        </tr>

        <!-- Line items -->
        <tr>
          <td style="padding:0 28px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;font-size:14px;">
              <thead>
                <tr style="background:#f3f4f6;">
                  <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151;">Service</th>
                  <th style="padding:10px 12px;text-align:center;font-weight:600;color:#374151;">Qty</th>
                  <th style="padding:10px 12px;text-align:right;font-weight:600;color:#374151;">Amount</th>
                </tr>
              </thead>
              <tbody>
                ${requiredRows}
                ${optionalSection}
                <tr style="background:#f9fafb;">
                  <td colspan="2" style="padding:12px;font-weight:700;color:#111827;font-size:15px;">Total</td>
                  <td style="padding:12px;font-weight:700;color:${accentColor};font-size:16px;text-align:right;">${formatMoney(updated.total ?? 0)}</td>
                </tr>
              </tbody>
            </table>
          </td>
        </tr>

        <!-- CTA -->
        <tr>
          <td style="padding:28px;text-align:center;">
            <a href="${approvalUrl}" style="display:inline-block;background:${accentColor};color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 36px;border-radius:8px;">Approve Estimate</a>
            ${expiryHtml}
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:20px 28px;border-top:1px solid #e5e7eb;text-align:center;font-size:13px;color:#9ca3af;">
            If you have any questions, simply reply to this email.<br>
            &mdash; ${companyName}
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;

        const emailProviderConfig: EmailProviderConfig = {
          provider: (tenant.emailProvider as "smtp" | "sendgrid" | "mailgun" | "resend" | "gmail" | null) ?? null,
          config: (tenant.emailProviderConfig as Record<string, string>) ?? {},
          fromAddress: tenant.businessEmail ?? (tenant.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
        };

        const result = await sendDocumentEmail(emailProviderConfig, customer.email, subject, body, html,{tenantId,documentType:"estimate",documentId:updated.id});
        emailSent = result.success;
        emailError = result.error;

        await db.insert(communicationsLogTable).values({
          tenantId,
          customerId: customer.id,
          direction: "outbound",
          channel: "email",
          toAddress: customer.email,
          subject,
          body,
          status: result.success ? "sent" : "failed",
          externalId: result.externalId ?? null,
          errorNote: result.error ?? null,
          messageType: "manual",
        });
      } else {
        emailError = "No public domain configured (REPLIT_DOMAINS/REPLIT_DEV_DOMAIN unset)";
        logger.warn({ estimateId: id, tenantId }, "Cannot email estimate: no public domain configured");
      }
    }
  } catch (err) {
    emailError = String(err);
    logger.error({ err, estimateId: id, tenantId }, "Failed to send estimate email");
  }

  res.json({ ...formatEstimate(updated), approvalToken: token, emailSent, emailError: emailError ?? null });
});

// ── RESEND ────────────────────────────────────────────────────────────────────
router.post("/estimates/:id/resend", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);

  const [current] = await db
    .select()
    .from(estimatesTable)
    .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  if (!current) { res.status(404).json({ error: "Not found" }); return; }
  if (current.status !== "sent") {
    res.status(409).json({ error: `Can only resend estimates in 'sent' status; current status: ${current.status}` });
    return;
  }
  try {
    await chargeDeliveryMethod(tenantId, "estimate", id, "email", typeof req.body?.deliveryMethodId === "string" ? req.body.deliveryMethodId : null);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500) { res.status(status).json({ error: (error as Error).message }); return; }
    throw error;
  }

  // Reuse the existing token — no rotation so the customer's original link still works
  const token = current.approvalToken ?? generateToken();
  if (!current.approvalToken) {
    await db.update(estimatesTable)
      .set({ approvalToken: token })
      .where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  }

  let emailSent = false;
  let emailError: string | undefined;

  try {
    const [tenant, customer, property] = await Promise.all([
      db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId)).then(r => r[0]),
      current.customerId
        ? db.select().from(customersTable).where(eq(customersTable.id, current.customerId)).then(r => r[0])
        : Promise.resolve(undefined),
      current.propertyId
        ? db.select({ address: propertiesTable.address }).from(propertiesTable).where(eq(propertiesTable.id, current.propertyId)).then(r => r[0])
        : Promise.resolve(undefined),
    ]);

    if (tenant && customer?.email && !customer.emailOptOut) {
      const domain = new URL(publicAppUrl).host;

      if (domain) {
        const approvalUrl = await companyDocumentLink(tenantId, "estimate", token);
        const companyName = tenant.name ?? "Your service provider";
        const firstName = customer.name.split(" ")[0] ?? customer.name;

        const items = (current.lineItems as EstimateLineItem[]) ?? [];
        const requiredItems = items.filter(i => !i.isOptional);
        const optionalItems = items.filter(i => i.isOptional);

        const formatMoney = (n: number) => `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const expiryLine = current.expiresAt
          ? `This estimate expires on ${current.expiresAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.`
          : null;

        const serviceLines = requiredItems.map(item => {
          const lineTotal = lineExtendedPrice(item);
          return `  • ${item.description}${qtyNote(item)} — ${formatMoney(lineTotal)}`;
        });
        const optionalLines = optionalItems.map(item => {
          const lineTotal = lineExtendedPrice(item);
          return `  • ${item.description} — ${formatMoney(lineTotal)} (optional add-on)${item.optionalPitchLine ? `\n    ${item.optionalPitchLine}` : ""}`;
        });

        const subject = `Your estimate from ${companyName} — ${formatMoney(current.total ?? 0)}`;
        const body = [
          `Hi ${firstName},`,
          "",
          `${companyName} has prepared an estimate for you.`,
          "",
          property?.address ? `Property: ${property.address}` : null,
          "",
          "── Services ──",
          ...serviceLines,
          ...(optionalLines.length > 0 ? ["", "── Optional Add-Ons ──", ...optionalLines] : []),
          "",
          `Total: ${formatMoney(current.total ?? 0)}`,
          "",
          expiryLine,
          "",
          "To review and approve your estimate, visit:",
          approvalUrl,
          "",
          "If you have any questions, feel free to reply to this email.",
          "",
          `Thank you,`,
          companyName,
        ].filter(l => l !== null).join("\n");

        const emailProviderConfig: EmailProviderConfig = {
          provider: (tenant.emailProvider as "smtp" | "sendgrid" | "mailgun" | "resend" | "gmail" | null) ?? null,
          config: (tenant.emailProviderConfig as Record<string, string>) ?? {},
          fromAddress: tenant.businessEmail ?? (tenant.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
        };

        const result = await sendDocumentEmail(emailProviderConfig, customer.email, subject, body, undefined, { tenantId, documentType: "estimate", documentId: id });
        emailSent = result.success;
        emailError = result.error;

        await db.insert(communicationsLogTable).values({
          tenantId,
          customerId: customer.id,
          direction: "outbound",
          channel: "email",
          toAddress: customer.email,
          subject,
          body,
          status: result.success ? "sent" : "failed",
          externalId: result.externalId ?? null,
          errorNote: result.error ?? null,
          messageType: "manual",
        });
      } else {
        emailError = "No public domain configured (REPLIT_DOMAINS/REPLIT_DEV_DOMAIN unset)";
        logger.warn({ estimateId: id, tenantId }, "Cannot resend estimate: no public domain configured");
      }
    } else if (!customer?.email) {
      emailError = "Customer has no email address on file";
    } else if (customer?.emailOptOut) {
      emailError = "Customer has opted out of email";
    }
  } catch (err) {
    emailError = String(err);
    logger.error({ err, estimateId: id, tenantId }, "Failed to resend estimate email");
  }

  res.json({ emailSent, emailError: emailError ?? null });
});

// ── CONVERT TO JOB ────────────────────────────────────────────────────────────
router.post("/estimates/:id/convert", requireVerifiedStaff, async (req, res): Promise<void> => {
  const tenantId = res.locals.staffTenantId as number;
  if (!["company_owner", "office_manager", "department_manager", "crew_manager"].includes(await getCallerRole(tenantId, res.locals.staffUserId as number))) {
    res.status(403).json({ error: "Manager role required to convert estimates to jobs" }); return;
  }
  const id = parseInt(String(req.params.id), 10);

  const {
    scheduledAt,
    assigneeId,
    crewId,
    invoiceNow = true,
    title,
  } = req.body as {
    scheduledAt?: string;
    assigneeId?: number | string;
    crewId?: number | string;
    invoiceNow?: boolean;
    title?: string;
  };

  const [estimate] = await db.select().from(estimatesTable).where(and(eq(estimatesTable.id, id), eq(estimatesTable.tenantId, tenantId)));
  if (!estimate) { res.status(404).json({ error: "Not found" }); return; }

  if (estimate.status !== "approved") {
    res.status(409).json({ error: "Only approved estimates can be converted to jobs" });
    return;
  }
  if (estimate.convertedToJobId) {
    res.status(409).json({ error: "Estimate already converted to job", jobId: estimate.convertedToJobId });
    return;
  }

  // Only include required + accepted optional items
  const bookingDuration = req.body.estimatedDuration === undefined ? estimate.estimatedDurationMin : Number(req.body.estimatedDuration);
  if (req.body.estimatedDuration !== undefined && (!Number.isSafeInteger(bookingDuration) || Number(bookingDuration) <= 0)) {
    res.status(400).json({ error: "Job duration must be a positive whole number of minutes" }); return;
  }
  const allItems = normalizeGroupedSelections((estimate.lineItems as EstimateLineItem[]) ?? []);
  const jobItems = allItems.filter(item => !item.isOptional || item.acceptedByCustomer);
  const { subtotal: _s, tax: _t, total } = calcTotals(jobItems);

  const resolvedScheduledAt = scheduledAt
    ? new Date(scheduledAt)
    : (estimate.scheduledAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000));

  // Scheduling reads Require Deposit to Schedule from Estimate Settings (payment_policy.scheduleDeposit).
  const [job] = await paymentGuardedJobInsert(db).values({
    tenantId,
    title: title?.trim() || `Job from Estimate #${estimate.id}`,
    description: estimate.notes ?? null,
    status: "scheduled",
    priority: "normal",
    customerId: estimate.customerId,
    propertyId: estimate.propertyId,
    assigneeId: assigneeId != null ? parseInt(String(assigneeId), 10) : estimate.assigneeId,
    crewId: crewId != null ? parseInt(String(crewId), 10) : undefined,
    blueprintId: estimate.blueprintId,
    scheduledAt: resolvedScheduledAt,
    lineItems: jobItems,
    totalAmount: total,
    estimateId: estimate.id,
    serviceId: req.body.serviceId ?? (estimate.lineItems as EstimateLineItem[] | null)?.find(item => !item.isOptional && item.serviceId)?.serviceId ?? null,
    estimatedDuration: bookingDuration ?? undefined,
    suppliesNeeded: (estimate as any).suppliesNeeded ?? [],
    invoiceAfterJob: !invoiceNow,
  }).returning();

  let invoiceId: number | null = job.invoiceId ?? null;

  // If "Invoice now" was chosen, create a draft invoice immediately so staff can review and send it
  if (invoiceNow && estimate.customerId && !job.invoiceId) {
    try {
      const [tenant] = await db.select({ taxRate: tenantsTable.taxRate }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
      const taxRate = tenant?.taxRate ?? 0;
      const invSubtotal = total;
      const invTax = Math.round(invSubtotal * (taxRate / 100) * 100) / 100;
      const invTotal = invSubtotal + invTax;
      const invoiceNum = `INV-${Date.now().toString().slice(-8)}`;

      // Apply any deposit already collected at acceptance time so the customer is
      // not double-charged.  Original subtotal, tax, and total are always preserved
      // so billing/reporting retains correct revenue figures.  For full-payment
      // estimates mark the invoice as paid; for deposits add a note documenting the
      // credit and remaining balance (staff can see what has already been collected).
      const depositCharged: number = (estimate as any).depositChargedAmount ?? 0;
      const payReq = estimate.paymentRequirement ?? "none";
      const isFullyPaid = payReq === "full" && depositCharged > 0;
      const remainingBalance = Math.max(0, Math.round((invTotal - depositCharged) * 100) / 100);
      const depositNote = depositCharged > 0
        ? (isFullyPaid
            ? `Paid in full via deposit at estimate acceptance (Stripe PI: ${(estimate as any).depositPaymentIntentId ?? "unknown"}).`
            : `Deposit of $${depositCharged.toFixed(2)} collected at estimate acceptance — balance due: $${remainingBalance.toFixed(2)} (Stripe PI: ${(estimate as any).depositPaymentIntentId ?? "unknown"}).`)
        : null;

      const [invoice] = await creditedInvoiceInsert(db).values({
        tenantId,
        invoiceNumber: invoiceNum,
        customerId: estimate.customerId,
        jobId: job.id,
        // Preserve original subtotal + tax + total so revenue reporting is correct.
        // A full-payment invoice is marked paid; a deposit invoice remains draft
        // with the collected amount documented in notes.
        status: isFullyPaid ? "paid" : "draft",
        subtotal: invSubtotal,
        tax: invTax,
        total: invTotal,
        lineItems: jobItems,
        paidAt: isFullyPaid ? new Date() : null,
        notes: depositNote,
      }).returning();
      invoiceId = invoice.id;

      // Link the invoice back to the job
      await db.update(jobsTable).set({ invoiceId: invoice.id }).where(eq(jobsTable.id, job.id));
    } catch (err) {
      console.error({ err, jobId: job.id }, "Failed to create immediate invoice on estimate conversion — flipping to deferred billing");
      // Guarantee billing: flip invoiceAfterJob=true so the job auto-invoices on completion
      // instead of leaving it permanently unbilled.
      try {
        await db.update(jobsTable).set({ invoiceAfterJob: true }).where(eq(jobsTable.id, job.id));
      } catch (fallbackErr) {
        console.error({ fallbackErr, jobId: job.id }, "Failed to set invoiceAfterJob fallback — manual billing review required");
      }
    }
  }

  await db.update(estimatesTable)
    .set({ convertedToJobId: job.id })
    .where(eq(estimatesTable.id, id));
  const { markEstimateResponseHandled } = await import("../lib/staffAlerts");
  await markEstimateResponseHandled(tenantId, getUserId(req), id);

  res.status(201).json({ jobId: job.id, invoiceId, total });
});

// ── PUBLIC: GET ESTIMATE BY TOKEN ─────────────────────────────────────────────
router.get("/public/estimates/:token", async (req, res): Promise<void> => {
  const { token } = req.params;

  const [row] = await db
    .select({
      estimate: estimatesTable,
      customerName: customersTable.name,
      propertyAddress: propertiesTable.address,
    })
    .from(estimatesTable)
    .leftJoin(customersTable, eq(estimatesTable.customerId, customersTable.id))
    .leftJoin(propertiesTable, eq(estimatesTable.propertyId, propertiesTable.id))
    .where(eq(estimatesTable.approvalToken, token));

  if (!row) { res.status(404).json({ error: "Estimate not found" }); return; }
  await recordDocumentView(req, { tenantId: row.estimate.tenantId, documentType: "estimate", documentId: row.estimate.id, customerId: row.estimate.customerId, source: "public_link" });
  row.estimate = await estimatePaymentTerms(db, row.estimate);

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, row.estimate.tenantId));

  const now = new Date();
  const expired = row.estimate.expiresAt && row.estimate.expiresAt < now;

  const items = (row.estimate.lineItems as EstimateLineItem[]) ?? [];
  const required = items.filter(i => !i.isOptional);
  const optional = items.filter(i => i.isOptional);

  const stripeEnabled = !!(tenant?.stripeEnabled && getStripeClient());
  const depositAmount = calcDepositAmount(row.estimate.paymentRequirement, row.estimate.depositValue, row.estimate.total ?? 0);
  const physicalAddress = [tenant?.businessAddress, tenant?.businessCity, tenant?.businessState, tenant?.businessZip]
    .filter(Boolean).join(", ") || null;
  const contactAddress = tenant?.businessMailingSameAsPhysical
    ? physicalAddress
    : [tenant?.businessMailingAddress, tenant?.businessMailingCity, tenant?.businessMailingState, tenant?.businessMailingZip]
        .filter(Boolean).join(", ") || physicalAddress;

  res.json({
    ...omitViewFields(formatEstimate(row.estimate, { customerName: row.customerName, propertyAddress: row.propertyAddress }) as Record<string, unknown>),
    approvalToken: undefined, // don't expose token in response
    declineReasonOptions: tenant?.estimateDeclineReasons ?? [],
    required,
    optional,
    expired: !!expired,
    stripeEnabled,
    stripePublishableKey: stripeEnabled ? (getStripePublishableKey() ?? null) : null,
    cardFee: cardFeeRule(tenant),
    depositAmount,
    requirePaymentOnAcceptance: acceptancePaymentRequired(readEstimateDepositSettings(tenant?.paymentPolicy), tenant),
    requireCardOnAcceptance: acceptanceFlags(readEstimateDepositSettings(tenant?.paymentPolicy), tenant).card,
    requirePrepaymentOnAcceptance: acceptanceFlags(readEstimateDepositSettings(tenant?.paymentPolicy), tenant).prepay,
    autopay: await wordingForTenant(row.estimate.tenantId, {
      businessName: tenant?.name ?? "the business",
      planOrService: row.estimate.notes?.trim() || `estimate #${row.estimate.id}`,
      amountText: row.estimate.total != null ? `$${Number(row.estimate.total).toFixed(2)} for this quote, then each invoice for the accepted work` : "the accepted quote amount, then each invoice for the accepted work",
      frequency: "when an invoice is due, or as a prepay at acceptance",
      methodPreference: "bank",
    }),
    hostedCheckout: Boolean(await activeHostedProcessor(row.estimate.tenantId)),
    businessProfile: {
      companyName: tenant?.name ?? null,
      logoUrl: tenant?.logoUrl ?? null,
      tagline: tenant?.businessTagline ?? null,
      phone: tenant?.businessPhone ?? null,
      email: tenant?.businessEmail ?? null,
      website: tenant?.businessWebsite ?? null,
      address: contactAddress,
    },
  });
});

// ── PUBLIC: CREATE SETUP INTENT ────────────────────────────────────────────────
router.post("/public/estimates/:token/setup-intent", async (req, res): Promise<void> => {
  const { token } = req.params;
  if(!validCardChoice(req.body)){res.status(400).json({error:"Choose whether to save this card and accept the authorization if saving."});return;}

  const [estimate] = await db.select().from(estimatesTable).where(eq(estimatesTable.approvalToken, token));
  if (!estimate) { res.status(404).json({ error: "Estimate not found" }); return; }
  if (!["sent"].includes(estimate.status)) {
    res.status(409).json({ error: `Estimate already ${estimate.status}` });
    return;
  }
  if (estimate.expiresAt && estimate.expiresAt < new Date()) {
    res.status(410).json({ error: "Estimate has expired" });
    return;
  }

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, estimate.tenantId));
  if (acceptanceFlags(readEstimateDepositSettings(tenant?.paymentPolicy), tenant).card && req.body.saveCard !== true) {
    res.status(400).json({ error: "Save a card on file to accept this estimate." });
    return;
  }
  if (!tenant?.stripeEnabled) {
    res.status(400).json({ error: "Stripe is not enabled for this tenant" });
    return;
  }

  const stripe = getStripeClient();
  if (!stripe) {
    res.status(503).json({ error: "Stripe is not configured on this server" });
    return;
  }

  const publishableKey = getStripePublishableKey();
  if (!publishableKey) {
    res.status(503).json({ error: "Stripe publishable key is not configured" });
    return;
  }

  if (!estimate.customerId) {
    res.status(400).json({ error: "Estimate has no linked customer" });
    return;
  }

  const [customer] = await db.select().from(customersTable).where(eq(customersTable.id, estimate.customerId));
  if (!customer) { res.status(404).json({ error: "Customer not found" }); return; }

  const stripeCustomerId = await ensureStripeCustomer(
    customer.id,
    customer.name,
    customer.email,
    customer.stripeCustomerId,
  );

  const setupIntent = await stripe.setupIntents.create({
    customer: stripeCustomerId,
    usage: req.body.saveCard ? "off_session" : "on_session",
    automatic_payment_methods: { enabled: true, allow_redirects: "never" },
    metadata:{tenantId:String(estimate.tenantId),customerId:String(customer.id),estimateId:String(estimate.id),
      saveCard:req.body.saveCard?"true":"false",authorizationVersion:req.body.saveCard?CARD_AUTHORIZATION_VERSION:"none"},
  });

  res.json({ clientSecret: setupIntent.client_secret, publishableKey });
});

// Token authorizes only this estimate/customer, never a general portal session.
router.post("/public/estimates/:token/pay-deposit", async (req,res):Promise<void>=>{
  if(!validCardChoice(req.body)){res.status(400).json({error:"Review the card-saving authorization."});return;}
  const [estimate]=await db.select().from(estimatesTable).where(eq(estimatesTable.approvalToken,req.params.token));
  if(!estimate?.customerId){res.status(404).json({error:"Estimate not found"});return;}
  if(estimate.status!=="sent"){res.status(409).json({error:"Estimate is no longer awaiting acceptance"});return;}
  const ids=req.body.acceptedOptionalItemIds??[];
  if(!Array.isArray(ids)||ids.some((id:unknown)=>typeof id!=="string")){res.status(400).json({error:"Invalid optional selections"});return;}
  const [payTenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, estimate.tenantId));
  const acceptance = acceptanceFlags(readEstimateDepositSettings(payTenant?.paymentPolicy), payTenant);
  if (acceptance.card && req.body.saveCard !== true) {
    res.status(400).json({ error: "Save a card on file to accept this estimate." });
    return;
  }
  if (acceptance.prepay && (estimate.paymentRequirement ?? "none") === "none") {
    await db.update(estimatesTable).set({ paymentRequirement: "full" }).where(and(
      eq(estimatesTable.id, estimate.id), eq(estimatesTable.tenantId, estimate.tenantId), eq(estimatesTable.status, "sent"),
    ));
  }
  if(!estimate.depositPaidAt){
    const items=normalizeGroupedSelections(((estimate.lineItems??[]) as EstimateLineItem[]).map(item=>({
      ...item,acceptedByCustomer:!item.isOptional||ids.includes(item.id),
    })));
    const updated=await db.update(estimatesTable).set({lineItems:items})
      .where(and(eq(estimatesTable.id,estimate.id),eq(estimatesTable.tenantId,estimate.tenantId),eq(estimatesTable.status,"sent"),isNull(estimatesTable.depositPaidAt))).returning();
    if(!updated.length){res.status(409).json({error:"Estimate changed. Refresh before paying."});return;}
  }
  (req as any).portalLocals={portalTenantId:estimate.tenantId,portalCustomerId:estimate.customerId};
  (req.params as Record<string,string>).id=String(estimate.id);
  await payEstimateDeposit(req,res);
});

// ── PUBLIC: RESPOND (APPROVE / DECLINE) ───────────────────────────────────────
router.post("/public/estimates/:token/respond", async (req, res): Promise<void> => {
  const { token } = req.params;
  const { action, acceptedOptionalItemIds, declineReason, declineReasonChoice, paymentMethodId } = req.body;
  if(action==="approve" && req.body.saveCard===true && !validCardChoice(req.body)){res.status(400).json({error:"Accept the saved-card authorization or choose not to save the card."});return;}
  if (action === "approve" && (req.body.autopay === true || req.body.prepay === true || req.body.saveCard === true)) {
    if (req.body.authorizationAccepted !== true) {
      res.status(400).json({ error: "Check the autopay authorization before choosing autopay or prepay." });
      return;
    }
  }

  if (!["approve", "decline"].includes(action)) {
    res.status(400).json({ error: "action must be 'approve' or 'decline'" });
    return;
  }

  let [estimate] = await db.select().from(estimatesTable).where(eq(estimatesTable.approvalToken, token));
  if (!estimate) { res.status(404).json({ error: "Estimate not found" }); return; }
  if (action === "decline") {
    const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, estimate.tenantId));
    if ((declineReason != null && (typeof declineReason !== "string" || declineReason.length > 2000)) ||
      (declineReasonChoice != null && (typeof declineReasonChoice !== "string" ||
        ![...(tenant?.estimateDeclineReasons ?? []), "Other"].includes(declineReasonChoice))) ||
      (declineReasonChoice === "Other" && !declineReason?.trim())) {
      res.status(400).json({ error: "Choose a configured reason, or choose Other and explain (up to 2,000 characters)." }); return;
    }
  }
  if (!["sent"].includes(estimate.status)) {
    res.status(409).json({ error: `Estimate already ${estimate.status}` });
    return;
  }
  if (estimate.expiresAt && estimate.expiresAt < new Date()) {
    res.status(410).json({ error: "Estimate has expired" });
    return;
  }

  // When approving: enforce payment requirements and optionally save a payment method.
  // Payment enforcement is checked independently of Stripe enablement so that a
  // required-payment estimate cannot be approved even if Stripe is misconfigured.
  if (action === "approve") {
    if (acceptedOptionalItemIds != null && (!Array.isArray(acceptedOptionalItemIds) || acceptedOptionalItemIds.some((id: unknown) => typeof id !== "string"))) {
      res.status(400).json({ error: "Optional selections must be a list of item IDs" }); return;
    }
    const selectedItems = normalizeGroupedSelections(((estimate.lineItems ?? []) as EstimateLineItem[]).map(item => ({
      ...item, acceptedByCustomer: item.isOptional
        ? estimate.depositPaidAt ? item.acceptedByCustomer ?? false : (acceptedOptionalItemIds ?? []).includes(item.id)
        : true,
    })));
    const selectedTotal = calcTotals(selectedItems).total;
    estimate = await estimatePaymentTerms(db, estimate, { total: selectedTotal, lineItems: selectedItems });
    const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, estimate.tenantId));
    const acceptance = acceptanceFlags(readEstimateDepositSettings(tenant?.paymentPolicy), tenant);
    if ((req.body.autopay === true || req.body.prepay === true) && estimate.customerId) {
      const wording = await wordingForTenant(estimate.tenantId, {
        businessName: tenant?.name ?? "the business",
        planOrService: estimate.notes?.trim() || `estimate #${estimate.id}`,
        amountText: estimate.total != null ? `$${Number(estimate.total).toFixed(2)} for this quote, then each invoice for the accepted work` : "the accepted quote amount, then each invoice for the accepted work",
        frequency: "when an invoice is due, or as a prepay at acceptance",
        methodPreference: req.body.methodPreference === "card" ? "card" : "bank",
      });
      if (req.body.authorizationAccepted !== true || !(await requireMatchingConsent(estimate.tenantId, estimate.customerId, wording.wording))) {
        res.status(400).json({ error: "Check the autopay authorization before choosing autopay or prepay." });
        return;
      }
    }
    if (acceptance.card || acceptance.prepay) {
      if (!tenant?.stripeEnabled || !getStripeClient()) {
        res.status(503).json({ error: "This estimate requires payment setup before acceptance, but payment processing is not configured. Contact your service provider." });
        return;
      }
      if (acceptance.prepay && !estimate.depositPaidAt) {
        res.status(402).json({ error: "Prepayment is required before this estimate can be accepted." });
        return;
      }
      if (acceptance.card && (req.body.saveCard !== true || !paymentMethodId)) {
        res.status(402).json({ error: "Save a card on file before this estimate can be accepted." });
        return;
      }
    }

    // ── Payment-requirement gate (fail closed, outside Stripe branch) ──────────
    // If a deposit or full payment was configured but depositPaidAt is still null,
    // reject regardless of whether Stripe is enabled. The portal's authenticated
    // pay-deposit endpoint is the only path that legitimately sets depositPaidAt;
    // direct calls to this public endpoint that skip that step are blocked here.
    if (estimate.paymentRequirement && estimate.paymentRequirement !== "none" &&
      calcDepositAmount(estimate.paymentRequirement, estimate.depositValue, selectedTotal) > 0 && !estimate.depositPaidAt) {
      if (!tenant?.stripeEnabled) {
        res.status(503).json({ error: "This estimate requires payment before acceptance, but payment processing is not configured. Contact your service provider." });
      } else {
        res.status(402).json({ error: "Payment is required before approving this estimate. Please complete payment in the customer portal." });
      }
      return;
    }

    if (tenant?.stripeEnabled) {
      const stripe = getStripeClient();
      if (!stripe) {
        res.status(503).json({ error: "Payment method required but Stripe is not configured on this server. Contact support." });
        return;
      }

      if (paymentMethodId && req.body.saveCard===true) {
        // Standard flow (no deposit requirement) or customer providing a card: attach
        // and set as default for future invoices.
        if (!estimate.customerId) {
          res.status(400).json({ error: "Estimate has no linked customer" });
          return;
        }
        const [customer] = await db.select().from(customersTable).where(eq(customersTable.id, estimate.customerId));
        if (!customer) { res.status(404).json({ error: "Customer not found" }); return; }

        const stripeCustomerId = await ensureStripeCustomer(
          customer.id,
          customer.name,
          customer.email,
          customer.stripeCustomerId,
        );
        if(!req.body.setupIntentId){res.status(422).json({error:"A confirmed card setup is required."});return;}
        const setup=await stripe.setupIntents.retrieve(req.body.setupIntentId);
        const setupMethod=typeof setup.payment_method==="string"?setup.payment_method:setup.payment_method?.id;
        if(setup.status!=="succeeded"||setup.customer!==stripeCustomerId||setupMethod!==paymentMethodId||
          setup.metadata?.estimateId!==String(estimate.id)||setup.metadata?.saveCard!=="true"||
          setup.metadata?.authorizationVersion!==CARD_AUTHORIZATION_VERSION){
          res.status(422).json({error:"The card setup and authorization could not be verified."});return;
        }

        // Retrieve the PaymentMethod to check its current attachment status.
        // confirmCardSetup already attaches it to our customer, so re-calling attach
        // on an already-attached PM raises a Stripe error. Only attach if needed.
        const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
        if (pm.customer === null || pm.customer === undefined) {
          // Not yet attached — attach it now
          await stripe.paymentMethods.attach(paymentMethodId, { customer: stripeCustomerId });
        } else if (pm.customer !== stripeCustomerId) {
          // Attached to a different customer — reject to prevent cross-customer data leak
          res.status(422).json({ error: "Payment method belongs to a different customer" });
          return;
        }
        // Already attached to the correct customer — skip attach

        await authorizeSavedCard(estimate.tenantId,estimate.customerId,paymentMethodId,`estimate-acceptance:${estimate.id}`);
      }
      // else: deposit was paid via the authenticated pay-deposit endpoint, which
      // already attached the card and set it as the customer's default. Nothing more needed.
    }
  }

  const items = (estimate.lineItems as EstimateLineItem[]) ?? [];

  // When a deposit has already been paid, the optional-item selection was locked
  // at payment time (the optional-items PATCH blocks changes after payment, and the
  // pay-deposit write uses an atomic line-items snapshot).  Use the authoritative
  // stored selections rather than the caller-supplied list to prevent any post-payment
  // scope change — including via a direct API call with a different acceptedOptionalItemIds.
  let markedItems: EstimateLineItem[];
  if (action === "approve" && estimate.depositPaidAt) {
    // Trust the DB snapshot: required items stay true, optional items keep their
    // stored acceptedByCustomer flag as locked at payment time.
    markedItems = items.map(item => ({
      ...item,
      acceptedByCustomer: item.isOptional ? (item.acceptedByCustomer ?? false) : true,
    }));
  } else {
    const acceptedIds: string[] = acceptedOptionalItemIds ?? [];
    markedItems = items.map(item => ({
      ...item,
      acceptedByCustomer: item.isOptional ? acceptedIds.includes(item.id) : true,
    }));
  }
  const updatedItems = normalizeGroupedSelections(markedItems);

  // Recompute totals from the post-approval line items (required + accepted optional only)
  const { subtotal, tax, total } = calcTotals(updatedItems);

  // ── Deposit-amount integrity check ──────────────────────────────────────────
  // If a deposit was collected we validate that the final approved total matches
  // the amount charged within a cent tolerance. A mismatch means the customer
  // changed their optional-item selection after payment (the optional-items endpoint
  // blocks this, but we check again here as a belt-and-suspenders defence).
  if (action === "approve" && estimate.depositPaidAt && (estimate as any).depositChargedAmount != null) {
    const charged: number = (estimate as any).depositChargedAmount;
    const req = estimate.paymentRequirement ?? "none";
    let expectedCharge = 0;
    if (req === "full") expectedCharge = total;
    else if (req === "deposit_pct") expectedCharge = Math.round((estimate.depositValue ?? 0) / 100 * total * 100) / 100;
    else if (req === "deposit_fixed") expectedCharge = estimate.depositValue ?? 0;
    // Allow 1 cent rounding tolerance
    if (Math.abs(charged - expectedCharge) > 0.01) {
      res.status(409).json({
        error: "The payment collected does not match the current estimate total. The estimate may have been modified after payment. Please contact your service provider.",
      });
      return;
    }
  }

  const isApproved = action === "approve";
  if (isApproved && estimate.customerId) {
    const { applyCustomerMarketingChoices } = await import("../lib/marketingChoices");
    await applyCustomerMarketingChoices(estimate.tenantId, estimate.customerId, req.body);
  }
  const now = new Date();

  const [updated] = await db.update(estimatesTable)
    .set({
      status: isApproved ? "approved" : "declined",
      lineItems: updatedItems,
      subtotal,
      tax,
      total,
      ...(isApproved ? { paymentRequirement: estimate.paymentRequirement, depositValue: estimate.depositValue } : {}),
      approvedAt: isApproved ? now : null,
      declinedAt: isApproved ? null : now,
      declineReason: isApproved ? null : (declineReason ?? null),
      declineReasonChoice: isApproved ? null : (declineReasonChoice ?? null),
    })
    .where(and(eq(estimatesTable.approvalToken, token), eq(estimatesTable.status, "sent")))
    .returning();
  if (!updated) { res.status(409).json({ error: "This estimate has already been responded to. Refresh to see its status." }); return; }

  // A declined estimate means the design it was built around isn't going forward — archive the
  // linked blueprint so it drops out of the main Blueprints list but stays reachable from the property.
  if (!isApproved && updated.blueprintId) {
    await db.update(blueprintsTable)
      .set({ isArchived: true, archivedAt: now })
      .where(and(eq(blueprintsTable.id, updated.blueprintId), eq(blueprintsTable.tenantId, updated.tenantId)));
  }

  // ── Fetch shared context (tenant + customer) for notifications ───────────────
  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, updated.tenantId));
  const customer = updated.customerId
    ? await db.select().from(customersTable).where(eq(customersTable.id, updated.customerId)).then(r => r[0])
    : undefined;

  if (isApproved) await promoteLeadAfterAcceptedWork(updated.tenantId, updated.customerId);
  if (isApproved) {
    const { notifyOfficeEstimateAccepted } = await import("../lib/staffAlerts");
    await notifyOfficeEstimateAccepted(updated.tenantId, updated.id, customer?.name ?? "A customer")
      .catch(err => logger.error({ err, estimateId: updated.id }, "Failed to insert estimate acceptance notifications"));
  }
  if (isApproved && customer) {
    if (tenant?.reviewRequestOnEstimateApproved) {
      sendReviewRequest({ tenant, customer, estimateId: updated.id })
        .catch(err => logger.error({ err, estimateId: updated.id }, "Failed to send review request on estimate approved"));
    }
  }

  // ── Notify the assignee by email ──────────────────────────────────────────
  if (updated.assigneeId && tenant) {
    const assigneeRow = await db.select({ name: usersTable.name, email: usersTable.email })
      .from(usersTable)
      .where(eq(usersTable.id, updated.assigneeId))
      .then(r => r[0]);

    if (assigneeRow?.email) {
      try {
        const domainsEnv = process.env.REPLIT_DOMAINS;
        const firstDomain = domainsEnv?.split(",")[0]?.trim();
        const domain = firstDomain || process.env.REPLIT_DEV_DOMAIN;
        const estimatesUrl = domain
          ? `https://${domain}/estimates`
          : `/estimates`;

        const { subject, body, html } = buildEstimateResponseNotificationHtml({
          assigneeName: assigneeRow.name ?? null,
          customerName: customer?.name ?? "A customer",
          action: isApproved ? "approved" : "declined",
          total: updated.total ?? 0,
          estimatesUrl,
          companyName: tenant.name ?? "Your company",
          declineReason: isApproved ? null : (updated.declineReason ?? null),
        });

        const emailProviderConfig: EmailProviderConfig = {
          provider: (tenant.emailProvider as "smtp" | "sendgrid" | "mailgun" | "resend" | "gmail" | null) ?? null,
          config: (tenant.emailProviderConfig as Record<string, string>) ?? {},
          fromAddress: tenant.businessEmail ?? (tenant.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
        };

        sendEmail(emailProviderConfig, assigneeRow.email, subject, body, html)
          .then(result => {
            if (!result.success) {
              logger.warn({ estimateId: updated.id, assigneeEmail: assigneeRow.email, error: result.error }, "Failed to send estimate response notification to assignee");
            }
          })
          .catch(err => logger.error({ err, estimateId: updated.id }, "Error sending estimate response notification to assignee"));
      } catch (err) {
        logger.error({ err, estimateId: updated.id }, "Error building estimate response notification email");
      }
    }
  }

  res.json(formatEstimate(updated));
});

export default router;
