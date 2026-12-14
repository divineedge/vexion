import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { db, estimatesTable, invoicesTable, jobsTable, pool, tenantsTable, usersTable } from "@workspace/db";
import customersRouter from "./customers";
import jobsRouter from "./jobs";
import invoicesRouter from "./invoices";
import estimatesRouter from "./estimates";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("business customer contacts", () => {
  let tenantId = 0;
  let userId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: userId, business_id: tenantId };
    next();
  });
  app.use("/api", customersRouter);
  app.use("/api", jobsRouter);
  app.use("/api", invoicesRouter);
  app.use("/api", estimatesRouter);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__test_business_contacts_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Contacts Owner",
      email: `contacts-owner-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id });
    userId = user.id;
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
      await client.query("SET LOCAL session_replication_role = replica");
      for (const table of tables.rows) {
        await client.query(`DELETE FROM ${client.escapeIdentifier(table.relname)} WHERE tenant_id = $1`, [tenantId]);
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

  async function createCustomer(body: Record<string, unknown>) {
    const response = await request(app).post("/api/customers").send({
      email: `${randomUUID()}@example.test`,
      phone: `555-${randomUUID().slice(0, 8)}`,
      ...body,
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body as {
      id: number;
      name: string;
      accountKind: string;
      contacts: Array<{ name: string; isCallContact: boolean }>;
      callContactName: string | null;
      callContactPhone: string | null;
    };
  }

  it("keeps a person on one name and a business name without inventing a contact", async () => {
    const person = await createCustomer({ name: "Pat Homeowner", accountKind: "person" });
    expect(person.accountKind).toBe("person");
    expect(person.name).toBe("Pat Homeowner");
    expect(person.contacts).toEqual([]);
    expect(person.callContactName).toBeNull();

    const namedBusiness = await createCustomer({ name: "Already A Business LLC", accountKind: "business" });
    expect(namedBusiness.name).toBe("Already A Business LLC");
    expect(namedBusiness.contacts).toEqual([]);
    expect(namedBusiness.callContactName).toBeNull();

    const rejected = await request(app).post("/api/customers").send({
      name: "Pat Homeowner",
      email: `${randomUUID()}@example.test`,
      phone: "555-0102",
      accountKind: "person",
      contacts: [{ name: "Someone Else", phone: "555-0103", isCallContact: true }],
    });
    expect(rejected.status).toBe(400);
  });

  it("shows the business as the customer and the marked contact as who to call", async () => {
    const business = await createCustomer({
      name: "Acme Lawn",
      email: `office-${randomUUID()}@acme.test`,
      phone: "555-1000",
      accountKind: "business",
      billingAddress: "1 Main St",
      contacts: [
        { name: "Bob Lee", phone: "555-0101", email: "bob@acme.test", role: "Site lead", isCallContact: false },
        { name: "Jane Smith", phone: "555-0100", email: "jane@acme.test", role: "Office manager", isCallContact: true },
      ],
    });
    expect(business.name).toBe("Acme Lawn");
    expect(business.callContactName).toBe("Jane Smith");
    expect(business.callContactPhone).toBe("555-0100");
    expect(business.contacts.map(contact => contact.name)).toEqual(["Bob Lee", "Jane Smith"]);

    const person = await createCustomer({ name: "Pat Homeowner Two" });
    const when = new Date("2026-06-15T15:00:00.000Z");
    await db.insert(jobsTable).values([
      { tenantId, title: "Acme visit", customerId: business.id, scheduledAt: when },
      { tenantId, title: "Pat visit", customerId: person.id, scheduledAt: when },
    ]);
    await db.insert(invoicesTable).values({ tenantId, invoiceNumber: `BC-${randomUUID()}`, customerId: business.id });
    await db.insert(estimatesTable).values({ tenantId, customerId: business.id });

    const jobs = await request(app).get("/api/jobs");
    expect(jobs.status, JSON.stringify(jobs.body)).toBe(200);
    const acmeJob = (jobs.body as Array<{ customerName: string | null; callContactName: string | null; title: string }>).find(job => job.title === "Acme visit");
    const patJob = (jobs.body as Array<{ customerName: string | null; callContactName: string | null; title: string }>).find(job => job.title === "Pat visit");
    expect(acmeJob?.customerName).toBe("Acme Lawn");
    expect(acmeJob?.callContactName).toBe("Jane Smith");
    expect(patJob?.customerName).toBe("Pat Homeowner Two");
    expect(patJob?.callContactName).toBeNull();

    const invoices = await request(app).get("/api/invoices");
    expect(invoices.status).toBe(200);
    const acmeInvoice = (invoices.body as Array<{ customerId: number; customerName: string | null; callContactName: string | null }>).find(invoice => invoice.customerId === business.id);
    expect(acmeInvoice?.customerName).toBe("Acme Lawn");
    expect(acmeInvoice?.callContactName).toBe("Jane Smith");

    const estimates = await request(app).get("/api/estimates");
    expect(estimates.status).toBe(200);
    const acmeEstimate = (estimates.body as Array<{ customerId: number; customerName: string | null; callContactName: string | null }>).find(estimate => estimate.customerId === business.id);
    expect(acmeEstimate?.customerName).toBe("Acme Lawn");
    expect(acmeEstimate?.callContactName).toBe("Jane Smith");
  });
});
