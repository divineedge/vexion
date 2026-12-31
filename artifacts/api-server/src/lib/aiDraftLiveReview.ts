import { and, eq, sql } from "drizzle-orm";
import {
  customersTable,
  db,
  equipmentTable,
  inventoryItemsTable,
  inventoryPartSizesTable,
  inventoryPartTypesTable,
  jobsTable,
  servicesTable,
  vendorsTable,
} from "@workspace/db";
import { staffVisibleRecord } from "./staffVisibleRecord";
import { presentDraftReview, type DraftReview } from "./aiDraftReview";

function payloadOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function idOf(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

async function typeNameFor(tenantId: number, typeId: number): Promise<string | null> {
  const [row] = await db.select({ name: inventoryPartTypesTable.name }).from(inventoryPartTypesTable).where(and(
    eq(inventoryPartTypesTable.id, typeId),
    eq(inventoryPartTypesTable.tenantId, tenantId),
  )).limit(1);
  return row?.name ?? null;
}

async function sizeNameFor(tenantId: number, sizeId: number): Promise<string | null> {
  const [row] = await db.select({ name: inventoryPartSizesTable.name }).from(inventoryPartSizesTable).where(and(
    eq(inventoryPartSizesTable.id, sizeId),
    eq(inventoryPartSizesTable.tenantId, tenantId),
  )).limit(1);
  return row?.name ?? null;
}

async function vendorNameFor(tenantId: number, vendorId: number): Promise<string | null> {
  const [row] = await db.select({ name: vendorsTable.name }).from(vendorsTable).where(and(
    eq(vendorsTable.id, vendorId),
    eq(vendorsTable.tenantId, tenantId),
  )).limit(1);
  return row?.name ?? null;
}

async function inventoryNameFor(tenantId: number, itemId: number): Promise<string | null> {
  const [row] = await db.select({ name: inventoryItemsTable.name }).from(inventoryItemsTable).where(and(
    eq(inventoryItemsTable.id, itemId),
    eq(inventoryItemsTable.tenantId, tenantId),
  )).limit(1);
  return row?.name ?? null;
}

async function invoiceLineDescription(tenantId: number, invoiceId: string, lineId: string): Promise<string | null> {
  const result = await db.execute(sql`
    SELECT l.description AS description
    FROM vendor_invoice_line_items l
    JOIN vendor_invoice_records r ON r.id = l.invoice_id
    WHERE l.id = ${lineId} AND l.invoice_id = ${invoiceId} AND r.company_id = ${tenantId}
    LIMIT 1
  `);
  const description = result.rows[0] && typeof result.rows[0] === "object"
    ? (result.rows[0] as { description?: unknown }).description
    : null;
  return typeof description === "string" && description.trim() ? description.trim() : null;
}

/** Copy names onto a review-only payload. The stored draft is left unchanged. */
export async function resolveReviewNames(
  tenantId: number,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const next = { ...payload };
  if (!textOf(next.sizeName) && !textOf(next.size)) {
    const sizeId = idOf(next.sizeId);
    if (sizeId) next.sizeName = await sizeNameFor(tenantId, sizeId);
  }
  if (!textOf(next.typeName) && !textOf(next.type)) {
    const typeId = idOf(next.typeId);
    if (typeId) next.typeName = await typeNameFor(tenantId, typeId);
  }
  if (!textOf(next.vendorName) && !textOf(next.vendor)) {
    const vendorId = idOf(next.vendorId);
    if (vendorId) next.vendorName = await vendorNameFor(tenantId, vendorId);
  }
  if (!textOf(next.inventoryItemName) && !textOf(next.itemName) && !textOf(next.inventoryItem)) {
    const itemId = idOf(next.inventoryItemId);
    if (itemId) next.inventoryItemName = await inventoryNameFor(tenantId, itemId);
  }
  const invoiceId = typeof next.invoiceId === "string" ? next.invoiceId.trim() : "";
  const lineId = typeof next.lineId === "string" ? next.lineId.trim() : "";
  if (invoiceId && lineId && !textOf(next.lineDescription) && !textOf(next.line)) {
    next.lineDescription = await invoiceLineDescription(tenantId, invoiceId, lineId);
  }
  if (next.before && typeof next.before === "object" && !Array.isArray(next.before)) {
    next.before = await resolveReviewNames(tenantId, next.before as Record<string, unknown>);
  }
  return next;
}

export async function snapshotLiveRecord(
  tenantId: number,
  kind: string,
  targetId: number | null,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  if (!targetId) return null;
  const area = typeof payload.area === "string" ? payload.area : "";
  if (kind === "customer_update" || kind === "lead_update" || kind === "customer_review_update") {
    const [row] = await db.select().from(customersTable).where(and(
      eq(customersTable.id, targetId), eq(customersTable.tenantId, tenantId),
    )).limit(1);
    return row ? staffVisibleRecord(row as unknown as Record<string, unknown>, true) : null;
  }
  if (kind === "job_update" || kind === "job_price") {
    const [row] = await db.select().from(jobsTable).where(and(
      eq(jobsTable.id, targetId), eq(jobsTable.tenantId, tenantId),
    )).limit(1);
    return row ? staffVisibleRecord(row as unknown as Record<string, unknown>, true) : null;
  }
  if (kind === "equipment_update") {
    const [row] = await db.select().from(equipmentTable).where(and(
      eq(equipmentTable.id, targetId), eq(equipmentTable.tenantId, tenantId),
    )).limit(1);
    return row ? staffVisibleRecord(row as unknown as Record<string, unknown>, true) : null;
  }
  if (kind === "service_update" || kind === "pricing_update") {
    const [row] = await db.select().from(servicesTable).where(and(
      eq(servicesTable.id, targetId), eq(servicesTable.tenantId, tenantId),
    )).limit(1);
    return row ? staffVisibleRecord(row as unknown as Record<string, unknown>, true) : null;
  }
  if (kind === "area_change" && (area === "inventory" || area === "chemicals")) {
    const { viewInventoryCoverage, viewChemicalCoverage } = await import("./inventoryCoverageAi");
    const viewed = area === "inventory"
      ? await viewInventoryCoverage(tenantId, targetId, true)
      : await viewChemicalCoverage(tenantId, targetId, true);
    return viewed.ok ? viewed.data : null;
  }
  if (kind === "area_change" && area) {
    const { viewCatalog, isCatalogArea } = await import("./aiEmployeeCatalog");
    if (!isCatalogArea(area)) return null;
    const viewed = await viewCatalog(tenantId, area, targetId, { reportAmounts: true });
    return viewed.ok ? viewed.data : null;
  }
  if (kind === "property_measurement") {
    const { viewPropertyMeasurements } = await import("./propertyMeasurementsAi");
    const viewed = await viewPropertyMeasurements(tenantId, targetId);
    return viewed.ok ? viewed.data : null;
  }
  return null;
}

export async function enrichDraftForReview<T extends {
  kind: string;
  payload: Record<string, unknown>;
  targetId: number | null;
}>(tenantId: number, draft: T): Promise<T & { review: DraftReview }> {
  const liveById = new Map<string, Record<string, unknown>>();
  const payload = payloadOf(draft.payload);
  const displayPayload = await resolveReviewNames(tenantId, payload);
  if (draft.kind === "bulk" && Array.isArray(payload.changes)) {
    const displayChanges = [];
    for (const raw of payload.changes) {
      const change = payloadOf(raw);
      const itemPayload = await resolveReviewNames(tenantId, payloadOf(change.payload));
      const before = change.before && typeof change.before === "object" && !Array.isArray(change.before)
        ? await resolveReviewNames(tenantId, change.before as Record<string, unknown>)
        : change.before;
      displayChanges.push({ ...change, payload: itemPayload, before });
      const targetId = typeof change.targetId === "number" ? change.targetId : null;
      const kind = typeof change.kind === "string" ? change.kind : "area_change";
      if (!targetId) continue;
      const live = await snapshotLiveRecord(tenantId, kind, targetId, payloadOf(change.payload));
      if (live) {
        const namedLive = await resolveReviewNames(tenantId, live);
        liveById.set(String(targetId), namedLive);
        liveById.set(`${kind}:${targetId}`, namedLive);
      }
    }
    displayPayload.changes = displayChanges;
  } else if (draft.targetId) {
    const live = await snapshotLiveRecord(tenantId, draft.kind, draft.targetId, payload);
    if (live) liveById.set(String(draft.targetId), await resolveReviewNames(tenantId, live));
  }
  const review = presentDraftReview({ ...draft, payload: displayPayload }, liveById);
  if (draft.kind === "bulk" && Array.isArray(payload.changes)) {
    review.items = review.items.map((item, index) => {
      const changes = Array.isArray(payload.changes) ? payload.changes : [];
      const original = payloadOf(payloadOf(changes[index]).payload);
      return { ...item, payload: original };
    });
  } else if (review.items[0]) {
    review.items[0] = { ...review.items[0], payload };
  }
  return { ...draft, review };
}
