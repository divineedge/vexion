import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { customersTable, db, tenantsTable, usersTable } from "@workspace/db";
import { CRM_PLATFORM_OWNER_EMAIL } from "./crmPlatformOwner";
import {
  DIVINE_EDGE_SECONDARY_PHONE_MOVE,
  findDivineEdgeTenant,
  moveDivineEdgeBlankPrimarySecondaryPhones,
} from "./divineEdgeSecondaryPhoneMove";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("Divine Edge secondary phone move", () => {
  let divineTenantId = 0;
  let otherTenantId = 0;
  let ownerId = 0;
  let blankPrimaryId = 0;
  let filledPrimaryId = 0;
  let otherBlankId = 0;
  let laterBlankId = 0;

  beforeAll(async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS divine_edge_data_migrations (
      key text PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id),
      moved_count integer NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.execute(sql`DELETE FROM divine_edge_data_migrations WHERE key = ${DIVINE_EDGE_SECONDARY_PHONE_MOVE}`);
    await db.execute(sql`DELETE FROM users WHERE lower(email) = lower(${CRM_PLATFORM_OWNER_EMAIL})`);
    const [divine] = await db.insert(tenantsTable).values({ name: `__test_divine_edge_phone_${randomUUID()}` }).returning({ id: tenantsTable.id });
    const [other] = await db.insert(tenantsTable).values({ name: `__test_other_phone_${randomUUID()}` }).returning({ id: tenantsTable.id });
    divineTenantId = divine.id;
    otherTenantId = other.id;
    ownerId = (await db.insert(usersTable).values({
      tenantId: divineTenantId,
      name: "Divine Edge Owner",
      email: CRM_PLATFORM_OWNER_EMAIL,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id }))[0].id;
    await db.insert(usersTable).values({
      tenantId: otherTenantId,
      name: "Other Owner",
      email: `other-owner-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    });
    blankPrimaryId = (await db.insert(customersTable).values({
      tenantId: divineTenantId, name: "Blank Primary", email: `blank-${randomUUID()}@example.test`, phone: "", secondaryPhone: "555-0100",
    }).returning({ id: customersTable.id }))[0].id;
    filledPrimaryId = (await db.insert(customersTable).values({
      tenantId: divineTenantId, name: "Filled Primary", email: `filled-${randomUUID()}@example.test`, phone: "555-0111", secondaryPhone: "555-0199",
    }).returning({ id: customersTable.id }))[0].id;
    otherBlankId = (await db.insert(customersTable).values({
      tenantId: otherTenantId, name: "Other Blank", email: `other-blank-${randomUUID()}@example.test`, phone: "", secondaryPhone: "555-0122",
    }).returning({ id: customersTable.id }))[0].id;
  });

  afterAll(async () => {
    for (const tenantId of [divineTenantId, otherTenantId]) {
      if (!tenantId) continue;
      await db.execute(sql`DELETE FROM divine_edge_secondary_phone_moves WHERE tenant_id = ${tenantId}`);
      await db.execute(sql`DELETE FROM divine_edge_data_migrations WHERE tenant_id = ${tenantId}`);
      await db.delete(customersTable).where(sql`${customersTable.tenantId} = ${tenantId}`);
      await db.delete(usersTable).where(sql`${usersTable.tenantId} = ${tenantId}`);
      await db.execute(sql`
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'payroll_rates_immutable') THEN
            ALTER TABLE payroll_rates DISABLE TRIGGER payroll_rates_immutable;
          END IF;
        END $$
      `);
      await db.execute(sql`DELETE FROM payroll_rates WHERE tenant_id = ${tenantId}`);
      await db.execute(sql`
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'payroll_rates_immutable') THEN
            ALTER TABLE payroll_rates ENABLE TRIGGER payroll_rates_immutable;
          END IF;
        END $$
      `);
      await db.delete(tenantsTable).where(sql`${tenantsTable.id} = ${tenantId}`);
    }
  });

  it("skips the move when the named CRM owner sign-in is missing", async () => {
    await db.delete(usersTable).where(sql`lower(${usersTable.email}) = lower(${CRM_PLATFORM_OWNER_EMAIL})`);
    expect(await findDivineEdgeTenant()).toEqual({ found: false, reason: "missing" });
    expect(await moveDivineEdgeBlankPrimarySecondaryPhones()).toEqual({ status: "skipped", reason: "missing", moved: 0 });
    const untouched = await db.select().from(customersTable).where(sql`${customersTable.id} = ${blankPrimaryId}`);
    expect(untouched[0]).toMatchObject({ phone: "", secondaryPhone: "555-0100" });
    ownerId = (await db.insert(usersTable).values({
      tenantId: divineTenantId,
      name: "Divine Edge Owner",
      email: CRM_PLATFORM_OWNER_EMAIL,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id }))[0].id;
  });

  it("identifies Divine Edge from the named CRM owner sign-in", async () => {
    expect(await findDivineEdgeTenant()).toEqual({ found: true, tenantId: divineTenantId, userId: ownerId });
  });

  it("moves blank primary phones only for Divine Edge and keeps a backup", async () => {
    const result = await moveDivineEdgeBlankPrimarySecondaryPhones();
    expect(result).toEqual({ status: "applied", tenantId: divineTenantId, moved: 1 });

    const divineRows = await db.select().from(customersTable).where(sql`${customersTable.tenantId} = ${divineTenantId}`);
    expect(divineRows.find((row) => row.id === blankPrimaryId)).toMatchObject({ phone: "555-0100", secondaryPhone: null });
    expect(divineRows.find((row) => row.id === filledPrimaryId)).toMatchObject({ phone: "555-0111", secondaryPhone: "555-0199" });

    const other = await db.select().from(customersTable).where(sql`${customersTable.id} = ${otherBlankId}`);
    expect(other[0]).toMatchObject({ phone: "", secondaryPhone: "555-0122" });

    const backup = await db.execute<{
      customer_id: number;
      previous_phone: string;
      previous_secondary_phone: string;
      moved_phone: string;
    }>(sql`SELECT customer_id, previous_phone, previous_secondary_phone, moved_phone FROM divine_edge_secondary_phone_moves WHERE tenant_id = ${divineTenantId}`);
    expect(backup.rows).toEqual([{
      customer_id: blankPrimaryId,
      previous_phone: "",
      previous_secondary_phone: "555-0100",
      moved_phone: "555-0100",
    }]);
  });

  it("does not run a second time", async () => {
    laterBlankId = (await db.insert(customersTable).values({
      tenantId: divineTenantId, name: "Later Blank", email: `later-${randomUUID()}@example.test`, phone: "  ", secondaryPhone: "555-0133",
    }).returning({ id: customersTable.id }))[0].id;

    expect(await moveDivineEdgeBlankPrimarySecondaryPhones()).toEqual({ status: "already-applied", moved: 0 });
    const later = await db.select().from(customersTable).where(sql`${customersTable.id} = ${laterBlankId}`);
    expect(later[0]).toMatchObject({ phone: "  ", secondaryPhone: "555-0133" });

    const recorded = await db.execute<{ key: string; moved_count: number }>(sql`
      SELECT key, moved_count FROM divine_edge_data_migrations WHERE key = ${DIVINE_EDGE_SECONDARY_PHONE_MOVE}
    `);
    expect(recorded.rows).toEqual([{ key: DIVINE_EDGE_SECONDARY_PHONE_MOVE, moved_count: 1 }]);
  });
});
