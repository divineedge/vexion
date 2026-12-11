import { describe, expect, it } from "vitest";
import { listedPropertyCount, listedPropertyCounts, uniqueById } from "./listedProperties";

const active = (id: number, customerId = 7) => ({
  id,
  customerId,
  isArchived: false,
  archivedAt: null,
});

describe("listedPropertyCount", () => {
  it("counts one active property once", () => {
    expect(listedPropertyCount([active(1)])).toBe(1);
  });

  it("does not count an archived leftover of the same customer as a second property", () => {
    expect(listedPropertyCount([
      active(1),
      { id: 2, customerId: 7, isArchived: true, archivedAt: new Date("2026-01-01T00:00:00Z") },
      { id: 3, customerId: 7, isArchived: false, archivedAt: new Date("2026-02-01T00:00:00Z") },
      { id: 4, customerId: 7, isArchived: true, archivedAt: null },
    ])).toBe(1);
  });

  it("still counts two different active properties", () => {
    expect(listedPropertyCount([active(1), active(2)])).toBe(2);
  });

  it("counts a repeated property id once", () => {
    expect(listedPropertyCount([active(1), active(1)])).toBe(1);
  });

  it("keeps each customer's active properties separate", () => {
    const counts = listedPropertyCounts([
      active(1, 7),
      { id: 9, customerId: 7, isArchived: true, archivedAt: null },
      active(2, 8),
      active(3, 8),
    ]);
    expect(counts.get(7)).toBe(1);
    expect(counts.get(8)).toBe(2);
    expect(counts.get(9)).toBeUndefined();
  });
});

describe("uniqueById", () => {
  it("keeps the first row when a property id is repeated and keeps a real second property", () => {
    const rows = uniqueById([
      { id: 1, address: "42 Transfer Lane" },
      { id: 1, address: "42 Transfer Lane" },
      { id: 2, address: "9 Other Street" },
    ]);
    expect(rows.map(row => row.id)).toEqual([1, 2]);
    expect(rows[0].address).toBe("42 Transfer Lane");
  });
});
