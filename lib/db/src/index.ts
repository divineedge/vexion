import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/** Dedicated session for long-lived advisory locks; never borrows the query pool. */
export function createDedicatedDbSession() {
  return new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 });
}

// pg emits idle-client connection failures on the Pool itself. Without a
// listener Node treats the event as unhandled and terminates the whole API,
// making healthy persistent data briefly appear missing after a reconnect.
pool.on("error", (error) => {
  console.error("Unexpected PostgreSQL pool connection error", error);
});

export const db = drizzle(pool, { schema });

let aiEmployeeAccessSchemaEnsure: Promise<void> | null = null;

// Kit identity is additive. Existing quantities and part links are left in place.
// Classifying a linked item as a kit does not change its stock. A database that
// does not have inventory yet skips this until the tables exist.
await ensureInventoryKitColumn();
await ensureInventoryMaterialColumns();
await ensureAiEmployeeTables();
await ensurePropertyNicknameColumn();
await ensureBookkeeperColumns();
await ensureCallDispatchNotesTable();

async function ensureInventoryKitColumn(): Promise<void> {
  const ignorable = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return /does not exist/i.test(message);
  };
  try {
    await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS catalog_kind text NOT NULL DEFAULT 'part'`);
    await pool.query(`CREATE INDEX IF NOT EXISTS inventory_items_catalog_kind_idx ON inventory_items (tenant_id, catalog_kind)`);
    await pool.query(`
      UPDATE inventory_items AS item
      SET catalog_kind = 'kit'
      WHERE item.catalog_kind = 'part'
        AND EXISTS (
          SELECT 1 FROM inventory_part_links AS link
          WHERE link.parent_item_id = item.id
            AND link.tenant_id = item.tenant_id
        )
    `);
  } catch (error) {
    if (!ignorable(error)) throw error;
  }
}

async function ensureInventoryMaterialColumns(): Promise<void> {
  const ignorable = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return /does not exist/i.test(message);
  };
  try {
    await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS material text`);
    await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS schedule_rating text`);
    await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS photo_url text`);
  } catch (error) {
    if (!ignorable(error)) throw error;
  }
}

async function ensurePropertyNicknameColumn(): Promise<void> {
  const ignorable = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return /does not exist/i.test(message);
  };
  try {
    await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS nickname text`);
  } catch (error) {
    if (!ignorable(error)) throw error;
  }
}

async function ensureBookkeeperColumns(): Promise<void> {
  const ignorable = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
    return /does not exist/i.test(message) || code === "23505" || /already exists/i.test(message);
  };
  try {
    await pool.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 7`);
    await pool.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS interest_amount real NOT NULL DEFAULT 0`);
    await pool.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS amount_paid real NOT NULL DEFAULT 0`);
    await pool.query(`ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS archived_at timestamptz`);
    await pool.query(`ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS payment_terms text`);
    await pool.query(`ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS payment_terms_days integer`);
    await pool.query(`ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS due_date date`);
    await pool.query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS vendor_bill_alert_days integer NOT NULL DEFAULT 3`);
    await pool.query(`ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS due_alert_pushed text`);
    await pool.query(`CREATE INDEX IF NOT EXISTS vendor_invoice_records_due_idx ON vendor_invoice_records (company_id, due_date)`);
    await pool.query(`ALTER TABLE vendor_invoice_line_items ADD COLUMN IF NOT EXISTS inventory_item_id integer`);
    await pool.query(`ALTER TABLE vendor_invoice_line_items ADD COLUMN IF NOT EXISTS classified boolean NOT NULL DEFAULT true`);
    await pool.query(`CREATE TABLE IF NOT EXISTS inventory_receipts (
      id uuid PRIMARY KEY,
      company_id integer NOT NULL REFERENCES tenants(id),
      invoice_id uuid NOT NULL REFERENCES vendor_invoice_records(id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received')),
      stock_applied boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      received_at timestamptz,
      received_by integer
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS inventory_receipts_invoice_uidx ON inventory_receipts (company_id, invoice_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS inventory_receipts_company_status_idx ON inventory_receipts (company_id, status, created_at DESC)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS inventory_receipt_lines (
      id uuid PRIMARY KEY,
      receipt_id uuid NOT NULL REFERENCES inventory_receipts(id) ON DELETE CASCADE,
      invoice_line_id uuid NOT NULL REFERENCES vendor_invoice_line_items(id) ON DELETE CASCADE,
      inventory_item_id integer NOT NULL REFERENCES inventory_items(id),
      item_name text NOT NULL,
      sku text NOT NULL DEFAULT '',
      quantity numeric(12, 3) NOT NULL,
      unit_cost numeric(12, 4) NOT NULL DEFAULT 0
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS inventory_receipt_lines_receipt_idx ON inventory_receipt_lines (receipt_id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS stripe_ledger_entries (
      id serial PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id),
      kind text NOT NULL,
      amount real NOT NULL,
      fee real NOT NULL DEFAULT 0,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      customer_id integer REFERENCES customers(id),
      invoice_id integer REFERENCES invoices(id),
      stripe_id text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS stripe_ledger_entries_tenant_idx ON stripe_ledger_entries (tenant_id, occurred_at DESC)`);
  } catch (error) {
    if (!ignorable(error)) throw error;
  }
}

async function ensureAiEmployeeTables(): Promise<void> {
  const ignorable = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return /does not exist/i.test(message);
  };
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS ai_employee_grants (
      user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      grants jsonb NOT NULL DEFAULT '{}'::jsonb
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ai_employee_grants_tenant_idx ON ai_employee_grants (tenant_id)`);
    await pool.query(`ALTER TABLE ai_employee_grants ADD COLUMN IF NOT EXISTS job_role text`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ai_provider_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      provider text NOT NULL,
      label text NOT NULL DEFAULT '',
      api_key_encrypted text NOT NULL,
      api_key_hint text NOT NULL,
      base_url text,
      enabled boolean NOT NULL DEFAULT true,
      created_by_user_id integer NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS ai_provider_connections_tenant_provider_uidx ON ai_provider_connections (tenant_id, provider)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ai_employee_settings (
      tenant_id integer PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
      auto_add boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ai_employee_drafts (
      id serial PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      employee_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      target_id integer,
      live_id integer,
      created_at timestamptz NOT NULL DEFAULT now(),
      reviewed_at timestamptz,
      reviewed_by_user_id integer REFERENCES users(id)
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ai_employee_drafts_tenant_status_idx ON ai_employee_drafts (tenant_id, status)`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_draft_alert_popup boolean NOT NULL DEFAULT true`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ai_employee_sops (
      id serial PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      employee_id integer REFERENCES users(id) ON DELETE SET NULL,
      title text NOT NULL,
      body text NOT NULL,
      category text NOT NULL DEFAULT 'general',
      source text NOT NULL DEFAULT 'internal',
      created_by_user_id integer REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ai_employee_sops_tenant_idx ON ai_employee_sops (tenant_id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ai_employee_notifications (
      id serial PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      employee_id integer REFERENCES users(id) ON DELETE SET NULL,
      kind text NOT NULL,
      question text NOT NULL,
      answer text,
      status text NOT NULL DEFAULT 'open',
      sop_id integer REFERENCES ai_employee_sops(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      answered_at timestamptz,
      answered_by_user_id integer REFERENCES users(id)
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ai_employee_notifications_tenant_status_idx ON ai_employee_notifications (tenant_id, status)`);
  } catch (error) {
    if (!ignorable(error)) throw error;
  }
  await ensureAiEmployeeAccessSchema();
}

async function publicRelationExists(name: string): Promise<boolean> {
  const result = await pool.query<{ oid: string | null }>(`SELECT to_regclass($1) AS oid`, [`public.${name}`]);
  return Boolean(result.rows[0]?.oid);
}

async function publicColumnExists(table: string, column: string): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Additive credential tables. Safe to call again if a process started before these columns existed. */
export async function ensureAiEmployeeAccessSchema(): Promise<void> {
  if (!aiEmployeeAccessSchemaEnsure) {
    aiEmployeeAccessSchemaEnsure = installAiEmployeeAccessSchema().finally(() => {
      aiEmployeeAccessSchemaEnsure = null;
    });
  }
  await aiEmployeeAccessSchemaEnsure;
}

async function credentialSchemaReady(): Promise<boolean> {
  if (!await publicRelationExists("external_connections") || !await publicRelationExists("ai_employee_access_codes")) {
    return false;
  }
  return await publicColumnExists("external_connections", "employee_id")
    && await publicColumnExists("external_connections", "area_access");
}

async function installAiEmployeeAccessSchema(): Promise<void> {
  // Empty databases can import this module before the base tables exist.
  if (!await publicRelationExists("users") || !await publicRelationExists("tenants") || !await publicRelationExists("external_connections")) {
    return;
  }
  // Skip ALTER when the additive objects are already present so request-time
  // checks do not take schema locks on a live database.
  if (await credentialSchemaReady()) return;
  await pool.query(`ALTER TABLE external_connections ADD COLUMN IF NOT EXISTS employee_id integer REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS external_connections_employee_uidx ON external_connections (employee_id) WHERE employee_id IS NOT NULL`);
  const hadAreaAccess = await publicColumnExists("external_connections", "area_access");
  await pool.query(`ALTER TABLE external_connections ADD COLUMN IF NOT EXISTS area_access jsonb NOT NULL DEFAULT '{}'::jsonb`);
  // A newly added column defaults to {}. Existing scoped connections kept their
  // grants in scopes, so copy those grants once. Later empty grants stay empty.
  if (!hadAreaAccess) {
    await pool.query(`
      UPDATE external_connections
      SET area_access = jsonb_strip_nulls(jsonb_build_object(
        'customers', CASE WHEN 'customers:read' = ANY(scopes) OR 'customers:contact' = ANY(scopes) THEN 'view' END,
        'customerPhone', CASE WHEN 'customers:contact' = ANY(scopes) THEN 'view' END,
        'customerEmail', CASE WHEN 'customers:contact' = ANY(scopes) THEN 'view' END,
        'jobs', CASE WHEN 'jobs:read' = ANY(scopes) THEN 'view' END,
        'equipment', CASE WHEN 'equipment:read' = ANY(scopes) THEN 'view' END,
        'billing', CASE WHEN 'invoices:read' = ANY(scopes) THEN 'view' END,
        'invoiceAmounts', CASE WHEN 'invoices:read' = ANY(scopes) THEN 'view' END,
        'tasks', CASE
          WHEN 'tasks:create' = ANY(scopes) AND allow_writes THEN 'edit'
          WHEN 'tasks:read' = ANY(scopes) OR 'tasks:create' = ANY(scopes) THEN 'view'
        END,
        'communications', CASE
          WHEN 'communications:ingest' = ANY(scopes) AND allow_writes THEN 'edit'
          WHEN 'communications:read' = ANY(scopes) OR 'communications:content' = ANY(scopes) OR 'communications:ingest' = ANY(scopes) THEN 'view'
        END,
        'messageContent', CASE
          WHEN 'communications:content' = ANY(scopes)
            AND ('communications:read' = ANY(scopes) OR 'communications:ingest' = ANY(scopes) OR 'communications:content' = ANY(scopes))
          THEN 'view'
        END
      ))
      WHERE area_access = '{}'::jsonb AND cardinality(scopes) > 0
    `);
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_employee_access_codes (
    employee_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    connection_id uuid NOT NULL REFERENCES external_connections(id) ON DELETE CASCADE,
    access_code_hash text NOT NULL,
    access_code_prefix text NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS ai_employee_access_codes_hash_uidx ON ai_employee_access_codes (access_code_hash)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ai_employee_access_codes_tenant_idx ON ai_employee_access_codes (tenant_id)`);

  if (!await publicColumnExists("external_connections", "employee_id")) {
    throw new Error("external_connections.employee_id is still missing after additive schema ensure");
  }
  if (!await publicColumnExists("external_connections", "area_access")) {
    throw new Error("external_connections.area_access is still missing after additive schema ensure");
  }
  if (!await publicRelationExists("ai_employee_access_codes")) {
    throw new Error("ai_employee_access_codes is still missing after additive schema ensure");
  }
}

async function ensureCallDispatchNotesTable(): Promise<void> {
  const ignorable = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return /does not exist/i.test(message);
  };
  try {
    if (!await publicRelationExists("tenants") || !await publicRelationExists("users") || !await publicRelationExists("customers") || !await publicRelationExists("properties")) {
      return;
    }
    await pool.query(`CREATE TABLE IF NOT EXISTS call_dispatch_notes (
      id serial PRIMARY KEY,
      tenant_id integer NOT NULL REFERENCES tenants(id),
      author_id integer NOT NULL REFERENCES users(id),
      customer_id integer NOT NULL REFERENCES customers(id),
      property_id integer REFERENCES properties(id),
      kind text NOT NULL,
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS call_dispatch_notes_tenant_customer_idx ON call_dispatch_notes (tenant_id, customer_id, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS call_dispatch_notes_tenant_property_idx ON call_dispatch_notes (tenant_id, property_id, created_at DESC)`);
  } catch (error) {
    if (!ignorable(error)) throw error;
  }
}

export * from "./schema";
