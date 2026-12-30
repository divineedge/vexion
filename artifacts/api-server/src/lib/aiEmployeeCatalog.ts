import { and, count, eq, isNotNull, isNull } from "drizzle-orm";
import {
  endBoundSql,
  parseListFilters,
  startBoundSql,
  tenantTimeZone,
  VISIT_LIST_STATUSES,
} from "./aiEmployeeListFilters";
import {
  blueprintsTable,
  callbacksTable,
  communicationsLogTable,
  crewsTable,
  customersTable,
  db,
  divisionsTable,
  followupQueueItemsTable,
  jobFormTemplatesTable,
  jobsTable,
  operatingPrioritiesTable,
  payrollPeriodsTable,
  portalMessagesTable,
  routeTemplatesTable,
  taskBundlesTable,
  timeEntriesTable,
  usersTable,
  visitsTable,
  whiteboardNotesTable,
} from "@workspace/db";
import { crmCanEdit, crmWork, isCrmArea, listCrm, CRM_AREAS } from "./aiEmployeeCrmAreas";
import { listVisitCompletionPhotos } from "./completionPhotos";
import {
  listStaffConversationsForUser,
  listStaffMessageRecipients,
  readStaffRecipientId,
  replyStaffConversation,
  sendDirectStaffMessage,
} from "./staffMessageDelivery";

export const CATALOG_AREAS = [
  "visits",
  "dailyTasks",
  "forms",
  "crews",
  "routes",
  "dispatch",
  "blueprints",
  "timeTracking",
  "efficiency",
  "payroll",
  "waitlist",
  "callbacks",
  "whiteboard",
  "operatingSystem",
  "calls",
  "followUpQueue",
  "portalInbox",
  "staffMessages",
  ...CRM_AREAS,
] as const;

export type CatalogAreaId = (typeof CATALOG_AREAS)[number];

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

export function isCatalogArea(area: string): area is CatalogAreaId {
  return (CATALOG_AREAS as readonly string[]).includes(area);
}

export function catalogCanEdit(_area: CatalogAreaId): boolean {
  return true;
}

export async function listCatalog(tenantId: number, area: CatalogAreaId, options: { reportAmounts?: boolean; employeeId?: number } = {}): Promise<Record<string, unknown>> {
  if (isCrmArea(area)) return listCrm(tenantId, area, options);
  if (area === "visits") {
    const listed = await listVisitRecords(tenantId);
    return listed.ok ? listed.data : { records: [] };
  }
  if (area === "dailyTasks") {
    const records = await db.select({
      id: taskBundlesTable.id, name: taskBundlesTable.name, frequency: taskBundlesTable.frequency,
    }).from(taskBundlesTable).where(eq(taskBundlesTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "forms") {
    const records = await db.select({
      id: jobFormTemplatesTable.id, name: jobFormTemplatesTable.name, required: jobFormTemplatesTable.required,
    }).from(jobFormTemplatesTable).where(eq(jobFormTemplatesTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "crews") {
    const records = await db.select({
      id: crewsTable.id, name: crewsTable.name,
    }).from(crewsTable).where(eq(crewsTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "routes") {
    const records = await db.select({
      id: routeTemplatesTable.id, name: routeTemplatesTable.name, frequency: routeTemplatesTable.frequency,
    }).from(routeTemplatesTable).where(eq(routeTemplatesTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "dispatch") {
    const records = await db.select({
      id: jobsTable.id, title: jobsTable.title, status: jobsTable.status, assigneeId: jobsTable.assigneeId, crewId: jobsTable.crewId,
      totalAmount: jobsTable.totalAmount,
    }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.status, "scheduled"), isNull(jobsTable.archivedAt))).limit(40);
    return { records: records.map((row) => options.reportAmounts === true ? row : { id: row.id, title: row.title, status: row.status, assigneeId: row.assigneeId, crewId: row.crewId }) };
  }
  if (area === "blueprints") {
    const records = await db.select({
      id: blueprintsTable.id, name: blueprintsTable.name, mode: blueprintsTable.mode,
    }).from(blueprintsTable).where(eq(blueprintsTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "timeTracking") {
    const records = await db.select({
      id: timeEntriesTable.id, userId: timeEntriesTable.userId, clockedInAt: timeEntriesTable.clockedInAt,
      clockedOutAt: timeEntriesTable.clockedOutAt, totalMinutes: timeEntriesTable.totalMinutes,
    }).from(timeEntriesTable).where(eq(timeEntriesTable.tenantId, tenantId)).limit(40);
    return {
      records: records.map((row) => ({
        id: row.id,
        userId: row.userId,
        clockedInAt: row.clockedInAt.toISOString(),
        clockedOutAt: row.clockedOutAt ? row.clockedOutAt.toISOString() : null,
        totalMinutes: row.totalMinutes,
      })),
    };
  }
  if (area === "efficiency") {
    const [jobs] = await db.select({ n: count() }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt)));
    const [done] = await db.select({ n: count() }).from(jobsTable).where(and(
      eq(jobsTable.tenantId, tenantId), eq(jobsTable.status, "completed"), isNull(jobsTable.archivedAt),
    ));
    const counts = { jobCount: Number(jobs?.n ?? 0), completedCount: Number(done?.n ?? 0) };
    if (options.reportAmounts !== true) return counts;
    const priced = await db.select({ totalAmount: jobsTable.totalAmount }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt)));
    return { ...counts, jobRevenue: priced.reduce((sum, row) => sum + Number(row.totalAmount ?? 0), 0) };
  }
  if (area === "payroll") {
    const records = await db.select({
      id: payrollPeriodsTable.id, rangeStart: payrollPeriodsTable.rangeStart, rangeEnd: payrollPeriodsTable.rangeEnd,
      snapshot: payrollPeriodsTable.snapshot,
    }).from(payrollPeriodsTable).where(eq(payrollPeriodsTable.tenantId, tenantId)).limit(40);
    return {
      records: records.map((row) => ({
        id: row.id,
        rangeStart: row.rangeStart.toISOString(),
        rangeEnd: row.rangeEnd.toISOString(),
        ...(options.reportAmounts === true ? { snapshot: row.snapshot } : {}),
      })),
    };
  }
  if (area === "waitlist") {
    const records = await db.select({
      id: jobsTable.id, title: jobsTable.title, waitlistDeadline: jobsTable.waitlistDeadline, totalAmount: jobsTable.totalAmount,
    }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.status, "waitlist"), isNull(jobsTable.archivedAt))).limit(40);
    return { records: records.map((row) => options.reportAmounts === true ? row : { id: row.id, title: row.title, waitlistDeadline: row.waitlistDeadline }) };
  }
  if (area === "callbacks") {
    const records = await db.select({
      id: callbacksTable.id, reason: callbacksTable.reason, status: callbacksTable.status, originalJobId: callbacksTable.originalJobId,
    }).from(callbacksTable).where(eq(callbacksTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "whiteboard") {
    const records = await db.select({
      id: whiteboardNotesTable.id, title: whiteboardNotesTable.title, scope: whiteboardNotesTable.scope,
    }).from(whiteboardNotesTable).where(and(eq(whiteboardNotesTable.tenantId, tenantId), isNull(whiteboardNotesTable.archivedAt))).limit(40);
    return { records };
  }
  if (area === "operatingSystem") {
    const records = await db.select({
      id: operatingPrioritiesTable.id, title: operatingPrioritiesTable.title, quarter: operatingPrioritiesTable.quarter, status: operatingPrioritiesTable.status,
    }).from(operatingPrioritiesTable).where(and(eq(operatingPrioritiesTable.tenantId, tenantId), isNull(operatingPrioritiesTable.archivedAt))).limit(40);
    return { records };
  }
  if (area === "calls") {
    const records = await db.select({
      id: communicationsLogTable.id, direction: communicationsLogTable.direction, channel: communicationsLogTable.channel,
      subject: communicationsLogTable.subject, status: communicationsLogTable.status,
    }).from(communicationsLogTable).where(eq(communicationsLogTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "followUpQueue") {
    const records = await db.select({
      id: followupQueueItemsTable.id, reason: followupQueueItemsTable.reason, status: followupQueueItemsTable.status,
      customerId: followupQueueItemsTable.customerId,
    }).from(followupQueueItemsTable).where(eq(followupQueueItemsTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  if (area === "portalInbox") {
    const records = await db.select({
      id: portalMessagesTable.id, customerId: portalMessagesTable.customerId, direction: portalMessagesTable.direction,
      readAt: portalMessagesTable.readAt,
    }).from(portalMessagesTable).where(eq(portalMessagesTable.tenantId, tenantId)).limit(40);
    return { records };
  }
  const employeeId = options.employeeId ?? 0;
  const records = employeeId > 0
    ? await listStaffConversationsForUser(tenantId, employeeId)
    : [];
  const recipients = await listStaffMessageRecipients(tenantId, employeeId);
  return { records, recipients };
}

function visitListStatus(completedAt: Date | null): "completed" | "upcoming" {
  return completedAt ? "completed" : "upcoming";
}

async function listVisitRecords(tenantId: number, change?: Record<string, unknown>): Promise<CatalogResult> {
  const parsed = parseListFilters(change, VISIT_LIST_STATUSES);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  const { status, start, end } = parsed.filters;
  let where = eq(visitsTable.tenantId, tenantId) as ReturnType<typeof eq>;
  if (status === "completed") where = and(where, isNotNull(visitsTable.completedAt)) as typeof where;
  if (status === "upcoming") where = and(where, isNull(visitsTable.completedAt)) as typeof where;
  if (start || end) {
    const zone = await tenantTimeZone(tenantId);
    if (start) where = and(where, startBoundSql(visitsTable.scheduledAt, start, zone)) as typeof where;
    if (end) where = and(where, endBoundSql(visitsTable.scheduledAt, end, zone)) as typeof where;
  }
  const rows = await db.select({
    id: visitsTable.id, purpose: visitsTable.purpose, visitMode: visitsTable.visitMode, customerId: visitsTable.customerId,
    scheduledAt: visitsTable.scheduledAt, completedAt: visitsTable.completedAt,
  }).from(visitsTable).where(where).limit(200);
  return {
    ok: true,
    data: {
      records: rows.map((row) => ({
        id: row.id,
        purpose: row.purpose,
        visitMode: row.visitMode,
        customerId: row.customerId,
        status: visitListStatus(row.completedAt),
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
        completedAt: row.completedAt?.toISOString() ?? null,
      })),
    },
  };
}

async function viewVisit(tenantId: number, recordId: number): Promise<CatalogResult> {
  const [row] = await db.select({
    id: visitsTable.id, purpose: visitsTable.purpose, visitMode: visitsTable.visitMode, customerId: visitsTable.customerId,
    scheduledAt: visitsTable.scheduledAt, completedAt: visitsTable.completedAt,
  }).from(visitsTable).where(and(eq(visitsTable.id, recordId), eq(visitsTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return {
    ok: true,
    data: {
      id: row.id,
      purpose: row.purpose,
      visitMode: row.visitMode,
      customerId: row.customerId,
      status: visitListStatus(row.completedAt),
      scheduledAt: row.scheduledAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      completionPhotos: await listVisitCompletionPhotos(tenantId, recordId),
    },
  };
}

export async function viewCatalog(tenantId: number, area: CatalogAreaId, recordId: number, options: { reportAmounts?: boolean; employeeId?: number } = {}): Promise<CatalogResult> {
  const listed = await listCatalog(tenantId, area, options);
  const records = Array.isArray(listed.records) ? listed.records as Array<Record<string, unknown>> : [];
  const row = records.find((item) => item.id === recordId);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: row };
}

export async function buildCatalogDraft(
  tenantId: number,
  area: CatalogAreaId,
  change: Record<string, unknown> | undefined,
  recordId?: number,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  if (!catalogCanEdit(area)) return { ok: false, status: 403, error: "This area can only be viewed" };
  if (isCrmArea(area)) {
    const { buildCrmDraft } = await import("./aiEmployeeCrmAreas");
    return buildCrmDraft(tenantId, area, change, recordId);
  }
  const input = change ?? {};
  if (recordId && recordId > 0) {
    const viewed = await viewCatalog(tenantId, area, recordId);
    if (!viewed.ok) return viewed;
    if (area === "staffMessages") {
      const body = text(input.body ?? input.name, 2000);
      if (!body) return { ok: false, status: 400, error: "body is required" };
      return { ok: true, targetId: recordId, payload: { area, recordId, conversationId: recordId, body, ...viewed.data } };
    }
    const field = updateField(area, input);
    if (!field) return { ok: false, status: 400, error: `${updateKey(area)} is required` };
    return { ok: true, targetId: recordId, payload: { area, recordId, ...viewed.data, [updateKey(area)]: field } };
  }
  return createPayload(tenantId, area, input);
}

export async function applyCatalogChange(
  tenantId: number,
  employeeId: number,
  payload: Record<string, unknown>,
  targetId: number | null,
): Promise<number> {
  const area = typeof payload.area === "string" && isCatalogArea(payload.area) ? payload.area : null;
  if (!area || !catalogCanEdit(area)) throw new Error("Catalog draft is incomplete");
  if (isCrmArea(area)) {
    const { applyCrmChange } = await import("./aiEmployeeCrmAreas");
    return applyCrmChange(tenantId, payload, targetId);
  }
  if (targetId) {
    if (area === "staffMessages") {
      const body = text(payload.body, 2000);
      if (!body) throw new Error("Staff message draft is incomplete");
      const replied = await replyStaffConversation({ tenantId, senderId: employeeId, conversationId: targetId, body });
      if (!replied.ok) throw new Error(replied.error);
      return replied.messageId;
    }
    const field = text(payload[updateKey(area as CatalogAreaId)], 200);
    if (!field) throw new Error("Catalog draft is incomplete");
    await updateRecord(tenantId, area as CatalogAreaId, targetId, field);
    return targetId;
  }
  return createRecord(tenantId, employeeId, area as CatalogAreaId, payload);
}

export async function catalogWork(input: {
  tenantId: number;
  employeeId: number;
  area: CatalogAreaId;
  mode: "view" | "edit";
  recordId?: number;
  recordKey?: string;
  change?: Record<string, unknown>;
  reportAmounts?: boolean;
}): Promise<CatalogResult> {
  if (isCrmArea(input.area)) {
    return crmWork({
      tenantId: input.tenantId,
      area: input.area,
      mode: input.mode,
      recordId: input.recordId,
      recordKey: input.recordKey,
      change: input.change,
      reportAmounts: input.reportAmounts,
    });
  }
  if (input.mode === "view") {
    if (Number.isInteger(input.recordId) && (input.recordId ?? 0) > 0) {
      if (input.area === "visits") return viewVisit(input.tenantId, input.recordId!);
      return viewCatalog(input.tenantId, input.area, input.recordId!, { reportAmounts: input.reportAmounts });
    }
    if (input.area === "visits") return listVisitRecords(input.tenantId, input.change);
    return { ok: true, data: await listCatalog(input.tenantId, input.area, { reportAmounts: input.reportAmounts, employeeId: input.employeeId }) };
  }
  if (!catalogCanEdit(input.area)) return { ok: false, status: 403, error: "This area can only be viewed" };
  const built = await buildCatalogDraft(input.tenantId, input.area, input.change, input.recordId);
  if (!built.ok) return built;
  return {
    ok: true,
    data: built.payload,
    commit: async () => {
      const liveId = await applyCatalogChange(input.tenantId, input.employeeId, built.payload, built.targetId);
      return { ...built.payload, id: liveId };
    },
  };
}

function updateKey(area: CatalogAreaId): string {
  if (area === "timeTracking") return "totalMinutes";
  if (area === "visits") return "purpose";
  if (area === "callbacks" || area === "followUpQueue") return "reason";
  if (area === "calls" || area === "portalInbox" || area === "staffMessages" || area === "whiteboard") return "body";
  if (area === "dispatch" || area === "waitlist" || area === "operatingSystem") return "title";
  return "name";
}

function updateField(area: CatalogAreaId, input: Record<string, unknown>): string | null {
  if (area === "timeTracking") {
    const minutes = typeof input.totalMinutes === "number" ? input.totalMinutes : Number(input.totalMinutes);
    return Number.isInteger(minutes) && minutes >= 0 ? String(minutes) : null;
  }
  return text(input[updateKey(area)] ?? input.name ?? input.title ?? input.purpose ?? input.reason ?? input.body, 200);
}

async function createPayload(
  tenantId: number,
  area: CatalogAreaId,
  input: Record<string, unknown>,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  if (area === "visits") {
    const purpose = text(input.purpose ?? input.name, 120);
    if (!purpose) return { ok: false, status: 400, error: "purpose is required" };
    return { ok: true, targetId: null, payload: { area, purpose, visitMode: "scheduled" } };
  }
  if (area === "callbacks") {
    const reason = text(input.reason ?? input.name, 200);
    const originalJobId = id(input.originalJobId ?? input.jobId);
    if (!reason || !originalJobId) return { ok: false, status: 400, error: "reason and originalJobId are required" };
    const [job] = await db.select({ id: jobsTable.id }).from(jobsTable).where(and(eq(jobsTable.id, originalJobId), eq(jobsTable.tenantId, tenantId))).limit(1);
    if (!job) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, targetId: null, payload: { area, reason, originalJobId } };
  }
  if (area === "followUpQueue" || area === "portalInbox") {
    const customerId = id(input.customerId);
    const value = text(area === "followUpQueue" ? (input.reason ?? input.name) : (input.body ?? input.name), 200);
    if (!customerId || !value) return { ok: false, status: 400, error: area === "followUpQueue" ? "customerId and reason are required" : "customerId and body are required" };
    const [customer] = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
    )).limit(1);
    if (!customer) return { ok: false, status: 404, error: "Record not found" };
    return {
      ok: true,
      targetId: null,
      payload: area === "followUpQueue"
        ? { area, customerId, reason: value, triggerType: "unanswered_email" }
        : { area, customerId, body: value, direction: "outbound" },
    };
  }
  if (area === "calls") {
    const body = text(input.body ?? input.name, 2000);
    if (!body) return { ok: false, status: 400, error: "body is required" };
    return { ok: true, targetId: null, payload: { area, body, direction: "outbound", channel: "sms", status: "recorded" } };
  }
  if (area === "staffMessages") {
    const body = text(input.body ?? input.name, 2000);
    const threadUserId = readStaffRecipientId(input);
    if (!body || !threadUserId) return { ok: false, status: 400, error: 'Send a staff message with change: {"body":"Hello","threadUserId":12}. List staff first with {"area":"staffMessages","mode":"view"} and use a recipient id from recipients.' };
    const [recipient] = await db.select({ id: usersTable.id, role: usersTable.role }).from(usersTable).where(and(
      eq(usersTable.id, threadUserId), eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true),
    )).limit(1);
    if (!recipient) return { ok: false, status: 404, error: "Staff member not found" };
    return { ok: true, targetId: null, payload: { area, body, threadUserId } };
  }
  if (area === "whiteboard") {
    const title = text(input.title ?? input.name, 120);
    const body = text(input.body, 2000) ?? title;
    if (!title || !body) return { ok: false, status: 400, error: "title is required" };
    return { ok: true, targetId: null, payload: { area, title, body, name: title } };
  }
  if (area === "operatingSystem") {
    const title = text(input.title ?? input.name, 120);
    if (!title) return { ok: false, status: 400, error: "title is required" };
    const quarter = text(input.quarter, 20) ?? currentQuarter();
    return { ok: true, targetId: null, payload: { area, title, quarter } };
  }
  if (area === "waitlist" || area === "dispatch") {
    const title = text(input.title ?? input.name, 120);
    if (!title) return { ok: false, status: 400, error: "title is required" };
    return { ok: true, targetId: null, payload: { area, title, status: area === "waitlist" ? "waitlist" : "scheduled" } };
  }
  if (area === "timeTracking") {
    const userId = id(input.userId);
    if (!userId) return { ok: false, status: 400, error: "userId is required" };
    const [user] = await db.select({ id: usersTable.id }).from(usersTable).where(and(eq(usersTable.id, userId), eq(usersTable.tenantId, tenantId))).limit(1);
    if (!user) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, targetId: null, payload: { area, userId, name: `Clock ${userId}` } };
  }
  if (area === "efficiency" || area === "payroll") {
    const name = text(input.name ?? input.title ?? input.note, 120);
    if (!name) return { ok: false, status: 400, error: "name is required" };
    return { ok: true, targetId: null, payload: { area, name } };
  }
  if (area === "routes") {
    const name = text(input.name ?? input.title, 120);
    if (!name) return { ok: false, status: 400, error: "name is required" };
    let divisionId = id(input.divisionId);
    if (!divisionId) {
      const [division] = await db.select({ id: divisionsTable.id }).from(divisionsTable).where(eq(divisionsTable.tenantId, tenantId)).limit(1);
      divisionId = division?.id ?? null;
    }
    if (!divisionId) return { ok: false, status: 400, error: "divisionId is required" };
    return { ok: true, targetId: null, payload: { area, name, divisionId } };
  }
  const name = text(input.name ?? input.title, 120);
  if (!name) return { ok: false, status: 400, error: "name is required" };
  return { ok: true, targetId: null, payload: { area, name } };
}

async function updateRecord(tenantId: number, area: CatalogAreaId, recordId: number, field: string): Promise<void> {
  if (area === "visits") {
    const [row] = await db.update(visitsTable).set({ purpose: field }).where(and(eq(visitsTable.id, recordId), eq(visitsTable.tenantId, tenantId))).returning({ id: visitsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "dailyTasks") {
    const [row] = await db.update(taskBundlesTable).set({ name: field }).where(and(eq(taskBundlesTable.id, recordId), eq(taskBundlesTable.tenantId, tenantId))).returning({ id: taskBundlesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "forms") {
    const [row] = await db.update(jobFormTemplatesTable).set({ name: field }).where(and(eq(jobFormTemplatesTable.id, recordId), eq(jobFormTemplatesTable.tenantId, tenantId))).returning({ id: jobFormTemplatesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "crews") {
    const [row] = await db.update(crewsTable).set({ name: field }).where(and(eq(crewsTable.id, recordId), eq(crewsTable.tenantId, tenantId))).returning({ id: crewsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "routes") {
    const [row] = await db.update(routeTemplatesTable).set({ name: field }).where(and(eq(routeTemplatesTable.id, recordId), eq(routeTemplatesTable.tenantId, tenantId))).returning({ id: routeTemplatesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "dispatch" || area === "waitlist") {
    const [row] = await db.update(jobsTable).set({ title: field }).where(and(eq(jobsTable.id, recordId), eq(jobsTable.tenantId, tenantId))).returning({ id: jobsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "blueprints") {
    const [row] = await db.update(blueprintsTable).set({ name: field }).where(and(eq(blueprintsTable.id, recordId), eq(blueprintsTable.tenantId, tenantId))).returning({ id: blueprintsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "timeTracking") {
    const minutes = Number(field);
    if (!Number.isInteger(minutes) || minutes < 0) throw new Error("totalMinutes is required");
    const [row] = await db.update(timeEntriesTable).set({ totalMinutes: minutes }).where(and(eq(timeEntriesTable.id, recordId), eq(timeEntriesTable.tenantId, tenantId))).returning({ id: timeEntriesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "efficiency" || area === "payroll") {
    throw new Error("This change stays a draft until an employee applies it in the office app");
  }
  if (area === "callbacks") {
    const [row] = await db.update(callbacksTable).set({ reason: field }).where(and(eq(callbacksTable.id, recordId), eq(callbacksTable.tenantId, tenantId))).returning({ id: callbacksTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "whiteboard") {
    const [row] = await db.update(whiteboardNotesTable).set({ body: field }).where(and(eq(whiteboardNotesTable.id, recordId), eq(whiteboardNotesTable.tenantId, tenantId))).returning({ id: whiteboardNotesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "operatingSystem") {
    const [row] = await db.update(operatingPrioritiesTable).set({ title: field }).where(and(eq(operatingPrioritiesTable.id, recordId), eq(operatingPrioritiesTable.tenantId, tenantId))).returning({ id: operatingPrioritiesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "calls") {
    const [row] = await db.update(communicationsLogTable).set({ body: field }).where(and(eq(communicationsLogTable.id, recordId), eq(communicationsLogTable.tenantId, tenantId))).returning({ id: communicationsLogTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "followUpQueue") {
    const [row] = await db.update(followupQueueItemsTable).set({ reason: field }).where(and(eq(followupQueueItemsTable.id, recordId), eq(followupQueueItemsTable.tenantId, tenantId))).returning({ id: followupQueueItemsTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  if (area === "portalInbox") {
    const [row] = await db.update(portalMessagesTable).set({ body: field }).where(and(eq(portalMessagesTable.id, recordId), eq(portalMessagesTable.tenantId, tenantId))).returning({ id: portalMessagesTable.id });
    if (!row) throw new Error("Record not found");
    return;
  }
  throw new Error("Staff messages are sent as a new message");
}

async function createRecord(tenantId: number, employeeId: number, area: CatalogAreaId, payload: Record<string, unknown>): Promise<number> {
  if (area === "visits") {
    const purpose = text(payload.purpose, 120);
    if (!purpose) throw new Error("Visit draft is incomplete");
    const [created] = await db.insert(visitsTable).values({ tenantId, purpose, visitMode: "scheduled" }).returning({ id: visitsTable.id });
    return created.id;
  }
  if (area === "dailyTasks") {
    const name = text(payload.name, 120);
    if (!name) throw new Error("Daily task draft is incomplete");
    const [created] = await db.insert(taskBundlesTable).values({ tenantId, name }).returning({ id: taskBundlesTable.id });
    return created.id;
  }
  if (area === "forms") {
    const name = text(payload.name, 120);
    if (!name) throw new Error("Form draft is incomplete");
    const [created] = await db.insert(jobFormTemplatesTable).values({ tenantId, name }).returning({ id: jobFormTemplatesTable.id });
    return created.id;
  }
  if (area === "crews") {
    const name = text(payload.name, 120);
    if (!name) throw new Error("Crew draft is incomplete");
    const [created] = await db.insert(crewsTable).values({ tenantId, name }).returning({ id: crewsTable.id });
    return created.id;
  }
  if (area === "routes") {
    const name = text(payload.name, 120);
    const divisionId = id(payload.divisionId);
    if (!name || !divisionId) throw new Error("Route draft is incomplete");
    const [created] = await db.insert(routeTemplatesTable).values({ tenantId, divisionId, name }).returning({ id: routeTemplatesTable.id });
    return created.id;
  }
  if (area === "dispatch" || area === "waitlist") {
    const title = text(payload.title, 120);
    if (!title) throw new Error("Job draft is incomplete");
    const [created] = await db.insert(jobsTable).values({
      tenantId, title, scheduledAt: new Date(), status: area === "waitlist" ? "waitlist" : "scheduled", source: "staff",
    }).returning({ id: jobsTable.id });
    return created.id;
  }
  if (area === "blueprints") {
    const name = text(payload.name, 120);
    if (!name) throw new Error("Blueprint draft is incomplete");
    const [created] = await db.insert(blueprintsTable).values({ tenantId, name }).returning({ id: blueprintsTable.id });
    return created.id;
  }
  if (area === "timeTracking") {
    const userId = id(payload.userId);
    if (!userId) throw new Error("Time tracking draft is incomplete");
    const [created] = await db.insert(timeEntriesTable).values({
      tenantId, userId, clockedInAt: new Date(), totalMinutes: 0,
    }).returning({ id: timeEntriesTable.id });
    return created.id;
  }
  if (area === "efficiency" || area === "payroll") {
    throw new Error("This change stays a draft until an employee applies it in the office app");
  }
  if (area === "callbacks") {
    const reason = text(payload.reason, 200);
    const originalJobId = id(payload.originalJobId);
    if (!reason || !originalJobId) throw new Error("Callback draft is incomplete");
    const [created] = await db.insert(callbacksTable).values({ tenantId, originalJobId, reason, status: "open" }).returning({ id: callbacksTable.id });
    return created.id;
  }
  if (area === "whiteboard") {
    const title = text(payload.title, 120);
    const body = text(payload.body, 2000) ?? title;
    if (!title || !body) throw new Error("Whiteboard draft is incomplete");
    const [created] = await db.insert(whiteboardNotesTable).values({
      tenantId, scope: "company", title, body, createdById: employeeId,
    }).returning({ id: whiteboardNotesTable.id });
    return created.id;
  }
  if (area === "operatingSystem") {
    const title = text(payload.title, 120);
    const quarter = text(payload.quarter, 20) ?? currentQuarter();
    if (!title) throw new Error("Operating system draft is incomplete");
    const [created] = await db.insert(operatingPrioritiesTable).values({
      tenantId, title, quarter, createdById: employeeId,
    }).returning({ id: operatingPrioritiesTable.id });
    return created.id;
  }
  if (area === "calls") {
    const body = text(payload.body, 2000);
    if (!body) throw new Error("Call draft is incomplete");
    const [created] = await db.insert(communicationsLogTable).values({
      tenantId, direction: "outbound", channel: "sms", body, status: "recorded",
    }).returning({ id: communicationsLogTable.id });
    return created.id;
  }
  if (area === "followUpQueue") {
    const reason = text(payload.reason, 200);
    const customerId = id(payload.customerId);
    if (!reason || !customerId) throw new Error("Follow-up draft is incomplete");
    const [created] = await db.insert(followupQueueItemsTable).values({
      tenantId, customerId, triggerType: "unanswered_email", reason, status: "open",
    }).returning({ id: followupQueueItemsTable.id });
    return created.id;
  }
  if (area === "portalInbox") {
    const body = text(payload.body, 2000);
    const customerId = id(payload.customerId);
    if (!body || !customerId) throw new Error("Portal draft is incomplete");
    const [created] = await db.insert(portalMessagesTable).values({
      tenantId, customerId, direction: "outbound", body,
    }).returning({ id: portalMessagesTable.id });
    return created.id;
  }
  const body = text(payload.body, 2000);
  const threadUserId = readStaffRecipientId(payload);
  if (!body || !threadUserId) throw new Error("Staff message draft is incomplete");
  const sent = await sendDirectStaffMessage({ tenantId, senderId: employeeId, recipientId: threadUserId, body });
  if (!sent.ok) throw new Error(sent.error);
  return sent.messageId;
}

function currentQuarter(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
}
