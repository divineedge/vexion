import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { customersTable, db, pool, propertiesTable, tenantsTable, usersTable } from "@workspace/db";
import customersRouter from "./customers";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("customer list address", () => {
  let tenantId = 0;
  let userId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: userId, business_id: tenantId };
    next();
  });
  app.use("/api", customersRouter);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_customer_list_address__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "List Address Owner",
      email: `list-address-${randomUUID()}@example.test`,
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

  async function createCustomer(name: string, address: { physicalAddress?: string | null; physicalCity?: string | null; physicalState?: string | null; physicalZip?: string | null } = {}) {
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name,
      email: `${randomUUID()}@example.test`,
      phone: "5550100199",
      physicalAddress: address.physicalAddress ?? null,
      physicalCity: address.physicalCity ?? null,
      physicalState: address.physicalState ?? null,
      physicalZip: address.physicalZip ?? null,
    }).returning({ id: customersTable.id });
    return customer.id;
  }

  async function listed(name: string) {
    const response = await request(app).get("/api/customers").query({ q: name, activeOnly: "true" });
    expect(response.status).toBe(200);
    const item = response.body.items.find((row: { name: string }) => row.name === name);
    expect(item).toBeTruthy();
    return item as { listAddress: string | null; propertyCount: number };
  }

  it("shows the one active property and skips an archived sold property", async () => {
    const customerId = await createCustomer("List Address One", {
      physicalAddress: "100 Default Ave",
      physicalCity: "Boise",
      physicalState: "ID",
      physicalZip: "83702",
    });
    await db.insert(propertiesTable).values([
      { tenantId, customerId, address: "42 Transfer Lane", city: "Boise", state: "ID", zip: "83702", isArchived: false },
      { tenantId, customerId, address: "9 Sold Street", city: "Boise", state: "ID", zip: "83702", isArchived: true, archivedAt: new Date("2026-03-01T00:00:00Z") },
    ]);
    const item = await listed("List Address One");
    expect(item.propertyCount).toBe(1);
    expect(item.listAddress).toBe("42 Transfer Lane, Boise, ID 83702");
  });

  it("shows only the default address when the customer has more than one property", async () => {
    const customerId = await createCustomer("List Address Many", {
      physicalAddress: "100 Default Ave",
      physicalCity: "Boise",
      physicalState: "ID",
      physicalZip: "83702",
    });
    await db.insert(propertiesTable).values([
      { tenantId, customerId, address: "42 Transfer Lane", city: "Boise", state: "ID", zip: "83702", isArchived: false },
      { tenantId, customerId, address: "9 Other Street", city: "Meridian", state: "ID", zip: "83642", isArchived: false },
    ]);
    const item = await listed("List Address Many");
    expect(item.propertyCount).toBe(2);
    expect(item.listAddress).toBe("100 Default Ave, Boise, ID 83702");
  });

  it("does not show an archived sold property as the list address", async () => {
    const customerId = await createCustomer("List Address Sold", {
      physicalAddress: "9 Sold Street",
      physicalCity: "Boise",
      physicalState: "ID",
      physicalZip: "83702",
    });
    await db.insert(propertiesTable).values({
      tenantId,
      customerId,
      address: "9 Sold Street",
      city: "Boise",
      state: "ID",
      zip: "83702",
      isArchived: true,
      archivedAt: new Date("2026-03-01T00:00:00Z"),
    });
    const item = await listed("List Address Sold");
    expect(item.propertyCount).toBe(0);
    expect(item.listAddress).toBeNull();
  });
});
