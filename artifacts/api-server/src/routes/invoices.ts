import { hasSoftwareFeature } from "../lib/softwareFeatures";
import { sendDocumentEmail } from "../lib/documentDelivery";
import { chargeInvoiceCard } from "../lib/invoiceCardPayments";
import { creditedInvoiceInsert, invoiceBalance, voidCreditedInvoice } from "../lib/customerCredit";
import { cardFeeRule } from "../lib/cardFee";
import { allowedInvoiceMethods, readAchPolicy } from "../lib/achPolicy";
import { Router, type IRouter } from "express";
import { db, invoicesTable, customersTable, jobsTable, activityLogTable, tenantsTable, integrationSyncLogsTable, customerPlansTable, stopServiceFlagsTable, invoiceTemplatesTable, propertiesTable, servicesTable, billingEmailQueueTable } from "@workspace/db";
import { invoiceServiceDate } from "../lib/invoiceServiceDate";
import { chemicalRecordsForInvoice } from "../lib/invoiceChemicalApplications";
import { saveHourlyJobCharge } from "../lib/hourlyBilling";
import { eq, and, sql, inArray, ne, isNull } from "drizzle-orm";
import crypto from "crypto";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { applyCallContacts } from "../lib/customerContacts";
import { invoiceDocumentDefaults } from "../lib/invoiceDocumentDefaults";
import { invoiceMeasurementNote } from "../lib/customerMeasurements";
import { customerInvoiceGrouping, propertyInvoiceGroups, labelPropertyLine, type PropertyInvoiceLine } from "../lib/invoicePropertyGrouping";
import { LineItemError } from "../lib/customLineItems";
import { prepareStoredLineItems } from "../lib/attachedParts";
import { applyCatalogPrices, billableTemplateLines, callerSuppliedLines } from "../lib/templateLinePrice";
import { isAdminRole, isOwnerRole } from "../lib/roles";
import { decryptSecretConfig } from "../lib/secretsCrypto";
import { sendLobLetter, type LobConfig } from "../lib/lobProvider";
import { sendReviewRequest } from "../lib/reviewService";
import { enqueueInvoiceEmail, processEmailQueue } from "../lib/billingScheduler";
import { sendEmail } from "../lib/emailProvider";
import { logger } from "../lib/logger";
import { chargeDeliveryMethod } from "../lib/deliveryFee";
import { sendPaymentReminder, type ReminderRule } from "../lib/paymentReminderScheduler";
import { omitViewFields, recordDocumentView } from "../lib/customerViewTracking";
import { syncInvoicePaymentToQBO } from "../lib/quickbooksSync";
import { promoteLeadAfterAcceptedWork } from "../lib/leadRelationship";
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
  type ImportExportEntityConfig,
} from "../lib/importExport";

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// Bulk import / export
// ---------------------------------------------------------------------------

const invoicesImportExportConfig: ImportExportEntityConfig = {
  entityKey: "invoices",
  fields: [
    { key: "invoiceNumber", header: "Invoice Number", required: true, hint: "Used to match an existing invoice" },
    { key: "customerEmail", header: "Customer Email", required: true, hint: "Looked up against existing customers" },
    { key: "status", header: "Status", hint: "draft, sent, paid, overdue" },
    { key: "subtotal", header: "Subtotal" },
    { key: "tax", header: "Tax" },
    { key: "total", header: "Total" },
    { key: "dueDate", header: "Due Date" },
    { key: "notes", header: "Notes" },
  ],
  exportColumns: [
    { key: "id", header: "ID" },
    { key: "invoiceNumber", header: "Invoice Number" },
    { key: "customerName", header: "Customer Name" },
    { key: "customerEmail", header: "Customer Email" },
    { key: "status", header: "Status" },
    { key: "subtotal", header: "Subtotal" },
    { key: "tax", header: "Tax" },
    { key: "total", header: "Total" },
    { key: "dueDate", header: "Due Date" },
    { key: "paidAt", header: "Paid At" },
    { key: "paymentMethod", header: "Payment Method" },
    { key: "paymentReference", header: "Payment Reference" },
    { key: "paymentCardBrand", header: "Card Brand" },
    { key: "paymentCardLast4", header: "Card Last 4" },
    { key: "notes", header: "Notes" },
    { key: "createdAt", header: "Created At" },
  ],
  buildExportRows: async (tenantId, query) => {
    let where = eq(invoicesTable.tenantId, tenantId) as ReturnType<typeof eq>;
    if (query.status) where = and(where, eq(invoicesTable.status, query.status)) as typeof where;
    if (query.customerId) where = and(where, eq(invoicesTable.customerId, parseInt(query.customerId, 10))) as typeof where;

    const rows = await db
      .select({ invoice: invoicesTable, customerName: customersTable.name, customerEmail: customersTable.email })
      .from(invoicesTable)
      .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
      .where(where)
      .orderBy(sql`${invoicesTable.createdAt} DESC`);

    return rows.map((r) => ({
      id: r.invoice.id,
      invoiceNumber: r.invoice.invoiceNumber,
      customerName: r.customerName ?? "",
      customerEmail: r.customerEmail ?? "",
      status: r.invoice.status,
      subtotal: r.invoice.subtotal,
      tax: r.invoice.tax,
      total: r.invoice.total,
      dueDate: r.invoice.dueDate?.toISOString() ?? "",
      paidAt: r.invoice.paidAt?.toISOString() ?? "",
      paymentMethod: r.invoice.paymentMethod ?? "",
      paymentReference: r.invoice.paymentReference ?? "",
      paymentCardBrand: r.invoice.paymentCardBrand ?? "",
      paymentCardLast4: r.invoice.paymentCardLast4 ?? "",
      notes: r.invoice.notes ?? "",
      createdAt: r.invoice.createdAt.toISOString(),
    }));
  },
  parseRow: async (tenantId, raw) => {
    const errors: string[] = [];
    const invoiceNumber = requireString(raw.invoiceNumber, "Invoice Number", errors);
    const customerEmail = requireString(raw.customerEmail, "Customer Email", errors);
    if (errors.length > 0 || !invoiceNumber || !customerEmail) return { ok: false, errors };

    const [customer] = await db
      .select({ id: customersTable.id })
      .from(customersTable)
      .where(and(eq(customersTable.tenantId, tenantId), sql`lower(${customersTable.email}) = lower(${customerEmail})`))
      .limit(1);
    if (!customer) return { ok: false, errors: [`No customer found with email "${customerEmail}"`] };

    const subtotal = optionalNumber(raw.subtotal, "Subtotal", errors) ?? 0;
    const tax = optionalNumber(raw.tax, "Tax", errors) ?? 0;
    const total = optionalNumber(raw.total, "Total", errors) ?? subtotal + tax;
    const dueDate = optionalDate(raw.dueDate, "Due Date", errors);
    if (errors.length > 0) return { ok: false, errors };

    return {
      ok: true,
      values: {
        invoiceNumber,
        customerId: customer.id,
        status: optionalString(raw.status) ?? "draft",
        subtotal,
        tax,
        total,
        dueDate: dueDate ?? null,
        notes: optionalString(raw.notes) ?? null,
      },
    };
  },
  findExisting: async (tenantId, values) => {
    const [existing] = await db
      .select({ id: invoicesTable.id })
      .from(invoicesTable)
      .where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.invoiceNumber, values.invoiceNumber as string)))
      .limit(1);
    return existing?.id ?? null;
  },
  insert: async (tenantId, values) => {
    const [row] = await db.insert(invoicesTable).values({ tenantId, ...values } as typeof invoicesTable.$inferInsert).returning({ id: invoicesTable.id });
    return row.id;
  },
  update: async (tenantId, id, values) => {
    await db.update(invoicesTable).set(values as Partial<typeof invoicesTable.$inferInsert>)
      .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
  },
  getById: async (tenantId, id) => {
    const [row] = await db.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId))).limit(1);
    if (!row) return null;
    const { id: _id, tenantId: _t, createdAt: _c, ...rest } = row;
    return rest;
  },
  deleteById: async (tenantId, id) => {
    await db.delete(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
  },
};
registerImportExportConfig(invoicesImportExportConfig);

router.get("/invoices/export", async (req, res): Promise<void> => {
  await handleExportRequest(req, res, getTenantId(req), invoicesImportExportConfig);
});

router.post("/invoices/import/preview", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportPreview(req, res, getTenantId(req), invoicesImportExportConfig);
});

router.post("/invoices/import/commit", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportCommit(req, res, getTenantId(req), invoicesImportExportConfig);
});

function formatInvoice(i: typeof invoicesTable.$inferSelect, customerName?: string | null, propertyAddress?: string | null) {
  return {
    ...i,
    lineItems: (i.lineItems as unknown[]) ?? [],
    balanceDue: invoiceBalance(i),
    amountPaid: i.status === "paid" ? i.total : (i.amountPaid || ((i.creditApplied ?? 0) + (i.depositApplied ?? 0))),
    interestAmount: i.interestAmount ?? 0,
    lateFee: i.lateFeeAmount ?? 0,
    customerName: customerName ?? null,
    propertyAddress: propertyAddress ?? null,
    planId: i.planId ?? null,
    invoiceDate: i.invoiceDate ?? null,
    dueDate: i.dueDate?.toISOString() ?? null,
    paidAt: i.paidAt?.toISOString() ?? null,
    archivedAt: i.archivedAt?.toISOString() ?? null,
    stripePaymentUrl: i.stripePaymentUrl ?? null,
    publicToken: i.publicToken ?? null,
    createdAt: i.createdAt.toISOString(),
    viewCount: i.viewCount ?? 0,
    firstViewedAt: i.firstViewedAt?.toISOString() ?? null,
    lastViewedAt: i.lastViewedAt?.toISOString() ?? null,
    jobCompletedAt: i.jobCompletedAt?.toISOString() ?? null,
    // Template-derived fields
    layout: i.layout ?? "clean",
    termsText: i.termsText ?? null,
    lateFeeEnabled: i.lateFeeEnabled ?? false,
    lateFeeType: i.lateFeeType ?? null,
    lateFeeSchedule: (i.lateFeeSchedule as unknown[]) ?? [],
    showJobCompletionDate: i.showJobCompletionDate ?? false,
    lateFeeAmount: i.lateFeeAmount ?? null,
    lateFeeDaysGrace: i.lateFeeDaysGrace ?? 0,
  };
}

function generateInvoiceToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

router.get("/invoices/financials-summary", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);

  const activeInvoiceWhere = (statusCondition: ReturnType<typeof eq> | ReturnType<typeof sql>) => and(
    eq(invoicesTable.tenantId, tenantId),
    isNull(invoicesTable.archivedAt),
    isNull(customersTable.archivedAt),
    statusCondition,
  );
  const activeInvoiceJoin = and(
    eq(invoicesTable.customerId, customersTable.id),
    eq(invoicesTable.tenantId, customersTable.tenantId),
  );

  const [paid] = await db.select({ total: sql<number>`COALESCE(sum(total),0)::float` }).from(invoicesTable).innerJoin(customersTable, activeInvoiceJoin).where(activeInvoiceWhere(eq(invoicesTable.status, "paid")));
  const [outstanding] = await db.select({ total: sql<number>`COALESCE(sum(total - credit_applied - deposit_applied),0)::float` }).from(invoicesTable).innerJoin(customersTable, activeInvoiceJoin).where(activeInvoiceWhere(sql`${invoicesTable.status} IN ('draft','sent')`));
  const [overdue] = await db.select({ total: sql<number>`COALESCE(sum(total - credit_applied - deposit_applied),0)::float` }).from(invoicesTable).innerJoin(customersTable, activeInvoiceJoin).where(activeInvoiceWhere(eq(invoicesTable.status, "overdue")));

  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const [paidMonth] = await db.select({ total: sql<number>`COALESCE(sum(total),0)::float` }).from(invoicesTable).innerJoin(customersTable, activeInvoiceJoin).where(and(
    activeInvoiceWhere(eq(invoicesTable.status, "paid")),
    sql`${invoicesTable.paidAt} >= ${startOfMonth}`,
  ));

  const [avg] = await db.select({ avg: sql<number>`COALESCE(avg(total),0)::float` }).from(invoicesTable).innerJoin(customersTable, activeInvoiceJoin).where(and(
    eq(invoicesTable.tenantId, tenantId),
    isNull(invoicesTable.archivedAt),
    isNull(customersTable.archivedAt),
  ));

  res.json({
    totalRevenue: paid?.total ?? 0,
    totalOutstanding: outstanding?.total ?? 0,
    totalOverdue: overdue?.total ?? 0,
    paidThisMonth: paidMonth?.total ?? 0,
    averageInvoiceValue: avg?.avg ?? 0,
  });
});

router.get("/invoices", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { status, customerId, includeArchived, startDate, endDate } = req.query as Record<string, string>;

  let where = includeArchived === "true"
    ? eq(invoicesTable.tenantId, tenantId)
    : and(eq(invoicesTable.tenantId, tenantId), isNull(invoicesTable.archivedAt));
  if (status) where = and(where, eq(invoicesTable.status, status)) as typeof where;
  if (customerId) where = and(where, eq(invoicesTable.customerId, parseInt(customerId, 10))) as typeof where;
  if (startDate) where = and(where, sql`COALESCE(${invoicesTable.invoiceDate}::timestamp, ${invoicesTable.createdAt}) >= ${startDate}::timestamptz`) as typeof where;
  if (endDate) where = and(where, sql`COALESCE(${invoicesTable.invoiceDate}::timestamp, ${invoicesTable.createdAt}) < ${endDate}::timestamptz`) as typeof where;

  const rows = await db
    .select({ invoice: invoicesTable, customerName: customersTable.name, propertyAddress: propertiesTable.address })
    .from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .leftJoin(jobsTable, eq(invoicesTable.jobId, jobsTable.id))
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .where(where)
    .orderBy(sql`${invoicesTable.createdAt} DESC`);

  res.json(await applyCallContacts(tenantId, rows.map(r => formatInvoice(r.invoice, r.customerName, r.propertyAddress))));
});

router.post("/invoices/from-job/:jobId", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const rawId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
  const jobId = parseInt(rawId, 10);

  const [job] = await db.select().from(jobsTable).where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId)));
  if (!job) { res.status(404).json({ error: "Job not found" }); return; }

  // Resolve tenant default invoice template (from-job always uses tenant default)
  const [tenant] = await db.select({ defaultInvoiceTemplateId: tenantsTable.defaultInvoiceTemplateId, timezone: tenantsTable.timezone }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const resolvedTemplateId = tenant?.defaultInvoiceTemplateId ?? null;

  let templateFields = {
    layout: "clean",
    termsText: null as string | null,
    lateFeeEnabled: false,
    lateFeeType: null as string | null,
    lateFeeAmount: null as number | null,
    lateFeeDaysGrace: 0,
    lateFeeSchedule: [] as unknown[],
    showJobCompletionDate: false,
  };

  if (resolvedTemplateId) {
    const [tmpl] = await db.select().from(invoiceTemplatesTable).where(and(eq(invoiceTemplatesTable.id, resolvedTemplateId), eq(invoiceTemplatesTable.tenantId, tenantId)));
    if (tmpl) {
      templateFields = {
        layout: tmpl.layout,
        termsText: tmpl.termsText ?? null,
        lateFeeEnabled: tmpl.lateFeeEnabled,
        lateFeeType: tmpl.lateFeeType ?? null,
        lateFeeAmount: tmpl.lateFeeAmount ?? null,
        lateFeeDaysGrace: tmpl.lateFeeDaysGrace,
        lateFeeSchedule: (tmpl.lateFeeSchedule as unknown[]) ?? [],
        showJobCompletionDate: tmpl.showJobCompletionDate ?? false,
      };
    }
  }

  const invoiceNum = `INV-${Date.now().toString().slice(-6)}`;
  const hourly = await saveHourlyJobCharge(tenantId, job.id, job.completedAt ?? new Date());
  const pricedJob = hourly ? { ...job, lineItems: hourly.lineItems, totalAmount: hourly.totalAmount } : job;
  const lineItems = await datedJobInvoiceItems(tenantId, pricedJob);
  const subtotal = subtotalWithUsedParts(pricedJob.totalAmount, pricedJob.jobParts);
  const tax = subtotal * 0.085;
  const total = subtotal + tax;

  const [invoice] = await creditedInvoiceInsert(db, true).values({
    tenantId,
    invoiceNumber: invoiceNum,
    customerId: job.customerId!,
    jobId: job.id,
    status: "draft",
    subtotal,
    tax,
    total,
    lineItems,
    invoiceTemplateId: resolvedTemplateId,
    layout: templateFields.layout,
    notes: (await invoiceDocumentDefaults(tenantId, resolvedTemplateId)).notes,
    termsText: templateFields.termsText ?? (await invoiceDocumentDefaults(tenantId, resolvedTemplateId)).termsText,
    lateFeeEnabled: templateFields.lateFeeEnabled,
    lateFeeType: templateFields.lateFeeType,
    lateFeeAmount: templateFields.lateFeeAmount,
    lateFeeDaysGrace: templateFields.lateFeeDaysGrace,
    showJobCompletionDate: templateFields.showJobCompletionDate,
    jobCompletedAt: templateFields.showJobCompletionDate && job.completedAt ? job.completedAt : null,
  }).returning();

  // Write lateFeeSchedule via raw SQL (Drizzle silently drops new JSONB cols in set())
  if (templateFields.lateFeeSchedule.length > 0) {
    await db.execute(sql`UPDATE invoices SET late_fee_schedule = ${JSON.stringify(templateFields.lateFeeSchedule)}::jsonb WHERE id = ${invoice.id} AND tenant_id = ${tenantId}`);
    invoice.lateFeeSchedule = templateFields.lateFeeSchedule;
  }

  await db.update(jobsTable).set({ invoiceId: invoice.id }).where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId)));
  await db.insert(activityLogTable).values({ tenantId, userId, type: "invoice_sent", message: `Invoice ${invoiceNum} created from job`, entityId: invoice.id });

  res.status(201).json(formatInvoice(invoice));
});

router.post("/invoices", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { customerId, jobId, notes, dueDate, invoiceDate, lineItems: bodyLineItems, invoiceTemplateId } = req.body;
  if (!customerId) { res.status(400).json({ error: "customerId required" }); return; }

  // Resolve template — explicit invoiceTemplateId > tenant default
  let resolvedTemplateId: number | null = invoiceTemplateId ? parseInt(invoiceTemplateId, 10) : null;
  if (!resolvedTemplateId) {
    const [tenant] = await db.select({ defaultInvoiceTemplateId: tenantsTable.defaultInvoiceTemplateId }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    resolvedTemplateId = tenant?.defaultInvoiceTemplateId ?? null;
  }

  let templateFields: {
    layout: string;
    termsText: string | null;
    lateFeeEnabled: boolean;
    lateFeeType: string | null;
    lateFeeAmount: number | null;
    lateFeeDaysGrace: number;
    lateFeeSchedule: unknown[];
    showJobCompletionDate: boolean;
    templateLineItems: unknown[];
  } = {
    layout: "clean",
    termsText: null,
    lateFeeEnabled: false,
    lateFeeType: null,
    lateFeeAmount: null,
    lateFeeDaysGrace: 0,
    lateFeeSchedule: [],
    showJobCompletionDate: false,
    templateLineItems: [],
  };

  if (resolvedTemplateId) {
    const [tmpl] = await db.select().from(invoiceTemplatesTable).where(and(eq(invoiceTemplatesTable.id, resolvedTemplateId), eq(invoiceTemplatesTable.tenantId, tenantId)));
    if (tmpl) {
      templateFields = {
        layout: tmpl.layout,
        termsText: tmpl.termsText ?? null,
        lateFeeEnabled: tmpl.lateFeeEnabled,
        lateFeeType: tmpl.lateFeeType ?? null,
        lateFeeAmount: tmpl.lateFeeAmount ?? null,
        lateFeeDaysGrace: tmpl.lateFeeDaysGrace,
        lateFeeSchedule: (tmpl.lateFeeSchedule as unknown[]) ?? [],
        showJobCompletionDate: tmpl.showJobCompletionDate ?? false,
        templateLineItems: (tmpl.lineItems as unknown[]) ?? [],
      };
    }
  }

  // A real line from the caller wins. A blank row falls back to the template.
  let lineItems = callerSuppliedLines(bodyLineItems)
    ? bodyLineItems
    : billableTemplateLines(templateFields.templateLineItems).map(row => {
      const quantity = Number(row.quantity ?? row.qty ?? 1) || 1;
      const unitPrice = Number(row.unitPrice) || 0;
      return { ...row, description: typeof row.description === "string" ? row.description : "", quantity, unitPrice, total: Math.round(quantity * unitPrice * 100) / 100 };
    });
  try { lineItems = await prepareStoredLineItems(tenantId, lineItems, "invoice"); }
  catch (error) {
    res.status(error instanceof LineItemError ? error.status : 400).json({ error: error instanceof Error ? error.message : "Invalid line items" });
    return;
  }

  const custId = Number(customerId);
  const requestedIds: unknown[] = [...(Array.isArray(req.body.jobIds) ? req.body.jobIds : []),
    ...(jobId ? [Number(jobId)] : []), ...(Array.isArray(lineItems) ? lineItems.filter((line: PropertyInvoiceLine) => line.jobId).map((line: PropertyInvoiceLine) => line.jobId) : [])];
  if (!Number.isInteger(custId) || custId < 1 || requestedIds.length > 500 || requestedIds.some(id => !Number.isInteger(id) || Number(id) < 1) ||
    !Array.isArray(lineItems) || req.body.grouping && !["combined", "by_property"].includes(req.body.grouping)) {
    res.status(400).json({ error: "Invalid customer, job selection, line items, or billing grouping" }); return;
  }
  const sourceIds = [...new Set(requestedIds as number[])];
  const defaults = await invoiceDocumentDefaults(tenantId, resolvedTemplateId);
  try {
    const invoices = await db.transaction(async tx => {
      const sourceJobs = sourceIds.length ? await tx.select().from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), inArray(jobsTable.id, sourceIds))).orderBy(jobsTable.id).for("update") : [];
      if (sourceJobs.length !== sourceIds.length || sourceJobs.some(job => job.customerId !== custId || job.status === "cancelled")) throw new Error("Every selected job must belong to this customer and business");
      if (sourceJobs.some(job => !!job.invoiceId)) throw new Error("A selected job is already invoiced. Refresh the job list.");
      const [customer] = await tx.select().from(customersTable).where(and(eq(customersTable.id, custId), eq(customersTable.tenantId, tenantId)));
      if (!customer) throw new Error("Customer not found in this business");
      const properties = await tx.select().from(propertiesTable).where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, custId)));
      const [billingTenant] = await tx.select({ taxRate: tenantsTable.taxRate }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
      const owned = new Map(properties.map(property => [property.id, property]));
      const defaultProperty = req.body.propertyId ?? null;
      if (defaultProperty !== null && (!Number.isInteger(defaultProperty) || !owned.has(defaultProperty))) throw new Error("Choose a property belonging to this customer");
      let prepared: PropertyInvoiceLine[] = (lineItems as PropertyInvoiceLine[]).map(line => {
        if (!line || typeof line.description !== "string" || !Number.isFinite(line.unitPrice) || !Number.isFinite(line.quantity) || line.quantity < 0) throw new Error("Every line needs a description and valid quantity and price");
        const linked = line.jobId ? sourceJobs.find(job => job.id === line.jobId)
          : req.body.jobIds === undefined && sourceJobs.length === 1 ? sourceJobs[0] : undefined;
        if (line.jobId && !linked) throw new Error("Line item job was not selected");
        const propertyId = linked ? linked.propertyId : line.propertyId ?? defaultProperty;
        if (linked && line.propertyId != null && line.propertyId !== linked.propertyId) throw new Error("A job line must use that job's property");
        if (propertyId !== null && (!Number.isInteger(propertyId) || !owned.has(propertyId))) throw new Error("Line property does not belong to this customer");
        const safeLine = { ...line };
        delete safeLine.depositAllocations;
        return labelPropertyLine({ ...safeLine, jobId: linked?.id ?? null, propertyId,
          total: Math.round(line.unitPrice * line.quantity * 100) / 100 }, propertyId ? owned.get(propertyId)?.address : null);
      });
      for (const job of sourceJobs) {
        if (!prepared.some(line => line.jobId === job.id && line.kind !== "job_parts")) prepared.push(labelPropertyLine({
          description: job.title, quantity: 1, unitPrice: job.totalAmount, total: job.totalAmount, jobId: job.id, propertyId: job.propertyId,
        }, job.propertyId ? owned.get(job.propertyId)?.address : null));
      }
      prepared = await applyCatalogPrices(tenantId, prepared, line => (typeof line.propertyId === "number" ? line.propertyId : null));
      const mode = req.body.grouping ?? customerInvoiceGrouping(customer.paymentPolicy);
      const groups = propertyInvoiceGroups(prepared, mode);
      if (!groups.length) groups.push([]);
      const created: (typeof invoicesTable.$inferSelect)[] = [];
      for (const group of groups) {
        const groupJobIds = [...new Set(group.map(line => line.jobId).filter((id): id is number => !!id))];
        const subtotal = Math.round(group.reduce((sum, line) => sum + line.total, 0) * 100) / 100;
        const tax = Math.round(subtotal * (billingTenant?.taxRate ?? 0) / 100 * 100) / 100;
        const total = subtotal + tax;
        const [invoice] = await creditedInvoiceInsert(tx, false, groupJobIds).values({
    tenantId,
    invoiceNumber: `INV-${generateInvoiceToken().slice(0, 12).toUpperCase()}`,
    customerId: custId,
    jobId: groupJobIds[0] ?? null,
    status: "draft",
    subtotal,
    tax,
    total,
    notes: notes ?? defaults.notes,
    invoiceDate: invoiceDate ? invoiceDate : null,
    dueDate: dueDate ? new Date(dueDate) : null,
    lineItems: group,
    invoiceTemplateId: resolvedTemplateId,
    layout: templateFields.layout,
    termsText: req.body.termsText ?? templateFields.termsText ?? defaults.termsText,
    lateFeeEnabled: templateFields.lateFeeEnabled,
    lateFeeType: templateFields.lateFeeType,
    lateFeeAmount: templateFields.lateFeeAmount,
    lateFeeDaysGrace: templateFields.lateFeeDaysGrace,
    showJobCompletionDate: templateFields.showJobCompletionDate,
    publicToken: generateInvoiceToken(),
  }).returning();

  // Write lateFeeSchedule via raw SQL (Drizzle silently drops new JSONB cols in set())
  if (templateFields.lateFeeSchedule.length > 0) {
    await tx.execute(sql`UPDATE invoices SET late_fee_schedule = ${JSON.stringify(templateFields.lateFeeSchedule)}::jsonb WHERE id = ${invoice.id}`);
    invoice.lateFeeSchedule = templateFields.lateFeeSchedule;
  }
        if (groupJobIds.length) await tx.update(jobsTable).set({ invoiceId: invoice.id, pendingWeeklyInvoice: false, holdFromBilling: false })
          .where(and(eq(jobsTable.tenantId, tenantId), inArray(jobsTable.id, groupJobIds)));
        created.push(invoice);
      }
      return created;
    });
    res.status(201).json({ ...formatInvoice(invoices[0]), invoiceIds: invoices.map(invoice => invoice.id) });
  } catch (error) {
    res.status(409).json({ error: (error as Error).message });
  }
});

router.get("/invoices/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [row] = await db
    .select({ invoice: invoicesTable, customerName: customersTable.name, propertyAddress: propertiesTable.address })
    .from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .leftJoin(jobsTable, eq(invoicesTable.jobId, jobsTable.id))
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));

  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  const [note, chemicalApplications] = await Promise.all([
    invoiceMeasurementNote(row.invoice),
    chemicalRecordsForInvoice(tenantId, row.invoice),
  ]);
  const invoicePayload = {
    ...formatInvoice(row.invoice, row.customerName, row.propertyAddress),
    chemicalApplications,
    measurementNote: note,
  };
  res.json((await applyCallContacts(tenantId, [invoicePayload]))[0]);
});

router.patch("/invoices/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const { status, notes, dueDate, lineItems } = req.body;
  const [creditCheck] = await db.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
  if (creditCheck && (creditCheck.creditApplied > 0 || creditCheck.depositApplied > 0) && ["void", "cancelled"].includes(status)) {
    if (!await isAdminRole(tenantId, userId)) { res.status(403).json({ error: "Admin access required" }); return; }
    try { res.json(formatInvoice(await voidCreditedInvoice(tenantId, id, userId))); }
    catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "Credit reversal failed" }); }
    return;
  }
  if (creditCheck && (creditCheck.creditApplied > 0 || creditCheck.depositApplied > 0) && (lineItems !== undefined || creditCheck.status === "paid" && status && status !== "paid")) {
    res.status(409).json({ error: "To change this credited invoice, void it to restore its prepaid credit, then create a replacement. Payment history cannot be overwritten." }); return;
  }
  if (status && !(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }
  const updates: Partial<typeof invoicesTable.$inferInsert> = {};
  if (req.body.termsText !== undefined || req.body.layout !== undefined) {
    if (!(await isAdminRole(tenantId, userId))) { res.status(403).json({ error: "Restricted to owner/admin/office roles" }); return; }
    const [existing] = await db.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status !== "draft") { res.status(409).json({ error: "Only draft invoice wording can be edited" }); return; }
    if (req.body.termsText !== undefined) updates.termsText = req.body.termsText;
    if (req.body.layout !== undefined) {
      if (!["clean", "detailed", "compact"].includes(req.body.layout)) { res.status(400).json({ error: "Invalid invoice layout" }); return; }
      updates.layout = req.body.layout;
    }
  }
  if (status) updates.status = status;
  if (notes !== undefined) updates.notes = notes;
  if (dueDate !== undefined) updates.dueDate = dueDate ? new Date(dueDate) : null;
  // Payment records must go through the dedicated atomic endpoint so a method
  // is always captured and duplicate paid attempts cannot overwrite history.
  if (status === "paid") {
    res.status(400).json({ error: "Use the mark-paid action with a payment method to record an invoice payment" });
    return;
  }
  // Full line-item replacement — recalculate subtotal and total, preserve existing tax rate
  if (lineItems !== undefined && Array.isArray(lineItems)) {
    let items: { description: string; quantity: number; unitPrice: number; total?: number }[];
    try { items = await prepareStoredLineItems(tenantId, lineItems, "invoice"); }
    catch (error) {
      res.status(error instanceof LineItemError ? error.status : 400).json({ error: error instanceof Error ? error.message : "Invalid line items" });
      return;
    }
    const newSubtotal = items.reduce((s, li) => s + (li.quantity * li.unitPrice), 0);
    // Fetch existing to derive tax and tenant tax rate
    const [existing] = await db.select({ tax: invoicesTable.tax, total: invoicesTable.total, subtotal: invoicesTable.subtotal, tenantId: invoicesTable.tenantId, lineItems: invoicesTable.lineItems })
      .from(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
    const oldTax = existing?.tax ?? 0;
    const oldSubtotal = existing?.subtotal ?? 0;
    // Preserve tax proportionally if there was a non-zero rate; otherwise zero
    const taxRate = oldSubtotal > 0 ? oldTax / oldSubtotal : 0;
    const newTax = Math.round(newSubtotal * taxRate * 100) / 100;
    const allocations = ((existing?.lineItems ?? []) as { depositAllocations?: unknown[] }[]).flatMap(line => line.depositAllocations ?? []);
    if (allocations.length && !items.length) { res.status(409).json({ error: "Void an invoice with an applied deposit instead of removing all its work." }); return; }
    updates.lineItems = items.map((li, index) => {
      const safe = { ...li, total: li.quantity * li.unitPrice } as Record<string, unknown>;
      delete safe.depositAllocations;
      return { ...safe, ...(index === 0 && allocations.length ? { depositAllocations: allocations } : {}) };
    });
    updates.subtotal = newSubtotal;
    updates.tax = newTax;
    updates.total = newSubtotal + newTax;
  }
  // Generate a public token the first time an invoice is sent so customers can view it via a shareable link
  if (status === "sent") {
    const result = await db.transaction(async tx => {
      const [existing] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId))).for("update");
      if (!existing) return { error: "Invoice not found", code: 404 };
      if (!["draft", "sent"].includes(existing.status)) return { error: "Use Resend Email for an already paid or closed invoice.", code: 409 };
      if (!((updates.total ?? existing.total) > 0)) return { error: "Add a positive price before sending.", code: 422 };
      const [customer] = await tx.select().from(customersTable).where(and(eq(customersTable.id, existing.customerId), eq(customersTable.tenantId, tenantId)));
      if (!customer?.email || customer.archivedAt) return { error: "An active customer with an email address is required.", code: 422 };
      const [invoice] = await tx.update(invoicesTable).set({ ...updates, ...(existing.creditApplied + existing.depositApplied > 0 && invoiceBalance(existing) === 0 ? { status: "paid", paidAt: new Date(), paymentMethod: existing.creditApplied > 0 ? "prepaid_credit" : "estimate_deposit" } : {}), publicToken: existing.publicToken ?? generateInvoiceToken() }).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId))).returning();
      if (existing.status === "draft") await tx.insert(billingEmailQueueTable).values({ tenantId, invoiceId: id, status: "pending", attempts: 0 });
      return { invoice, name: customer.name };
    });
    if ("error" in result) { res.status(result.code!).json({ error: result.error }); return; }
    void processEmailQueue().catch(err => logger.error({ err }, "Invoice email delivery failed"));
    await chargeInvoiceCard(tenantId,id,"when_sent");
    const [sentInvoice]=await db.select().from(invoicesTable).where(and(eq(invoicesTable.id,id),eq(invoicesTable.tenantId,tenantId)));
    if (sentInvoice?.status === "paid") await promoteLeadAfterAcceptedWork(tenantId, sentInvoice.customerId);
    res.json(formatInvoice(sentInvoice!, result.name!));
    return;
  }

  const [updated] = await db.update(invoicesTable).set(updates).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId))).returning();

  // Auto-send the invoice email link when first marked as "sent"
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }

  if (status === "paid") {
    await db.insert(activityLogTable).values({ tenantId, userId, type: "payment_received", message: `Invoice ${updated.invoiceNumber} marked as paid`, entityId: id });

    // Fire-and-forget: push payment record to QuickBooks if the integration is connected
    syncInvoicePaymentToQBO(tenantId, id).catch(err => logger.error({ err, invoiceId: id }, "QB sync fire-and-forget error"));

    // Auto-send a review request, if the tenant has this trigger enabled.
    const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    if (tenant?.reviewRequestOnInvoicePaid) {
      const [customer] = await db.select().from(customersTable).where(and(eq(customersTable.id, updated.customerId), eq(customersTable.tenantId, tenantId)));
      if (customer) {
        sendReviewRequest({ tenant, customer, jobId: updated.jobId, invoiceId: updated.id })
          .catch(err => logger.error({ err, invoiceId: updated.id }, "Failed to send review request on invoice paid"));
      }
    }

    // Auto-resume a paused plan when its overdue invoice is paid.
    // Only trigger when this invoice has an active (pending or approved) stop-service flag,
    // which is the authoritative record that THIS invoice caused the plan to pause.
    if (updated.planId) {
      try {
        const [plan] = await db
          .select()
          .from(customerPlansTable)
          .where(and(eq(customerPlansTable.id, updated.planId), eq(customerPlansTable.tenantId, tenantId)));

        if (plan && plan.status === "paused") {
          // Check for an active stop-service flag tied to this invoice. If none exists,
          // this payment is not the one that triggered the pause — do not resume.
          const activeFlags = await db
            .select({ id: stopServiceFlagsTable.id })
            .from(stopServiceFlagsTable)
            .where(
              and(
                eq(stopServiceFlagsTable.tenantId, tenantId),
                eq(stopServiceFlagsTable.invoiceId, id),
                inArray(stopServiceFlagsTable.status, ["pending", "approved"]),
              ),
            );

          if (activeFlags.length > 0) {
            // Dismiss all active stop-service flags for this invoice.
            await db
              .update(stopServiceFlagsTable)
              .set({ status: "dismissed", resolvedBy: userId, resolvedAt: new Date() })
              .where(
                and(
                  eq(stopServiceFlagsTable.tenantId, tenantId),
                  eq(stopServiceFlagsTable.invoiceId, id),
                  inArray(stopServiceFlagsTable.status, ["pending", "approved"]),
                ),
              );

            // Check whether other invoices on this plan still have unresolved stop-service flags.
            // If any remain, the overdue condition is not fully cleared — keep the plan paused.
            const otherPlanInvoices = await db
              .select({ id: invoicesTable.id })
              .from(invoicesTable)
              .where(
                and(
                  eq(invoicesTable.tenantId, tenantId),
                  eq(invoicesTable.planId, updated.planId!),
                  ne(invoicesTable.id, id),
                ),
              );

            const remainingFlags =
              otherPlanInvoices.length > 0
                ? await db
                    .select({ id: stopServiceFlagsTable.id })
                    .from(stopServiceFlagsTable)
                    .where(
                      and(
                        eq(stopServiceFlagsTable.tenantId, tenantId),
                        inArray(
                          stopServiceFlagsTable.invoiceId,
                          otherPlanInvoices.map((inv) => inv.id),
                        ),
                        inArray(stopServiceFlagsTable.status, ["pending", "approved"]),
                      ),
                    )
                : [];

            if (remainingFlags.length === 0) {
              // No other overdue invoices are blocking the plan — safe to resume.
              await db
                .update(customerPlansTable)
                .set({ status: "active" })
                .where(eq(customerPlansTable.id, plan.id));

              // Activity log entry for the auto-resume.
              await db.insert(activityLogTable).values({
                tenantId,
                userId,
                type: "plan_resumed",
                message: `Plan "${plan.templateName}" auto-resumed after invoice ${updated.invoiceNumber} was marked paid`,
                entityId: plan.id,
              });

              // Notify the customer by email.
              try {
                const [customer] = await db
                  .select({ email: customersTable.email, name: customersTable.name })
                  .from(customersTable)
                  .where(and(eq(customersTable.id, updated.customerId), eq(customersTable.tenantId, tenantId)));

                const [planTenant] = await db
                  .select({
                    emailProvider: tenantsTable.emailProvider,
                    emailProviderConfig: tenantsTable.emailProviderConfig,
                    businessEmail: tenantsTable.businessEmail,
                    name: tenantsTable.name,
                  })
                  .from(tenantsTable)
                  .where(eq(tenantsTable.id, tenantId));

                if (customer?.email) {
                  const providerConfig = {
                    provider: (planTenant?.emailProvider as "smtp" | "sendgrid" | "mailgun" | "resend" | null) ?? null,
                    config: (planTenant?.emailProviderConfig as Record<string, string>) ?? {},
                    fromAddress:
                      planTenant?.businessEmail ??
                      (planTenant?.emailProviderConfig as Record<string, string>)?.["fromAddress"] ??
                      null,
                  };
                  const subject = `Your "${plan.templateName}" plan has been resumed`;
                  const body = [
                    `Hi ${customer.name},`,
                    "",
                    `Great news! We received your payment and your "${plan.templateName}" service plan has been resumed. Your upcoming visits will continue as scheduled.`,
                    "",
                    "If you have any questions, please don't hesitate to contact us.",
                    "",
                    "Thank you,",
                    planTenant?.name ?? "Your Service Provider",
                  ].join("\n");

                  await sendDocumentEmail(providerConfig, customer.email, subject, body,undefined,{tenantId,documentType:"invoice",documentId:id}).catch((err) =>
                    logger.warn({ err, planId: plan.id }, "Plan auto-resume notification email failed"),
                  );
                }
              } catch (err) {
                logger.warn({ err, planId: plan.id }, "Plan auto-resume: failed to send customer notification email");
              }
            }
          }
        }
      } catch (err) {
        logger.warn({ err, invoiceId: id }, "Invoice paid: plan auto-resume failed");
      }
    }
  }

  res.json(formatInvoice(updated));
});

const INVOICE_PAYMENT_METHODS = ["cash", "check", "card", "ach", "bank_transfer", "other"] as const;

function validatePaymentSnapshot(body: Record<string, unknown>) {
  const paymentMethod = typeof body.paymentMethod === "string" ? body.paymentMethod.trim() : "";
  if (!(INVOICE_PAYMENT_METHODS as readonly string[]).includes(paymentMethod)) {
    return { error: `paymentMethod must be one of: ${INVOICE_PAYMENT_METHODS.join(", ")}` };
  }

  const paymentReference = body.paymentReference == null ? null : String(body.paymentReference).trim();
  if (paymentReference && paymentReference.length > 200) {
    return { error: "paymentReference must be 200 characters or fewer" };
  }

  const paymentCardBrand = body.paymentCardBrand == null ? null : String(body.paymentCardBrand).trim();
  const paymentCardLast4 = body.paymentCardLast4 == null ? null : String(body.paymentCardLast4).trim();
  if (paymentMethod !== "card" && (paymentCardBrand || paymentCardLast4)) {
    return { error: "Card brand and last four digits can only be provided for card payments" };
  }
  if (paymentCardLast4 && !/^\d{4}$/.test(paymentCardLast4)) {
    return { error: "paymentCardLast4 must contain exactly four digits" };
  }
  if (paymentCardBrand && paymentCardBrand.length > 50) {
    return { error: "paymentCardBrand must be 50 characters or fewer" };
  }

  return { paymentMethod, paymentReference, paymentCardBrand, paymentCardLast4 };
}

// ── PAYMENT / LIFECYCLE ──────────────────────────────────────────────────────
router.post("/invoices/:id/mark-paid", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }

  const id = parseInt(String(req.params.id), 10);
  const snapshot = validatePaymentSnapshot(req.body ?? {});
  if ("error" in snapshot) { res.status(400).json(snapshot); return; }

  const [updated] = await db.update(invoicesTable)
    .set({
      status: "paid",
      paidAt: new Date(),
      paymentMethod: snapshot.paymentMethod,
      paymentReference: snapshot.paymentReference,
      paymentCardBrand: snapshot.paymentCardBrand,
      paymentCardLast4: snapshot.paymentCardLast4,
    })
    .where(and(
      eq(invoicesTable.id, id),
      eq(invoicesTable.tenantId, tenantId),
      ne(invoicesTable.status, "paid"),
    ))
    .returning();

  if (!updated) {
    const [existing] = await db.select({ id: invoicesTable.id, status: invoicesTable.status })
      .from(invoicesTable)
      .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status === "paid") {
      res.status(409).json({ error: "Invoice is already paid; payment history cannot be overwritten" });
      return;
    }
    res.status(409).json({ error: "Invoice could not be marked paid; please try again" });
    return;
  }

  await db.insert(activityLogTable).values({
    tenantId,
    userId,
    type: "payment_received",
    message: `Invoice ${updated.invoiceNumber} marked as paid (${snapshot.paymentMethod})`,
    entityId: id,
  });
  await promoteLeadAfterAcceptedWork(tenantId, updated.customerId);
  syncInvoicePaymentToQBO(tenantId, id).catch(err => logger.error({ err, invoiceId: id }, "QB sync fire-and-forget error"));

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  if (tenant?.reviewRequestOnInvoicePaid) {
    const [customer] = await db.select().from(customersTable).where(and(eq(customersTable.id, updated.customerId), eq(customersTable.tenantId, tenantId)));
    if (customer) {
      sendReviewRequest({ tenant, customer, invoiceId: id })
        .catch(err => logger.error({ err, invoiceId: id }, "Failed to send review request on invoice paid"));
    }
  }

  res.json(formatInvoice(updated));
});

router.post("/invoices/:id/archive", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  const [updated] = await db.update(invoicesTable)
    .set({ archivedAt: new Date() })
    .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  res.json(formatInvoice(updated));
});

router.post("/invoices/:id/restore", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  const [updated] = await db.update(invoicesTable)
    .set({ archivedAt: null })
    .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  res.json(formatInvoice(updated));
});

router.delete("/invoices/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isOwnerRole(tenantId, userId))) {
    res.status(403).json({ error: "Permanent deletion is restricted to the company owner" });
    return;
  }
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: "Explicit confirmation is required to permanently delete an invoice" });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  const [invoice] = await db.select({
    id: invoicesTable.id,
    status: invoicesTable.status,
    jobId: invoicesTable.jobId,
    creditApplied: invoicesTable.creditApplied,
    planId: invoicesTable.planId,
    generatedFromTemplateId: invoicesTable.generatedFromTemplateId,
  }).from(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
  if (!invoice) { res.status(404).json({ error: "Not found" }); return; }
  if (invoice.status === "paid" || invoice.creditApplied > 0) {
    res.status(409).json({ error: "Paid invoices must be archived so financial history is preserved" });
    return;
  }
  if (invoice.jobId || invoice.planId || invoice.generatedFromTemplateId) {
    res.status(409).json({ error: "This invoice is linked to a job or recurring billing history and must be archived" });
    return;
  }
  await db.delete(invoicesTable).where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
  res.sendStatus(204);
});

// POST /invoices/:id/send-reminder — on-demand payment reminder for one invoice
router.post("/invoices/:id/send-reminder", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [row] = await db
    .select({ invoice: invoicesTable, customer: customersTable, tenant: tenantsTable })
    .from(invoicesTable)
    .leftJoin(customersTable, and(
      eq(invoicesTable.customerId, customersTable.id),
      eq(invoicesTable.tenantId, customersTable.tenantId),
    ))
    .leftJoin(tenantsTable, and(
      eq(invoicesTable.tenantId, tenantsTable.id),
      eq(tenantsTable.id, tenantId),
    ))
    .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));

  if (!row?.invoice) { res.status(404).json({ error: "Invoice not found" }); return; }
  if (!row.customer) { res.status(400).json({ error: "Customer not found for this invoice" }); return; }
  if (!row.tenant) { res.status(400).json({ error: "Tenant not found" }); return; }
  if (row.invoice.archivedAt || row.customer.archivedAt) {
    res.status(409).json({ error: "Archived invoices and customers cannot receive reminders" });
    return;
  }

  if (row.invoice.status === "paid") {
    res.status(400).json({ error: "Invoice is already paid — no reminder needed" });
    return;
  }

  const schedule = (row.tenant.paymentReminderSchedule as ReminderRule[]) ?? [];
  if (!row.tenant.paymentRemindersEnabled || schedule.length === 0) {
    res.status(400).json({ error: "Payment reminders are not configured for this account" });
    return;
  }

  const alreadySent = (row.invoice.paymentRemindersSent as number[] | null) ?? [];

  // Find the next unsent rule (lowest offsetDays not yet sent), bypassing the date threshold
  const nextRule = schedule
    .filter(r => !alreadySent.includes(r.offsetDays))
    .sort((a, b) => a.offsetDays - b.offsetDays)[0];

  if (!nextRule) {
    res.status(400).json({ error: "All configured reminders have already been sent for this invoice" });
    return;
  }

  const legacyChannels = (row.tenant.paymentReminderChannels as string[]) ?? ["email"];
  const channels = nextRule.channels !== undefined ? nextRule.channels : legacyChannels;

  const delivered = await sendPaymentReminder({
    tenant: row.tenant,
    customer: row.customer,
    invoice: row.invoice,
    rule: nextRule,
    channels,
  });

  if (delivered) {
    await db.execute(sql`
      UPDATE invoices
      SET payment_reminders_sent = COALESCE(payment_reminders_sent, '[]'::jsonb) || ${JSON.stringify([nextRule.offsetDays])}::jsonb
      WHERE id = ${id}
        AND NOT (COALESCE(payment_reminders_sent, '[]'::jsonb) @> ${JSON.stringify([nextRule.offsetDays])}::jsonb)
    `);
    logger.info({ tenantId, invoiceId: id, offsetDays: nextRule.offsetDays }, "On-demand payment reminder sent");
  } else {
    logger.warn({ tenantId, invoiceId: id, offsetDays: nextRule.offsetDays }, "On-demand payment reminder not delivered on any channel");
  }

  res.json({
    ok: true,
    delivered,
    message: delivered
      ? `Reminder sent via ${channels.join(" and ")} (${nextRule.label})`
      : "Reminder could not be delivered — check your email/SMS provider settings",
  });
});

router.post("/invoices/:id/delivery-fee", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  const channel = req.body?.channel;
  if (channel !== "email" && channel !== "sms" && channel !== "mail" && channel !== "portal") {
    res.status(400).json({ error: "channel must be email, sms, mail, or portal" });
    return;
  }
  try {
    const priced = await chargeDeliveryMethod(tenantId, "invoice", id, channel, typeof req.body?.deliveryMethodId === "string" ? req.body.deliveryMethodId : null);
    res.json(priced);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500) { res.status(status).json({ error: (error as Error).message }); return; }
    throw error;
  }
});

// POST /invoices/:id/print-mail — send a physical copy of the invoice via Lob
router.post("/invoices/:id/print-mail", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) { res.status(403).json({ error: "Restricted to owner/admin roles" }); return; }

  const id = parseInt(req.params.id, 10);
  const [row] = await db
    .select({ invoice: invoicesTable, customer: customersTable, tenant: tenantsTable })
    .from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .leftJoin(tenantsTable, eq(invoicesTable.tenantId, tenantsTable.id))
    .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));
  if (!row?.invoice || !row.customer || !row.tenant) { res.status(404).json({ error: "Not found" }); return; }
  if (!row.customer.billingAddress || !row.customer.billingCity || !row.customer.billingState || !row.customer.billingZip) {
    res.status(400).json({ error: "Customer is missing a complete billing address" });
    return;
  }
  try {
    const priced = await chargeDeliveryMethod(tenantId, "invoice", id, "mail", typeof req.body?.deliveryMethodId === "string" ? req.body.deliveryMethodId : null);
    row.invoice.lineItems = priced.lines;
    row.invoice.subtotal = priced.subtotal;
    row.invoice.tax = priced.tax;
    row.invoice.total = priced.total;
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500) { res.status(status).json({ error: (error as Error).message }); return; }
    throw error;
  }

  const states = (row.tenant.integrationsConfig as Record<string, { connected: boolean; encryptedConfig?: string }>) ?? {};
  const lobState = states.lob;
  if(!await hasSoftwareFeature(tenantId,"lob_integration")){res.status(403).json({error:"Lob print and mail is not included in this software plan."});return;}
  if (!lobState?.connected) { res.status(400).json({ error: "Lob is not connected. Connect it in Settings → Integrations first." }); return; }
  const config = decryptSecretConfig(lobState.encryptedConfig) as LobConfig;

  const lineItems = (row.invoice.lineItems as Array<{ description: string; quantity: number; unitPrice: number }>) ?? [];
  const html = `
    <html><body style="font-family: sans-serif; padding: 40px;">
      <h2>${row.tenant.name}</h2>
      <p><strong>Invoice ${row.invoice.invoiceNumber}</strong></p>
      <p>Bill To: ${row.customer.name}</p>
      <table style="width:100%; border-collapse: collapse;">
        ${lineItems.map(li => `<tr><td>${li.description}</td><td style="text-align:right;">${li.quantity} x ${li.unitPrice.toFixed(2)}</td></tr>`).join("")}
      </table>
      <p style="text-align:right; font-size: 1.2em;"><strong>Total: ${row.invoice.total.toFixed(2)}</strong></p>
      <p>Prepaid credit: ${row.invoice.creditApplied.toFixed(2)} — Balance due: ${invoiceBalance(row.invoice).toFixed(2)}</p>
    </body></html>
  `;

  const result = await sendLobLetter(config, {
    to: {
      name: row.customer.name,
      address_line1: row.customer.billingAddress,
      address_city: row.customer.billingCity,
      address_state: row.customer.billingState,
      address_zip: row.customer.billingZip,
    },
    from: {
      name: row.tenant.name,
      address_line1: row.customer.billingAddress, // Placeholder sender address until a dedicated company mailing address field exists
      address_city: row.customer.billingCity,
      address_state: row.customer.billingState,
      address_zip: row.customer.billingZip,
    },
    html,
    description: `Invoice ${row.invoice.invoiceNumber}`,
  });

  await db.insert(integrationSyncLogsTable).values({
    tenantId, integration: "lob", action: "push",
    status: result.success ? "success" : "error",
    message: result.success ? `Mailed invoice ${row.invoice.invoiceNumber}` : result.error,
  });

  if (!result.success) { res.status(502).json({ error: result.error }); return; }

  const [updated] = await db.update(invoicesTable)
    .set({ lobLetterId: result.letterId, lobStatus: result.status ?? "requested" })
    .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)))
    .returning();

  res.json(formatInvoice(updated, row.customer.name));
});

// ── POST /invoices/:id/resend-email — re-enqueue the invoice email ────────────
router.post("/invoices/:id/resend-email", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/admin/office roles" });
    return;
  }
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [row] = await db
    .select({ invoice: invoicesTable, customerEmail: customersTable.email })
    .from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .where(and(eq(invoicesTable.id, id), eq(invoicesTable.tenantId, tenantId)));

  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  if (!row.customerEmail) { res.status(400).json({ error: "Customer has no email address on file" }); return; }
  if (row.invoice.status === "draft") { res.status(409).json({ error: "Review and send the draft invoice before using Resend Email." }); return; }
  try {
    await chargeDeliveryMethod(tenantId, "invoice", id, "email", typeof req.body?.deliveryMethodId === "string" ? req.body.deliveryMethodId : null);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500) { res.status(status).json({ error: (error as Error).message }); return; }
    throw error;
  }

  try {
    await enqueueInvoiceEmail(tenantId, id);
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : "Email delivery could not be queued" });
    return;
  }
  await db.insert(activityLogTable).values({
    tenantId,
    userId,
    type: "invoice_email_resent",
    message: `Invoice ${row.invoice.invoiceNumber} email manually re-queued by staff`,
    entityId: id,
  });

  res.json({ ok: true });
});

// ── PUBLIC: GET INVOICE BY TOKEN ──────────────────────────────────────────────
router.get("/public/invoices/:token", async (req, res): Promise<void> => {
  const { token } = req.params;

  const [row] = await db
    .select({
      invoice: invoicesTable,
      customerName: customersTable.name,
    })
    .from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .where(eq(invoicesTable.publicToken, token));

  if (!row) { res.status(404).json({ error: "Invoice not found" }); return; }
  await recordDocumentView(req, { tenantId: row.invoice.tenantId, documentType: "invoice", documentId: row.invoice.id, customerId: row.invoice.customerId, source: "public_link" });

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, row.invoice.tenantId));
  const physicalAddress = [tenant?.businessAddress, tenant?.businessCity, tenant?.businessState, tenant?.businessZip]
    .filter(Boolean).join(", ") || null;
  const contactAddress = tenant?.businessMailingSameAsPhysical
    ? physicalAddress
    : [tenant?.businessMailingAddress, tenant?.businessMailingCity, tenant?.businessMailingState, tenant?.businessMailingZip]
        .filter(Boolean).join(", ") || physicalAddress;

  const note = await invoiceMeasurementNote(row.invoice);
  const balanceCents = Math.max(0, Math.round(invoiceBalance(row.invoice) * 100));
  const methods = tenant?.stripeEnabled ? allowedInvoiceMethods(readAchPolicy(tenant.paymentPolicy), balanceCents) : [];
  const body = {
    ...omitViewFields(formatInvoice(row.invoice, row.customerName) as Record<string, unknown>),
    publicToken: undefined, // don't expose token in response
    cardFee: methods.includes("card") ? cardFeeRule(tenant) : null,
    measurementNote: note,
    businessProfile: {
      companyName: tenant?.name ?? null,
      logoUrl: tenant?.logoUrl ?? null,
      tagline: tenant?.businessTagline ?? null,
      phone: tenant?.businessPhone ?? null,
      email: tenant?.businessEmail ?? null,
      website: tenant?.businessWebsite ?? null,
      address: contactAddress,
      invoiceFooterText: tenant?.invoiceFooterText ?? null,
    },
  };
  // A public token is not a customer sign-in. Chemical records stay off this response.
  delete (body as { chemicalApplications?: unknown }).chemicalApplications;
  res.json(body);
});

export default router;
