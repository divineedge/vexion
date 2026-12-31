export type MeasurementCapture = "area" | "linear" | "both";

/** Saved map zones always get a vertices array so the property map can open. */
export function savedMeasurementZones<T extends { vertices?: unknown }>(zones: unknown): Array<T & { vertices: [number, number][] }> {
  if (!Array.isArray(zones)) return [];
  return zones.flatMap(raw => {
    if (!raw || typeof raw !== "object") return [];
    const zone = raw as T;
    const vertices = Array.isArray(zone.vertices)
      ? zone.vertices.flatMap(point => {
          if (!Array.isArray(point) || point.length < 2) return [];
          const lat = Number(point[0]);
          const lng = Number(point[1]);
          return Number.isFinite(lat) && Number.isFinite(lng) ? [[lat, lng] as [number, number]] : [];
        })
      : [];
    return [{ ...zone, vertices }];
  });
}

export interface SectionMeasurement {
  areaSqft: number;
  lengthFt: number;
  area_sqft: number;
  perimeter_linear_feet: number;
}

const EARTH_RADIUS_M = 6371000;
const SQM_TO_SQFT = 10.7639;
const M_TO_FT = 3.28084;

function toRad(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** Open path length in feet. */
export function pathLengthFt(vertices: [number, number][]): number {
  if (vertices.length < 2) return 0;
  let totalM = 0;
  for (let i = 0; i < vertices.length - 1; i++) {
    const [lat1, lng1] = vertices[i];
    const [lat2, lng2] = vertices[i + 1];
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    totalM += EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  return totalM * M_TO_FT;
}

/** Closed ring length in feet, including the edge back to the first point. */
export function closedPerimeterFt(vertices: [number, number][]): number {
  if (vertices.length < 2) return 0;
  const ring = vertices.length >= 3 ? [...vertices, vertices[0]] : vertices;
  return pathLengthFt(ring as [number, number][]);
}

/** Shoelace area in square feet. */
export function polygonAreaSqft(vertices: [number, number][]): number {
  if (vertices.length < 3) return 0;
  const centerLat = vertices.reduce((sum, vertex) => sum + vertex[0], 0) / vertices.length;
  const cosLat = Math.cos(toRad(centerLat));
  let area = 0;
  for (let i = 0; i < vertices.length; i++) {
    const j = (i + 1) % vertices.length;
    const xi = vertices[i][1] * cosLat * EARTH_RADIUS_M * (Math.PI / 180);
    const yi = vertices[i][0] * EARTH_RADIUS_M * (Math.PI / 180);
    const xj = vertices[j][1] * cosLat * EARTH_RADIUS_M * (Math.PI / 180);
    const yj = vertices[j][0] * EARTH_RADIUS_M * (Math.PI / 180);
    area += xi * yj - xj * yi;
  }
  return (Math.abs(area) / 2) * SQM_TO_SQFT;
}

/** A placed dot, copied so a later edit cannot move it. */
export function copyVertex(vertex: [number, number]): [number, number] {
  return [vertex[0], vertex[1]];
}

/** Adds the dot where it was placed. Earlier dots, including the first, stay put. */
export function appendPlacedVertex(
  vertices: [number, number][],
  placed: [number, number],
): [number, number][] {
  return [...vertices.map(copyVertex), copyVertex(placed)];
}

/** A new vertex list with one point moved. The original list is left unchanged. */
export function replaceVertex(
  vertices: [number, number][],
  index: number,
  next: [number, number],
): [number, number][] {
  if (!Number.isInteger(index) || index < 0 || index >= vertices.length) return vertices;
  return vertices.map((vertex, vertexIndex) => copyVertex(vertexIndex === index ? next : vertex));
}

/** Drops the most recently placed dot. */
export function withoutLastVertex(vertices: [number, number][]): [number, number][] {
  return vertices.slice(0, -1).map(copyVertex);
}

/**
 * Linear stays an open path unless the drawer closed it.
 * Area and both are rings, including measurements saved before this flag existed.
 */
export function sectionIsClosed(mode: MeasurementCapture, closed?: boolean): boolean {
  return mode === "linear" ? closed === true : true;
}

/** A click on the first dot closes the shape once three dots exist. Works for area and linear. */
export function clickClosesShape(vertexCount: number, pixelDistanceToFirst: number, hitRadiusPx: number): boolean {
  return vertexCount >= 3 && Number.isFinite(pixelDistanceToFirst) && pixelDistanceToFirst <= hitRadiusPx;
}

/** Save can store an open line at two dots, or a ring at three. */
export function canSaveSection(mode: MeasurementCapture, vertexCount: number): boolean {
  return mode === "linear" ? vertexCount >= 2 : vertexCount >= 3;
}

/** Area and perimeter for one drawn section. Linear sections keep area at 0. */
export function measureSection(
  vertices: [number, number][],
  mode: MeasurementCapture,
  closed?: boolean,
): SectionMeasurement {
  const ringClosed = sectionIsClosed(mode, closed);
  const areaSqft = mode === "linear" ? 0 : polygonAreaSqft(vertices);
  const lengthFt = mode === "linear"
    ? (ringClosed ? closedPerimeterFt(vertices) : pathLengthFt(vertices))
    : closedPerimeterFt(vertices);
  return {
    areaSqft,
    lengthFt,
    area_sqft: areaSqft,
    perimeter_linear_feet: lengthFt,
  };
}

export function formatArea(sqft: number, unit: "sqft" | "acres" = "sqft"): string {
  if (unit === "acres") return `${(sqft / 43560).toFixed(3)} ac`;
  return `${sqft.toLocaleString(undefined, { maximumFractionDigits: 0 })} sq ft`;
}

export function formatLinearFeet(feet: number): string {
  return `${feet.toLocaleString(undefined, { maximumFractionDigits: 0 })} linear ft`;
}
