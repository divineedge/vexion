import { randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  customersTable,
  db,
  ensureAiEmployeeAccessSchema,
  propertiesTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import customersRouter from "./customers";
import propertiesRouter from "./properties";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee property and customer archive drafts", () => {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  let tenantId = 0;
  let ownerId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenantId, verifiedUserId: ownerId });
    next();
  });
  app.use(customersRouter);
  app.use(propertiesRouter);
  app.use(aiRouter);
  app.use(apiRouter);

  const asOwner = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(ownerId) });
  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    await ensureAiEmployeeAccessSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `Archive drafts ${suffix}` }).returning();
    tenantId = tenant.id;
    ownerId = (await db.insert(usersTable).values({
      tenantId, name: "Owner", email: `owner-archive-${suffix}@example.invalid`, role: "company_owner",
    }).returning())[0].id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(propertiesTable).where(eq(propertiesTable.tenantId, tenantId)).catch(() => undefined);
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId)).catch(() => undefined);
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId)).catch(() => undefined);
  });

  async function quoteEmployee(areas: Record<string, string>) {
    const created = await request(app).post("/ai-employees").set(asOwner()).send({ name: `Quote ${randomBytes(2).toString("hex")}` });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await request(app).patch(`/ai-employees/${created.body.id}`).set(asOwner()).send({ areas })).status).toBe(200);
    return created.body as { id: number; apiCode: string; accessCode: string };
  }

  async function seedCustomerAndProperty() {
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name: `Archive Customer ${suffix}`,
      email: `archive-${suffix}-${randomBytes(2).toString("hex")}@example.invalid`,
      phone: "5550100652",
      recordKind: "customer",
    }).returning();
    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: customer.id,
      address: `652 Archive Lane ${suffix}`,
    }).returning();
    return { customer, property };
  }

  it("drafts a property delete without requiring a name and archives only after approval", async () => {
    const { property } = await seedCustomerAndProperty();
    const employee = await quoteEmployee({ properties: "draft" });

    const drafted = await asEmployee(employee.apiCode, employee.accessCode).post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "edit", recordId: property.id, change: { action: "delete" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.error).toBeUndefined();
    expect(JSON.stringify(drafted.body)).not.toContain("name is required");
    expect(drafted.body.record.status).toBe("pending");
    expect(drafted.body.record.action).toBe("delete");
    expect(drafted.body.record.draftId).toBeGreaterThan(0);

    const before = await request(app).get(`/properties/${property.id}`).set(asOwner());
    expect(before.status).toBe(200);
    expect(before.body.isArchived).toBe(false);

    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const after = await request(app).get(`/properties/${property.id}`).set(asOwner());
    expect(after.status).toBe(200);
    expect(after.body.isArchived).toBe(true);
  });

  it("keeps a property delete pending even when the employee has Write", async () => {
    const { property } = await seedCustomerAndProperty();
    const employee = await quoteEmployee({ properties: "edit" });
    const drafted = await asEmployee(employee.apiCode, employee.accessCode).post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "edit", recordId: property.id, change: { action: "delete" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    const live = await request(app).get(`/properties/${property.id}`).set(asOwner());
    expect(live.body.isArchived).toBe(false);
  });

  it("drafts a customer delete and archives only after approval", async () => {
    const { customer } = await seedCustomerAndProperty();
    const employee = await quoteEmployee({ customers: "draft" });
    const drafted = await asEmployee(employee.apiCode, employee.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customer.id, change: { action: "delete" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect(drafted.body.record.action).toBe("delete");

    const before = await request(app).get(`/customers/${customer.id}`).set(asOwner());
    expect(before.status).toBe(200);
    expect(before.body.archivedAt).toBeFalsy();

    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const after = await request(app).get(`/customers/${customer.id}`).set(asOwner());
    expect(after.status).toBe(200);
    expect(after.body.archivedAt).toBeTruthy();
  });

  it("keeps a customer delete pending even when the employee has Write", async () => {
    const { customer } = await seedCustomerAndProperty();
    const employee = await quoteEmployee({ customers: "edit" });
    const drafted = await asEmployee(employee.apiCode, employee.accessCode).post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customer.id, change: { action: "delete" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    const live = await request(app).get(`/customers/${customer.id}`).set(asOwner());
    expect(live.body.archivedAt).toBeFalsy();
  });

  it("lets the owner archive a property from the office API", async () => {
    const { property } = await seedCustomerAndProperty();
    const archived = await request(app).patch(`/properties/${property.id}`).set(asOwner()).send({ isArchived: true });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    expect(archived.body.isArchived).toBe(true);
  });
});
