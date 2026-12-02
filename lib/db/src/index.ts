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

// Kit identity is additive. Existing quantities and part links are left in place.
// Classifying a linked item as a kit does not change its stock. A database that
// does not have inventory yet skips this until the tables exist.
await ensureInventoryKitColumn();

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

export * from "./schema";
