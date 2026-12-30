import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, inventoryLocationsTable, inventoryLocationStockTable, inventoryTransfersTable, inventoryItemsTable, tenantsTable, usersTable } from "@workspace/db";
import { eq, and, sql, inArray } from "drizzle-orm";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { resolveInventorySell } from "../lib/pipeStock";
import { stockOwnerId } from "../lib/inventoryDuplicate";
import { parseReorderPoint } from "../lib/reorderPoint";
import { parseStockAmount, parseStockDelta } from "../lib/stockQuantity";

const router: IRouter = Router();
const LOCATION_TYPES = ["warehouse", "trailer", "other"] as const;
type LocationType = (typeof LOCATION_TYPES)[number];

function locationFields(
  body: { name?: unknown; description?: unknown; type?: unknown; isActive?: unknown },
  mode: "create" | "update",
): { error: string } | { updates: Partial<typeof inventoryLocationsTable.$inferInsert> } {
  const updates: Partial<typeof inventoryLocationsTable.$inferInsert> = {};
  if (body.name !== undefined || mode === "create") {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return { error: "name is required" };
    if (name.length > 120) return { error: "name must be 120 characters or less" };
    updates.name = name;
  }
  if (body.description !== undefined) {
    if (body.description == null || body.description === "") updates.description = null;
    else if (typeof body.description !== "string") return { error: "description must be text" };
    else {
      const description = body.description.trim();
      updates.description = description ? description : null;
    }
  }
  if (body.type !== undefined) {
    if (typeof body.type !== "string" || !LOCATION_TYPES.includes(body.type as LocationType)) {
      return { error: "type must be warehouse, trailer, or other" };
    }
    updates.type = body.type;
  } else if (mode === "create") updates.type = "warehouse";
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") return { error: "isActive must be true or false" };
    updates.isActive = body.isActive;
  } else if (mode === "create") updates.isActive = true;
  return { updates };
}

function refusal(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

async function countRows(tx: { execute: (query: ReturnType<typeof sql>) => Promise<{ rows: Array<Record<string, unknown>> }> }, query: ReturnType<typeof sql>): Promise<number> {
  const result = await tx.execute(query);
  return Number(result.rows[0]?.n ?? 0);
}

function deletionBlockedMessage(name: string, reasons: string[]): string {
  return `Could not delete ${name}. ${reasons.join(" ")} Nothing was deleted, and stock quantities were not changed.`;
}

async function getUserRole(tenantId: number, userId: number): Promise<string | null> {
  const [user] = await db
    .select({ role: usersTable.role })
    .from(usersTable)
    .where(and(eq(usersTable.id, userId), eq(usersTable.tenantId, tenantId)));
  return user?.role ?? null;
}

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getUserRole(tenantId, userId);
  if (role === "technician") {
    res.status(403).json({ error: "Technicians cannot manage inventory locations" });
    return;
  }
  next();
}

function formatLocation(loc: typeof inventoryLocationsTable.$inferSelect) {
  return {
    id: loc.id,
    tenantId: loc.tenantId,
    name: loc.name,
    description: loc.description ?? null,
    type: loc.type,
    isActive: loc.isActive,
    createdAt: loc.createdAt.toISOString(),
    updatedAt: loc.updatedAt.toISOString(),
  };
}

async function companyMarkup(tenantId: number): Promise<number> {
  const [row] = await db.select({ defaultMarkupPct: tenantsTable.defaultMarkupPct }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  return row?.defaultMarkupPct ?? 20;
}

function sellFor(item: { unitPrice: number; pricePerFoot?: number | null; markedUpPrice: number; markupPct?: number | null }, markup: number): number {
  return resolveInventorySell({
    cost: item.unitPrice,
    pricePerFoot: item.pricePerFoot,
    markedUpPrice: item.markedUpPrice,
    defaultMarkupPct: markup,
    itemMarkupPct: item.markupPct,
  }).sellPrice;
}

function formatStockEntry(
  stock: typeof inventoryLocationStockTable.$inferSelect,
  extras: { itemName?: string; itemSku?: string; locationName?: string; unitPrice?: number; unit?: string }
) {
  return {
    id: stock.id,
    tenantId: stock.tenantId,
    inventoryItemId: stock.inventoryItemId,
    itemName: extras.itemName ?? "",
    itemSku: extras.itemSku ?? "",
    locationId: stock.locationId,
    locationName: extras.locationName ?? "",
    quantity: stock.quantity,
    reorderPoint: stock.reorderPoint,
    isLowStock: stock.quantity <= stock.reorderPoint,
    unitPrice: extras.unitPrice ?? 0,
    unit: extras.unit ?? "each",
  };
}

// ─── Locations CRUD ────────────────────────────────────────────────────────────

router.get("/inventory/locations", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rows = await db
    .select()
    .from(inventoryLocationsTable)
    .where(eq(inventoryLocationsTable.tenantId, tenantId))
    .orderBy(inventoryLocationsTable.name);
  res.set("Cache-Control", "private, no-store");
  res.json(rows.map(formatLocation));
});

router.post("/inventory/locations", requireAdmin, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const parsed = locationFields(req.body ?? {}, "create");
  if ("error" in parsed) { res.status(400).json({ error: parsed.error }); return; }

  const [loc] = await db.insert(inventoryLocationsTable).values({
    tenantId,
    name: String(parsed.updates.name),
    description: parsed.updates.description ?? null,
    type: parsed.updates.type ?? "warehouse",
    isActive: parsed.updates.isActive ?? true,
  }).returning();

  res.status(201).json(formatLocation(loc));
});

router.patch("/inventory/locations/:id", requireAdmin, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const parsed = locationFields(req.body ?? {}, "update");
  if ("error" in parsed) { res.status(400).json({ error: parsed.error }); return; }
  if (Object.keys(parsed.updates).length === 0) { res.status(400).json({ error: "Nothing to update" }); return; }

  const [updated] = await db.update(inventoryLocationsTable)
    .set(parsed.updates)
    .where(and(eq(inventoryLocationsTable.id, id), eq(inventoryLocationsTable.tenantId, tenantId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  res.json(formatLocation(updated));
});

router.delete("/inventory/locations/:id", requireAdmin, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  try {
    await db.transaction(async (tx) => {
      // Same lock stock transfers, receipts, and job usage take, so a quantity
      // cannot change between this check and the delete.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${tenantId}, -19001)`);
      const [location] = await tx.select().from(inventoryLocationsTable)
        .where(and(eq(inventoryLocationsTable.id, id), eq(inventoryLocationsTable.tenantId, tenantId)))
        .for("update");
      if (!location) throw refusal(404, "Location not found");

      const stockRows = await tx.select().from(inventoryLocationStockTable)
        .where(and(eq(inventoryLocationStockTable.locationId, id), eq(inventoryLocationStockTable.tenantId, tenantId)))
        .for("update");
      const held = stockRows.filter(row => row.quantity !== 0);
      const reasons: string[] = [];
      if (held.length) {
        const itemIds = [...new Set(held.map(row => row.inventoryItemId))];
        const items = await tx.select({ id: inventoryItemsTable.id, name: inventoryItemsTable.name })
          .from(inventoryItemsTable)
          .where(and(eq(inventoryItemsTable.tenantId, tenantId), inArray(inventoryItemsTable.id, itemIds)));
        const names = new Map(items.map(item => [item.id, item.name]));
        const listed = held.slice(0, 8).map(row => `${names.get(row.inventoryItemId) ?? "Item"} (${row.quantity})`).join(", ");
        const extra = held.length > 8 ? `, and ${held.length - 8} more` : "";
        reasons.push(`It still holds stock: ${listed}${extra}. Transfer that stock to another location or adjust it to zero before deleting this location.`);
      }

      const transfers = await countRows(tx, sql`
        SELECT count(*)::int AS n FROM inventory_transfers
        WHERE tenant_id = ${tenantId}
          AND (from_location_id = ${id} OR to_location_id = ${id})
      `);
      if (transfers > 0) {
        reasons.push(`It is part of ${transfers} stock transfer record${transfers === 1 ? "" : "s"}. Deleting it would leave that history without this location.`);
      }

      const assigned = await tx.select({ name: usersTable.name }).from(usersTable)
        .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.assignedLocationId, id)));
      if (assigned.length) {
        const who = assigned.slice(0, 5).map(user => user.name).join(", ");
        const extra = assigned.length > 5 ? `, and ${assigned.length - 5} more` : "";
        reasons.push(`${assigned.length === 1 ? `${who} is` : `${assigned.length} team members are`} still assigned to this location${assigned.length === 1 ? "" : ` (${who}${extra})`}. Reassign them before deleting it.`);
      }

      const jobUses = await countRows(tx, sql`
        SELECT count(*)::int AS n FROM jobs
        WHERE tenant_id = ${tenantId}
          AND (
            COALESCE(job_parts, '[]'::jsonb) @> ${JSON.stringify([{ _stockUsage: { locations: [{ locationId: id }] } }])}::jsonb
            OR COALESCE(job_parts, '[]'::jsonb) @> ${JSON.stringify([{ _kitUsage: [{ _stockUsage: { locations: [{ locationId: id }] } }] }])}::jsonb
          )
      `);
      if (jobUses > 0) {
        reasons.push(`It is recorded on ${jobUses} job${jobUses === 1 ? "" : "s"} where stock was used. Deleting it would leave that usage history without this location.`);
      }

      const kitTable = await tx.execute(sql`SELECT to_regclass('public.inventory_kit_uses') AS name`);
      if (kitTable.rows[0]?.name) {
        const kitUses = await countRows(tx, sql`
          SELECT count(*)::int AS n FROM inventory_kit_uses
          WHERE tenant_id = ${tenantId}
            AND (
              COALESCE(parent_usage, '{}'::jsonb) @> ${JSON.stringify({ locations: [{ locationId: id }] })}::jsonb
              OR COALESCE(kit_usage, '[]'::jsonb) @> ${JSON.stringify([{ _stockUsage: { locations: [{ locationId: id }] } }])}::jsonb
            )
        `);
        if (kitUses > 0) {
          reasons.push(`It is recorded on saved inventory use history. Deleting it would leave that history without this location.`);
        }
      }

      const receipts = await countRows(tx, sql`
        SELECT count(*)::int AS n FROM expense_entries
        WHERE tenant_id = ${tenantId}
          AND COALESCE(inventory_receipts, '[]'::jsonb) @> ${JSON.stringify([{ locationId: id }])}::jsonb
      `);
      if (receipts > 0) {
        reasons.push(`It is named on ${receipts} purchase receipt${receipts === 1 ? "" : "s"}. Deleting it would leave that receiving history without this location.`);
      }

      if (reasons.length) throw refusal(409, deletionBlockedMessage(location.name, reasons));

      // Zero-quantity bins hold no stock. The location delete cascades them and
      // does not change any on-hand quantity.
      await tx.delete(inventoryLocationsTable)
        .where(and(eq(inventoryLocationsTable.id, id), eq(inventoryLocationsTable.tenantId, tenantId)));
    });
  } catch (error: unknown) {
    const status = error && typeof error === "object" && "statusCode" in error ? Number((error as { statusCode?: number }).statusCode) : undefined;
    const code = error && typeof error === "object" && "code" in error
      ? (error as { code?: string; cause?: { code?: string } }).code ?? (error as { cause?: { code?: string } }).cause?.code
      : undefined;
    if (status === 404 || status === 409) {
      res.status(status).json({ error: error instanceof Error ? error.message : "Could not delete this location" });
      return;
    }
    if (code === "23503") {
      res.status(409).json({ error: "Could not delete this location because stock history still references it. Nothing was deleted, and stock quantities were not changed." });
      return;
    }
    throw error;
  }
  res.sendStatus(204);
});

// ─── Location Stock ────────────────────────────────────────────────────────────

router.get("/inventory/locations/:id/stock", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId2 = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const locationId = parseInt(rawId2, 10);
  if (isNaN(locationId)) { res.status(400).json({ error: "Invalid id" }); return; }

  const rows = await db
    .select({
      stock: inventoryLocationStockTable,
      itemName: inventoryItemsTable.name,
      itemSku: inventoryItemsTable.sku,
      costPrice: inventoryItemsTable.unitPrice,
      pricePerFoot: inventoryItemsTable.pricePerFoot,
      markedUpPrice: inventoryItemsTable.markedUpPrice,
      unit: inventoryItemsTable.unit,
      locationName: inventoryLocationsTable.name,
    })
    .from(inventoryLocationStockTable)
    .leftJoin(inventoryItemsTable, eq(inventoryLocationStockTable.inventoryItemId, inventoryItemsTable.id))
    .leftJoin(inventoryLocationsTable, eq(inventoryLocationStockTable.locationId, inventoryLocationsTable.id))
    .where(and(eq(inventoryLocationStockTable.locationId, locationId), eq(inventoryLocationStockTable.tenantId, tenantId)));

  const markup = await companyMarkup(tenantId);
  res.json(rows.map(r => formatStockEntry(r.stock, {
    itemName: r.itemName ?? undefined,
    itemSku: r.itemSku ?? undefined,
    locationName: r.locationName ?? undefined,
    unitPrice: r.markedUpPrice == null || r.costPrice == null ? undefined : sellFor({ unitPrice: r.costPrice, pricePerFoot: r.pricePerFoot, markedUpPrice: r.markedUpPrice }, markup),
    unit: r.unit ?? undefined,
  })));
});

router.post("/inventory/locations/:id/stock", requireAdmin, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawLocId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const locationId = parseInt(rawLocId, 10);
  if (isNaN(locationId)) { res.status(400).json({ error: "Invalid id" }); return; }

  const { inventoryItemId, quantity, reorderPoint } = req.body;
  if (!inventoryItemId) { res.status(400).json({ error: "inventoryItemId is required" }); return; }

  const itemId = parseInt(String(inventoryItemId), 10);
  const qty = parseStockAmount(quantity);
  const reorder = reorderPoint !== undefined ? parseReorderPoint(reorderPoint, 5) : 5;
  if (qty == null) { res.status(400).json({ error: "quantity must be a non-negative number" }); return; }
  if (reorder === "invalid") { res.status(400).json({ error: "reorderPoint must be a non-negative number" }); return; }

  // Verify location belongs to this tenant
  const [ownedLoc] = await db
    .select({ id: inventoryLocationsTable.id })
    .from(inventoryLocationsTable)
    .where(and(eq(inventoryLocationsTable.id, locationId), eq(inventoryLocationsTable.tenantId, tenantId)));
  if (!ownedLoc) { res.status(404).json({ error: "Location not found" }); return; }

  // Verify item belongs to this tenant
  const [ownedItem] = await db
    .select({ id: inventoryItemsTable.id, stockItemId: inventoryItemsTable.stockItemId })
    .from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, itemId), eq(inventoryItemsTable.tenantId, tenantId)));
  if (!ownedItem) { res.status(404).json({ error: "Inventory item not found" }); return; }
  const stockId = stockOwnerId(ownedItem);

  // Conflict-safe upsert using the unique constraint (tenant+item+location)
  const [stock] = await db.transaction(async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(${tenantId},-19001)`);
   const [lockedItem]=await tx.select().from(inventoryItemsTable).where(and(eq(inventoryItemsTable.tenantId,tenantId),eq(inventoryItemsTable.id,stockId))).for('update');
   const [prior]=await tx.select().from(inventoryLocationStockTable).where(and(eq(inventoryLocationStockTable.tenantId,tenantId),eq(inventoryLocationStockTable.inventoryItemId,stockId),eq(inventoryLocationStockTable.locationId,locationId))).for('update');
   const saved = await tx
    .insert(inventoryLocationStockTable)
    .values({ tenantId, inventoryItemId: stockId, locationId, quantity: qty, reorderPoint: reorder })
    .onConflictDoUpdate({
      target: [
        inventoryLocationStockTable.tenantId,
        inventoryLocationStockTable.inventoryItemId,
        inventoryLocationStockTable.locationId,
      ],
      set: {
        quantity: qty,
        ...(reorderPoint !== undefined ? { reorderPoint: reorder } : {}),
      },
    })
    .returning();
   const total=await tx.execute(sql`SELECT COALESCE(SUM(quantity),0) AS quantity FROM inventory_location_stock WHERE tenant_id=${tenantId} AND inventory_item_id=${stockId}`);
   const next=Math.max(Number(total.rows[0].quantity),lockedItem.quantity+Math.min(0,qty-(prior?.quantity??0)));
   await tx.update(inventoryItemsTable).set({quantity:next,isLowStock:lockedItem.stockAlerts!==false&&next<=lockedItem.reorderPoint}).where(eq(inventoryItemsTable.id,stockId));
   return saved;
  });

  const [item] = await db.select().from(inventoryItemsTable).where(and(eq(inventoryItemsTable.id, itemId), eq(inventoryItemsTable.tenantId, tenantId)));
  const [loc] = await db.select().from(inventoryLocationsTable).where(and(eq(inventoryLocationsTable.id, locationId), eq(inventoryLocationsTable.tenantId, tenantId)));
  res.json(formatStockEntry(stock, {
    itemName: item?.name,
    itemSku: item?.sku,
    locationName: loc?.name,
    unitPrice: item ? sellFor(item, await companyMarkup(tenantId)) : undefined,
    unit: item?.unit,
  }));
});

// ─── Per-location stock adjustment ────────────────────────────────────────────
// POST /inventory/locations/:id/stock/adjust  body: { inventoryItemId, delta, reason? }

router.post("/inventory/locations/:id/stock/adjust", requireAdmin, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawLocId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const locationId = parseInt(rawLocId, 10);
  if (isNaN(locationId)) { res.status(400).json({ error: "Invalid location id" }); return; }

  const { inventoryItemId, delta } = req.body;
  if (!inventoryItemId) { res.status(400).json({ error: "inventoryItemId is required" }); return; }
  const itemId = parseInt(String(inventoryItemId), 10);
  const d = parseStockDelta(delta);
  if (d == null) { res.status(400).json({ error: "delta must be a non-zero number" }); return; }

  // Pre-flight tenant ownership checks (read-only, outside transaction)
  const [[ownedLoc], [ownedItem]] = await Promise.all([
    db.select().from(inventoryLocationsTable)
      .where(and(eq(inventoryLocationsTable.id, locationId), eq(inventoryLocationsTable.tenantId, tenantId))),
    db.select().from(inventoryItemsTable)
      .where(and(eq(inventoryItemsTable.id, itemId), eq(inventoryItemsTable.tenantId, tenantId))),
  ]);
  if (!ownedLoc) { res.status(404).json({ error: "Location not found" }); return; }
  if (!ownedItem) { res.status(404).json({ error: "Inventory item not found" }); return; }
  const stockId = stockOwnerId(ownedItem);

  // Atomic: lock the stock row, validate, then update — prevents concurrent adjustments
  // from bypassing the non-negative check or overwriting each other.
  let updated: typeof inventoryLocationStockTable.$inferSelect;
  try {
    updated = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${tenantId},-19001)`);
      const [item]=await tx.select().from(inventoryItemsTable).where(and(eq(inventoryItemsTable.tenantId,tenantId),eq(inventoryItemsTable.id,stockId))).for('update');
      if(item.quantity+d<0)throw Object.assign(new Error('Adjustment would result in negative total stock'),{statusCode:400});
      const [locked] = await tx
        .select()
        .from(inventoryLocationStockTable)
        .where(and(
          eq(inventoryLocationStockTable.inventoryItemId, stockId),
          eq(inventoryLocationStockTable.locationId, locationId),
          eq(inventoryLocationStockTable.tenantId, tenantId),
        ))
        .for("update");

      if (!locked) throw Object.assign(new Error("No stock record for this item at this location"), { statusCode: 404 });

      const newQty = locked.quantity + d;
      if (newQty < 0) throw Object.assign(new Error("Adjustment would result in negative quantity"), { statusCode: 400 });

      const [row] = await tx
        .update(inventoryLocationStockTable)
        .set({ quantity: newQty })
        .where(eq(inventoryLocationStockTable.id, locked.id))
        .returning();
      await tx.update(inventoryItemsTable).set({quantity:item.quantity+d,isLowStock:item.stockAlerts!==false&&item.quantity+d<=item.reorderPoint}).where(eq(inventoryItemsTable.id,stockId));
      return row;
    });
  } catch (err: any) {
    res.status(err?.statusCode ?? 500).json({ error: err?.message ?? "Adjustment failed" });
    return;
  }

  res.json(formatStockEntry(updated, {
    itemName: ownedItem.name,
    itemSku: ownedItem.sku,
    locationName: ownedLoc.name,
    unitPrice: sellFor(ownedItem, await companyMarkup(tenantId)),
    unit: ownedItem.unit,
  }));
});

// ─── Get stock breakdown by location for an inventory item ────────────────────

router.get("/inventory/:id/by-location", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const inventoryItemId = parseInt(req.params.id, 10);
  if (isNaN(inventoryItemId)) { res.status(400).json({ error: "Invalid id" }); return; }

  const [item] = await db.select({
    id: inventoryItemsTable.id,
    stockItemId: inventoryItemsTable.stockItemId,
    name: inventoryItemsTable.name,
    sku: inventoryItemsTable.sku,
  }).from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, inventoryItemId), eq(inventoryItemsTable.tenantId, tenantId)));
  if (!item) { res.json([]); return; }
  const stockId = stockOwnerId(item);

  const rows = await db
    .select({
      stock: inventoryLocationStockTable,
      itemName: inventoryItemsTable.name,
      itemSku: inventoryItemsTable.sku,
      costPrice: inventoryItemsTable.unitPrice,
      pricePerFoot: inventoryItemsTable.pricePerFoot,
      markedUpPrice: inventoryItemsTable.markedUpPrice,
      unit: inventoryItemsTable.unit,
      locationName: inventoryLocationsTable.name,
    })
    .from(inventoryLocationStockTable)
    .leftJoin(inventoryItemsTable, eq(inventoryLocationStockTable.inventoryItemId, inventoryItemsTable.id))
    .leftJoin(inventoryLocationsTable, eq(inventoryLocationStockTable.locationId, inventoryLocationsTable.id))
    .where(and(
      eq(inventoryLocationStockTable.inventoryItemId, stockId),
      eq(inventoryLocationStockTable.tenantId, tenantId)
    ));

  const markup = await companyMarkup(tenantId);
  res.json(rows.map(r => formatStockEntry(r.stock, {
    itemName: item.name,
    itemSku: item.sku,
    locationName: r.locationName ?? undefined,
    unitPrice: r.markedUpPrice == null || r.costPrice == null ? undefined : sellFor({ unitPrice: r.costPrice, pricePerFoot: r.pricePerFoot, markedUpPrice: r.markedUpPrice }, markup),
    unit: r.unit ?? undefined,
  })));
});

// ─── Stock Transfer ────────────────────────────────────────────────────────────

router.post("/inventory/transfer", requireAdmin, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { inventoryItemId, fromLocationId, toLocationId, quantity, reason } = req.body;

  if (!inventoryItemId || !toLocationId || !quantity || quantity <= 0) {
    res.status(400).json({ error: "inventoryItemId, toLocationId, and positive quantity are required" });
    return;
  }

  let itemId = parseInt(String(inventoryItemId), 10);
  const toLocId = parseInt(String(toLocationId), 10);
  const qty = parseStockAmount(quantity);
  const fromLocId = fromLocationId ? parseInt(String(fromLocationId), 10) : null;
  if (qty == null || qty <= 0) { res.status(400).json({ error: "inventoryItemId, toLocationId, and positive quantity are required" }); return; }

  // Pre-flight tenant ownership checks (outside transaction — read-only, no contention)
  const [ownedItem] = await db.select().from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, itemId), eq(inventoryItemsTable.tenantId, tenantId)));
  if (!ownedItem) { res.status(404).json({ error: "Inventory item not found" }); return; }
  itemId = stockOwnerId(ownedItem);

  const [ownedToLoc] = await db.select().from(inventoryLocationsTable)
    .where(and(eq(inventoryLocationsTable.id, toLocId), eq(inventoryLocationsTable.tenantId, tenantId)));
  if (!ownedToLoc) { res.status(404).json({ error: "Destination location not found" }); return; }

  if (fromLocId) {
    const [ownedFromLoc] = await db.select().from(inventoryLocationsTable)
      .where(and(eq(inventoryLocationsTable.id, fromLocId), eq(inventoryLocationsTable.tenantId, tenantId)));
    if (!ownedFromLoc) { res.status(404).json({ error: "Source location not found" }); return; }
  }

  // ── Atomic transfer inside a transaction ──────────────────────────────────
  type TransferResult = {
    fromStock: typeof inventoryLocationStockTable.$inferSelect | null;
    toStock: typeof inventoryLocationStockTable.$inferSelect;
    refreshedItem: typeof inventoryItemsTable.$inferSelect;
  };

  let result: TransferResult;
  try {
    result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${tenantId},-19001)`);
      const [totalItem]=await tx.select().from(inventoryItemsTable).where(and(eq(inventoryItemsTable.tenantId,tenantId),eq(inventoryItemsTable.id,itemId))).for('update');
      let fromStockRow: typeof inventoryLocationStockTable.$inferSelect | null = null;

      if (fromLocId) {
        // Lock the source stock row, check & decrement
        const [srcStock] = await tx
          .select()
          .from(inventoryLocationStockTable)
          .where(and(
            eq(inventoryLocationStockTable.inventoryItemId, itemId),
            eq(inventoryLocationStockTable.locationId, fromLocId),
            eq(inventoryLocationStockTable.tenantId, tenantId)
          ))
          .for("update");
        if (!srcStock) throw Object.assign(new Error("Source location has no stock for this item"), { statusCode: 404 });
        if (srcStock.quantity < qty) throw Object.assign(new Error("Insufficient stock at source location"), { statusCode: 400 });

        const [updated] = await tx.update(inventoryLocationStockTable)
          .set({ quantity: srcStock.quantity - qty })
          .where(eq(inventoryLocationStockTable.id, srcStock.id))
          .returning();
        fromStockRow = updated;
      } else {
        // Lock and decrement main warehouse stock
        const [lockedItem] = await tx.select().from(inventoryItemsTable)
          .where(and(eq(inventoryItemsTable.id, itemId), eq(inventoryItemsTable.tenantId, tenantId)))
          .for("update");
        const allocated=await tx.execute(sql`SELECT COALESCE(SUM(quantity),0) AS quantity FROM inventory_location_stock WHERE tenant_id=${tenantId} AND inventory_item_id=${itemId}`);
        if (!lockedItem || totalItem.quantity-Number(allocated.rows[0].quantity) < qty) {
          throw Object.assign(new Error("Insufficient stock in main warehouse"), { statusCode: 400 });
        }
        // Moving unallocated stock into a location does not consume company inventory.
      }

      // Conflict-safe upsert for destination stock (unique constraint: tenant+item+location)
      const [toStockRow] = await tx
        .insert(inventoryLocationStockTable)
        .values({ tenantId, inventoryItemId: itemId, locationId: toLocId, quantity: qty, reorderPoint: 5 })
        .onConflictDoUpdate({
          target: [
            inventoryLocationStockTable.tenantId,
            inventoryLocationStockTable.inventoryItemId,
            inventoryLocationStockTable.locationId,
          ],
          set: { quantity: sql`${inventoryLocationStockTable.quantity} + ${qty}` },
        })
        .returning();

      // Log the transfer
      await tx.insert(inventoryTransfersTable).values({
        tenantId,
        inventoryItemId: itemId,
        fromLocationId: fromLocId ?? null,
        toLocationId: toLocId,
        quantity: qty,
        reason: reason ? String(reason) : null,
      });

      const [refreshedItem] = await tx.select().from(inventoryItemsTable)
        .where(eq(inventoryItemsTable.id, itemId));

      return { fromStock: fromStockRow, toStock: toStockRow, refreshedItem };
    });
  } catch (err: any) {
    const status = err?.statusCode ?? 500;
    res.status(status).json({ error: err?.message ?? "Transfer failed" });
    return;
  }

  const { fromStock, toStock, refreshedItem } = result;

  let fromLocName: string | undefined;
  if (fromLocId) {
    const [fromLoc] = await db.select().from(inventoryLocationsTable)
      .where(eq(inventoryLocationsTable.id, fromLocId));
    fromLocName = fromLoc?.name;
  }

  const transferSell = refreshedItem ? sellFor(refreshedItem, await companyMarkup(tenantId)) : undefined;
  res.json({
    inventoryItemId: itemId,
    quantity: qty,
    fromLocationId: fromLocId,
    toLocationId: toLocId,
    mainWarehouseQuantity: refreshedItem?.quantity ?? null,
    from: fromStock ? formatStockEntry(fromStock, {
      itemName: refreshedItem?.name,
      itemSku: refreshedItem?.sku,
      locationName: fromLocName,
      unitPrice: transferSell,
      unit: refreshedItem?.unit,
    }) : null,
    to: formatStockEntry(toStock, {
      itemName: refreshedItem?.name,
      itemSku: refreshedItem?.sku,
      locationName: ownedToLoc?.name,
      unitPrice: transferSell,
      unit: refreshedItem?.unit,
    }),
  });
});

export default router;
