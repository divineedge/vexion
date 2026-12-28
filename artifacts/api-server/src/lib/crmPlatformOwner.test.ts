import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool, tenantsTable, usersTable, platformOwnersTable, platformBillingAuditTable } from "@workspace/db";
import { CRM_PLATFORM_OWNER_EMAIL, grantCrmPlatformOwnerIfPresent } from "./crmPlatformOwner";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("CRM platform owner grant", () => {
  let tenantId = 0;
  const hash = "$2b$10$" + "a".repeat(53);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "CRM owner grant fixture" }).returning();
    tenantId = tenant.id;
  });

  afterAll(async () => {
    await db.delete(platformOwnersTable).where(sql`user_id IN (SELECT id FROM users WHERE tenant_id=${tenantId})`);
    await db.delete(platformBillingAuditTable).where(sql`actor_user_id IN (SELECT id FROM users WHERE tenant_id=${tenantId})`);
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId));
    await pool.end();
  });

  it("does not invent a login when the named account is missing", async () => {
    await db.delete(usersTable).where(sql`lower(${usersTable.email})=lower(${CRM_PLATFORM_OWNER_EMAIL})`);
    const before = await db.select({ id: usersTable.id }).from(usersTable);
    expect(await grantCrmPlatformOwnerIfPresent()).toEqual({ granted: false, reason: "missing" });
    const after = await db.select({ id: usersTable.id }).from(usersTable);
    expect(after).toHaveLength(before.length);
    const created = await db.select().from(usersTable).where(sql`lower(${usersTable.email})=lower(${CRM_PLATFORM_OWNER_EMAIL})`);
    expect(created).toHaveLength(0);
  });

  it("grants an existing real-password account and refuses a demo password", async () => {
    const [demo] = await db.insert(usersTable).values({
      tenantId, name: "Demo CRM owner", email: CRM_PLATFORM_OWNER_EMAIL, role: "company_owner", passwordHash: "mock",
    }).returning();
    expect(await grantCrmPlatformOwnerIfPresent()).toEqual({ granted: false, reason: "no-real-password" });
    expect(await db.select().from(platformOwnersTable).where(eq(platformOwnersTable.userId, demo.id))).toHaveLength(0);

    await db.update(usersTable).set({ passwordHash: hash }).where(eq(usersTable.id, demo.id));
    const granted = await grantCrmPlatformOwnerIfPresent();
    expect(granted).toMatchObject({ granted: true, userId: demo.id, tenantId });
    expect(await db.select().from(platformOwnersTable).where(eq(platformOwnersTable.userId, demo.id))).toHaveLength(1);
  });
});
