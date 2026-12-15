import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { customersTable, db, pool, propertiesTable, tenantsTable, usersTable } from "@workspace/db";
import customersRouter from "./customers";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("customer mailing address", () => {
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
    await pool.query(readFileSync(new URL("../../../../lib/db/drizzle/0129_customer_billing_property.sql", import.meta.url), "utf8"));
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_customer_mailing__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Mailing Owner",
      email: `mailing-${randomUUID()}@example.test`,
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

  async function propertyCount(customerId: number) {
    const rows = await db.select({ id: propertiesTable.id, address: propertiesTable.address }).from(propertiesTable)
      .where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, customerId)));
    return rows;
  }

  it("keeps an existing customer and property unchanged until staff choose a mailing address", async () => {
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name: "Existing mailing customer",
      email: `existing-${randomUUID()}@example.test`,
      phone: "5550100100",
      billingAddress: "PO Box 10",
      billingCity: "Austin",
      billingState: "TX",
      billingZip: "78701",
    }).returning({ id: customersTable.id });
    await db.insert(propertiesTable).values({
      tenantId,
      customerId: customer.id,
      address: "10 Service Rd",
      city: "Denver",
      state: "CO",
      zip: "80202",
    });
    await pool.query(readFileSync(new URL("../../../../lib/db/drizzle/0129_customer_billing_property.sql", import.meta.url), "utf8"));
    const [stored] = await db.select().from(customersTable).where(eq(customersTable.id, customer.id));
    expect(stored.billingAddress).toBe("PO Box 10");
    expect(stored.billingPropertyId).toBeNull();
    expect(await propertyCount(customer.id)).toEqual([expect.objectContaining({ address: "10 Service Rd" })]);
  });

  it("uses a chosen property and does not create another property", async () => {
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name: "Property mailing customer",
      email: `property-${randomUUID()}@example.test`,
      phone: "5550100101",
      billingAddress: "Old billing",
      physicalAddress: "Keep this service note",
    }).returning({ id: customersTable.id });
    const [service] = await db.insert(propertiesTable).values({
      tenantId, customerId: customer.id, address: "10 Service Rd", city: "Denver", state: "CO", zip: "80202",
    }).returning({ id: propertiesTable.id });
    const [other] = await db.insert(propertiesTable).values({
      tenantId, customerId: customer.id, address: "20 Oak St", city: "Boulder", state: "CO", zip: "80301",
    }).returning({ id: propertiesTable.id });
    const before = await propertyCount(customer.id);

    const chosen = await request(app).patch(`/api/customers/${customer.id}`).send({
      billingPropertyId: other.id,
      billingAddress: "PO Box 999",
      billingCity: "Chicago",
      billingState: "IL",
      billingZip: "60601",
    });
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
    expect(chosen.body.billingPropertyId).toBe(other.id);
    expect(chosen.body.billingAddress).toBe("20 Oak St");
    expect(chosen.body.billingCity).toBe("Boulder");
    expect(chosen.body.physicalAddress).toBe("Keep this service note");
    expect(await propertyCount(customer.id)).toEqual(before);

    const [otherCustomer] = await db.insert(customersTable).values({
      tenantId, name: "Other mailing customer", email: `other-${randomUUID()}@example.test`, phone: "5550100102",
    }).returning({ id: customersTable.id });
    const [foreign] = await db.insert(propertiesTable).values({
      tenantId, customerId: otherCustomer.id, address: "99 Foreign St", city: "Denver", state: "CO", zip: "80202",
    }).returning({ id: propertiesTable.id });
    const rejected = await request(app).patch(`/api/customers/${customer.id}`).send({ billingPropertyId: foreign.id });
    expect(rejected.status).toBe(400);
    const [still] = await db.select().from(customersTable).where(eq(customersTable.id, customer.id));
    expect(still.billingPropertyId).toBe(other.id);
    expect(still.billingAddress).toBe("20 Oak St");
    expect((await propertyCount(customer.id)).some(row => row.id === service.id)).toBe(true);
  });

  it("saves a typed address as billing only and does not create a property", async () => {
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name: "Billing only customer",
      email: `billing-${randomUUID()}@example.test`,
      phone: "5550100103",
    }).returning({ id: customersTable.id });
    await db.insert(propertiesTable).values({
      tenantId, customerId: customer.id, address: "10 Service Rd", city: "Denver", state: "CO", zip: "80202",
    });
    const saved = await request(app).patch(`/api/customers/${customer.id}`).send({
      billingPropertyId: null,
      billingAddress: "PO Box 500",
      billingCity: "Chicago",
      billingState: "IL",
      billingZip: "60601",
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.billingPropertyId).toBeNull();
    expect(saved.body.billingAddress).toBe("PO Box 500");
    expect(saved.body.billingCity).toBe("Chicago");
    expect(saved.body.billingState).toBe("IL");
    expect(saved.body.billingZip).toBe("60601");
    const properties = await propertyCount(customer.id);
    expect(properties).toHaveLength(1);
    expect(properties[0].address).toBe("10 Service Rd");
  });
});
