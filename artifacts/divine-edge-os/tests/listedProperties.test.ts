import { describe, expect, it } from "vitest";
import { archivedProperties, listedProperties } from "../src/lib/listedProperties";

describe("listedProperties", () => {
  it("keeps a single property and the id used to open it", () => {
    const listed = listedProperties([{ id: 11, address: "42 Transfer Lane", isArchived: false, archivedAt: null }]);
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(11);
  });

  it("counts a repeated property once and drops an archived leftover", () => {
    const listed = listedProperties([
      { id: 11, address: "42 Transfer Lane", isArchived: false, archivedAt: null },
      { id: 11, address: "42 Transfer Lane", isArchived: false, archivedAt: null },
      { id: 12, address: "42 Transfer Lane", isArchived: true, archivedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(listed.map(property => property.id)).toEqual([11]);
  });

  it("keeps a real second active property", () => {
    const listed = listedProperties([
      { id: 11, address: "42 Transfer Lane", isArchived: false, archivedAt: null },
      { id: 13, address: "9 Other Street", isArchived: false, archivedAt: null },
    ]);
    expect(listed.map(property => property.id)).toEqual([11, 13]);
  });

  it("lists one imported property when the street was imported twice", () => {
    const listed = listedProperties([
      { id: 11, address: "123 Main Street", city: "Boise", state: "ID", zip: "83702", isArchived: false, archivedAt: null },
      { id: 12, address: "123 Main St", city: "Boise", state: "ID", zip: "83702", isArchived: false, archivedAt: null },
      { id: 13, address: "9 Other Street", isArchived: false, archivedAt: null },
    ]);
    expect(listed.map(property => property.id)).toEqual([11, 13]);
  });

  it("is empty before the list has loaded", () => {
    expect(listedProperties(undefined)).toEqual([]);
  });
});

describe("archivedProperties", () => {
  it("keeps sold properties off the active list and available to restore", () => {
    const rows = [
      { id: 11, address: "42 Transfer Lane", isArchived: false, archivedAt: null },
      { id: 12, address: "9 Sold Street", isArchived: true, archivedAt: "2026-04-01T00:00:00.000Z" },
    ];
    expect(listedProperties(rows).map(property => property.id)).toEqual([11]);
    expect(archivedProperties(rows).map(property => property.id)).toEqual([12]);
  });
});
