import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { CRM_PLATFORM_OWNER_EMAIL } from "./crmPlatformOwner";
import { logger } from "./logger";

/** Recorded after the Divine Edge blank-primary phone move finishes. */
export const DIVINE_EDGE_SECONDARY_PHONE_MOVE = "divine-edge-blank-primary-secondary-phone-v1";

export type DivineEdgeTenantLookup =
  | { found: true; tenantId: number; userId: number }
  | { found: false; reason: "missing" | "ambiguous" };

export type DivineEdgeSecondaryPhoneMoveResult =
  | { status: "already-applied"; moved: 0 }
  | { status: "skipped"; reason: "missing" | "ambiguous"; moved: 0 }
  | { status: "applied"; tenantId: number; moved: number };

function blank(value: string | null | undefined): boolean {
  return (value ?? "").trim() === "";
}

/**
 * Divine Edge is the company of the named CRM owner sign-in.
 * The email is unique, so one active match identifies that tenant.
 * A missing or repeated match is left alone.
 */
export async function findDivineEdgeTenant(): Promise<DivineEdgeTenantLookup> {
  const users = await db.execute<{ id: number; tenant_id: number }>(sql`
    SELECT id, tenant_id
    FROM users
    WHERE lower(email) = lower(${CRM_PLATFORM_OWNER_EMAIL})
      AND is_active = true
  `);
  if (users.rows.length === 0) return { found: false, reason: "missing" };
  if (users.rows.length !== 1) return { found: false, reason: "ambiguous" };
  return { found: true, tenantId: users.rows[0].tenant_id, userId: users.rows[0].id };
}

async function installMoveTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS divine_edge_secondary_phone_moves (
      id serial PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id),
      customer_id integer NOT NULL REFERENCES customers(id),
      previous_phone text NOT NULL,
      previous_secondary_phone text NOT NULL,
      moved_phone text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS divine_edge_data_migrations (
      key text PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id),
      moved_count integer NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

/**
 * One-time move for Divine Edge only: blank Phone plus a filled Secondary Phone
 * becomes Phone, and Secondary Phone is cleared. Other companies are unchanged.
 * Previous values stay in divine_edge_secondary_phone_moves.
 */
export async function moveDivineEdgeBlankPrimarySecondaryPhones(): Promise<DivineEdgeSecondaryPhoneMoveResult> {
  await installMoveTables();

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${DIVINE_EDGE_SECONDARY_PHONE_MOVE}))`);

    const applied = await tx.execute<{ key: string }>(sql`
      SELECT key FROM divine_edge_data_migrations WHERE key = ${DIVINE_EDGE_SECONDARY_PHONE_MOVE}
    `);
    if (applied.rows.length > 0) return { status: "already-applied", moved: 0 };

    const lookup = await tx.execute<{ id: number; tenant_id: number }>(sql`
      SELECT id, tenant_id
      FROM users
      WHERE lower(email) = lower(${CRM_PLATFORM_OWNER_EMAIL})
        AND is_active = true
    `);
    if (lookup.rows.length === 0) return { status: "skipped", reason: "missing", moved: 0 };
    if (lookup.rows.length !== 1) return { status: "skipped", reason: "ambiguous", moved: 0 };

    const tenantId = lookup.rows[0].tenant_id;
    const candidates = await tx.execute<{
      id: number;
      phone: string;
      secondary_phone: string;
    }>(sql`
      SELECT id, phone, secondary_phone
      FROM customers
      WHERE tenant_id = ${tenantId}
        AND btrim(phone) = ''
        AND secondary_phone IS NOT NULL
        AND btrim(secondary_phone) <> ''
      FOR UPDATE
    `);

    let moved = 0;
    for (const row of candidates.rows) {
      if (!blank(row.phone) || blank(row.secondary_phone)) continue;
      const nextPhone = row.secondary_phone.trim();
      const updated = await tx.execute<{ id: number }>(sql`
        UPDATE customers
        SET phone = ${nextPhone}, secondary_phone = NULL
        WHERE id = ${row.id}
          AND tenant_id = ${tenantId}
          AND btrim(phone) = ''
          AND secondary_phone IS NOT NULL
          AND btrim(secondary_phone) <> ''
        RETURNING id
      `);
      if (updated.rows.length !== 1) continue;
      await tx.execute(sql`
        INSERT INTO divine_edge_secondary_phone_moves (
          tenant_id, customer_id, previous_phone, previous_secondary_phone, moved_phone
        ) VALUES (
          ${tenantId}, ${row.id}, ${row.phone}, ${row.secondary_phone}, ${nextPhone}
        )
      `);
      moved++;
    }

    await tx.execute(sql`
      INSERT INTO divine_edge_data_migrations (key, tenant_id, moved_count)
      VALUES (${DIVINE_EDGE_SECONDARY_PHONE_MOVE}, ${tenantId}, ${moved})
    `);
    return { status: "applied", tenantId, moved };
  });
}

export async function runDivineEdgeSecondaryPhoneMove(): Promise<void> {
  try {
    const result = await moveDivineEdgeBlankPrimarySecondaryPhones();
    if (result.status === "applied") {
      logger.info({ tenantId: result.tenantId, moved: result.moved }, "Moved Divine Edge secondary phones onto blank primary phones");
      return;
    }
    if (result.status === "skipped") {
      logger.warn({ reason: result.reason }, "Divine Edge secondary phone move was not applied");
    }
  } catch (error) {
    logger.error({ err: error }, "Divine Edge secondary phone move failed. Customer phones were left in place.");
  }
}
