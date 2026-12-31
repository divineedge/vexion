import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  aiEmployeeDraftsTable,
  broadcastRecipientsTable,
  broadcastsTable,
  campaignResponsesTable,
  communicationsLogTable,
  customersTable,
  db,
  jobsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { applyAreaLevels } from "./aiEmployeeAccess";
import { prepareAiWork } from "./aiEmployeeWork";
import { approveDraft } from "./aiEmployeeDrafts";
import { installAdditiveSettingsSchema } from "./schemaSafety";

const RUN = !!process.env.DATABASE_URL;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe.sequential.skipIf(!RUN)("marketing bot API paging, drafts, results, and jobs", () => {
  let tenantId = 0;
  let employeeId = 0;
  let ownerId = 0;
  let activeId = 0;
  let pastId = 0;
  let leadId = 0;
  let jobId = 0;
  let broadcastId = 0;
  const grants = (() => {
    const applied = applyAreaLevels({}, {
      customers: "view",
      leads: "view",
      jobs: "view",
      broadcast: "draft",
      templates: "draft",
      reviews: "view",
      customerReviews: "edit",
    });
    if (!applied.ok) throw new Error(applied.error);
    return applied.grants;
  })();

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `__mkt_bot_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [owner] = await db.insert(usersTable).values({
      tenantId, name: "Owner", email: `owner-${randomUUID()}@example.test`, passwordHash: "mock", role: "company_owner",
    }).returning({ id: usersTable.id });
    ownerId = owner.id;
    const [employee] = await db.insert(usersTable).values({
      tenantId, name: "Marketing Bot", email: `bot-${randomUUID()}@example.test`, passwordHash: "mock", role: "ai_employee",
    }).returning({ id: usersTable.id });
    employeeId = employee.id;
    activeId = (await db.insert(customersTable).values({
      tenantId, name: "Active Ann", email: `ann-${randomUUID()}@example.test`, phone: "555-0301",
      recordKind: "customer", engagement: "active", smsOptOut: false, emailOptOut: true, receiveEmails: false,
    }).returning({ id: customersTable.id }))[0].id;
    pastId = (await db.insert(customersTable).values({
      tenantId, name: "Past Pat", email: `pat-${randomUUID()}@example.test`, phone: "555-0302",
      recordKind: "customer", engagement: "cold",
    }).returning({ id: customersTable.id }))[0].id;
    leadId = (await db.insert(customersTable).values({
      tenantId, name: "Lead Lee", email: `lee-${randomUUID()}@example.test`, phone: "555-0303",
      recordKind: "lead", engagement: "warm",
    }).returning({ id: customersTable.id }))[0].id;
    jobId = (await db.insert(jobsTable).values({
      tenantId, customerId: activeId, assigneeId: ownerId, title: "Finished mow", status: "completed",
      scheduledAt: new Date("2026-12-10T18:00:00.000Z"), completedAt: new Date("2026-12-10T19:00:00.000Z"), source: "staff",
    }).returning({ id: jobsTable.id }))[0].id;
    broadcastId = (await db.insert(broadcastsTable).values({
      tenantId, channel: "email", subject: "Spring", body: "Hello", audience: "customers", purpose: "marketing", status: "completed",
      sentAt: new Date("2026-12-11T18:00:00.000Z"),
    }).returning({ id: broadcastsTable.id }))[0].id;
    await db.insert(broadcastRecipientsTable).values({
      tenantId, broadcastId, customerId: activeId, status: "sent",
    });
    await db.insert(communicationsLogTable).values({
      tenantId, customerId: activeId, direction: "outbound", channel: "email", body: "Hello",
      status: "sent", messageType: "marketing", openCount: 2, clickCount: 1,
    });
    await db.insert(communicationsLogTable).values({
      tenantId, customerId: activeId, direction: "inbound", channel: "email", body: "Thanks",
      status: "received", messageType: "manual",
    });
    await db.insert(campaignResponsesTable).values({
      tenantId, broadcastId, customerId: pastId, tokenHash: randomUUID(), action: "unsubscribe", respondedAt: new Date(),
    });
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(campaignResponsesTable).where(eq(campaignResponsesTable.tenantId, tenantId));
    await db.delete(communicationsLogTable).where(eq(communicationsLogTable.tenantId, tenantId));
    await db.delete(broadcastRecipientsTable).where(eq(broadcastRecipientsTable.tenantId, tenantId));
    await db.delete(broadcastsTable).where(eq(broadcastsTable.tenantId, tenantId));
    await db.delete(aiEmployeeDraftsTable).where(eq(aiEmployeeDraftsTable.tenantId, tenantId));
    await db.delete(jobsTable).where(eq(jobsTable.tenantId, tenantId));
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
  });

  it("pages customers, filters active past and leads, and shows opt-out fields", async () => {
    const listed = await prepareAiWork({ tenantId, employeeId, area: "customers", mode: "view", grants, change: { page: 1, limit: 50 } });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.data.limit).toBe(50);
    expect(listed.data.page).toBe(1);
    const records = listed.data.records as Array<Record<string, unknown>>;
    const ann = records.find((row) => row.id === activeId);
    expect(ann).toMatchObject({ emailOptOut: true, receiveEmails: false, smsOptOut: false });

    const active = await prepareAiWork({ tenantId, employeeId, area: "customers", mode: "view", grants, change: { filter: "active" } });
    expect(active.ok && (active.data.records as Array<{ id: number }>).map((row) => row.id)).toEqual([activeId]);
    const past = await prepareAiWork({ tenantId, employeeId, area: "customers", mode: "view", grants, change: { filter: "past" } });
    expect(past.ok && (past.data.records as Array<{ id: number }>).map((row) => row.id)).toEqual([pastId]);
    const leads = await prepareAiWork({ tenantId, employeeId, area: "customers", mode: "view", grants, change: { filter: "leads" } });
    expect(leads.ok && (leads.data.records as Array<{ id: number }>).map((row) => row.id)).toEqual([leadId]);
  });

  it("keeps a photo broadcast pending and unsent until approval", async () => {
    const drafted = await prepareAiWork({
      tenantId, employeeId, area: "broadcast", mode: "edit", grants,
      change: {
        action: "create_broadcast", channel: "email", subject: "Photo note", body: "See the yard.",
        audience: "all", photos: [{ photoBase64: PNG, caption: "Yard" }],
      },
    });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    expect(drafted.data.audience).toBe("customers");
    const saved = drafted.commit ? await drafted.commit() : drafted.data;
    expect(saved.draft).toBe(true);
    expect(saved.status).toBe("pending");
    expect(saved.draftId).toBeTruthy();
    const live = await db.select({ id: broadcastsTable.id }).from(broadcastsTable).where(and(
      eq(broadcastsTable.tenantId, tenantId), eq(broadcastsTable.body, "See the yard."),
    ));
    expect(live).toHaveLength(0);
    const approved = await approveDraft(tenantId, Number(saved.draftId), ownerId);
    expect(approved.status).toBe("approved");
    const [row] = await db.select().from(broadcastsTable).where(eq(broadcastsTable.id, Number(approved.liveId)));
    expect(row.status).toBe("draft");
    expect(Array.isArray(row.photos) && row.photos.length).toBe(1);
  });

  it("reads opens, clicks, replies, and unsubscribes for one broadcast", async () => {
    const viewed = await prepareAiWork({ tenantId, employeeId, area: "broadcast", mode: "view", recordId: broadcastId, grants });
    expect(viewed.ok).toBe(true);
    if (!viewed.ok) return;
    expect(viewed.data.openedCount).toBe(1);
    expect(viewed.data.clickedCount).toBe(1);
    expect(viewed.data.repliedCount).toBe(1);
    expect(viewed.data.unsubscribedCount).toBe(1);
  });

  it("lists completed jobs with the customer, employee, and photos", async () => {
    const listed = await prepareAiWork({
      tenantId, employeeId, area: "jobs", mode: "view", grants,
      change: { status: "completed", startDate: "2026-12-01", endDate: "2026-12-31" },
    });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const row = (listed.data.records as Array<Record<string, unknown>>).find((item) => item.id === jobId);
    expect(row).toMatchObject({ customerName: "Active Ann", employeeName: "Owner" });
    expect(Array.isArray(row?.completionPhotos)).toBe(true);
  });
});
