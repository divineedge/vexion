import { and, count, eq, isNull, sql } from "drizzle-orm";
import {
  customersTable,
  db,
  equipmentTable,
  estimatesTable,
  internalTasksTable,
  invoicesTable,
  jobsTable,
  marketingCampaignsTable,
  quoteLinksTable,
  servicesTable,
  broadcastsTable,
  broadcastTemplatesTable,
  communicationTemplatesTable,
  equipmentFuelLogsTable,
  equipmentMaintenanceTable,
} from "@workspace/db";
import { aiEmployeeMay, reportAmountsOn, type AiAreaId } from "./aiEmployeeAccess";
import { catalogWork, isCatalogArea, listCatalog, viewCatalog } from "./aiEmployeeCatalog";
import {
  createDraftInvoiceFromJob,
  listCustomersForBookkeeper,
  listInvoicesForBookkeeper,
  listJobsForBookkeeper,
  listServicesForBookkeeper,
  listStripeLedger,
  presentInvoice,
  presentJob,
} from "./bookkeeperLists";
import { buildDraftPayload, createKindFor, draftWriteKindFor, saveDraft, type DraftKind } from "./aiEmployeeDrafts";
import { applyReviewUpdates, loadCustomerReviews, reviewEditChange } from "./customerReviews";
import { listJobCompletionPhotos } from "./completionPhotos";
import { publicBroadcastPhotos } from "./broadcastPhotos";
import { broadcastRecipientResults, broadcastResultCounts, broadcastResultCountsFor } from "./broadcastResults";
import { readStaffRecipientId, replyStaffConversation, sendDirectStaffMessage } from "./staffMessageDelivery";
import { invoiceIntakeWork } from "./invoiceIntakeAi";
import { propertyMeasurementWork } from "./propertyMeasurementsAi";
import {
  applyCustomerChange,
  customerChangePayload,
  presentAiCustomer,
  readCustomerChange,
} from "./aiCustomerRecord";
import { staffVisibleRecord } from "./staffVisibleRecord";
import { listStaffTable, viewStaffTable } from "./staffVisibleList";
import { wantsArchiveAction } from "./customerArchive";

type WorkResult = { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> } | { ok: false; status: number; error: string };

function label(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120) return null;
  return trimmed;
}

/**
 * Read or prepare one change in a single area. View returns the staff record.
 * commit() is the only write, and it targets the same tenant row.
 */
export async function prepareAiWork(input: {
  tenantId: number;
  employeeId: number;
  area: AiAreaId;
  mode: "view" | "edit";
  recordId?: number;
  recordKey?: string;
  change?: Record<string, unknown>;
  draftOnly?: boolean;
  holdDraft?: boolean;
  grants?: Record<string, boolean>;
}): Promise<WorkResult> {
  let recordId = input.recordId;
  const dollars = reportAmountsOn(input.grants);
  if (input.area === "inventory" && input.mode === "edit") {
    const { inventoryTargetId } = await import("./inventoryCoverageAi");
    recordId = inventoryTargetId(recordId, input.change);
  }
  if (input.area === "reports") {
    return reportWork(input.tenantId, input.mode, dollars, input.change);
  }
  if (input.area === "staffMessages") {
    return staffMessageWork(input);
  }
  if (input.area === "customerReviews") {
    return customerReviewWork(input);
  }
  if (input.area === "callDispatchNotes") {
    const { callDispatchNotesWork } = await import("./callDispatchNotesAi");
    return callDispatchNotesWork({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      mode: input.mode,
      recordId,
      change: input.change,
      draftOnly: input.draftOnly,
      holdDraft: input.holdDraft,
    });
  }
  if (input.area === "propertyMeasurements") {
    return propertyMeasurementWork({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      mode: input.mode,
      recordId,
      change: input.change,
      draftOnly: input.draftOnly,
      holdDraft: input.holdDraft,
    });
  }
  if (input.area === "invoiceIntake") {
    return invoiceIntakeWork({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      mode: input.mode,
      recordId,
      recordKey: input.recordKey,
      change: input.change,
      draftOnly: input.draftOnly,
      holdDraft: input.holdDraft,
      reportAmounts: dollars,
    });
  }
  const change = isCatalogArea(input.area) ? { ...(input.change ?? {}), area: input.area } : input.change;
  if (input.mode === "edit" && wantsArchiveAction(change) && (input.area === "properties" || input.area === "customers")) {
    if (!Number.isInteger(recordId) || (recordId ?? 0) <= 0) return { ok: false, status: 400, error: "recordId is required" };
    const draftKind = input.area === "properties" ? "area_change" : "customer_update";
    return draftWork(input.tenantId, input.employeeId, draftKind, recordId, change, true, input.holdDraft);
  }
  if (input.mode === "edit" && input.draftOnly) {
    const draftKind = draftWriteKindFor(input.area, change, recordId);
    if (!draftKind) return { ok: false, status: 400, error: "Choose a change this area can draft" };
    if (draftKind === "broadcast" && input.area === "campaigns" && !aiEmployeeMay(input.grants, "broadcast", "edit")) {
      return { ok: false, status: 403, error: "This AI employee cannot use Broadcast" };
    }
    const draftChange = input.recordKey && change ? { ...change, recordKey: input.recordKey } : input.recordKey ? { recordKey: input.recordKey } : change;
    const drafted = await draftWork(input.tenantId, input.employeeId, draftKind, recordId, draftChange, true, input.holdDraft);
    if (drafted.ok && (input.area === "inventory" || input.area === "chemicals") && !dollars) {
      const { withoutDollarFields } = await import("./inventoryCoverageAi");
      const commit = drafted.commit;
      return {
        ok: true,
        data: withoutDollarFields(drafted.data),
        commit: commit ? async () => withoutDollarFields(await commit()) : undefined,
      };
    }
    return drafted;
  }
  const createKind = input.mode === "edit" ? createKindFor(input.area, change, recordId) : null;
  if (createKind === "broadcast" && input.area === "campaigns" && !aiEmployeeMay(input.grants, "broadcast", "edit")) {
    return { ok: false, status: 403, error: "This AI employee cannot use Broadcast" };
  }
  if (createKind && input.area !== "inventory" && input.area !== "chemicals") return draftWork(input.tenantId, input.employeeId, createKind, recordId, change, false, input.holdDraft);
  if (input.mode === "edit" && input.area === "pricing") {
    return pricingWrite(input.tenantId, recordId, input.change, dollars);
  }
  const listAreas = new Set(["leads", "estimates", "campaigns", "broadcast", "templates", "quoteLinks", "pricing"]);
  if (input.mode === "view" && listAreas.has(input.area) && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return listWork(input.tenantId, input.area, dollars, input.grants, input.change);
  }
  if (input.mode === "view" && input.area === "customers" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return { ok: true, data: await listCustomersForBookkeeper(input.tenantId, input.change, dollars, input.grants) };
  }
  if (input.mode === "view" && input.area === "services" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return { ok: true, data: await listServicesForBookkeeper(input.tenantId, input.change, dollars) };
  }
  if (input.mode === "view" && input.area === "billing" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    const kind = typeof input.change?.kind === "string" ? input.change.kind : typeof input.change?.list === "string" ? input.change.list : "";
    if (kind === "payments" || kind === "payouts" || kind === "stripe") {
      return { ok: true, data: await listStripeLedger(input.tenantId, dollars, input.change) };
    }
    return listInvoicesForBookkeeper(input.tenantId, dollars, input.change);
  }
  if (isCatalogArea(input.area)) {
    return catalogWork({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      area: input.area,
      mode: input.mode,
      recordId,
      recordKey: input.recordKey,
      change,
      reportAmounts: dollars,
      grants: input.grants,
    });
  }
  if (input.mode === "view" && input.area === "jobs" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return listJobsForBookkeeper(input.tenantId, dollars, input.change);
  }
  if (input.mode === "edit" && input.area === "services") {
    const archived = await archiveOrDeleteWork(input.tenantId, input.area, recordId, input.recordKey, change);
    if (archived) return archived;
  }
  if (input.mode === "edit" && input.area === "services" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return createServiceWork(input.tenantId, change);
  }
  if (input.mode === "edit" && (input.area === "billing" || input.area === "customers")) {
    const blocked = blockedBillingAction(change);
    if (blocked) return blocked;
  }
  if (input.mode === "edit" && input.area === "billing") {
    const fromJob = invoiceFromJobId(recordId, change);
    if (fromJob) return invoiceFromJobWork(input.tenantId, fromJob, dollars);
  }
  if (input.mode === "view" && input.area === "equipment" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return { ok: true, data: await listStaffTable(equipmentTable, input.tenantId, dollars, input.change) };
  }
  if (input.mode === "view" && input.area === "tasks" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return { ok: true, data: await listStaffTable(internalTasksTable, input.tenantId, dollars, input.change) };
  }
  if (input.area !== "tasks" && (!Number.isInteger(recordId) || (recordId ?? 0) <= 0)) {
    return { ok: false, status: 400, error: "recordId is required" };
  }

  if (input.area === "customers") {
    return customerWork(input.tenantId, input.employeeId, recordId!, input.mode, change, dollars, input.grants);
  }
  if (input.area === "leads") {
    return leadWork(input.tenantId, input.employeeId, recordId!, input.mode, change, dollars, input.grants);
  }
  if (input.area === "jobs") return jobWork(input.tenantId, recordId!, input.mode, change, dollars);
  if (input.area === "equipment") return equipmentWork(input.tenantId, recordId!, input.mode, change, dollars);
  if (input.area === "services") return serviceWork(input.tenantId, recordId!, input.mode, change, dollars);
  if (input.area === "pricing") return pricingWork(input.tenantId, recordId!, input.mode, dollars);
  if (input.area === "tasks") return taskWork(input.tenantId, input.employeeId, recordId, input.mode, change);
  if (input.area === "estimates") return estimateWork(input.tenantId, recordId!, input.mode, dollars);
  if (input.area === "campaigns") return campaignWork(input.tenantId, recordId!, input.mode, dollars);
  if (input.area === "broadcast") return broadcastWork(input.tenantId, recordId!, input.mode);
  if (input.area === "templates") return templateWork(input.tenantId, recordId!, input.mode);
  if (input.area === "quoteLinks") return quoteLinkWork(input.tenantId, recordId!, input.mode, dollars);
  return billingWork(input.tenantId, recordId!, input.mode, dollars);
}

async function reportWork(
  tenantId: number,
  mode: "view" | "edit",
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<WorkResult> {
  const [jobs] = await db.select({ n: count() }).from(jobsTable).where(eq(jobsTable.tenantId, tenantId));
  const [done] = await db.select({ n: count() }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.status, "completed")));
  const [invoices] = await db.select({ n: count() }).from(invoicesTable).where(eq(invoicesTable.tenantId, tenantId));
  const invoiceCount = Number(invoices?.n ?? 0);
  const data: Record<string, unknown> = {
    jobCount: Number(jobs?.n ?? 0),
    completedCount: Number(done?.n ?? 0),
    invoiceCount,
  };
  if (dollars) {
    const priced = await db.select({
      jobRevenue: jobsTable.totalAmount,
    }).from(jobsTable).where(eq(jobsTable.tenantId, tenantId));
    const billed = await db.select({
      total: invoicesTable.total,
      status: invoicesTable.status,
    }).from(invoicesTable).where(eq(invoicesTable.tenantId, tenantId));
    data.jobRevenue = priced.reduce((sum, row) => sum + Number(row.jobRevenue ?? 0), 0);
    data.invoiceTotal = billed.reduce((sum, row) => sum + Number(row.total ?? 0), 0);
    data.paidTotal = billed.filter((row) => row.status === "paid").reduce((sum, row) => sum + Number(row.total ?? 0), 0);
  }
  if (mode === "view") return { ok: true, data };
  const title = typeof change?.title === "string" && change.title.trim() ? change.title.trim().slice(0, 120) : "Generated report";
  return { ok: true, data: { generated: true, title, ...data } };
}

function presentBroadcast(row: {
  id: number;
  channel: string;
  subject: string | null;
  body: string;
  status: string;
  purpose: string;
  audience: string;
}) {
  return {
    id: row.id,
    name: row.subject?.trim() || (row.channel === "sms" ? "Text campaign" : "Email campaign"),
    channel: row.channel,
    subject: row.subject,
    body: row.body,
    status: row.status,
    purpose: row.purpose,
    audience: row.audience,
  };
}

async function listBroadcasts(tenantId: number) {
  const rows = await db.select().from(broadcastsTable).where(eq(broadcastsTable.tenantId, tenantId));
  const counts = await broadcastResultCountsFor(tenantId, rows.map((row) => row.id));
  return rows.map((row) => ({
    ...staffVisibleRecord(row as unknown as Record<string, unknown>, true),
    ...presentBroadcast(row),
    photos: publicBroadcastPhotos(row.photos),
    ...(counts.get(row.id) ?? { openedCount: 0, clickedCount: 0, repliedCount: 0, unsubscribedCount: 0 }),
  }));
}

async function listWork(tenantId: number, area: AiAreaId, dollars: boolean, grants?: Record<string, boolean>, change?: Record<string, unknown>): Promise<WorkResult> {
  if (area === "leads") {
    const rows = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.tenantId, tenantId), eq(customersTable.recordKind, "lead"), isNull(customersTable.archivedAt),
    ));
    const leads = [];
    for (const row of rows) {
      const presented = await presentAiCustomer(tenantId, row.id, { grants, dollars, related: false, recordKind: "lead" });
      if (presented) leads.push(presented);
    }
    return { ok: true, data: { leads, records: leads, total: leads.length } };
  }
  if (area === "estimates") {
    const rows = await db.select().from(estimatesTable).where(and(eq(estimatesTable.tenantId, tenantId), isNull(estimatesTable.archivedAt)));
    const estimates = rows.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
    return { ok: true, data: { estimates, records: estimates, total: estimates.length } };
  }
  if (area === "campaigns") {
    const rows = await db.select().from(marketingCampaignsTable).where(eq(marketingCampaignsTable.tenantId, tenantId));
    const campaigns = rows.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
    const data: Record<string, unknown> = { campaigns, records: campaigns, total: campaigns.length };
    if (aiEmployeeMay(grants, "broadcast", "view")) data.broadcasts = await listBroadcasts(tenantId);
    return { ok: true, data };
  }
  if (area === "broadcast") {
    return { ok: true, data: { broadcasts: await listBroadcasts(tenantId) } };
  }
  if (area === "templates") {
    const broadcastTemplates = await db.select().from(broadcastTemplatesTable).where(eq(broadcastTemplatesTable.tenantId, tenantId));
    const communicationTemplates = await db.select().from(communicationTemplatesTable).where(eq(communicationTemplatesTable.tenantId, tenantId));
    return {
      ok: true,
      data: {
        broadcastTemplates: broadcastTemplates.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars)),
        communicationTemplates: communicationTemplates.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars)),
      },
    };
  }
  if (area === "quoteLinks") {
    const rows = await db.select().from(quoteLinksTable).where(eq(quoteLinksTable.tenantId, tenantId));
    const quoteLinks = rows.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
    return { ok: true, data: { quoteLinks, records: quoteLinks, total: quoteLinks.length } };
  }
  const listed = await listServicesForBookkeeper(tenantId, change, dollars);
  const prices = Array.isArray(listed.records) ? listed.records as Array<Record<string, unknown>> : [];
  return { ok: true, data: { ...listed, prices } };
}

async function leadWork(
  tenantId: number,
  employeeId: number,
  recordId: number,
  mode: "view" | "edit",
  change: Record<string, unknown> | undefined,
  dollars: boolean,
  grants?: Record<string, boolean>,
): Promise<WorkResult> {
  const data = await presentAiCustomer(tenantId, recordId, { grants, dollars, related: true, recordKind: "lead" });
  if (!data) return { ok: false, status: 404, error: "Record not found" };
  if (mode === "view") return { ok: true, data };
  const picked = await readCustomerChange(tenantId, recordId, change);
  if (!picked.ok) return picked;
  return {
    ok: true,
    data: { ...data, ...customerChangePayload(recordId, picked.change) },
    commit: async () => {
      await applyCustomerChange(tenantId, recordId, employeeId, picked.change);
      const next = await presentAiCustomer(tenantId, recordId, { grants, dollars, related: true, recordKind: "lead" });
      return next ?? data;
    },
  };
}

async function pricingWork(tenantId: number, recordId: number, mode: "view" | "edit", dollars: boolean): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 400, error: "basePrice is required" };
  const row = await viewStaffTable(servicesTable, tenantId, recordId, dollars);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: row };
}

async function estimateWork(tenantId: number, recordId: number, mode: "view" | "edit", dollars: boolean): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 403, error: "Choose estimate to create" };
  const row = await viewStaffTable(estimatesTable, tenantId, recordId, dollars);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: row };
}

async function campaignWork(tenantId: number, recordId: number, mode: "view" | "edit", dollars = false): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 400, error: "Choose create to add a campaign" };
  const row = await viewStaffTable(marketingCampaignsTable, tenantId, recordId, dollars);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: row };
}

async function broadcastWork(tenantId: number, recordId: number, mode: "view" | "edit"): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 400, error: "Choose create to add a broadcast" };
  const [broadcast] = await db.select().from(broadcastsTable).where(and(eq(broadcastsTable.id, recordId), eq(broadcastsTable.tenantId, tenantId))).limit(1);
  if (!broadcast) return { ok: false, status: 404, error: "Record not found" };
  const counts = await broadcastResultCounts(tenantId, recordId);
  return {
    ok: true,
    data: {
      ...staffVisibleRecord(broadcast as unknown as Record<string, unknown>, true),
      ...presentBroadcast(broadcast),
      photos: publicBroadcastPhotos(broadcast.photos),
      ...counts,
      recipients: await broadcastRecipientResults(tenantId, recordId),
    },
  };
}

async function templateWork(tenantId: number, recordId: number, mode: "view" | "edit"): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 400, error: "Choose create to add a template" };
  const broadcast = await viewStaffTable(broadcastTemplatesTable, tenantId, recordId, true);
  if (broadcast) return { ok: true, data: { ...broadcast, templateKind: "broadcast" } };
  const communication = await viewStaffTable(communicationTemplatesTable, tenantId, recordId, true);
  if (!communication) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: { ...communication, templateKind: "communication" } };
}

async function quoteLinkWork(tenantId: number, recordId: number, mode: "view" | "edit", dollars = false): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 400, error: "Choose create to add a quote link" };
  const row = await viewStaffTable(quoteLinksTable, tenantId, recordId, dollars);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: row };
}

async function customerReviewWork(input: {
  tenantId: number;
  employeeId: number;
  mode: "view" | "edit";
  recordId?: number;
  change?: Record<string, unknown>;
  draftOnly?: boolean;
  holdDraft?: boolean;
}): Promise<WorkResult> {
  if (!Number.isInteger(input.recordId) || (input.recordId ?? 0) <= 0) {
    return { ok: false, status: 400, error: "recordId is required" };
  }
  const recordId = input.recordId!;
  const [row] = await db.select().from(customersTable).where(and(
    eq(customersTable.id, recordId),
    eq(customersTable.tenantId, input.tenantId),
  )).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const reviews = await loadCustomerReviews(input.tenantId, recordId);
  const data = { id: row.id, ...(reviews ?? {}) };
  if (input.mode === "view") return { ok: true, data };
  const picked = reviewEditChange(input.change);
  if (!picked.ok) return { ok: false, status: 400, error: picked.error };
  const applied = applyReviewUpdates(picked.change, row);
  if (!applied.ok) return { ok: false, status: 400, error: applied.error };
  if (input.draftOnly) {
    return draftWork(input.tenantId, input.employeeId, "customer_review_update", recordId, picked.change, true, input.holdDraft);
  }
  return {
    ok: true,
    data: { ...data, ...picked.change },
    commit: async () => {
      const [updated] = await db.update(customersTable).set(applied.updates).where(and(
        eq(customersTable.id, recordId),
        eq(customersTable.tenantId, input.tenantId),
      )).returning({ id: customersTable.id });
      if (!updated) throw Object.assign(new Error("Record not found"), { status: 404 });
      const nextReviews = await loadCustomerReviews(input.tenantId, recordId);
      return { id: recordId, ...(nextReviews ?? {}) };
    },
  };
}

async function customerWork(
  tenantId: number,
  employeeId: number,
  recordId: number,
  mode: "view" | "edit",
  change: Record<string, unknown> | undefined,
  dollars: boolean,
  grants?: Record<string, boolean>,
): Promise<WorkResult> {
  const data = await presentAiCustomer(tenantId, recordId, { grants, dollars, related: true, recordKind: "customer" });
  if (!data) return { ok: false, status: 404, error: "Record not found" };
  if (mode === "view") return { ok: true, data };
  const picked = await readCustomerChange(tenantId, recordId, change);
  if (!picked.ok) return picked;
  return {
    ok: true,
    data: { ...data, ...customerChangePayload(recordId, picked.change) },
    commit: async () => {
      await applyCustomerChange(tenantId, recordId, employeeId, picked.change);
      const next = await presentAiCustomer(tenantId, recordId, { grants, dollars, related: true, recordKind: "customer" });
      return next ?? data;
    },
  };
}

async function jobWork(tenantId: number, recordId: number, mode: "view" | "edit", change?: Record<string, unknown>, dollars = false): Promise<WorkResult> {
  const [row] = await db.select().from(jobsTable).where(and(eq(jobsTable.id, recordId), eq(jobsTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const completionPhotos = await listJobCompletionPhotos(tenantId, recordId);
  const data = { ...presentJob(row, dollars), completionPhotos };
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

async function equipmentWork(tenantId: number, recordId: number, mode: "view" | "edit", change?: Record<string, unknown>, dollars = false): Promise<WorkResult> {
  const [row] = await db.select().from(equipmentTable).where(and(eq(equipmentTable.id, recordId), eq(equipmentTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const maintenance = await db.select().from(equipmentMaintenanceTable).where(and(
    eq(equipmentMaintenanceTable.tenantId, tenantId), eq(equipmentMaintenanceTable.equipmentId, recordId),
  ));
  const fuel = await db.select().from(equipmentFuelLogsTable).where(and(
    eq(equipmentFuelLogsTable.tenantId, tenantId), eq(equipmentFuelLogsTable.equipmentId, recordId),
  ));
  const data = {
    ...staffVisibleRecord(row as unknown as Record<string, unknown>, dollars),
    maintenance: maintenance.map((item) => staffVisibleRecord(item as unknown as Record<string, unknown>, dollars)),
    fuelLogs: fuel.map((item) => staffVisibleRecord(item as unknown as Record<string, unknown>, dollars)),
  };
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

async function serviceWork(tenantId: number, recordId: number, mode: "view" | "edit", change?: Record<string, unknown>, dollars = false): Promise<WorkResult> {
  const [row] = await db.select().from(servicesTable).where(and(eq(servicesTable.id, recordId), eq(servicesTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const data = staffVisibleRecord({
    ...(row as unknown as Record<string, unknown>),
    parentCategory: row.category,
    active: row.isActive,
  }, dollars);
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
    if (!Number.isInteger(recordId) || (recordId ?? 0) <= 0) {
      return { ok: true, data: await listStaffTable(internalTasksTable, tenantId, true) };
    }
    const row = await viewStaffTable(internalTasksTable, tenantId, recordId!, true);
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

async function staffMessageWork(input: {
  tenantId: number;
  employeeId: number;
  mode: "view" | "edit";
  recordId?: number;
  change?: Record<string, unknown>;
  draftOnly?: boolean;
  holdDraft?: boolean;
}): Promise<WorkResult> {
  if (input.mode === "view") {
    if (Number.isInteger(input.recordId) && (input.recordId ?? 0) > 0) {
      return viewCatalog(input.tenantId, "staffMessages", input.recordId!, { employeeId: input.employeeId });
    }
    return { ok: true, data: await listCatalog(input.tenantId, "staffMessages", { employeeId: input.employeeId }) };
  }
  const change: Record<string, unknown> = { ...(input.change ?? {}), area: "staffMessages" };
  if (input.draftOnly) {
    return draftWork(input.tenantId, input.employeeId, "area_change", input.recordId, change, true, input.holdDraft);
  }
  const body = typeof change.body === "string" ? change.body.trim() : (typeof change.name === "string" ? change.name.trim() : "");
  const conversationId = Number.isInteger(input.recordId) && (input.recordId ?? 0) > 0 ? input.recordId : undefined;
  const recipientId = readStaffRecipientId(change);
  if (!body || (!conversationId && !recipientId)) {
    return {
      ok: false,
      status: 400,
      error: 'Send a staff message with change: {"body":"Hello","threadUserId":12}. List staff first with {"area":"staffMessages","mode":"view"} and use a recipient id from recipients.',
    };
  }
  return {
    ok: true,
    data: { area: "staffMessages", body, threadUserId: recipientId, conversationId: conversationId ?? null },
    commit: async () => {
      const sent = conversationId
        ? await replyStaffConversation({ tenantId: input.tenantId, senderId: input.employeeId, conversationId, body })
        : await sendDirectStaffMessage({ tenantId: input.tenantId, senderId: input.employeeId, recipientId: recipientId!, body });
      if (!sent.ok) throw Object.assign(new Error(sent.error), { status: sent.status });
      return { area: "staffMessages", id: sent.messageId, conversationId: sent.conversationId, body, sent: true };
    },
  };
}

async function draftWork(
  tenantId: number,
  employeeId: number,
  kind: DraftKind,
  recordId: number | undefined,
  change?: Record<string, unknown>,
  forcePending = false,
  holdDraft = false,
): Promise<WorkResult> {
  const built = await buildDraftPayload(tenantId, kind, change, recordId);
  if (!built.ok) return built;
  if (holdDraft) {
    return {
      ok: true,
      data: { draft: true, kind, targetId: built.targetId, payload: built.payload, ...built.payload },
    };
  }
  return {
    ok: true,
    data: { draft: true, kind, ...built.payload },
    commit: async () => {
      const saved = await saveDraft({
        tenantId, employeeId, kind, payload: built.payload, targetId: built.targetId,
        forcePending: forcePending || kind === "broadcast" || kind === "message_template",
      });
      return { ...saved.payload, draft: saved.status === "pending", kind, draftId: saved.id, status: saved.status, liveId: saved.liveId };
    },
  };
}

async function billingWork(tenantId: number, recordId: number, mode: "view" | "edit", dollars: boolean): Promise<WorkResult> {
  if (mode === "edit") return { ok: false, status: 403, error: "Choose invoice to create" };
  const [row] = await db.select({
    invoice: invoicesTable, customerName: customersTable.name,
  }).from(invoicesTable)
    .leftJoin(customersTable, eq(invoicesTable.customerId, customersTable.id))
    .where(and(eq(invoicesTable.id, recordId), eq(invoicesTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return { ok: true, data: presentInvoice(row.invoice, dollars, row.customerName) };
}

function blockedBillingAction(change?: Record<string, unknown>): WorkResult | null {
  const action = typeof change?.action === "string" ? change.action : typeof change?.kind === "string" ? change.kind : "";
  if (["send", "send_invoice", "charge", "charge_card", "refund", "charge_autopay"].includes(action)) {
    return { ok: false, status: 403, error: "Sending invoices, charging cards, and refunds stay with office staff" };
  }
  return null;
}

function invoiceFromJobId(recordId: number | undefined, change?: Record<string, unknown>): number | null {
  const action = typeof change?.action === "string" ? change.action : "";
  const kind = typeof change?.kind === "string" ? change.kind : "";
  const jobId = Number(change?.jobId ?? (action === "invoice_from_job" || kind === "invoice_from_job" ? recordId : NaN));
  if ((action === "invoice_from_job" || kind === "invoice_from_job" || change?.jobId !== undefined) && Number.isInteger(jobId) && jobId > 0) {
    return jobId;
  }
  return null;
}

async function invoiceFromJobWork(tenantId: number, jobId: number, dollars: boolean): Promise<WorkResult> {
  const created = await createDraftInvoiceFromJob(tenantId, jobId);
  if (!created.ok) return created;
  return { ok: true, data: presentInvoice(created.invoice, dollars) };
}

async function createServiceWork(tenantId: number, change?: Record<string, unknown>): Promise<WorkResult> {
  const name = label(change?.name);
  if (!name) return { ok: false, status: 400, error: "name is required" };
  const priceRaw = change?.basePrice ?? change?.price;
  const blank = priceRaw === undefined || priceRaw === null || priceRaw === "";
  const basePrice = blank ? 0 : Number(priceRaw);
  if (!blank && (!Number.isFinite(basePrice) || basePrice < 0)) return { ok: false, status: 400, error: "basePrice must be a dollar amount" };
  const description = typeof change?.description === "string" ? change.description.trim() || null : null;
  const category = typeof change?.category === "string" ? change.category.trim() || typeof change?.parentCategory === "string" ? String(change.parentCategory).trim() || null : null : typeof change?.parentCategory === "string" ? change.parentCategory.trim() || null : null;
  return {
    ok: true,
    data: { name, description, category, basePrice },
    commit: async () => {
      const [created] = await db.insert(servicesTable).values({
        tenantId, name, description, category, basePrice,
      }).returning({ id: servicesTable.id, name: servicesTable.name, category: servicesTable.category, description: servicesTable.description, isActive: servicesTable.isActive });
      return {
        id: created.id, name: created.name, parentCategory: created.category, description: created.description, active: created.isActive,
      };
    },
  };
}

async function pricingWrite(tenantId: number, recordId: number | undefined, change: Record<string, unknown> | undefined, dollars: boolean): Promise<WorkResult> {
  if (!Number.isInteger(recordId) || (recordId ?? 0) <= 0) return { ok: false, status: 400, error: "recordId is required" };
  const priceRaw = change?.basePrice ?? change?.price;
  const blank = priceRaw === undefined || priceRaw === null || priceRaw === "";
  const basePrice = blank ? 0 : Number(priceRaw);
  if (!blank && (!Number.isFinite(basePrice) || basePrice < 0)) return { ok: false, status: 400, error: "basePrice must be a dollar amount" };
  const [row] = await db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable)
    .where(and(eq(servicesTable.id, recordId!), eq(servicesTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return {
    ok: true,
    data: { id: row.id, name: row.name, ...(dollars ? { basePrice } : {}) },
    commit: async () => {
      const [updated] = await db.update(servicesTable).set({ basePrice }).where(and(
        eq(servicesTable.id, recordId!), eq(servicesTable.tenantId, tenantId),
      )).returning({ id: servicesTable.id, name: servicesTable.name, basePrice: servicesTable.basePrice });
      return dollars ? updated : { id: updated.id, name: updated.name };
    },
  };
}

async function archiveOrDeleteWork(
  tenantId: number,
  area: string,
  recordId: number | undefined,
  recordKey: string | undefined,
  change?: Record<string, unknown>,
): Promise<WorkResult | null> {
  const action = typeof change?.action === "string" ? change.action : "";
  if (action !== "delete" && action !== "archive") return null;
  if (area === "services") {
    if (!Number.isInteger(recordId) || (recordId ?? 0) <= 0) return { ok: false, status: 400, error: "recordId is required" };
    const [row] = await db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable)
      .where(and(eq(servicesTable.id, recordId!), eq(servicesTable.tenantId, tenantId))).limit(1);
    if (!row) return { ok: false, status: 404, error: "Record not found" };
    return {
      ok: true,
      data: { id: row.id, name: row.name, archived: true, active: false },
      commit: async () => {
        const [updated] = await db.update(servicesTable).set({ isActive: false }).where(and(
          eq(servicesTable.id, recordId!), eq(servicesTable.tenantId, tenantId),
        )).returning({ id: servicesTable.id, name: servicesTable.name });
        return { id: updated.id, name: updated.name, archived: true, active: false };
      },
    };
  }
  if (area === "invoiceIntake") {
    const key = recordKey ?? (recordId ? String(recordId) : "");
    if (!key) return { ok: false, status: 400, error: "recordId is required" };
    return {
      ok: true,
      data: { id: key, archived: true },
      commit: async () => {
        const updated = await db.execute(sql`
          UPDATE vendor_invoice_records SET archived_at = now()
          WHERE id = ${key}::uuid AND company_id = ${tenantId} AND archived_at IS NULL
          RETURNING id
        `);
        if (!updated.rows[0]) throw Object.assign(new Error("Record not found"), { status: 404 });
        return { id: key, archived: true };
      },
    };
  }
  return null;
}
