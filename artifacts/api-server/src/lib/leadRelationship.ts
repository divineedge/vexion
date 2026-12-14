import { and, eq, isNull, sql } from "drizzle-orm";
import { customersTable, db } from "@workspace/db";

type CustomerStore = Pick<typeof db, "execute" | "update">;

export const ENGAGEMENTS = ["cold", "warm", "active"] as const;
export type Engagement = (typeof ENGAGEMENTS)[number];
export type RecordKind = "lead" | "customer";

export function parseEngagement(value: unknown): Engagement | null {
  return value === "cold" || value === "warm" || value === "active" ? value : null;
}

/**
 * A lead becomes an active customer when they accept an estimate, a job for
 * them is scheduled or performed, or a paid invoice is on file. Declined work
 * does not count. Returns true only when this call changed a lead into a customer.
 */
export async function promoteLeadAfterAcceptedWork(
  tenantId: number,
  customerId: number | null | undefined,
  store: CustomerStore = db,
): Promise<boolean> {
  if (!customerId || !Number.isInteger(customerId)) return false;
  const qualified = await store.execute(sql`
    SELECT 1
    WHERE EXISTS (
      SELECT 1 FROM estimates e
      WHERE e.tenant_id = ${tenantId}
        AND e.customer_id = ${customerId}
        AND e.status = 'approved'
        AND e.archived_at IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM jobs j
      LEFT JOIN estimates e
        ON e.id = j.estimate_id
        AND e.tenant_id = j.tenant_id
      WHERE j.tenant_id = ${tenantId}
        AND j.customer_id = ${customerId}
        AND j.archived_at IS NULL
        AND j.status IN ('scheduled', 'in_progress', 'completed')
        AND (j.estimate_id IS NULL OR e.status IS DISTINCT FROM 'declined')
    )
    OR EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.tenant_id = ${tenantId}
        AND i.customer_id = ${customerId}
        AND i.archived_at IS NULL
        AND i.status = 'paid'
    )
    LIMIT 1
  `);
  if (!qualified.rows.length) return false;
  const [updated] = await store.update(customersTable).set({
    recordKind: "customer",
    engagement: "active",
    updatedAt: new Date(),
  }).where(and(
    eq(customersTable.id, customerId),
    eq(customersTable.tenantId, tenantId),
    eq(customersTable.recordKind, "lead"),
    isNull(customersTable.mergedIntoCustomerId),
  )).returning({ id: customersTable.id });
  return Boolean(updated);
}
