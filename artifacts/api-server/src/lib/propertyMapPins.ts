import { realMeasurementZones } from "./propertyKeep";
import { staffVisibleRecord } from "./staffVisibleRecord";

export type MapPinPoint = { lat: number; lng: number };

export type MeasurementMapPin = {
  measurementId: string;
  label: string;
  index: number;
  lat: number;
  lng: number;
};

export type PropertyMapPins = {
  location: MapPinPoint | null;
  geofence: { lat: number; lng: number; radius: number } | null;
  measurements: MeasurementMapPin[];
};

export type LocationPinMove = { kind: "location"; lat: number; lng: number };

export type MeasurementPinMove = {
  kind: "measurement";
  measurementId: string;
  index: number;
  lat: number;
  lng: number;
};

export type PinMove = LocationPinMove | MeasurementPinMove;

function finiteCoord(value: unknown, max: number): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || Math.abs(parsed) > max) return null;
  return parsed;
}

export function readLatLng(input: Record<string, unknown> | undefined): MapPinPoint | null {
  if (!input) return null;
  const nested = input.pin && typeof input.pin === "object" && !Array.isArray(input.pin)
    ? input.pin as Record<string, unknown>
    : input.location && typeof input.location === "object" && !Array.isArray(input.location)
      ? input.location as Record<string, unknown>
      : input;
  const lat = finiteCoord(nested.lat ?? nested.latitude, 90);
  const lng = finiteCoord(nested.lng ?? nested.longitude, 180);
  if (lat == null || lng == null) return null;
  return { lat, lng };
}

function textId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 40) : null;
}

function vertexIndex(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function actionName(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
}

export function readPinMove(change: Record<string, unknown> | undefined): PinMove | null {
  if (!change) return null;
  const action = actionName(change.action ?? change.pinAction ?? change.move);
  const pinMoveKind = actionName(change.pinMove);
  const pinKind = actionName(change.pin ?? change.pinKind ?? change.which ?? change.pinMove);
  const nestedMove = change.movePin && typeof change.movePin === "object" && !Array.isArray(change.movePin)
    ? change.movePin as Record<string, unknown>
    : change.moveVertex && typeof change.moveVertex === "object" && !Array.isArray(change.moveVertex)
      ? change.moveVertex as Record<string, unknown>
      : change.vertex && typeof change.vertex === "object" && !Array.isArray(change.vertex)
        ? change.vertex as Record<string, unknown>
        : null;
  const source = nestedMove ?? change;
  const point = readLatLng(source) ?? readLatLng(change);
  if (!point) return null;

  const measurementId = textId(
    source.measurementId ?? source.zoneId ?? source.id ?? change.measurementId ?? change.zoneId,
  );
  const index = vertexIndex(
    source.vertexIndex ?? source.index ?? source.dot ?? change.vertexIndex ?? change.index,
  );
  const wantsMeasurement = action === "move_measurement_pin"
    || action === "move_vertex"
    || action === "move_dot"
    || pinKind === "measurement"
    || pinKind === "vertex"
    || pinKind === "dot"
    || nestedMove === change.moveVertex
    || nestedMove === change.vertex
    || (measurementId != null && index != null);
  if (wantsMeasurement) {
    if (!measurementId || index == null) return null;
    return { kind: "measurement", measurementId, index, lat: point.lat, lng: point.lng };
  }

  const wantsLocation = action === "move_pin"
    || action === "move_location"
    || action === "move_location_pin"
    || pinKind === "location"
    || pinKind === "property"
    || pinMoveKind === "location"
    || nestedMove === change.movePin
    || change.lat !== undefined
    || change.lng !== undefined
    || change.latitude !== undefined
    || change.longitude !== undefined
    || (change.pin != null && typeof change.pin === "object")
    || (change.location != null && typeof change.location === "object");
  if (!wantsLocation) return null;
  if (change.measurements !== undefined || change.measurement !== undefined || change.vertices !== undefined) {
    if (
      action !== "move_pin"
      && action !== "move_location"
      && action !== "move_location_pin"
      && pinKind !== "location"
      && pinMoveKind !== "location"
    ) {
      return null;
    }
  }
  return { kind: "location", lat: point.lat, lng: point.lng };
}

function zoneVertices(zone: unknown): [number, number][] {
  if (!zone || typeof zone !== "object") return [];
  const raw = (zone as { vertices?: unknown }).vertices;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((point) => {
    if (Array.isArray(point) && point.length >= 2) {
      const lat = finiteCoord(point[0], 90);
      const lng = finiteCoord(point[1], 180);
      return lat == null || lng == null ? [] : [[lat, lng] as [number, number]];
    }
    if (point && typeof point === "object") {
      const row = point as { lat?: unknown; lng?: unknown };
      const lat = finiteCoord(row.lat, 90);
      const lng = finiteCoord(row.lng, 180);
      return lat == null || lng == null ? [] : [[lat, lng] as [number, number]];
    }
    return [];
  });
}

export function presentMapPins(property: {
  lat?: number | null;
  lng?: number | null;
  geofenceLat?: number | null;
  geofenceLng?: number | null;
  geofenceRadius?: number | null;
  measurementPolygons?: unknown;
}): PropertyMapPins {
  const location = typeof property.lat === "number" && typeof property.lng === "number"
    ? { lat: property.lat, lng: property.lng }
    : null;
  const geofenceLat = typeof property.geofenceLat === "number" ? property.geofenceLat : location?.lat ?? null;
  const geofenceLng = typeof property.geofenceLng === "number" ? property.geofenceLng : location?.lng ?? null;
  const geofence = geofenceLat != null && geofenceLng != null
    ? { lat: geofenceLat, lng: geofenceLng, radius: Number(property.geofenceRadius ?? 100) || 100 }
    : null;
  const measurements = realMeasurementZones(property.measurementPolygons).flatMap((zone) => {
    if (!zone || typeof zone !== "object") return [];
    const row = zone as { id?: unknown; label?: unknown };
    const measurementId = textId(row.id) ?? "";
    const label = typeof row.label === "string" && row.label.trim() ? row.label.trim() : "Measurement";
    return zoneVertices(zone).map((point, index) => ({
      measurementId,
      label,
      index,
      lat: point[0],
      lng: point[1],
    }));
  });
  return { location, geofence, measurements };
}

export function withMapPins<T extends Record<string, unknown>>(record: T): T & { mapPins: PropertyMapPins } {
  return { ...record, mapPins: presentMapPins(record) };
}

export function staffPropertyWithPins(
  row: Record<string, unknown>,
  dollars = true,
): Record<string, unknown> {
  return withMapPins(staffVisibleRecord(row, dollars));
}

export async function applyLocationPin(
  tenantId: number,
  propertyId: number,
  lat: number,
  lng: number,
) {
  const { and, eq } = await import("drizzle-orm");
  const { db, propertiesTable } = await import("@workspace/db");
  const [current] = await db.select().from(propertiesTable).where(and(
    eq(propertiesTable.id, propertyId),
    eq(propertiesTable.tenantId, tenantId),
  )).limit(1);
  if (!current || current.isArchived) throw Object.assign(new Error("Record not found"), { status: 404 });
  const [updated] = await db.update(propertiesTable).set({
    lat,
    lng,
    geofenceLat: lat,
    geofenceLng: lng,
  }).where(and(
    eq(propertiesTable.id, propertyId),
    eq(propertiesTable.tenantId, tenantId),
  )).returning();
  if (!updated) throw Object.assign(new Error("Record not found"), { status: 404 });
  return updated;
}

export function movedMeasurementVertices(
  zones: unknown,
  move: MeasurementPinMove,
): { ok: true; measurements: Array<Record<string, unknown>> } | { ok: false; status: number; error: string } {
  const rows = realMeasurementZones(zones).flatMap((zone) => {
    if (!zone || typeof zone !== "object" || Array.isArray(zone)) return [];
    return [zone as Record<string, unknown>];
  });
  const match = rows.find((zone) => textId(zone.id) === move.measurementId);
  if (!match) return { ok: false, status: 404, error: "Measurement not found" };
  const vertices = zoneVertices(match);
  if (move.index >= vertices.length) return { ok: false, status: 400, error: "That measurement pin is not on this property" };
  const nextVertices = vertices.map((point, index) => (
    index === move.index ? [move.lat, move.lng] as [number, number] : point
  ));
  return {
    ok: true,
    measurements: rows.map((zone) => (
      textId(zone.id) === move.measurementId ? { ...zone, vertices: nextVertices } : zone
    )),
  };
}
