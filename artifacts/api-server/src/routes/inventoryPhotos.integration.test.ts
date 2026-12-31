import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, ensureAiEmployeeAccessSchema, privateObjectsTable, tenantsTable, usersTable } from "@workspace/db";
import { installInventoryCostSchema } from "../lib/inventoryCosting";
import { ObjectStorageService } from "../lib/objectStorage";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import inventoryRouter from "./inventory";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";

process.env.LOCAL_OBJECT_DIR ??= mkdtempSync(join(tmpdir(), "inventory-photos-"));

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("inventory photos", () => {
  const app = express();
  app.use(express.json({ limit: "8mb" }));
  let tenantId = 0;
  let otherTenantId = 0;
  let ownerId = 0;
  let techId = 0;
  let otherOwnerId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    const tenant = Number(req.headers["x-tenant-id"] ?? tenantId);
    const user = Number(req.headers["x-user-id"] ?? ownerId);
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: user });
    next();
  });
  app.use(inventoryRouter);
  app.use(aiRouter);
  app.use(apiRouter);

  const asOwner = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(ownerId) });
  const asTech = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(techId) });
  const asOther = () => ({ "x-tenant-id": String(otherTenantId), "x-user-id": String(otherOwnerId) });

  beforeAll(async () => {
    await installInventoryCostSchema();
    await installAdditiveSettingsSchema();
    await ensureAiEmployeeAccessSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `Photos ${suffix}`, defaultMarkupPct: 20 }).returning();
    const [other] = await db.insert(tenantsTable).values({ name: `Other photos ${suffix}`, defaultMarkupPct: 20 }).returning();
    tenantId = tenant.id;
    otherTenantId = other.id;
    ownerId = (await db.insert(usersTable).values({ tenantId, name: "Owner", email: `owner-photo-${suffix}@example.invalid`, role: "company_owner" }).returning())[0].id;
    techId = (await db.insert(usersTable).values({ tenantId, name: "Tech", email: `tech-photo-${suffix}@example.invalid`, role: "technician" }).returning())[0].id;
    otherOwnerId = (await db.insert(usersTable).values({ tenantId: otherTenantId, name: "Other", email: `other-photo-${suffix}@example.invalid`, role: "company_owner" }).returning())[0].id;
  });

  afterAll(async () => {
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId)).catch(() => undefined);
  });

  it("lets staff add, replace, and remove a photo and shows it on the list", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Photo valve", sku: `PV-${suffix}`, costPrice: 4, quantity: 2, photoUrl: PNG,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.photoUrl).toMatch(/^\/objects\//);
    const itemId = created.body.id as number;

    const listed = await request(app).get("/inventory").set(asOwner());
    expect(listed.body.find((row: { id: number }) => row.id === itemId).photoUrl).toBe(created.body.photoUrl);

    const replaced = await request(app).patch(`/inventory/${itemId}`).set(asOwner()).send({ photoUrl: PNG });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(replaced.body.photoUrl).toMatch(/^\/objects\//);
    expect(replaced.body.photoUrl).not.toBe(created.body.photoUrl);

    const removed = await request(app).patch(`/inventory/${itemId}`).set(asOwner()).send({ photoUrl: null });
    expect(removed.status).toBe(200);
    expect(removed.body.photoUrl).toBeNull();
  });

  it("rejects a non-image, a technician write, a local URL, and another company's item", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Guard valve", sku: `GV-${suffix}`, costPrice: 3, quantity: 1,
    });
    expect(created.status).toBe(201);
    const itemId = created.body.id as number;

    const svg = await request(app).patch(`/inventory/${itemId}`).set(asOwner()).send({
      photoBase64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>").toString("base64"),
    });
    expect(svg.status).toBe(400);

    const local = await request(app).patch(`/inventory/${itemId}`).set(asOwner()).send({ photoUrl: "https://127.0.0.1/part.png" });
    expect(local.status).toBe(400);

    expect((await request(app).patch(`/inventory/${itemId}`).set(asTech()).send({ photoUrl: PNG })).status).toBe(403);
    expect((await request(app).patch(`/inventory/${itemId}`).set(asOther()).send({ photoUrl: PNG })).status).toBe(404);
  });

  it("lets the Bookkeeper draft a photo, keeps the live item unchanged, and shows the photo after approval", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Book valve", sku: `BV-${suffix}`, costPrice: 5, quantity: 1,
    });
    const itemId = created.body.id as number;
    const drafter = await request(app).post("/ai-employees").set(asOwner()).send({ name: "Bookkeeper" });
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).set(asOwner()).send({ areas: { inventory: "draft" } })).status).toBe(200);

    const drafted = await request(app).post("/ai-employee-api/v1/work")
      .set("authorization", `Bearer ${drafter.body.apiCode}`)
      .set("x-access-code", drafter.body.accessCode)
      .send({ area: "inventory", mode: "edit", recordId: itemId, change: { photoUrl: PNG } });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect(drafted.body.record.photoUrl).toMatch(/^\/objects\//);

    const liveBefore = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(liveBefore.body.photoUrl).toBeNull();

    const viewed = await request(app).post("/ai-employee-api/v1/work")
      .set("authorization", `Bearer ${drafter.body.apiCode}`)
      .set("x-access-code", drafter.body.accessCode)
      .send({ area: "inventory", mode: "view", recordId: itemId });
    expect(viewed.status).toBe(200);
    expect(viewed.body.record.photoUrl).toBeNull();

    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const liveAfter = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(liveAfter.body.photoUrl).toBe(drafted.body.record.photoUrl);

    const listed = await request(app).post("/ai-employee-api/v1/work")
      .set("authorization", `Bearer ${drafter.body.apiCode}`)
      .set("x-access-code", drafter.body.accessCode)
      .send({ area: "inventory", mode: "view" });
    expect(listed.status).toBe(200);
    const row = (listed.body.record.records as Array<{ id: number; photoUrl: string | null }>).find((item) => item.id === itemId);
    expect(row?.photoUrl).toBe(drafted.body.record.photoUrl);

    const me = await request(app).get("/ai-employee-api/v1/me")
      .set("authorization", `Bearer ${drafter.body.apiCode}`)
      .set("x-access-code", drafter.body.accessCode);
    expect(me.status).toBe(200);
    const inventory = (me.body.areaCatalog as Array<{ id: string; description: string }>).find((area) => area.id === "inventory");
    expect(inventory?.description).toMatch(/photoUrl/);
  });

  it("stores inventory photos when production object env vars are missing", async () => {
    const previousLocal = process.env.LOCAL_OBJECT_DIR;
    const previousPrivate = process.env.PRIVATE_OBJECT_DIR;
    delete process.env.LOCAL_OBJECT_DIR;
    delete process.env.PRIVATE_OBJECT_DIR;
    try {
      const created = await request(app).post("/inventory").set(asOwner()).send({
        name: "Default store valve", sku: `DSV-${suffix}`, costPrice: 4, quantity: 1, photoUrl: PNG,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.photoUrl).toMatch(/^\/objects\//);
      expect(JSON.stringify(created.body)).not.toMatch(/PRIVATE_OBJECT_DIR/);

      const [stored] = await db.select({
        objectPath: privateObjectsTable.objectPath,
        bytes: privateObjectsTable.bytes,
      }).from(privateObjectsTable).where(eq(privateObjectsTable.objectPath, created.body.photoUrl)).limit(1);
      expect(stored?.objectPath).toBe(created.body.photoUrl);
      expect(Buffer.from(stored?.bytes ?? []).length).toBeGreaterThan(0);

      const diskGuess = join(process.cwd(), "data", "private-objects");
      if (existsSync(diskGuess)) rmSync(diskGuess, { recursive: true, force: true });
      const file = await new ObjectStorageService().getObjectEntityFile(created.body.photoUrl);
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        file.createReadStream()
          .on("data", (chunk) => chunks.push(Buffer.from(chunk)))
          .on("error", reject)
          .on("end", resolve);
      });
      expect(Buffer.concat(chunks).length).toBeGreaterThan(0);

      const kept = await request(app).get(`/inventory/${created.body.id}`).set(asOwner());
      expect(kept.status).toBe(200);
      expect(kept.body.photoUrl).toBe(created.body.photoUrl);
    } finally {
      if (previousLocal === undefined) delete process.env.LOCAL_OBJECT_DIR;
      else process.env.LOCAL_OBJECT_DIR = previousLocal;
      if (previousPrivate === undefined) delete process.env.PRIVATE_OBJECT_DIR;
      else process.env.PRIVATE_OBJECT_DIR = previousPrivate;
    }
  });
});
