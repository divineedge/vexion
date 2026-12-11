import { and, eq, isNull, sql } from "drizzle-orm";
import { customersTable, db } from "@workspace/db";

export const ENGAGEMENTS = ["cold", "warm", "active"] as const;
export type Engagement = (typeof ENGAGEMENTS)[number];
export type RecordKind = "lead" | "customer";

export function parseEngagement(value: unknown): Engagement | null {
  return value === "cold" || value === "warm" || value === "active" ? value : null;
}

/**
 * A lead becomes a customer when an approved estimate is tied to their job
 * and that job is completed or has a paid invoice. The stage becomes active.
 * Returns true only when this call changed a lead into a customer.
 */
export async function promoteLeadAfterAcceptedWork(tenantId: number, customerId: number | null | undefined): Promise<boolean> {
  if (!customerId || !Number.isInteger(customerId)) return false;
  const qualified = await db.execute(sql`
    SELECT 1
    FROM jobs j
    INNER JOIN estimates e
      ON e.id = j.estimate_id
      AND e.tenant_id = j.tenant_id
      AND e.status = 'approved'
    LEFT JOIN invoices i
      ON i.tenant_id = j.tenant_id
      AND i.archived_at IS NULL
      AND i.status = 'paid'
      AND (i.id = j.invoice_id OR i.job_id = j.id)
    WHERE j.tenant_id = ${tenantId}
      AND j.customer_id = ${customerId}
      AND j.archived_at IS NULL
      AND j.status <> 'cancelled'
      AND (j.status = 'completed' OR i.id IS NOT NULL)
    LIMIT 1
  `);
  if (!qualified.rows.length) return false;
  const [updated] = await db.update(customersTable).set({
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
