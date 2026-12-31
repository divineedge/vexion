import { randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const holder = { connection: null as any };
import { vi } from "vitest";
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
  aiEmployeeDraftsTable,
  customersTable,
  db,
  estimatesTable,
  pool,
  propertiesTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import hubRouter from "./aiEmployeeHub";
import aiRouter from "./aiEmployees";

describe("AI employees hub", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let owner = 0;
  let office = 0;
  let tech = 0;
  let employee = 0;
  let liveCustomer = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    const who = req.header("x-qa-user");
    Object.assign(req, {
      verifiedTenantId: tenant,
      verifiedUserId: who === "office" ? office : who === "tech" ? tech : owner,
    });
    next();
  });
  app.use(aiRouter);
  app.use(hubRouter);

  beforeAll(async () => {
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `ai_hub_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `AI hub ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-hub-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    office = (await db.insert(usersTable).values({
      tenantId: tenant, role: "office_manager", name: "office", email: `office-hub-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    tech = (await db.insert(usersTable).values({
      tenantId: tenant, role: "technician", name: "tech", email: `tech-hub-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    liveCustomer = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Live Customer", email: `live-hub-${suffix}@example.invalid`, phone: "555-0100",
    }).returning())[0].id;
    const created = await request(app).post("/ai-hub/employees").set("x-qa-user", "office").send({
      name: "Hub Writer", email: `hub-writer-${suffix}@example.invalid`, jobRole: "technician",
    });
    expect(created.status).toBe(201);
    expect(created.body.role).toBe("ai_employee");
    employee = created.body.id;
  });

  afterAll(async () => {
    if (client) {
      try { await client.query("ROLLBACK"); } finally { holder.connection = null; client.release(); await pool.end(); }
    }
  });

  it("lets office admin open the hub and refuses a technician", async () => {
    expect((await request(app).get("/ai-hub").set("x-qa-user", "tech")).status).toBe(403);
    const hub = await request(app).get("/ai-hub").set("x-qa-user", "office");
    expect(hub.status).toBe(200);
    expect(hub.body.employees.some((row: { id: number }) => row.id === employee)).toBe(true);
    expect(hub.body.drafts).toBeUndefined();
    expect(hub.body.allDrafts).toBeUndefined();
    expect(JSON.stringify(hub.body)).not.toMatch(/source code|api[_-]?key/i);
  });

  it("lists a property draft from the live property row without dropping owner fields", async () => {
    const [property] = await db.insert(propertiesTable).values({
      tenantId: tenant,
      customerId: liveCustomer,
      address: "19 Review Lane",
      city: "Denver",
      state: "CO",
      zip: "80202",
      notes: "Gate on the left",
    }).returning();
    const [draft] = await db.insert(aiEmployeeDraftsTable).values({
      tenantId: tenant,
      employeeId: employee,
      kind: "area_change",
      status: "pending",
      targetId: property.id,
      payload: { area: "properties", recordId: property.id, notes: "Gate code 12", before: { notes: "Gate on the left" } },
    }).returning();
    const listed = await request(app).get("/ai-employee-drafts").set("x-qa-user", "office");
    expect(listed.status).toBe(200);
    const row = listed.body.drafts.find((item: { id: number }) => item.id === draft.id);
    expect(row.payload.notes).toBe("Gate code 12");
    expect(row.review.items[0].fields.some((field: { key: string; before: unknown; after: unknown }) => (
      field.key === "notes" && field.before === "Gate on the left" && field.after === "Gate code 12"
    ))).toBe(true);
    expect(row.review.items[0].payload.notes).toBe("Gate code 12");
    expect(row.review.items[0].stale).toBe(false);
    await db.update(propertiesTable).set({ notes: "Gate moved" }).where(eq(propertiesTable.id, property.id));
    const afterLiveChange = await request(app).get("/ai-employee-drafts").set("x-qa-user", "office");
    const stale = afterLiveChange.body.drafts.find((item: { id: number }) => item.id === draft.id);
    expect(stale.review.items[0].stale).toBe(true);
  });

  it("saves an answer, adds it to a playbook, and exports markdown", async () => {
    const asked = await request(app).post("/ai-hub/questions").set("x-qa-user", "office").send({
      kind: "missing_rule", employeeId: employee, question: "Which gate rule should I follow?",
    });
    expect(asked.status).toBe(201);
    const saved = await request(app).post(`/ai-hub/questions/${asked.body.id}/answer`).set("x-qa-user", "office").send({
      answer: "Use the left gate after 5.",
    });
    expect(saved.status).toBe(200);
    expect(saved.body.status).toBe("answered");
    const sop = await request(app).post(`/ai-hub/questions/${asked.body.id}/add-to-sop`).set("x-qa-user", "office");
    expect(sop.status).toBe(200);
    expect(sop.body.sop.body).toContain("Use the left gate after 5.");

    const created = await request(app).post("/ai-hub/sops").send({
      title: "External quote follow-up",
      body: "Call the customer the next business day.",
      source: "external",
      category: "quotes",
    });
    expect(created.status).toBe(201);
    const filtered = await request(app).get("/ai-hub/sops?source=external");
    expect(filtered.body.sops.some((row: { title: string }) => row.title === "External quote follow-up")).toBe(true);
    const exported = await request(app).get("/ai-hub/sops/export?source=external");
    expect(exported.status).toBe(200);
    expect(exported.text).toContain("# Playbooks");
    expect(exported.text).toContain("External quote follow-up");
    expect((await request(app).patch(`/ai-hub/sops/${created.body.id}`).send({ body: "Call the same day." })).status).toBe(200);
    expect((await request(app).delete(`/ai-hub/sops/${created.body.id}`)).status).toBe(204);
  });

  it("edits a draft customer and quote, then converts them into live records", async () => {
    const [customerDraft] = await db.insert(aiEmployeeDraftsTable).values({
      tenantId: tenant,
      employeeId: employee,
      kind: "customer",
      status: "pending",
      payload: { name: "Draft Hub", email: `draft-hub-${suffix}@example.invalid`, phone: "555-0111", recordKind: "customer" },
    }).returning();
    const edited = await request(app).patch(`/ai-employee-drafts/${customerDraft.id}`).set("x-qa-user", "office").send({
      name: "Draft Hub Edited", email: `draft-hub-${suffix}@example.invalid`, phone: "555-0111",
    });
    expect(edited.status).toBe(200);
    expect(edited.body.payload.name).toBe("Draft Hub Edited");
    const converted = await request(app).post(`/ai-employee-drafts/${customerDraft.id}/convert`).set("x-qa-user", "office");
    expect(converted.status).toBe(200);
    expect(converted.body.liveId).toBeGreaterThan(0);
    const [live] = await db.select().from(customersTable).where(eq(customersTable.id, converted.body.liveId));
    expect(live.name).toBe("Draft Hub Edited");

    const [quoteDraft] = await db.insert(aiEmployeeDraftsTable).values({
      tenantId: tenant,
      employeeId: employee,
      kind: "estimate",
      status: "pending",
      payload: {
        customerId: liveCustomer, notes: null, description: "Hub quote", total: 70, subtotal: 70, tax: 0, status: "draft",
        lineItems: [{ description: "Hub quote", quantity: 1, qty: 1, unitPrice: 70, total: 70 }],
      },
    }).returning();
    const quoteEdit = await request(app).patch(`/ai-employee-drafts/${quoteDraft.id}`).send({
      customerId: liveCustomer, total: 85, description: "Hub quote edited",
    });
    expect(quoteEdit.status).toBe(200);
    expect(quoteEdit.body.payload.total).toBe(85);
    const quoteConverted = await request(app).post(`/ai-employee-drafts/${quoteDraft.id}/convert`);
    expect(quoteConverted.status).toBe(200);
    const [estimate] = await db.select().from(estimatesTable).where(and(
      eq(estimatesTable.id, quoteConverted.body.liveId), eq(estimatesTable.tenantId, tenant),
    ));
    expect(estimate.total).toBe(85);
  });

  it("keeps the AI employee role and refuses a password or staff role", async () => {
    expect((await request(app).patch(`/ai-hub/employees/${employee}`).send({ role: "office_manager" })).status).toBe(400);
    expect((await request(app).patch(`/ai-hub/employees/${employee}`).send({ password: "nope" })).status).toBe(400);
    const [row] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, employee));
    expect(row.role).toBe("ai_employee");
  });
});
