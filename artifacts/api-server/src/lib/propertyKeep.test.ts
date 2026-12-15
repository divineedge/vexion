import { describe, expect, it } from "vitest";
import { chooseKeptProperty, hasSatelliteMeasurements } from "./propertyKeep";

const zone = { id: "lawn", label: "Front lawn", vertices: [[39.3, -111.5]] };

describe("chooseKeptProperty", () => {
  it("keeps the Ephraim property that has satellite measurements and drops the blank wording", () => {
    const kept = chooseKeptProperty([
      { id: 2, isArchived: false, archivedAt: null, address: "68 N 180 W", measurementPolygons: [] },
      { id: 9, isArchived: false, archivedAt: null, address: "68 North 180 West", measurementPolygons: [zone], serviceableAreaSqft: 8400 },
    ]);
    expect(kept.id).toBe(9);
    expect(hasSatelliteMeasurements(kept)).toBe(true);
  });

  it("keeps one row when neither wording has measurements", () => {
    const kept = chooseKeptProperty([
      { id: 4, isArchived: false, archivedAt: null, measurementPolygons: [] },
      { id: 2, isArchived: false, archivedAt: null, measurementPolygons: null },
    ]);
    expect(kept.id).toBe(2);
  });

  it("does not treat an automatic suggested boundary as satellite measurements", () => {
    const kept = chooseKeptProperty([
      { id: 1, measurementPolygons: [{ id: "boundary", label: "Suggested Boundary" }] },
      { id: 3, measurementPolygons: [zone] },
    ]);
    expect(kept.id).toBe(3);
  });
});
