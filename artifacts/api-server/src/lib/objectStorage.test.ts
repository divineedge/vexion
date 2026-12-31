import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureObjectStorageReady,
  localObjectRoot,
  ObjectStorageService,
  signLocalObjectAccess,
  verifyLocalObjectAccess,
} from "./objectStorage";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const ORIGINAL = {
  LOCAL_OBJECT_DIR: process.env.LOCAL_OBJECT_DIR,
  PRIVATE_OBJECT_DIR: process.env.PRIVATE_OBJECT_DIR,
  RAILWAY_VOLUME_MOUNT_PATH: process.env.RAILWAY_VOLUME_MOUNT_PATH,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("private object storage defaults", () => {
  it("stores a private image when PRIVATE_OBJECT_DIR and LOCAL_OBJECT_DIR are unset", async () => {
    delete process.env.LOCAL_OBJECT_DIR;
    delete process.env.PRIVATE_OBJECT_DIR;
    delete process.env.RAILWAY_VOLUME_MOUNT_PATH;
    const root = localObjectRoot();
    expect(root.length).toBeGreaterThan(0);
    expect(() => ensureObjectStorageReady()).not.toThrow();

    const stored = await new ObjectStorageService().savePrivateImage(PNG, "image/png");
    expect(stored).toMatch(/^\/objects\/uploads\//);
    const diskPath = join(root, stored.replace(/^\/objects\//, ""));
    expect(readFileSync(diskPath).equals(PNG)).toBe(true);
  });

  it("prefers a Railway volume mount when no object env var is set", () => {
    delete process.env.LOCAL_OBJECT_DIR;
    delete process.env.PRIVATE_OBJECT_DIR;
    const volume = mkdtempSync(join(tmpdir(), "railway-volume-"));
    process.env.RAILWAY_VOLUME_MOUNT_PATH = volume;
    expect(localObjectRoot()).toBe(join(volume, "private-objects"));
  });

  it("fails clearly only when neither local disk nor PRIVATE_OBJECT_DIR can work", () => {
    process.env.LOCAL_OBJECT_DIR = "/proc/vexion-cannot-write-objects";
    delete process.env.PRIVATE_OBJECT_DIR;
    expect(() => localObjectRoot()).toThrow(/LOCAL_OBJECT_DIR is set but cannot be written/);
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
