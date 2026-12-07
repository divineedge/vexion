import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  customerOtpSessionsTable,
  customersTable,
  db,
  estimatesTable,
  jobsTable,
  pool,
  propertiesTable,
  propertyOwnershipHistoryTable,
  propertyServiceLogsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import customersRouter from "./customers";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("permanent delete of an inactive customer", () => {
  let tenantId = 0;
  let userId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: userId, business_id: tenantId };
    next();
  });
  app.use("/api", customersRouter);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).type("html").send("<!DOCTYPE html><html><body><pre>Internal Server Error</pre></body></html>");
    void error;
  });

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_inactive_customer_delete__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Delete Test Owner",
      email: `delete-owner-${randomUUID()}@example.test`,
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

  async function createCustomer(name: string) {
    const response = await request(app).post("/api/customers").send({
      name,
      email: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID()}@example.test`,
      phone: `555${randomUUID().replace(/\D/g, "").slice(0, 7).padEnd(7, "4")}`,
    });
    expect(response.status).toBe(201);
    const id = response.body.id as number;
    await db.update(customersTable).set({ archivedAt: new Date() }).where(eq(customersTable.id, id));
    return id;
  }

  it("deletes an inactive customer and the properties that only have service-log rows", async () => {
    const customerId = await createCustomer("[Inactive] 1");
    const [first, second] = await db.insert(propertiesTable).values([
      { tenantId, customerId, address: "308 South 100 West", city: "Mount Pleasant", state: "UT", zip: "84647" },
      { tenantId, customerId, address: "Second lot", city: "Mount Pleasant", state: "UT", zip: "84647" },
    ]).returning({ id: propertiesTable.id });
    await db.insert(propertyServiceLogsTable).values({
      tenantId,
      propertyId: first.id,
      serviceName: "Mow",
      performedAt: new Date("2024-06-01T15:00:00Z"),
    });
    await db.insert(propertyOwnershipHistoryTable).values({
      tenantId,
      propertyId: first.id,
      newCustomerId: customerId,
    });
    await db.insert(customerOtpSessionsTable).values({
      tenantId,
      customerId,
      email: "inactive@example.test",
      otpHash: "hash",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const keptId = await createCustomer("Kept neighbor");
    const [keptProperty] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: keptId,
      address: "Neighbor yard",
    }).returning({ id: propertiesTable.id });
    const [keptJob] = await db.insert(jobsTable).values({
      tenantId,
      customerId: keptId,
      propertyId: keptProperty.id,
      title: "Neighbor mow",
      scheduledAt: new Date("2026-04-01T15:00:00Z"),
    }).returning({ id: jobsTable.id });

    const response = await request(app).delete(`/api/customers/${customerId}`);

    expect(response.status).toBe(204);
    expect(response.text).not.toContain("Internal Server Error");
    expect(await db.select({ id: customersTable.id }).from(customersTable).where(eq(customersTable.id, customerId))).toHaveLength(0);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.customerId, customerId))).toHaveLength(0);
    expect(await db.select({ id: propertyServiceLogsTable.id }).from(propertyServiceLogsTable).where(eq(propertyServiceLogsTable.propertyId, first.id))).toHaveLength(0);
    expect(await db.select({ id: propertyOwnershipHistoryTable.id }).from(propertyOwnershipHistoryTable).where(eq(propertyOwnershipHistoryTable.propertyId, first.id))).toHaveLength(0);
    expect(await db.select({ id: customerOtpSessionsTable.id }).from(customerOtpSessionsTable).where(eq(customerOtpSessionsTable.customerId, customerId))).toHaveLength(0);
    expect(await db.select({ id: jobsTable.id }).from(jobsTable).where(eq(jobsTable.id, keptJob.id))).toHaveLength(1);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.id, keptProperty.id))).toHaveLength(1);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.id, second.id))).toHaveLength(0);
  });

  it("returns a JSON conflict and keeps an estimate instead of an HTML 500", async () => {
    const customerId = await createCustomer("[Inactive] estimate");
    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId,
      address: "Estimate yard",
    }).returning({ id: propertiesTable.id });
    const [estimate] = await db.insert(estimatesTable).values({
      tenantId,
      customerId,
      propertyId: property.id,
      total: 120,
    }).returning({ id: estimatesTable.id });

    const response = await request(app).delete(`/api/customers/${customerId}`);

    expect(response.status).toBe(409);
    expect(response.headers["content-type"]).toMatch(/json/);
    expect(response.text).not.toContain("Internal Server Error");
    expect(response.body).toMatchObject({ code: "customer_has_history", canHide: true });
    expect(response.body.error).toContain("related records still exist");
    expect(await db.select({ id: estimatesTable.id }).from(estimatesTable).where(eq(estimatesTable.id, estimate.id))).toHaveLength(1);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.id, property.id))).toHaveLength(1);
    expect(await db.select({ id: customersTable.id }).from(customersTable).where(eq(customersTable.id, customerId))).toHaveLength(1);
  });

  it("does not remove a transfer record that still belongs to another property", async () => {
    const previousId = await createCustomer("[Inactive] previous owner");
    const currentId = await createCustomer("Current owner");
    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: currentId,
      address: "Transferred yard",
    }).returning({ id: propertiesTable.id });
    const [history] = await db.insert(propertyOwnershipHistoryTable).values({
      tenantId,
      propertyId: property.id,
      previousCustomerId: previousId,
      newCustomerId: currentId,
    }).returning({ id: propertyOwnershipHistoryTable.id });

    const response = await request(app).delete(`/api/customers/${previousId}`);

    expect(response.status).toBe(409);
    expect(response.text).not.toContain("Internal Server Error");
    expect(await db.select({ id: propertyOwnershipHistoryTable.id }).from(propertyOwnershipHistoryTable).where(eq(propertyOwnershipHistoryTable.id, history.id))).toHaveLength(1);
    const [stillThere] = await db.select({ customerId: propertiesTable.customerId }).from(propertiesTable).where(eq(propertiesTable.id, property.id));
    expect(stillThere.customerId).toBe(currentId);
    expect(await db.select({ id: customersTable.id }).from(customersTable).where(eq(customersTable.id, previousId))).toHaveLength(1);
  });
});
