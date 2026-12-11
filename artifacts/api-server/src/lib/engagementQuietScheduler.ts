import { pool } from "@workspace/db";
import { logger } from "./logger";
import { parseQuietSetting, quietCutoff } from "./engagementQuiet";

export type QuietMove = { id: number; recordKind: string; engagement: string };

/**
 * Moves leads and customers down one stage when their last update is outside
 * the company's window. Active becomes warm, warm becomes cold, and cold stays
 * cold. The row's updated_at is set to now, so someone just moved is inside
 * the window and is not moved again until another full period passes.
 */
export async function moveQuietEngagements(tenantId: number, amount: unknown, unit: unknown, now = new Date()): Promise<QuietMove[]> {
  const setting = parseQuietSetting(amount, unit);
  if (!setting) return [];
  const cutoff = quietCutoff(now, setting);
  const result = await pool.query<{ id: number; record_kind: string; engagement: string }>(
    `UPDATE customers
     SET engagement = CASE engagement WHEN 'active' THEN 'warm' WHEN 'warm' THEN 'cold' ELSE engagement END,
         updated_at = $3
     WHERE tenant_id = $1
       AND archived_at IS NULL
       AND merged_into_customer_id IS NULL
       AND engagement IN ('active', 'warm')
       AND updated_at <= $2
     RETURNING id, record_kind, engagement`,
    [tenantId, cutoff, now],
  );
  return result.rows.map(row => ({ id: row.id, recordKind: row.record_kind, engagement: row.engagement }));
}

export async function moveQuietEngagementsForAll(now = new Date()): Promise<void> {
  const tenants = await pool.query<{ id: number; engagement_quiet_amount: number | null; engagement_quiet_unit: string | null }>(
    `SELECT id, engagement_quiet_amount, engagement_quiet_unit
     FROM tenants
     WHERE engagement_quiet_amount >= 1`,
  );
  for (const tenant of tenants.rows) {
    try {
      const moved = await moveQuietEngagements(tenant.id, tenant.engagement_quiet_amount, tenant.engagement_quiet_unit, now);
      if (moved.length) logger.info({ tenantId: tenant.id, moved: moved.length }, "Moved leads and customers down a stage");
    } catch (error) {
      logger.error({ err: error, tenantId: tenant.id }, "Stage quiet period failed for tenant");
    }
  }
}

export function startEngagementQuietScheduler(): void {
  logger.info("Starting lead and customer stage scheduler (runs once on startup, then every 24 hours)");
  const run = () => void moveQuietEngagementsForAll().catch(error => logger.error({ err: error }, "Stage quiet period failed"));
  run();
  const interval = setInterval(run, 24 * 60 * 60 * 1000);
  interval.unref();
}
