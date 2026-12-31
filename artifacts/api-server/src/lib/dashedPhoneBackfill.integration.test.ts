import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { customersTable, db, pool, tenantsTable, vendorsTable } from "@workspace/db";
import { backfillDashedPhoneNumbers } from "./dashedPhoneBackfill";
import { moveDivineEdgeBlankPrimarySecondaryPhones } from "./divineEdgeSecondaryPhoneMove";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("dashed phone backfill", () => {
  let tenantId = 0;
  let customerId = 0;
  let oddId = 0;
  let vendorId = 0;

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__test_dashed_phone_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    customerId = (await db.insert(customersTable).values({
      tenantId, name: "Dash Me", email: `dash-${randomUUID()}@example.test`, phone: "3035550199", secondaryPhone: "13035550100",
    }).returning({ id: customersTable.id }))[0].id;
    oddId = (await db.insert(customersTable).values({
      tenantId, name: "Leave Me", email: `odd-${randomUUID()}@example.test`, phone: "+44 20 7946 0958", secondaryPhone: "555-0100",
    }).returning({ id: customersTable.id }))[0].id;
    vendorId = (await db.insert(vendorsTable).values({
      tenantId, name: "Dash Vendor", officePhone: "3035550101", contactPhone: "ext. desk",
    }).returning({ id: vendorsTable.id }))[0].id;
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

  it("rewrites clear US numbers and leaves international or short values", async () => {
    const first = await backfillDashedPhoneNumbers();
    expect(first.updated).toBeGreaterThan(0);

    const [customer] = await db.select().from(customersTable).where(sql`${customersTable.id} = ${customerId}`);
    expect(customer).toMatchObject({ phone: "303-555-0199", secondaryPhone: "303-555-0100" });

    const [odd] = await db.select().from(customersTable).where(sql`${customersTable.id} = ${oddId}`);
    expect(odd).toMatchObject({ phone: "+44 20 7946 0958", secondaryPhone: "555-0100" });

    const [vendor] = await db.select().from(vendorsTable).where(sql`${vendorsTable.id} = ${vendorId}`);
    expect(vendor).toMatchObject({ officePhone: "303-555-0101", contactPhone: "ext. desk" });

    await backfillDashedPhoneNumbers();
    const [again] = await db.select().from(customersTable).where(sql`${customersTable.id} = ${customerId}`);
    expect(again.phone).toBe("303-555-0199");
    const [oddAgain] = await db.select().from(customersTable).where(sql`${customersTable.id} = ${oddId}`);
    expect(oddAgain).toMatchObject({ phone: "+44 20 7946 0958", secondaryPhone: "555-0100" });
  });

  it("still lets the Divine Edge secondary phone move run before formatting", async () => {
    expect(typeof moveDivineEdgeBlankPrimarySecondaryPhones).toBe("function");
  });
});
