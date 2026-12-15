import { describe, expect, it } from "vitest";
import {
  listedPropertyCount,
  listedPropertyCounts,
  matchingImportedPropertyId,
  sameStoredServiceAddress,
  uniqueById,
  uniqueListedServiceProperties,
} from "./listedProperties";

const active = (
  id: number,
  customerId = 7,
  address = "",
  extra: { city?: string | null; state?: string | null; zip?: string | null } = {},
) => ({
  id,
  customerId,
  isArchived: false as boolean | null,
  archivedAt: null as Date | string | null,
  address,
  city: extra.city ?? null,
  state: extra.state ?? null,
  zip: extra.zip ?? null,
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
    expect(listedPropertyCount([
      active(1, 7, "42 Transfer Lane"),
      active(2, 7, "9 Other Street"),
    ])).toBe(2);
  });

  it("counts one imported property once when the address was stored twice", () => {
    expect(listedPropertyCount([
      active(1, 7, "123 Main Street", { city: "Boise", state: "ID", zip: "83702" }),
      active(2, 7, "123 Main St", { city: "Boise", state: "ID", zip: "83702-1234" }),
      active(3, 7, "123 Main St."),
    ])).toBe(1);
  });

  it("does not count a property whose archive flag is missing", () => {
    expect(listedPropertyCount([
      active(1, 7, "42 Transfer Lane"),
      { id: 5, customerId: 7, isArchived: null, archivedAt: null, address: "9 Hidden Lane" },
    ])).toBe(1);
  });

  it("keeps a second property when the city is different", () => {
    expect(listedPropertyCount([
      active(1, 7, "123 Main St", { city: "Boise" }),
      active(2, 7, "123 Main St", { city: "Meridian" }),
    ])).toBe(2);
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

describe("matchingImportedPropertyId", () => {
  it("reuses the active property for the same imported address and ignores an archived copy", () => {
    const rows = [
      { id: 4, customerId: 7, isArchived: true, archivedAt: null, address: "123 Main Street", city: "Boise", state: "ID", zip: "83702" },
      active(8, 7, "123 Main St", { city: "Boise", state: "ID", zip: "83702" }),
    ];
    expect(matchingImportedPropertyId(rows, { address: "123 Main Street", city: null, state: "ID", zip: "83702" })).toBe(8);
  });

  it("does not reuse a property at a different address", () => {
    expect(matchingImportedPropertyId(
      [active(8, 7, "9 Other Street")],
      { address: "123 Main St" },
    )).toBeNull();
  });
});

describe("uniqueListedServiceProperties", () => {
  it("keeps the first imported address and a real second property", () => {
    const rows = uniqueListedServiceProperties([
      active(11, 7, "123 Main Street", { city: "Boise" }),
      active(12, 7, "123 Main St", { city: "Boise" }),
      active(13, 7, "9 Other Street"),
    ]);
    expect(rows.map(row => row.id)).toEqual([11, 13]);
  });
});

describe("sameStoredServiceAddress", () => {
  it("treats 68 North 180 West and 68 N 180 W in Ephraim as one property", () => {
    expect(sameStoredServiceAddress(
      { address: "68 North 180 West", city: "Ephraim", state: "UT", zip: "84627" },
      { address: "68 N 180 W", city: "Ephraim", state: "UT", zip: "84627" },
    )).toBe(true);
    expect(listedPropertyCount([
      active(1, 4, "68 North 180 West", { city: "Ephraim", state: "UT", zip: "84627" }),
      active(2, 4, "68 N 180 W", { city: "Ephraim", state: "UT", zip: "84627" }),
    ])).toBe(1);
  });

  it("does not collapse the same street in two cities when one city is missing", () => {
    expect(sameStoredServiceAddress(
      { address: "68 N 180 W", city: "Ephraim", state: "UT", zip: "84627" },
      { address: "68 N 180 W", city: null, state: "UT", zip: "84627" },
    )).toBe(false);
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
