import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  activityLogTable,
  aiEmployeeDraftsTable,
  aiEmployeeSettingsTable,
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
} from "@workspace/db";
import { applyCatalogChange, buildCatalogDraft, isCatalogArea } from "./aiEmployeeCatalog";
import { archiveCustomerRecord, wantsArchiveAction } from "./customerArchive";
import { storedPhone, storedPhoneOrNull } from "@workspace/phone-format";
import { applyReviewUpdates, reviewEditChange } from "./customerReviews";
import {
  applyCustomerChange,
  customerChangeFromPayload,
  customerChangePayload,
  readCustomerChange,
} from "./aiCustomerRecord";
import { applyPropertyMeasurementDraft, propertyMeasurementWork } from "./propertyMeasurementsAi";
import { parseOutreachAudience, readOutreachAudience } from "./outreachAccess";
import { storeBroadcastPhotos } from "./broadcastPhotos";
import { logger } from "./logger";
import { carryUnknownDraftFields, type DraftReview } from "./aiDraftReview";
import { enrichDraftForReview, snapshotLiveRecord } from "./aiDraftLiveReview";

export const EMPLOYEE_DRAFT_STATUSES = ["pending", "approved", "rejected", "withdrawn"] as const;
export type EmployeeDraftStatus = (typeof EMPLOYEE_DRAFT_STATUSES)[number];

export const DRAFT_KINDS = [
  "customer",
  "customer_update",
  "lead_update",
  "customer_review_update",
  "call_dispatch_note",
  "property_measurement",
  "lead",
  "job",
  "job_update",
  "job_price",
  "invoice",
  "estimate",
  "equipment_update",
  "service_update",
  "service_create",
  "invoice_from_job",
  "pricing_update",
  "campaign",
  "broadcast",
  "message_template",
  "quote_link",
  "task",
  "area_change",
  "bulk",
] as const;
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
  review?: DraftReview;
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
  return Promise.all(rows.map((row) => enrichDraftForReview(tenantId, present(row))));
}

export function isEmployeeDraftStatus(value: string): value is EmployeeDraftStatus {
  return (EMPLOYEE_DRAFT_STATUSES as readonly string[]).includes(value);
}

/** Own drafts only. Status may be pending, approved, rejected, or withdrawn. */
export async function listEmployeeDrafts(
  tenantId: number,
  employeeId: number,
  status?: string,
): Promise<DraftRecord[]> {
  if (status !== undefined && status !== "" && !isEmployeeDraftStatus(status)) {
    throw Object.assign(new Error("Choose pending, approved, rejected, or withdrawn"), { status: 400 });
  }
  const rows = await db.select().from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.employeeId, employeeId),
    ...(status ? [eq(aiEmployeeDraftsTable.status, status)] : []),
  )).orderBy(desc(aiEmployeeDraftsTable.createdAt));
  return Promise.all(rows.map((row) => enrichDraftForReview(tenantId, present(row))));
}

export async function getEmployeeDraft(tenantId: number, employeeId: number, draftId: number): Promise<DraftRecord> {
  const [row] = await db.select().from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.employeeId, employeeId),
  )).limit(1);
  if (!row) throw Object.assign(new Error("Draft not found"), { status: 404 });
  return enrichDraftForReview(tenantId, present(row));
}

async function missingOrReviewed(tenantId: number, draftId: number, employeeId?: number): Promise<never> {
  const [row] = await db.select({
    id: aiEmployeeDraftsTable.id,
    employeeId: aiEmployeeDraftsTable.employeeId,
    status: aiEmployeeDraftsTable.status,
  }).from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
  )).limit(1);
  if (!row || (employeeId !== undefined && row.employeeId !== employeeId)) {
    throw Object.assign(new Error("Draft not found"), { status: 404 });
  }
  throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
}

/**
 * Withdraw one pending draft owned by this employee.
 * The live record is never written. Approval that already claimed the draft wins.
 */
export async function withdrawEmployeeDraft(tenantId: number, employeeId: number, draftId: number): Promise<DraftRecord> {
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    status: "withdrawn",
    reviewedAt: new Date(),
    reviewedByUserId: employeeId,
  }).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.employeeId, employeeId),
    eq(aiEmployeeDraftsTable.status, "pending"),
  )).returning();
  if (!updated) await missingOrReviewed(tenantId, draftId, employeeId);
  await db.insert(activityLogTable).values({
    tenantId,
    userId: employeeId,
    type: "ai_draft_withdrawn",
    message: `AI employee withdrew pending draft ${draftId}`,
    entityId: draftId,
  });
  logger.info({ tenantId, employeeId, draftId, status: "withdrawn" }, "ai employee draft withdrawn");
  return present(updated);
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
  if (kind === "customer" || kind === "lead") {
    const name = text(input.name, 120);
    const email = text(input.email, 200);
    const phone = storedPhone(text(input.phone, 40) ?? "");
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
        secondaryPhone: storedPhoneOrNull(text(input.secondaryPhone, 40)),
        referralSource: text(input.referralSource, 80),
        tags: Array.isArray(input.tags) ? input.tags.filter((tag) => typeof tag === "string") : undefined,
        recordKind: kind === "lead" ? "lead" : "customer",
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
  if (kind === "property_measurement") {
    const propertyId = recordId ?? id(input.propertyId);
    if (!propertyId) return { ok: false, status: 400, error: "recordId is required" };
    const built = await propertyMeasurementWork({
      tenantId,
      employeeId: 0,
      mode: "edit",
      recordId: propertyId,
      change: input,
      draftOnly: true,
      holdDraft: true,
    });
    if (!built.ok) return built;
    const payload = built.data.payload && typeof built.data.payload === "object" && !Array.isArray(built.data.payload)
      ? built.data.payload as Record<string, unknown>
      : built.data;
    return { ok: true, targetId: propertyId, payload };
  }
  if (kind === "call_dispatch_note") {
    const { readCallDispatchNoteChange } = await import("./callDispatchNotes");
    const parsed = readCallDispatchNoteChange(input);
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
    return {
      ok: true,
      targetId: parsed.propertyId ?? parsed.customerId,
      payload: {
        kind: parsed.kind,
        body: parsed.body,
        customerId: parsed.customerId,
        propertyId: parsed.propertyId,
      },
    };
  }
  if (kind === "customer_review_update") {
    const customerId = recordId ?? id(input.customerId);
    if (!customerId) return { ok: false, status: 400, error: "recordId is required" };
    const picked = reviewEditChange(input);
    if (!picked.ok) return { ok: false, status: 400, error: picked.error };
    const [customer] = await db.select().from(customersTable).where(and(
      eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
    )).limit(1);
    if (!customer) return { ok: false, status: 404, error: "Record not found" };
    const applied = applyReviewUpdates(picked.change, customer);
    if (!applied.ok) return { ok: false, status: 400, error: applied.error };
    return {
      ok: true,
      targetId: customer.id,
      payload: { customerId: customer.id, ...picked.change },
    };
  }
  if (kind === "customer_update" || kind === "lead_update") {
    const customerId = recordId ?? id(input.customerId);
    if (!customerId) return { ok: false, status: 400, error: "recordId is required" };
    if (wantsArchiveAction(input)) {
      const [customer] = await db.select({
        id: customersTable.id, name: customersTable.name, company: customersTable.company, recordKind: customersTable.recordKind,
      }).from(customersTable).where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId))).limit(1);
      const expectedKind = kind === "lead_update" ? "lead" : "customer";
      if (!customer || customer.recordKind !== expectedKind) return { ok: false, status: 404, error: "Record not found" };
      return {
        ok: true,
        targetId: customer.id,
        payload: {
          customerId: customer.id,
          action: typeof input.action === "string" ? input.action : "delete",
          archived: true,
          name: customer.name,
          previousCompany: customer.company,
        },
      };
    }
    const picked = await readCustomerChange(tenantId, customerId, input);
    if (!picked.ok) return picked;
    const [customer] = await db.select({
      id: customersTable.id, name: customersTable.name, company: customersTable.company, recordKind: customersTable.recordKind,
    }).from(customersTable).where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId))).limit(1);
    const expectedKind = kind === "lead_update" ? "lead" : "customer";
    if (!customer || customer.recordKind !== expectedKind) return { ok: false, status: 404, error: "Record not found" };
    return {
      ok: true,
      targetId: customer.id,
      payload: {
        ...customerChangePayload(customer.id, picked.change),
        name: typeof picked.change.updates.name === "string" ? picked.change.updates.name : customer.name,
        previousCompany: customer.company,
      },
    };
  }
  if (kind === "job_update") {
    const jobId = recordId ?? id(input.jobId);
    const title = text(input.title, 120);
    if (!jobId) return { ok: false, status: 400, error: "recordId is required" };
    if (!title) return { ok: false, status: 400, error: "title is required" };
    const [job] = await db.select({ id: jobsTable.id, title: jobsTable.title }).from(jobsTable)
      .where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId))).limit(1);
    if (!job) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, targetId: job.id, payload: { jobId: job.id, title, previousTitle: job.title } };
  }
  if (kind === "equipment_update") {
    const equipmentId = recordId ?? id(input.equipmentId);
    const name = text(input.name, 120);
    if (!equipmentId) return { ok: false, status: 400, error: "recordId is required" };
    if (!name) return { ok: false, status: 400, error: "name is required" };
    const [equipment] = await db.select({ id: equipmentTable.id, name: equipmentTable.name }).from(equipmentTable)
      .where(and(eq(equipmentTable.id, equipmentId), eq(equipmentTable.tenantId, tenantId))).limit(1);
    if (!equipment) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, targetId: equipment.id, payload: { equipmentId: equipment.id, name, previousName: equipment.name } };
  }
  if (kind === "service_create") {
    const name = text(input.name, 120);
    if (!name) return { ok: false, status: 400, error: "name is required" };
    const priceRaw = input.basePrice ?? input.price;
    const blank = priceRaw === undefined || priceRaw === null || priceRaw === "";
    const basePrice = blank ? 0 : money(priceRaw);
    if (basePrice === null) return { ok: false, status: 400, error: "basePrice must be a dollar amount" };
    return {
      ok: true,
      targetId: null,
      payload: {
        name,
        description: text(input.description, 2000),
        category: text(input.category ?? input.parentCategory, 120),
        basePrice,
      },
    };
  }
  if (kind === "invoice_from_job") {
    const jobId = recordId ?? id(input.jobId);
    if (!jobId) return { ok: false, status: 400, error: "jobId is required" };
    const [job] = await db.select({
      id: jobsTable.id, title: jobsTable.title, status: jobsTable.status, invoiceId: jobsTable.invoiceId,
      customerId: jobsTable.customerId, totalAmount: jobsTable.totalAmount,
    }).from(jobsTable).where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId))).limit(1);
    if (!job) return { ok: false, status: 404, error: "Record not found" };
    if (job.status !== "completed") return { ok: false, status: 400, error: "Only a completed job can be invoiced" };
    if (job.invoiceId) return { ok: false, status: 409, error: "This job is already invoiced" };
    if (!job.customerId) return { ok: false, status: 400, error: "Job has no customer" };
    return {
      ok: true,
      targetId: job.id,
      payload: { jobId: job.id, customerId: job.customerId, title: job.title, total: job.totalAmount, status: "draft" },
    };
  }
  if (kind === "service_update") {
    const serviceId = recordId ?? id(input.serviceId);
    const action = typeof input.action === "string" ? input.action : "";
    if ((action === "delete" || action === "archive") && serviceId) {
      const [service] = await db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable)
        .where(and(eq(servicesTable.id, serviceId), eq(servicesTable.tenantId, tenantId))).limit(1);
      if (!service) return { ok: false, status: 404, error: "Record not found" };
      return { ok: true, targetId: service.id, payload: { serviceId: service.id, name: service.name, action } };
    }
    const name = text(input.name, 120);
    if (!serviceId) return { ok: false, status: 400, error: "recordId is required" };
    if (!name) return { ok: false, status: 400, error: "name is required" };
    const [service] = await db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable)
      .where(and(eq(servicesTable.id, serviceId), eq(servicesTable.tenantId, tenantId))).limit(1);
    if (!service) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, targetId: service.id, payload: { serviceId: service.id, name, previousName: service.name } };
  }
  if (kind === "task") {
    const title = text(input.title, 120);
    if (!title) return { ok: false, status: 400, error: "title is required" };
    return { ok: true, targetId: null, payload: { title, status: "open" } };
  }
  if (kind === "pricing_update") {
    const serviceId = recordId ?? id(input.serviceId);
    const basePrice = money(input.basePrice ?? input.price);
    if (!serviceId) return { ok: false, status: 400, error: "recordId is required" };
    if (basePrice === null) return { ok: false, status: 400, error: "basePrice must be a dollar amount" };
    const [service] = await db.select({
      id: servicesTable.id, name: servicesTable.name, basePrice: servicesTable.basePrice,
    }).from(servicesTable).where(and(eq(servicesTable.id, serviceId), eq(servicesTable.tenantId, tenantId))).limit(1);
    if (!service) return { ok: false, status: 404, error: "Record not found" };
    return {
      ok: true,
      targetId: service.id,
      payload: { serviceId: service.id, name: service.name, basePrice, previousPrice: service.basePrice },
    };
  }
  if (kind === "campaign") {
    const name = text(input.name, 120);
    const channel = text(input.channel, 40);
    if (!name || !channel) return { ok: false, status: 400, error: "name and channel are required" };
    if (channel === "google_ads" || channel === "facebook") {
      return { ok: false, status: 400, error: "Google and Facebook ads are tracked in Ads, not as campaigns." };
    }
    return { ok: true, targetId: null, payload: { name, channel, notes: text(input.notes, 2000) } };
  }
  if (kind === "broadcast") {
    const channel = text(input.channel, 20);
    const body = text(input.body ?? input.message, 20000);
    if (channel !== "sms" && channel !== "email") return { ok: false, status: 400, error: "channel must be sms or email" };
    if (!body) return { ok: false, status: 400, error: "body is required" };
    const subject = channel === "email" ? text(input.subject, 200) : null;
    if (channel === "email" && !subject) return { ok: false, status: 400, error: "subject is required for email campaigns" };
    if (input.audience != null && input.audience !== "" && !readOutreachAudience(input.audience)) {
      return { ok: false, status: 400, error: "audience must be all, active, past, leads, customers and leads, or interested" };
    }
    const photos = await storeBroadcastPhotos(tenantId, input.photos ?? input.photo);
    if (!photos.ok) return photos;
    return {
      ok: true,
      targetId: null,
      payload: {
        name: text(input.name, 120) ?? (channel === "sms" ? "Text campaign" : "Email campaign"),
        channel,
        subject,
        body,
        audience: parseOutreachAudience(input.audience),
        purpose: "marketing",
        status: "draft",
        photos: photos.photos,
      },
    };
  }
  if (kind === "message_template") {
    const name = text(input.name, 120);
    const channel = text(input.channel, 20);
    const body = text(input.body ?? input.message, 20000);
    if (!name || !body) return { ok: false, status: 400, error: "name and body are required" };
    if (channel !== "sms" && channel !== "email") return { ok: false, status: 400, error: "channel must be sms or email" };
    const subject = channel === "email" ? text(input.subject, 200) : null;
    if (channel === "email" && !subject) return { ok: false, status: 400, error: "subject is required for email templates" };
    const category = text(input.category, 40);
    const allowed = ["quick_reply", "appointment_reminder", "delay_notice", "pre_service", "follow_up"];
    if (category && !allowed.includes(category)) return { ok: false, status: 400, error: "Choose a communication category." };
    return {
      ok: true,
      targetId: null,
      payload: { name, channel, subject, body, category, templateKind: category ? "communication" : "broadcast" },
    };
  }
  if (kind === "quote_link") {
    const name = text(input.name, 120);
    const channel = text(input.channel, 40);
    if (!name || !channel) return { ok: false, status: 400, error: "name and channel are required" };
    const purpose = input.purpose === "info" ? "info" : "quote";
    return { ok: true, targetId: null, payload: { name, channel, purpose } };
  }
  if (kind === "area_change") {
    const area = typeof input.area === "string" ? input.area : "";
    if (!isCatalogArea(area)) return { ok: false, status: 400, error: "Choose a Field Ops or Admin area" };
    const built = await buildCatalogDraft(tenantId, area, input, recordId);
    if (!built.ok) return built;
    if (area === "inventory" || area === "chemicals") {
      return { ...built, payload: carryUnknownDraftFields(built.payload, input) };
    }
    return built;
  }
  return { ok: false, status: 400, error: "Unknown draft" };
}

function stripReviewMeta(payload: Record<string, unknown>): Record<string, unknown> {
  const { before: _before, applied: _applied, liveId: _liveId, ...rest } = payload;
  return rest;
}

type BulkChange = {
  kind: DraftKind;
  targetId: number | null;
  payload: Record<string, unknown>;
  before?: Record<string, unknown> | null;
  recordName?: string;
  applied?: boolean;
  liveId?: number | null;
};

function bulkChanges(payload: Record<string, unknown>): BulkChange[] {
  if (!Array.isArray(payload.changes)) return [];
  return payload.changes.flatMap((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const row = raw as Record<string, unknown>;
    const kind = typeof row.kind === "string" && isDraftKind(row.kind) && row.kind !== "bulk" ? row.kind : null;
    const itemPayload = row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? row.payload as Record<string, unknown>
      : null;
    if (!kind || !itemPayload) return [];
    return [{
      kind,
      targetId: typeof row.targetId === "number" ? row.targetId : null,
      payload: itemPayload,
      before: row.before && typeof row.before === "object" && !Array.isArray(row.before) ? row.before as Record<string, unknown> : null,
      recordName: typeof row.recordName === "string" ? row.recordName : undefined,
      applied: row.applied === true,
      liveId: typeof row.liveId === "number" ? row.liveId : null,
    }];
  });
}

async function promote(
  tenantId: number,
  kind: DraftKind,
  payload: Record<string, unknown>,
  targetId: number | null,
  employeeId: number,
): Promise<number> {
  payload = stripReviewMeta(payload);
  if (kind === "bulk") {
    throw new Error("Bulk drafts are approved change by change");
  }
  if (kind === "customer" || kind === "lead") {
    const [created] = await db.insert(customersTable).values({
      tenantId,
      name: String(payload.name),
      email: String(payload.email),
      phone: storedPhone(String(payload.phone)),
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
      secondaryPhone: storedPhoneOrNull(payload.secondaryPhone),
      referralSource: typeof payload.referralSource === "string" ? payload.referralSource : null,
      tags: Array.isArray(payload.tags) ? payload.tags.filter((tag): tag is string => typeof tag === "string") : [],
      recordKind: kind === "lead" ? "lead" : "customer",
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
  if (kind === "estimate") {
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
  if (kind === "property_measurement") {
    const propertyId = targetId ?? id(payload.propertyId);
    if (!propertyId) throw new Error("Property measurement draft is incomplete");
    await applyPropertyMeasurementDraft(tenantId, propertyId, payload);
    return propertyId;
  }
  if (kind === "customer_review_update") {
    const customerId = targetId ?? id(payload.customerId);
    if (!customerId) throw new Error("Customer review draft is incomplete");
    const { customerId: _customerId, ...reviewFields } = payload;
    const picked = reviewEditChange(reviewFields);
    if (!picked.ok) throw new Error(picked.error);
    const [customer] = await db.select().from(customersTable).where(and(
      eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
    )).limit(1);
    if (!customer) throw new Error("Customer not found");
    const applied = applyReviewUpdates(picked.change, customer);
    if (!applied.ok) throw new Error(applied.error);
    const [updated] = await db.update(customersTable).set(applied.updates).where(and(
      eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
    )).returning({ id: customersTable.id });
    if (!updated) throw new Error("Customer not found");
    return updated.id;
  }
  if (kind === "call_dispatch_note") {
    const { applyCallDispatchNoteDraft } = await import("./callDispatchNotesAi");
    return applyCallDispatchNoteDraft(tenantId, employeeId, payload);
  }
  if (kind === "customer_update" || kind === "lead_update") {
    const customerId = targetId ?? id(payload.customerId);
    if (!customerId) throw new Error("Customer draft is incomplete");
    const [person] = await db.select({ id: customersTable.id, recordKind: customersTable.recordKind }).from(customersTable).where(and(
      eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId),
    )).limit(1);
    const expectedKind = kind === "lead_update" ? "lead" : "customer";
    if (!person || person.recordKind !== expectedKind) throw new Error("Customer not found");
    if (payload.action === "delete" || payload.action === "archive") {
      await archiveCustomerRecord(tenantId, customerId);
      return customerId;
    }
    const change = customerChangeFromPayload(payload);
    if (Object.keys(change.updates).length === 0 && !change.contacts && !change.staffNote) {
      const company = text(payload.company, 120);
      if (!company) throw new Error("Customer draft is incomplete");
      change.updates.company = company;
    }
    await applyCustomerChange(tenantId, customerId, employeeId, change);
    return customerId;
  }
  if (kind === "job_update") {
    const jobId = targetId ?? id(payload.jobId);
    const title = text(payload.title, 120);
    if (!jobId || !title) throw new Error("Job draft is incomplete");
    const [updated] = await db.update(jobsTable).set({ title }).where(and(
      eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId),
    )).returning({ id: jobsTable.id });
    if (!updated) throw new Error("Job not found");
    return updated.id;
  }
  if (kind === "equipment_update") {
    const equipmentId = targetId ?? id(payload.equipmentId);
    const name = text(payload.name, 120);
    if (!equipmentId || !name) throw new Error("Equipment draft is incomplete");
    const [updated] = await db.update(equipmentTable).set({ name }).where(and(
      eq(equipmentTable.id, equipmentId), eq(equipmentTable.tenantId, tenantId),
    )).returning({ id: equipmentTable.id });
    if (!updated) throw new Error("Equipment not found");
    return updated.id;
  }
  if (kind === "service_create") {
    const name = text(payload.name, 120);
    if (!name) throw new Error("Service draft is incomplete");
    const basePrice = money(payload.basePrice) ?? 0;
    const [created] = await db.insert(servicesTable).values({
      tenantId,
      name,
      description: typeof payload.description === "string" ? payload.description : null,
      category: typeof payload.category === "string" ? payload.category : null,
      basePrice,
    }).returning({ id: servicesTable.id });
    return created.id;
  }
  if (kind === "invoice_from_job") {
    const { createDraftInvoiceFromJob } = await import("./bookkeeperLists");
    const jobId = targetId ?? id(payload.jobId);
    if (!jobId) throw new Error("Invoice draft is incomplete");
    const created = await createDraftInvoiceFromJob(tenantId, jobId);
    if (!created.ok) throw Object.assign(new Error(created.error), { status: created.status });
    return created.invoice.id;
  }
  if (kind === "service_update") {
    const serviceId = targetId ?? id(payload.serviceId);
    if (payload.action === "delete" || payload.action === "archive") {
      if (!serviceId) throw new Error("Service draft is incomplete");
      const [updated] = await db.update(servicesTable).set({ isActive: false }).where(and(
        eq(servicesTable.id, serviceId), eq(servicesTable.tenantId, tenantId),
      )).returning({ id: servicesTable.id });
      if (!updated) throw new Error("Service not found");
      return updated.id;
    }
    const name = text(payload.name, 120);
    if (!serviceId || !name) throw new Error("Service draft is incomplete");
    const [updated] = await db.update(servicesTable).set({ name }).where(and(
      eq(servicesTable.id, serviceId), eq(servicesTable.tenantId, tenantId),
    )).returning({ id: servicesTable.id });
    if (!updated) throw new Error("Service not found");
    return updated.id;
  }
  if (kind === "task") {
    const title = text(payload.title, 120);
    if (!title) throw new Error("Task draft is incomplete");
    const [created] = await db.insert(internalTasksTable).values({
      tenantId, title, createdById: employeeId, status: "open",
    }).returning({ id: internalTasksTable.id });
    return created.id;
  }
  if (kind === "pricing_update") {
    const serviceId = targetId ?? id(payload.serviceId);
    const basePrice = money(payload.basePrice);
    if (!serviceId || basePrice === null) throw new Error("Pricing draft is incomplete");
    const [updated] = await db.update(servicesTable).set({ basePrice }).where(and(
      eq(servicesTable.id, serviceId), eq(servicesTable.tenantId, tenantId),
    )).returning({ id: servicesTable.id });
    if (!updated) throw new Error("Service not found");
    return updated.id;
  }
  if (kind === "campaign") {
    const name = text(payload.name, 120);
    const channel = text(payload.channel, 40);
    if (!name || !channel) throw new Error("Campaign draft is incomplete");
    const [created] = await db.insert(marketingCampaignsTable).values({
      tenantId, name, channel, notes: typeof payload.notes === "string" ? payload.notes : null,
    }).returning({ id: marketingCampaignsTable.id });
    return created.id;
  }
  if (kind === "broadcast") {
    const channel = text(payload.channel, 20);
    const body = text(payload.body, 20000);
    const subject = channel === "email" ? text(payload.subject, 200) : null;
    if ((channel !== "sms" && channel !== "email") || !body) throw new Error("Campaign draft is incomplete");
    if (channel === "email" && !subject) throw new Error("Campaign draft is incomplete");
    const [created] = await db.insert(broadcastsTable).values({
      tenantId,
      channel,
      subject,
      body,
      audience: parseOutreachAudience(payload.audience),
      purpose: "marketing",
      recipientFilter: {},
      recipientCount: 0,
      status: "draft",
      createdBy: employeeId,
      photos: Array.isArray(payload.photos) ? payload.photos : [],
    }).returning({ id: broadcastsTable.id });
    return created.id;
  }
  if (kind === "message_template") {
    const name = text(payload.name, 120);
    const channel = text(payload.channel, 20);
    const body = text(payload.body, 20000);
    const subject = channel === "email" ? text(payload.subject, 200) : null;
    if (!name || (channel !== "sms" && channel !== "email") || !body) throw new Error("Template draft is incomplete");
    if (channel === "email" && !subject) throw new Error("Template draft is incomplete");
    if (payload.templateKind === "communication" || typeof payload.category === "string") {
      const category = text(payload.category, 40) ?? "quick_reply";
      const [created] = await db.insert(communicationTemplatesTable).values({
        tenantId, name, channel, category, subject, body,
      }).returning({ id: communicationTemplatesTable.id });
      return created.id;
    }
    const [created] = await db.insert(broadcastTemplatesTable).values({
      tenantId, name, channel, subject, body,
    }).returning({ id: broadcastTemplatesTable.id });
    return created.id;
  }
  if (kind === "quote_link") {
    const name = text(payload.name, 120);
    const channel = text(payload.channel, 40);
    if (!name || !channel) throw new Error("Quote link draft is incomplete");
    const code = randomBytes(6).toString("hex");
    const [created] = await db.insert(quoteLinksTable).values({
      tenantId, code, name, channel, purpose: payload.purpose === "info" ? "info" : "quote", createdBy: employeeId,
    }).returning({ id: quoteLinksTable.id });
    return created.id;
  }
  if (kind === "area_change") {
    return applyCatalogChange(tenantId, employeeId, payload, targetId);
  }
  throw new Error("Unknown draft");
}

export async function saveDraft(input: {
  tenantId: number;
  employeeId: number;
  kind: DraftKind;
  payload: Record<string, unknown>;
  targetId: number | null;
  reviewerId?: number;
  /** Draft write ignores automatic add and stays pending until an employee approves. */
  forcePending?: boolean;
}): Promise<DraftRecord> {
  const autoAdd = input.forcePending ? false : await companyAutoAdd(input.tenantId);
  let payload = input.payload;
  if (input.kind !== "bulk" && input.targetId && payload.before === undefined) {
    const before = await snapshotLiveRecord(input.tenantId, input.kind, input.targetId, payload);
    if (before) payload = { ...payload, before };
  }
  const [created] = await db.insert(aiEmployeeDraftsTable).values({
    tenantId: input.tenantId,
    employeeId: input.employeeId,
    kind: input.kind,
    status: "pending",
    payload,
    targetId: input.targetId,
  }).returning();
  if (!autoAdd) {
    const pending = present(created);
    const { notifyPendingAiDraft } = await import("./aiDraftAlerts");
    void notifyPendingAiDraft({
      tenantId: input.tenantId,
      draftId: pending.id,
      kind: pending.kind,
      payload: pending.payload,
    });
    return pending;
  }
  return approveDraft(input.tenantId, created.id, input.reviewerId ?? input.employeeId);
}

export async function approveDraft(tenantId: number, draftId: number, reviewerId: number): Promise<DraftRecord> {
  const [claimed] = await db.update(aiEmployeeDraftsTable).set({
    status: "approving",
  }).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, "pending"),
  )).returning();
  if (!claimed) await missingOrReviewed(tenantId, draftId);
  const payload = (claimed.payload ?? {}) as Record<string, unknown>;
  if (claimed.kind === "bulk") {
    return approveBulkDraft(tenantId, draftId, reviewerId, claimed.employeeId, payload);
  }
  let liveId: number;
  try {
    liveId = await promote(tenantId, claimed.kind as DraftKind, payload, claimed.targetId, claimed.employeeId);
  } catch (error) {
    await db.update(aiEmployeeDraftsTable).set({ status: "pending" }).where(and(
      eq(aiEmployeeDraftsTable.id, draftId),
      eq(aiEmployeeDraftsTable.tenantId, tenantId),
      eq(aiEmployeeDraftsTable.status, "approving"),
    ));
    throw error;
  }
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    status: "approved", liveId, reviewedAt: new Date(), reviewedByUserId: reviewerId,
  }).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, "approving"),
  )).returning();
  if (!updated) throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
  return present(updated);
}

async function approveBulkDraft(
  tenantId: number,
  draftId: number,
  reviewerId: number,
  employeeId: number,
  payload: Record<string, unknown>,
): Promise<DraftRecord> {
  const changes = bulkChanges(payload);
  if (!changes.length) {
    await db.update(aiEmployeeDraftsTable).set({ status: "pending" }).where(and(
      eq(aiEmployeeDraftsTable.id, draftId),
      eq(aiEmployeeDraftsTable.tenantId, tenantId),
      eq(aiEmployeeDraftsTable.status, "approving"),
    ));
    throw Object.assign(new Error("Bulk draft is incomplete"), { status: 400 });
  }
  let appliedCount = changes.filter((change) => change.applied).length;
  try {
    for (const [index, change] of changes.entries()) {
      if (change.applied) continue;
      const liveId = await promote(tenantId, change.kind, change.payload, change.targetId, employeeId);
      change.applied = true;
      change.liveId = liveId;
      appliedCount += 1;
      await db.update(aiEmployeeDraftsTable).set({
        payload: { ...payload, changes },
      }).where(and(
        eq(aiEmployeeDraftsTable.id, draftId),
        eq(aiEmployeeDraftsTable.tenantId, tenantId),
        eq(aiEmployeeDraftsTable.status, "approving"),
      ));
    }
  } catch (error) {
    await db.update(aiEmployeeDraftsTable).set({
      status: "pending",
      payload: { ...payload, changes },
    }).where(and(
      eq(aiEmployeeDraftsTable.id, draftId),
      eq(aiEmployeeDraftsTable.tenantId, tenantId),
      eq(aiEmployeeDraftsTable.status, "approving"),
    ));
    const reason = error instanceof Error ? error.message : "A change failed";
    const failedAt = appliedCount + 1;
    throw Object.assign(
      new Error(`Applied ${appliedCount} of ${changes.length}. Change ${failedAt} failed: ${reason}. Already applied changes will not be applied again.`),
      { status: (error as { status?: number }).status ?? 409 },
    );
  }
  const liveId = changes.find((change) => change.liveId)?.liveId ?? null;
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    status: "approved",
    liveId,
    payload: { ...payload, changes },
    reviewedAt: new Date(),
    reviewedByUserId: reviewerId,
  }).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, "approving"),
  )).returning();
  if (!updated) throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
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
  if (kind === "bulk") {
    return updateBulkDraft(tenantId, draftId, current, change);
  }
  const merged = { ...current, ...change };
  if (kind === "property_measurement") merged.replace = true;
  const built = await buildDraftPayload(tenantId, kind, merged, row.targetId ?? undefined);
  if (!built.ok) throw Object.assign(new Error(built.error), { status: built.status });
  if (current.before !== undefined) built.payload.before = current.before;
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    payload: built.payload,
    targetId: built.targetId,
  }).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, "pending"),
  )).returning();
  if (!updated) throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
  return present(updated);
}

async function updateBulkDraft(
  tenantId: number,
  draftId: number,
  current: Record<string, unknown>,
  change: Record<string, unknown>,
): Promise<DraftRecord> {
  const existing = bulkChanges(current);
  const incoming = Array.isArray(change.changes) ? change.changes : Array.isArray(change.items) ? change.items : null;
  if (!incoming) throw Object.assign(new Error("Send the edited changes"), { status: 400 });
  if (incoming.length !== existing.length) {
    throw Object.assign(new Error("Keep the same number of changes in this draft"), { status: 400 });
  }
  const next: BulkChange[] = [];
  for (const [index, currentChange] of existing.entries()) {
    if (currentChange.applied) {
      next.push(currentChange);
      continue;
    }
    const raw = incoming[index];
    const edit = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const editPayload = edit.payload && typeof edit.payload === "object" && !Array.isArray(edit.payload)
      ? edit.payload as Record<string, unknown>
      : edit;
    const merged = { ...currentChange.payload, ...editPayload };
    const built = await buildDraftPayload(tenantId, currentChange.kind, merged, currentChange.targetId ?? undefined);
    if (!built.ok) throw Object.assign(new Error(`Change ${index + 1}: ${built.error}`), { status: built.status });
    next.push({
      ...currentChange,
      payload: carryUnknownDraftFields(built.payload, merged),
      targetId: built.targetId,
    });
  }
  const [updated] = await db.update(aiEmployeeDraftsTable).set({
    payload: { ...current, changes: next },
  }).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, "pending"),
  )).returning();
  if (!updated) throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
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
  }).where(and(
    eq(aiEmployeeDraftsTable.id, draftId),
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, "pending"),
  )).returning();
  if (!updated) throw Object.assign(new Error("Draft is already reviewed"), { status: 409 });
  return present(updated);
}

export function createKindFor(area: string, change: Record<string, unknown> | undefined, recordId?: number): DraftKind | null {
  const action = typeof change?.action === "string" ? change.action : "";
  const kind = typeof change?.kind === "string" ? change.kind : "";
  if (area === "customers" && (action === "create" || (!recordId && change?.name))) return "customer";
  if (area === "leads" && (action === "create" || (!recordId && change?.name))) return "lead";
  if (area === "jobs" && (kind === "job_price" || (recordId && change?.totalAmount !== undefined && action !== "create"))) return "job_price";
  if (area === "jobs" && (action === "create" || (!recordId && change?.title))) return "job";
  if ((area === "billing" || area === "estimates") && (kind === "estimate" || action === "create_estimate")) return "estimate";
  if (area === "estimates" && (action === "create" || (!recordId && change?.customerId))) return "estimate";
  if (area === "billing" && (action === "invoice_from_job" || kind === "invoice_from_job" || change?.jobId !== undefined)) return "invoice_from_job";
  if (area === "billing" && (action === "create" || kind === "invoice" || (!recordId && change?.customerId))) return "invoice";
  if (area === "services" && (action === "create" || (!recordId && change?.name))) return "service_create";
  if (area === "broadcast" && (action === "create" || action === "create_broadcast" || !recordId)) return "broadcast";
  if (area === "campaigns") {
    const channel = typeof change?.channel === "string" ? change.channel : "";
    const wantsBroadcast = kind === "broadcast" || action === "create_broadcast" || channel === "sms" || channel === "email" || Boolean(change?.body);
    if (wantsBroadcast && (action === "create" || action === "create_broadcast" || !recordId)) return "broadcast";
    if (action === "create" || (!recordId && change?.name)) return "campaign";
  }
  if (area === "templates" && (action === "create" || (!recordId && (change?.name || change?.body)))) return "message_template";
  if (area === "quoteLinks" && (action === "create" || (!recordId && change?.name))) return "quote_link";
  if (isCatalogArea(area) && (action === "create" || !recordId)) return "area_change";
  return null;
}

/** Every Draft write change stays a draft, including updates that Write still applies live. */
export function draftWriteKindFor(area: string, change: Record<string, unknown> | undefined, recordId?: number): DraftKind | null {
  const created = createKindFor(area, change, recordId);
  if (created) return created;
  if (area === "callDispatchNotes") return "call_dispatch_note";
  if (area === "customerReviews" && recordId) return "customer_review_update";
  if (area === "propertyMeasurements" && recordId) return "property_measurement";
  if (area === "customers" && recordId) return "customer_update";
  if (area === "leads" && recordId) return "lead_update";
  if (area === "jobs" && recordId) return "job_update";
  if (area === "equipment" && recordId) return "equipment_update";
  if (area === "services" && (change?.action === "delete" || change?.action === "archive") && recordId) return "service_update";
  if (area === "services" && recordId) return "service_update";
  if (area === "pricing" && recordId) return "pricing_update";
  if (area === "tasks") return "task";
  if (isCatalogArea(area)) return "area_change";
  return null;
}
