import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { formatStoredPhone } from "@workspace/phone-format";
import { logger } from "./logger";

export const DASHED_PHONE_BACKFILL = "dashed-us-phone-format-v1";

const PHONE_COLUMNS = [
  { table: "customers", column: "phone" },
  { table: "customers", column: "secondary_phone" },
  { table: "customer_contacts", column: "phone" },
  { table: "vendors", column: "office_phone" },
  { table: "vendors", column: "contact_phone" },
  { table: "employee_profiles", column: "phone" },
  { table: "employee_profiles", column: "emergency_contact_phone" },
  { table: "hr_applications", column: "phone" },
  { table: "prospective_people", column: "phone" },
  { table: "tenants", column: "business_phone" },
  { table: "tenants", column: "main_phone_number" },
  { table: "tenants", column: "marketing_phone_number" },
] as const;

async function tableExists(table: string): Promise<boolean> {
  const result = await db.execute<{ present: boolean }>(sql`
    SELECT to_regclass(${"public." + table}) IS NOT NULL AS present
  `);
  return result.rows[0]?.present === true;
}

async function backfillColumn(table: string, column: string): Promise<number> {
  if (!(await tableExists(table))) return 0;
  const ident = sql.raw(`${table}.${column}`);
  const rows = await db.execute<{ id: number; value: string | null }>(sql`
    SELECT id, ${ident} AS value
    FROM ${sql.raw(table)}
    WHERE ${ident} IS NOT NULL AND btrim(${ident}) <> ''
  `);
  let updated = 0;
  for (const row of rows.rows) {
    const current = row.value ?? "";
    const next = formatStoredPhone(current);
    if (!next || next === current) continue;
    const result = await db.execute(sql`
      UPDATE ${sql.raw(table)}
      SET ${sql.raw(column)} = ${next}
      WHERE id = ${row.id}
        AND ${sql.raw(column)} = ${current}
    `);
    updated += result.rowCount ?? 1;
  }
  return updated;
}

async function backfillJsonPhone(table: string, column: string, key: string): Promise<number> {
  if (!(await tableExists(table))) return 0;
  const ident = sql.raw(`${table}.${column}`);
  const rows = await db.execute<{ id: number; value: string | null }>(sql`
    SELECT id, ${ident}->>${key} AS value
    FROM ${sql.raw(table)}
    WHERE ${ident}->>${key} IS NOT NULL
      AND btrim(${ident}->>${key}) <> ''
  `);
  let updated = 0;
  for (const row of rows.rows) {
    const current = row.value ?? "";
    const next = formatStoredPhone(current);
    if (!next || next === current) continue;
    await db.execute(sql`
      UPDATE ${sql.raw(table)}
      SET ${sql.raw(column)} = jsonb_set(${sql.raw(column)}, ${sql.raw(`'{${key}}'`)}, to_jsonb(${next}::text), true)
      WHERE id = ${row.id}
    `);
    updated++;
  }
  return updated;
}

async function backfillIntakePhones(): Promise<number> {
  if (!(await tableExists("website_intake_submissions"))) return 0;
  const rows = await db.execute<{ id: number; value: string | null }>(sql`
    SELECT id, payload->'answers'->>'phone' AS value
    FROM website_intake_submissions
    WHERE payload->'answers'->>'phone' IS NOT NULL
      AND btrim(payload->'answers'->>'phone') <> ''
  `);
  let updated = 0;
  for (const row of rows.rows) {
    const current = row.value ?? "";
    const next = formatStoredPhone(current);
    if (!next || next === current) continue;
    await db.execute(sql`
      UPDATE website_intake_submissions
      SET payload = jsonb_set(payload, '{answers,phone}', to_jsonb(${next}::text), true)
      WHERE id = ${row.id}
    `);
    updated++;
  }
  return updated;
}

/**
 * Rewrite clearly US phone numbers to 555-123-4567.
 * Safe to run more than once: already dashed values stay as they are.
 */
export async function backfillDashedPhoneNumbers(): Promise<{ updated: number }> {
  await db.execute(sql`SELECT pg_advisory_lock(hashtext(${DASHED_PHONE_BACKFILL}))`);
  try {
    let updated = 0;
    for (const target of PHONE_COLUMNS) {
      updated += await backfillColumn(target.table, target.column);
    }
    updated += await backfillIntakePhones();
    updated += await backfillJsonPhone("website_form_submissions", "answers", "phone");
    updated += await backfillJsonPhone("hr_applications", "answers", "phone");
    return { updated };
  } finally {
    await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${DASHED_PHONE_BACKFILL}))`);
  }
}

export async function runDashedPhoneBackfill(): Promise<void> {
  try {
    const result = await backfillDashedPhoneNumbers();
    if (result.updated > 0) {
      logger.info({ updated: result.updated }, "Dashed stored US phone numbers");
    }
  } catch (error) {
    logger.error({ err: error }, "Dashed phone backfill failed. Existing numbers were left in place.");
  }
}
