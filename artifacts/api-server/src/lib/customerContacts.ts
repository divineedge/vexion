import { and, eq, inArray, sql } from "drizzle-orm";
import { customerContactsTable, customersTable, db } from "@workspace/db";
import { logger } from "./logger";
import {
  emptyCallContact,
  officeCallContact,
  type CallContactFields,
  type ContactDraft,
} from "./customerContactRules";

export {
  accountKindOf,
  emptyCallContact,
  officeCallContact,
  readAccountKind,
  readContacts,
} from "./customerContactRules";
export type { AccountKind, CallContactFields, ContactDraft } from "./customerContactRules";

export type StoredContact = ContactDraft & { id: number };

const CUSTOMER_CONTACT_STATEMENTS = [
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_kind text NOT NULL DEFAULT 'person'`,
  `CREATE TABLE IF NOT EXISTS customer_contacts (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    customer_id integer NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    name text NOT NULL,
    phone text,
    email text,
    role text,
    is_call_contact boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS customer_contacts_customer_idx ON customer_contacts (tenant_id, customer_id)`,
];

let ready: Promise<void> | null = null;

/** Additive only. Does not rewrite existing customer names into contacts. */
export function ensureCustomerContactSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      // ADD COLUMN IF NOT EXISTS still takes an exclusive lock on customers.
      // Skip the DDL when the column, table, and index are already present.
      const present = await db.execute(sql`
        SELECT
          EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'customers'
              AND column_name = 'account_kind'
          ) AS has_kind,
          to_regclass('customer_contacts') IS NOT NULL AS has_contacts,
          to_regclass('customer_contacts_customer_idx') IS NOT NULL AS has_index
      `);
      const row = present.rows[0] as { has_kind?: boolean; has_contacts?: boolean; has_index?: boolean } | undefined;
      if (row?.has_kind && row?.has_contacts && row?.has_index) return;
      for (const statement of CUSTOMER_CONTACT_STATEMENTS) {
        await db.execute(sql.raw(statement));
      }
    })().catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

type SqlExecutor = { execute: typeof db.execute };

export async function replaceCustomerContacts(tx: SqlExecutor, tenantId: number, customerId: number, contacts: ContactDraft[]): Promise<void> {
  await tx.execute(sql`DELETE FROM customer_contacts WHERE tenant_id = ${tenantId} AND customer_id = ${customerId}`);
  for (const contact of contacts) {
    await tx.execute(sql`
      INSERT INTO customer_contacts (tenant_id, customer_id, name, phone, email, role, is_call_contact)
      VALUES (${tenantId}, ${customerId}, ${contact.name}, ${contact.phone}, ${contact.email}, ${contact.role}, ${contact.isCallContact})
    `);
  }
}

export async function contactsForCustomers(tenantId: number, customerIds: number[]): Promise<Map<number, StoredContact[]>> {
  await ensureCustomerContactSchema();
  const ids = [...new Set(customerIds.filter(id => Number.isInteger(id) && id > 0))];
  const map = new Map<number, StoredContact[]>();
  if (!ids.length) return map;
  const rows = await db.select({
    id: customerContactsTable.id,
    customerId: customerContactsTable.customerId,
    name: customerContactsTable.name,
    phone: customerContactsTable.phone,
    email: customerContactsTable.email,
    role: customerContactsTable.role,
    isCallContact: customerContactsTable.isCallContact,
  }).from(customerContactsTable).where(and(
    eq(customerContactsTable.tenantId, tenantId),
    inArray(customerContactsTable.customerId, ids),
  )).orderBy(customerContactsTable.id);
  for (const row of rows) {
    const list = map.get(row.customerId) ?? [];
    list.push({
      id: row.id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      role: row.role,
      isCallContact: row.isCallContact,
    });
    map.set(row.customerId, list);
  }
  return map;
}

async function callContactMap(tenantId: number, customerIds: number[]): Promise<Map<number, CallContactFields>> {
  await ensureCustomerContactSchema();
  const ids = [...new Set(customerIds.filter(id => Number.isInteger(id) && id > 0))];
  const map = new Map<number, CallContactFields>();
  if (!ids.length) return map;
  const [accounts, grouped] = await Promise.all([
    db.select({ id: customersTable.id, accountKind: customersTable.accountKind }).from(customersTable).where(and(
      eq(customersTable.tenantId, tenantId),
      inArray(customersTable.id, ids),
    )),
    contactsForCustomers(tenantId, ids),
  ]);
  for (const account of accounts) {
    map.set(account.id, officeCallContact(account.accountKind, grouped.get(account.id) ?? []));
  }
  return map;
}

/** Adds who-to-call fields without changing customerName. */
export async function applyCallContacts<T extends { customerId?: number | null }>(tenantId: number, rows: T[]): Promise<Array<T & CallContactFields>> {
  const ids = rows.map(row => row.customerId).filter((id): id is number => typeof id === "number" && Number.isInteger(id));
  let map = new Map<number, CallContactFields>();
  try {
    map = await callContactMap(tenantId, ids);
  } catch (error) {
    logger.error({ err: error, tenantId }, "Call contacts could not be loaded. Customer names are unchanged.");
  }
  return rows.map(row => ({
    ...row,
    ...(typeof row.customerId === "number" ? map.get(row.customerId) ?? emptyCallContact : emptyCallContact),
  }));
}
