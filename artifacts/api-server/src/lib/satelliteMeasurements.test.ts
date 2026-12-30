import { describe, expect, it } from "vitest";
import { canSaveSection, measureSection, pathLengthFt, polygonAreaSqft } from "./satelliteMeasurements";

const square: [number, number][] = [
  [39.0, -104.0],
  [39.0, -104.001],
  [39.001, -104.001],
  [39.001, -104.0],
];

describe("server satellite measurements", () => {
  it("computes area and closed perimeter from the points", () => {
    const measured = measureSection(square, "area");
    expect(measured.areaSqft).toBeGreaterThan(1000);
    expect(measured.areaSqft).toBeCloseTo(polygonAreaSqft(square), 5);
    expect(measured.lengthFt).toBeGreaterThan(pathLengthFt(square));
  });

  it("keeps a linear section at zero area", () => {
    const measured = measureSection(square.slice(0, 2), "linear");
    expect(measured.areaSqft).toBe(0);
    expect(measured.lengthFt).toBeGreaterThan(0);
    expect(canSaveSection("linear", 2)).toBe(true);
    expect(canSaveSection("area", 2)).toBe(false);
  });
});
