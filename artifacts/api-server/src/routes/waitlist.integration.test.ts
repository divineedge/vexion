import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { randomUUID } from "node:crypto";

const scope = vi.hoisted(() => ({ tenant: 0, user: 0, connection: null as any }));
vi.mock("@workspace/db", async original => {
  const base = await original<typeof import("@workspace/db")>();
  return { ...base, db: new Proxy(base.db, { get(target, key) { const current = scope.connection ?? target; const value = current[key]; return typeof value === "function" ? value.bind(current) : value; } }) };
});
vi.mock("../lib/tenantHelper", () => ({ getTenantId: () => scope.tenant, getUserId: () => scope.user }));
vi.mock("../lib/verifiedStaff", () => ({
  requireVerifiedStaff: (_req: unknown, res: { locals: Record<string, number> }, next: () => void) => {
    res.locals.staffTenantId = scope.tenant;
    res.locals.staffUserId = scope.user;
    next();
  },
}));

import { eq } from "drizzle-orm";
import { db, pool, tenantsTable, usersTable, customersTable, propertiesTable, servicesTable, jobsTable, taskNotificationsTable } from "@workspace/db";
import jobsRouter from "./jobs";
import { processWaitlistReminders } from "../lib/waitlistReminderScheduler";
import { processYearlyWaitlistJobs } from "../lib/waitlistYearly";
import { calendarDateInZone, addCalendarDays } from "../lib/waitlistDates";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("waitlist jobs stay on the existing jobs table", () => {
  let client: any, serial = 0;
  const app = express();
  app.use(express.json());
  app.use(jobsRouter);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status ?? 500).json({ error: error.message }));

  beforeAll(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_deadline text`);
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_complete_after text`);
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_remind_days_before integer`);
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_reminder_sent_on text`);
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_recurs_yearly boolean`);
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_window_start text`);
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_window_end text`);
    await client.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_series_id integer`);
    const raw = drizzle(client);
    const connection: any = new Proxy(raw, {
      get(target, key) {
        if (key === "transaction") return async (fn: (tx: any) => Promise<unknown>) => {
          const name = `qa_waitlist_${++serial}`;
          await client.query(`SAVEPOINT ${name}`);
          try { const result = await fn(connection); await client.query(`RELEASE SAVEPOINT ${name}`); return result; }
          catch (error) { await client.query(`ROLLBACK TO SAVEPOINT ${name}`); await client.query(`RELEASE SAVEPOINT ${name}`); throw error; }
        };
        const value = (target as any)[key];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    scope.connection = connection;
    scope.tenant = (await db.insert(tenantsTable).values({ name: "Waitlist QA", timezone: "UTC" }).returning())[0].id;
    scope.user = (await db.insert(usersTable).values({ tenantId: scope.tenant, name: "QA owner", email: `${randomUUID()}@example.invalid`, role: "company_owner" }).returning())[0].id;
  });

  afterAll(async () => {
    if (client) { await client.query("ROLLBACK"); client.release(); }
  });

  it("adds, lists, searches by service, stores a deadline, and sends a reminder", async () => {
    const [customer] = await db.insert(customersTable).values({ tenantId: scope.tenant, name: "Pat Waitlist", email: `${randomUUID()}@example.invalid`, phone: "555-0100" }).returning();
    const [property] = await db.insert(propertiesTable).values({ tenantId: scope.tenant, customerId: customer.id, address: "12 Oak St" }).returning();
    const [mowing] = await db.insert(servicesTable).values({ tenantId: scope.tenant, name: "Mowing", basePrice: 50, pricingMode: "flat" }).returning();
    const [aeration] = await db.insert(servicesTable).values({ tenantId: scope.tenant, name: "Aeration", basePrice: 80, pricingMode: "flat" }).returning();
    const today = calendarDateInZone(new Date(), "UTC");
    const deadline = addCalendarDays(today, 1);

    const created = await request(app).post("/jobs").send({
      title: "Waitlist mowing",
      status: "waitlist",
      customerId: customer.id,
      propertyId: property.id,
      serviceId: mowing.id,
      waitlistDeadline: deadline,
      waitlistCompleteAfter: addCalendarDays(today, 3),
      waitlistRemindDaysBefore: 1,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.status).toBe("waitlist");
    expect(created.body.serviceId).toBe(mowing.id);
    expect(created.body.waitlistDeadline).toBe(deadline);
    expect(created.body.waitlistCompleteAfter).toBe(addCalendarDays(today, 3));

    await request(app).post("/jobs").send({
      title: "Waitlist aeration",
      status: "waitlist",
      customerId: customer.id,
      propertyId: property.id,
      serviceId: aeration.id,
    });

    const listed = await request(app).get("/jobs?status=waitlist");
    expect(listed.status).toBe(200);
    expect(listed.body.map((job: { title: string }) => job.title)).toEqual(expect.arrayContaining(["Waitlist mowing", "Waitlist aeration"]));

    const searched = await request(app).get(`/jobs?status=waitlist&serviceId=${mowing.id}`);
    expect(searched.body).toHaveLength(1);
    expect(searched.body[0].title).toBe("Waitlist mowing");

    const blocked = await request(app).patch(`/jobs/${created.body.id}`).send({ status: "scheduled", scheduledAt: new Date().toISOString() });
    expect(blocked.status).toBe(409);

    const sent = await processWaitlistReminders(new Date());
    expect(sent).toBeGreaterThanOrEqual(1);
    const [job] = await db.select().from(jobsTable).where(eq(jobsTable.id, created.body.id));
    expect(job.waitlistReminderSentOn).toBe(today);
    const notices = await db.select().from(taskNotificationsTable).where(eq(taskNotificationsTable.tenantId, scope.tenant));
    expect(notices.some(notice => notice.type === "waitlist_deadline" && notice.linkPath === `/waitlist?jobId=${created.body.id}`)).toBe(true);

    const again = await processWaitlistReminders(new Date());
    expect(again).toBe(0);
  });

  it("keeps a yearly waitlist job, lets staff schedule it, and returns it next year", async () => {
    const [customer] = await db.insert(customersTable).values({ tenantId: scope.tenant, name: "Yearly Waitlist", email: `${randomUUID()}@example.invalid`, phone: "555-0101" }).returning();
    const [property] = await db.insert(propertiesTable).values({ tenantId: scope.tenant, customerId: customer.id, address: "44 Pine St" }).returning();
    const [sprinkler] = await db.insert(servicesTable).values({ tenantId: scope.tenant, name: "Sprinkler winterize", basePrice: 120, pricingMode: "flat" }).returning();
    const today = calendarDateInZone(new Date(), "UTC");
    const windowStart = "01-01";
    const windowEnd = "12-31";

    const created = await request(app).post("/jobs").send({
      title: "Winterize sprinklers",
      status: "waitlist",
      customerId: customer.id,
      propertyId: property.id,
      serviceId: sprinkler.id,
      waitlistRecursYearly: true,
      waitlistWindowStart: windowStart,
      waitlistWindowEnd: windowEnd,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.status).toBe("waitlist");
    expect(created.body.waitlistRecursYearly).toBe(true);
    expect(created.body.waitlistWindowStart).toBe(windowStart);
    expect(created.body.waitlistSeriesId).toBe(created.body.id);
    expect(created.body.waitlistCompleteAfter).toBe(`${today.slice(0, 4)}-01-01`);
    expect(created.body.waitlistDeadline).toBe(`${today.slice(0, 4)}-12-31`);
    expect(created.body.recurrenceRule ?? null).toBeNull();

    const listed = await request(app).get("/jobs?status=waitlist");
    expect(listed.body.map((job: { title: string }) => job.title)).toEqual(expect.arrayContaining(["Winterize sprinklers"]));

    const stillWaiting = await processYearlyWaitlistJobs(new Date());
    expect(stillWaiting).toBe(0);

    const scheduled = await request(app).patch(`/jobs/${created.body.id}`).send({
      status: "scheduled",
      scheduledAt: new Date().toISOString(),
    });
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
    expect(scheduled.body.status).toBe("scheduled");

    const completed = await request(app).patch(`/jobs/${created.body.id}`).send({ status: "completed" });
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);

    const nextYear = await request(app).get("/jobs?status=waitlist");
    const spawned = nextYear.body.find((job: { waitlistSeriesId?: number; id: number }) => job.waitlistSeriesId === created.body.id && job.id !== created.body.id);
    expect(spawned).toBeTruthy();
    expect(spawned.waitlistRecursYearly).toBe(true);
    expect(spawned.waitlistWindowStart).toBe(windowStart);
    expect(spawned.status).toBe("waitlist");
    expect(Number(spawned.waitlistCompleteAfter.slice(0, 4))).toBe(Number(today.slice(0, 4)) + 1);

    const duplicate = await processYearlyWaitlistJobs(new Date());
    expect(duplicate).toBe(0);
  });
});
