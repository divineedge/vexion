import { and, count, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  crewsTable,
  customerCreditsTable,
  customerPlansTable,
  customersTable,
  db,
  invoicesTable,
  jobsTable,
  planTemplatesTable,
  propertiesTable,
  servicesTable,
  stripeLedgerEntriesTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { listJobCompletionPhotosForJobs } from "./completionPhotos";
import { invoiceBalance } from "./customerCredit";
import { presentAutopay, readCustomerAutopay } from "./autopayStore";
import { invoiceTermsView, matchesDueFilter, readDueFilter } from "./vendorInvoiceTerms";
import { invoiceMatchesLinkedInventory, readInventoryListFilter } from "./invoiceIntakeInventory";
import {
  endBoundSql,
  JOB_LIST_STATUSES,
  parseListFilters,
  startBoundSql,
  tenantTimeZone,
} from "./aiEmployeeListFilters";
import { staffVisibleRecord, wantsPage } from "./staffVisibleRecord";
import { staffPropertyWithPins } from "./propertyMapPins";

export const INVOICE_LIST_STATUSES = ["draft", "sent", "paid", "overdue"] as const;

export type PageInput = { page: number; limit: number; offset: number };

export function readPage(input: Record<string, unknown> | undefined): PageInput {
  const page = Math.max(1, Number.parseInt(String(input?.page ?? "1"), 10) || 1);
  const rawLimit = Number.parseInt(String(input?.limit ?? "50"), 10);
  const limit = Number.isInteger(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 50;
  return { page, limit, offset: (page - 1) * limit };
}

export function pageResult<T>(records: T[], total: number, page: PageInput): Record<string, unknown> {
  const nextPage = page.offset + records.length < total ? page.page + 1 : null;
  return { records, page: page.page, limit: page.limit, total, nextPage };
}

function idValue(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function flag(value: unknown): boolean | undefined {
  if (value === true || value === "true" || value === "yes" || value === 1 || value === "1") return true;
  if (value === false || value === "false" || value === "no" || value === 0 || value === "0") return false;
  return undefined;
}

function textValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function jobServiceIds(job: { serviceId?: number | null; lineItems?: unknown }): number[] {
  const ids = new Set<number>();
  if (job.serviceId) ids.add(job.serviceId);
  if (Array.isArray(job.lineItems)) {
    for (const line of job.lineItems) {
      if (!line || typeof line !== "object") continue;
      const serviceId = idValue((line as { serviceId?: unknown }).serviceId);
      if (serviceId) ids.add(serviceId);
    }
  }
  return [...ids];
}

export function jobIsRecurring(job: {
  recurrenceRule?: unknown;
  recurrenceParentId?: number | null;
  planId?: number | null;
}): boolean {
  return Boolean(job.recurrenceRule || job.recurrenceParentId || job.planId);
}

export function presentJob(job: typeof jobsTable.$inferSelect, dollars: boolean): Record<string, unknown> {
  const recurring = jobIsRecurring(job);
  return staffVisibleRecord({
    ...(job as unknown as Record<string, unknown>),
    serviceIds: jobServiceIds(job),
    billingKind: recurring ? "recurring" : "one_time",
    invoiced: job.invoiceId != null,
    amount: job.totalAmount,
    totalAmount: job.totalAmount,
  }, dollars);
}

export function invoiceAmountPaid(invoice: {
  status: string;
  total: number;
  amountPaid?: number | null;
  creditApplied?: number | null;
  depositApplied?: number | null;
}): number {
  if (invoice.status === "paid") return Number(invoice.total ?? 0);
  const stored = Number(invoice.amountPaid ?? 0);
  if (stored > 0) return stored;
  return Number(invoice.creditApplied ?? 0) + Number(invoice.depositApplied ?? 0);
}

export function presentInvoice(invoice: typeof invoicesTable.$inferSelect, dollars: boolean, customerName?: string | null): Record<string, unknown> {
  const amountPaid = invoiceAmountPaid(invoice);
  const balance = invoiceBalance(invoice);
  return staffVisibleRecord({
    ...(invoice as unknown as Record<string, unknown>),
    customer: customerName ?? null,
    customerName: customerName ?? null,
    issueDate: invoice.invoiceDate ?? invoice.createdAt.toISOString().slice(0, 10),
    lineItems: Array.isArray(invoice.lineItems) ? invoice.lineItems : [],
    amountPaid,
    balance,
    balanceDue: balance,
    lateFee: invoice.lateFeeAmount ?? 0,
    interest: invoice.interestAmount ?? 0,
  }, dollars);
}

export async function listJobsForBookkeeper(
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const parsed = parseListFilters(change, JOB_LIST_STATUSES);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  const completed = parseListFilters({
    startDate: change?.completedStartDate ?? change?.completedFrom,
    endDate: change?.completedEndDate ?? change?.completedTo,
  }, JOB_LIST_STATUSES);
  if (!completed.ok) return { ok: false, status: 400, error: completed.error };
  const page = wantsPage(change) ? readPage(change) : null;
  const { status, start, end } = parsed.filters;
  let where = and(eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt));
  if (status) where = and(where, eq(jobsTable.status, status));
  const customerId = idValue(change?.customerId);
  if (customerId) where = and(where, eq(jobsTable.customerId, customerId));
  const invoiced = flag(change?.invoiced);
  if (invoiced === true) where = and(where, isNotNull(jobsTable.invoiceId));
  if (invoiced === false) where = and(where, isNull(jobsTable.invoiceId));
  const billingKind = textValue(change?.billingKind ?? change?.jobKind ?? change?.recurring);
  if (billingKind === "recurring" || billingKind === "true") {
    where = and(where, or(isNotNull(jobsTable.recurrenceRule), isNotNull(jobsTable.recurrenceParentId), isNotNull(jobsTable.planId)));
  }
  if (billingKind === "one_time" || billingKind === "one-time" || billingKind === "false") {
    where = and(where, isNull(jobsTable.recurrenceRule), isNull(jobsTable.recurrenceParentId), isNull(jobsTable.planId));
  }
  if (start || end || completed.filters.start || completed.filters.end) {
    const zone = await tenantTimeZone(tenantId);
    if (start) where = and(where, startBoundSql(jobsTable.scheduledAt, start, zone));
    if (end) where = and(where, endBoundSql(jobsTable.scheduledAt, end, zone));
    if (completed.filters.start) where = and(where, startBoundSql(jobsTable.completedAt, completed.filters.start, zone));
    if (completed.filters.end) where = and(where, endBoundSql(jobsTable.completedAt, completed.filters.end, zone));
  }
  const [totalRow] = await db.select({ n: count() }).from(jobsTable).where(where);
  const query = db.select().from(jobsTable).where(where).orderBy(desc(jobsTable.scheduledAt));
  const rows = page ? await query.limit(page.limit).offset(page.offset) : await query;
  const records = await presentJobList(tenantId, rows, dollars);
  return { ok: true, data: page ? pageResult(records, Number(totalRow?.n ?? 0), page) : { records, total: Number(totalRow?.n ?? 0) } };
}

async function presentJobList(
  tenantId: number,
  rows: Array<typeof jobsTable.$inferSelect>,
  dollars: boolean,
): Promise<Array<Record<string, unknown>>> {
  const customerIds = [...new Set(rows.map((row) => row.customerId).filter((id): id is number => Number.isInteger(id)))];
  const assigneeIds = [...new Set(rows.map((row) => row.assigneeId).filter((id): id is number => Number.isInteger(id)))];
  const crewIds = [...new Set(rows.map((row) => row.crewId).filter((id): id is number => Number.isInteger(id)))];
  const customers = customerIds.length
    ? await db.select({ id: customersTable.id, name: customersTable.name }).from(customersTable)
      .where(and(eq(customersTable.tenantId, tenantId), inArray(customersTable.id, customerIds)))
    : [];
  const employees = assigneeIds.length
    ? await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), inArray(usersTable.id, assigneeIds)))
    : [];
  const crews = crewIds.length
    ? await db.select({ id: crewsTable.id, name: crewsTable.name }).from(crewsTable)
      .where(and(eq(crewsTable.tenantId, tenantId), inArray(crewsTable.id, crewIds)))
    : [];
  const photos = await listJobCompletionPhotosForJobs(tenantId, rows.map((row) => row.id));
  const customerName = new Map(customers.map((row) => [row.id, row.name]));
  const employeeName = new Map(employees.map((row) => [row.id, row.name]));
  const crewName = new Map(crews.map((row) => [row.id, row.name]));
  return rows.map((row) => ({
    ...presentJob(row, dollars),
    customer: row.customerId ? customerName.get(row.customerId) ?? null : null,
    customerName: row.customerId ? customerName.get(row.customerId) ?? null : null,
    employee: row.assigneeId ? employeeName.get(row.assigneeId) ?? null : null,
    employeeName: row.assigneeId ? employeeName.get(row.assigneeId) ?? null : null,
    crew: row.crewId ? crewName.get(row.crewId) ?? null : null,
    crewName: row.crewId ? crewName.get(row.crewId) ?? null : null,
    completionPhotos: photos.get(row.id) ?? [],
  }));
}

export async function listInvoicesForBookkeeper(
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const parsed = parseListFilters(change, INVOICE_LIST_STATUSES);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  const page = wantsPage(change) ? readPage(change) : null;
  let where = and(eq(invoicesTable.tenantId, tenantId), isNull(invoicesTable.archivedAt));
  if (parsed.filters.status) where = and(where, eq(invoicesTable.status, parsed.filters.status));
  const customerId = idValue(change?.customerId);
  if (customerId) where = and(where, eq(invoicesTable.customerId, customerId));
  if (parsed.filters.start || parsed.filters.end) {
    const zone = await tenantTimeZone(tenantId);
    if (parsed.filters.start) where = and(where, startBoundSql(sql`COALESCE(${invoicesTable.invoiceDate}::timestamp, ${invoicesTable.createdAt})`, parsed.filters.start, zone));
    if (parsed.filters.end) where = and(where, endBoundSql(sql`COALESCE(${invoicesTable.invoiceDate}::timestamp, ${invoicesTable.createdAt})`, parsed.filters.end, zone));
  }
  const [totalRow] = await db.select({ n: count() }).from(invoicesTable).where(where);
  const query = db.select({
    invoice: invoicesTable,
    customerName: customersTable.name,
  }).from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .where(where)
    .orderBy(desc(invoicesTable.createdAt));
  const rows = page ? await query.limit(page.limit).offset(page.offset) : await query;
  const records = rows.map((row) => presentInvoice(row.invoice, dollars, row.customerName));
  return {
    ok: true,
    data: page ? pageResult(records, Number(totalRow?.n ?? 0), page) : { records, total: Number(totalRow?.n ?? 0) },
  };
}

export async function presentCustomerBilling(tenantId: number, customerId: number): Promise<Record<string, unknown> | null> {
  const [customer] = await db.select().from(customersTable).where(and(
    eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
  )).limit(1);
  if (!customer) return null;
  const [credit] = await db.select({
    balance: sql<number>`coalesce(sum(${customerCreditsTable.amount}),0)`,
  }).from(customerCreditsTable).where(and(
    eq(customerCreditsTable.tenantId, tenantId), eq(customerCreditsTable.customerId, customerId),
  ));
  const [plan] = await db.select({
    status: customerPlansTable.status,
    startDate: customerPlansTable.startDate,
    endDate: customerPlansTable.endDate,
    templateName: customerPlansTable.templateName,
  }).from(customerPlansTable).where(and(
    eq(customerPlansTable.tenantId, tenantId), eq(customerPlansTable.customerId, customerId),
  )).orderBy(desc(customerPlansTable.startDate)).limit(1);
  const prepaidBalance = Number(credit?.balance ?? 0);
  return {
    id: customer.id,
    name: customer.name,
    customerType: customer.customerType,
    company: customer.company,
    email: customer.email,
    paymentTermsDays: customer.paymentTermsDays ?? 7,
    paymentTerms: `Net ${customer.paymentTermsDays ?? 7}`,
    prepaid: prepaidBalance > 0 || customer.requirePrepayment === true,
    prepaidBalance,
    servicePlanStatus: plan?.status ?? null,
    servicePlanName: plan?.templateName ?? null,
    servicePlanStart: plan?.startDate ? plan.startDate.toISOString() : null,
    servicePlanEnd: plan?.endDate ? plan.endDate.toISOString() : null,
    billingAddress: customer.billingAddress,
    billingCity: customer.billingCity,
    billingState: customer.billingState,
    billingZip: customer.billingZip,
    cardOnFile: Boolean(customer.stripeDefaultPaymentMethodId),
    ...presentAutopay(await readCustomerAutopay(tenantId, customerId)),
  };
}

function propertySearch(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 120) : undefined;
}

/** Paged property list. The old catalog stopped at 40 rows, so later properties never appeared. */
export async function listPropertiesForAi(
  tenantId: number,
  change?: Record<string, unknown>,
  options: { includePin?: boolean } = {},
): Promise<Record<string, unknown>> {
  const page = wantsPage(change) ? readPage(change) : null;
  const customerId = idValue(change?.customerId);
  const search = propertySearch(change?.q ?? change?.search ?? change?.address);
  const includeArchived = flag(change?.includeArchived) === true || flag(change?.archivedOnly) === true;
  const archivedOnly = flag(change?.archivedOnly) === true;
  const filters = [
    eq(propertiesTable.tenantId, tenantId),
    ...(archivedOnly
      ? [eq(propertiesTable.isArchived, true)]
      : includeArchived ? [] : [eq(propertiesTable.isArchived, false)]),
  ];
  if (customerId) filters.push(eq(propertiesTable.customerId, customerId));
  if (search) {
    const pattern = `%${search}%`;
    filters.push(or(
      sql`${propertiesTable.address} ILIKE ${pattern}`,
      sql`${propertiesTable.nickname} ILIKE ${pattern}`,
      sql`${propertiesTable.city} ILIKE ${pattern}`,
      sql`exists (
        select 1 from customers
        where customers.id = ${propertiesTable.customerId}
          and customers.tenant_id = ${tenantId}
          and (customers.name ILIKE ${pattern} or coalesce(customers.company, '') ILIKE ${pattern})
      )`,
    )!);
  }
  const where = and(...filters);
  const [totalRow] = await db.select({ n: count() }).from(propertiesTable).where(where);
  const query = db.select().from(propertiesTable).where(where).orderBy(propertiesTable.id);
  const rows = page ? await query.limit(page.limit).offset(page.offset) : await query;
  const records = rows.map((row) => {
    const visible = staffPropertyWithPins(row as unknown as Record<string, unknown>, true);
    if (options.includePin !== false) return visible;
    const { lat: _lat, lng: _lng, mapPins: _mapPins, geofenceLat: _geofenceLat, geofenceLng: _geofenceLng, ...rest } = visible;
    return rest;
  });
  return page ? pageResult(records, Number(totalRow?.n ?? 0), page) : { records, total: Number(totalRow?.n ?? 0) };
}

export async function listCustomersForBookkeeper(
  tenantId: number,
  change?: Record<string, unknown>,
  dollars = false,
  grants?: Record<string, boolean>,
): Promise<Record<string, unknown>> {
  const { presentAiCustomerRows } = await import("./aiCustomerRecord");
  const page = readPage({ page: change?.page ?? 1, limit: change?.limit ?? 50 });
  const filter = customerListFilter(change);
  const kind = filter === "leads" ? "lead" : "customer";
  const includeArchived = flag(change?.includeArchived) === true || flag(change?.archivedOnly) === true
    || filter === "archived";
  const archivedOnly = flag(change?.archivedOnly) === true || filter === "archived";
  const filters = [
    eq(customersTable.tenantId, tenantId),
    eq(customersTable.recordKind, kind),
    ...(archivedOnly
      ? [isNotNull(customersTable.archivedAt)]
      : includeArchived ? [] : [isNull(customersTable.archivedAt)]),
    isNull(customersTable.mergedIntoCustomerId),
  ];
  if (filter === "active") filters.push(sql`COALESCE(${customersTable.engagement}, 'active') NOT IN ('cold', 'warm')`);
  if (filter === "past") filters.push(sql`${customersTable.engagement} IN ('cold', 'warm')`);
  const where = and(...filters);
  const [totalRow] = await db.select({ n: count() }).from(customersTable).where(where);
  const rows = await db.select().from(customersTable).where(where).orderBy(customersTable.id).limit(page.limit).offset(page.offset);
  const records = await presentAiCustomerRows(tenantId, rows, { dollars });
  return { ...pageResult(records, Number(totalRow?.n ?? 0), page), filter };
}

function customerListFilter(change: Record<string, unknown> | undefined): "all" | "active" | "past" | "leads" | "archived" {
  const raw = textValue(change?.filter ?? change?.kind ?? change?.list ?? change?.audience ?? change?.status)?.toLowerCase().replace(/[\s-]+/g, "_");
  if (raw === "active" || raw === "active_customers") return "active";
  if (raw === "past" || raw === "past_customers") return "past";
  if (raw === "leads" || raw === "lead") return "leads";
  if (raw === "archived" || raw === "archived_customers") return "archived";
  return "all";
}

export async function listServicesForBookkeeper(
  tenantId: number,
  change?: Record<string, unknown>,
  dollars = false,
): Promise<Record<string, unknown>> {
  const page = wantsPage(change) ? readPage(change) : null;
  const where = eq(servicesTable.tenantId, tenantId);
  const [totalRow] = await db.select({ n: count() }).from(servicesTable).where(where);
  const query = db.select().from(servicesTable).where(where).orderBy(servicesTable.id);
  const rows = page ? await query.limit(page.limit).offset(page.offset) : await query;
  const records = rows.map((row) => staffVisibleRecord({
    ...(row as unknown as Record<string, unknown>),
    parentCategory: row.category,
    active: row.isActive,
  }, dollars));
  return page ? pageResult(records, Number(totalRow?.n ?? 0), page) : { records, total: Number(totalRow?.n ?? 0) };
}

export async function listPlansForBookkeeper(
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const page = wantsPage(change) ? readPage(change) : null;
  const templateWhere = eq(planTemplatesTable.tenantId, tenantId);
  const soldWhere = eq(customerPlansTable.tenantId, tenantId);
  const [templateTotal] = await db.select({ n: count() }).from(planTemplatesTable).where(templateWhere);
  const [soldTotal] = await db.select({ n: count() }).from(customerPlansTable).where(soldWhere);
  const templateQuery = db.select().from(planTemplatesTable).where(templateWhere).orderBy(planTemplatesTable.id);
  const soldQuery = db.select().from(customerPlansTable).where(soldWhere).orderBy(customerPlansTable.id);
  const templates = page ? await templateQuery.limit(page.limit).offset(page.offset) : await templateQuery;
  const sold = page ? await soldQuery.limit(page.limit).offset(page.offset) : await soldQuery;
  const listed = {
    records: templates.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars)),
    customerPlans: sold.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars)),
    total: Number(templateTotal?.n ?? 0),
    customerPlanTotal: Number(soldTotal?.n ?? 0),
  };
  if (!page) return listed;
  return {
    ...listed,
    page: page.page,
    limit: page.limit,
    nextPage: page.offset + templates.length < Number(templateTotal?.n ?? 0) ? page.page + 1 : null,
  };
}

export async function listInvoiceIntakeForBookkeeper(
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const page = readPage(change);
  const filter = readDueFilter(change);
  try {
    const result = await db.execute(sql`
      SELECT id, invoice_number AS "invoiceNumber", payment_status AS "paymentStatus", vendor_id AS "vendorId",
        invoice_date AS "invoiceDate", payment_terms AS "terms", payment_terms_days AS "paymentTermsDays", due_date AS "dueDate"
      ${dollars ? sql`, total_amount AS "totalAmount"` : sql``}
      FROM vendor_invoice_records
      WHERE company_id = ${tenantId} AND archived_at IS NULL
      ORDER BY created_at DESC
    `);
    const matched = (result.rows as Array<Record<string, unknown>>).map((row) => {
      const terms = invoiceTermsView({
        terms: row.terms == null ? null : String(row.terms),
        paymentTermsDays: row.paymentTermsDays == null ? null : Number(row.paymentTermsDays),
        dueDate: row.dueDate == null ? null : String(row.dueDate).slice(0, 10),
        invoiceDate: row.invoiceDate == null ? null : String(row.invoiceDate).slice(0, 10),
        paymentStatus: row.paymentStatus == null ? null : String(row.paymentStatus),
      });
      return { row, terms };
    }).filter((item) => matchesDueFilter(item.terms, filter));
    const inventory = readInventoryListFilter(change);
    const { invoiceIntakeLines } = await import("./vendorInvoiceHistory");
    const candidateIds = matched.map((item) => String(item.row.id));
    const candidateLines = inventory ? await invoiceIntakeLines(tenantId, candidateIds, dollars) : null;
    const filtered = inventory
      ? matched.filter((item) => invoiceMatchesLinkedInventory(candidateLines?.get(String(item.row.id)) ?? [], inventory))
      : matched;
    const total = filtered.length;
    const pageRows = filtered.slice(page.offset, page.offset + page.limit);
    const ids = pageRows.map((item) => String(item.row.id));
    const lines = candidateLines ?? await invoiceIntakeLines(tenantId, ids, dollars);
    const records = pageRows.map(({ row, terms }) => ({
      id: row.id,
      invoiceNumber: row.invoiceNumber ?? null,
      invoiceDate: row.invoiceDate == null ? null : String(row.invoiceDate).slice(0, 10),
      paymentStatus: row.paymentStatus ?? null,
      vendorId: row.vendorId == null ? null : Number(row.vendorId),
      terms: terms.terms,
      paymentTermsDays: terms.paymentTermsDays,
      dueDate: terms.dueDate,
      overdue: terms.overdue,
      lines: lines.get(String(row.id)) ?? [],
      ...(dollars ? { totalAmount: Number(row.totalAmount ?? 0) } : {}),
    }));
    return pageResult(records, total, page);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/does not exist/i.test(message) || (error as { code?: string }).code === "42P01" || (error as { code?: string }).code === "42703") {
      return pageResult([], 0, page);
    }
    throw error;
  }
}

export async function stripeIsUsed(tenantId: number): Promise<boolean> {
  const [tenant] = await db.select({ stripeEnabled: tenantsTable.stripeEnabled }).from(tenantsTable)
    .where(eq(tenantsTable.id, tenantId)).limit(1);
  if (tenant?.stripeEnabled) return true;
  const attempts = await db.execute(sql`SELECT 1 FROM invoice_card_attempts WHERE tenant_id = ${tenantId} LIMIT 1`);
  return attempts.rows.length > 0;
}

export async function listStripeLedger(
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const used = await stripeIsUsed(tenantId);
  if (!used) return { stripeUsed: false, payments: [], payouts: [], records: [] };
  const page = readPage(change);
  const stored = await db.select().from(stripeLedgerEntriesTable)
    .where(eq(stripeLedgerEntriesTable.tenantId, tenantId))
    .orderBy(desc(stripeLedgerEntriesTable.occurredAt));
  const paid = await db.select({
    invoice: invoicesTable,
    customerName: customersTable.name,
  }).from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.status, "paid"), isNull(invoicesTable.archivedAt)));
  const payments = [
    ...stored.filter((row) => row.kind === "payment").map((row) => ({
      id: row.id,
      kind: "payment",
      amount: dollars ? row.amount : undefined,
      fee: dollars ? row.fee : undefined,
      date: row.occurredAt.toISOString(),
      customerId: row.customerId,
      invoiceId: row.invoiceId,
    })),
    ...paid.filter((row) => !stored.some((entry) => entry.invoiceId === row.invoice.id && entry.kind === "payment")).map((row) => ({
      id: `invoice-${row.invoice.id}`,
      kind: "payment",
      amount: dollars ? invoiceAmountPaid(row.invoice) : undefined,
      fee: dollars ? 0 : undefined,
      date: (row.invoice.paidAt ?? row.invoice.updatedAt).toISOString(),
      customerId: row.invoice.customerId,
      customer: row.customerName,
      invoiceId: row.invoice.id,
    })),
  ];
  const allocations = await db.execute(sql`
    SELECT payment_intent_id AS "stripeId", amount_cents AS "amountCents", processor_fee_cents AS "feeCents",
           payout_cents AS "payoutCents", created_at AS "createdAt"
    FROM platform_payment_allocations WHERE tenant_id = ${tenantId}
    ORDER BY created_at DESC
  `).catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  const payouts = [
    ...stored.filter((row) => row.kind === "payout").map((row) => ({
      id: row.id,
      kind: "payout",
      amount: dollars ? row.amount : undefined,
      fee: dollars ? row.fee : undefined,
      date: row.occurredAt.toISOString(),
      customerId: row.customerId,
      invoiceId: row.invoiceId,
    })),
    ...(allocations.rows as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.stripeId ?? ""),
      kind: "payout",
      amount: dollars ? Number(row.payoutCents ?? row.amountCents ?? 0) / 100 : undefined,
      fee: dollars ? Number(row.feeCents ?? 0) / 100 : undefined,
      date: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt ?? ""),
      customerId: null,
      invoiceId: null,
    })),
  ];
  const records = [...payments, ...payouts];
  const sliced = records.slice(page.offset, page.offset + page.limit);
  return {
    stripeUsed: true,
    payments: payments.slice(page.offset, page.offset + page.limit),
    payouts: payouts.slice(page.offset, page.offset + page.limit),
    ...pageResult(sliced, records.length, page),
  };
}

export async function createDraftInvoiceFromJob(
  tenantId: number,
  jobId: number,
): Promise<{ ok: true; invoice: typeof invoicesTable.$inferSelect } | { ok: false; status: number; error: string }> {
  const [job] = await db.select().from(jobsTable).where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId))).limit(1);
  if (!job) return { ok: false, status: 404, error: "Record not found" };
  if (job.status !== "completed") return { ok: false, status: 400, error: "Only a completed job can be invoiced" };
  if (job.invoiceId) return { ok: false, status: 409, error: "This job is already invoiced" };
  if (!job.customerId) return { ok: false, status: 400, error: "Job has no customer" };
  const [existing] = await db.select({ id: invoicesTable.id }).from(invoicesTable)
    .where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.jobId, jobId))).limit(1);
  if (existing) {
    await db.update(jobsTable).set({ invoiceId: existing.id }).where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId)));
    return { ok: false, status: 409, error: "This job is already invoiced" };
  }
  const [customer] = await db.select({
    paymentTermsDays: customersTable.paymentTermsDays,
  }).from(customersTable).where(and(eq(customersTable.id, job.customerId), eq(customersTable.tenantId, tenantId))).limit(1);
  const dueDays = customer?.paymentTermsDays ?? 7;
  const dueDate = new Date();
  dueDate.setUTCDate(dueDate.getUTCDate() + dueDays);
  const lineItems = Array.isArray(job.lineItems) && job.lineItems.length > 0
    ? job.lineItems
    : [{ description: job.title, serviceId: job.serviceId, quantity: 1, qty: 1, unitPrice: job.totalAmount, total: job.totalAmount }];
  const [invoice] = await db.insert(invoicesTable).values({
    tenantId,
    invoiceNumber: `INV-${Date.now().toString().slice(-8)}`,
    customerId: job.customerId,
    jobId: job.id,
    status: "draft",
    subtotal: job.totalAmount,
    tax: 0,
    total: job.totalAmount,
    lineItems,
    invoiceDate: new Date().toISOString().slice(0, 10),
    dueDate,
    jobCompletedAt: job.completedAt,
  }).returning();
  await db.update(jobsTable).set({ invoiceId: invoice.id }).where(and(
    eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId), isNull(jobsTable.invoiceId),
  ));
  return { ok: true, invoice };
}
