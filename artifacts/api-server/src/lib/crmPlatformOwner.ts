import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db, usersTable, platformOwnersTable, platformBillingAuditTable } from "@workspace/db";
import { logger } from "./logger";

/** Named CRM platform owner. Grants bind this existing sign-in; they never create a login. */
export const CRM_PLATFORM_OWNER_EMAIL = "investbula@gmail.com";

export type CrmPlatformOwnerGrant =
  | { granted: true; userId: number; tenantId: number }
  | { granted: false; reason: "missing" | "ambiguous" | "no-real-password" };

export async function grantCrmPlatformOwnerIfPresent(): Promise<CrmPlatformOwnerGrant> {
  const users = await db.select().from(usersTable).where(and(
    sql`lower(${usersTable.email})=lower(${CRM_PLATFORM_OWNER_EMAIL})`,
    eq(usersTable.isActive, true),
  ));
  if (users.length === 0) return { granted: false, reason: "missing" };
  if (users.length !== 1) return { granted: false, reason: "ambiguous" };
  const user = users[0];
  if (!user.passwordHash || !/^\$2[aby]\$\d\d\$/.test(user.passwordHash)) {
    return { granted: false, reason: "no-real-password" };
  }
  await db.transaction(async tx => {
    const [existing] = await tx.select().from(platformOwnersTable).where(eq(platformOwnersTable.userId, user.id));
    if (existing) return;
    await tx.insert(platformOwnersTable).values({ userId: user.id }).onConflictDoNothing();
    await tx.insert(platformBillingAuditTable).values({
      id: randomUUID(),
      actorUserId: user.id,
      action: "software_owner_granted",
      details: { userId: user.id, tenantId: user.tenantId, email: CRM_PLATFORM_OWNER_EMAIL },
    });
  });
  return { granted: true, userId: user.id, tenantId: user.tenantId };
}

export async function ensureCrmPlatformOwner(): Promise<void> {
  try {
    const result = await grantCrmPlatformOwnerIfPresent();
    if (result.granted) {
      logger.info({ userId: result.userId, tenantId: result.tenantId }, "CRM platform owner grant is in place");
      return;
    }
    logger.warn({ reason: result.reason }, "CRM platform owner account was not granted");
  } catch (error) {
    logger.warn({ err: error }, "CRM platform owner grant could not be applied");
  }
}
