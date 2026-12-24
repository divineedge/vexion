import { and, count, eq } from "drizzle-orm";
import {
  customersTable,
  db,
  equipmentTable,
  internalTasksTable,
  invoicesTable,
  jobsTable,
  servicesTable,
} from "@workspace/db";
import type { AiAreaId } from "./aiEmployeeAccess";
import { buildDraftPayload, createKindFor, saveDraft, type DraftKind } from "./aiEmployeeDrafts";

type WorkResult = { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> } | { ok: false; status: number; error: string };

function label(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120) return null;
  return trimmed;
}

/**
 * Read or prepare one change in a single area. The returned record is a
 * whitelist. commit() is the only write, and it targets the same tenant row.
 */
export async function prepareAiWork(input: {
  tenantId: number;
  employeeId: number;
  area: AiAreaId;
  mode: "view" | "edit";
  recordId?: number;
  change?: Record<string, unknown>;
}): Promise<WorkResult> {
  const recordId = input.recordId;
  if (input.area === "reports") {
    if (input.mode === "edit") return { ok: false, status: 403, error: "Reports can only be viewed" };
    const [row] = await db.select({ n: count() }).from(jobsTable).where(eq(jobsTable.tenantId, input.tenantId));
    return { ok: true, data: { jobCount: Number(row?.n ?? 0) } };
  }
  const createKind = input.mode === "edit" ? createKindFor(input.area, input.change, recordId) : null;
  if (createKind) return draftWork(input.tenantId, input.employeeId, createKind, recordId, input.change);
  if (input.area !== "tasks" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return { ok: false, status: 400, error: "recordId is required" };
  }

  if (input.area === "customers") return customerWork(input.tenantId, recordId!, input.mode, input.change);
  if (input.area === "jobs") return jobWork(input.tenantId, recordId!, input.mode, input.change);
  if (input.area === "equipment") return equipmentWork(input.tenantId, recordId!, input.mode, input.change);
  if (input.area === "services") return serviceWork(input.tenantId, recordId!, input.mode, input.change);
  if (input.area === "tasks") return taskWork(input.tenantId, input.employeeId, recordId, input.mode, input.change);
  return billingWork(input.tenantId, recordId!, input.mode);
}

async function customerWork(tenantId: number, recordId: number, mode: "view" | "edit", change?: Record<string, unknown>): Promise<WorkResult> {
  const [row] = await db.select({
    id: customersTable.id,
    name: customersTable.name,
    customerType: customersTable.customerType,
    company: customersTable.company,
  }).from(customersTable).where(and(eq(customersTable.id, recordId), eq(customersTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const data = { id: row.id, name: row.name, customerType: row.customerType, company: row.company };
  if (mode === "view") return { ok: true, data };
  const company = label(change?.company);
  if (!company) return { ok: false, status: 400, error: "company is required" };
  return {
    ok: true,
    data: { ...data, company },
    commit: async () => {
      const [updated] = await db.update(customersTable).set({ company }).where(and(eq(customersTable.id, recordId), eq(customersTable.tenantId, tenantId))).returning({
        id: customersTable.id, name: customersTable.name, customerType: customersTable.customerType, company: customersTable.company,
      });
      return updated ?? { ...data, company };
    },
  };
}

async function jobWork(tenantId: number, recordId: number, mode: "view" | "edit", change?: Record<string, unknown>): Promise<WorkResult> {
  const [row] = await db.select({
    id: jobsTable.id, title: jobsTable.title, status: jobsTable.status, scheduledAt: jobsTable.scheduledAt,
  }).from(jobsTable).where(and(eq(jobsTable.id, recordId), eq(jobsTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const data = { id: row.id, title: row.title, status: row.status, scheduledAt: row.scheduledAt.toISOString() };
  if (mode === "view") return { ok: true, data };
  const title = label(change?.title);
  if (!title) return { ok: false, status: 400, error: "title is required" };
  return {
    ok: true,
    data: { ...data, title },
    commit: async () => {
      const [updated] = await db.update(jobsTable).set({ title }).where(and(eq(jobsTable.id, recordId), eq(jobsTable.tenantId, tenantId))).returning({
        id: jobsTable.id, title: jobsTable.title, status: jobsTable.status, scheduledAt: jobsTable.scheduledAt,
      });
      return updated ? { id: updated.id, title: updated.title, status: updated.status, scheduledAt: updated.scheduledAt.toISOString() } : { ...data, title };
    },
  };
}

async function equipmentWork(tenantId: number, recordId: number, mode: "view" | "edit", change?: Record<string, unknown>): Promise<WorkResult> {
  const [row] = await db.select({
    id: equipmentTable.id, name: equipmentTable.name, type: equipmentTable.type,
  }).from(equipmentTable).where(and(eq(equipmentTable.id, recordId), eq(equipmentTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const data = { id: row.id, name: row.name, type: row.type };
  if (mode === "view") return { ok: true, data };
  const name = label(change?.name);
  if (!name) return { ok: false, status: 400, error: "name is required" };
  return {
    ok: true,
    data: { ...data, name },
    commit: async () => {
      const [updated] = await db.update(equipmentTable).set({ name }).where(and(eq(equipmentTable.id, recordId), eq(equipmentTable.tenantId, tenantId))).returning({
        id: equipmentTable.id, name: equipmentTable.name, type: equipmentTable.type,
      });
      return updated ?? { ...data, name };
    },
  };
}

async function serviceWork(tenantId: number, recordId: number, mode: "view" | "edit", change?: Record<string, unknown>): Promise<WorkResult> {
  const [row] = await db.select({
    id: servicesTable.id, name: servicesTable.name,
  }).from(servicesTable).where(and(eq(servicesTable.id, recordId), eq(servicesTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const data = { id: row.id, name: row.name };
  if (mode === "view") return { ok: true, data };
  const name = label(change?.name);
  if (!name) return { ok: false, status: 400, error: "name is required" };
  return {
    ok: true,
    data: { ...data, name },
    commit: async () => {
      const [updated] = await db.update(servicesTable).set({ name }).where(and(eq(servicesTable.id, recordId), eq(servicesTable.tenantId, tenantId))).returning({
        id: servicesTable.id, name: servicesTable.name,
      });
      return updated ?? { ...data, name };
    },
  };
}

async function taskWork(tenantId: number, employeeId: number, recordId: number | undefined, mode: "view" | "edit", change?: Record<string, unknown>): Promise<WorkResult> {
  if (mode === "view") {
    if (!Number.isInteger(recordId) || (recordId ?? 0) <= 0) return { ok: false, status: 400, error: "recordId is required" };
    const [row] = await db.select({
      id: internalTasksTable.id, title: internalTasksTable.title, status: internalTasksTable.status,
    }).from(internalTasksTable).where(and(eq(internalTasksTable.id, recordId!), eq(internalTasksTable.tenantId, tenantId))).limit(1);
    if (!row) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, data: row };
  }
  const title = label(change?.title);
  if (!title) return { ok: false, status: 400, error: "title is required" };
  const data = { title, status: "open" };
  return {
    ok: true,
    data,
    commit: async () => {
      const [created] = await db.insert(internalTasksTable).values({
        tenantId, title, createdById: employeeId, status: "open",
      }).returning({ id: internalTasksTable.id, title: internalTasksTable.title, status: internalTasksTable.status });
      return created ?? data;
    },
  };
}

async function draftWork(
  tenantId: number,
  employeeId: number,
  kind: DraftKind,
  recordId: number | undefined,
  change?: Record<string, unknown>,
): Promise<WorkResult> {
  const built = await buildDraftPayload(tenantId, kind, change, recordId);
  if (!built.ok) return built;
  return {
    ok: true,
    data: { draft: true, kind, ...built.payload },
    commit: async () => {
      const saved = await saveDraft({
        tenantId, employeeId, kind, payload: built.payload, targetId: built.targetId,
      });
      return { draft: saved.status === "pending", kind, draftId: saved.id, status: saved.status, liveId: saved.liveId, ...saved.payload };
    },
  };
}

async function billingWork(tenantId: number, recordId: number, mode: "view" | "edit"): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 403, error: "Choose invoice or estimate to create" };
  const [row] = await db.select({
    id: invoicesTable.id, invoiceNumber: invoicesTable.invoiceNumber, status: invoicesTable.status,
  }).from(invoicesTable).where(and(eq(invoicesTable.id, recordId), eq(invoicesTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: row };
}
