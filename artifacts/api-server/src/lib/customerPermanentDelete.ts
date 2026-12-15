import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import { logger } from "./logger";

/**
 * Rows that exist only as part of a property. They are removed with that
 * property. Jobs, invoices, estimates, blueprints, quotes, plans, and any
 * other foreign key stay in place and block the delete.
 */
const PROPERTY_ROWS_REMOVED_WITH_PROPERTY = new Set([
  "property_service_logs",
  "property_ownership_history",
]);

/** Login sessions are not customer history. */
const CUSTOMER_ROWS_REMOVED_WITH_CUSTOMER = new Set([
  "customer_otp_sessions",
  "customer_contacts",
  "properties",
]);

const HISTORY_MESSAGE = "Cannot permanently delete this customer because related records still exist. Hide the customer to take them off the list, or merge them into the customer you want to keep. Job, invoice, and blueprint history stays in place.";

export class CustomerDeleteBlocked extends Error {
  readonly code = "customer_has_history";
  readonly canHide = true;
  constructor() {
    super(HISTORY_MESSAGE);
    this.name = "CustomerDeleteBlocked";
  }
}

export class CustomerDeleteSchemaError extends Error {
  constructor() {
    super("Could not permanently delete this customer because a required table or column is missing. Nothing was deleted.");
    this.name = "CustomerDeleteSchemaError";
  }
}

type ForeignKey = {
  schema: string;
  table: string;
  column: string;
  onDelete: string;
  hasTenant: boolean;
  hasProperty: boolean;
};

type Queryable = { execute: typeof db.execute };

/** Drizzle wraps the Postgres error, so SQLSTATE lives on `cause`, not the thrown error. */
export function postgresErrorCode(error: unknown): string {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return "";
}

function blockedFrom(error: unknown): CustomerDeleteBlocked | null {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (current instanceof CustomerDeleteBlocked) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

function identifier(name: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Unexpected database identifier: ${name}`);
  }
  return sql.identifier(name);
}

function idList(ids: number[]): SQL {
  return sql.join(ids.map((id) => sql`${id}`), sql`, `);
}

async function foreignKeys(handle: Queryable, referenced: "customers" | "properties"): Promise<ForeignKey[]> {
  const result = await handle.execute(sql`
    SELECT n.nspname AS schema_name,
           t.relname AS table_name,
           a.attname AS column_name,
           f.confdeltype AS on_delete,
           EXISTS (
             SELECT 1 FROM pg_attribute x
             WHERE x.attrelid = t.oid AND x.attname = 'tenant_id' AND NOT x.attisdropped
           ) AS has_tenant,
           EXISTS (
             SELECT 1 FROM pg_attribute x
             WHERE x.attrelid = t.oid AND x.attname = 'property_id' AND NOT x.attisdropped
           ) AS has_property
    FROM pg_constraint f
    JOIN pg_class t ON t.oid = f.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = f.conkey[1]
    WHERE f.contype = 'f'
      AND f.confrelid = to_regclass(${`public.${referenced}`})
      AND array_length(f.conkey, 1) = 1
      AND n.nspname = 'public'
  `);
  return result.rows.map((row) => ({
    schema: String(row.schema_name),
    table: String(row.table_name),
    column: String(row.column_name),
    onDelete: String(row.on_delete),
    hasTenant: row.has_tenant === true,
    hasProperty: row.has_property === true,
  }));
}

function clearsPointer(onDelete: string): boolean {
  // n = set null, d = set default. Those keep the related row.
  return onDelete === "n" || onDelete === "d";
}

async function countRows(handle: Queryable, statement: SQL): Promise<number> {
  await handle.execute(sql`SAVEPOINT customer_delete_count`);
  try {
    const result = await handle.execute(statement);
    await handle.execute(sql`RELEASE SAVEPOINT customer_delete_count`);
    return Number(result.rows[0]?.count ?? 0);
  } catch (error) {
    await handle.execute(sql`ROLLBACK TO SAVEPOINT customer_delete_count`);
    await handle.execute(sql`RELEASE SAVEPOINT customer_delete_count`);
    const code = postgresErrorCode(error);
    // A missing table or column cannot be proven empty. Stop instead of deleting past it.
    if (code === "42P01" || code === "42703") throw new CustomerDeleteSchemaError();
    throw error;
  }
}

async function blockingReference(
  handle: Queryable,
  tenantId: number,
  customerId: number,
  propertyIds: number[],
): Promise<ForeignKey | null> {
  const [customerKeys, propertyKeys] = await Promise.all([
    foreignKeys(handle, "customers"),
    propertyIds.length > 0 ? foreignKeys(handle, "properties") : Promise.resolve([]),
  ]);

  for (const fk of customerKeys) {
    if (clearsPointer(fk.onDelete) || CUSTOMER_ROWS_REMOVED_WITH_CUSTOMER.has(fk.table)) continue;
    const tenant = fk.hasTenant ? sql` AND tenant_id = ${tenantId}` : sql``;
    const keptProperty = fk.table === "property_ownership_history" && fk.hasProperty && propertyIds.length > 0
      ? sql` AND property_id NOT IN (${idList(propertyIds)})`
      : sql``;
    const count = await countRows(handle, sql`
      SELECT count(*)::int AS count
      FROM ${identifier(fk.schema)}.${identifier(fk.table)}
      WHERE ${identifier(fk.column)} = ${customerId}${tenant}${keptProperty}
    `);
    if (count > 0) return fk;
  }

  for (const fk of propertyKeys) {
    if (PROPERTY_ROWS_REMOVED_WITH_PROPERTY.has(fk.table)) continue;
    const tenant = fk.hasTenant ? sql` AND tenant_id = ${tenantId}` : sql``;
    const count = await countRows(handle, sql`
      SELECT count(*)::int AS count
      FROM ${identifier(fk.schema)}.${identifier(fk.table)}
      WHERE ${identifier(fk.column)} IN (${idList(propertyIds)})${tenant}
    `);
    if (count > 0) return fk;
  }
  return null;
}

async function deleteIfPresent(handle: Queryable, statement: SQL): Promise<void> {
  await handle.execute(sql`SAVEPOINT customer_delete_child`);
  try {
    await handle.execute(statement);
    await handle.execute(sql`RELEASE SAVEPOINT customer_delete_child`);
  } catch (error) {
    await handle.execute(sql`ROLLBACK TO SAVEPOINT customer_delete_child`);
    await handle.execute(sql`RELEASE SAVEPOINT customer_delete_child`);
    const code = postgresErrorCode(error);
    if (code === "42P01" || code === "42703") return;
    throw error;
  }
}

export async function permanentlyDeleteCustomer(tenantId: number, customerId: number): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const locked = await tx.execute(sql`
        SELECT id FROM customers WHERE id = ${customerId} AND tenant_id = ${tenantId} FOR UPDATE
      `);
      if (!locked.rows.length) return;

      const propertyRows = await tx.execute(sql`
        SELECT id FROM properties WHERE customer_id = ${customerId} AND tenant_id = ${tenantId} FOR UPDATE
      `);
      const propertyIds = propertyRows.rows.map((row) => Number(row.id)).filter((id) => Number.isInteger(id));
      const blocker = await blockingReference(tx, tenantId, customerId, propertyIds);
      if (blocker) {
        logger.warn({ tenantId, customerId, table: blocker.table, column: blocker.column }, "Permanent customer delete left history in place");
        throw new CustomerDeleteBlocked();
      }

      if (propertyIds.length > 0) {
        const ids = idList(propertyIds);
        await deleteIfPresent(tx, sql`DELETE FROM property_service_logs WHERE tenant_id = ${tenantId} AND property_id IN (${ids})`);
        await deleteIfPresent(tx, sql`DELETE FROM property_ownership_history WHERE tenant_id = ${tenantId} AND property_id IN (${ids})`);
        await tx.execute(sql`DELETE FROM properties WHERE tenant_id = ${tenantId} AND customer_id = ${customerId}`);
      }
      await deleteIfPresent(tx, sql`DELETE FROM customer_otp_sessions WHERE tenant_id = ${tenantId} AND customer_id = ${customerId}`);
      await deleteIfPresent(tx, sql`DELETE FROM customer_contacts WHERE tenant_id = ${tenantId} AND customer_id = ${customerId}`);
      await tx.execute(sql`DELETE FROM customers WHERE id = ${customerId} AND tenant_id = ${tenantId}`);
    });
  } catch (error) {
    const blocked = blockedFrom(error);
    if (blocked) throw blocked;
    if (postgresErrorCode(error) === "23503") {
      logger.error({ err: error, tenantId, customerId }, "Permanent customer delete hit a foreign key. No rows were removed.");
      throw new CustomerDeleteBlocked();
    }
    throw error;
  }
}
