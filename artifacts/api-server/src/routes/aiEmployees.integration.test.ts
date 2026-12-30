import { createHash, randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";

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

import { and, eq, sql } from "drizzle-orm";
import {
  aiProviderConnectionsTable,
  customersTable,
  db,
  equipmentTable,
  pool,
  staffSessionsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { checkPermission } from "../lib/rolePermissions";
import { requireVerifiedStaff } from "../lib/verifiedStaff";
import aiRouter from "./aiEmployees";
import authRouter from "./auth";
import settingsRouter from "./settings";

const SECRET = "sk-test-secret-key-1234";
const calls: Array<{ url: string; authorization: string | null; body: string }> = [];

describe("AI employee access", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let other = 0;
  let owner = 0;
  let office = 0;
  let otherOwner = 0;
  let employee = 0;
  let customerId = 0;
  let equipmentId = 0;
  let foreignEquipmentId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    const who = req.header("x-qa-user");
    Object.assign(req, {
      verifiedTenantId: who === "foreign" ? other : tenant,
      verifiedUserId: who === "office" ? office : who === "foreign" ? otherOwner : owner,
    });
    next();
  });
  app.use(aiRouter);
  app.use(settingsRouter);
  app.use(authRouter);
  app.get("/probe-staff", (req, res, next) => { void requireVerifiedStaff(req, res, next); }, (_req, res) => { res.json({ ok: true }); });

  const act = (id: number, body: object, who?: string) => {
    const req = request(app).post(`/ai-employees/${id}/act`).send({ provider: "openai", instruction: "Summarize this record", ...body });
    if (who) req.set("x-qa-user", who);
    return req;
  };

  beforeAll(async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(url), authorization: headers.get("authorization"), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ choices: [{ message: { content: "noted" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `ai_emp_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `AI employee ${suffix}` }).returning())[0].id;
    other = (await db.insert(tenantsTable).values({ name: `AI employee other ${suffix}` }).returning())[0].id;
    await db.execute(sql`
      UPDATE tenants SET role_permissions = ${JSON.stringify({
        ai_employee: {
          "pages.equipment": true,
          "actions.manageEquipment": true,
          "actions.editCustomers": true,
          "customers:read": true,
          "equipment:read": true,
        },
      })}::jsonb WHERE id = ${tenant}
    `);
    const addUser = async (tenantId: number, role: string, label: string) => (await db.insert(usersTable).values({
      tenantId, role, name: label, email: `${label}-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    owner = await addUser(tenant, "company_owner", "owner");
    office = await addUser(tenant, "office_manager", "office");
    otherOwner = await addUser(other, "company_owner", "other-owner");
    customerId = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Pat Secret", email: `pat-${suffix}@example.invalid`, phone: "555-0199", notes: "gate code 9999", company: "Original Co",
    }).returning())[0].id;
    equipmentId = (await db.insert(equipmentTable).values({
      tenantId: tenant, name: "Mower One", notes: "private equipment note", purchasePrice: 424242,
    }).returning())[0].id;
    foreignEquipmentId = (await db.insert(equipmentTable).values({
      tenantId: other, name: "Foreign Mower", notes: "foreign-secret-note",
    }).returning())[0].id;

    const created = await request(app).post("/ai-employees").send({ name: "Scheduler", email: `scheduler-${suffix}@example.invalid` });
    expect(created.status).toBe(201);
    expect(created.body.areas.equipment).toBe("none");
    expect(created.body.areas.customers).toBe("none");
    employee = created.body.id;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (client) {
      try { await client.query("ROLLBACK"); } finally { holder.connection = null; client.release(); await pool.end(); }
    }
  });

  it("keeps a new employee closed even when the shared role map is widened, and blocks a staff login", async () => {
    await expect(checkPermission(tenant, "ai_employee", "actions.manageEquipment")).resolves.toBe(false);
    calls.length = 0;
    const denied = await act(employee, { area: "equipment", mode: "view", recordId: equipmentId });
    expect(denied.status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(JSON.stringify(denied.body)).not.toContain("Mower One");

    const password = "correct-horse";
    await db.update(usersTable).set({ passwordHash: await bcrypt.hash(password, 4) }).where(eq(usersTable.id, employee));
    const login = await request(app).post("/auth/login").send({ email: `scheduler-${suffix}@example.invalid`, password });
    expect(login.status).toBe(403);
    const sessions = await db.select({ id: staffSessionsTable.id }).from(staffSessionsTable).where(eq(staffSessionsTable.userId, employee));
    expect(sessions).toHaveLength(0);

    const token = `ai-session-${suffix}`;
    await db.insert(staffSessionsTable).values({
      tenantId: tenant, userId: employee, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000),
    });
    expect((await request(app).get("/probe-staff").set("x-staff-session", token)).status).toBe(403);
    expect((await request(app).post("/settings/users").send({
      name: "Back door", email: `backdoor-${suffix}@example.invalid`, role: "ai_employee", password: "long-password",
    })).status).toBe(400);
    expect((await request(app).post("/ai-employees").set("x-qa-user", "office").send({
      name: "Nope", email: `nope-${suffix}@example.invalid`,
    })).status).toBe(403);
  });

  it("stores the provider key for this business only and does not return it", async () => {
    const connected = await request(app).put("/ai-providers/openai").send({ apiKey: SECRET, label: "Office" });
    expect(connected.status).toBe(200);
    expect(JSON.stringify(connected.body)).not.toContain(SECRET);
    expect(connected.body.hint).toContain("1234");
    expect(connected.body.apiKey).toBeUndefined();
    const listed = await request(app).get("/ai-providers");
    expect(JSON.stringify(listed.body)).not.toContain(SECRET);
    expect(listed.body.available.map((item: { id: string }) => item.id)).toEqual(["openai", "anthropic", "google", "grok", "custom"]);
    const grokSecret = "xai-test-secret-key-5678";
    const grok = await request(app).put("/ai-providers/grok").send({ apiKey: grokSecret, label: "Grok office" });
    expect(grok.status).toBe(200);
    expect(grok.body.provider).toBe("grok");
    expect(JSON.stringify(grok.body)).not.toContain(grokSecret);
    expect(grok.body.hint).toContain("5678");
    expect(grok.body.apiKey).toBeUndefined();
    const listedAfterGrok = await request(app).get("/ai-providers");
    expect(JSON.stringify(listedAfterGrok.body)).not.toContain(grokSecret);
    const [grokStored] = await db.select({
      ciphertext: aiProviderConnectionsTable.apiKeyEncrypted, tenantId: aiProviderConnectionsTable.tenantId,
    }).from(aiProviderConnectionsTable).where(and(
      eq(aiProviderConnectionsTable.tenantId, tenant), eq(aiProviderConnectionsTable.provider, "grok"),
    ));
    expect(grokStored.tenantId).toBe(tenant);
    expect(grokStored.ciphertext).not.toContain(grokSecret);
    const [stored] = await db.select({
      ciphertext: aiProviderConnectionsTable.apiKeyEncrypted, tenantId: aiProviderConnectionsTable.tenantId,
    }).from(aiProviderConnectionsTable).where(and(
      eq(aiProviderConnectionsTable.tenantId, tenant), eq(aiProviderConnectionsTable.provider, "openai"),
    ));
    expect(stored.tenantId).toBe(tenant);
    expect(stored.ciphertext).not.toContain(SECRET);
    expect((await request(app).put("/ai-providers/custom").send({ apiKey: SECRET, baseUrl: "http://evil.example/steal" })).status).toBe(400);
  });

  it("lets a view-only employee read one area and refuses edit and every other area", async () => {
    expect((await request(app).patch(`/ai-employees/${employee}`).send({ areas: { equipment: "view" } })).status).toBe(200);
    calls.length = 0;
    const edit = await act(employee, { area: "equipment", mode: "edit", recordId: equipmentId, change: { name: "Renamed" } });
    expect(edit.status).toBe(403);
    expect(calls).toHaveLength(0);
    const [still] = await db.select({ name: equipmentTable.name }).from(equipmentTable).where(eq(equipmentTable.id, equipmentId));
    expect(still.name).toBe("Mower One");

    calls.length = 0;
    const otherArea = await act(employee, { area: "customers", mode: "view", recordId: customerId });
    expect(otherArea.status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(JSON.stringify(otherArea.body)).not.toContain("Pat Secret");
    expect(JSON.stringify(otherArea.body)).not.toContain("gate code 9999");

    calls.length = 0;
    const view = await act(employee, { area: "equipment", mode: "view", recordId: equipmentId });
    expect(view.status).toBe(200);
    expect(view.body.record).toMatchObject({ id: equipmentId, name: "Mower One", type: "other", notes: "private equipment note" });
    expect(view.body.record.purchasePrice).toBeUndefined();
    expect(view.body.reply).toBe("noted");
    expect(JSON.stringify(view.body)).not.toContain(SECRET);
    expect(JSON.stringify(view.body)).not.toContain("424242");
    expect(JSON.stringify(view.body)).toContain("private equipment note");
    expect(JSON.stringify(view.body)).not.toContain("Pat Secret");
    expect(calls).toHaveLength(1);
    expect(calls[0].authorization).toBe(`Bearer ${SECRET}`);
    expect(calls[0].body).toContain("Mower One");
    expect(calls[0].body).toContain("private equipment note");
    expect(calls[0].body).not.toContain(SECRET);
    expect(calls[0].body).not.toContain("Pat Secret");
    expect(calls[0].body).not.toContain("424242");

    calls.length = 0;
    const foreign = await act(employee, { area: "equipment", mode: "view", recordId: foreignEquipmentId });
    expect(foreign.status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(JSON.stringify(foreign.body)).not.toContain("Foreign Mower");
  });

  it("does not give a second employee the first employee's area", async () => {
    const second = await request(app).post("/ai-employees").send({ name: "Second", email: `second-${suffix}@example.invalid` });
    expect(second.status).toBe(201);
    expect(second.body.areas.equipment).toBe("none");
    calls.length = 0;
    const denied = await act(second.body.id, { area: "equipment", mode: "view", recordId: equipmentId });
    expect(denied.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("refuses to call out when this business has no connected provider", async () => {
    expect((await request(app).delete("/ai-providers/openai")).status).toBe(204);
    calls.length = 0;
    const denied = await act(employee, { area: "equipment", mode: "view", recordId: equipmentId });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatch(/provider/i);
    expect(calls).toHaveLength(0);

    const elsewhere = await request(app).put("/ai-providers/openai").set("x-qa-user", "foreign").send({ apiKey: "sk-other-business-key-9999" });
    expect(elsewhere.status).toBe(200);
    calls.length = 0;
    const stillDenied = await act(employee, { area: "equipment", mode: "view", recordId: equipmentId });
    expect(stillDenied.status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(JSON.stringify(stillDenied.body)).not.toContain("sk-other-business-key-9999");
  });

  it("edits only after edit is turned on, and only the granted field", async () => {
    await request(app).put("/ai-providers/openai").send({ apiKey: SECRET });
    expect((await request(app).patch(`/ai-employees/${employee}`).send({ areas: { equipment: "edit" } })).body.areas).toMatchObject({
      equipment: "edit", customers: "none",
    });
    calls.length = 0;
    const edited = await act(employee, { area: "equipment", mode: "edit", recordId: equipmentId, change: { name: "Renamed" } });
    expect(edited.status).toBe(200);
    expect(edited.body.record.name).toBe("Renamed");
    expect(JSON.stringify(edited.body)).not.toContain("424242");
    const [row] = await db.select({ name: equipmentTable.name, notes: equipmentTable.notes, purchasePrice: equipmentTable.purchasePrice }).from(equipmentTable).where(eq(equipmentTable.id, equipmentId));
    expect(row).toMatchObject({ name: "Renamed", notes: "private equipment note", purchasePrice: 424242 });
    const customer = await act(employee, { area: "customers", mode: "edit", recordId: customerId, change: { company: "Taken Over" } });
    expect(customer.status).toBe(403);
    const [company] = await db.select({ company: customersTable.company }).from(customersTable).where(eq(customersTable.id, customerId));
    expect(company.company).toBe("Original Co");
    expect(calls.filter((call) => call.body.includes("Taken Over"))).toHaveLength(0);
  });
});
