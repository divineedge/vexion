import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

export const INVENTORY_KIT_SQL = [
  `CREATE TABLE IF NOT EXISTS inventory_part_links (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    parent_item_id integer NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
    parent_quantity double precision NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS inventory_part_links_parent
    ON inventory_part_links (tenant_id, parent_item_id)`,
  `CREATE TABLE IF NOT EXISTS inventory_part_link_components (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    link_id integer NOT NULL REFERENCES inventory_part_links(id) ON DELETE CASCADE,
    inventory_item_id integer NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
    quantity double precision NOT NULL,
    sort_order integer NOT NULL DEFAULT 0
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS inventory_part_link_components_item
    ON inventory_part_link_components (link_id, inventory_item_id)`,
  `ALTER TABLE inventory_part_links ADD COLUMN IF NOT EXISTS cost_override double precision`,
  `CREATE TABLE IF NOT EXISTS inventory_kit_uses (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    use_key text NOT NULL,
    inventory_item_id integer NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
    units double precision NOT NULL,
    job_id integer,
    blueprint_id integer,
    parent_usage jsonb NOT NULL DEFAULT '{}'::jsonb,
    kit_usage jsonb NOT NULL DEFAULT '[]'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS inventory_kit_uses_key
    ON inventory_kit_uses (tenant_id, use_key)`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS catalog_kind text NOT NULL DEFAULT 'part'`,
  `CREATE INDEX IF NOT EXISTS inventory_items_catalog_kind_idx ON inventory_items (tenant_id, catalog_kind)`,
];

/**
 * Items that already have linked parts are kits. This does not change quantities
 * or the link rows. Safe to run more than once.
 */
export const INVENTORY_KIT_CLASSIFY_SQL = `UPDATE inventory_items AS item
SET catalog_kind = 'kit'
WHERE item.catalog_kind = 'part'
  AND EXISTS (
    SELECT 1 FROM inventory_part_links AS link
    WHERE link.parent_item_id = item.id
      AND link.tenant_id = item.tenant_id
  )`;

let kitIdentityReady: Promise<void> | null = null;

/** Adds the kit column if needed, then classifies existing linked items once per process. */
export function ensureInventoryKitIdentity(): Promise<void> {
  if (kitIdentityReady) return kitIdentityReady;
  kitIdentityReady = (async () => {
    await installInventoryKitSchema();
    await db.execute(sql.raw(INVENTORY_KIT_CLASSIFY_SQL));
  })().catch(error => {
    kitIdentityReady = null;
    throw error;
  });
  return kitIdentityReady;
}

let kitSchemaReady: Promise<void> | null = null;

/** Idempotent. Safe to run before a job use so linked parts exist even if startup skipped a step. */
export function installInventoryKitSchema(): Promise<void> {
  if (!kitSchemaReady) {
    kitSchemaReady = (async () => {
      for (const statement of INVENTORY_KIT_SQL) {
        await db.execute(sql.raw(statement));
      }
    })().catch((error) => {
      kitSchemaReady = null;
      throw error;
    });
  }
  return kitSchemaReady;
}
