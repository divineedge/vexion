import { randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ connection: null as any }));
vi.mock("@workspace/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@workspace/db")>();
  return {
    ...original,
    db: new Proxy(original.db, { get(target, key) {
      const current = holder.connection ?? target;
      const value = current[key];
      return typeof value === "function" ? value.bind(current) : value;
    } }),
  };
});

import { and, eq } from "drizzle-orm";
import {
  customersTable,
  db,
  ensureAiEmployeeAccessSchema,
  jobsTable,
  pool,
  propertiesTable,
  staffNotesTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import { ensureCustomerContactSchema } from "../lib/customerContacts";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee customer records", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let customerId = 0;
  let foreignCustomerId = 0;
  let propertyId = 0;
  let jobId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(aiRouter);
  app.use(apiRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    await ensureCustomerContactSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `ai_customer_${++savepoint}`;
        await client.query(`SAVEPOINT ${name}`);
        try {
          const result = await fn(holder.connection);
          await client.query(`RELEASE SAVEPOINT ${name}`);
          return result;
        } catch (error) {
          await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
          await client.query(`RELEASE SAVEPOINT ${name}`);
          throw error;
        }
      };
      const value = (target as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? value.bind(target) : value;
    } });

    tenant = (await db.insert(tenantsTable).values({ name: `Customer AI ${suffix}` }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Customer AI other ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-customer-ai-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    customerId = (await db.insert(customersTable).values({
      tenantId: tenant,
      name: "Pat Rivera",
      email: `pat-${suffix}@example.invalid`,
      phone: "555-0100",
      secondaryPhone: "555-0101",
      company: "Rivera Lawn",
      notes: "Side gate",
      tags: ["VIP"],
      billingAddress: "10 Main",
      physicalAddress: "12 Oak",
      totalSpend: 250,
      stripeCustomerId: "cus_secret",
      stripeDefaultPaymentMethodId: "pm_secret",
      referralShareToken: "share-secret",
    }).returning())[0].id;
    foreignCustomerId = (await db.insert(customersTable).values({
      tenantId: otherTenant,
      name: "Other Tenant",
      email: `other-${suffix}@example.invalid`,
      phone: "555-0199",
    }).returning())[0].id;
    propertyId = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId, address: "12 Oak", city: "Boise",
    }).returning())[0].id;
    jobId = (await db.insert(jobsTable).values({
      tenantId: tenant, customerId, propertyId, title: "Mow", status: "scheduled", scheduledAt: new Date("2026-12-30T16:00:00Z"), totalAmount: 80,
    }).returning())[0].id;
    await db.insert(staffNotesTable).values({
      tenantId: tenant, authorId: owner, entityType: "customer", entityId: customerId, body: "Prefers morning visits",
    });
  });

  afterAll(async () => {
    if (client) {
      try { await client.query("ROLLBACK"); } finally {
        holder.connection = null;
        client.release();
        await ensureAiEmployeeAccessSchema();
        await pool.end();
      }
    }
  });

  it("lets a granted employee view and edit the full customer record without secrets", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "Reader", jobRole: "office_manager" });
    const writer = await request(app).post("/ai-employees").send({ name: "Writer", jobRole: "office_manager" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Drafter", jobRole: "office_manager" });
    const closed = await request(app).post("/ai-employees").send({ name: "Closed", jobRole: "office_manager" });
    expect(reader.status).toBe(201);
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { customers: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({
      areas: { customers: "edit", properties: "view", jobs: "view" },
      reportAmounts: true,
    })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { customers: "draft" } })).status).toBe(200);

    const viewed = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: customerId,
    });
    expect(viewed.status).toBe(200);
    expect(viewed.body.record).toMatchObject({
      id: customerId,
      name: "Pat Rivera",
      phone: "555-0100",
      secondaryPhone: "555-0101",
      email: `pat-${suffix}@example.invalid`,
      notes: "Side gate",
      billingAddress: "10 Main",
      physicalAddress: "12 Oak",
    });
    expect(viewed.body.record.tags).toEqual(["VIP"]);
    expect(viewed.body.record.staffNotes[0].body).toBe("Prefers morning visits");
    expect(viewed.body.record.properties).toBeUndefined();
    expect(viewed.body.record.jobs).toBeUndefined();
    expect(viewed.body.record.totalSpend).toBeUndefined();
    expect(viewed.body.record.prepaidBalance).toBeUndefined();
    expect(JSON.stringify(viewed.body)).not.toContain("cus_secret");
    expect(JSON.stringify(viewed.body)).not.toContain("pm_secret");
    expect(JSON.stringify(viewed.body)).not.toContain("share-secret");

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: customerId,
    })).status).toBe(403);
    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customerId, change: { phone: "555-0111" },
    })).status).toBe(403);
    const foreign = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: foreignCustomerId,
    });
    expect(foreign.status).toBe(404);

    const full = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: customerId,
    });
    expect(full.status).toBe(200);
    expect(full.body.record.properties[0].address).toBe("12 Oak");
    expect(full.body.record.jobs[0].id).toBe(jobId);
    expect(full.body.record.jobs[0].totalAmount).toBe(80);
    expect(full.body.record.totalSpend).toBe(250);

    const edited = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customerId,
      change: { phone: "555-0142", secondaryPhone: "555-0198", notes: "Front gate", tags: ["VIP", "Morning"], staffNote: "Call first" },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.record.phone).toBe("555-0142");
    expect(edited.body.record.secondaryPhone).toBe("555-0198");
    expect(edited.body.record.notes).toBe("Front gate");
    const [live] = await db.select().from(customersTable).where(eq(customersTable.id, customerId));
    expect(live.phone).toBe("555-0142");
    const notes = await db.select().from(staffNotesTable).where(and(
      eq(staffNotesTable.tenantId, tenant), eq(staffNotesTable.entityId, customerId),
    ));
    expect(notes.some((note) => note.body === "Call first")).toBe(true);

    expect((await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customerId, change: { stripeDefaultPaymentMethodId: "pm_hack" },
    })).status).toBe(403);

    const drafted = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customerId, change: { company: "Draft Co" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.draft).toBe(true);
    const [still] = await db.select({ company: customersTable.company }).from(customersTable).where(eq(customersTable.id, customerId));
    expect(still.company).toBe("Rivera Lawn");
  });
});
