import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { db, pool, tenantsTable, usersTable } from "@workspace/db";
import customersRouter from "./customers";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("dashed phone writes and search", () => {
  let tenantId = 0;
  let userId = 0;
  let customerId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: userId, business_id: tenantId };
    next();
  });
  app.use("/api", customersRouter);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__test_phone_write_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    userId = (await db.insert(usersTable).values({
      tenantId, name: "Phone Owner", email: `phone-owner-${randomUUID()}@example.test`, passwordHash: "mock", role: "company_owner",
    }).returning({ id: usersTable.id }))[0].id;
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

  it("stores a typed US number with dashes and finds it without dashes", async () => {
    const created = await request(app).post("/api/customers").send({
      name: "Dash Customer",
      email: `dash-customer-${randomUUID()}@example.test`,
      phone: "3035550199",
      secondaryPhone: "+1 (303) 555-0100",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.phone).toBe("303-555-0199");
    expect(created.body.secondaryPhone).toBe("303-555-0100");
    customerId = created.body.id;

    const listed = await request(app).get("/api/customers").query({ q: "3035550199" });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const items = Array.isArray(listed.body) ? listed.body : listed.body.items;
    expect(items.some((row: { id: number }) => row.id === customerId)).toBe(true);
  });

  it("leaves an international number unchanged", async () => {
    const created = await request(app).post("/api/customers").send({
      name: "London Customer",
      email: `london-${randomUUID()}@example.test`,
      phone: "+44 20 7946 0958",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.phone).toBe("+44 20 7946 0958");
  });
});
