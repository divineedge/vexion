import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import {
  chemicalApplicationsTable,
  chemicalProductsTable,
  db,
  inventoryItemsTable,
  inventoryPartSizesTable,
  inventoryPartTypesTable,
  jobsTable,
  mediaAttachmentsTable,
  propertiesTable,
  tenantsTable,
  vendorsTable,
} from "@workspace/db";
import { pageResult, readPage } from "./bookkeeperLists";
import { priceWithMarkup, resolveInventorySell, roundMoney } from "./pipeStock";
import { parseReorderPoint, stockNeedsReorder } from "./reorderPoint";
import {
  coverageFieldError,
  estimateCoverage,
  isCoverageCategory,
  lawnSizeFromProperty,
  presentCoverage,
  readCoverageFields,
  type CoverageFields,
} from "./inventoryCoverage";
import { readChemicalLabelFields } from "./chemicalLabelFields";
import { loadStaffInventoryCatalog, loadStaffInventoryLocations, loadStaffInventoryRecords } from "./inventoryPresent";
import { bindInventoryPhoto, resolveInventoryPhoto, wantsInventoryPhoto } from "./inventoryPhoto";
import { staffVisibleRecord, wantsPage } from "./staffVisibleRecord";
import { getTableColumns } from "drizzle-orm";

type CatalogResult =
  | { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> }
  | { ok: false; status: number; error: string };

function text(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function inventoryDescription(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
}

function mergeTargetId(input: Record<string, unknown>): number | null {
  return id(input.mergeIntoId ?? input.keepId ?? input.intoId);
}

function id(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Resolve the inventory item to edit from top-level recordId, change.recordId, or the viewed record id. */
export function inventoryTargetId(recordId: number | undefined, change: Record<string, unknown> | undefined): number | undefined {
  if (typeof recordId === "number" && Number.isInteger(recordId) && recordId > 0) return recordId;
  return id(change?.recordId) ?? id(change?.id) ?? undefined;
}

function money(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) return null;
  return Math.round(amount * 10000) / 10000;
}

function reorderFromInput(value: unknown, fallback: unknown): number {
  if (value === undefined || value === null || value === "") {
    const kept = parseReorderPoint(fallback, 5);
    return kept === "invalid" ? 5 : kept;
  }
  const parsed = parseReorderPoint(value, 5);
  return parsed === "invalid" ? (typeof fallback === "number" && Number.isFinite(fallback) ? fallback : 5) : parsed;
}

function quantity(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return amount;
}

function payloadHas(payload: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(payload, key);
}

function payloadHasAny(payload: Record<string, unknown>, keys: string[]): boolean {
  return keys.some((key) => payloadHas(payload, key));
}

function draftMarkupPct(
  input: Record<string, unknown>,
  viewed: Record<string, unknown>,
): number | null {
  if (payloadHas(input, "markupPct")) {
    if (input.markupPct === null || input.markupPct === "") return null;
    return money(input.markupPct);
  }
  const viewedMarkup = money(viewed.markupPct);
  return viewedMarkup;
}

async function resolveVendor(tenantId: number, input: Record<string, unknown>): Promise<{ ok: true; id: number | null; name: string | null } | { ok: false; status: number; error: string }> {
  const vendorId = id(input.vendorId);
  const vendorName = text(input.vendor ?? input.vendorName, 120);
  if (!vendorId && !vendorName) return { ok: true, id: null, name: null };
  if (vendorId) {
    const [row] = await db.select({ id: vendorsTable.id, name: vendorsTable.name }).from(vendorsTable)
      .where(and(eq(vendorsTable.id, vendorId), eq(vendorsTable.tenantId, tenantId))).limit(1);
    if (!row) return { ok: false, status: 404, error: "Vendor not found" };
    return { ok: true, id: row.id, name: row.name };
  }
  const [row] = await db.select({ id: vendorsTable.id, name: vendorsTable.name }).from(vendorsTable)
    .where(and(eq(vendorsTable.tenantId, tenantId), eq(vendorsTable.name, vendorName!))).limit(1);
  if (row) return { ok: true, id: row.id, name: row.name };
  return { ok: true, id: null, name: vendorName };
}

async function ensureVendor(tenantId: number, vendorId: number | null, vendorName: string | null): Promise<number | null> {
  if (vendorId) {
    const [row] = await db.select({ id: vendorsTable.id }).from(vendorsTable).where(and(eq(vendorsTable.id, vendorId), eq(vendorsTable.tenantId, tenantId))).limit(1);
    if (!row) throw new Error("Vendor not found");
    return row.id;
  }
  if (!vendorName) return null;
  const [existing] = await db.select({ id: vendorsTable.id }).from(vendorsTable)
    .where(and(eq(vendorsTable.tenantId, tenantId), eq(vendorsTable.name, vendorName))).limit(1);
  if (existing) return existing.id;
  const [created] = await db.insert(vendorsTable).values({ tenantId, name: vendorName }).returning({ id: vendorsTable.id });
  return created.id;
}

const CHEMICAL_DOCUMENT_TYPES = ["chemical_sds", "chemical_msds", "chemical_label"] as const;

export type ChemicalDocumentRef = {
  id: number;
  documentType: "sds" | "msds" | "label";
  fileName: string;
  sizeBytes: number | null;
  createdAt: string;
};

function presentChemicalDocument(row: typeof mediaAttachmentsTable.$inferSelect): ChemicalDocumentRef {
  return {
    id: row.id,
    documentType: row.entityType === "chemical_sds" ? "sds" : row.entityType === "chemical_label" ? "label" : "msds",
    fileName: row.caption ?? "document.pdf",
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
  };
}

async function chemicalDocumentsByProduct(tenantId: number, productIds: number[]): Promise<Map<number, ChemicalDocumentRef[]>> {
  const map = new Map<number, ChemicalDocumentRef[]>();
  if (productIds.length === 0) return map;
  const rows = await db.select().from(mediaAttachmentsTable).where(and(
    eq(mediaAttachmentsTable.tenantId, tenantId),
    inArray(mediaAttachmentsTable.entityId, productIds),
    inArray(mediaAttachmentsTable.entityType, [...CHEMICAL_DOCUMENT_TYPES]),
  )).orderBy(mediaAttachmentsTable.createdAt);
  for (const row of rows) {
    const list = map.get(row.entityId) ?? [];
    list.push(presentChemicalDocument(row));
    map.set(row.entityId, list);
  }
  return map;
}

function presentChemical(
  row: typeof chemicalProductsTable.$inferSelect,
  dollars: boolean,
  vendorName?: string | null,
  documents: ChemicalDocumentRef[] = [],
) {
  const coverage = presentCoverage({ ...row, unit: row.usageUnit ?? row.unit });
  return staffVisibleRecord({
    ...(row as unknown as Record<string, unknown>),
    vendorName: vendorName ?? null,
    unit: coverage.usageUnit ?? row.unit,
    usageUnit: coverage.usageUnit,
    purchaseSize: coverage.purchaseSize,
    purchaseUnit: coverage.purchaseUnit,
    coverageAmount: coverage.coverageAmount,
    coverageUnit: coverage.coverageUnit,
    applicationRate: coverage.applicationRate,
    applicationRateUnit: coverage.applicationRateUnit,
    applicationRateArea: coverage.applicationRateArea,
    applicationRateAreaUnit: coverage.applicationRateAreaUnit,
    documents,
    taxInclusiveUnitCost: row.unitCost,
    unitCost: row.unitCost,
  }, dollars);
}

async function vendorNames(tenantId: number, ids: Array<number | null | undefined>): Promise<Map<number, string>> {
  const unique = [...new Set(ids.filter((value): value is number => typeof value === "number" && value > 0))];
  const map = new Map<number, string>();
  if (unique.length === 0) return map;
  const rows = await db.select({ id: vendorsTable.id, name: vendorsTable.name }).from(vendorsTable).where(eq(vendorsTable.tenantId, tenantId));
  for (const row of rows) map.set(row.id, row.name);
  return map;
}

export async function listInventoryCoverage(
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const where = eq(inventoryItemsTable.tenantId, tenantId);
  const [totalRow] = await db.select({ n: count() }).from(inventoryItemsTable).where(where);
  const total = Number(totalRow?.n ?? 0);
  const page = wantsPage(change) ? readPage(change) : null;
  const loaded = await loadStaffInventoryRecords(tenantId, { includeCost: dollars });
  const presented = loaded.map((row) => staffVisibleRecord(row, dollars));
  const records = page ? presented.slice(page.offset, page.offset + page.limit) : presented;
  const catalog = await loadStaffInventoryCatalog(tenantId);
  const listed = page ? pageResult(records, total, page) : { records, total };
  return { ...listed, ...catalog };
}

function groupingName(value: unknown): string | null {
  return text(value, 80);
}

function numericGroupingId(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return undefined;
}

function requestedTypeName(input: Record<string, unknown>): string | null {
  const named = groupingName(input.type ?? input.typeName);
  if (named) return named;
  if (typeof input.typeId === "string" && !/^\d+$/.test(input.typeId.trim())) return groupingName(input.typeId);
  return null;
}

function requestedSizeName(input: Record<string, unknown>): string | null {
  const named = groupingName(input.size ?? input.sizeName);
  if (named) return named;
  if (typeof input.sizeId === "string" && !/^\d+$/.test(input.sizeId.trim())) return groupingName(input.sizeId);
  return null;
}

async function resolveAiSize(
  tenantId: number,
  input: Record<string, unknown>,
  existing: { typeId: number | null; sizeId: number | null },
): Promise<{ ok: true; typeId: number | null; sizeId: number | null } | { ok: false; status: number; error: string }> {
  const wantsType = input.typeId !== undefined || input.type !== undefined || input.typeName !== undefined;
  const wantsSize = input.sizeId !== undefined || input.size !== undefined || input.sizeName !== undefined;
  if (!wantsType && !wantsSize) return { ok: true, typeId: existing.typeId, sizeId: existing.sizeId };
  let typeId = existing.typeId;
  const typeName = requestedTypeName(input);
  const typeIdValue = numericGroupingId(input.typeId);
  // A new type name wins over a stale type id carried on the draft.
  if (typeName) {
    const [found] = await db.select({ id: inventoryPartTypesTable.id }).from(inventoryPartTypesTable)
      .where(and(eq(inventoryPartTypesTable.tenantId, tenantId), sql`lower(${inventoryPartTypesTable.name}) = ${typeName.toLowerCase()}`)).limit(1);
    if (found) typeId = found.id;
    else {
      const [created] = await db.insert(inventoryPartTypesTable).values({ tenantId, name: typeName }).returning({ id: inventoryPartTypesTable.id });
      typeId = created.id;
    }
  } else if (input.typeId === null || input.type === null || input.typeName === null) {
    typeId = null;
  } else if (typeIdValue === null) {
    typeId = null;
  } else if (typeof typeIdValue === "number") {
    const [owned] = await db.select({ id: inventoryPartTypesTable.id }).from(inventoryPartTypesTable)
      .where(and(eq(inventoryPartTypesTable.id, typeIdValue), eq(inventoryPartTypesTable.tenantId, tenantId))).limit(1);
    if (!owned) return { ok: false, status: 400, error: "Choose a type from this company." };
    typeId = owned.id;
  } else if (input.typeId !== undefined) {
    return { ok: false, status: 400, error: "Choose a type from this company." };
  }
  let sizeId = wantsSize ? null : existing.sizeId;
  const sizeName = requestedSizeName(input);
  const sizeIdValue = numericGroupingId(input.sizeId);
  if (sizeName) {
    if (!typeId) return { ok: false, status: 400, error: "Choose a type before choosing a size." };
    const [found] = await db.select({ id: inventoryPartSizesTable.id }).from(inventoryPartSizesTable)
      .where(and(eq(inventoryPartSizesTable.tenantId, tenantId), sql`lower(${inventoryPartSizesTable.name}) = ${sizeName.toLowerCase()}`)).limit(1);
    if (found) sizeId = found.id;
    else {
      const [created] = await db.insert(inventoryPartSizesTable).values({ tenantId, typeId, name: sizeName }).returning({ id: inventoryPartSizesTable.id });
      sizeId = created.id;
    }
  } else if (input.sizeId === null || input.size === null || input.sizeName === null) {
    sizeId = null;
  } else if (sizeIdValue === null) {
    sizeId = null;
  } else if (typeof sizeIdValue === "number") {
    sizeId = sizeIdValue;
  } else if (input.sizeId !== undefined) {
    return { ok: false, status: 400, error: "Choose a size from this company." };
  } else if (!wantsSize) {
    sizeId = existing.sizeId;
  }
  if (sizeId) {
    if (!typeId) return { ok: false, status: 400, error: "Choose a type before choosing a size." };
    const [owned] = await db.select({ id: inventoryPartSizesTable.id }).from(inventoryPartSizesTable)
      .where(and(eq(inventoryPartSizesTable.id, sizeId), eq(inventoryPartSizesTable.tenantId, tenantId))).limit(1);
    if (!owned) return { ok: false, status: 400, error: "Choose a size from this company." };
  }
  return { ok: true, typeId, sizeId };
}

export async function listChemicalCoverage(
  tenantId: number,
  dollars: boolean,
  change?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const where = eq(chemicalProductsTable.tenantId, tenantId);
  const [totalRow] = await db.select({ n: count() }).from(chemicalProductsTable).where(where);
  const total = Number(totalRow?.n ?? 0);
  const page = wantsPage(change) ? readPage(change) : null;
  const query = db.select().from(chemicalProductsTable).where(where).orderBy(chemicalProductsTable.id);
  const records = page ? await query.limit(page.limit).offset(page.offset) : await query;
  const vendors = await vendorNames(tenantId, records.map((row) => row.vendorId));
  const documents = await chemicalDocumentsByProduct(tenantId, records.map((row) => row.id));
  const presented = records.map((row) => presentChemical(
    row,
    dollars,
    row.vendorId ? vendors.get(row.vendorId) : null,
    documents.get(row.id) ?? [],
  ));
  return page ? pageResult(presented, total, page) : { records: presented, total };
}

export async function viewInventoryCoverage(tenantId: number, recordId: number, dollars: boolean): Promise<CatalogResult> {
  const loaded = await loadStaffInventoryRecords(tenantId, { includeCost: dollars, itemId: recordId });
  const row = loaded[0];
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  return {
    ok: true,
    data: {
      ...staffVisibleRecord(row, dollars),
      locationStock: await loadStaffInventoryLocations(tenantId, recordId),
    },
  };
}

export async function viewChemicalCoverage(tenantId: number, recordId: number, dollars: boolean): Promise<CatalogResult> {
  const [row] = await db.select().from(chemicalProductsTable).where(and(eq(chemicalProductsTable.id, recordId), eq(chemicalProductsTable.tenantId, tenantId))).limit(1);
  if (!row) return { ok: false, status: 404, error: "Record not found" };
  const vendors = await vendorNames(tenantId, [row.vendorId]);
  const documents = await chemicalDocumentsByProduct(tenantId, [row.id]);
  return { ok: true, data: presentChemical(row, dollars, row.vendorId ? vendors.get(row.vendorId) : null, documents.get(row.id) ?? []) };
}

async function loadProperty(tenantId: number, propertyId: number) {
  const [row] = await db.select().from(propertiesTable).where(and(
    eq(propertiesTable.id, propertyId),
    eq(propertiesTable.tenantId, tenantId),
    eq(propertiesTable.isArchived, false),
  )).limit(1);
  return row ?? null;
}

export async function estimateForProperty(input: {
  tenantId: number;
  propertyId?: number | null;
  jobId?: number | null;
  inventoryItemId?: number | null;
  chemicalProductId?: number | null;
  dollars: boolean;
}): Promise<CatalogResult> {
  let propertyId = input.propertyId ?? null;
  if (!propertyId && input.jobId) {
    const [job] = await db.select({ propertyId: jobsTable.propertyId }).from(jobsTable)
      .where(and(eq(jobsTable.id, input.jobId), eq(jobsTable.tenantId, input.tenantId))).limit(1);
    propertyId = job?.propertyId ?? null;
  }
  if (!propertyId) return { ok: false, status: 400, error: "propertyId is required" };
  const property = await loadProperty(input.tenantId, propertyId);
  if (!property) return { ok: false, status: 404, error: "Record not found" };
  const lawn = lawnSizeFromProperty(property);
  if (!lawn) return { ok: false, status: 400, error: "This property has no lawn size yet. Measure it with the quoting assistant first." };

  const inventoryRows = input.inventoryItemId
    ? await db.select().from(inventoryItemsTable).where(and(eq(inventoryItemsTable.id, input.inventoryItemId), eq(inventoryItemsTable.tenantId, input.tenantId)))
    : await db.select().from(inventoryItemsTable).where(eq(inventoryItemsTable.tenantId, input.tenantId));
  const chemicalRows = input.chemicalProductId
    ? await db.select().from(chemicalProductsTable).where(and(eq(chemicalProductsTable.id, input.chemicalProductId), eq(chemicalProductsTable.tenantId, input.tenantId)))
    : input.inventoryItemId
      ? []
      : await db.select().from(chemicalProductsTable).where(eq(chemicalProductsTable.tenantId, input.tenantId));

  const applications = await db.select({
    productId: chemicalApplicationsTable.productId,
    treatedArea: chemicalApplicationsTable.treatedArea,
    areaUnit: chemicalApplicationsTable.areaUnit,
    volumeApplied: chemicalApplicationsTable.volumeApplied,
    volumeUnit: chemicalApplicationsTable.volumeUnit,
  }).from(chemicalApplicationsTable)
    .innerJoin(jobsTable, and(eq(jobsTable.id, chemicalApplicationsTable.jobId), eq(jobsTable.tenantId, input.tenantId)))
    .where(and(eq(chemicalApplicationsTable.tenantId, input.tenantId), eq(jobsTable.propertyId, propertyId)))
    .orderBy(desc(chemicalApplicationsTable.appliedAt))
    .limit(50);

  const products: Record<string, unknown>[] = [];
  for (const row of inventoryRows) {
    const fields = presentCoverage(row);
    if (!fields.coverageAmount && !fields.applicationRate && !isCoverageCategory(row.category)) continue;
    if (!fields.coverageAmount && !fields.applicationRate) continue;
    const estimated = estimateCoverage({
      lawn,
      fields,
      onHand: row.quantity,
      stockUnit: fields.usageUnit ?? row.unit,
      reorderPoint: row.reorderPoint,
    });
    if (!estimated.ok) {
      products.push({ kind: "inventory", id: row.id, name: row.name, error: estimated.message });
      continue;
    }
    products.push({
      kind: "inventory",
      id: row.id,
      name: row.name,
      sku: row.sku,
      category: row.category,
      quantity: row.quantity,
      purchaseSize: fields.purchaseSize,
      ...estimated.estimate,
      ...(input.dollars ? { taxInclusiveUnitCost: row.unitPrice } : {}),
    });
  }
  for (const row of chemicalRows) {
    const fields = presentCoverage({ ...row, unit: row.usageUnit ?? row.unit });
    if (!fields.coverageAmount && !fields.applicationRate) continue;
    const last = applications.find((app) => app.productId === row.id);
    const estimated = estimateCoverage({
      lawn,
      fields,
      onHand: row.quantityOnHand,
      stockUnit: fields.usageUnit ?? row.unit,
      usedAmount: last?.treatedArea ? null : last?.volumeApplied ?? null,
      usedUnit: last?.volumeUnit ?? null,
    });
    if (!estimated.ok) {
      products.push({ kind: "chemical", id: row.id, name: row.name, error: estimated.message });
      continue;
    }
    const treatedSqft = last?.treatedArea && last.treatedArea > 0
      ? (last.areaUnit === "acres" ? last.treatedArea * 43560 : last.treatedArea)
      : estimated.estimate.treatedSqft;
    products.push({
      kind: "chemical",
      id: row.id,
      name: row.name,
      category: row.category,
      quantityOnHand: row.quantityOnHand,
      purchaseSize: fields.purchaseSize,
      ...estimated.estimate,
      treatedSqft,
      ...(input.dollars && row.unitCost != null ? { taxInclusiveUnitCost: row.unitCost } : {}),
    });
  }
  return {
    ok: true,
    data: {
      propertyId,
      address: property.address,
      lawnSqft: lawn.sqft,
      lawnSource: lawn.source,
      products,
    },
  };
}

function coverageFromInput(input: Record<string, unknown>, existing?: Partial<CoverageFields>): { ok: true; fields: CoverageFields } | { ok: false; status: number; error: string } {
  const fields = readCoverageFields(input, existing);
  const next = { ...fields, usageUnit: fields.usageUnit ?? existing?.usageUnit ?? null };
  const error = coverageFieldError(next);
  if (error) return { ok: false, status: 400, error };
  return { ok: true, fields: next };
}

export async function buildInventoryDraft(
  tenantId: number,
  change: Record<string, unknown> | undefined,
  recordId?: number,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  const input = change ?? {};
  const targetId = inventoryTargetId(recordId, input);
  if (targetId) {
    const viewed = await viewInventoryCoverage(tenantId, targetId, true);
    if (!viewed.ok) return viewed;
    if (input.action === "delete") {
      return {
        ok: true,
        targetId,
        payload: {
          area: "inventory",
          recordId: targetId,
          action: "delete",
          name: String(viewed.data.name ?? targetId),
          sku: typeof viewed.data.sku === "string" ? viewed.data.sku : null,
        },
      };
    }
    if (input.action === "merge") {
      const keepId = mergeTargetId(input);
      if (!keepId) return { ok: false, status: 400, error: "mergeIntoId is required" };
      if (keepId === targetId) return { ok: false, status: 400, error: "Choose a different item to merge into" };
      const keep = await viewInventoryCoverage(tenantId, keepId, true);
      if (!keep.ok) return keep;
      return {
        ok: true,
        targetId,
        payload: {
          area: "inventory",
          recordId: targetId,
          action: "merge",
          mergeIntoId: keepId,
          name: String(viewed.data.name ?? targetId),
          sku: typeof viewed.data.sku === "string" ? viewed.data.sku : null,
          keepName: String(keep.data.name ?? keepId),
        },
      };
    }
    const name = text(input.name ?? input.title, 120) ?? String(viewed.data.name ?? "");
    if (!name) return { ok: false, status: 400, error: "name is required" };
    const coverage = coverageFromInput(input, presentCoverage(viewed.data as CoverageFields));
    if (!coverage.ok) return coverage;
    const vendor = (input.vendorId !== undefined || input.vendor !== undefined || input.vendorName !== undefined)
      ? await resolveVendor(tenantId, input)
      : { ok: true as const, id: (viewed.data.vendorId as number | null) ?? null, name: (viewed.data.vendorName as string | null) ?? null };
    if (!vendor.ok) return vendor;
    const cost = money(input.taxInclusiveUnitCost ?? input.unitCost ?? input.costPrice);
    const photo = await resolveInventoryPhoto(tenantId, input);
    if (!photo.ok) return photo;
    const photoUrl = photo.changed ? photo.photoUrl : (typeof viewed.data.photoUrl === "string" ? viewed.data.photoUrl : null);
    if (photo.changed && photo.photoUrl) {
      await bindInventoryPhoto({
        tenantId,
        itemId: targetId,
        photoUrl: photo.photoUrl,
        mimeType: photo.mimeType,
        sizeBytes: photo.sizeBytes,
      });
    }
    return {
      ok: true,
      targetId,
      payload: {
        area: "inventory",
        recordId: targetId,
        name,
        photoUrl,
        sku: text(input.sku, 80) ?? viewed.data.sku,
        description: input.description !== undefined
          ? inventoryDescription(input.description)
          : (typeof viewed.data.description === "string" ? viewed.data.description : null),
        category: text(input.category, 80) ?? viewed.data.category ?? null,
        material: input.material !== undefined ? text(input.material, 80) : (typeof viewed.data.material === "string" ? viewed.data.material : null),
        scheduleRating: input.scheduleRating !== undefined ? text(input.scheduleRating, 80) : (typeof viewed.data.scheduleRating === "string" ? viewed.data.scheduleRating : null),
        typeId: requestedTypeName(input) ? null : (input.typeId ?? viewed.data.typeId ?? null),
        type: requestedTypeName(input) ?? input.type ?? input.typeName,
        typeName: requestedTypeName(input) ?? (typeof viewed.data.typeName === "string" ? viewed.data.typeName : null),
        sizeId: requestedSizeName(input) ? null : (input.sizeId ?? viewed.data.sizeId ?? null),
        size: requestedSizeName(input) ?? input.size ?? input.sizeName,
        sizeName: requestedSizeName(input) ?? (typeof viewed.data.sizeName === "string" ? viewed.data.sizeName : null),
        vendorId: vendor.id,
        vendorName: vendor.name,
        taxInclusiveUnitCost: cost ?? viewed.data.taxInclusiveUnitCost ?? viewed.data.costPrice ?? null,
        quantity: quantity(input.quantity) ?? viewed.data.quantity,
        reorderPoint: reorderFromInput(input.reorderPoint, viewed.data.reorderPoint),
        markupPct: draftMarkupPct(input, viewed.data),
        usesDefaultMarkup: payloadHas(input, "markupPct")
          ? input.markupPct === null || input.markupPct === ""
          : viewed.data.usesDefaultMarkup === true,
        ...coverage.fields,
        usageUnit: coverage.fields.usageUnit ?? viewed.data.usageUnit ?? viewed.data.unit,
      },
    };
  }
  const name = text(input.name ?? input.title, 120);
  const sku = text(input.sku, 80) ?? name;
  if (!name || !sku) return { ok: false, status: 400, error: "name is required" };
  const coverage = coverageFromInput(input);
  if (!coverage.ok) return coverage;
  const vendor = await resolveVendor(tenantId, input);
  if (!vendor.ok) return vendor;
  const photo = await resolveInventoryPhoto(tenantId, input);
  if (!photo.ok) return photo;
  if (photo.changed && photo.photoUrl) {
    await bindInventoryPhoto({
      tenantId,
      itemId: 0,
      photoUrl: photo.photoUrl,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
    });
  }
  return {
    ok: true,
    targetId: null,
    payload: {
      area: "inventory",
      name,
      sku,
      description: inventoryDescription(input.description),
      photoUrl: photo.changed ? photo.photoUrl : null,
      category: text(input.category, 80),
      material: text(input.material, 80),
      scheduleRating: text(input.scheduleRating, 80),
      typeId: requestedTypeName(input) ? null : input.typeId,
      type: requestedTypeName(input) ?? input.type ?? input.typeName,
      typeName: requestedTypeName(input),
      sizeId: requestedSizeName(input) ? null : input.sizeId,
      size: requestedSizeName(input) ?? input.size ?? input.sizeName,
      sizeName: requestedSizeName(input),
      vendorId: vendor.id,
      vendorName: vendor.name,
      taxInclusiveUnitCost: money(input.taxInclusiveUnitCost ?? input.unitCost ?? input.costPrice),
      quantity: quantity(input.quantity) ?? 0,
      reorderPoint: reorderFromInput(input.reorderPoint, 5),
      markupPct: money(input.markupPct),
      ...coverage.fields,
    },
  };
}

export async function buildChemicalDraft(
  tenantId: number,
  change: Record<string, unknown> | undefined,
  recordId?: number,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  const input = change ?? {};
  if (recordId && recordId > 0) {
    const viewed = await viewChemicalCoverage(tenantId, recordId, true);
    if (!viewed.ok) return viewed;
    const name = text(input.name ?? input.title, 120) ?? String(viewed.data.name ?? "");
    if (!name) return { ok: false, status: 400, error: "name is required" };
    const coverage = coverageFromInput(input, presentCoverage(viewed.data as CoverageFields));
    if (!coverage.ok) return coverage;
    const labels = readChemicalLabelFields(input, {
      epaRegNumber: typeof viewed.data.epaRegNumber === "string" ? viewed.data.epaRegNumber : null,
      activeIngredients: typeof viewed.data.activeIngredients === "string" ? viewed.data.activeIngredients : null,
      labelSdsUrl: typeof viewed.data.labelSdsUrl === "string" ? viewed.data.labelSdsUrl : null,
    });
    if (!labels.ok) return labels;
    const vendor = (input.vendorId !== undefined || input.vendor !== undefined || input.vendorName !== undefined)
      ? await resolveVendor(tenantId, input)
      : { ok: true as const, id: (viewed.data.vendorId as number | null) ?? null, name: (viewed.data.vendorName as string | null) ?? null };
    if (!vendor.ok) return vendor;
    return {
      ok: true,
      targetId: recordId,
      payload: {
        area: "chemicals",
        recordId,
        name,
        category: text(input.category, 80) ?? viewed.data.category ?? null,
        vendorId: vendor.id,
        vendorName: vendor.name,
        taxInclusiveUnitCost: money(input.taxInclusiveUnitCost ?? input.unitCost ?? input.costPrice) ?? viewed.data.taxInclusiveUnitCost ?? null,
        inventoryItemId: id(input.inventoryItemId) ?? viewed.data.inventoryItemId ?? null,
        ...coverage.fields,
        usageUnit: coverage.fields.usageUnit ?? viewed.data.usageUnit ?? viewed.data.unit,
        ...labels.fields,
      },
    };
  }
  const name = text(input.name ?? input.title, 120);
  if (!name) return { ok: false, status: 400, error: "name is required" };
  const coverage = coverageFromInput({ ...input, usageUnit: input.usageUnit ?? input.unit ?? "oz" });
  if (!coverage.ok) return coverage;
  const labels = readChemicalLabelFields(input);
  if (!labels.ok) return labels;
  const vendor = await resolveVendor(tenantId, input);
  if (!vendor.ok) return vendor;
  const inventoryItemId = id(input.inventoryItemId);
  if (inventoryItemId) {
    const [item] = await db.select({ id: inventoryItemsTable.id }).from(inventoryItemsTable)
      .where(and(eq(inventoryItemsTable.id, inventoryItemId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
    if (!item) return { ok: false, status: 404, error: "Record not found" };
  }
  return {
    ok: true,
    targetId: null,
    payload: {
      area: "chemicals",
      name,
      category: text(input.category, 80),
      vendorId: vendor.id,
      vendorName: vendor.name,
      taxInclusiveUnitCost: money(input.taxInclusiveUnitCost ?? input.unitCost ?? input.costPrice),
      inventoryItemId,
      ...coverage.fields,
      ...labels.fields,
    },
  };
}

/** Remove an inventory item after clearing rows that still point at it. */
export async function deleteInventoryItemRecord(tenantId: number, itemId: number): Promise<number> {
  const [copy] = await db.select({ id: inventoryItemsTable.id }).from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.tenantId, tenantId), eq(inventoryItemsTable.stockItemId, itemId)))
    .limit(1);
  if (copy) throw Object.assign(new Error("Delete the copies that share this stock first."), { status: 409 });
  const [owned] = await db.select({ id: inventoryItemsTable.id }).from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, itemId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
  if (!owned) throw Object.assign(new Error("Record not found"), { status: 404 });
  await db.execute(sql`DELETE FROM inventory_cost_lots WHERE tenant_id=${tenantId} AND inventory_item_id=${itemId}`);
  await db.execute(sql`DELETE FROM inventory_transfers WHERE tenant_id=${tenantId} AND inventory_item_id=${itemId}`);
  await db.execute(sql`DELETE FROM inventory_reservations WHERE company_id=${tenantId} AND inventory_item_id=${itemId}`);
  await db.execute(sql`DELETE FROM inventory_receipt_lines WHERE inventory_item_id=${itemId}`);
  await db.execute(sql`DELETE FROM blueprint_inventory_uses WHERE tenant_id=${tenantId} AND inventory_item_id=${itemId}`);
  await db.execute(sql`UPDATE repair_logs SET replaced_with_inventory_item_id=NULL WHERE tenant_id=${tenantId} AND replaced_with_inventory_item_id=${itemId}`);
  await db.execute(sql`UPDATE vendor_invoice_line_items SET inventory_item_id=NULL WHERE inventory_item_id=${itemId}`);
  const [row] = await db.delete(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, itemId), eq(inventoryItemsTable.tenantId, tenantId)))
    .returning({ id: inventoryItemsTable.id });
  if (!row) throw Object.assign(new Error("Record not found"), { status: 404 });
  return row.id;
}

async function mergeLocationStock(tenantId: number, sourceId: number, keepId: number): Promise<void> {
  const sourceRows = await db.execute(sql`
    SELECT location_id AS "locationId", quantity, reorder_point AS "reorderPoint"
    FROM inventory_location_stock
    WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId}
  `);
  for (const row of sourceRows.rows as Array<{ locationId: number; quantity: number; reorderPoint: number }>) {
    const existing = await db.execute(sql`
      SELECT id, quantity FROM inventory_location_stock
      WHERE tenant_id=${tenantId} AND inventory_item_id=${keepId} AND location_id=${row.locationId}
      LIMIT 1
    `);
    if (existing.rows[0]) {
      await db.execute(sql`
        UPDATE inventory_location_stock
        SET quantity = quantity + ${Number(row.quantity) || 0}, updated_at = now()
        WHERE tenant_id=${tenantId} AND inventory_item_id=${keepId} AND location_id=${row.locationId}
      `);
      await db.execute(sql`
        DELETE FROM inventory_location_stock
        WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId} AND location_id=${row.locationId}
      `);
    } else {
      await db.execute(sql`
        UPDATE inventory_location_stock
        SET inventory_item_id=${keepId}, updated_at = now()
        WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId} AND location_id=${row.locationId}
      `);
    }
  }
}

async function mergeKitComponents(tenantId: number, sourceId: number, keepId: number): Promise<void> {
  const sourceLinks = await db.execute(sql`
    SELECT id, link_id AS "linkId", quantity
    FROM inventory_part_link_components
    WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId}
  `);
  for (const row of sourceLinks.rows as Array<{ id: number; linkId: number; quantity: number }>) {
    const existing = await db.execute(sql`
      SELECT id, quantity FROM inventory_part_link_components
      WHERE tenant_id=${tenantId} AND link_id=${row.linkId} AND inventory_item_id=${keepId}
      LIMIT 1
    `);
    if (existing.rows[0]) {
      await db.execute(sql`
        UPDATE inventory_part_link_components
        SET quantity = quantity + ${Number(row.quantity) || 0}
        WHERE id=${Number(existing.rows[0].id)}
      `);
      await db.execute(sql`DELETE FROM inventory_part_link_components WHERE id=${row.id}`);
    } else {
      await db.execute(sql`
        UPDATE inventory_part_link_components SET inventory_item_id=${keepId} WHERE id=${row.id}
      `);
    }
  }
  const sourceParent = await db.execute(sql`
    SELECT id FROM inventory_part_links WHERE tenant_id=${tenantId} AND parent_item_id=${sourceId} LIMIT 1
  `);
  if (!sourceParent.rows[0]) return;
  const keepParent = await db.execute(sql`
    SELECT id FROM inventory_part_links WHERE tenant_id=${tenantId} AND parent_item_id=${keepId} LIMIT 1
  `);
  if (keepParent.rows[0]) {
    await db.execute(sql`DELETE FROM inventory_part_links WHERE id=${Number(sourceParent.rows[0].id)}`);
  } else {
    await db.execute(sql`
      UPDATE inventory_part_links SET parent_item_id=${keepId}, updated_at = now() WHERE id=${Number(sourceParent.rows[0].id)}
    `);
  }
}

/** Combine a duplicate inventory item into the item that should stay. */
export async function mergeInventoryItemRecords(tenantId: number, sourceId: number, keepId: number): Promise<number> {
  if (sourceId === keepId) throw Object.assign(new Error("Choose a different item to merge into"), { status: 400 });
  const [source] = await db.select().from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, sourceId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
  const [keep] = await db.select().from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, keepId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
  if (!source || !keep) throw Object.assign(new Error("Record not found"), { status: 404 });

  const sourceOwnerId = source.stockItemId ?? source.id;
  const keepOwnerId = keep.stockItemId ?? keep.id;
  if (keep.stockItemId === sourceId) {
    await db.update(inventoryItemsTable).set({
      stockItemId: null,
      quantity: source.quantity,
      isLowStock: stockNeedsReorder(source.quantity, keep.reorderPoint, keep.stockAlerts !== false),
    }).where(and(eq(inventoryItemsTable.id, keepId), eq(inventoryItemsTable.tenantId, tenantId)));
  } else if (sourceOwnerId !== keepOwnerId) {
    const [sourceOwner] = await db.select({ quantity: inventoryItemsTable.quantity }).from(inventoryItemsTable)
      .where(and(eq(inventoryItemsTable.id, sourceOwnerId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
    const [keepOwner] = await db.select({ quantity: inventoryItemsTable.quantity, reorderPoint: inventoryItemsTable.reorderPoint, stockAlerts: inventoryItemsTable.stockAlerts })
      .from(inventoryItemsTable)
      .where(and(eq(inventoryItemsTable.id, keepOwnerId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
    if (sourceOwner && keepOwner) {
      const quantity = (keepOwner.quantity ?? 0) + (sourceOwner.quantity ?? 0);
      await db.update(inventoryItemsTable).set({
        quantity,
        isLowStock: stockNeedsReorder(quantity, keepOwner.reorderPoint, keepOwner.stockAlerts !== false),
      }).where(and(eq(inventoryItemsTable.id, keepOwnerId), eq(inventoryItemsTable.tenantId, tenantId)));
    }
  }

  await mergeLocationStock(tenantId, sourceId, keepId);
  await mergeKitComponents(tenantId, sourceId, keepId);
  await db.execute(sql`UPDATE inventory_items SET stock_item_id=${keepId} WHERE tenant_id=${tenantId} AND stock_item_id=${sourceId} AND id<>${keepId}`);
  await db.execute(sql`UPDATE inventory_cost_lots SET inventory_item_id=${keepId} WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE inventory_transfers SET inventory_item_id=${keepId} WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE inventory_reservations SET inventory_item_id=${keepId} WHERE company_id=${tenantId} AND inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE inventory_receipt_lines SET inventory_item_id=${keepId} WHERE inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE inventory_kit_uses SET inventory_item_id=${keepId} WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE blueprint_inventory_uses SET inventory_item_id=${keepId} WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE chemical_products SET inventory_item_id=${keepId} WHERE tenant_id=${tenantId} AND inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE repair_logs SET replaced_with_inventory_item_id=${keepId} WHERE tenant_id=${tenantId} AND replaced_with_inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE vendor_invoice_line_items SET inventory_item_id=${keepId} WHERE inventory_item_id=${sourceId}`);
  await db.execute(sql`UPDATE vendor_invoice_line_items SET destination_id=${String(keepId)} WHERE destination_type=${"inventory"} AND destination_id=${String(sourceId)}`);
  await deleteInventoryItemRecord(tenantId, sourceId);
  return keepId;
}

export async function applyInventoryPayload(tenantId: number, payload: Record<string, unknown>, targetId: number | null): Promise<number> {
  if (payload.action === "delete") {
    if (!targetId) throw new Error("Catalog draft is incomplete");
    return deleteInventoryItemRecord(tenantId, targetId);
  }
  if (payload.action === "merge") {
    if (!targetId) throw new Error("Catalog draft is incomplete");
    const keepId = mergeTargetId(payload);
    if (!keepId) throw new Error("mergeIntoId is required");
    return mergeInventoryItemRecords(tenantId, targetId, keepId);
  }
  let existing: typeof inventoryItemsTable.$inferSelect | undefined;
  if (targetId) {
    const [row] = await db.select().from(inventoryItemsTable)
      .where(and(eq(inventoryItemsTable.id, targetId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
    if (!row) throw new Error("Record not found");
    existing = row;
  }
  const name = text(payload.name, 120) ?? existing?.name ?? null;
  if (!name) throw new Error("Catalog draft is incomplete");
  const sku = text(payload.sku, 80) ?? existing?.sku ?? name;
  const description = payloadHas(payload, "description")
    ? inventoryDescription(payload.description)
    : existing?.description ?? null;
  const coverage = readCoverageFields(payload, existing ? presentCoverage(existing) : undefined);
  const usageUnit = coverage.usageUnit ?? text(payload.unit, 40) ?? existing?.usageUnit ?? existing?.unit ?? "each";
  const qty = quantity(payload.quantity) ?? existing?.quantity ?? 0;
  const cost = money(payload.taxInclusiveUnitCost ?? payload.costPrice) ?? existing?.unitPrice ?? 0;
  const [tenant] = await db.select({ defaultMarkupPct: tenantsTable.defaultMarkupPct }).from(tenantsTable)
    .where(eq(tenantsTable.id, tenantId)).limit(1);
  const tenantDefault = tenant?.defaultMarkupPct ?? 20;
  let explicit = money(payload.markupPct);
  if (existing && !payloadHas(payload, "markupPct")) {
    explicit = existing.markupPct;
  } else if (existing && existing.markupPct == null && explicit != null) {
    const resolved = resolveInventorySell({
      cost: existing.unitPrice,
      pricePerFoot: existing.pricePerFoot,
      markedUpPrice: existing.markedUpPrice,
      defaultMarkupPct: tenantDefault,
      itemMarkupPct: existing.markupPct,
    });
    if (resolved.usesDefaultMarkup && Math.abs(explicit - resolved.markupPct) < 0.001) {
      explicit = null;
    }
  }
  // Blank markup stays unmarked so the company standard applies live, matching office inventory saves.
  const sell = explicit != null ? roundMoney(priceWithMarkup(cost, explicit)) : cost;
  const vendorTouched = payloadHasAny(payload, ["vendorId", "vendor", "vendorName"]);
  const vendorId = vendorTouched || !existing
    ? await ensureVendor(tenantId, id(payload.vendorId), text(payload.vendorName ?? payload.vendor, 120))
    : existing.vendorId;
  const reorderPoint = payload.reorderPoint === undefined
    ? existing?.reorderPoint
    : reorderFromInput(payload.reorderPoint, existing?.reorderPoint ?? 5);
  const existingGrouping = { typeId: existing?.typeId ?? null, sizeId: existing?.sizeId ?? null };
  const grouping = await resolveAiSize(tenantId, payload, existingGrouping);
  if (!grouping.ok) throw new Error(grouping.error);
  const category = payloadHas(payload, "category") || !existing ? text(payload.category, 80) : existing.category;
  const values = {
    name,
    sku,
    description,
    category,
    ...(payload.material !== undefined || !targetId ? { material: text(payload.material, 80) } : {}),
    ...(payload.scheduleRating !== undefined || !targetId ? { scheduleRating: text(payload.scheduleRating, 80) } : {}),
    ...(payload.typeId !== undefined || payload.type !== undefined || payload.typeName !== undefined || payload.sizeId !== undefined || payload.size !== undefined || payload.sizeName !== undefined || !targetId
      ? { typeId: grouping.typeId, sizeId: grouping.sizeId }
      : {}),
    vendorId,
    unitPrice: cost,
    markedUpPrice: sell,
    markupPct: explicit,
    quantity: qty,
    ...(reorderPoint !== undefined ? { reorderPoint } : {}),
    unit: usageUnit,
    usageUnit,
    purchaseSize: coverage.purchaseSize,
    purchaseUnit: coverage.purchaseUnit,
    coverageAmount: coverage.coverageAmount,
    coverageUnit: coverage.coverageUnit,
    applicationRate: coverage.applicationRate,
    applicationRateUnit: coverage.applicationRateUnit,
    applicationRateArea: coverage.applicationRateArea,
    applicationRateAreaUnit: coverage.applicationRateAreaUnit,
    isLowStock: stockNeedsReorder(qty, reorderPoint ?? existing?.reorderPoint ?? 5, existing?.stockAlerts !== false),
    ...(wantsInventoryPhoto(payload) || payload.photoUrl !== undefined
      ? { photoUrl: typeof payload.photoUrl === "string" && payload.photoUrl.trim() ? payload.photoUrl.trim() : null }
      : {}),
    ...extraStoredInventoryFields(payload),
  };
  if (targetId) {
    const [row] = await db.update(inventoryItemsTable).set(values).where(and(eq(inventoryItemsTable.id, targetId), eq(inventoryItemsTable.tenantId, tenantId))).returning({ id: inventoryItemsTable.id });
    if (!row) throw new Error("Record not found");
    if (typeof values.photoUrl === "string" && values.photoUrl) {
      await bindInventoryPhoto({ tenantId, itemId: row.id, photoUrl: values.photoUrl });
    }
    return row.id;
  }
  const [created] = await db.insert(inventoryItemsTable).values({ tenantId, reorderPoint: reorderPoint ?? 5, ...values }).returning({ id: inventoryItemsTable.id });
  if (typeof values.photoUrl === "string" && values.photoUrl) {
    await bindInventoryPhoto({ tenantId, itemId: created.id, photoUrl: values.photoUrl });
  }
  return created.id;
}

const INVENTORY_APPLY_HANDLED = new Set([
  "id", "tenantId", "createdAt", "updatedAt", "name", "sku", "description", "category", "material", "scheduleRating",
  "typeId", "sizeId", "vendorId", "unitPrice", "markedUpPrice", "markupPct", "quantity", "reorderPoint",
  "unit", "usageUnit", "purchaseSize", "purchaseUnit", "coverageAmount", "coverageUnit",
  "applicationRate", "applicationRateUnit", "applicationRateArea", "applicationRateAreaUnit", "isLowStock",
  "photoUrl", "action",
]);

/** Persist a later inventory column, including a photo, when the stored table already has it. */
function extraStoredInventoryFields(payload: Record<string, unknown>): Record<string, unknown> {
  const columns = getTableColumns(inventoryItemsTable);
  const extra: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(columns)) {
    if (INVENTORY_APPLY_HANDLED.has(key) || payload[key] === undefined) continue;
    const value = payload[key];
    if (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
    extra[key] = value;
  }
  return extra;
}

export async function applyChemicalPayload(tenantId: number, payload: Record<string, unknown>, targetId: number | null): Promise<number> {
  const name = text(payload.name, 120);
  if (!name) throw new Error("Catalog draft is incomplete");
  const coverage = readCoverageFields(payload);
  const usageUnit = coverage.usageUnit ?? text(payload.unit, 40) ?? "oz";
  const vendorId = await ensureVendor(tenantId, id(payload.vendorId), text(payload.vendorName ?? payload.vendor, 120));
  const inventoryItemId = id(payload.inventoryItemId);
  if (inventoryItemId) {
    const [item] = await db.select({ id: inventoryItemsTable.id }).from(inventoryItemsTable)
      .where(and(eq(inventoryItemsTable.id, inventoryItemId), eq(inventoryItemsTable.tenantId, tenantId))).limit(1);
    if (!item) throw new Error("Record not found");
  }
  let existingLabels: { epaRegNumber?: string | null; activeIngredients?: string | null; labelSdsUrl?: string | null } | undefined;
  if (targetId) {
    const [existing] = await db.select({
      epaRegNumber: chemicalProductsTable.epaRegNumber,
      activeIngredients: chemicalProductsTable.activeIngredients,
      labelSdsUrl: chemicalProductsTable.labelSdsUrl,
    }).from(chemicalProductsTable).where(and(eq(chemicalProductsTable.id, targetId), eq(chemicalProductsTable.tenantId, tenantId))).limit(1);
    if (!existing) throw new Error("Record not found");
    existingLabels = existing;
  }
  const labels = readChemicalLabelFields(payload, existingLabels);
  if (!labels.ok) throw new Error(labels.error);
  const values = {
    name,
    category: text(payload.category, 80),
    vendorId,
    unitCost: money(payload.taxInclusiveUnitCost ?? payload.unitCost),
    unit: usageUnit,
    usageUnit,
    purchaseSize: coverage.purchaseSize,
    purchaseUnit: coverage.purchaseUnit,
    coverageAmount: coverage.coverageAmount,
    coverageUnit: coverage.coverageUnit,
    applicationRate: coverage.applicationRate,
    applicationRateUnit: coverage.applicationRateUnit,
    applicationRateArea: coverage.applicationRateArea,
    applicationRateAreaUnit: coverage.applicationRateAreaUnit,
    inventoryItemId,
    epaRegNumber: labels.fields.epaRegNumber,
    activeIngredients: labels.fields.activeIngredients,
    labelSdsUrl: labels.fields.labelSdsUrl,
  };
  if (targetId) {
    const [row] = await db.update(chemicalProductsTable).set(values).where(and(eq(chemicalProductsTable.id, targetId), eq(chemicalProductsTable.tenantId, tenantId))).returning({ id: chemicalProductsTable.id });
    if (!row) throw new Error("Record not found");
    return row.id;
  }
  const [created] = await db.insert(chemicalProductsTable).values({ tenantId, ...values }).returning({ id: chemicalProductsTable.id });
  return created.id;
}

export function coverageOfficeFields(body: Record<string, unknown>, existing?: Partial<CoverageFields>): { ok: true; fields: CoverageFields } | { ok: false; error: string } {
  const parsed = coverageFromInput(body, existing);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return parsed;
}

export function withoutDollarFields(data: Record<string, unknown>): Record<string, unknown> {
  const next = { ...data };
  delete next.taxInclusiveUnitCost;
  delete next.costPrice;
  delete next.unitCost;
  delete next.unitPrice;
  delete next.markedUpPrice;
  delete next.markupPct;
  return next;
}

export async function inventoryCoverageWork(input: {
  tenantId: number;
  area: "inventory" | "chemicals";
  mode: "view" | "edit";
  recordId?: number;
  change?: Record<string, unknown>;
  reportAmounts?: boolean;
}): Promise<CatalogResult> {
  const dollars = input.reportAmounts === true;
  const action = typeof input.change?.action === "string" ? input.change.action : "";
  if (input.mode === "view" && (action === "estimate" || input.change?.propertyId || input.change?.jobId)) {
    return estimateForProperty({
      tenantId: input.tenantId,
      propertyId: id(input.change?.propertyId),
      jobId: id(input.change?.jobId),
      inventoryItemId: input.area === "inventory" ? (id(input.change?.inventoryItemId) ?? input.recordId ?? null) : id(input.change?.inventoryItemId),
      chemicalProductId: input.area === "chemicals" ? (id(input.change?.chemicalProductId) ?? input.recordId ?? null) : id(input.change?.chemicalProductId),
      dollars,
    });
  }
  if (input.mode === "view") {
    if (input.recordId && input.recordId > 0) {
      return input.area === "inventory"
        ? viewInventoryCoverage(input.tenantId, input.recordId, dollars)
        : viewChemicalCoverage(input.tenantId, input.recordId, dollars);
    }
    return {
      ok: true,
      data: input.area === "inventory"
        ? await listInventoryCoverage(input.tenantId, dollars, input.change)
        : await listChemicalCoverage(input.tenantId, dollars, input.change),
    };
  }
  const built = input.area === "inventory"
    ? await buildInventoryDraft(input.tenantId, input.change, input.recordId)
    : await buildChemicalDraft(input.tenantId, input.change, input.recordId);
  if (!built.ok) return built;
  const visible = dollars ? built.payload : withoutDollarFields(built.payload);
  return {
    ok: true,
    data: visible,
    commit: async () => {
      const liveId = input.area === "inventory"
        ? await applyInventoryPayload(input.tenantId, built.payload, built.targetId)
        : await applyChemicalPayload(input.tenantId, built.payload, built.targetId);
      return { ...(dollars ? built.payload : withoutDollarFields(built.payload)), id: liveId };
    },
  };
}
