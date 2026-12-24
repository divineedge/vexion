import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  aiEmployeeDraftsTable,
  aiEmployeeSettingsTable,
  customersTable,
  db,
  estimatesTable,
  invoicesTable,
  jobsTable,
} from "@workspace/db";

export const DRAFT_KINDS = ["customer", "job", "job_price", "invoice", "estimate"] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

export type DraftRecord = {
  id: number;
  kind: DraftKind;
  status: string;
  employeeId: number;
  payload: Record<string, unknown>;
  targetId: number | null;
  liveId: number | null;
  createdAt: string;
};

function text(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function money(value: unknown): number | null {
  const amount = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) return null;
  return Math.round(amount * 100) / 100;
}

function id(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isDraftKind(value: string): value is DraftKind {
  return (DRAFT_KINDS as readonly string[]).includes(value);
}

export async function companyAutoAdd(tenantId: number): Promise<boolean> {
  const [row] = await db.select({ autoAdd: aiEmployeeSettingsTable.autoAdd }).from(aiEmployeeSettingsTable)
    .where(eq(aiEmployeeSettingsTable.tenantId, tenantId)).limit(1);
  return row?.autoAdd === true;
}

export async function setCompanyAutoAdd(tenantId: number, autoAdd: boolean): Promise<boolean> {
  await db.insert(aiEmployeeSettingsTable).values({ tenantId, autoAdd }).onConflictDoUpdate({
    target: aiEmployeeSettingsTable.tenantId,
    set: { autoAdd, updatedAt: new Date() },
  });
  return autoAdd;
}

function present(row: typeof aiEmployeeDraftsTable.$inferSelect): DraftRecord {
  return {
    id: row.id,
    kind: row.kind as DraftKind,
    status: row.status,
    employeeId: row.employeeId,
    payload: (row.payload && typeof row.payload === "object" && !Array.isArray(row.payload) ? row.payload : {}) as Record<string, unknown>,
    targetId: row.targetId,
    liveId: row.liveId,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listDrafts(tenantId: number, status = "pending"): Promise<DraftRecord[]> {
  const rows = await db.select().from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, status),
  )).orderBy(desc(aiEmployeeDraftsTable.createdAt));
  return rows.map(present);
}

async function liveCustomer(tenantId: number, customerId: number) {
  const [row] = await db.select({ id: customersTable.id }).from(customersTable).where(and(
    eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
  )).limit(1);
  return row ?? null;
}

export async function buildDraftPayload(
  tenantId: number,
  kind: DraftKind,
  change: Record<string, unknown> | undefined,
  recordId?: number,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  const input = change ?? {};
  if (kind === "customer") {
    const name = text(input.name, 120);
    const email = text(input.email, 200);
    const phone = text(input.phone, 40);
    if (!name || !email || !phone) return { ok: false, status: 400, error: "name, email, and phone are required" };
    return {
      ok: true,
      targetId: null,
      payload: {
        name, email, phone,
        company: text(input.company, 120),
        notes: text(input.notes, 2000),
        billingAddress: text(input.billingAddress, 200),
        billingCity: text(input.billingCity, 80),
        billingState: text(input.billingState, 40),
        billingZip: text(input.billingZip, 20),
        physicalAddress: text(input.physicalAddress, 200),
        physicalCity: text(input.physicalCity, 80),
        physicalState: text(input.physicalState, 40),
        physicalZip: text(input.physicalZip, 20),
        customerType: text(input.customerType, 80),
        recordKind: "customer",
      },
    };
  }
  if (kind === "job") {
    const title = text(input.title, 120);
    const scheduledAt = text(input.scheduledAt, 40);
    if (!title || !scheduledAt || Number.isNaN(Date.parse(scheduledAt))) {
      return { ok: false, status: 400, error: "title and scheduledAt are required" };
    }
    const customerId = id(input.customerId);
    if (customerId && !(await liveCustomer(tenantId, customerId))) return { ok: false, status: 404, error: "Record not found" };
    const totalAmount = input.totalAmount === undefined ? 0 : money(input.totalAmount);
    if (totalAmount === null) return { ok: false, status: 400, error: "totalAmount must be a dollar amount" };
    return {
      ok: true,
      targetId: null,
      payload: {
        title,
        scheduledAt: new Date(scheduledAt).toISOString(),
        status: "scheduled",
        customerId,
        description: text(input.description, 2000),
        totalAmount,
      },
    };
  }
  if (kind === "job_price") {
    const jobId = recordId ?? id(input.jobId);
    const totalAmount = money(input.totalAmount);
    if (!jobId) return { ok: false, status: 400, error: "recordId is required" };
    if (totalAmount === null) return { ok: false, status: 400, error: "totalAmount must be a dollar amount" };
    const [job] = await db.select({ id: jobsTable.id, title: jobsTable.title, totalAmount: jobsTable.totalAmount }).from(jobsTable)
      .where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId))).limit(1);
    if (!job) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, targetId: job.id, payload: { jobId: job.id, title: job.title, totalAmount, previousAmount: job.totalAmount } };
  }
  if (kind === "invoice" || kind === "estimate") {
    const customerId = id(input.customerId);
    if (!customerId) return { ok: false, status: 400, error: "customerId is required" };
    if (!(await liveCustomer(tenantId, customerId))) return { ok: false, status: 404, error: "Record not found" };
    const total = money(input.total ?? input.amount);
    if (total === null) return { ok: false, status: 400, error: "total is required" };
    const description = text(input.description, 200) ?? (kind === "invoice" ? "Invoice" : "Estimate");
    const notes = text(input.notes, 2000);
    const lineItems = [{ description, quantity: 1, qty: 1, unitPrice: total, total }];
    return {
      ok: true,
      targetId: null,
      payload: { customerId, notes, description, total, subtotal: total, tax: 0, status: "draft", lineItems },
    };
  }
  return { ok: false, status: 400, error: "Unknown draft" };
}

async function promote(tenantId: number, kind: DraftKind, payload: Record<string, unknown>, targetId: number | null): Promise<number> {
  if (kind === "customer") {
    const [created] = await db.insert(customersTable).values({
      tenantId,
      name: String(payload.name),
      email: String(payload.email),
      phone: String(payload.phone),
      company: typeof payload.company === "string" ? payload.company : null,
      notes: typeof payload.notes === "string" ? payload.notes : null,
      billingAddress: typeof payload.billingAddress === "string" ? payload.billingAddress : null,
      billingCity: typeof payload.billingCity === "string" ? payload.billingCity : null,
      billingState: typeof payload.billingState === "string" ? payload.billingState : null,
      billingZip: typeof payload.billingZip === "string" ? payload.billingZip : null,
      physicalAddress: typeof payload.physicalAddress === "string" ? payload.physicalAddress : null,
      physicalCity: typeof payload.physicalCity === "string" ? payload.physicalCity : null,
      physicalState: typeof payload.physicalState === "string" ? payload.physicalState : null,
      physicalZip: typeof payload.physicalZip === "string" ? payload.physicalZip : null,
      customerType: typeof payload.customerType === "string" ? payload.customerType : null,
      recordKind: "customer",
    }).returning({ id: customersTable.id });
    return created.id;
  }
  if (kind === "job") {
    const [created] = await db.insert(jobsTable).values({
      tenantId,
      title: String(payload.title),
      scheduledAt: new Date(String(payload.scheduledAt)),
      status: "scheduled",
      customerId: typeof payload.customerId === "number" ? payload.customerId : null,
      description: typeof payload.description === "string" ? payload.description : null,
      totalAmount: typeof payload.totalAmount === "number" ? payload.totalAmount : 0,
      source: "staff",
    }).returning({ id: jobsTable.id });
    return created.id;
  }
  if (kind === "job_price") {
    const jobId = targetId ?? id(payload.jobId);
    const totalAmount = money(payload.totalAmount);
    if (!jobId || totalAmount === null) throw new Error("Job price draft is incomplete");
    const [updated] = await db.update(jobsTable).set({ totalAmount }).where(and(
      eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId),
    )).returning({ id: jobsTable.id });
    if (!updated) throw new Error("Job not found");
    return updated.id;
  }
  if (kind === "invoice") {
    const customerId = id(payload.customerId);
    const total = money(payload.total) ?? 0;
    if (!customerId) throw new Error("Invoice draft is incomplete");
    const [created] = await db.insert(invoicesTable).values({
      tenantId,
      customerId,
      invoiceNumber: `INV-${randomBytes(6).toString("hex").toUpperCase()}`,
      status: "draft",
      subtotal: total,
      tax: 0,
      total,
      notes: typeof payload.notes === "string" ? payload.notes : null,
      lineItems: Array.isArray(payload.lineItems) ? payload.lineItems : [],
    }).returning({ id: invoicesTable.id });
    return created.id;
  }
  const customerId = id(payload.customerId);
  const total = money(payload.total) ?? 0;
  if (!customerId) throw new Error("Estimate draft is incomplete");
  const [created] = await db.insert(estimatesTable).values({
    tenantId,
    customerId,
    status: "draft",
    subtotal: total,
    tax: 0,
    total,
    notes: typeof payload.notes === "string" ? payload.notes : null,
    lineItems: Array.isArray(payload.lineItems) ? payload.lineItems : [],
  }).returning({ id: estimatesTable.id });
  return created.id;
}

export async function saveDraft(input: {
  tenantId: number;
  employeeId: number;
  kind: DraftKind;
  payload: Record<string, unknown>;
  targetId: number | null;
  reviewerId?: number;
}): Promise<DraftRecord> {
  const autoAdd = await companyAutoAdd(input.tenantId);
  const [created] = await db.insert(aiEmployeeDraftsTable).values({
    tenantId: input.tenantId,
    employeeId: input.employeeId,
    kind: input.kind,
    status: "pending",
    payload: input.payload,
    targetId: input.targetId,
  }).returning();
  if (!autoAdd) return present(created);
  return approveDraft(input.tenantId, created.id, input.reviewerId ?? input.employeeId);
}

export async function approveDraft(tenantId: number, draftId: number, reviewerId: number): Promise<DraftRecord> {
  const [row] = await db.select().from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.id, draftId), eq(aiEmployeeDraftsTable.tenantId, tenantId),
  )).limit(1);
  if (!row) throw Object.assign(new Error("Draft not found"), { status: 404 });
  if (row.status !== "pending") throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
  const liveId = await promote(tenantId, row.kind as DraftKind, (row.payload ?? {}) as Record<string, unknown>, row.targetId);
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    status: "approved", liveId, reviewedAt: new Date(), reviewedByUserId: reviewerId,
  }).where(and(eq(aiEmployeeDraftsTable.id, draftId), eq(aiEmployeeDraftsTable.tenantId, tenantId))).returning();
  return present(updated);
}

export async function updateDraft(
  tenantId: number,
  draftId: number,
  change: Record<string, unknown>,
): Promise<DraftRecord> {
  const [row] = await db.select().from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.id, draftId), eq(aiEmployeeDraftsTable.tenantId, tenantId),
  )).limit(1);
  if (!row) throw Object.assign(new Error("Draft not found"), { status: 404 });
  if (row.status !== "pending") throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
  const kind = row.kind as DraftKind;
  if (!isDraftKind(kind)) throw Object.assign(new Error("Unknown draft"), { status: 400 });
  const current = (row.payload && typeof row.payload === "object" && !Array.isArray(row.payload) ? row.payload : {}) as Record<string, unknown>;
  const built = await buildDraftPayload(tenantId, kind, { ...current, ...change }, row.targetId ?? undefined);
  if (!built.ok) throw Object.assign(new Error(built.error), { status: built.status });
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    payload: built.payload,
    targetId: built.targetId,
  }).where(and(eq(aiEmployeeDraftsTable.id, draftId), eq(aiEmployeeDraftsTable.tenantId, tenantId))).returning();
  return present(updated);
}

export async function rejectDraft(tenantId: number, draftId: number, reviewerId: number): Promise<DraftRecord> {
  const [row] = await db.select().from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.id, draftId), eq(aiEmployeeDraftsTable.tenantId, tenantId),
  )).limit(1);
  if (!row) throw Object.assign(new Error("Draft not found"), { status: 404 });
  if (row.status !== "pending") throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    status: "rejected", reviewedAt: new Date(), reviewedByUserId: reviewerId,
  }).where(and(eq(aiEmployeeDraftsTable.id, draftId), eq(aiEmployeeDraftsTable.tenantId, tenantId))).returning();
  return present(updated);
}

export function createKindFor(area: string, change: Record<string, unknown> | undefined, recordId?: number): DraftKind | null {
  const action = typeof change?.action === "string" ? change.action : "";
  const kind = typeof change?.kind === "string" ? change.kind : "";
  if (area === "customers" && (action === "create" || (!recordId && change?.name))) return "customer";
  if (area === "jobs" && (kind === "job_price" || (recordId && change?.totalAmount !== undefined && action !== "create"))) return "job_price";
  if (area === "jobs" && (action === "create" || (!recordId && change?.title))) return "job";
  if (area === "billing" && (kind === "estimate" || action === "create_estimate")) return "estimate";
  if (area === "billing" && (action === "create" || kind === "invoice" || (!recordId && change?.customerId))) return "invoice";
  return null;
}
