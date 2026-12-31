import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, ensureAiEmployeeAccessSchema, inventoryItemsTable, tenantsTable, usersTable } from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import { applyInventoryPayload, buildInventoryDraft } from "../lib/inventoryCoverageAi";
import inventoryRouter from "./inventory";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";

process.env.LOCAL_OBJECT_DIR ??= mkdtempSync(join(tmpdir(), "inventory-draft-markup-"));

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("inventory edit drafts keep markup", () => {
  const app = express();
  app.use(express.json({ limit: "8mb" }));
  let tenantId = 0;
  let ownerId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenantId, verifiedUserId: ownerId });
    next();
  });
  app.use(inventoryRouter);
  app.use(aiRouter);
  app.use(apiRouter);

  const asOwner = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(ownerId) });

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    await ensureAiEmployeeAccessSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `Markup drafts ${suffix}`, defaultMarkupPct: 20 }).returning();
    tenantId = tenant.id;
    ownerId = (await db.insert(usersTable).values({
      tenantId, name: "Owner", email: `owner-markup-${suffix}@example.invalid`, role: "company_owner",
    }).returning())[0].id;
  });

  afterAll(async () => {
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId)).catch(() => undefined);
  });

  it("carries markupPct on a quantity edit draft and keeps it after approval", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Custom markup valve", sku: `CMV-${suffix}`, costPrice: 10, markupPct: 35, quantity: 4,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.markupPct).toBe(35);
    const itemId = created.body.id as number;

    const draft = await buildInventoryDraft(tenantId, { quantity: 9 }, itemId);
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.payload.markupPct).toBe(35);

    await applyInventoryPayload(tenantId, draft.payload, itemId);
    const [row] = await db.select().from(inventoryItemsTable).where(eq(inventoryItemsTable.id, itemId));
    expect(row.quantity).toBe(9);
    expect(row.markupPct).toBe(35);
    expect(row.markedUpPrice).toBe(13.5);

    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.markupPct).toBe(35);
    expect(live.body.quantity).toBe(9);
  });

  it("keeps custom markup when applying an older draft that omitted markupPct", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Omitted markup valve", sku: `OMV-${suffix}`, costPrice: 8, markupPct: 40, quantity: 2, description: "Keep me",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const itemId = created.body.id as number;

    await applyInventoryPayload(tenantId, {
      area: "inventory",
      recordId: itemId,
      name: "Omitted markup valve",
      sku: `OMV-${suffix}`,
      taxInclusiveUnitCost: 8,
      quantity: 6,
    }, itemId);

    const [row] = await db.select().from(inventoryItemsTable).where(eq(inventoryItemsTable.id, itemId));
    expect(row.quantity).toBe(6);
    expect(row.markupPct).toBe(40);
    expect(row.description).toBe("Keep me");
    expect(row.markedUpPrice).toBe(11.2);
  });

  it("keeps company-standard markup unmarked after a photo-only draft", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Standard markup valve", sku: `SMV-${suffix}`, costPrice: 10, quantity: 1,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const itemId = created.body.id as number;
    const [before] = await db.select().from(inventoryItemsTable).where(eq(inventoryItemsTable.id, itemId));
    expect(before.markupPct).toBeNull();

    const draft = await buildInventoryDraft(tenantId, { photoUrl: PNG }, itemId);
    expect(draft.ok, JSON.stringify(draft)).toBe(true);
    if (!draft.ok) return;
    expect(draft.payload.photoUrl).toMatch(/^\/objects\//);
    expect(draft.payload.markupPct).toBe(20);

    await applyInventoryPayload(tenantId, draft.payload, itemId);
    const [after] = await db.select().from(inventoryItemsTable).where(eq(inventoryItemsTable.id, itemId));
    expect(after.markupPct).toBeNull();
    expect(after.photoUrl).toBe(draft.payload.photoUrl);
    expect(after.quantity).toBe(1);
  });
});
