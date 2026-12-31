import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { customersTable, db, pool, propertiesTable, tenantsTable, usersTable } from "@workspace/db";
import customersRouter from "./customers";
import propertiesRouter from "./properties";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("directory cross search", () => {
  let tenantId = 0;
  let userId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: userId, business_id: tenantId };
    next();
  });
  app.use("/api", customersRouter);
  app.use("/api", propertiesRouter);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_directory_cross_search__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Cross Search Owner",
      email: `cross-search-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id });
    userId = user.id;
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

  async function createPerson(name: string, recordKind: "customer" | "lead") {
    const [person] = await db.insert(customersTable).values({
      tenantId,
      name,
      email: `${randomUUID()}@example.test`,
      phone: "5550100288",
      recordKind,
    }).returning({ id: customersTable.id });
    return person.id;
  }

  async function createProperty(customerId: number, address: string, city = "Boise") {
    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId,
      address,
      city,
      state: "ID",
      zip: "83702",
      isArchived: false,
    }).returning({ id: propertiesTable.id, address: propertiesTable.address });
    return property;
  }

  it("finds every matching property by the linked customer name and still finds by address", async () => {
    const customerId = await createPerson("Marisol CrossSearch", "customer");
    const otherId = await createPerson("Other Person", "customer");
    const first = await createProperty(customerId, "18 Cross Search Lane");
    const second = await createProperty(customerId, "90 Second Cross Court", "Meridian");
    await createProperty(otherId, "1 Unrelated Road");

    const byName = await request(app).get("/api/properties").query({ q: "Marisol CrossSearch" });
    expect(byName.status).toBe(200);
    const namedIds = (byName.body as Array<{ id: number }>).map(row => row.id);
    expect(namedIds).toEqual(expect.arrayContaining([first.id, second.id]));
    expect(namedIds).toHaveLength(2);

    const byAddress = await request(app).get("/api/properties").query({ q: "18 Cross Search" });
    expect(byAddress.status).toBe(200);
    expect((byAddress.body as Array<{ id: number }>).map(row => row.id)).toEqual([first.id]);
  });

  it("finds a property by the linked lead name", async () => {
    const leadId = await createPerson("Leadley CrossSearch", "lead");
    const property = await createProperty(leadId, "44 Lead Property Way");
    const found = await request(app).get("/api/properties").query({ q: "Leadley CrossSearch" });
    expect(found.status).toBe(200);
    expect((found.body as Array<{ id: number; customerName: string | null }>).some(row => row.id === property.id && row.customerName === "Leadley CrossSearch")).toBe(true);
  });

  it("finds a customer by a linked property address", async () => {
    const customerId = await createPerson("Address Lookup Customer", "customer");
    await createProperty(customerId, "77 Hidden Street Search");
    const found = await request(app).get("/api/customers").query({ q: "77 Hidden Street Search", activeOnly: "true", recordKind: "customer" });
    expect(found.status).toBe(200);
    expect(found.body.items.map((row: { id: number }) => row.id)).toContain(customerId);
    const missed = await request(app).get("/api/customers").query({ q: "No Such Street 999", activeOnly: "true", recordKind: "customer" });
    expect(missed.body.items.map((row: { id: number }) => row.id)).not.toContain(customerId);
  });

  it("finds a lead by a linked property address", async () => {
    const leadId = await createPerson("Address Lookup Lead", "lead");
    await createProperty(leadId, "12 Lead Address Search");
    const found = await request(app).get("/api/customers").query({ q: "12 Lead Address Search", activeOnly: "true", recordKind: "lead" });
    expect(found.status).toBe(200);
    expect(found.body.items.map((row: { id: number }) => row.id)).toContain(leadId);
  });
});
