import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  ensureObjectStorageReady,
  localObjectRoot,
  ObjectStorageService,
  signLocalObjectAccess,
  usesDatabaseObjectStore,
  verifyLocalObjectAccess,
} from "./objectStorage";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const ORIGINAL = {
  LOCAL_OBJECT_DIR: process.env.LOCAL_OBJECT_DIR,
  PRIVATE_OBJECT_DIR: process.env.PRIVATE_OBJECT_DIR,
  RAILWAY_VOLUME_MOUNT_PATH: process.env.RAILWAY_VOLUME_MOUNT_PATH,
  DATABASE_URL: process.env.DATABASE_URL,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function readStoredBytes(objectPath: string): Promise<Buffer> {
  const file = await new ObjectStorageService().getObjectEntityFile(objectPath);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    file.createReadStream()
      .on("data", (chunk) => chunks.push(Buffer.from(chunk)))
      .on("error", reject)
      .on("end", resolve);
  });
  return Buffer.concat(chunks);
}

describe("private object storage defaults", () => {
  it("stores a private image in the database when object env vars are unset", async () => {
    process.env.DATABASE_URL ??= "postgresql://vexion:vexion@127.0.0.1:5432/vexion";
    delete process.env.LOCAL_OBJECT_DIR;
    delete process.env.PRIVATE_OBJECT_DIR;
    delete process.env.RAILWAY_VOLUME_MOUNT_PATH;
    expect(localObjectRoot()).toBe("");
    expect(usesDatabaseObjectStore()).toBe(true);
    expect(() => ensureObjectStorageReady()).not.toThrow();

    const stored = await new ObjectStorageService().savePrivateImage(PNG, "image/png");
    expect(stored).toMatch(/^\/objects\/uploads\//);

    const { db, privateObjectsTable } = await import("@workspace/db");
    const [row] = await db.select({
      objectPath: privateObjectsTable.objectPath,
      bytes: privateObjectsTable.bytes,
    }).from(privateObjectsTable).where(eq(privateObjectsTable.objectPath, stored)).limit(1);
    expect(row?.objectPath).toBe(stored);
    expect(Buffer.from(row?.bytes ?? []).equals(PNG)).toBe(true);

    const diskGuess = join(process.cwd(), "data", "private-objects");
    if (existsSync(diskGuess)) rmSync(diskGuess, { recursive: true, force: true });
    expect((await readStoredBytes(stored)).equals(PNG)).toBe(true);
  });

  it("does not fall back to a Railway volume when object env vars are unset", () => {
    process.env.DATABASE_URL ??= "postgresql://vexion:vexion@127.0.0.1:5432/vexion";
    delete process.env.LOCAL_OBJECT_DIR;
    delete process.env.PRIVATE_OBJECT_DIR;
    const volume = mkdtempSync(join(tmpdir(), "railway-volume-"));
    process.env.RAILWAY_VOLUME_MOUNT_PATH = volume;
    expect(localObjectRoot()).toBe("");
    expect(usesDatabaseObjectStore()).toBe(true);
  });

  it("fails clearly only when neither the database nor object env vars can work", () => {
    process.env.LOCAL_OBJECT_DIR = "/proc/vexion-cannot-write-objects";
    delete process.env.PRIVATE_OBJECT_DIR;
    expect(() => localObjectRoot()).toThrow(/LOCAL_OBJECT_DIR is set but cannot be written/);
  });

  it("fails clearly when no durable store is configured", () => {
    delete process.env.LOCAL_OBJECT_DIR;
    delete process.env.PRIVATE_OBJECT_DIR;
    delete process.env.DATABASE_URL;
    expect(() => ensureObjectStorageReady()).toThrow(/DATABASE_URL/);
  });

  it("signs local read URLs so a guessed path is not enough to download a private object", () => {
    const objectPath = "/objects/uploads/photo-1";
    const query = signLocalObjectAccess(objectPath, "GET", 60);
    const params = new URLSearchParams(query);
    expect(verifyLocalObjectAccess(objectPath, "GET", params.get("exp"), params.get("sig"))).toBe(true);
    expect(verifyLocalObjectAccess(objectPath, "GET", params.get("exp"), "00")).toBe(false);
    expect(verifyLocalObjectAccess("/objects/uploads/other", "GET", params.get("exp"), params.get("sig"))).toBe(false);
  });
});
