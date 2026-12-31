import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import {
  db,
  inventoryCostLotsTable,
  inventoryItemsTable,
  inventoryLocationStockTable,
  inventoryLocationsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { installInventoryCostSchema } from "../lib/inventoryCosting";
import { ensureInventoryKitIdentity } from "../lib/inventoryKitSchema";
import inventoryRouter from "./inventory";
import inventoryLocationsRouter from "./inventoryLocations";

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const current = req as typeof req & { user?: { id: number; business_id: number }; verifiedTenantId?: number; verifiedUserId?: number };
  current.user = { id: Number(req.headers["x-user-id"]), business_id: Number(req.headers["x-tenant-id"]) };
  current.verifiedTenantId = current.user.business_id;
  current.verifiedUserId = current.user.id;
  next();
});
app.use(inventoryRouter);
app.use(inventoryLocationsRouter);
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const err = error as { message?: string; cause?: { message?: string }; stack?: string };
  res.status(500).json({ error: err.message, cause: err.cause?.message, stack: err.stack });
});

describe("inventory list", () => {
  let tenantId = 0;
  let userId = 0;

  beforeAll(async () => {
    await installInventoryCostSchema();
    await ensureInventoryKitIdentity();
    const [tenant] = await db.insert(tenantsTable).values({ name: "List repro", defaultMarkupPct: 20 }).returning();
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Owner",
      email: `owner-${tenantId}@list.invalid`,
      role: "company_owner",
    }).returning();
    userId = user.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(inventoryLocationStockTable).where(eq(inventoryLocationStockTable.tenantId, tenantId));
    await db.delete(inventoryLocationsTable).where(eq(inventoryLocationsTable.tenantId, tenantId));
    await db.delete(inventoryCostLotsTable).where(eq(inventoryCostLotsTable.tenantId, tenantId));
    await db.delete(inventoryItemsTable).where(eq(inventoryItemsTable.tenantId, tenantId));
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId)).catch(() => undefined);
  });

  const authed = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(userId) });

  it("lists every counted item, including older parts with no type, size, material, or schedule", async () => {
    const [older] = await db.insert(inventoryItemsTable).values({
      tenantId,
      name: "Old gate valve",
      sku: "OLD-VALVE",
      quantity: 4,
      unitPrice: 8,
      markedUpPrice: 10,
      unit: "each",
    }).returning();
    const [kit] = await db.insert(inventoryItemsTable).values({
      tenantId,
      name: "Old zone kit",
      sku: "OLD-KIT",
      quantity: 2,
      unitPrice: 20,
      markedUpPrice: 25,
      unit: "each",
      catalogKind: "kit",
    }).returning();
    const [located] = await db.insert(inventoryItemsTable).values({
      tenantId,
      name: "Warehouse coupling",
      sku: "OLD-COUPLE",
      quantity: 6,
      unitPrice: 3,
      markedUpPrice: 4,
      unit: "each",
      category: "Irrigation",
    }).returning();
    const [location] = await db.insert(inventoryLocationsTable).values({
      tenantId,
      name: "Main warehouse",
      type: "warehouse",
    }).returning();
    await db.insert(inventoryLocationStockTable).values({
      tenantId,
      inventoryItemId: located.id,
      locationId: location.id,
      quantity: 6,
      reorderPoint: 1,
    });

    const summary = await request(app).get("/inventory/summary").set(authed());
    expect(summary.status, JSON.stringify(summary.body)).toBe(200);
    expect(summary.body.totalItems).toBe(3);

    const listed = await request(app).get("/inventory").set(authed());
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body).toHaveLength(summary.body.totalItems);
    expect(listed.body.map((row: { id: number }) => row.id).sort((a: number, b: number) => a - b)).toEqual(
      [older.id, kit.id, located.id].sort((a, b) => a - b),
    );

    const olderRow = listed.body.find((row: { id: number }) => row.id === older.id);
    expect(olderRow.typeId).toBeNull();
    expect(olderRow.sizeId).toBeNull();
    expect(olderRow.material).toBeNull();
    expect(olderRow.scheduleRating).toBeNull();
    expect(olderRow.name).toBe("Old gate valve");

    const kitRow = listed.body.find((row: { id: number }) => row.id === kit.id);
    expect(kitRow.catalogKind).toBe("kit");

    const detail = await request(app).get(`/inventory/${located.id}`).set(authed());
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.name).toBe("Warehouse coupling");

    const stock = await request(app).get(`/inventory/locations/${location.id}/stock`).set(authed());
    expect(stock.status, JSON.stringify(stock.body)).toBe(200);
    expect(stock.body.some((row: { inventoryItemId: number }) => row.inventoryItemId === located.id)).toBe(true);
  });
});
