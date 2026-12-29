import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  aiEmployeeDraftsTable,
  broadcastRecipientsTable,
  broadcastsTable,
  customersTable,
  db,
  marketingCampaignsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import broadcastsRouter from "../routes/broadcasts";
import { applyAreaLevels } from "./aiEmployeeAccess";
import { prepareAiWork } from "./aiEmployeeWork";
import { deliverBroadcast } from "./outreachDelivery";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("marketing broadcasts, audience, and unsubscribe", () => {
  let tenantId = 0;
  let otherTenantId = 0;
  let ownerId = 0;
  let employeeId = 0;
  let activeId = 0;
  let pastId = 0;
  let leadId = 0;
  let unsubId = 0;
  let otherBroadcastId = 0;
  const grants = (() => {
    const applied = applyAreaLevels({}, { campaigns: "view", broadcast: "draft" });
    if (!applied.ok) throw new Error(applied.error);
    return applied.grants;
  })();

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number; role: string } }).user = {
      id: ownerId,
      business_id: tenantId,
      role: "company_owner",
    };
    next();
  });
  app.use("/api", broadcastsRouter);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__broadcast_test_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [other] = await db.insert(tenantsTable).values({ name: `__broadcast_other_${randomUUID()}` }).returning({ id: tenantsTable.id });
    otherTenantId = other.id;
    const [owner] = await db.insert(usersTable).values({
      tenantId, name: "Broadcast Owner", email: `broadcast-owner-${randomUUID()}@example.test`, passwordHash: "mock", role: "company_owner",
    }).returning({ id: usersTable.id });
    ownerId = owner.id;
    const [employee] = await db.insert(usersTable).values({
      tenantId, name: "Marketing Bot", email: `broadcast-bot-${randomUUID()}@example.test`, passwordHash: "mock", role: "ai_employee",
    }).returning({ id: usersTable.id });
    employeeId = employee.id;

    activeId = (await db.insert(customersTable).values({
      tenantId, name: "Active Ann", email: `ann-${randomUUID()}@example.test`, phone: "555-0201",
      recordKind: "customer", engagement: "active",
    }).returning({ id: customersTable.id }))[0].id;
    pastId = (await db.insert(customersTable).values({
      tenantId, name: "Past Pat", email: `pat-${randomUUID()}@example.test`, phone: "555-0202",
      recordKind: "customer", engagement: "cold",
    }).returning({ id: customersTable.id }))[0].id;
    leadId = (await db.insert(customersTable).values({
      tenantId, name: "Lead Lee", email: `lee-${randomUUID()}@example.test`, phone: "555-0203",
      recordKind: "lead", engagement: "warm",
    }).returning({ id: customersTable.id }))[0].id;
    unsubId = (await db.insert(customersTable).values({
      tenantId, name: "Unsub Uma", email: `uma-${randomUUID()}@example.test`, phone: "555-0204",
      recordKind: "customer", engagement: "active",
      smsOptOut: true, emailOptOut: true, receiveTexts: false, receiveEmails: false,
    }).returning({ id: customersTable.id }))[0].id;

    await db.insert(marketingCampaignsTable).values({ tenantId, name: "Spring mailer", channel: "mailer" });
    await db.insert(broadcastsTable).values({
      tenantId, channel: "sms", body: "Spring cleanup text", audience: "customers", purpose: "marketing", status: "draft",
    });
    otherBroadcastId = (await db.insert(broadcastsTable).values({
      tenantId: otherTenantId, channel: "email", subject: "Other tenant", body: "Secret other broadcast",
      audience: "customers", purpose: "marketing", status: "draft",
    }).returning({ id: broadcastsTable.id }))[0].id;
  });

  afterAll(async () => {
    for (const id of [tenantId, otherTenantId]) {
      if (!id) continue;
      await db.delete(broadcastRecipientsTable).where(eq(broadcastRecipientsTable.tenantId, id));
      await db.delete(broadcastsTable).where(eq(broadcastsTable.tenantId, id));
      await db.delete(aiEmployeeDraftsTable).where(eq(aiEmployeeDraftsTable.tenantId, id));
      await db.delete(marketingCampaignsTable).where(eq(marketingCampaignsTable.tenantId, id));
      await db.delete(customersTable).where(eq(customersTable.tenantId, id));
    }
  });

  it("lets a granted AI employee read this business's broadcasts from marketing view", async () => {
    const campaigns = await prepareAiWork({
      tenantId, employeeId, area: "campaigns", mode: "view", grants,
    });
    expect(campaigns.ok).toBe(true);
    if (!campaigns.ok) return;
    expect(JSON.stringify(campaigns.data)).toContain("Spring mailer");
    expect(JSON.stringify(campaigns.data)).toContain("Spring cleanup text");
    expect(JSON.stringify(campaigns.data)).not.toContain("Secret other broadcast");

    const broadcasts = await prepareAiWork({
      tenantId, employeeId, area: "broadcast", mode: "view", grants,
    });
    expect(broadcasts.ok).toBe(true);
    if (!broadcasts.ok) return;
    const rows = broadcasts.data.broadcasts as Array<{ body: string; name: string }>;
    expect(rows.some((row) => row.body === "Spring cleanup text" && row.name === "Text campaign")).toBe(true);

    const closed = applyAreaLevels({}, { campaigns: "view", broadcast: "none" });
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    const hidden = await prepareAiWork({
      tenantId, employeeId, area: "campaigns", mode: "view", grants: closed.grants,
    });
    expect(hidden.ok).toBe(true);
    if (!hidden.ok) return;
    expect(hidden.data.broadcasts).toBeUndefined();
  });

  it("keeps a draft campaign audience pending and does not send it", async () => {
    const drafted = await prepareAiWork({
      tenantId, employeeId, area: "broadcast", mode: "edit", draftOnly: true, grants,
      change: { action: "create_broadcast", channel: "sms", body: "Past customer note", audience: "past customers" },
    });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    expect(drafted.data.audience).toBe("past_customers");
    const saved = drafted.commit ? await drafted.commit() : drafted.data;
    expect(saved.draft).toBe(true);
    expect(saved.audience).toBe("past_customers");
    const live = await db.select({ id: broadcastsTable.id }).from(broadcastsTable).where(and(
      eq(broadcastsTable.tenantId, tenantId), eq(broadcastsTable.body, "Past customer note"),
    ));
    expect(live).toHaveLength(0);
  });

  it("targets active customers, past customers, or leads and skips unsubscribed people", async () => {
    const active = await request(app).post("/api/broadcasts/preview").send({
      channel: "sms", audience: "active_customers", purpose: "marketing", filter: { allCustomers: true },
    });
    expect(active.status).toBe(200);
    expect((active.body.sample as { id: number }[]).map((row) => row.id)).toEqual([activeId]);

    const past = await request(app).post("/api/broadcasts/preview").send({
      channel: "email", audience: "past_customers", purpose: "marketing", filter: { allCustomers: true },
    });
    expect(past.status).toBe(200);
    expect((past.body.sample as { id: number }[]).map((row) => row.id)).toEqual([pastId]);

    const leads = await request(app).post("/api/broadcasts/preview").send({
      channel: "sms", audience: "leads", purpose: "marketing", filter: { allCustomers: true },
    });
    expect(leads.status).toBe(200);
    expect((leads.body.sample as { id: number }[]).map((row) => row.id)).toEqual([leadId]);

    const emailAll = await request(app).post("/api/broadcasts/preview").send({
      channel: "email", audience: "customers", purpose: "marketing", filter: { allCustomers: true },
    });
    const smsAll = await request(app).post("/api/broadcasts/preview").send({
      channel: "sms", audience: "customers", purpose: "marketing", filter: { allCustomers: true },
    });
    expect((emailAll.body.sample as { id: number }[]).map((row) => row.id)).not.toContain(unsubId);
    expect((smsAll.body.sample as { id: number }[]).map((row) => row.id)).not.toContain(unsubId);
    expect(emailAll.body.count).toBe(2);
    expect(smsAll.body.count).toBe(2);
  });

  it("skips a person who unsubscribes after the recipient list is chosen", async () => {
    const [broadcast] = await db.insert(broadcastsTable).values({
      tenantId, channel: "sms", body: "Hold for unsubscribe", audience: "active_customers",
      purpose: "marketing", status: "sending",
    }).returning({ id: broadcastsTable.id });
    await db.update(customersTable).set({ smsOptOut: true, receiveTexts: false }).where(eq(customersTable.id, activeId));
    const result = await deliverBroadcast({
      tenantId,
      broadcastId: broadcast.id,
      channel: "sms",
      subject: null,
      body: "Hold for unsubscribe",
      purpose: "marketing",
      people: [{ kind: "customer", id: activeId, name: "Active Ann", phone: "555-0201", email: "ann@example.test" }],
    });
    expect(result.optedOut).toBe(1);
    expect(result.sent).toBe(0);
    const [row] = await db.select({ status: broadcastRecipientsTable.status }).from(broadcastRecipientsTable)
      .where(eq(broadcastRecipientsTable.broadcastId, broadcast.id));
    expect(row.status).toBe("skipped_opt_out");
    await db.update(customersTable).set({ smsOptOut: false, receiveTexts: true }).where(eq(customersTable.id, activeId));
  });
});
