import { eq } from "drizzle-orm";
import { db, pool, privateObjectsTable } from "@workspace/db";
import { logoBytesBuffer } from "./companyLogo";

let schemaReady: Promise<void> | null = null;

export async function ensurePrivateObjectsSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE TABLE IF NOT EXISTS private_objects (
        object_path text PRIMARY KEY,
        content_type text NOT NULL,
        bytes bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `).then(() => undefined).catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}

export async function writeDatabaseObject(objectPath: string, bytes: Buffer, contentType: string): Promise<void> {
  await ensurePrivateObjectsSchema();
  await db.insert(privateObjectsTable).values({
    objectPath,
    contentType,
    bytes,
  }).onConflictDoUpdate({
    target: privateObjectsTable.objectPath,
    set: { contentType, bytes },
  });
}

export async function readDatabaseObject(objectPath: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  await ensurePrivateObjectsSchema();
  const [row] = await db.select({
    bytes: privateObjectsTable.bytes,
    contentType: privateObjectsTable.contentType,
  }).from(privateObjectsTable).where(eq(privateObjectsTable.objectPath, objectPath)).limit(1);
  const bytes = logoBytesBuffer(row?.bytes);
  if (!row || !bytes) return null;
  return { bytes, contentType: row.contentType };
}

export async function deleteDatabaseObject(objectPath: string): Promise<void> {
  await ensurePrivateObjectsSchema();
  await db.delete(privateObjectsTable).where(eq(privateObjectsTable.objectPath, objectPath));
}
