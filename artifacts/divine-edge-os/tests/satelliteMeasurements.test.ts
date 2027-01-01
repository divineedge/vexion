import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { propertyServiceMeasurements } from "../src/lib/pricingMatrix";
import { appendPlacedVertex, canSaveSection, clickClosesShape, closedPerimeterFt, measureSection, pathLengthFt, polygonAreaSqft, replaceVertex, savedMeasurementZones, withoutLastVertex } from "../src/lib/satelliteMeasurements";

const propertyMapSource = readFileSync(new URL("../src/components/map/PropertySatelliteMap.tsx", import.meta.url), "utf8");
const propertyDetailSource = readFileSync(new URL("../src/pages/property-detail.tsx", import.meta.url), "utf8");

const square: [number, number][] = [
  [39.0, -104.0],
  [39.0, -104.001],
  [39.001, -104.001],
  [39.001, -104.0],
];

describe("satellite section measurements", () => {
  it("stores area and closed perimeter together", () => {
    const measured = measureSection(square, "both");
    expect(measured.area_sqft).toBeGreaterThan(1000);
    expect(measured.perimeter_linear_feet).toBeGreaterThan(pathLengthFt(square));
    expect(measured.areaSqft).toBe(measured.area_sqft);
    expect(measured.lengthFt).toBe(measured.perimeter_linear_feet);
    expect(measured.perimeter_linear_feet).toBeCloseTo(closedPerimeterFt(square), 5);
  });

  it("keeps a linear section at zero area", () => {
    const measured = measureSection(square.slice(0, 2), "linear");
    expect(measured.area_sqft).toBe(0);
    expect(measured.perimeter_linear_feet).toBeGreaterThan(0);
    expect(polygonAreaSqft(square.slice(0, 2))).toBe(0);
  });

  it("moves one dot without changing the other dots", () => {
    const moved = replaceVertex(square, 1, [39.0, -104.002]);
    expect(moved).not.toBe(square);
    expect(moved[1]).toEqual([39.0, -104.002]);
    expect(moved[0]).toEqual(square[0]);
    expect(moved[2]).toEqual(square[2]);
    expect(square[1]).toEqual([39.0, -104.001]);
    expect(polygonAreaSqft(moved)).toBeGreaterThan(polygonAreaSqft(square));
    const remeasured = measureSection(moved, "both");
    expect(remeasured.area_sqft).toBeCloseTo(polygonAreaSqft(moved), 5);
    expect(remeasured.perimeter_linear_feet).toBeGreaterThan(0);
  });

  it("removes only the last placed dot", () => {
    expect(withoutLastVertex(square)).toEqual(square.slice(0, 3));
    expect(withoutLastVertex(square)).toHaveLength(3);
    expect(square).toHaveLength(4);
    expect(withoutLastVertex([])).toEqual([]);
  });

  it("keeps the first dot where it was placed when later dots are added or moved", () => {
    const first: [number, number] = [39.012, -104.034];
    const middle: [number, number] = [39.0, -104.0];
    const second = appendPlacedVertex([first], [39.02, -104.01]);
    const third = appendPlacedVertex(second, middle);
    expect(third[0]).toEqual(first);
    expect(third[1]).toEqual(second[1]);
    expect(third[2]).toEqual(middle);
    const moved = replaceVertex(third, 2, [39.03, -104.05]);
    expect(moved[0]).toEqual(first);
    expect(moved[1]).toEqual(third[1]);
    expect(withoutLastVertex(third)[0]).toEqual(first);
    expect(first).toEqual([39.012, -104.034]);
  });

  it("closes a linear shape the same way as an area without turning it into area", () => {
    expect(clickClosesShape(2, 0, 16)).toBe(false);
    expect(clickClosesShape(3, 8, 16)).toBe(true);
    expect(clickClosesShape(4, 20, 16)).toBe(false);
    const open = measureSection(square, "linear");
    const closed = measureSection(square, "linear", true);
    expect(open.area_sqft).toBe(0);
    expect(closed.area_sqft).toBe(0);
    expect(open.perimeter_linear_feet).toBeCloseTo(pathLengthFt(square), 5);
    expect(closed.perimeter_linear_feet).toBeCloseTo(closedPerimeterFt(square), 5);
    expect(closed.perimeter_linear_feet).toBeGreaterThan(open.perimeter_linear_feet);
    expect(measureSection(square, "linear").perimeter_linear_feet).toBeCloseTo(open.perimeter_linear_feet, 5);
  });

  it("saves an open line at two dots and a ring at three", () => {
    expect(canSaveSection("linear", 1)).toBe(false);
    expect(canSaveSection("linear", 2)).toBe(true);
    expect(canSaveSection("area", 2)).toBe(false);
    expect(canSaveSection("area", 3)).toBe(true);
    expect(canSaveSection("both", 3)).toBe(true);
  });

  it("does not change the service measurement when the area name changes", () => {
    const service = { pricingMode: "per_sqft", basePrice: 0.1, pricingMatrix: [] };
    const zone = { enabled: true, zoneTypeId: "1", mode: "both", areaSqft: 1200, lengthFt: 80 };
    const front = propertyServiceMeasurements(
      { measurementPolygons: [{ ...zone, label: "Front lawn" }] },
      service,
    );
    const mower = propertyServiceMeasurements(
      { measurementPolygons: [{ ...zone, label: "Push mower area" }] },
      service,
    );
    expect(front).toEqual({ areaSqft: 1200, lengthFt: 80 });
    expect(mower).toEqual(front);
    const linear = propertyServiceMeasurements(
      { measurementPolygons: [{ ...zone, label: "Push mower area", mode: "linear", areaSqft: 0 }] },
      { pricingMode: "per_linear_ft", basePrice: 1 },
    );
    expect(linear).toEqual({ areaSqft: 0, lengthFt: 80 });
  });

  it("opens saved lawn and linear fence zones even when vertices were not stored", () => {
    const zones = savedMeasurementZones([
      { id: "lawn-1", label: "Lawn Mower and Trimming", mode: "area", areaSqft: 2500, lengthFt: 180 },
      { id: "fence-1", label: "Fence Trimming", mode: "linear", lengthFt: 80, vertices: [[39.75, -105.04], [39.75, -105.05]] },
      { id: "bad", label: "Broken", vertices: "nope" },
    ]);
    expect(zones).toHaveLength(3);
    expect(zones[0].vertices).toEqual([]);
    expect(zones[1].vertices).toEqual([[39.75, -105.04], [39.75, -105.05]]);
    expect(zones[2].vertices).toEqual([]);
    expect(savedMeasurementZones(undefined)).toEqual([]);
  });

  it("labels the map controls Undo, Save, and Measure new area", () => {
    expect(propertyMapSource).toContain("Measure new area");
    expect(propertyMapSource).not.toContain("Measure Line");
    expect(propertyMapSource).not.toContain("Measure Area");
    expect(propertyMapSource).toMatch(/>\s*Undo\s*</);
    expect(propertyMapSource).not.toMatch(/>\s*Back\s*</);
    expect(propertyMapSource).toContain('data-testid="measurement-save"');
    expect(propertyMapSource).toMatch(/>\s*Save\s*</);
    expect(propertyMapSource).not.toContain("Finish Line");
    expect(propertyMapSource).not.toContain("Close Polygon");
    expect(propertyMapSource).toContain('aria-label="Area label"');
    expect(propertyMapSource).toContain("autoPan: false");
    expect(propertyMapSource).toContain("if (!isDrawingRef.current)");
    expect(propertyMapSource).toContain("pendingPinRef");
    expect(propertyMapSource).toContain("onPinChangeRef.current?.(pos.lat, pos.lng);");
    expect(propertyMapSource).not.toContain("onGeofenceChangeRef.current?.(pos.lat, pos.lng, geofenceRadiusMRef.current);");
    expect(propertyDetailSource).toContain("Location saved");
    expect(propertyDetailSource).toContain("Failed to save location");
    expect(propertyMapSource).toContain("pan: !dotIsDown");
    expect(propertyMapSource).toContain("pan: false");
    expect(propertyMapSource).toContain("trackResize: false");
    expect(propertyMapSource).toContain("preventScroll: true");
    expect(propertyDetailSource).toContain("Undo removes the last dot");
    expect(propertyDetailSource).not.toContain("Back removes the last dot");
  });

  it("uses the Settings zone type while measuring and has no mode switch", () => {
    expect(propertyMapSource).not.toContain('aria-label="Measurement mode"');
    expect(propertyMapSource).not.toContain("setCaptureMode");
    expect(propertyMapSource).toContain("selectedZoneType?.mode ?? defaultMeasurementMode");
    expect(propertyMapSource).toContain("from Settings");
  });
});
