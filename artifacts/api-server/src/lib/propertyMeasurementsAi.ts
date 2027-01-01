import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, propertiesTable, tenantsTable } from "@workspace/db";
import { geocodeAddress } from "../routes/properties";
import { listPropertiesForAi } from "./bookkeeperLists";
import { realMeasurementZones } from "./propertyKeep";
import {
  applyLocationPin,
  movedMeasurementVertices,
  presentMapPins,
  readPinMove,
  staffPropertyWithPins,
} from "./propertyMapPins";
import {
  canSaveSection,
  measureSection,
  type MeasurementCapture,
} from "./satelliteMeasurements";

type WorkResult =
  | { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> }
  | { ok: false; status: number; error: string };

type ZoneType = { id: string; name: string; color: string; mode?: MeasurementCapture };

export type SavedMeasurement = {
  id: string;
  label: string;
  zoneTypeId?: string;
  vertices: [number, number][];
  areaSqft: number;
  lengthFt: number;
  area_sqft: number;
  perimeter_linear_feet: number;
  mode: MeasurementCapture;
  closed?: boolean;
  enabled: boolean;
  color: string;
};

const IMAGERY_ZOOM = 19;
const IMAGERY_SIZE = 640;
const MODES = new Set<MeasurementCapture>(["area", "linear", "both"]);

function text(value: unknown, max = 120): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function mapsKey(): string | null {
  const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
  return key ? key : null;
}

function isAutomaticSuggestedBoundary(zone: unknown): boolean {
  if (!zone || typeof zone !== "object") return false;
  const candidate = zone as { id?: unknown; label?: unknown };
  return candidate.id === "boundary" || candidate.label === "Suggested Boundary";
}

function parseMode(value: unknown, fallback: MeasurementCapture): MeasurementCapture {
  return typeof value === "string" && MODES.has(value as MeasurementCapture) ? value as MeasurementCapture : fallback;
}

function parseVertices(value: unknown): [number, number][] | null {
  if (!Array.isArray(value) || value.length > 200) return null;
  const vertices: [number, number][] = [];
  for (const point of value) {
    let lat: number | null = null;
    let lng: number | null = null;
    if (Array.isArray(point) && point.length >= 2) {
      lat = Number(point[0]);
      lng = Number(point[1]);
    } else if (point && typeof point === "object") {
      const row = point as { lat?: unknown; lng?: unknown };
      lat = Number(row.lat);
      lng = Number(row.lng);
    }
    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    vertices.push([lat, lng]);
  }
  return vertices;
}

function presentZone(zone: unknown): SavedMeasurement | null {
  if (!zone || typeof zone !== "object" || isAutomaticSuggestedBoundary(zone)) return null;
  const row = zone as Record<string, unknown>;
  const vertices = parseVertices(row.vertices) ?? [];
  const mode = parseMode(row.mode, "area");
  const measured = vertices.length >= 2 ? measureSection(vertices, mode, row.closed === true) : {
    areaSqft: Number(row.areaSqft ?? row.area_sqft ?? 0) || 0,
    lengthFt: Number(row.lengthFt ?? row.perimeter_linear_feet ?? 0) || 0,
    area_sqft: Number(row.area_sqft ?? row.areaSqft ?? 0) || 0,
    perimeter_linear_feet: Number(row.perimeter_linear_feet ?? row.lengthFt ?? 0) || 0,
  };
  return {
    id: typeof row.id === "string" && row.id.trim() ? row.id.trim() : randomBytes(4).toString("hex"),
    label: text(row.label, 120) ?? "Measurement",
    zoneTypeId: typeof row.zoneTypeId === "string" ? row.zoneTypeId : undefined,
    vertices,
    ...measured,
    mode,
    closed: mode === "linear" ? row.closed === true : true,
    enabled: row.enabled !== false,
    color: typeof row.color === "string" && /^#[0-9A-Fa-f]{6}$/.test(row.color) ? row.color : "#3B82F6",
  };
}

function sectionTotals(zones: SavedMeasurement[]) {
  return zones.filter((zone) => zone.enabled).reduce((totals, zone) => ({
    area: totals.area + zone.areaSqft,
    perimeter: totals.perimeter + zone.lengthFt,
  }), { area: 0, perimeter: 0 });
}

async function zoneTypesFor(tenantId: number): Promise<ZoneType[]> {
  const [tenant] = await db.select({ measurementZoneTypes: tenantsTable.measurementZoneTypes })
    .from(tenantsTable).where(eq(tenantsTable.id, tenantId)).limit(1);
  const raw = Array.isArray(tenant?.measurementZoneTypes) ? tenant.measurementZoneTypes : [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : null;
    const name = text(row.name, 80);
    if (!id || !name) return [];
    return [{
      id,
      name,
      color: typeof row.color === "string" ? row.color : "#3B82F6",
      mode: parseMode(row.mode, "area"),
    }];
  });
}

async function loadProperty(tenantId: number, propertyId: number) {
  const [row] = await db.select().from(propertiesTable).where(and(
    eq(propertiesTable.id, propertyId),
    eq(propertiesTable.tenantId, tenantId),
  )).limit(1);
  return row ?? null;
}

async function propertyLocation(property: typeof propertiesTable.$inferSelect): Promise<{ lat: number; lng: number } | null> {
  if (typeof property.lat === "number" && typeof property.lng === "number") {
    return { lat: property.lat, lng: property.lng };
  }
  return geocodeAddress(property.address, property.city, property.state, property.zip);
}

function imageryInfo(propertyId: number, location: { lat: number; lng: number } | null) {
  return {
    path: `/properties/${propertyId}/imagery`,
    zoom: IMAGERY_ZOOM,
    width: IMAGERY_SIZE,
    height: IMAGERY_SIZE,
    lat: location?.lat ?? null,
    lng: location?.lng ?? null,
  };
}

function presentMeasurements(zones: unknown): SavedMeasurement[] {
  return realMeasurementZones(zones).flatMap((zone) => {
    const presented = presentZone(zone);
    return presented ? [presented] : [];
  });
}

export async function listPropertyMeasurements(
  tenantId: number,
  change?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return listPropertiesForAi(tenantId, change, { includePin: true });
}

export async function viewPropertyMeasurements(tenantId: number, propertyId: number): Promise<WorkResult> {
  const property = await loadProperty(tenantId, propertyId);
  if (!property || property.isArchived) return { ok: false, status: 404, error: "Record not found" };
  const location = await propertyLocation(property);
  const measurements = presentMeasurements(property.measurementPolygons);
  const totals = sectionTotals(measurements);
  const visible = staffPropertyWithPins(property as unknown as Record<string, unknown>, true);
  return {
    ok: true,
    data: {
      ...visible,
      lat: location?.lat ?? property.lat,
      lng: location?.lng ?? property.lng,
      mapPins: presentMapPins({
        ...property,
        lat: location?.lat ?? property.lat,
        lng: location?.lng ?? property.lng,
      }),
      imagery: imageryInfo(property.id, location),
      zoneTypes: await zoneTypesFor(tenantId),
      measurements,
      serviceableAreaSqft: property.serviceableAreaSqft ?? totals.area,
      perimeterLinearFeet: property.perimeterLinearFeet ?? totals.perimeter,
    },
  };
}

function submittedMeasurements(change: Record<string, unknown> | undefined): unknown {
  if (!change) return undefined;
  if (change.measurements !== undefined) return change.measurements;
  if (change.measurement !== undefined) return [change.measurement];
  if (change.vertices !== undefined) return [change];
  return undefined;
}

export async function buildPropertyMeasurementSave(
  tenantId: number,
  propertyId: number,
  change: Record<string, unknown> | undefined,
): Promise<{ ok: true; payload: Record<string, unknown>; zones: SavedMeasurement[]; totals: { area: number; perimeter: number } } | { ok: false; status: number; error: string }> {
  const property = await loadProperty(tenantId, propertyId);
  if (!property || property.isArchived) return { ok: false, status: 404, error: "Record not found" };
  const raw = submittedMeasurements(change);
  const replace = change?.replace === true;
  if (!Array.isArray(raw) || (raw.length === 0 && !replace)) {
    return { ok: false, status: 400, error: "Submit measurements as points. Area and length are computed from those points." };
  }
  if (raw.length === 0) {
    return {
      ok: true,
      zones: [],
      totals: { area: 0, perimeter: 0 },
      payload: {
        propertyId: property.id,
        address: property.address,
        name: property.nickname?.trim() || property.address,
        replace: true,
        measurements: [],
        measurementSummary: "",
        serviceableAreaSqft: 0,
        perimeterLinearFeet: 0,
      },
    };
  }
  if (raw.length > 40) return { ok: false, status: 400, error: "Too many measurements" };
  const types = await zoneTypesFor(tenantId);
  const typeById = new Map(types.map((item) => [item.id, item]));
  const incoming: SavedMeasurement[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, status: 400, error: "Each measurement needs a mode and vertices" };
    }
    const row = item as Record<string, unknown>;
    const zoneType = typeof row.zoneTypeId === "string" ? typeById.get(row.zoneTypeId) : undefined;
    const mode = parseMode(row.mode, zoneType?.mode ?? "area");
    const vertices = parseVertices(row.vertices);
    if (!vertices || !canSaveSection(mode, vertices.length)) {
      return {
        ok: false,
        status: 400,
        error: mode === "linear"
          ? "A linear measurement needs at least two points"
          : "An area measurement needs at least three points",
      };
    }
    const measured = measureSection(vertices, mode, row.closed === true);
    incoming.push({
      id: typeof row.id === "string" && row.id.trim() ? row.id.trim().slice(0, 40) : randomBytes(4).toString("hex"),
      label: text(row.label, 120) ?? zoneType?.name ?? (mode === "linear" ? "Linear measurement" : "Area measurement"),
      zoneTypeId: zoneType?.id ?? (typeof row.zoneTypeId === "string" ? row.zoneTypeId : undefined),
      vertices,
      ...measured,
      mode,
      closed: mode === "linear" ? row.closed === true : true,
      enabled: row.enabled !== false,
      color: zoneType?.color ?? "#3B82F6",
    });
  }
  const existing = replace ? [] : presentMeasurements(property.measurementPolygons);
  const byId = new Map(existing.map((zone) => [zone.id, zone]));
  for (const zone of incoming) byId.set(zone.id, zone);
  const zones = [...byId.values()];
  const totals = sectionTotals(zones);
  return {
    ok: true,
    zones,
    totals,
    payload: {
      propertyId: property.id,
      address: property.address,
      name: property.nickname?.trim() || property.address,
      replace,
      measurements: zones,
      measurementSummary: incoming.map((zone) => (
        zone.mode === "linear"
          ? `${zone.label}: ${Math.round(zone.lengthFt)} linear ft`
          : `${zone.label}: ${Math.round(zone.areaSqft)} sq ft`
      )).join("; "),
      serviceableAreaSqft: totals.area,
      perimeterLinearFeet: totals.perimeter,
    },
  };
}

export async function applyPropertyMeasurements(
  tenantId: number,
  propertyId: number,
  zones: SavedMeasurement[],
  totals: { area: number; perimeter: number },
): Promise<Record<string, unknown>> {
  const [updated] = await db.update(propertiesTable).set({
    measurementPolygons: zones,
    serviceableAreaSqft: totals.area,
    perimeterLinearFeet: totals.perimeter,
  }).where(and(
    eq(propertiesTable.id, propertyId),
    eq(propertiesTable.tenantId, tenantId),
  )).returning();
  if (!updated) throw Object.assign(new Error("Record not found"), { status: 404 });
  const viewed = await viewPropertyMeasurements(tenantId, propertyId);
  if (!viewed.ok) throw Object.assign(new Error(viewed.error), { status: viewed.status });
  return viewed.data;
}

async function measurementChangeForSave(
  tenantId: number,
  propertyId: number,
  change: Record<string, unknown> | undefined,
): Promise<Record<string, unknown> | undefined> {
  const move = readPinMove(change);
  if (move?.kind !== "measurement") return change;
  const property = await loadProperty(tenantId, propertyId);
  if (!property || property.isArchived) return change;
  const moved = movedMeasurementVertices(property.measurementPolygons, move);
  if (!moved.ok) return change;
  return { ...(change ?? {}), measurements: moved.measurements, replace: true };
}

async function buildLocationPinSave(
  tenantId: number,
  propertyId: number,
  lat: number,
  lng: number,
  change?: Record<string, unknown>,
): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const property = await loadProperty(tenantId, propertyId);
  if (!property || property.isArchived) return { ok: false, status: 404, error: "Record not found" };
  let measurements = presentMeasurements(property.measurementPolygons);
  let measurementSummary = "";
  let serviceableAreaSqft = property.serviceableAreaSqft ?? 0;
  let perimeterLinearFeet = property.perimeterLinearFeet ?? 0;
  if (submittedMeasurements(change) !== undefined) {
    const built = await buildPropertyMeasurementSave(tenantId, propertyId, { ...(change ?? {}), replace: true });
    if (!built.ok) return built;
    measurements = built.zones;
    measurementSummary = typeof built.payload.measurementSummary === "string" ? built.payload.measurementSummary : "";
    serviceableAreaSqft = built.totals.area;
    perimeterLinearFeet = built.totals.perimeter;
  }
  return {
    ok: true,
    payload: {
      propertyId: property.id,
      address: property.address,
      name: property.nickname?.trim() || property.address,
      pinMove: "location",
      lat,
      lng,
      geofenceLat: lat,
      geofenceLng: lng,
      geofenceRadius: property.geofenceRadius,
      measurements,
      measurementSummary,
      serviceableAreaSqft,
      perimeterLinearFeet,
      replace: true,
    },
  };
}

export async function applyPropertyMeasurementDraft(
  tenantId: number,
  propertyId: number,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (payload.pinMove === "location") {
    const lat = Number(payload.lat);
    const lng = Number(payload.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw Object.assign(new Error("Property pin draft is incomplete"), { status: 400 });
    await applyLocationPin(tenantId, propertyId, lat, lng);
  }
  const rebuilt = await buildPropertyMeasurementSave(tenantId, propertyId, payload);
  if (rebuilt.ok) {
    await applyPropertyMeasurements(tenantId, propertyId, rebuilt.zones, rebuilt.totals);
  } else if (payload.pinMove !== "location") {
    const zones = measurementsFromDraftPayload(payload);
    if (!zones) throw new Error("Property measurement draft is incomplete");
    const totals = zones.filter((zone) => zone.enabled).reduce((sum, zone) => ({
      area: sum.area + zone.areaSqft,
      perimeter: sum.perimeter + zone.lengthFt,
    }), { area: 0, perimeter: 0 });
    await applyPropertyMeasurements(tenantId, propertyId, zones, totals);
  }
  const viewed = await viewPropertyMeasurements(tenantId, propertyId);
  if (!viewed.ok) throw Object.assign(new Error(viewed.error), { status: viewed.status });
  return viewed.data;
}

export async function propertyMeasurementWork(input: {
  tenantId: number;
  employeeId: number;
  mode: "view" | "edit";
  recordId?: number;
  change?: Record<string, unknown>;
  draftOnly?: boolean;
  holdDraft?: boolean;
}): Promise<WorkResult> {
  if (input.mode === "view") {
    if (!Number.isInteger(input.recordId) || (input.recordId ?? 0) <= 0) {
      return { ok: true, data: await listPropertyMeasurements(input.tenantId, input.change) };
    }
    return viewPropertyMeasurements(input.tenantId, input.recordId!);
  }
  if (!Number.isInteger(input.recordId) || (input.recordId ?? 0) <= 0) {
    return { ok: false, status: 400, error: "recordId is required" };
  }
  const pinMove = readPinMove(input.change);
  if (pinMove?.kind === "measurement") {
    const property = await loadProperty(input.tenantId, input.recordId!);
    if (!property || property.isArchived) return { ok: false, status: 404, error: "Record not found" };
    const moved = movedMeasurementVertices(property.measurementPolygons, pinMove);
    if (!moved.ok) return moved;
  }
  if (pinMove?.kind === "location") {
    const builtPin = await buildLocationPinSave(input.tenantId, input.recordId!, pinMove.lat, pinMove.lng, input.change);
    if (!builtPin.ok) return builtPin;
    if (input.draftOnly) {
      if (input.holdDraft) {
        return {
          ok: true,
          data: { draft: true, kind: "property_measurement", targetId: input.recordId!, payload: builtPin.payload, ...builtPin.payload },
        };
      }
      const { saveDraft } = await import("./aiEmployeeDrafts");
      return {
        ok: true,
        data: { draft: true, kind: "property_measurement", ...builtPin.payload },
        commit: async () => {
          const saved = await saveDraft({
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            kind: "property_measurement",
            payload: builtPin.payload,
            targetId: input.recordId!,
            forcePending: true,
          });
          return { draft: saved.status === "pending", kind: "property_measurement", draftId: saved.id, status: saved.status, liveId: saved.liveId, ...saved.payload };
        },
      };
    }
    return {
      ok: true,
      data: builtPin.payload,
      commit: async () => {
        await applyLocationPin(input.tenantId, input.recordId!, pinMove.lat, pinMove.lng);
        const viewed = await viewPropertyMeasurements(input.tenantId, input.recordId!);
        if (!viewed.ok) throw Object.assign(new Error(viewed.error), { status: viewed.status });
        return viewed.data;
      },
    };
  }
  const saveChange = await measurementChangeForSave(input.tenantId, input.recordId!, input.change);
  const built = await buildPropertyMeasurementSave(input.tenantId, input.recordId!, saveChange);
  if (!built.ok) return built;
  if (input.draftOnly) {
    if (input.holdDraft) {
      return {
        ok: true,
        data: { draft: true, kind: "property_measurement", targetId: input.recordId!, payload: built.payload, ...built.payload },
      };
    }
    const { saveDraft } = await import("./aiEmployeeDrafts");
    return {
      ok: true,
      data: { draft: true, kind: "property_measurement", ...built.payload },
      commit: async () => {
        const saved = await saveDraft({
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          kind: "property_measurement",
          payload: built.payload,
          targetId: input.recordId!,
          forcePending: true,
        });
        return { draft: saved.status === "pending", kind: "property_measurement", draftId: saved.id, status: saved.status, liveId: saved.liveId, ...saved.payload };
      },
    };
  }
  return {
    ok: true,
    data: built.payload,
    commit: async () => applyPropertyMeasurements(input.tenantId, input.recordId!, built.zones, built.totals),
  };
}

function latLngToTile(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = 2 ** zoom;
  const x = Math.floor(((lng + 180) / 360) * scale);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * scale);
  return { x, y };
}

async function fetchBytes(url: string): Promise<{ contentType: string; bytes: Buffer } | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") || "image/jpeg";
    if (!contentType.startsWith("image/")) return null;
    return { contentType, bytes: Buffer.from(await response.arrayBuffer()) };
  } catch {
    return null;
  }
}

export async function propertySatelliteImagery(
  tenantId: number,
  propertyId: number,
): Promise<{ ok: true; contentType: string; bytes: Buffer } | { ok: false; status: number; error: string }> {
  const property = await loadProperty(tenantId, propertyId);
  if (!property || property.isArchived) return { ok: false, status: 404, error: "Record not found" };
  const location = await propertyLocation(property);
  if (!location) return { ok: false, status: 404, error: "Property location not found" };
  const key = mapsKey();
  if (key) {
    const staticUrl = `https://maps.googleapis.com/maps/api/staticmap?center=${location.lat},${location.lng}&zoom=${IMAGERY_ZOOM}&size=${IMAGERY_SIZE}x${IMAGERY_SIZE}&maptype=satellite&key=${encodeURIComponent(key)}`;
    const image = await fetchBytes(staticUrl);
    if (image) return { ok: true, ...image };
  }
  const tile = latLngToTile(location.lat, location.lng, IMAGERY_ZOOM);
  const google = await fetchBytes(`https://mt0.google.com/vt/lyrs=s&x=${tile.x}&y=${tile.y}&z=${IMAGERY_ZOOM}`);
  if (google) return { ok: true, ...google };
  const esri = await fetchBytes(`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${IMAGERY_ZOOM}/${tile.y}/${tile.x}`);
  if (esri) return { ok: true, ...esri };
  return { ok: false, status: 503, error: "Unable to read satellite imagery" };
}

export function measurementsFromDraftPayload(payload: Record<string, unknown>): SavedMeasurement[] | null {
  const raw = payload.measurements;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const zones = raw.flatMap((zone) => {
    const presented = presentZone(zone);
    return presented ? [presented] : [];
  });
  return zones.length > 0 ? zones : null;
}
