import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { ObjectStorageService, writeLocalObject } from "../lib/objectStorage";
import storageRouter from "./storage";

process.env.LOCAL_OBJECT_DIR ??= mkdtempSync(join(tmpdir(), "local-objects-"));
process.env.DATABASE_URL ??= "postgresql://vexion:vexion@127.0.0.1:5432/vexion";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe("local private object routes", () => {
  const app = express();
  app.use(storageRouter);

  it("rejects an unsigned download and serves a signed thumbnail URL", async () => {
    const objectPath = await new ObjectStorageService().savePrivateImage(PNG, "image/png");
    writeLocalObject(objectPath, PNG, "image/png");
    const unsigned = await request(app).get(`/storage/local-objects/${objectPath.replace(/^\/objects\//, "")}`);
    expect(unsigned.status).toBe(401);

    const signedUrl = await new ObjectStorageService().generateSignedReadUrl(objectPath, 60);
    const path = new URL(signedUrl).pathname + new URL(signedUrl).search;
    const signed = await request(app).get(path.replace(/^\/api/, ""));
    expect(signed.status).toBe(200);
    expect(signed.headers["content-type"]).toMatch(/image\/png/);
    expect(Buffer.from(signed.body).equals(PNG)).toBe(true);
  });
});
