import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  callDispatchNotesTable,
  customersTable,
  db,
  ensureAiEmployeeAccessSchema,
  pool,
  propertiesTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import customersRouter from "./customers";
import propertiesRouter from "./properties";
import callDispatchNotesRouter from "./callDispatchNotes";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("call and dispatch notes", () => {
  let tenantId = 0;
  let ownerId = 0;
  let customerId = 0;
  let propertyId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: ownerId, business_id: tenantId },
      verifiedTenantId: tenantId,
      verifiedUserId: ownerId,
    });
    next();
  });
  app.use("/api", customersRouter);
  app.use("/api", propertiesRouter);
  app.use("/api", callDispatchNotesRouter);
  app.use(aiRouter);
  app.use(apiRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    await ensureAiEmployeeAccessSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `__test_call_dispatch_notes_${randomUUID()}__` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [owner] = await db.insert(usersTable).values({
      tenantId,
      name: "Notes Owner",
      email: `notes-owner-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id });
    ownerId = owner.id;
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name: "Rolling Notes Customer",
      email: `${randomUUID()}@example.test`,
      phone: "5550100999",
      notes: "Keep this customer note field",
    }).returning({ id: customersTable.id });
    customerId = customer.id;
    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId,
      address: "88 Rolling Notes Way",
      city: "Boise",
      state: "ID",
      zip: "83702",
      notes: "Keep this property note field",
    }).returning({ id: propertiesTable.id });
    propertyId = property.id;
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

  it("keeps every call and dispatch note on the customer and the property", async () => {
    const first = await request(app).post("/api/call-dispatch-notes").send({
      kind: "call", customerId, body: "First call about gate code ALPHA-NOTE",
    });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      kind: "call",
      targetType: "customer",
      customerId,
      propertyId: null,
      body: "First call about gate code ALPHA-NOTE",
      authorName: "Notes Owner",
    });
    expect(first.body.createdAt).toBeTruthy();

    const second = await request(app).post("/api/call-dispatch-notes").send({
      kind: "dispatch", customerId, body: "Second dispatch note BRAVO-NOTE",
    });
    expect(second.status).toBe(201);

    const propertyCall = await request(app).post("/api/call-dispatch-notes").send({
      kind: "call", propertyId, body: "Property call CHARLIE-NOTE",
    });
    expect(propertyCall.status).toBe(201);
    expect(propertyCall.body).toMatchObject({
      kind: "call",
      targetType: "property",
      customerId,
      propertyId,
      propertyAddress: "88 Rolling Notes Way",
    });

    const propertyDispatch = await request(app).post("/api/call-dispatch-notes").send({
      kind: "dispatch", propertyId, body: "Property dispatch DELTA-NOTE",
    });
    expect(propertyDispatch.status).toBe(201);

    const customerNotes = await request(app).get("/api/call-dispatch-notes").query({ customerId });
    expect(customerNotes.status).toBe(200);
    expect(customerNotes.body).toHaveLength(4);
    expect(customerNotes.body.map((row: { body: string }) => row.body)).toEqual(expect.arrayContaining([
      "First call about gate code ALPHA-NOTE",
      "Second dispatch note BRAVO-NOTE",
      "Property call CHARLIE-NOTE",
      "Property dispatch DELTA-NOTE",
    ]));

    const propertyNotes = await request(app).get("/api/call-dispatch-notes").query({ propertyId });
    expect(propertyNotes.body).toHaveLength(2);

    const [customer] = await db.select({ notes: customersTable.notes }).from(customersTable).where(eq(customersTable.id, customerId));
    const [property] = await db.select({ notes: propertiesTable.notes }).from(propertiesTable).where(eq(propertiesTable.id, propertyId));
    expect(customer.notes).toBe("Keep this customer note field");
    expect(property.notes).toBe("Keep this property note field");
  });

  it("finds customers and properties from the owner search by note text", async () => {
    const customers = await request(app).get("/api/customers").query({ q: "ALPHA-NOTE", activeOnly: "true", recordKind: "all" });
    expect(customers.status).toBe(200);
    expect(customers.body.items.map((row: { id: number }) => row.id)).toContain(customerId);

    const missed = await request(app).get("/api/customers").query({ q: "NO-SUCH-NOTE-TEXT", activeOnly: "true", recordKind: "all" });
    expect(missed.body.items.map((row: { id: number }) => row.id)).not.toContain(customerId);

    const properties = await request(app).get("/api/properties").query({ q: "CHARLIE-NOTE" });
    expect(properties.status).toBe(200);
    expect((properties.body as Array<{ id: number }>).map((row) => row.id)).toContain(propertyId);

    const dispatchCustomers = await request(app).get("/api/customers").query({ q: "DELTA-NOTE", recordKind: "all" });
    expect(dispatchCustomers.body.items.map((row: { id: number }) => row.id)).toContain(customerId);
    const dispatchProperties = await request(app).get("/api/properties").query({ q: "DELTA-NOTE" });
    expect((dispatchProperties.body as Array<{ id: number }>).map((row) => row.id)).toContain(propertyId);
  });

  it("lets an AI employee with the notes permission add and read every note field, and blocks one without it", async () => {
    const allowed = await request(app).post("/ai-employees").send({ name: "Notes Writer" });
    const blocked = await request(app).post("/ai-employees").send({ name: "Notes Closed" });
    const customersOnly = await request(app).post("/ai-employees").send({ name: "Customers Only" });
    expect(allowed.status).toBe(201);
    expect((await request(app).patch(`/ai-employees/${allowed.body.id}`).send({ areas: { callDispatchNotes: "edit" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${customersOnly.body.id}`).send({ areas: { customers: "edit" } })).status).toBe(200);

    const denied = await asEmployee(blocked.body.apiCode, blocked.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "callDispatchNotes", mode: "edit", change: { kind: "call", customerId, body: "Should not save" },
    });
    expect(denied.status).toBe(403);

    const customersDenied = await asEmployee(customersOnly.body.apiCode, customersOnly.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "callDispatchNotes", mode: "view",
    });
    expect(customersDenied.status).toBe(403);

    const added = await asEmployee(allowed.body.apiCode, allowed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "callDispatchNotes",
      mode: "edit",
      change: { kind: "dispatch", propertyId, body: "AI dispatch ECHO-NOTE" },
    });
    expect(added.status).toBe(200);
    expect(added.body.record).toMatchObject({
      kind: "dispatch",
      targetType: "property",
      propertyId,
      customerId,
      body: "AI dispatch ECHO-NOTE",
      authorName: "Notes Writer",
    });
    expect(added.body.record.createdAt).toBeTruthy();
    expect(added.body.record.authorId).toBe(allowed.body.id);

    const listed = await asEmployee(allowed.body.apiCode, allowed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "callDispatchNotes", mode: "view",
    });
    expect(listed.status).toBe(200);
    expect(listed.body.record.total).toBe(listed.body.record.records.length);
    expect(listed.body.record.records.length).toBeGreaterThanOrEqual(5);
    const sample = listed.body.record.records.find((row: { body: string }) => row.body === "AI dispatch ECHO-NOTE");
    expect(sample).toMatchObject({
      kind: "dispatch",
      body: "AI dispatch ECHO-NOTE",
      authorName: "Notes Writer",
      customerId,
      propertyId,
      targetType: "property",
      propertyAddress: "88 Rolling Notes Way",
      customerName: "Rolling Notes Customer",
    });
    expect(sample.createdAt).toBeTruthy();
    expect(sample.authorId).toBeTruthy();
    expect(sample.id).toBeTruthy();

    const stillThere = await db.select().from(callDispatchNotesTable);
    expect(stillThere.some((row) => row.body === "First call about gate code ALPHA-NOTE")).toBe(true);
  });
});
