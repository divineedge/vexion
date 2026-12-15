import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db, pool, tenantsTable, usersTable, customersTable } from "@workspace/db";
import customersRouter from "./customers";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("customer prepayment mark", () => {
  let tenantId = 0;
  let ownerId = 0;
  let techId = 0;
  let actorId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: actorId, business_id: tenantId };
    next();
  });
  app.use("/api", customersRouter);

  beforeAll(async () => {
    await pool.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS require_prepayment boolean NOT NULL DEFAULT false`);
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_customer_prepayment__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [owner] = await db.insert(usersTable).values({
      tenantId, name: "Prepay Owner", email: `prepay-owner-${randomUUID()}@example.test`, passwordHash: "mock", role: "company_owner",
    }).returning({ id: usersTable.id });
    const [tech] = await db.insert(usersTable).values({
      tenantId, name: "Prepay Tech", email: `prepay-tech-${randomUUID()}@example.test`, passwordHash: "mock", role: "technician",
    }).returning({ id: usersTable.id });
    ownerId = owner.id;
    techId = tech.id;
    actorId = ownerId;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId));
  });

  it("leaves a new customer unmarked, then saves the mark for office users only", async () => {
    const [customer] = await db.insert(customersTable).values({
      tenantId, name: "Unmarked start", email: "prepay@example.test", phone: "555",
    }).returning();
    expect(customer.requirePrepayment).toBe(false);
    actorId = ownerId;
    const loaded = await request(app).get(`/api/customers/${customer.id}`);
    expect(loaded.status).toBe(200);
    expect(loaded.body.requirePrepayment).toBe(false);
    actorId = techId;
    const denied = await request(app).patch(`/api/customers/${customer.id}`).send({ requirePrepayment: true });
    expect(denied.status).toBe(403);
    const [unchanged] = await db.select({ requirePrepayment: customersTable.requirePrepayment }).from(customersTable).where(eq(customersTable.id, customer.id));
    expect(unchanged.requirePrepayment).toBe(false);
    actorId = ownerId;
    const invalid = await request(app).patch(`/api/customers/${customer.id}`).send({ requirePrepayment: "yes" });
    expect(invalid.status).toBe(400);
    const saved = await request(app).patch(`/api/customers/${customer.id}`).send({ requirePrepayment: true });
    expect(saved.status).toBe(200);
    expect(saved.body.requirePrepayment).toBe(true);
    const cleared = await request(app).patch(`/api/customers/${customer.id}`).send({ requirePrepayment: false });
    expect(cleared.status).toBe(200);
    expect(cleared.body.requirePrepayment).toBe(false);
  });
});
