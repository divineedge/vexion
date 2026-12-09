import { describe, expect, it } from "vitest";
import { closedPerimeterFt, measureSection, pathLengthFt, polygonAreaSqft, replaceVertex, withoutLastVertex } from "../src/lib/satelliteMeasurements";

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
});
