import { and, eq, isNull, sql } from "drizzle-orm";
import { customersTable, db, estimatesTable, invoicesTable, jobsTable } from "@workspace/db";

/** Archive a customer the same way the office PATCH does: keep history and cascade estimates, invoices, and jobs. */
export async function archiveCustomerRecord(tenantId: number, customerId: number, archivedAt = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const lockedRows = await tx.execute(sql`
      SELECT archived_at
      FROM customers
      WHERE id = ${customerId} AND tenant_id = ${tenantId}
      FOR UPDATE
    `);
    const lockedCustomer = lockedRows.rows[0] as { archived_at: Date | null } | undefined;
    if (!lockedCustomer) throw Object.assign(new Error("Customer not found"), { status: 404 });
    if (lockedCustomer.archived_at) return;
    await Promise.all([
      tx.update(estimatesTable)
        .set({ isArchived: true, archivedAt })
        .where(and(
          eq(estimatesTable.tenantId, tenantId),
          eq(estimatesTable.customerId, customerId),
          isNull(estimatesTable.archivedAt),
        )),
      tx.update(invoicesTable)
        .set({ archivedAt })
        .where(and(
          eq(invoicesTable.tenantId, tenantId),
          eq(invoicesTable.customerId, customerId),
          isNull(invoicesTable.archivedAt),
        )),
      tx.update(jobsTable)
        .set({ archivedAt })
        .where(and(
          eq(jobsTable.tenantId, tenantId),
          eq(jobsTable.customerId, customerId),
          isNull(jobsTable.archivedAt),
        )),
    ]);
    const [updated] = await tx.update(customersTable).set({ archivedAt }).where(and(
      eq(customersTable.id, customerId),
      eq(customersTable.tenantId, tenantId),
    )).returning({ id: customersTable.id });
    if (!updated) throw Object.assign(new Error("Customer not found"), { status: 404 });
  });
}

export function wantsArchiveAction(change: Record<string, unknown> | undefined): boolean {
  const action = typeof change?.action === "string" ? change.action : "";
  return action === "delete" || action === "archive";
}
