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

import { eq } from "drizzle-orm";
import {
  customersTable,
  db,
  ensureAiEmployeeAccessSchema,
  pool,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { applyAreaLevels } from "../lib/aiEmployeeAccess";
import { chatContext } from "../lib/aiEmployeeChat";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import { installAutopaySchema } from "../lib/autopaySchema";
import { installVendorCategoriesSchema } from "../lib/vendorCategories";
import { ensureCustomerContactSchema } from "../lib/customerContacts";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee phone access", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let customerId = 0;
  let leadId = 0;
  let foreignLeadId = 0;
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
    await installAutopaySchema();
    await installVendorCategoriesSchema();
    await ensureCustomerContactSchema();
    await ensureAiEmployeeAccessSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `ai_phone_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Phone AI ${suffix}` }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Phone AI other ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-phone-ai-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    customerId = (await db.insert(customersTable).values({
      tenantId: tenant,
      name: "Pat Rivera",
      email: `pat-phone-${suffix}@example.invalid`,
      phone: "555-0100",
      secondaryPhone: "555-0101",
      recordKind: "customer",
      stripeCustomerId: "cus_phone_secret",
    }).returning())[0].id;
    leadId = (await db.insert(customersTable).values({
      tenantId: tenant,
      name: "Lee Nguyen",
      email: `lee-phone-${suffix}@example.invalid`,
      phone: "555-0120",
      secondaryPhone: "555-0121",
      recordKind: "lead",
      engagement: "warm",
    }).returning())[0].id;
    foreignLeadId = (await db.insert(customersTable).values({
      tenantId: otherTenant,
      name: "Other Lead",
      email: `other-lead-${suffix}@example.invalid`,
      phone: "555-0199",
      recordKind: "lead",
    }).returning())[0].id;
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

  it("lets granted employees see, edit, and create customer and lead phone numbers", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "Reader", jobRole: "office_manager" });
    const writer = await request(app).post("/ai-employees").send({ name: "Writer", jobRole: "office_manager" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Drafter", jobRole: "office_manager" });
    const closed = await request(app).post("/ai-employees").send({ name: "Closed", jobRole: "office_manager" });
    expect(reader.status).toBe(201);
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({
      areas: { customers: "view", leads: "view" },
    })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({
      areas: { customers: "edit", leads: "edit" },
    })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({
      areas: { customers: "draft", leads: "draft" },
    })).status).toBe(200);

    const customerList = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view",
    });
    expect(customerList.status).toBe(200);
    const listedCustomer = (customerList.body.record.records as Array<Record<string, unknown>>).find((row) => row.id === customerId);
    expect(listedCustomer).toMatchObject({ phone: "555-0100", secondaryPhone: "555-0101" });
    expect(JSON.stringify(customerList.body)).not.toContain("cus_phone_secret");

    const leadList = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "view",
    });
    expect(leadList.status).toBe(200);
    const listedLead = (leadList.body.record.leads as Array<Record<string, unknown>>).find((row) => row.id === leadId);
    expect(listedLead).toMatchObject({
      id: leadId, name: "Lee Nguyen", phone: "555-0120", secondaryPhone: "555-0121", recordKind: "lead",
    });

    const leadView = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "view", recordId: leadId,
    });
    expect(leadView.status).toBe(200);
    expect(leadView.body.record).toMatchObject({
      id: leadId, phone: "555-0120", secondaryPhone: "555-0121", email: `lee-phone-${suffix}@example.invalid`,
    });

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "view", recordId: leadId,
    })).status).toBe(403);
    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "edit", recordId: leadId, change: { phone: "555-0130" },
    })).status).toBe(403);
    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "view", recordId: foreignLeadId,
    })).status).toBe(404);
    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: leadId,
    })).status).toBe(404);
    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "view", recordId: customerId,
    })).status).toBe(404);

    const edited = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "edit", recordId: leadId,
      change: { phone: "555-0142", secondaryPhone: "555-0198" },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.record.phone).toBe("555-0142");
    expect(edited.body.record.secondaryPhone).toBe("555-0198");
    const [liveLead] = await db.select().from(customersTable).where(eq(customersTable.id, leadId));
    expect(liveLead.phone).toBe("555-0142");
    expect(liveLead.secondaryPhone).toBe("555-0198");

    const drafted = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "edit", recordId: leadId, change: { phone: "555-0166" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.draft).toBe(true);
    expect(drafted.body.record.kind).toBe("lead_update");
    const [stillLead] = await db.select({ phone: customersTable.phone }).from(customersTable).where(eq(customersTable.id, leadId));
    expect(stillLead.phone).toBe("555-0142");
    const approvedLead = await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`);
    expect(approvedLead.status).toBe(200);
    const [approvedLive] = await db.select({ phone: customersTable.phone }).from(customersTable).where(eq(customersTable.id, leadId));
    expect(approvedLive.phone).toBe("555-0166");

    const createdCustomer = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit",
      change: {
        action: "create", name: "New Customer", email: `new-customer-${suffix}@example.invalid`,
        phone: "555-0200", secondaryPhone: "555-0201",
      },
    });
    expect(createdCustomer.status).toBe(200);
    expect(createdCustomer.body.record.phone).toBe("555-0200");
    expect(createdCustomer.body.record.secondaryPhone).toBe("555-0201");
    if (createdCustomer.body.record.draft) {
      const approvedCustomer = await request(app).post(`/ai-employee-drafts/${createdCustomer.body.record.draftId}/approve`);
      expect(approvedCustomer.status).toBe(200);
      const [liveCustomer] = await db.select().from(customersTable).where(eq(customersTable.id, approvedCustomer.body.liveId));
      expect(liveCustomer.phone).toBe("555-0200");
      expect(liveCustomer.secondaryPhone).toBe("555-0201");
      expect(liveCustomer.recordKind).toBe("customer");
    }

    const createdLead = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "edit",
      change: {
        action: "create", name: "New Lead", email: `new-lead-${suffix}@example.invalid`,
        phone: "555-0210", secondaryPhone: "555-0211",
      },
    });
    expect(createdLead.status).toBe(200);
    expect(createdLead.body.record.phone).toBe("555-0210");
    if (createdLead.body.record.draft) {
      const approvedNewLead = await request(app).post(`/ai-employee-drafts/${createdLead.body.record.draftId}/approve`);
      expect(approvedNewLead.status).toBe(200);
      const [liveNewLead] = await db.select().from(customersTable).where(eq(customersTable.id, approvedNewLead.body.liveId));
      expect(liveNewLead.phone).toBe("555-0210");
      expect(liveNewLead.secondaryPhone).toBe("555-0211");
      expect(liveNewLead.recordKind).toBe("lead");
    }

    const draftedCreate = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "leads", mode: "edit",
      change: {
        action: "create", name: "Draft Lead", email: `draft-lead-${suffix}@example.invalid`,
        phone: "555-0220", secondaryPhone: "555-0221",
      },
    });
    expect(draftedCreate.status).toBe(200);
    expect(draftedCreate.body.record.draft).toBe(true);
    expect(draftedCreate.body.record.phone).toBe("555-0220");
    const pendingLead = await db.select({ id: customersTable.id }).from(customersTable).where(eq(customersTable.email, `draft-lead-${suffix}@example.invalid`));
    expect(pendingLead).toHaveLength(0);

    const grants = applyAreaLevels({}, { customers: "view", leads: "view" });
    expect(grants.ok).toBe(true);
    if (!grants.ok) return;
    const ask = await chatContext({ tenantId: tenant, grants: grants.grants });
    const askCustomers = (ask.customers as { records?: Array<Record<string, unknown>> }).records ?? [];
    const askLeads = (ask.leads as { records?: Array<Record<string, unknown>> }).records ?? [];
    const askCustomer = askCustomers.find((row) => row.id === customerId);
    const askLead = askLeads.find((row) => row.id === leadId);
    expect(askCustomer).toMatchObject({ phone: "555-0100", secondaryPhone: "555-0101" });
    expect(askLead).toMatchObject({ phone: "555-0166", secondaryPhone: "555-0198" });
  });
});
