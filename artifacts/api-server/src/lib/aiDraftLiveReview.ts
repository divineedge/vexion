import { and, eq } from "drizzle-orm";
import {
  customersTable,
  db,
  equipmentTable,
  jobsTable,
  servicesTable,
} from "@workspace/db";
import { staffVisibleRecord } from "./staffVisibleRecord";
import { presentDraftReview, type DraftReview } from "./aiDraftReview";

function payloadOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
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
  if (draft.kind === "bulk" && Array.isArray(payload.changes)) {
    for (const raw of payload.changes) {
      const change = payloadOf(raw);
      const itemPayload = payloadOf(change.payload);
      const targetId = typeof change.targetId === "number" ? change.targetId : null;
      const kind = typeof change.kind === "string" ? change.kind : "area_change";
      if (!targetId) continue;
      const live = await snapshotLiveRecord(tenantId, kind, targetId, itemPayload);
      if (live) {
        liveById.set(String(targetId), live);
        liveById.set(`${kind}:${targetId}`, live);
      }
    }
  } else if (draft.targetId) {
    const live = await snapshotLiveRecord(tenantId, draft.kind, draft.targetId, payload);
    if (live) liveById.set(String(draft.targetId), live);
  }
  return { ...draft, review: presentDraftReview(draft, liveById) };
}
