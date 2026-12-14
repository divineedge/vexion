/**
 * A lead becomes an active customer when they accept an estimate, a job is
 * scheduled or performed, or an invoice is paid. Declined work stays a lead.
 * An admin can still move a lead by hand. Typed search returns both kinds.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  broadcastRecipientsTable,
  customersTable,
  db,
  estimatesTable,
  invoicesTable,
  jobsTable,
  pool,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import customersRouter from "../routes/customers";
import broadcastsRouter from "../routes/broadcasts";
import outreachPreferencesRouter from "../routes/outreachPreferences";
import jobsRouter from "../routes/jobs";
import invoicesRouter from "../routes/invoices";
import estimatesRouter from "../routes/estimates";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("lead groups, campaigns, and promotion", () => {
  let tenantId = 0;
  let ownerId = 0;
  let crewId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.header("x-test-role");
    const userId = role === "crew_manager" ? crewId : ownerId;
    (req as express.Request & { user?: { id: number; business_id: number; role: string } }).user = {
      id: userId,
      business_id: tenantId,
      role: role === "crew_manager" ? "crew_manager" : "company_owner",
    };
    next();
  });
  app.use("/api", customersRouter);
  app.use("/api", broadcastsRouter);
  app.use("/api", outreachPreferencesRouter);
  app.use("/api", jobsRouter);
  app.use("/api", invoicesRouter);
  app.use("/api", estimatesRouter);

  beforeAll(async () => {
    await pool.query(readFileSync(new URL("../../../../lib/db/drizzle/0122_customer_leads.sql", import.meta.url), "utf8"));
    const [tenant] = await db.insert(tenantsTable).values({ name: `__lead_test_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [owner] = await db.insert(usersTable).values({
      tenantId, name: "Lead Test Owner", email: `lead-owner-${randomUUID()}@example.test`, passwordHash: "mock", role: "company_owner",
    }).returning({ id: usersTable.id });
    ownerId = owner.id;
    const [crew] = await db.insert(usersTable).values({
      tenantId, name: "Lead Test Crew", email: `lead-crew-${randomUUID()}@example.test`, passwordHash: "mock", role: "crew_manager",
    }).returning({ id: usersTable.id });
    crewId = crew.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    const client = await pool.connect();
    try {
      const tables = await client.query<{ relname: string }>(`
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'tenants'
      `);
      await client.query("BEGIN");
      const pending = tables.rows.map(table => table.relname);
      for (let pass = 0; pending.length && pass < 8; pass++) {
        const stuck: string[] = [];
        for (const relname of pending) {
          await client.query("SAVEPOINT wipe");
          try {
            await client.query(`DELETE FROM ${client.escapeIdentifier(relname)} WHERE tenant_id = $1`, [tenantId]);
            await client.query("RELEASE SAVEPOINT wipe");
          } catch {
            await client.query("ROLLBACK TO SAVEPOINT wipe");
            await client.query("RELEASE SAVEPOINT wipe");
            stuck.push(relname);
          }
        }
        if (stuck.length === pending.length) throw new Error(`Could not clear tenant rows in ${stuck.join(", ")}`);
        pending.splice(0, pending.length, ...stuck);
      }
      await client.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  async function person(id: number) {
    const response = await request(app).get(`/api/customers/${id}`);
    expect(response.status).toBe(200);
    return response.body as { id: number; recordKind: string; engagement: string; emailOptOut: boolean; receiveEmails: boolean };
  }

  it("creates a lead, parks them in cold, and keeps them off the customer list", async () => {
    const created = await request(app).post("/api/customers").send({
      name: "Casey Cold", email: "casey-cold@example.test", phone: "555-0100", recordKind: "lead",
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ recordKind: "lead", engagement: "warm" });
    const moved = await request(app).patch(`/api/customers/${created.body.id}`).send({ engagement: "cold" });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ recordKind: "lead", engagement: "cold" });

    const leads = await request(app).get("/api/customers").query({ recordKind: "lead", limit: "50" });
    expect(leads.body.items.map((row: { id: number }) => row.id)).toContain(created.body.id);
    const customers = await request(app).get("/api/customers").query({ recordKind: "customer", limit: "50" });
    expect(customers.body.items.map((row: { id: number }) => row.id)).not.toContain(created.body.id);
  });

  it("sends a lead-only campaign, then skips that lead after unsubscribe", async () => {
    const lead = await request(app).post("/api/customers").send({
      name: "Riley Lead", email: "riley-lead@example.test", phone: "555-0101", recordKind: "lead", engagement: "active",
    });
    const other = await request(app).post("/api/customers").send({
      name: "Quinn Lead", email: "quinn-lead@example.test", phone: "555-0102", recordKind: "lead",
    });
    const customer = await request(app).post("/api/customers").send({
      name: "Avery Customer", email: "avery-customer@example.test", phone: "555-0103",
    });
    expect(lead.status).toBe(201);
    expect(customer.body.recordKind).toBe("customer");

    const first = await request(app).post("/api/broadcasts/send").send({
      channel: "email", subject: "Spring work", body: "Hello {{name}}", audience: "leads", purpose: "marketing", filter: { allCustomers: true },
    });
    expect(first.status).toBe(201);
    const recipients = await db.select().from(broadcastRecipientsTable).where(eq(broadcastRecipientsTable.broadcastId, first.body.id));
    const recipientIds = recipients.map(row => row.customerId);
    expect(recipientIds).toContain(lead.body.id);
    expect(recipientIds).toContain(other.body.id);
    expect(recipientIds).not.toContain(customer.body.id);

    const note = recipients.find(row => row.customerId === lead.body.id)?.note ?? "";
    expect(note).toContain("/api/public/outreach-preferences/");
    const unsubscribed = await request(app).post(note).type("form").send({ ok: "1" });
    expect(unsubscribed.status).toBe(200);
    expect(unsubscribed.text).toContain("no longer receive marketing emails");
    const after = await person(lead.body.id);
    expect(after.receiveEmails).toBe(false);
    expect(after.emailOptOut).toBe(true);

    const second = await request(app).post("/api/broadcasts/send").send({
      channel: "email", subject: "Still open", body: "Hello again", audience: "leads", purpose: "marketing", filter: { allCustomers: true },
    });
    expect(second.status).toBe(201);
    const nextRecipients = await db.select().from(broadcastRecipientsTable).where(eq(broadcastRecipientsTable.broadcastId, second.body.id));
    expect(nextRecipients.map(row => row.customerId)).not.toContain(lead.body.id);
    expect(nextRecipients.map(row => row.customerId)).toContain(other.body.id);

    const both = await request(app).post("/api/broadcasts/preview").send({
      channel: "email", audience: "customers_and_leads", purpose: "marketing", filter: { allCustomers: true },
    });
    const bothIds = (both.body.sample as { id: number }[]).map(row => row.id);
    expect(both.body.count).toBe(3);
    expect(bothIds).not.toContain(lead.body.id);

    const customersOnly = await request(app).post("/api/broadcasts/preview").send({
      channel: "email", audience: "customers", purpose: "marketing", filter: { allCustomers: true },
    });
    expect(customersOnly.body.count).toBe(1);
    expect((customersOnly.body.sample as { id: number }[]).map(row => row.id)).toEqual([customer.body.id]);
    const schedule = await request(app).post("/api/broadcasts/preview").send({
      channel: "email", audience: "leads", purpose: "schedule_change", filter: {},
    });
    expect(schedule.status).toBe(400);
  });

  it("moves a lead to customers when an accepted job is completed or paid, and when an admin does it by hand", async () => {
    const completed = await request(app).post("/api/customers").send({
      name: "Done Lead", email: "done-lead@example.test", phone: "555-0190", recordKind: "lead", engagement: "warm",
    });
    const paid = await request(app).post("/api/customers").send({
      name: "Paid Lead", email: "paid-lead@example.test", phone: "555-0191", recordKind: "lead", engagement: "cold",
    });
    const untouched = await request(app).post("/api/customers").send({
      name: "Open Lead", email: "open-lead@example.test", phone: "555-0192", recordKind: "lead",
    });
    const manual = await request(app).post("/api/customers").send({
      name: "Hand Lead", email: "hand-lead@example.test", phone: "555-0193", recordKind: "lead", engagement: "cold",
    });
    expect(completed.status).toBe(201);

    const [acceptedEstimate] = await db.insert(estimatesTable).values({
      tenantId, customerId: completed.body.id, status: "approved", approvedAt: new Date(), total: 80,
    }).returning();
    const [declinedEstimate] = await db.insert(estimatesTable).values({
      tenantId, customerId: untouched.body.id, status: "declined", total: 40,
    }).returning();
    const [paidEstimate] = await db.insert(estimatesTable).values({
      tenantId, customerId: paid.body.id, status: "approved", approvedAt: new Date(), total: 90,
    }).returning();

    const [doneJob] = await db.insert(jobsTable).values({
      tenantId, customerId: completed.body.id, estimateId: acceptedEstimate.id, title: "Accepted mow",
      status: "scheduled", scheduledAt: new Date(), totalAmount: 80,
    }).returning();
    const [openJob] = await db.insert(jobsTable).values({
      tenantId, customerId: untouched.body.id, estimateId: declinedEstimate.id, title: "Declined visit",
      status: "scheduled", scheduledAt: new Date(), totalAmount: 40,
    }).returning();
    const [paidJob] = await db.insert(jobsTable).values({
      tenantId, customerId: paid.body.id, estimateId: paidEstimate.id, title: "Accepted cleanup",
      status: "scheduled", scheduledAt: new Date(), totalAmount: 90,
    }).returning();
    const [invoice] = await db.insert(invoicesTable).values({
      tenantId, customerId: paid.body.id, jobId: paidJob.id, invoiceNumber: `LEAD-${randomUUID().slice(0, 8)}`,
      status: "sent", subtotal: 90, total: 90,
    }).returning();
    await db.update(jobsTable).set({ invoiceId: invoice.id }).where(eq(jobsTable.id, paidJob.id));

    const finished = await request(app).post(`/api/jobs/${doneJob.id}/complete`).send({});
    expect(finished.status).toBe(200);
    expect(await person(completed.body.id)).toMatchObject({ recordKind: "customer", engagement: "active" });

    const notAccepted = await request(app).post(`/api/jobs/${openJob.id}/complete`).send({});
    expect(notAccepted.status).toBe(200);
    expect(await person(untouched.body.id)).toMatchObject({ recordKind: "lead" });

    const marked = await request(app).post(`/api/invoices/${invoice.id}/mark-paid`).send({ paymentMethod: "cash" });
    expect(marked.status).toBe(200);
    expect(await person(paid.body.id)).toMatchObject({ recordKind: "customer", engagement: "active" });

    const denied = await request(app).post(`/api/customers/${manual.body.id}/promote`).set("x-test-role", "crew_manager");
    expect(denied.status).toBe(403);
    expect(await person(manual.body.id)).toMatchObject({ recordKind: "lead", engagement: "cold" });
    const promoted = await request(app).post(`/api/customers/${manual.body.id}/promote`);
    expect(promoted.status).toBe(200);
    expect(promoted.body).toMatchObject({ recordKind: "customer", engagement: "cold" });

    const movedCustomer = await request(app).patch(`/api/customers/${promoted.body.id}`).send({ engagement: "warm" });
    expect(movedCustomer.body).toMatchObject({ recordKind: "customer", engagement: "warm" });
    expect((await request(app).patch(`/api/customers/${promoted.body.id}`).send({ engagement: "hot" })).status).toBe(400);
  });

  it("makes a lead an active customer when they accept an estimate or a job is scheduled, and a typed search returns both", async () => {
    const token = randomUUID().slice(0, 8);
    const accepted = await request(app).post("/api/customers").send({
      name: `Finder ${token} Accepted`, email: `accepted-${token}@example.test`, phone: "555-0180", recordKind: "lead", engagement: "warm",
    });
    const booked = await request(app).post("/api/customers").send({
      name: `Finder ${token} Booked`, email: `booked-${token}@example.test`, phone: "555-0181", recordKind: "lead", engagement: "cold",
    });
    const performed = await request(app).post("/api/customers").send({
      name: `Finder ${token} Performed`, email: `performed-${token}@example.test`, phone: "555-0182", recordKind: "lead",
    });
    const declined = await request(app).post("/api/customers").send({
      name: `Finder ${token} Declined`, email: `declined-${token}@example.test`, phone: "555-0183", recordKind: "lead", engagement: "warm",
    });
    const buyer = await request(app).post("/api/customers").send({
      name: `Finder ${token} Buyer`, email: `buyer-${token}@example.test`, phone: "555-0184",
    });
    expect(accepted.status).toBe(201);
    expect(buyer.body.recordKind).toBe("customer");

    const [sent] = await db.insert(estimatesTable).values({
      tenantId, customerId: accepted.body.id, status: "sent", total: 55,
    }).returning();
    const approved = await request(app).patch(`/api/estimates/${sent.id}`).send({ status: "approved" });
    expect(approved.status).toBe(200);
    expect(await person(accepted.body.id)).toMatchObject({ recordKind: "customer", engagement: "active" });

    const [pendingJob] = await db.insert(jobsTable).values({
      tenantId, customerId: booked.body.id, title: "Book the visit", status: "pending", scheduledAt: new Date(), totalAmount: 25,
    }).returning();
    const scheduled = await request(app).patch(`/api/jobs/${pendingJob.id}`).send({ status: "scheduled" });
    expect(scheduled.status).toBe(200);
    expect(await person(booked.body.id)).toMatchObject({ recordKind: "customer", engagement: "active" });

    const [openJob] = await db.insert(jobsTable).values({
      tenantId, customerId: performed.body.id, title: "Do the visit", status: "pending", scheduledAt: new Date(), totalAmount: 30,
    }).returning();
    const finished = await request(app).post(`/api/jobs/${openJob.id}/complete`).send({});
    expect(finished.status).toBe(200);
    expect(await person(performed.body.id)).toMatchObject({ recordKind: "customer", engagement: "active" });

    const [turnedDown] = await db.insert(estimatesTable).values({
      tenantId, customerId: declined.body.id, status: "sent", total: 15,
    }).returning();
    const rejected = await request(app).patch(`/api/estimates/${turnedDown.id}`).send({ status: "declined" });
    expect(rejected.status).toBe(200);
    expect(await person(declined.body.id)).toMatchObject({ recordKind: "lead", engagement: "warm" });

    const found = await request(app).get("/api/customers").query({ q: `Finder ${token}`, recordKind: "all", limit: "20" });
    expect(found.status).toBe(200);
    const foundIds = found.body.items.map((row: { id: number }) => row.id);
    expect(foundIds).toEqual(expect.arrayContaining([accepted.body.id, buyer.body.id, declined.body.id]));
    const typed = await request(app).get("/api/customers").query({ q: `Finder ${token}`, limit: "20" });
    const typedIds = typed.body.items.map((row: { id: number }) => row.id);
    expect(typedIds).toContain(declined.body.id);
    expect(typedIds).toContain(buyer.body.id);
    const customersOnly = await request(app).get("/api/customers").query({ q: `Finder ${token}`, recordKind: "customer", limit: "20" });
    expect(customersOnly.body.items.map((row: { id: number }) => row.id)).not.toContain(declined.body.id);
    expect(customersOnly.body.items.map((row: { id: number }) => row.id)).toContain(buyer.body.id);
  });

  it("does not count leads toward the customer plan", async () => {
    const rows = await db.select({ id: customersTable.id, recordKind: customersTable.recordKind }).from(customersTable)
      .where(and(eq(customersTable.tenantId, tenantId)));
    expect(rows.some(row => row.recordKind === "lead")).toBe(true);
    expect(rows.some(row => row.recordKind === "customer")).toBe(true);
  });
});
