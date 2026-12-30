import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import {
  acquisitionRewardsTable,
  adsTable,
  chemicalProductsTable,
  customerPlansTable,
  customersTable,
  db,
  doorHangerVisitsTable,
  hrPostingsTable,
  inventoryItemsTable,
  jobsTable,
  planTemplatesTable,
  propertiesTable,
  prospectivePeopleTable,
  reviewRequestsTable,
  tenantKpiSettingsTable,
  usersTable,
  vendorsTable,
  websiteIntakeFormsTable,
  websiteIntakeSubmissionsTable,
} from "@workspace/db";
import { loadCustomerReviews } from "./customerReviews";
import { listInvoiceIntakeForBookkeeper, listPlansForBookkeeper, listPropertiesForAi } from "./bookkeeperLists";

export const CRM_AREAS = [
  "dashboard",
  "properties",
  "inventory",
  "kpis",
  "budget",
  "pricingReview",
  "vendors",
  "invoiceIntake",
  "plans",
  "chemicals",
  "ads",
  "doorHangers",
  "rewards",
  "reviews",
  "websiteForms",
  "employees",
  "interested",
  "hiring",
] as const;

export type CrmAreaId = (typeof CRM_AREAS)[number];

type CatalogResult =
  | { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> }
  | { ok: false; status: number; error: string };

function text(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function id(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isCrmArea(area: string): area is CrmAreaId {
  return (CRM_AREAS as readonly string[]).includes(area);
}

export function crmCanEdit(_area: CrmAreaId): boolean {
  return true;
}

export async function listCrm(
  tenantId: number,
  area: CrmAreaId,
  options: { reportAmounts?: boolean; change?: Record<string, unknown> } = {},
): Promise<Record<string, unknown>> {
  const dollars = options.reportAmounts === true;
  if (area === "dashboard") {
    const [jobs] = await db.select({ n: count() }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt)));
    const [customers] = await db.select({ n: count() }).from(customersTable).where(and(
      eq(customersTable.tenantId, tenantId), eq(customersTable.recordKind, "customer"), isNull(customersTable.archivedAt),
    ));
    const counts = { jobCount: Number(jobs?.n ?? 0), customerCount: Number(customers?.n ?? 0) };
    if (!dollars) return counts;
    const priced = await db.select({ totalAmount: jobsTable.totalAmount }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt)));
    return { ...counts, jobRevenue: priced.reduce((sum, row) => sum + Number(row.totalAmount ?? 0), 0) };
  }
  if (area === "properties") {
    return listPropertiesForAi(tenantId, options.change);
  }
  if (area === "inventory") {
    const { listInventoryCoverage } = await import("./inventoryCoverageAi");
    return listInventoryCoverage(tenantId, dollars, options.change);
  }
  if (area === "kpis") {
    const [settings] = await db.select({ settings: tenantKpiSettingsTable.settings }).from(tenantKpiSettingsTable)
      .where(eq(tenantKpiSettingsTable.tenantId, tenantId)).limit(1);
    const [jobs] = await db.select({ n: count() }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt)));
    const [done] = await db.select({ n: count() }).from(jobsTable).where(and(
      eq(jobsTable.tenantId, tenantId), eq(jobsTable.status, "completed"), isNull(jobsTable.archivedAt),
    ));
    const counts = { jobCount: Number(jobs?.n ?? 0), completedCount: Number(done?.n ?? 0), settings: settings?.settings ?? {} };
    if (!dollars) return counts;
    const priced = await db.select({ totalAmount: jobsTable.totalAmount }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt)));
    return { ...counts, jobRevenue: priced.reduce((sum, row) => sum + Number(row.totalAmount ?? 0), 0) };
  }
  if (area === "budget") {
    const result = await db.execute(sql`SELECT budget_data FROM tenants WHERE id = ${tenantId}`);
    const raw = (result.rows[0] as { budget_data?: unknown } | undefined)?.budget_data;
    const years = raw && typeof raw === "object" && !Array.isArray(raw) && Array.isArray((raw as { years?: unknown }).years)
      ? (raw as { years: Array<Record<string, unknown>> }).years
      : [];
    const records = years.slice(0, 20).map((year, index) => ({
      id: index + 1,
      year: typeof year.year === "number" ? year.year : null,
      divisions: Array.isArray(year.divisions)
        ? year.divisions.slice(0, 20).map((division) => {
          const row = division && typeof division === "object" ? division as Record<string, unknown> : {};
          return {
            id: typeof row.id === "string" ? row.id : null,
            name: typeof row.name === "string" ? row.name : null,
            ...(dollars && typeof row.revenue === "number" ? { revenue: row.revenue } : {}),
          };
        })
        : [],
    }));
    return { records };
  }
  if (area === "pricingReview") {
    const records = await db.select({
      id: jobsTable.id, title: jobsTable.title, status: jobsTable.status, totalAmount: jobsTable.totalAmount,
    }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.status, "completed"), isNull(jobsTable.archivedAt))).limit(40);
    return { records: records.map((row) => dollars ? row : { id: row.id, title: row.title, status: row.status }) };
  }
  if (area === "vendors") {
    const records = await db.select({
      id: vendorsTable.id, name: vendorsTable.name, category: vendorsTable.category,
    }).from(vendorsTable).where(eq(vendorsTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "invoiceIntake") {
    const { listVendorInvoices } = await import("./vendorInvoiceHistory");
    return listVendorInvoices(tenantId, { dollars });
  }
  if (area === "plans") {
    return listPlansForBookkeeper(tenantId, dollars, options.change);
  }
  if (area === "chemicals") {
    const { listChemicalCoverage } = await import("./inventoryCoverageAi");
    return listChemicalCoverage(tenantId, dollars, options.change);
  }
  if (area === "ads") {
    const records = await db.select({
      id: adsTable.id, name: adsTable.name, platform: adsTable.platform, status: adsTable.status,
      ...(dollars ? { spend: adsTable.spend } : {}),
    }).from(adsTable).where(and(eq(adsTable.tenantId, tenantId), isNull(adsTable.archivedAt))).limit(40);
    return { records };
  }
  if (area === "doorHangers") {
    const records = await db.select({
      id: doorHangerVisitsTable.id, address: doorHangerVisitsTable.address, completedAt: doorHangerVisitsTable.completedAt,
    }).from(doorHangerVisitsTable).where(eq(doorHangerVisitsTable.tenantId, tenantId)).limit(40);
    return {
      records: records.map((row) => ({
        id: row.id, address: row.address, completedAt: row.completedAt.toISOString(),
      })),
    };
  }
  if (area === "rewards") {
    const records = await db.select({
      id: acquisitionRewardsTable.id, customerId: acquisitionRewardsTable.customerId, kind: acquisitionRewardsTable.kind,
      ...(dollars ? { amount: acquisitionRewardsTable.amount } : {}),
    }).from(acquisitionRewardsTable).where(eq(acquisitionRewardsTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "reviews") {
    const records = await db.select({
      id: reviewRequestsTable.id, customerId: reviewRequestsTable.customerId, rating: reviewRequestsTable.rating,
      reviewStatus: reviewRequestsTable.reviewStatus, channel: reviewRequestsTable.channel, sentAt: reviewRequestsTable.sentAt,
    }).from(reviewRequestsTable).where(eq(reviewRequestsTable.tenantId, tenantId)).orderBy(desc(reviewRequestsTable.sentAt)).limit(40);
    return {
      records: records.map((row) => ({
        id: row.id, customerId: row.customerId, rating: row.rating, reviewStatus: row.reviewStatus,
        channel: row.channel, sentAt: row.sentAt.toISOString(),
      })),
    };
  }
  if (area === "websiteForms") {
    const forms = await db.select({
      kind: websiteIntakeFormsTable.kind, revision: websiteIntakeFormsTable.revision,
    }).from(websiteIntakeFormsTable).where(eq(websiteIntakeFormsTable.tenantId, tenantId)).limit(40);
    const submissions = await db.select({
      id: websiteIntakeSubmissionsTable.id, kind: websiteIntakeSubmissionsTable.kind,
      status: websiteIntakeSubmissionsTable.status, reference: websiteIntakeSubmissionsTable.reference,
    }).from(websiteIntakeSubmissionsTable).where(eq(websiteIntakeSubmissionsTable.tenantId, tenantId)).limit(40);
    return { records: forms.map((form, index) => ({ id: index + 1, ...form })), submissions };
  }
  if (area === "employees") {
    const records = await db.select({
      id: usersTable.id, name: usersTable.name, role: usersTable.role, isActive: usersTable.isActive, hourlyRate: usersTable.hourlyRate,
    }).from(usersTable).where(eq(usersTable.tenantId, tenantId)).limit(40);
    return {
      records: records.filter((row) => row.role !== "ai_employee").map((row) => dollars
        ? row
        : { id: row.id, name: row.name, role: row.role, isActive: row.isActive }),
    };
  }
  if (area === "interested") {
    const records = await db.select({
      id: prospectivePeopleTable.id, name: prospectivePeopleTable.name,
    }).from(prospectivePeopleTable).where(eq(prospectivePeopleTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  const records = await db.select({
    id: hrPostingsTable.id, title: hrPostingsTable.title, status: hrPostingsTable.status,
  }).from(hrPostingsTable).where(eq(hrPostingsTable.tenantId, tenantId)).limit(40);
  return { records };
}

export async function viewCrm(tenantId: number, area: CrmAreaId, recordId: number, options: { reportAmounts?: boolean } = {}): Promise<CatalogResult> {
  if (area === "reviews") {
    const [row] = await db.select({
      id: reviewRequestsTable.id, customerId: reviewRequestsTable.customerId, rating: reviewRequestsTable.rating,
      reviewStatus: reviewRequestsTable.reviewStatus, channel: reviewRequestsTable.channel, sentAt: reviewRequestsTable.sentAt,
    }).from(reviewRequestsTable).where(and(
      eq(reviewRequestsTable.id, recordId), eq(reviewRequestsTable.tenantId, tenantId),
    )).limit(1);
    if (!row) return { ok: false, status: 404, error: "Record not found" };
    const reviews = await loadCustomerReviews(tenantId, row.customerId);
    return {
      ok: true,
      data: {
        id: row.id, customerId: row.customerId, rating: row.rating, reviewStatus: row.reviewStatus,
        channel: row.channel, sentAt: row.sentAt.toISOString(),
        ...(reviews ?? {}),
      },
    };
  }
  if (area === "properties") {
    const [row] = await db.select({
      id: propertiesTable.id, customerId: propertiesTable.customerId, address: propertiesTable.address,
      nickname: propertiesTable.nickname, city: propertiesTable.city,
    }).from(propertiesTable).where(and(
      eq(propertiesTable.id, recordId),
      eq(propertiesTable.tenantId, tenantId),
      eq(propertiesTable.isArchived, false),
    )).limit(1);
    if (!row) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, data: row };
  }
  if (area === "inventory" || area === "chemicals") {
    const { viewChemicalCoverage, viewInventoryCoverage } = await import("./inventoryCoverageAi");
    return area === "inventory"
      ? viewInventoryCoverage(tenantId, recordId, options.reportAmounts === true)
      : viewChemicalCoverage(tenantId, recordId, options.reportAmounts === true);
  }
  const listed = await listCrm(tenantId, area, options);
  const records = Array.isArray(listed.records) ? listed.records as Array<Record<string, unknown>> : [];
  const row = records.find((item) => item.id === recordId);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: row };
}

export async function buildCrmDraft(
  tenantId: number,
  area: CrmAreaId,
  change: Record<string, unknown> | undefined,
  recordId?: number,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  if (!crmCanEdit(area)) return { ok: false, status: 403, error: "This area can only be viewed" };
  if (area === "invoiceIntake") {
    const { buildInvoiceIntakeDraft } = await import("./invoiceIntakeAi");
    return buildInvoiceIntakeDraft(tenantId, change);
  }
  if (area === "budget" || area === "websiteForms" || area === "rewards" || area === "dashboard" || area === "kpis") {
    const name = text((change ?? {}).name ?? (change ?? {}).title ?? (change ?? {}).note, 120);
    if (!name) return { ok: false, status: 400, error: "name is required" };
    return { ok: true, targetId: recordId && recordId > 0 ? recordId : null, payload: { area, name } };
  }
  const input = change ?? {};
  if (area === "inventory" || area === "chemicals") {
    const { buildChemicalDraft, buildInventoryDraft } = await import("./inventoryCoverageAi");
    return area === "inventory" ? buildInventoryDraft(tenantId, input, recordId) : buildChemicalDraft(tenantId, input, recordId);
  }
  const recordKey = typeof input.recordKey === "string" ? input.recordKey : "";
  if (area === "invoiceIntake" && recordKey && (input.action === "delete" || input.action === "archive")) {
    return { ok: true, targetId: null, payload: { area, recordKey, action: input.action, name: recordKey } };
  }
  if (recordId && recordId > 0) {
    const viewed = await viewCrm(tenantId, area, recordId);
    if (!viewed.ok) return viewed;
    if ((area === "invoiceIntake" || area === "plans") && (input.action === "delete" || input.action === "archive")) {
      return { ok: true, targetId: recordId, payload: { area, recordId, action: input.action, name: String(viewed.data.invoiceNumber ?? viewed.data.name ?? recordId) } };
    }
    const field = text(input.name ?? input.title ?? input.address ?? input.nickname, 200);
    if (!field) return { ok: false, status: 400, error: "name is required" };
    return { ok: true, targetId: recordId, payload: { area, recordId, ...viewed.data, name: field } };
  }
  return createPayload(tenantId, area, input);
}

export async function applyCrmChange(
  tenantId: number,
  payload: Record<string, unknown>,
  targetId: number | null,
): Promise<number> {
  const area = typeof payload.area === "string" && isCrmArea(payload.area) ? payload.area : null;
  if (!area || !crmCanEdit(area)) throw new Error("Catalog draft is incomplete");
  if (area === "invoiceIntake") {
    const { applyInvoiceIntakeChange } = await import("./invoiceIntakeAi");
    await applyInvoiceIntakeChange(tenantId, payload);
    return 0;
  }
  if (area === "inventory" || area === "chemicals") {
    const { applyChemicalPayload, applyInventoryPayload } = await import("./inventoryCoverageAi");
    return area === "inventory" ? applyInventoryPayload(tenantId, payload, targetId) : applyChemicalPayload(tenantId, payload, targetId);
  }
  const name = text(payload.name ?? payload.title ?? payload.address, 200);
  if (!name) throw new Error("Catalog draft is incomplete");
  if (targetId) {
    await updateRecord(tenantId, area, targetId, name);
    return targetId;
  }
  return createRecord(tenantId, area, payload, name);
}

export async function crmWork(input: {
  tenantId: number;
  area: CrmAreaId;
  mode: "view" | "edit";
  recordId?: number;
  recordKey?: string;
  change?: Record<string, unknown>;
  reportAmounts?: boolean;
}): Promise<CatalogResult> {
  if (input.area === "inventory" || input.area === "chemicals") {
    const { inventoryCoverageWork } = await import("./inventoryCoverageAi");
    return inventoryCoverageWork({
      tenantId: input.tenantId,
      area: input.area,
      mode: input.mode,
      recordId: input.recordId,
      change: input.change,
      reportAmounts: input.reportAmounts,
    });
  }
  if (input.mode === "view") {
    if (input.area === "invoiceIntake") {
      const { invoiceIntakeWork } = await import("./invoiceIntakeAi");
      return invoiceIntakeWork({
        tenantId: input.tenantId,
        employeeId: 0,
        mode: "view",
        recordId: input.recordId,
        recordKey: input.recordKey,
        change: input.change,
        reportAmounts: input.reportAmounts,
      });
    }
    if (Number.isInteger(input.recordId) && (input.recordId ?? 0) > 0) {
      return viewCrm(input.tenantId, input.area, input.recordId!, { reportAmounts: input.reportAmounts });
    }
    return { ok: true, data: await listCrm(input.tenantId, input.area, { reportAmounts: input.reportAmounts, change: input.change }) };
  }
  if (!crmCanEdit(input.area)) return { ok: false, status: 403, error: "This area can only be viewed" };
  if (input.area === "invoiceIntake" && (input.change?.action === "delete" || input.change?.action === "archive")) {
    const key = input.recordKey ?? (input.recordId ? String(input.recordId) : "");
    if (!key) return { ok: false, status: 400, error: "recordId is required" };
    return {
      ok: true,
      data: { id: key, archived: true },
      commit: async () => {
        const updated = await db.execute(sql`
          UPDATE vendor_invoice_records SET archived_at = now()
          WHERE id::text = ${key} AND company_id = ${input.tenantId} AND archived_at IS NULL
          RETURNING id
        `);
        if (!updated.rows[0]) throw Object.assign(new Error("Record not found"), { status: 404 });
        return { id: key, archived: true };
      },
    };
  }
  const built = await buildCrmDraft(input.tenantId, input.area, input.change, input.recordId);
  if (!built.ok) return built;
  return {
    ok: true,
    data: built.payload,
    commit: async () => {
      const liveId = await applyCrmChange(input.tenantId, built.payload, built.targetId);
      return { ...built.payload, id: liveId };
    },
  };
}

async function createPayload(
  tenantId: number,
  area: CrmAreaId,
  input: Record<string, unknown>,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  if (area === "properties") {
    const address = text(input.address ?? input.name, 200);
    const customerId = id(input.customerId);
    if (!address || !customerId) return { ok: false, status: 400, error: "address and customerId are required" };
    const [customer] = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
    )).limit(1);
    if (!customer) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, targetId: null, payload: { area, address, name: address, customerId } };
  }
  if (area === "inventory") {
    const name = text(input.name ?? input.title, 120);
    const sku = text(input.sku, 80) ?? name;
    if (!name || !sku) return { ok: false, status: 400, error: "name is required" };
    return { ok: true, targetId: null, payload: { area, name, sku } };
  }
  if (area === "doorHangers") {
    const address = text(input.address ?? input.name, 200);
    if (!address) return { ok: false, status: 400, error: "address is required" };
    return { ok: true, targetId: null, payload: { area, address, name: address } };
  }
  const name = text(input.name ?? input.title, 120);
  if (!name) return { ok: false, status: 400, error: "name is required" };
  if (area === "plans") {
    const priceRaw = input.price ?? input.basePrice;
    const price = priceRaw === undefined || priceRaw === null || priceRaw === "" ? 0 : Number(priceRaw);
    return { ok: true, targetId: null, payload: { area, name, price: Number.isFinite(price) && price >= 0 ? price : 0 } };
  }
  return { ok: true, targetId: null, payload: { area, name } };
}

async function updateRecord(tenantId: number, area: CrmAreaId, recordId: number, field: string): Promise<void> {
  if (area === "properties") {
    const [row] = await db.update(propertiesTable).set({ address: field }).where(and(eq(propertiesTable.id, recordId), eq(propertiesTable.tenantId, tenantId))).returning({ id: propertiesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "inventory") {
    const [row] = await db.update(inventoryItemsTable).set({ name: field }).where(and(eq(inventoryItemsTable.id, recordId), eq(inventoryItemsTable.tenantId, tenantId))).returning({ id: inventoryItemsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "vendors") {
    const [row] = await db.update(vendorsTable).set({ name: field }).where(and(eq(vendorsTable.id, recordId), eq(vendorsTable.tenantId, tenantId))).returning({ id: vendorsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "plans") {
    const [row] = await db.update(planTemplatesTable).set({ name: field }).where(and(eq(planTemplatesTable.id, recordId), eq(planTemplatesTable.tenantId, tenantId))).returning({ id: planTemplatesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "chemicals") {
    const [row] = await db.update(chemicalProductsTable).set({ name: field }).where(and(eq(chemicalProductsTable.id, recordId), eq(chemicalProductsTable.tenantId, tenantId))).returning({ id: chemicalProductsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "ads") {
    const [row] = await db.update(adsTable).set({ name: field }).where(and(eq(adsTable.id, recordId), eq(adsTable.tenantId, tenantId))).returning({ id: adsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "doorHangers") {
    const [row] = await db.update(doorHangerVisitsTable).set({ address: field }).where(and(eq(doorHangerVisitsTable.id, recordId), eq(doorHangerVisitsTable.tenantId, tenantId))).returning({ id: doorHangerVisitsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "reviews") {
    const [row] = await db.update(reviewRequestsTable).set({ reviewStatus: field }).where(and(eq(reviewRequestsTable.id, recordId), eq(reviewRequestsTable.tenantId, tenantId))).returning({ id: reviewRequestsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "budget" || area === "websiteForms" || area === "rewards" || area === "dashboard" || area === "kpis" || area === "invoiceIntake") {
    throw new Error("This change stays a draft until an employee applies it in the office app");
  }
  if (area === "pricingReview") {
    const [row] = await db.update(jobsTable).set({ title: field }).where(and(eq(jobsTable.id, recordId), eq(jobsTable.tenantId, tenantId))).returning({ id: jobsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "employees") {
    const [row] = await db.update(usersTable).set({ name: field }).where(and(eq(usersTable.id, recordId), eq(usersTable.tenantId, tenantId))).returning({ id: usersTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "interested") {
    const [row] = await db.update(prospectivePeopleTable).set({ name: field }).where(and(eq(prospectivePeopleTable.id, recordId), eq(prospectivePeopleTable.tenantId, tenantId))).returning({ id: prospectivePeopleTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "hiring") {
    const [row] = await db.update(hrPostingsTable).set({ title: field }).where(and(eq(hrPostingsTable.id, recordId), eq(hrPostingsTable.tenantId, tenantId))).returning({ id: hrPostingsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  throw new Error("Record not found");
}

async function createRecord(tenantId: number, area: CrmAreaId, payload: Record<string, unknown>, name: string): Promise<number> {
  if (area === "properties") {
    const customerId = id(payload.customerId);
    const address = text(payload.address, 200) ?? name;
    if (!customerId) throw new Error("Property draft is incomplete");
    const [created] = await db.insert(propertiesTable).values({ tenantId, customerId, address }).returning({ id: propertiesTable.id });
    return created.id;
  }
  if (area === "inventory") {
    const sku = text(payload.sku, 80) ?? name;
    const [created] = await db.insert(inventoryItemsTable).values({ tenantId, name, sku }).returning({ id: inventoryItemsTable.id });
    return created.id;
  }
  if (area === "vendors") {
    const [created] = await db.insert(vendorsTable).values({ tenantId, name }).returning({ id: vendorsTable.id });
    return created.id;
  }
  if (area === "plans") {
    const priceRaw = payload.price ?? payload.basePrice;
    const price = priceRaw === undefined || priceRaw === null || priceRaw === "" ? 0 : Number(priceRaw);
    const [created] = await db.insert(planTemplatesTable).values({
      tenantId, name, price: Number.isFinite(price) && price >= 0 ? price : 0,
    }).returning({ id: planTemplatesTable.id });
    return created.id;
  }
  if (area === "chemicals") {
    const [created] = await db.insert(chemicalProductsTable).values({ tenantId, name }).returning({ id: chemicalProductsTable.id });
    return created.id;
  }
  if (area === "ads") {
    const [created] = await db.insert(adsTable).values({ tenantId, name, platform: "google" }).returning({ id: adsTable.id });
    return created.id;
  }
  if (area === "doorHangers") {
    throw new Error("Door hanger visits stay a draft until an employee records them");
  }
  if (area === "reviews") {
    throw new Error("Review requests stay a draft until an employee sends them");
  }
  if (area === "dashboard" || area === "kpis" || area === "invoiceIntake") {
    throw new Error("This change stays a draft until an employee applies it in the office app");
  }
  if (area === "pricingReview") {
    const [created] = await db.insert(jobsTable).values({
      tenantId, title: name, scheduledAt: new Date(), status: "completed", source: "staff",
    }).returning({ id: jobsTable.id });
    return created.id;
  }
  if (area === "employees") {
    throw new Error("This change stays a draft until an employee applies it in the office app");
  }
  if (area === "interested") {
    const [created] = await db.insert(prospectivePeopleTable).values({ tenantId, name }).returning({ id: prospectivePeopleTable.id });
    return created.id;
  }
  if (area === "hiring") {
    const [created] = await db.insert(hrPostingsTable).values({ tenantId, title: name }).returning({ id: hrPostingsTable.id });
    return created.id;
  }
  throw new Error("Catalog draft is incomplete");
}
