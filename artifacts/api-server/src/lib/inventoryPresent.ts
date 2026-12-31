import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  inventoryItemsTable,
  inventoryLocationStockTable,
  inventoryLocationsTable,
  inventoryPartSizesTable,
  inventoryPartTypesTable,
  inventorySuppliersTable,
  tenantsTable,
  vendorsTable,
} from "@workspace/db";
import { displayInventoryUnit } from "./chemicalInventory";
import { presentCoverage } from "./inventoryCoverage";
import { stockOwnerId, withSharedQuantity } from "./inventoryDuplicate";
import { linkedPartsByParent, type LinkedPartsView } from "./inventoryKitStore";
import { stockNeedsReorder } from "./reorderPoint";
import { resolveInventorySell } from "./pipeStock";
import { staffVisibleRecord } from "./staffVisibleRecord";

export function presentLinkedParts(links: LinkedPartsView | null | undefined, includeCost: boolean) {
  if (!links) return null;
  const components = links.components.map((component) => ({
    inventoryItemId: component.inventoryItemId,
    name: component.name,
    quantity: component.quantity,
    unit: component.unit,
    onHand: component.onHand,
  }));
  if (!includeCost) return { quantity: links.quantity, components, combinedCost: null, costOverride: null };
  return { quantity: links.quantity, components, combinedCost: links.combinedCost, costOverride: links.costOverride };
}

/** Same inventory record the office list and detail pages return. */
export function formatInventoryItem(
  i: typeof inventoryItemsTable.$inferSelect,
  tenantMarkupPct: number,
  includeCostPrice: boolean,
  supplierName?: string | null,
  grouping?: { typeName: string | null; sizeName: string | null; lengthUnit?: string | null },
  vendorName?: string | null,
  linkedParts?: LinkedPartsView | null,
) {
  const costPrice = i.unitPrice;
  const priced = resolveInventorySell({
    cost: costPrice,
    pricePerFoot: i.pricePerFoot,
    markedUpPrice: i.markedUpPrice,
    defaultMarkupPct: tenantMarkupPct,
    itemMarkupPct: i.markupPct,
  });
  const sellPrice = priced.sellPrice;
  const markup = priced.markupPct;
  const resolvedVendor = vendorName ?? null;
  return {
    id: i.id,
    tenantId: i.tenantId,
    name: i.name,
    sku: i.sku,
    description: i.description,
    category: i.category,
    typeId: i.typeId ?? null,
    typeName: grouping?.typeName ?? null,
    sizeId: i.sizeId ?? null,
    sizeName: grouping?.sizeName ?? null,
    material: i.material ?? null,
    scheduleRating: i.scheduleRating ?? null,
    lengthReceived: i.lengthReceived ?? null,
    pricePerFoot: priced.pricePerFoot,
    vendorId: i.vendorId ?? null,
    vendorName: resolvedVendor,
    costPrice: includeCostPrice ? costPrice : null,
    unitPrice: sellPrice,
    markupPct: markup,
    usesDefaultMarkup: priced.usesDefaultMarkup,
    markedUpPrice: sellPrice,
    quantity: i.quantity,
    reorderPoint: i.reorderPoint,
    unit: displayInventoryUnit(grouping?.sizeName, i.unit, i.pricePerFoot, grouping?.lengthUnit),
    stockAlerts: i.stockAlerts !== false,
    isLowStock: stockNeedsReorder(i.quantity, i.reorderPoint, i.stockAlerts !== false),
    catalogKind: i.catalogKind === "kit" ? "kit" : "part",
    linkedParts: presentLinkedParts(linkedParts, includeCostPrice),
    availableForBlueprint: i.availableForBlueprint,
    commissionPct: i.commissionPct ?? null,
    supplierId: i.supplierId ?? null,
    supplierName: resolvedVendor ?? supplierName ?? null,
    stockItemId: i.stockItemId ?? null,
    taxInclusiveUnitCost: includeCostPrice ? costPrice : null,
    photoUrl: i.photoUrl ?? null,
    ...presentCoverage(i),
    createdAt: i.createdAt.toISOString(),
  };
}

/**
 * Merge the stored row under the staff presenter.
 * A new inventory column appears even before the office formatter names it.
 * Staff computed fields still win, including size and type names.
 */
export function mergeInventoryStaffRecord(
  row: typeof inventoryItemsTable.$inferSelect,
  presented: Record<string, unknown>,
): Record<string, unknown> {
  const stored: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    stored[key] = value instanceof Date ? value.toISOString() : value;
  }
  return { ...stored, ...presented };
}

async function ownerQuantities(
  tenantId: number,
  items: readonly { id: number; stockItemId: number | null; quantity: number }[],
): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  for (const item of items) {
    if (item.stockItemId == null) map.set(item.id, item.quantity);
  }
  const missing = [...new Set(items.flatMap((item) => (
    item.stockItemId != null && !map.has(item.stockItemId) ? [item.stockItemId] : []
  )))];
  if (missing.length === 0) return map;
  const owners = await db.select({ id: inventoryItemsTable.id, quantity: inventoryItemsTable.quantity })
    .from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.tenantId, tenantId), inArray(inventoryItemsTable.id, missing)));
  for (const owner of owners) map.set(owner.id, owner.quantity);
  return map;
}

async function tenantMarkupPct(tenantId: number): Promise<number> {
  const [tenant] = await db.select({ defaultMarkupPct: tenantsTable.defaultMarkupPct })
    .from(tenantsTable)
    .where(eq(tenantsTable.id, tenantId));
  return tenant?.defaultMarkupPct ?? 20;
}

export async function loadStaffInventoryRecords(
  tenantId: number,
  options: { includeCost: boolean; itemId?: number } = { includeCost: true },
): Promise<Array<Record<string, unknown>>> {
  const where = options.itemId
    ? and(eq(inventoryItemsTable.tenantId, tenantId), eq(inventoryItemsTable.id, options.itemId))
    : eq(inventoryItemsTable.tenantId, tenantId);
  const [items, markupPct, suppliers, vendors] = await Promise.all([
    db.select({
      item: inventoryItemsTable,
      typeName: inventoryPartTypesTable.name,
      sizeName: inventoryPartSizesTable.name,
      lengthUnit: inventoryPartSizesTable.lengthUnit,
    }).from(inventoryItemsTable)
      .leftJoin(inventoryPartTypesTable, eq(inventoryItemsTable.typeId, inventoryPartTypesTable.id))
      .leftJoin(inventoryPartSizesTable, eq(inventoryItemsTable.sizeId, inventoryPartSizesTable.id))
      .where(where)
      .orderBy(inventoryItemsTable.name),
    tenantMarkupPct(tenantId),
    db.select({ id: inventorySuppliersTable.id, name: inventorySuppliersTable.name })
      .from(inventorySuppliersTable)
      .where(eq(inventorySuppliersTable.tenantId, tenantId)),
    db.select({ id: vendorsTable.id, name: vendorsTable.name })
      .from(vendorsTable)
      .where(eq(vendorsTable.tenantId, tenantId)),
  ]);
  const supplierMap = new Map(suppliers.map((row) => [row.id, row.name]));
  const vendorMap = new Map(vendors.map((row) => [row.id, row.name]));
  const links = await linkedPartsByParent(tenantId, items.map(({ item }) => item.id));
  const quantities = await ownerQuantities(tenantId, items.map(({ item }) => item));
  return items.map(({ item, typeName, sizeName, lengthUnit }) => {
    const presented = formatInventoryItem(
      withSharedQuantity(item, quantities.get(stockOwnerId(item))),
      markupPct,
      options.includeCost,
      item.supplierId ? supplierMap.get(item.supplierId) : null,
      { typeName: typeName ?? null, sizeName: sizeName ?? null, lengthUnit: lengthUnit ?? null },
      item.vendorId ? vendorMap.get(item.vendorId) ?? null : null,
      links.get(item.id) ?? null,
    );
    return mergeInventoryStaffRecord(item, presented);
  });
}

export async function loadStaffInventoryCatalog(tenantId: number): Promise<Record<string, unknown>> {
  const [types, sizes, locations, suppliers] = await Promise.all([
    db.select().from(inventoryPartTypesTable).where(eq(inventoryPartTypesTable.tenantId, tenantId)),
    db.select().from(inventoryPartSizesTable).where(eq(inventoryPartSizesTable.tenantId, tenantId)),
    db.select().from(inventoryLocationsTable).where(eq(inventoryLocationsTable.tenantId, tenantId)),
    db.select().from(inventorySuppliersTable).where(eq(inventorySuppliersTable.tenantId, tenantId)),
  ]);
  return {
    types: types.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, true)),
    sizes: sizes.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, true)),
    locations: locations.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, true)),
    suppliers: suppliers.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, true)),
  };
}

export async function loadStaffInventoryLocations(tenantId: number, itemId: number): Promise<Array<Record<string, unknown>>> {
  const rows = await db.select({
    stock: inventoryLocationStockTable,
    locationName: inventoryLocationsTable.name,
    locationType: inventoryLocationsTable.type,
  }).from(inventoryLocationStockTable)
    .innerJoin(inventoryLocationsTable, eq(inventoryLocationStockTable.locationId, inventoryLocationsTable.id))
    .where(and(
      eq(inventoryLocationStockTable.tenantId, tenantId),
      eq(inventoryLocationStockTable.inventoryItemId, itemId),
    ));
  return rows.map((row) => staffVisibleRecord({
    ...(row.stock as unknown as Record<string, unknown>),
    locationName: row.locationName,
    locationType: row.locationType,
  }, true));
}
