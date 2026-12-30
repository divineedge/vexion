import { createHash, randomBytes } from "node:crypto";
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
  activityLogTable,
  aiEmployeeDraftsTable,
  customersTable,
  db,
  ensureAiEmployeeAccessSchema,
  pool,
  staffSessionsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import operationsRouter from "./operationsDashboard";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee draft withdraw and status", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let ownerSession = "";
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(apiRouter);
  app.use(aiRouter);
  app.use(operationsRouter);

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
        const name = `ai_draft_del_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Draft delete ${suffix}` }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Draft delete other ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-draft-del-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    ownerSession = randomBytes(32).toString("hex");
    await db.insert(staffSessionsTable).values({
      tenantId: tenant,
      userId: owner,
      tokenHash: createHash("sha256").update(ownerSession).digest("hex"),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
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

  it("lets the Bookkeeper list and look up its own drafts and withdraw only pending ones", async () => {
    const bookkeeper = await request(app).post("/ai-employees").send({ name: "Bookkeeper", jobRole: "office_manager" });
    const other = await request(app).post("/ai-employees").send({ name: "Other bot", jobRole: "technician" });
    expect(bookkeeper.status).toBe(201);
    expect((await request(app).patch(`/ai-employees/${bookkeeper.body.id}`).send({ areas: { customers: "draft" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${other.body.id}`).send({ areas: { customers: "draft" } })).status).toBe(200);

    const bot = asEmployee(bookkeeper.body.apiCode, bookkeeper.body.accessCode);
    const stranger = asEmployee(other.body.apiCode, other.body.accessCode);

    const pendingEmail = `pending-${suffix}@example.invalid`;
    const approvedEmail = `approved-${suffix}@example.invalid`;
    const rejectedEmail = `rejected-${suffix}@example.invalid`;
    const pending = await bot.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit",
      change: { action: "create", name: "Pending Pat", email: pendingEmail, phone: "555-0101" },
    });
    const toApprove = await bot.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit",
      change: { action: "create", name: "Approved Pat", email: approvedEmail, phone: "555-0102" },
    });
    const toReject = await bot.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit",
      change: { action: "create", name: "Rejected Pat", email: rejectedEmail, phone: "555-0103" },
    });
    expect(pending.status).toBe(200);
    const pendingId = pending.body.record.draftId as number;
    const approvedId = toApprove.body.record.draftId as number;
    const rejectedId = toReject.body.record.draftId as number;

    expect((await request(app).post(`/ai-employee-drafts/${approvedId}/approve`).set("x-staff-session", ownerSession)).status).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${rejectedId}/reject`).set("x-staff-session", ownerSession)).status).toBe(200);

    const listed = await bot.post("/ai-employee-api/v1/work").send({ area: "drafts", mode: "view" });
    expect(listed.status).toBe(200);
    expect(listed.body.record.drafts.map((row: { id: number }) => row.id).sort()).toEqual([pendingId, approvedId, rejectedId].sort());

    const pendingOnly = await bot.get("/ai-employee-api/v1/drafts?status=pending");
    expect(pendingOnly.body.drafts).toHaveLength(1);
    expect(pendingOnly.body.drafts[0].id).toBe(pendingId);
    expect(pendingOnly.body.drafts[0].status).toBe("pending");

    const approvedOnly = await bot.post("/ai-employee-api/v1/work").send({
      area: "drafts", mode: "view", change: { status: "approved" },
    });
    expect(approvedOnly.body.record.drafts).toHaveLength(1);
    expect(approvedOnly.body.record.drafts[0].status).toBe("approved");

    const rejectedOnly = await bot.get("/ai-employee-api/v1/drafts?status=rejected");
    expect(rejectedOnly.body.drafts[0].id).toBe(rejectedId);
    expect(rejectedOnly.body.drafts[0].status).toBe("rejected");

    const lookup = await bot.post("/ai-employee-api/v1/work").send({
      area: "drafts", mode: "view", recordId: pendingId,
    });
    expect(lookup.status).toBe(200);
    expect(lookup.body.record.draft.status).toBe("pending");
    expect((await bot.get(`/ai-employee-api/v1/drafts/${approvedId}`)).body.draft.status).toBe("approved");

    expect((await stranger.get(`/ai-employee-api/v1/drafts/${pendingId}`)).status).toBe(404);
    expect((await stranger.post("/ai-employee-api/v1/work").send({
      area: "drafts", mode: "edit", recordId: pendingId, change: { action: "withdraw" },
    })).status).toBe(404);

    const staffBefore = await request(app).get("/ai-employee-drafts").set("x-staff-session", ownerSession);
    expect(staffBefore.body.drafts.some((row: { id: number }) => row.id === pendingId)).toBe(true);
    const dashBefore = await request(app).get("/dashboard/operations").set("x-staff-session", ownerSession);
    expect(dashBefore.body.tasks.some((task: { source: string; sourceId: number }) => task.source === "ai_draft" && task.sourceId === pendingId)).toBe(true);

    const withdrawn = await bot.post("/ai-employee-api/v1/work").send({
      area: "drafts", mode: "edit", recordId: pendingId, change: { action: "withdraw" },
    });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.record.draft.status).toBe("withdrawn");

    const live = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.tenantId, tenant), eq(customersTable.email, pendingEmail),
    ));
    expect(live).toHaveLength(0);

    const statusAfter = await bot.get(`/ai-employee-api/v1/drafts/${pendingId}`);
    expect(statusAfter.body.draft.status).toBe("withdrawn");
    const withdrawnList = await bot.get("/ai-employee-api/v1/drafts?status=withdrawn");
    expect(withdrawnList.body.drafts.map((row: { id: number }) => row.id)).toContain(pendingId);

    const staffAfter = await request(app).get("/ai-employee-drafts").set("x-staff-session", ownerSession);
    expect(staffAfter.body.drafts.some((row: { id: number }) => row.id === pendingId)).toBe(false);
    const dashAfter = await request(app).get("/dashboard/operations").set("x-staff-session", ownerSession);
    expect(dashAfter.body.tasks.some((task: { source: string; sourceId: number }) => task.source === "ai_draft" && task.sourceId === pendingId)).toBe(false);

    expect((await request(app).post(`/ai-employee-drafts/${pendingId}/approve`).set("x-staff-session", ownerSession)).status).toBe(409);
    expect((await bot.post(`/ai-employee-api/v1/drafts/${approvedId}/withdraw`)).status).toBe(409);
    expect((await bot.post("/ai-employee-api/v1/work").send({
      area: "drafts", mode: "edit", recordId: rejectedId, change: { action: "delete" },
    })).status).toBe(409);

    const approvedLive = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.tenantId, tenant), eq(customersTable.email, approvedEmail),
    ));
    expect(approvedLive).toHaveLength(1);

    const logs = await db.select({ type: activityLogTable.type, entityId: activityLogTable.entityId }).from(activityLogTable).where(and(
      eq(activityLogTable.tenantId, tenant),
      eq(activityLogTable.type, "ai_draft_withdrawn"),
    ));
    expect(logs.some((row) => row.entityId === pendingId)).toBe(true);

    const foreign = await db.insert(aiEmployeeDraftsTable).values({
      tenantId: otherTenant,
      employeeId: bookkeeper.body.id,
      kind: "customer",
      status: "pending",
      payload: { name: "Other tenant", email: `other-${suffix}@example.invalid`, phone: "555-0199", recordKind: "customer" },
    }).returning();
    expect((await bot.get(`/ai-employee-api/v1/drafts/${foreign[0].id}`)).status).toBe(404);
  });
});
