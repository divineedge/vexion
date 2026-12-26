import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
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
  aiEmployeeAccessCodesTable,
  customersTable,
  db,
  ensureAiEmployeeAccessSchema,
  externalConnectionsTable,
  pool,
  staffSessionsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import aiRouter from "./aiEmployees";
import hubRouter from "./aiEmployeeHub";
import apiRouter from "./aiEmployeeApi";
import authRouter from "./auth";
import externalRestRouter from "./externalRest";
import externalAccessRouter from "./externalAccess";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee access codes", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let owner = 0;
  let office = 0;
  let customerId = 0;
  let ownerSession = "";
  let officeSession = "";
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    const who = req.header("x-qa-user");
    Object.assign(req, {
      verifiedTenantId: tenant,
      verifiedUserId: who === "office" ? office : owner,
    });
    next();
  });
  app.use(apiRouter);
  app.use(externalRestRouter);
  app.use(authRouter);
  app.use(aiRouter);
  app.use(hubRouter);
  app.use(externalAccessRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    get: (path: string) => request(app).get(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `ai_codes_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `AI codes ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-codes-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    office = (await db.insert(usersTable).values({
      tenantId: tenant, role: "office_manager", name: "office", email: `office-codes-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    customerId = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Pat Secret", email: `pat-codes-${suffix}@example.invalid`, phone: "555-0199", company: "Original Co",
    }).returning())[0].id;
    ownerSession = randomBytes(32).toString("hex");
    officeSession = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await db.insert(staffSessionsTable).values([
      { tenantId: tenant, userId: owner, tokenHash: createHash("sha256").update(ownerSession).digest("hex"), expiresAt },
      { tenantId: tenant, userId: office, tokenHash: createHash("sha256").update(officeSession).digest("hex"), expiresAt },
    ]);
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

  it("issues different hashed codes per employee and keeps each credential inside that employee's grants", async () => {
    const first = await request(app).post("/ai-employees").send({
      name: "Reader", jobRole: "technician",
    });
    const second = await request(app).post("/ai-hub/employees").set("x-qa-user", "office").send({
      name: "Writer", jobRole: "office_manager",
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.apiCode).toMatch(/^eac_/);
    expect(first.body.accessCode).toMatch(/^aea_/);
    expect(second.body.apiCode).not.toBe(first.body.apiCode);
    expect(second.body.accessCode).not.toBe(first.body.accessCode);
    expect(JSON.stringify(first.body)).not.toMatch(/apiKey|providerKey|sk-/);

    const listed = await request(app).get("/ai-employees");
    expect(JSON.stringify(listed.body)).not.toContain(first.body.apiCode);
    expect(JSON.stringify(listed.body)).not.toContain(first.body.accessCode);
    expect(listed.body.employees.find((row: { id: number }) => row.id === first.body.id).credentials.active).toBe(true);

    const [storedApi] = await db.select({
      tokenHash: externalConnectionsTable.tokenHash, employeeId: externalConnectionsTable.employeeId,
    }).from(externalConnectionsTable).where(eq(externalConnectionsTable.employeeId, first.body.id));
    expect(storedApi.tokenHash).toBe(createHash("sha256").update(first.body.apiCode).digest("hex"));
    expect(storedApi.tokenHash).not.toContain(first.body.apiCode);
    const [storedAccess] = await db.select({
      accessCodeHash: aiEmployeeAccessCodesTable.accessCodeHash,
    }).from(aiEmployeeAccessCodesTable).where(eq(aiEmployeeAccessCodesTable.employeeId, first.body.id));
    expect(storedAccess.accessCodeHash).toBe(createHash("sha256").update(first.body.accessCode).digest("hex"));

    expect((await request(app).patch(`/ai-employees/${first.body.id}`).send({ areas: { customers: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-hub/employees/${second.body.id}`).set("x-qa-user", "office").send({
      areas: { customers: "draft" },
    })).status).toBe(200);

    const reader = asEmployee(first.body.apiCode, first.body.accessCode);
    const writer = asEmployee(second.body.apiCode, second.body.accessCode);

    const me = await reader.get("/ai-employee-api/v1/me");
    expect(me.status).toBe(200);
    expect(me.body.employeeId).toBe(first.body.id);
    expect(me.body.areas.customers).toBe("view");
    expect(JSON.stringify(me.body)).not.toContain(first.body.apiCode);

    const viewed = await reader.post("/ai-employee-api/v1/work").send({ area: "customers", mode: "view", recordId: customerId });
    expect(viewed.status).toBe(200);
    expect(viewed.body.record.name).toBe("Pat Secret");

    expect((await reader.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customerId, change: { company: "Nope" },
    })).status).toBe(403);
    expect((await reader.post("/ai-employee-api/v1/work").send({
      employeeId: second.body.id, area: "customers", mode: "view", recordId: customerId,
    })).status).toBe(403);

    const mixed = await request(app).get("/ai-employee-api/v1/me")
      .set("authorization", `Bearer ${first.body.apiCode}`)
      .set("x-access-code", second.body.accessCode);
    expect(mixed.status).toBe(401);

    const drafted = await writer.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit",
      change: { action: "create", name: "Draft Code", email: `draft-code-${suffix}@example.invalid`, phone: "555-0101", company: "Draft Co" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.draft).toBe(true);
    const live = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.tenantId, tenant), eq(customersTable.email, `draft-code-${suffix}@example.invalid`),
    ));
    expect(live).toHaveLength(0);

    const writerView = await writer.post("/ai-employee-api/v1/work").send({ area: "jobs", mode: "view", recordId: 1 });
    expect(writerView.status).toBe(403);

    const password = "correct-horse";
    await db.update(usersTable).set({ passwordHash: await bcrypt.hash(password, 4) }).where(eq(usersTable.id, first.body.id));
    const [readerRow] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, first.body.id));
    const login = await request(app).post("/auth/login").send({ email: readerRow.email, password });
    expect(login.status).toBe(403);
  });

  it("lets an office admin rotate one employee's codes without changing the other employee", async () => {
    const first = await request(app).post("/ai-employees").send({ name: "Rotate A" });
    const second = await request(app).post("/ai-employees").send({ name: "Rotate B" });
    expect((await request(app).patch(`/ai-employees/${first.body.id}`).send({ areas: { customers: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${second.body.id}`).send({ areas: { customers: "view" } })).status).toBe(200);

    const rotated = await request(app).post(`/ai-hub/employees/${first.body.id}/credentials/rotate`)
      .set("x-qa-user", "office").send({ target: "both" });
    expect(rotated.status).toBe(200);
    expect(rotated.body.apiCode).toMatch(/^eac_/);
    expect(rotated.body.accessCode).toMatch(/^aea_/);
    expect(rotated.body.apiCode).not.toBe(first.body.apiCode);

    expect((await asEmployee(first.body.apiCode, first.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(401);
    expect((await asEmployee(rotated.body.apiCode, rotated.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(200);
    expect((await asEmployee(second.body.apiCode, second.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(200);

    const apiOnly = await request(app).post(`/ai-employees/${first.body.id}/credentials/rotate`).send({ target: "api" });
    expect(apiOnly.status).toBe(200);
    expect(apiOnly.body.apiCode).toMatch(/^eac_/);
    expect(apiOnly.body.accessCode).toBeUndefined();
    expect((await asEmployee(rotated.body.apiCode, rotated.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(401);
    expect((await asEmployee(apiOnly.body.apiCode, rotated.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(200);

    expect((await request(app).post(`/ai-employees/${first.body.id}/credentials/revoke`)).status).toBe(200);
    expect((await asEmployee(apiOnly.body.apiCode, rotated.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(403);
    expect((await asEmployee(second.body.apiCode, second.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(200);

    const reissued = await request(app).post(`/ai-hub/employees/${first.body.id}/credentials`).set("x-qa-user", "office");
    expect(reissued.status).toBe(201);
    expect((await asEmployee(reissued.body.apiCode, reissued.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(200);
    expect((await asEmployee(second.body.apiCode, second.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(200);
  });

  it("creates an AI employee without an email and keeps an existing stored email", async () => {
    const created = await request(app).post("/ai-employees").send({ name: "No Email Needed", jobRole: "technician" });
    expect(created.status).toBe(201);
    expect(created.body.name).toBe("No Email Needed");
    expect(created.body.apiCode).toMatch(/^eac_/);
    expect(created.body.accessCode).toMatch(/^aea_/);

    const [stored] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, created.body.id));
    expect(stored.email).toMatch(/@ai\.invalid$/);

    const keptEmail = `kept-${suffix}@example.invalid`;
    const existing = await request(app).post("/ai-hub/employees").set("x-qa-user", "office").send({
      name: "Existing Email Row", email: keptEmail, jobRole: "office_manager",
    });
    expect(existing.status).toBe(201);
    const [kept] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, existing.body.id));
    expect(kept.email).toBe(keptEmail);

    const listed = await request(app).get("/ai-employees");
    expect(listed.body.employees.find((row: { id: number }) => row.id === created.body.id).name).toBe("No Email Needed");
    expect(listed.body.employees.find((row: { id: number }) => row.id === existing.body.id).email).toBe(keptEmail);

    const renamed = await request(app).patch(`/ai-employees/${created.body.id}`).send({ displayName: "Renamed Without Email" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe("Renamed Without Email");
    const [afterRename] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, created.body.id));
    expect(afterRename.email).toBe(stored.email);
  });

  it("creates codes later for an employee who does not have them yet", async () => {
    const passwordHash = await bcrypt.hash("unused-ai-employee", 4);
    const [employee] = await db.insert(usersTable).values({
      tenantId: tenant, role: "ai_employee", name: "Hub Legacy", email: `hub-legacy-${suffix}@ai.invalid`, passwordHash, isActive: true,
    }).returning();
    const created = await request(app).post(`/ai-hub/employees/${employee.id}/credentials`).set("x-qa-user", "office");
    expect(created.status).toBe(201);
    expect(created.body.apiCode).toMatch(/^eac_/);
    expect(created.body.accessCode).toMatch(/^aea_/);
    expect(created.body.credentials.active).toBe(true);

    const listed = await request(app).get("/external-access/connections").set("x-staff-session", ownerSession);
    expect(listed.status).toBe(200);
    const row = listed.body.find((item: { employeeId: number | null }) => item.employeeId === employee.id);
    expect(row?.employeeName).toBe("Hub Legacy");

    const revoked = await request(app).post(`/external-access/connections/${row.id}/revoke`).set("x-staff-session", officeSession);
    expect(revoked.status).toBe(200);
    expect((await asEmployee(created.body.apiCode, created.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(403);
  });

  it("lists AI employee codes in Settings API access and lets an office admin disconnect them", async () => {
    const created = await request(app).post("/ai-hub/employees").set("x-qa-user", "office").send({ name: "Settings Bot" });
    expect(created.status).toBe(201);
    expect(created.body.apiCode).toMatch(/^eac_/);
    expect(created.body.accessCode).toMatch(/^aea_/);

    const listed = await request(app).get("/external-access/connections").set("x-staff-session", ownerSession);
    expect(listed.status).toBe(200);
    const row = listed.body.find((item: { employeeId: number | null }) => item.employeeId === created.body.id);
    expect(row).toBeTruthy();
    expect(row.employeeName).toBe("Settings Bot");
    expect(row.name).toContain("Settings Bot");
    expect(JSON.stringify(listed.body)).not.toContain(created.body.apiCode);
    expect(JSON.stringify(listed.body)).not.toContain(created.body.accessCode);

    const officeListed = await request(app).get("/external-access/connections").set("x-staff-session", officeSession);
    expect(officeListed.status).toBe(200);
    expect(officeListed.body.some((item: { employeeId: number | null }) => item.employeeId === created.body.id)).toBe(true);
    expect(officeListed.body.every((item: { employeeId: number | null }) => item.employeeId != null)).toBe(true);

    expect((await asEmployee(created.body.apiCode, created.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(200);
    const revoked = await request(app).post(`/external-access/connections/${row.id}/revoke`).set("x-staff-session", officeSession);
    expect(revoked.status).toBe(200);
    expect(revoked.body.employeeName).toBe("Settings Bot");
    expect((await asEmployee(created.body.apiCode, created.body.accessCode).get("/ai-employee-api/v1/me")).status).toBe(403);

    const after = await request(app).get("/ai-hub").set("x-qa-user", "office");
    expect(after.body.employees.find((item: { id: number }) => item.id === created.body.id).credentials.active).toBe(false);
  });

  it("does not let an employee API code open the business-wide external API", async () => {
    const created = await request(app).post("/ai-employees").send({
      name: "Bound",
    });
    const external = await request(app).get("/external/v1/me").set("authorization", `Bearer ${created.body.apiCode}`);
    expect(external.status).toBe(403);
  });
});
