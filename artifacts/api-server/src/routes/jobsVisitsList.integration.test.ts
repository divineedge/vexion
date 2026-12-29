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

import {
  customersTable,
  db,
  jobsTable,
  pool,
  propertiesTable,
  tenantsTable,
  usersTable,
  visitsTable,
} from "@workspace/db";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import jobsRouter from "./jobs";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("jobs and visits lists with status and date filters", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let customerId = 0;
  let propertyId = 0;
  let completedJob = 0;
  let cancelledJob = 0;
  let otherJob = 0;
  let completedVisit = 0;
  let upcomingVisit = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(aiRouter);
  app.use(apiRouter);
  app.use(jobsRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `jobs_visits_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Jobs ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-jobs-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    customerId = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Pat List", email: `pat-jobs-${suffix}@example.invalid`, phone: "555-0101",
    }).returning())[0].id;
    propertyId = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId, address: "10 Main St",
    }).returning())[0].id;
    completedJob = (await db.insert(jobsTable).values({
      tenantId: tenant, customerId, propertyId, title: "Finished mow", status: "completed",
      scheduledAt: new Date("2026-12-10T18:00:00.000Z"), totalAmount: 80, source: "staff",
    }).returning())[0].id;
    cancelledJob = (await db.insert(jobsTable).values({
      tenantId: tenant, customerId, propertyId, title: "Cancelled trim", status: "cancelled",
      scheduledAt: new Date("2026-12-12T18:00:00.000Z"), totalAmount: 40, source: "staff",
    }).returning())[0].id;
    await db.insert(jobsTable).values({
      tenantId: tenant, customerId, propertyId, title: "January mow", status: "scheduled",
      scheduledAt: new Date("2027-01-08T18:00:00.000Z"), totalAmount: 90, source: "staff",
    });
    otherJob = (await db.insert(jobsTable).values({
      tenantId: otherTenant, title: "Other business job", status: "completed",
      scheduledAt: new Date("2026-12-10T18:00:00.000Z"), totalAmount: 999, source: "staff",
    }).returning())[0].id;
    upcomingVisit = (await db.insert(visitsTable).values({
      tenantId: tenant, customerId, propertyId, assigneeId: owner, purpose: "Site check",
      visitMode: "scheduled", scheduledAt: new Date("2026-12-11T18:00:00.000Z"),
    }).returning())[0].id;
    completedVisit = (await db.insert(visitsTable).values({
      tenantId: tenant, customerId, propertyId, assigneeId: owner, purpose: "Finished walk",
      visitMode: "scheduled", scheduledAt: new Date("2026-12-09T18:00:00.000Z"),
      completedAt: new Date("2026-12-09T19:00:00.000Z"),
    }).returning())[0].id;
    await db.insert(visitsTable).values({
      tenantId: otherTenant, purpose: "Other visit", visitMode: "scheduled",
      scheduledAt: new Date("2026-12-11T18:00:00.000Z"),
    });
  });

  afterAll(async () => {
    if (client) {
      try { await client.query("ROLLBACK"); } finally {
        holder.connection = null;
        client.release();
        await pool.end();
      }
    }
  });

  it("lists jobs and visits by status and date, keeps tenant isolation, and hides dollars until allowed", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "Dispatch List" });
    const closed = await request(app).post("/ai-employees").send({ name: "Closed List" });
    expect(reader.status).toBe(201);
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({
      areas: { jobs: "view", visits: "view" },
    })).status).toBe(200);

    const api = asEmployee(reader.body.apiCode, reader.body.accessCode);
    const closedApi = asEmployee(closed.body.apiCode, closed.body.accessCode);

    const jobs = await api.post("/ai-employee-api/v1/work").send({
      area: "jobs", mode: "view",
      change: { status: "completed", startDate: "2026-12-01", endDate: "2026-12-31" },
    });
    expect(jobs.status).toBe(200);
    expect(jobs.body.record.records.map((row: { id: number }) => row.id)).toEqual([completedJob]);
    expect(jobs.body.record.records[0].totalAmount).toBeUndefined();
    expect(jobs.body.record.records.some((row: { id: number }) => row.id === otherJob)).toBe(false);

    const cancelled = await api.post("/ai-employee-api/v1/work").send({
      area: "jobs", mode: "view", change: { status: "cancelled" },
    });
    expect(cancelled.body.record.records.map((row: { id: number }) => row.id)).toEqual([cancelledJob]);

    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ reportAmounts: true })).status).toBe(200);
    const priced = await api.post("/ai-employee-api/v1/work").send({
      area: "jobs", mode: "view", change: { status: "completed", startDate: "2026-12-01", endDate: "2026-12-31" },
    });
    expect(priced.body.record.records[0].totalAmount).toBe(80);

    const visits = await api.post("/ai-employee-api/v1/work").send({
      area: "visits", mode: "view",
      change: { status: "completed", startDate: "2026-12-01", endDate: "2026-12-31" },
    });
    expect(visits.status).toBe(200);
    expect(visits.body.record.records.map((row: { id: number }) => row.id)).toEqual([completedVisit]);

    const upcoming = await api.post("/ai-employee-api/v1/work").send({
      area: "visits", mode: "view", change: { status: "upcoming", startDate: "2026-12-01", endDate: "2026-12-31" },
    });
    expect(upcoming.body.record.records.map((row: { id: number }) => row.id)).toEqual([upcomingVisit]);

    expect((await closedApi.post("/ai-employee-api/v1/work").send({ area: "jobs", mode: "view" })).status).toBe(403);
    expect((await api.post("/ai-employee-api/v1/work").send({
      area: "jobs", mode: "view", change: { status: "completed" }, tenantId: otherTenant,
    })).status).toBe(403);

    const officeJobs = await request(app).get("/jobs").query({ status: "cancelled" });
    expect(officeJobs.status).toBe(200);
    expect(officeJobs.body.map((row: { id: number }) => row.id)).toContain(cancelledJob);
  });
});
