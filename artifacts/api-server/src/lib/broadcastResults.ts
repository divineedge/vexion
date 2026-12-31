import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

export type BroadcastResultCounts = {
  openedCount: number;
  clickedCount: number;
  repliedCount: number;
  unsubscribedCount: number;
};

const EMPTY: BroadcastResultCounts = {
  openedCount: 0,
  clickedCount: 0,
  repliedCount: 0,
  unsubscribedCount: 0,
};

export async function broadcastResultCounts(tenantId: number, broadcastId: number): Promise<BroadcastResultCounts> {
  const rows = await broadcastResultCountsFor(tenantId, [broadcastId]);
  return rows.get(broadcastId) ?? EMPTY;
}

export async function broadcastResultCountsFor(
  tenantId: number,
  broadcastIds: number[],
): Promise<Map<number, BroadcastResultCounts>> {
  const out = new Map<number, BroadcastResultCounts>();
  for (const id of broadcastIds) out.set(id, { ...EMPTY });
  if (broadcastIds.length === 0) return out;

  const engagement = await db.execute(sql`
    SELECT
      r.broadcast_id,
      COUNT(*) FILTER (WHERE c.open_count > 0)::int AS opened,
      COUNT(*) FILTER (WHERE c.click_count > 0)::int AS clicked
    FROM broadcast_recipients r
    JOIN communications_log c ON c.tenant_id = r.tenant_id AND c.customer_id = r.customer_id AND c.direction = 'outbound'
      AND c.created_at BETWEEN r.created_at - interval '5 minutes' AND r.created_at + interval '5 minutes'
    WHERE r.tenant_id = ${tenantId} AND r.broadcast_id IN (${sql.join(broadcastIds.map((id) => sql`${id}`), sql`, `)})
    GROUP BY r.broadcast_id
  `);
  for (const row of engagement.rows as Array<{ broadcast_id: number; opened: number; clicked: number }>) {
    const current = out.get(Number(row.broadcast_id)) ?? { ...EMPTY };
    current.openedCount = Number(row.opened ?? 0);
    current.clickedCount = Number(row.clicked ?? 0);
    out.set(Number(row.broadcast_id), current);
  }

  const replies = await db.execute(sql`
    SELECT r.broadcast_id, COUNT(DISTINCT r.customer_id)::int AS replied
    FROM broadcast_recipients r
    JOIN communications_log inbound ON inbound.tenant_id = r.tenant_id
      AND inbound.customer_id = r.customer_id
      AND inbound.direction = 'inbound'
      AND inbound.created_at >= r.created_at
    WHERE r.tenant_id = ${tenantId}
      AND r.broadcast_id IN (${sql.join(broadcastIds.map((id) => sql`${id}`), sql`, `)})
      AND r.customer_id IS NOT NULL
    GROUP BY r.broadcast_id
  `);
  for (const row of replies.rows as Array<{ broadcast_id: number; replied: number }>) {
    const current = out.get(Number(row.broadcast_id)) ?? { ...EMPTY };
    current.repliedCount = Number(row.replied ?? 0);
    out.set(Number(row.broadcast_id), current);
  }

  const unsubscribed = await db.execute(sql`
    SELECT broadcast_id, COUNT(*)::int AS unsubscribed
    FROM (
      SELECT r.broadcast_id, r.customer_id
      FROM broadcast_recipients r
      WHERE r.tenant_id = ${tenantId}
        AND r.broadcast_id IN (${sql.join(broadcastIds.map((id) => sql`${id}`), sql`, `)})
        AND r.status = 'skipped_opt_out'
      UNION
      SELECT cr.broadcast_id, cr.customer_id
      FROM campaign_responses cr
      WHERE cr.tenant_id = ${tenantId}
        AND cr.broadcast_id IN (${sql.join(broadcastIds.map((id) => sql`${id}`), sql`, `)})
        AND cr.action = 'unsubscribe'
    ) opted
    GROUP BY broadcast_id
  `);
  for (const row of unsubscribed.rows as Array<{ broadcast_id: number; unsubscribed: number }>) {
    const current = out.get(Number(row.broadcast_id)) ?? { ...EMPTY };
    current.unsubscribedCount = Number(row.unsubscribed ?? 0);
    out.set(Number(row.broadcast_id), current);
  }

  return out;
}

export async function broadcastRecipientResults(tenantId: number, broadcastId: number) {
  const rows = await db.execute(sql`
    SELECT
      r.id,
      r.customer_id,
      r.prospective_person_id,
      r.status,
      r.error,
      r.note,
      r.created_at,
      COALESCE(c.name, p.name, 'Unknown') AS customer_name,
      COALESCE(eng.open_count, 0)::int AS open_count,
      eng.last_opened_at,
      COALESCE(eng.click_count, 0)::int AS click_count,
      eng.last_clicked_at,
      EXISTS (
        SELECT 1 FROM communications_log inbound
        WHERE inbound.tenant_id = r.tenant_id
          AND inbound.customer_id = r.customer_id
          AND inbound.direction = 'inbound'
          AND inbound.created_at >= r.created_at
      ) AS replied,
      (
        r.status = 'skipped_opt_out'
        OR EXISTS (
          SELECT 1 FROM campaign_responses cr
          WHERE cr.tenant_id = r.tenant_id
            AND cr.broadcast_id = r.broadcast_id
            AND cr.customer_id = r.customer_id
            AND cr.action = 'unsubscribe'
        )
      ) AS unsubscribed
    FROM broadcast_recipients r
    LEFT JOIN customers c ON c.id = r.customer_id
    LEFT JOIN prospective_people p ON p.id = r.prospective_person_id
    LEFT JOIN LATERAL (
      SELECT open_count, last_opened_at, click_count, last_clicked_at
      FROM communications_log
      WHERE tenant_id = r.tenant_id AND customer_id = r.customer_id AND direction = 'outbound'
        AND created_at BETWEEN r.created_at - interval '5 minutes' AND r.created_at + interval '5 minutes'
      ORDER BY id DESC LIMIT 1
    ) eng ON true
    WHERE r.tenant_id = ${tenantId} AND r.broadcast_id = ${broadcastId}
    ORDER BY r.created_at DESC
  `);
  return (rows.rows as Array<Record<string, unknown>>).map((row) => ({
    id: Number(row.id),
    customerId: row.customer_id == null ? null : Number(row.customer_id),
    prospectivePersonId: row.prospective_person_id == null ? null : Number(row.prospective_person_id),
    customerName: String(row.customer_name ?? "Unknown"),
    status: String(row.status ?? ""),
    error: row.error == null ? null : String(row.error),
    note: row.note == null ? null : String(row.note),
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : null,
    openCount: Number(row.open_count ?? 0),
    lastOpenedAt: row.last_opened_at ? new Date(String(row.last_opened_at)).toISOString() : null,
    clickCount: Number(row.click_count ?? 0),
    lastClickedAt: row.last_clicked_at ? new Date(String(row.last_clicked_at)).toISOString() : null,
    replied: row.replied === true,
    unsubscribed: row.unsubscribed === true,
  }));
}
