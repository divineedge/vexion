import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { ObjectStorageService, writeStoredObject } from "../lib/objectStorage";
import storageRouter from "./storage";

process.env.LOCAL_OBJECT_DIR ??= mkdtempSync(join(tmpdir(), "local-objects-"));
process.env.DATABASE_URL ??= "postgresql://vexion:vexion@127.0.0.1:5432/vexion";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe("local private object routes", () => {
  const app = express();
  app.use(storageRouter);

  it("rejects an unsigned download and serves a signed thumbnail URL", async () => {
    const objectPath = await new ObjectStorageService().savePrivateImage(PNG, "image/png");
    await writeStoredObject(objectPath, PNG, "image/png");
    const unsigned = await request(app).get(`/storage/local-objects/${objectPath.replace(/^\/objects\//, "")}`);
    expect(unsigned.status).toBe(401);

    const signedUrl = await new ObjectStorageService().generateSignedReadUrl(objectPath, 60);
    const path = new URL(signedUrl).pathname + new URL(signedUrl).search;
    const signed = await request(app).get(path.replace(/^\/api/, ""));
    expect(signed.status).toBe(200);
    expect(signed.headers["content-type"]).toMatch(/image\/png/);
    expect(Buffer.from(signed.body).equals(PNG)).toBe(true);
  });

  it("keeps a database-stored photo readable through a signed URL after disk is gone", async () => {
    const previousLocal = process.env.LOCAL_OBJECT_DIR;
    const previousPrivate = process.env.PRIVATE_OBJECT_DIR;
    delete process.env.LOCAL_OBJECT_DIR;
    delete process.env.PRIVATE_OBJECT_DIR;
    try {
      const objectPath = await new ObjectStorageService().savePrivateImage(PNG, "image/png");
      const unsigned = await request(app).get(`/storage/local-objects/${objectPath.replace(/^\/objects\//, "")}`);
      expect(unsigned.status).toBe(401);

      const signedUrl = await new ObjectStorageService().generateSignedReadUrl(objectPath, 60);
      const path = new URL(signedUrl).pathname + new URL(signedUrl).search;
      const signed = await request(app).get(path.replace(/^\/api/, ""));
      expect(signed.status).toBe(200);
      expect(Buffer.from(signed.body).equals(PNG)).toBe(true);
    } finally {
      if (previousLocal === undefined) delete process.env.LOCAL_OBJECT_DIR;
      else process.env.LOCAL_OBJECT_DIR = previousLocal;
      if (previousPrivate === undefined) delete process.env.PRIVATE_OBJECT_DIR;
      else process.env.PRIVATE_OBJECT_DIR = previousPrivate;
    }
  });
});
