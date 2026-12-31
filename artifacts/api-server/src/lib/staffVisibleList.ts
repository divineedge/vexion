import { and, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { pageResult, readPage } from "./bookkeeperLists";
import { staffVisibleRecord, staffVisibleRecords, wantsPage } from "./staffVisibleRecord";

type TenantTable = {
  id: unknown;
  tenantId: unknown;
};

/** Full stored rows for one tenant. A new column flows through automatically. */
export async function listStaffTable(
  table: TenantTable,
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
  extra?: unknown,
): Promise<Record<string, unknown>> {
  const tenantCol = (table as { tenantId: Parameters<typeof eq>[0] }).tenantId;
  const where = extra ? and(eq(tenantCol, tenantId), extra as never) : eq(tenantCol, tenantId);
  const rows = await db.select().from(table as never).where(where as never);
  const records = staffVisibleRecords(rows as Array<Record<string, unknown>>, dollars);
  if (!wantsPage(change)) return { records, total: records.length };
  const page = readPage(change);
  return pageResult(records.slice(page.offset, page.offset + page.limit), records.length, page);
}

export async function viewStaffTable(
  table: TenantTable,
  tenantId: number,
  recordId: number,
  dollars: boolean,
): Promise<Record<string, unknown> | null> {
  const idCol = (table as { id: Parameters<typeof eq>[0] }).id;
  const tenantCol = (table as { tenantId: Parameters<typeof eq>[0] }).tenantId;
  const [row] = await db.select().from(table as never).where(and(
    eq(idCol, recordId),
    eq(tenantCol, tenantId),
  ) as never).limit(1);
  if (!row) return null;
  return staffVisibleRecord(row as Record<string, unknown>, dollars);
}

export function presentStaffRows(
  rows: Array<Record<string, unknown>>,
  dollars: boolean,
  change?: Record<string, unknown>,
): Record<string, unknown> {
  const records = staffVisibleRecords(rows, dollars);
  if (!wantsPage(change)) return { records, total: records.length };
  const page = readPage(change);
  return pageResult(records.slice(page.offset, page.offset + page.limit), records.length, page);
}
