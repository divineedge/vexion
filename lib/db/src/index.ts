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
await ensureAiEmployeeTables();
await ensurePropertyNicknameColumn();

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
  const column = await pool.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'employee_id'`,
  );
  return (column.rowCount ?? 0) > 0;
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

  const column = await pool.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'employee_id'`,
  );
  if ((column.rowCount ?? 0) === 0) {
    throw new Error("external_connections.employee_id is still missing after additive schema ensure");
  }
  if (!await publicRelationExists("ai_employee_access_codes")) {
    throw new Error("ai_employee_access_codes is still missing after additive schema ensure");
  }
}

export * from "./schema";
