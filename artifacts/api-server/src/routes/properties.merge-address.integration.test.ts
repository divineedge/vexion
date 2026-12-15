import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

const RUN = !!process.env.DATABASE_URL;
const suite = RUN ? describe.sequential : describe.skip;

suite("merging customers collapses the same Ephraim address into one property", () => {
  let tenantId = 0;
  let userId = 0;
  let db!: typeof import("@workspace/db").db;
  let pool!: typeof import("@workspace/db").pool;
  let customersTable!: typeof import("@workspace/db").customersTable;
  let jobsTable!: typeof import("@workspace/db").jobsTable;
  let propertiesTable!: typeof import("@workspace/db").propertiesTable;
  let tenantsTable!: typeof import("@workspace/db").tenantsTable;
  let usersTable!: typeof import("@workspace/db").usersTable;

  beforeAll(async () => {
    const database = await import("@workspace/db");
    db = database.db;
    pool = database.pool;
    customersTable = database.customersTable;
    jobsTable = database.jobsTable;
    propertiesTable = database.propertiesTable;
    tenantsTable = database.tenantsTable;
    usersTable = database.usersTable;
    const { installCustomerMergeSchema } = await import("../lib/customerMerge");
    await installCustomerMergeSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_property_merge_address__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Merge Address Owner",
      email: `merge-address-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id });
    userId = user.id;
  });

  afterAll(async () => {
    if (!tenantId || !pool) return;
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

  it("keeps one Ephraim property and its satellite measurements", async () => {
    const { mergeCustomers } = await import("../lib/customerMerge");
    const [primary] = await db.insert(customersTable).values({
      tenantId, name: "Horseshoe Mountain Academy", email: `horseshoe-${randomUUID()}@example.test`, phone: "5550101",
    }).returning({ id: customersTable.id });
    const [source] = await db.insert(customersTable).values({
      tenantId, name: "Horseshoe duplicate", email: `horseshoe-dup-${randomUUID()}@example.test`, phone: "5550102",
    }).returning({ id: customersTable.id });
    const zones = [{ id: "lawn", label: "Front lawn", vertices: [[39.36, -111.58], [39.361, -111.58], [39.36, -111.581]] }];
    const [measured] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: primary.id,
      address: "68 North 180 West",
      city: "Ephraim",
      state: "UT",
      zip: "84627",
      measurementPolygons: zones,
      serviceableAreaSqft: 8400,
    }).returning({ id: propertiesTable.id });
    const [wording] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: source.id,
      address: "68 N 180 W",
      city: "Ephraim",
      state: "UT",
      zip: "84627",
    }).returning({ id: propertiesTable.id });
    const [job] = await db.insert(jobsTable).values({
      tenantId,
      customerId: source.id,
      propertyId: wording.id,
      title: "Measured visit",
      status: "completed",
      scheduledAt: new Date(),
      completedAt: new Date(),
    }).returning({ id: jobsTable.id });

    await mergeCustomers(tenantId, userId, primary.id, source.id);
    await mergeCustomers(tenantId, userId, primary.id, source.id);

    const rows = await db.select().from(propertiesTable).where(and(
      eq(propertiesTable.tenantId, tenantId),
      eq(propertiesTable.customerId, primary.id),
    ));
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(measured.id);
    expect(rows[0].serviceableAreaSqft).toBe(8400);
    expect(rows[0].measurementPolygons).toEqual(zones);
    const [moved] = await db.select({ propertyId: jobsTable.propertyId, customerId: jobsTable.customerId }).from(jobsTable).where(eq(jobsTable.id, job.id));
    expect(moved).toEqual({ propertyId: measured.id, customerId: primary.id });
  });
});
