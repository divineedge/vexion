import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { isMissingColumnError } from "./settingsFallback";
import { coverageOfficeFields } from "./inventoryCoverageAi";
import { bindInventoryPhoto, resolveInventoryPhoto } from "./inventoryPhoto";
import { parseReorderPoint } from "./reorderPoint";
import { priceWithMarkup } from "./pipeStock";

const INVOICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class InventoryReceiptError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function isInvoiceId(value: unknown): value is string {
  return typeof value === "string" && INVOICE_ID.test(value.trim());
}

/** Keep a fractional received amount, such as 12.5 lb, instead of rounding to a whole unit. */
function receivedQuantity(value: unknown): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * 1_000_000) / 1_000_000;
}

type Queryable = { execute: typeof db.execute };

type InvoiceLine = {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  sku: string;
  unit: string;
  destinationType: string;
  destinationId: string | null;
  inventoryItemId: number | null;
  classified: boolean;
};

type InventoryPart = {
  id: number;
  name: string;
  sku: string;
  quantity: number;
  unit: string;
  unitPrice: number;
};

export type ReceiptLine = {
  id: string;
  invoiceLineId: string;
  inventoryItemId: number;
  item: string;
  sku: string;
  quantity: number;
  unitCost?: number;
};

export type InventoryReceipt = {
  id: string;
  invoiceId: string;
  invoiceNumber: string | null;
  vendorName: string | null;
  status: "pending" | "received";
  stockApplied: boolean;
  createdAt: string;
  receivedAt: string | null;
  lines: ReceiptLine[];
};

function schemaNotReady(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (isMissingColumnError(current)) return true;
    if ("code" in current && (current as { code?: unknown }).code === "42P01") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function lineSku(row: Record<string, unknown>): string {
  if (typeof row.sku === "string") return row.sku;
  const bbox = row.bbox && typeof row.bbox === "object" ? row.bbox as { sku?: unknown } : {};
  return typeof bbox.sku === "string" ? bbox.sku : "";
}

function lineUnit(row: Record<string, unknown>): string {
  if (typeof row.unit === "string") return row.unit;
  const bbox = row.bbox && typeof row.bbox === "object" ? row.bbox as { unit?: unknown } : {};
  return typeof bbox.unit === "string" ? bbox.unit : "";
}

export function linkedInventoryItemId(line: {
  inventoryItemId?: number | null;
  destinationType?: string | null;
  destinationId?: string | null;
}): number | null {
  if (line.destinationType !== "inventory") return null;
  if (line.inventoryItemId != null && Number.isInteger(Number(line.inventoryItemId)) && Number(line.inventoryItemId) > 0) {
    return Number(line.inventoryItemId);
  }
  if (line.destinationType === "inventory") {
    const id = Number(line.destinationId);
    if (Number.isInteger(id) && id > 0) return id;
  }
  return null;
}

/** Only inventory destinations add stock. Overhead, fuel, equipment, and job lines stay on the invoice. */
export function lineGoesOnInventoryReceipt(destinationType: string | null | undefined): boolean {
  return destinationType === "inventory";
}

export function lineIsClassified(classified: unknown): boolean {
  return classified !== false && classified !== "f" && classified !== 0 && classified !== "false";
}

function generatedSku(name: string, lineId: string): string {
  return `PART-${name.replace(/[^A-Za-z0-9]+/g, "").slice(0, 12) || "NEW"}-${lineId.slice(0, 4)}`;
}

async function loadInvoiceLines(companyId: number, invoiceId: string): Promise<InvoiceLine[]> {
  const invoice = await db.execute(sql`SELECT id FROM vendor_invoice_records WHERE id=${invoiceId} AND company_id=${companyId}`);
  if (!invoice.rows.length) throw new InventoryReceiptError(404, "Invoice not found");
  try {
    const result = await db.execute(sql`
      SELECT id, description, quantity, unit_price AS "unitPrice", destination_type AS "destinationType",
        destination_id AS "destinationId", inventory_item_id AS "inventoryItemId", classified, bbox
      FROM vendor_invoice_line_items WHERE invoice_id=${invoiceId} ORDER BY description
    `);
    return result.rows.map((row) => mapInvoiceLine(row as Record<string, unknown>, true));
  } catch (error) {
    if (!schemaNotReady(error)) throw error;
    try {
      const result = await db.execute(sql`
        SELECT id, description, quantity, unit_price AS "unitPrice", destination_type AS "destinationType",
          destination_id AS "destinationId", inventory_item_id AS "inventoryItemId", bbox
        FROM vendor_invoice_line_items WHERE invoice_id=${invoiceId} ORDER BY description
      `);
      return result.rows.map((row) => mapInvoiceLine(row as Record<string, unknown>, true));
    } catch (inner) {
      if (!schemaNotReady(inner)) throw inner;
      const result = await db.execute(sql`
        SELECT id, description, quantity, unit_price AS "unitPrice", destination_type AS "destinationType",
          destination_id AS "destinationId", bbox
        FROM vendor_invoice_line_items WHERE invoice_id=${invoiceId} ORDER BY description
      `);
      return result.rows.map((row) => mapInvoiceLine(row as Record<string, unknown>, false));
    }
  }
}

function mapInvoiceLine(record: Record<string, unknown>, hasInventoryItemId: boolean): InvoiceLine {
  return {
    id: String(record.id),
    description: String(record.description ?? ""),
    quantity: asNumber(record.quantity),
    unitPrice: asNumber(record.unitPrice),
    sku: lineSku(record),
    unit: lineUnit(record),
    destinationType: String(record.destinationType ?? "overhead"),
    destinationId: record.destinationId == null ? null : String(record.destinationId),
    inventoryItemId: !hasInventoryItemId || record.inventoryItemId == null ? null : Number(record.inventoryItemId),
    classified: lineIsClassified(record.classified),
  };
}

async function loadParts(companyId: number): Promise<InventoryPart[]> {
  const result = await db.execute(sql`
    SELECT id, name, sku, quantity, unit, unit_price AS "unitPrice"
    FROM inventory_items WHERE tenant_id=${companyId} ORDER BY id
  `);
  return result.rows.map((row) => {
    const record = row as Record<string, unknown>;
    return {
      id: Number(record.id),
      name: String(record.name ?? ""),
      sku: String(record.sku ?? ""),
      quantity: asNumber(record.quantity),
      unit: String(record.unit ?? "each"),
      unitPrice: asNumber(record.unitPrice),
    };
  });
}

export async function findExistingInventoryPart(companyId: number, name: string, sku: string): Promise<InventoryPart | null> {
  const parts = await loadParts(companyId);
  const skuNeedle = sku.trim().toLowerCase();
  if (skuNeedle) {
    const bySku = parts.find((part) => part.sku.trim().toLowerCase() === skuNeedle);
    if (bySku) return bySku;
  }
  const nameNeedle = name.trim().toLowerCase();
  if (!nameNeedle) return null;
  return parts.find((part) => part.name.trim().toLowerCase() === nameNeedle) ?? null;
}

async function persistLineLink(companyId: number, invoiceId: string, lineId: string, itemId: number, confirmed: boolean) {
  const owned = await db.execute(sql`
    SELECT l.id FROM vendor_invoice_line_items l
    JOIN vendor_invoice_records r ON r.id = l.invoice_id
    WHERE l.id=${lineId} AND l.invoice_id=${invoiceId} AND r.company_id=${companyId}
  `);
  if (!owned.rows.length) throw new InventoryReceiptError(404, "Invoice line not found");
  const item = await db.execute(sql`SELECT id FROM inventory_items WHERE id=${itemId} AND tenant_id=${companyId}`);
  if (!item.rows.length) throw new InventoryReceiptError(400, "Choose an inventory item from this company.");
  if (confirmed) {
    await db.execute(sql`UPDATE vendor_invoice_line_items SET inventory_item_id=${itemId} WHERE id=${lineId} AND invoice_id=${invoiceId}`);
  } else {
    await db.execute(sql`
      UPDATE vendor_invoice_line_items
      SET inventory_item_id=${itemId}, destination_type='inventory', destination_id=${String(itemId)}
      WHERE id=${lineId} AND invoice_id=${invoiceId}
    `);
  }
}

export async function linkInvoiceLineToInventory(companyId: number, invoiceId: string, lineId: string, inventoryItemId: unknown) {
  if (!isInvoiceId(invoiceId) || !isInvoiceId(lineId)) throw new InventoryReceiptError(400, "Choose an uploaded invoice line");
  const itemId = Number(inventoryItemId);
  if (!Number.isInteger(itemId) || itemId <= 0) throw new InventoryReceiptError(400, "Choose an inventory item from this company.");
  const invoice = await db.execute(sql`SELECT vendor_confirmed AS "vendorConfirmed" FROM vendor_invoice_records WHERE id=${invoiceId} AND company_id=${companyId}`);
  if (!invoice.rows.length) throw new InventoryReceiptError(404, "Invoice not found");
  await persistLineLink(companyId, invoiceId, lineId, itemId, invoice.rows[0].vendorConfirmed === true);
  return { invoiceId, lineId, inventoryItemId: itemId, linked: true };
}

function textField(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

function optionalNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function optionalId(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

async function resolveTypeAndSize(companyId: number, input: Record<string, unknown>): Promise<{ typeId: number | null; sizeId: number | null }> {
  let typeId = optionalId(input.typeId);
  const typeName = textField(input.type ?? input.typeName, 80);
  if (!typeId && typeName) {
    const existing = await db.execute(sql`SELECT id FROM inventory_part_types WHERE tenant_id=${companyId} AND lower(name)=lower(${typeName}) LIMIT 1`);
    if (existing.rows.length) typeId = Number(existing.rows[0].id);
    else {
      const created = await db.execute(sql`INSERT INTO inventory_part_types (tenant_id, name) VALUES (${companyId}, ${typeName}) RETURNING id`);
      typeId = Number(created.rows[0].id);
    }
  }
  if (typeId) {
    const owned = await db.execute(sql`SELECT id FROM inventory_part_types WHERE id=${typeId} AND tenant_id=${companyId}`);
    if (!owned.rows.length) throw new InventoryReceiptError(400, "Choose a type from this company.");
  }
  let sizeId = optionalId(input.sizeId);
  const sizeName = textField(input.size ?? input.sizeName, 80);
  if (!sizeId && sizeName) {
    if (!typeId) throw new InventoryReceiptError(400, "Choose a type before choosing a size.");
    const existing = await db.execute(sql`SELECT id FROM inventory_part_sizes WHERE tenant_id=${companyId} AND lower(name)=lower(${sizeName}) LIMIT 1`);
    if (existing.rows.length) sizeId = Number(existing.rows[0].id);
    else {
      const created = await db.execute(sql`INSERT INTO inventory_part_sizes (tenant_id, type_id, name) VALUES (${companyId}, ${typeId}, ${sizeName}) RETURNING id`);
      sizeId = Number(created.rows[0].id);
    }
  }
  if (sizeId) {
    if (!typeId) throw new InventoryReceiptError(400, "Choose a type before choosing a size.");
    const owned = await db.execute(sql`SELECT id FROM inventory_part_sizes WHERE id=${sizeId} AND tenant_id=${companyId}`);
    if (!owned.rows.length) throw new InventoryReceiptError(400, "Choose a size from this company.");
  }
  return { typeId, sizeId };
}

async function resolveVendorId(companyId: number, input: Record<string, unknown>): Promise<number | null> {
  const vendorId = optionalId(input.vendorId);
  if (vendorId) {
    const owned = await db.execute(sql`SELECT id FROM vendors WHERE id=${vendorId} AND tenant_id=${companyId}`);
    if (!owned.rows.length) throw new InventoryReceiptError(400, "Choose a vendor from this company.");
    return vendorId;
  }
  const vendorName = textField(input.vendor ?? input.vendorName, 120);
  if (!vendorName) return null;
  const existing = await db.execute(sql`SELECT id FROM vendors WHERE tenant_id=${companyId} AND lower(name)=lower(${vendorName}) LIMIT 1`);
  if (!existing.rows.length) throw new InventoryReceiptError(400, "Choose a vendor that already exists.");
  return Number(existing.rows[0].id);
}

export async function createInventoryPartFromInvoiceLine(
  companyId: number,
  invoiceId: string,
  lineId: string,
  overrides: Record<string, unknown> = {},
) {
  if (!isInvoiceId(invoiceId) || !isInvoiceId(lineId)) throw new InventoryReceiptError(400, "Choose an uploaded invoice line");
  const invoice = await db.execute(sql`SELECT vendor_confirmed AS "vendorConfirmed" FROM vendor_invoice_records WHERE id=${invoiceId} AND company_id=${companyId}`);
  if (!invoice.rows.length) throw new InventoryReceiptError(404, "Invoice not found");
  const lines = await loadInvoiceLines(companyId, invoiceId);
  const line = lines.find((row) => row.id === lineId);
  if (!line) throw new InventoryReceiptError(404, "Invoice line not found");
  const already = linkedInventoryItemId(line);
  if (already) {
    const existing = (await loadParts(companyId)).find((part) => part.id === already);
    if (existing) {
      return { invoiceId, lineId, inventoryItemId: existing.id, name: existing.name, sku: existing.sku, reused: true, created: false, quantity: existing.quantity };
    }
  }
  const name = textField(overrides.name, 200) ?? line.description.trim();
  if (!name) throw new InventoryReceiptError(400, "Enter a name for the new inventory part.");
  const sku = textField(overrides.sku, 80) ?? (line.sku.trim() || generatedSku(name, line.id));
  const unit = textField(overrides.unit, 40) ?? (line.unit.trim() || "each");
  const costRaw = overrides.unitCost ?? overrides.taxInclusiveUnitCost ?? overrides.costPrice;
  const unitCost = costRaw == null || costRaw === "" ? line.unitPrice : asNumber(costRaw);
  if (!Number.isFinite(unitCost) || unitCost < 0) throw new InventoryReceiptError(400, "Enter a unit cost for the new inventory part.");
  const match = await findExistingInventoryPart(companyId, name, sku);
  if (match) {
    await persistLineLink(companyId, invoiceId, lineId, match.id, invoice.rows[0].vendorConfirmed === true);
    return { invoiceId, lineId, inventoryItemId: match.id, name: match.name, sku: match.sku, reused: true, created: false, quantity: match.quantity };
  }
  const grouping = await resolveTypeAndSize(companyId, overrides);
  const vendorId = await resolveVendorId(companyId, overrides);
  const coverage = coverageOfficeFields(overrides);
  if (!coverage.ok) throw new InventoryReceiptError(400, coverage.error);
  const markup = optionalNumber(overrides.markupPct);
  if (markup != null && markup < 0) throw new InventoryReceiptError(400, "markupPct must be >= 0");
  const sellPrice = markup != null ? priceWithMarkup(unitCost, markup) : unitCost;
  const reorderPoint = parseReorderPoint(overrides.reorderPoint, 5);
  if (reorderPoint === "invalid") throw new InventoryReceiptError(400, "Reorder point must be a number, 0 or greater");
  const commission = optionalNumber(overrides.commissionPct);
  const lengthReceived = optionalNumber(overrides.lengthReceived);
  const pricePerFoot = optionalNumber(overrides.pricePerFoot);
  const description = textField(overrides.description, 500);
  const category = textField(overrides.category, 80);
  const material = textField(overrides.material, 80);
  const scheduleRating = textField(overrides.scheduleRating, 80);
  const stockAlerts = overrides.stockAlerts === false || overrides.stockAlerts === "false" ? false : true;
  const availableForBlueprint = overrides.availableForBlueprint === true || overrides.availableForBlueprint === "true";
  const usageUnit = coverage.fields.usageUnit ?? unit;
  const photo = await resolveInventoryPhoto(companyId, overrides);
  if (!photo.ok) throw new InventoryReceiptError(photo.status, photo.error);
  const photoUrl = photo.changed ? photo.photoUrl : null;
  const created = await db.execute(sql`
    INSERT INTO inventory_items (
      tenant_id, name, sku, description, category, material, schedule_rating, type_id, size_id, vendor_id,
      unit_price, marked_up_price, markup_pct, quantity, reorder_point, unit, usage_unit,
      purchase_size, purchase_unit, coverage_amount, coverage_unit,
      application_rate, application_rate_unit, application_rate_area, application_rate_area_unit,
      stock_alerts, available_for_blueprint, commission_pct, length_received, price_per_foot, photo_url
    ) VALUES (
      ${companyId}, ${name}, ${sku}, ${description}, ${category}, ${material}, ${scheduleRating}, ${grouping.typeId}, ${grouping.sizeId}, ${vendorId},
      ${unitCost}, ${sellPrice}, ${markup}, ${0}, ${reorderPoint}, ${usageUnit}, ${coverage.fields.usageUnit},
      ${coverage.fields.purchaseSize}, ${coverage.fields.purchaseUnit}, ${coverage.fields.coverageAmount}, ${coverage.fields.coverageUnit},
      ${coverage.fields.applicationRate}, ${coverage.fields.applicationRateUnit}, ${coverage.fields.applicationRateArea}, ${coverage.fields.applicationRateAreaUnit},
      ${stockAlerts}, ${availableForBlueprint}, ${commission}, ${lengthReceived}, ${pricePerFoot}, ${photoUrl}
    )
    RETURNING id, name, sku, quantity, unit, unit_price AS "unitPrice", category, material, schedule_rating AS "scheduleRating", type_id AS "typeId", size_id AS "sizeId"
  `);
  const item = created.rows[0] as Record<string, unknown>;
  if (photo.changed && photo.photoUrl) {
    await bindInventoryPhoto({
      tenantId: companyId,
      itemId: Number(item.id),
      photoUrl: photo.photoUrl,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
    });
  }
  await persistLineLink(companyId, invoiceId, lineId, Number(item.id), invoice.rows[0].vendorConfirmed === true);
  return {
    invoiceId,
    lineId,
    inventoryItemId: Number(item.id),
    name: String(item.name),
    sku: String(item.sku),
    category: item.category == null ? null : String(item.category),
    material: item.material == null || item.material === "" ? null : String(item.material),
    scheduleRating: item.scheduleRating == null || item.scheduleRating === "" ? null : String(item.scheduleRating),
    typeId: item.typeId == null ? null : Number(item.typeId),
    sizeId: item.sizeId == null ? null : Number(item.sizeId),
    reused: false,
    created: true,
    quantity: 0,
  };
}

async function resolveReceiptLines(companyId: number, invoiceId: string): Promise<Array<InvoiceLine & { inventoryItemId: number; itemName: string }>> {
  const lines = await loadInvoiceLines(companyId, invoiceId);
  const unclassified = lines.filter((line) => !line.classified);
  if (unclassified.length) {
    throw new InventoryReceiptError(400, "Classify every invoice line before creating a receipt.", {
      unclassified: unclassified.map((line) => ({ id: line.id, item: line.description, sku: line.sku })),
    });
  }
  const parts = await loadParts(companyId);
  const resolved: Array<InvoiceLine & { inventoryItemId: number; itemName: string }> = [];
  const unmatched: Array<{ id: string; item: string; sku: string }> = [];
  for (const line of lines) {
    if (!lineGoesOnInventoryReceipt(line.destinationType)) continue;
    if (line.quantity <= 0) continue;
    let itemId = linkedInventoryItemId(line);
    let part = itemId ? parts.find((row) => row.id === itemId) ?? null : null;
    if (!part) {
      part = await findExistingInventoryPart(companyId, line.description, line.sku);
      itemId = part?.id ?? null;
    }
    if (!part || !itemId) {
      unmatched.push({ id: line.id, item: line.description, sku: line.sku });
      continue;
    }
    if (linkedInventoryItemId(line) !== itemId) {
      const invoice = await db.execute(sql`SELECT vendor_confirmed AS "vendorConfirmed" FROM vendor_invoice_records WHERE id=${invoiceId} AND company_id=${companyId}`);
      await persistLineLink(companyId, invoiceId, line.id, itemId, invoice.rows[0]?.vendorConfirmed === true);
    }
    resolved.push({ ...line, inventoryItemId: itemId, itemName: part.name });
  }
  if (unmatched.length) {
    throw new InventoryReceiptError(400, "Link every inventory line to an inventory part, or add the unmatched line as a new part.", { unmatched });
  }
  if (!resolved.length) throw new InventoryReceiptError(400, "This invoice has no inventory lines to receive.");
  return resolved;
}

function publicReceipt(row: Record<string, unknown>, lines: ReceiptLine[], dollars: boolean): InventoryReceipt {
  return {
    id: String(row.id),
    invoiceId: String(row.invoiceId ?? row.invoice_id),
    invoiceNumber: row.invoiceNumber == null && row.invoice_number == null ? null : String(row.invoiceNumber ?? row.invoice_number),
    vendorName: row.vendorName == null && row.vendor_name == null ? null : String(row.vendorName ?? row.vendor_name),
    status: row.status === "received" ? "received" : "pending",
    stockApplied: row.stockApplied === true || row.stock_applied === true,
    createdAt: String(row.createdAt ?? row.created_at ?? ""),
    receivedAt: row.receivedAt == null && row.received_at == null ? null : String(row.receivedAt ?? row.received_at),
    lines: dollars ? lines : lines.map(({ unitCost: _unitCost, ...line }) => line),
  };
}

async function loadReceiptLines(receiptIds: string[], dollars: boolean): Promise<Map<string, ReceiptLine[]>> {
  const grouped = new Map<string, ReceiptLine[]>();
  if (!receiptIds.length) return grouped;
  const result = await db.execute(sql`
    SELECT id, receipt_id AS "receiptId", invoice_line_id AS "invoiceLineId", inventory_item_id AS "inventoryItemId",
      item_name AS "itemName", sku, quantity, unit_cost AS "unitCost"
    FROM inventory_receipt_lines
    WHERE receipt_id IN (${sql.join(receiptIds.map((id) => sql`${id}`), sql`, `)})
    ORDER BY item_name
  `);
  for (const row of result.rows) {
    const record = row as Record<string, unknown>;
    const line: ReceiptLine = {
      id: String(record.id),
      invoiceLineId: String(record.invoiceLineId),
      inventoryItemId: Number(record.inventoryItemId),
      item: String(record.itemName ?? ""),
      sku: String(record.sku ?? ""),
      quantity: asNumber(record.quantity),
      ...(dollars ? { unitCost: asNumber(record.unitCost) } : {}),
    };
    const key = String(record.receiptId);
    grouped.set(key, [...(grouped.get(key) ?? []), line]);
  }
  return grouped;
}

export async function listInventoryReceipts(companyId: number, options: { dollars?: boolean; invoiceId?: string } = {}) {
  const dollars = options.dollars !== false;
  try {
    const result = options.invoiceId
      ? await db.execute(sql`
          SELECT rec.id, rec.invoice_id AS "invoiceId", rec.status, rec.stock_applied AS "stockApplied",
            rec.created_at AS "createdAt", rec.received_at AS "receivedAt",
            inv.invoice_number AS "invoiceNumber", COALESCE(v.name, inv.draft_vendor_name) AS "vendorName"
          FROM inventory_receipts rec
          JOIN vendor_invoice_records inv ON inv.id = rec.invoice_id
          LEFT JOIN vendors v ON v.id = inv.vendor_id
          WHERE rec.company_id=${companyId} AND rec.invoice_id=${options.invoiceId}
          ORDER BY rec.created_at DESC
        `)
      : await db.execute(sql`
          SELECT rec.id, rec.invoice_id AS "invoiceId", rec.status, rec.stock_applied AS "stockApplied",
            rec.created_at AS "createdAt", rec.received_at AS "receivedAt",
            inv.invoice_number AS "invoiceNumber", COALESCE(v.name, inv.draft_vendor_name) AS "vendorName"
          FROM inventory_receipts rec
          JOIN vendor_invoice_records inv ON inv.id = rec.invoice_id
          LEFT JOIN vendors v ON v.id = inv.vendor_id
          WHERE rec.company_id=${companyId}
          ORDER BY rec.created_at DESC
        `);
    const lines = await loadReceiptLines(result.rows.map((row) => String((row as { id: string }).id)), dollars);
    return { records: result.rows.map((row) => publicReceipt(row as Record<string, unknown>, lines.get(String((row as { id: string }).id)) ?? [], dollars)) };
  } catch (error) {
    if (schemaNotReady(error)) return { records: [] };
    throw error;
  }
}

export async function receiptForInvoice(companyId: number, invoiceId: string, dollars = true): Promise<InventoryReceipt | null> {
  const listed = await listInventoryReceipts(companyId, { dollars, invoiceId });
  return listed.records[0] ?? null;
}

export async function receiptAppliedStock(companyId: number, invoiceId: string, tx: Queryable = db): Promise<boolean> {
  try {
    const found = await tx.execute(sql`
      SELECT stock_applied AS "stockApplied" FROM inventory_receipts
      WHERE company_id=${companyId} AND invoice_id=${invoiceId} AND stock_applied=true
      LIMIT 1
    `);
    return found.rows.length > 0;
  } catch (error) {
    if (schemaNotReady(error)) return false;
    throw error;
  }
}

export async function invoiceAlreadyPulledStock(companyId: number, invoiceId: string, tx: Queryable = db): Promise<boolean> {
  const invoice = await tx.execute(sql`
    SELECT vendor_confirmed AS "vendorConfirmed" FROM vendor_invoice_records
    WHERE id=${invoiceId} AND company_id=${companyId}
  `);
  if (invoice.rows[0]?.vendorConfirmed !== true) return false;
  const lines = await tx.execute(sql`
    SELECT destination_type AS "destinationType" FROM vendor_invoice_line_items WHERE invoice_id=${invoiceId}
  `);
  return lines.rows.some((row) => {
    const destination = String((row as { destinationType?: unknown }).destinationType ?? "");
    return destination === "inventory" || destination === "bulk_fuel" || destination === "job_direct_expense";
  });
}

export async function createInventoryReceipt(companyId: number, invoiceId: string) {
  if (!isInvoiceId(invoiceId)) throw new InventoryReceiptError(400, "Choose an uploaded invoice");
  const existing = await receiptForInvoice(companyId, invoiceId, true);
  if (existing) throw new InventoryReceiptError(409, "This invoice already has an inventory receipt.", { receipt: existing });
  const lines = await resolveReceiptLines(companyId, invoiceId);
  const receiptId = randomUUID();
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO inventory_receipts (id, company_id, invoice_id, status, stock_applied)
        VALUES (${receiptId}, ${companyId}, ${invoiceId}, ${"pending"}, ${false})
      `);
      for (const line of lines) {
        await tx.execute(sql`
          INSERT INTO inventory_receipt_lines (id, receipt_id, invoice_line_id, inventory_item_id, item_name, sku, quantity, unit_cost)
          VALUES (${randomUUID()}, ${receiptId}, ${line.id}, ${line.inventoryItemId}, ${line.itemName}, ${line.sku}, ${line.quantity}, ${line.unitPrice})
        `);
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/inventory_receipts_invoice_uidx|duplicate key/i.test(message)) {
      throw new InventoryReceiptError(409, "This invoice already has an inventory receipt.");
    }
    throw error;
  }
  const created = await receiptForInvoice(companyId, invoiceId, true);
  if (!created) throw new InventoryReceiptError(500, "Could not create the inventory receipt.");
  return created;
}

async function applyReceiptStock(tx: Queryable, companyId: number, lines: ReceiptLine[]) {
  for (const line of lines) {
    const quantity = receivedQuantity(line.quantity);
    const unitCost = asNumber(line.unitCost);
    if (quantity <= 0) continue;
    await tx.execute(sql`
      UPDATE inventory_items AS stock
      SET quantity=stock.quantity+${quantity}, unit_price=${unitCost}
      FROM inventory_items AS chosen
      WHERE chosen.id=${line.inventoryItemId} AND chosen.tenant_id=${companyId}
        AND stock.id=COALESCE(chosen.stock_item_id, chosen.id) AND stock.tenant_id=${companyId}
    `);
  }
}

export async function reverseReceiptStock(tx: Queryable, companyId: number, invoiceId: string) {
  if (!await receiptAppliedStock(companyId, invoiceId, tx)) return;
  const receipt = await receiptForInvoice(companyId, invoiceId, true);
  if (!receipt) return;
  for (const line of receipt.lines) {
    const quantity = receivedQuantity(line.quantity);
    if (quantity <= 0) continue;
    await tx.execute(sql`
      UPDATE inventory_items AS stock
      SET quantity=GREATEST(0, stock.quantity-${quantity})
      FROM inventory_items AS chosen
      WHERE chosen.id=${line.inventoryItemId} AND chosen.tenant_id=${companyId}
        AND stock.id=COALESCE(chosen.stock_item_id, chosen.id) AND stock.tenant_id=${companyId}
    `);
  }
}

export async function receiveInventoryReceipt(companyId: number, invoiceId: string, receivedBy?: number | null) {
  if (!isInvoiceId(invoiceId)) throw new InventoryReceiptError(400, "Choose an uploaded invoice");
  return db.transaction(async (tx) => {
    const locked = await tx.execute(sql`
      SELECT id, status, stock_applied AS "stockApplied"
      FROM inventory_receipts
      WHERE company_id=${companyId} AND invoice_id=${invoiceId}
      FOR UPDATE
    `);
    const receipt = locked.rows[0] as { id: string; status: string; stockApplied: boolean } | undefined;
    if (!receipt) throw new InventoryReceiptError(404, "Inventory receipt not found");
    if (receipt.status === "received") {
      const current = await receiptForInvoice(companyId, invoiceId, true);
      if (!current) throw new InventoryReceiptError(404, "Inventory receipt not found");
      return current;
    }
    const alreadyPulled = await invoiceAlreadyPulledStock(companyId, invoiceId, tx);
    const alreadyApplied = receipt.stockApplied === true || await receiptAppliedStock(companyId, invoiceId, tx);
    let stockApplied = alreadyApplied;
    if (!alreadyPulled && !alreadyApplied) {
      const lines = (await loadReceiptLines([receipt.id], true)).get(receipt.id) ?? [];
      await applyReceiptStock(tx, companyId, lines);
      stockApplied = true;
    }
    await tx.execute(sql`
      UPDATE inventory_receipts
      SET status=${"received"}, stock_applied=${stockApplied}, received_at=now(), received_by=${receivedBy ?? null}
      WHERE id=${receipt.id} AND company_id=${companyId} AND status=${"pending"}
    `);
    const current = await receiptForInvoice(companyId, invoiceId, true);
    if (!current) throw new InventoryReceiptError(404, "Inventory receipt not found");
    return current;
  });
}
