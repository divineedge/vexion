/** How much satellite measurement data a property row already holds. */

export type MeasuredProperty = {
  id: number;
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
  measurementPolygons?: unknown;
  serviceableAreaSqft?: number | null;
  perimeterLinearFeet?: number | null;
};

function isAutomaticSuggestedBoundary(zone: unknown): boolean {
  if (!zone || typeof zone !== "object") return false;
  const candidate = zone as { id?: unknown; label?: unknown };
  return candidate.id === "boundary" || candidate.label === "Suggested Boundary";
}

export function realMeasurementZones(zones: unknown): unknown[] {
  return Array.isArray(zones) ? zones.filter(zone => !isAutomaticSuggestedBoundary(zone)) : [];
}

export function measurementScore(property: MeasuredProperty): number {
  const zones = realMeasurementZones(property.measurementPolygons).length;
  const area = property.serviceableAreaSqft != null && property.serviceableAreaSqft > 0 ? property.serviceableAreaSqft : 0;
  const perimeter = property.perimeterLinearFeet != null && property.perimeterLinearFeet > 0 ? 1 : 0;
  return zones * 1_000_000 + area + perimeter;
}

export function hasSatelliteMeasurements(property: MeasuredProperty): boolean {
  return measurementScore(property) > 0;
}

function archived(property: MeasuredProperty): boolean {
  return property.isArchived === true || (property.archivedAt != null && property.archivedAt !== "");
}

/**
 * One row survives for an address. Prefer the row that already has satellite
 * measurements, then an active row, then the oldest id.
 */
export function chooseKeptProperty<T extends MeasuredProperty>(rows: readonly T[]): T {
  if (rows.length === 0) throw new Error("chooseKeptProperty requires a property");
  return [...rows].sort((left, right) => {
    const byMeasure = measurementScore(right) - measurementScore(left);
    if (byMeasure !== 0) return byMeasure;
    const byActive = Number(archived(left)) - Number(archived(right));
    if (byActive !== 0) return byActive;
    return left.id - right.id;
  })[0];
}
