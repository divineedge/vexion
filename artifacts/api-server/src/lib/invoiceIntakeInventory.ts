import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { inventorySearchTokens } from "./inventoryCatalog";

export type InventoryCatalogRef = { name: string; sku: string };

export type InvoiceIntakeInventoryHit = {
  id: number;
  name: string;
  sku: string;
  quantity: number;
  unit: string;
  category: string | null;
  description: string | null;
  typeName: string | null;
  sizeName: string | null;
  material: string | null;
  scheduleRating: string | null;
  supplierName: string | null;
  vendorName: string | null;
  unitPrice?: number;
};

const SEARCH_LIMIT = 50;
const SEARCH_LIMIT_MAX = 100;

function textValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function likeNeedle(value: string): string {
  return `%${value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")}%`;
}

export function readInventorySearchQuery(input: Record<string, unknown> | undefined): string {
  return textValue(input?.q) ?? textValue(input?.query) ?? textValue(input?.search) ?? textValue(input?.sku) ?? "";
}

/** SKU-like tokens from an invoice line, such as HDG-99 in "Hedge shears HDG-99". */
export function skuHintsFromText(value: string | undefined): string[] {
  if (!value) return [];
  const hints: string[] = [];
  for (const token of value.split(/[^A-Za-z0-9-]+/)) {
    if (token.length < 3 || !/[0-9]/.test(token) || !/[A-Za-z]/.test(token)) continue;
    if (!hints.some((hint) => hint.toLowerCase() === token.toLowerCase())) hints.push(token);
  }
  return hints;
}

export function readInventoryListFilter(input: Record<string, unknown> | undefined): string | undefined {
  return textValue(input?.inventory) ?? textValue(input?.inventoryItem) ?? textValue(input?.inventoryQuery);
}

export function invoiceMatchesLinkedInventory(
  lines: Array<{ inventoryItemId?: number | null; inventoryItemName?: string | null; inventoryItemSku?: string | null }>,
  needle: string,
): boolean {
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  return lines.some((line) => {
    if (line.inventoryItemId == null) return false;
    return String(line.inventoryItemId) === needle.trim()
      || (line.inventoryItemName ?? "").toLowerCase().includes(q)
      || (line.inventoryItemSku ?? "").toLowerCase().includes(q);
  });
}

function presentHit(row: Record<string, unknown>, dollars: boolean): InvoiceIntakeInventoryHit {
  const hit: InvoiceIntakeInventoryHit = {
    id: Number(row.id),
    name: String(row.name ?? ""),
    sku: String(row.sku ?? ""),
    quantity: Number(row.quantity ?? 0),
    unit: String(row.unit ?? "each"),
    category: row.category == null || row.category === "" ? null : String(row.category),
    description: row.description == null || row.description === "" ? null : String(row.description),
    typeName: row.typeName == null || row.typeName === "" ? null : String(row.typeName),
    sizeName: row.sizeName == null || row.sizeName === "" ? null : String(row.sizeName),
    material: row.material == null || row.material === "" ? null : String(row.material),
    scheduleRating: row.scheduleRating == null || row.scheduleRating === "" ? null : String(row.scheduleRating),
    supplierName: row.supplierName == null || row.supplierName === "" ? null : String(row.supplierName),
    vendorName: row.vendorName == null || row.vendorName === "" ? null : String(row.vendorName),
  };
  if (dollars) hit.unitPrice = Number(row.unitPrice ?? 0);
  return hit;
}

const hitSelect = sql`
  SELECT i.id, i.name, i.sku, i.quantity, i.unit, i.category, i.description,
    i.unit_price AS "unitPrice",
    t.name AS "typeName", s.name AS "sizeName", i.material AS "material", i.schedule_rating AS "scheduleRating",
    sup.name AS "supplierName", v.name AS "vendorName"
  FROM inventory_items i
  LEFT JOIN inventory_part_types t ON t.id = i.type_id
  LEFT JOIN inventory_part_sizes s ON s.id = i.size_id
  LEFT JOIN inventory_suppliers sup ON sup.id = i.supplier_id
  LEFT JOIN vendors v ON v.id = i.vendor_id
`;

function readPage(options: { page?: unknown; limit?: unknown }): { page: number; limit: number; offset: number } {
  const page = Math.max(1, Number.parseInt(String(options.page ?? "1"), 10) || 1);
  const rawLimit = Number.parseInt(String(options.limit ?? String(SEARCH_LIMIT)), 10);
  const limit = Number.isInteger(rawLimit) ? Math.min(SEARCH_LIMIT_MAX, Math.max(1, rawLimit)) : SEARCH_LIMIT;
  return { page, limit, offset: (page - 1) * limit };
}

function matchSql(query: string) {
  const tokens = inventorySearchTokens(query);
  if (tokens.length === 0) return sql`TRUE`;
  const clauses = tokens.map((token) => {
    const needle = likeNeedle(token);
    return sql`(
      i.name ILIKE ${needle} ESCAPE '\\'
      OR i.sku ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(i.description, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(i.category, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(i.unit, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(t.name, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(s.name, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(i.material, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(i.schedule_rating, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(sup.name, '') ILIKE ${needle} ESCAPE '\\'
      OR COALESCE(v.name, '') ILIKE ${needle} ESCAPE '\\'
    )`;
  });
  return sql.join(clauses, sql` AND `);
}

function rankSql(query: string) {
  if (!query) return sql`i.name, i.id`;
  const exact = query.toLowerCase();
  const prefix = `${query.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")}%`;
  return sql`
    CASE
      WHEN lower(i.sku) = ${exact} THEN 0
      WHEN lower(i.name) = ${exact} THEN 1
      WHEN i.sku ILIKE ${prefix} ESCAPE '\\' THEN 2
      WHEN i.name ILIKE ${prefix} ESCAPE '\\' THEN 3
      ELSE 4
    END,
    i.name, i.id
  `;
}

async function loadHits(
  tenantId: number,
  query: string,
  dollars: boolean,
  limit: number,
  offset: number,
): Promise<{ records: InvoiceIntakeInventoryHit[]; total: number }> {
  const match = matchSql(query);
  const counted = await db.execute(sql`
    SELECT count(*)::int AS n
    FROM inventory_items i
    LEFT JOIN inventory_part_types t ON t.id = i.type_id
    LEFT JOIN inventory_part_sizes s ON s.id = i.size_id
    LEFT JOIN inventory_suppliers sup ON sup.id = i.supplier_id
    LEFT JOIN vendors v ON v.id = i.vendor_id
    WHERE i.tenant_id = ${tenantId} AND ${match}
  `);
  const total = Number((counted.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
  const found = await db.execute(sql`
    ${hitSelect}
    WHERE i.tenant_id = ${tenantId} AND ${match}
    ORDER BY ${rankSql(query)}
    LIMIT ${limit} OFFSET ${offset}
  `);
  return {
    records: (found.rows as Array<Record<string, unknown>>).map((row) => presentHit(row, dollars)),
    total,
  };
}

export async function searchInvoiceIntakeInventory(
  tenantId: number,
  options: {
    q?: string;
    id?: number;
    dollars?: boolean;
    limit?: number;
    page?: number;
    suggestName?: string;
    suggestSku?: string;
  } = {},
): Promise<{
  records: InvoiceIntakeInventoryHit[];
  suggestions: InvoiceIntakeInventoryHit[];
  total: number;
  query: string;
  page: number;
  limit: number;
  nextPage: number | null;
}> {
  const dollars = options.dollars === true;
  const query = (options.q ?? "").trim();
  const page = readPage(options);
  const found = await loadHits(tenantId, query, dollars, page.limit, page.offset);
  const records = found.records;
  const pageCount = records.length;

  const selectedId = options.id;
  if (!query && selectedId != null && Number.isInteger(selectedId) && selectedId > 0 && !records.some((row) => row.id === selectedId)) {
    const selected = await db.execute(sql`
      ${hitSelect}
      WHERE i.tenant_id = ${tenantId} AND i.id = ${selectedId}
      LIMIT 1
    `);
    const row = selected.rows[0] as Record<string, unknown> | undefined;
    if (row) records.unshift(presentHit(row, dollars));
  }

  const suggestSku = (options.suggestSku ?? "").trim();
  const suggestName = (options.suggestName ?? "").trim();
  const suggestionQueries = [suggestSku, ...skuHintsFromText(suggestSku), ...skuHintsFromText(suggestName), suggestName]
    .map((value) => value.trim())
    .filter((value, index, all) => value && all.findIndex((item) => item.toLowerCase() === value.toLowerCase()) === index);
  let suggestions: InvoiceIntakeInventoryHit[] = [];
  for (const suggestionQuery of suggestionQueries) {
    if (suggestions.length >= 8) break;
    const suggested = await loadHits(tenantId, suggestionQuery, dollars, 8, 0);
    for (const row of suggested.records) {
      if (!suggestions.some((item) => item.id === row.id)) suggestions.push(row);
      if (suggestions.length >= 8) break;
    }
  }

  return {
    records,
    suggestions,
    total: found.total,
    query,
    page: page.page,
    limit: page.limit,
    nextPage: page.offset + pageCount < found.total ? page.page + 1 : null,
  };
}
