import { describe, expect, it } from "vitest";
import { inventoryLocationError, removeInventoryLocation, upsertInventoryLocation } from "../src/lib/inventoryLocations";

describe("upsertInventoryLocation", () => {
  it("adds a new location to the cached list without waiting for a refetch", () => {
    const next = upsertInventoryLocation(
      [{ id: 2, name: "Warehouse" }],
      { id: 5, name: "Crew Trailer" },
    );
    expect(next.map(location => location.name)).toEqual(["Crew Trailer", "Warehouse"]);
  });

  it("replaces an existing location instead of duplicating it", () => {
    const next = upsertInventoryLocation(
      [{ id: 5, name: "Old name" }],
      { id: 5, name: "Crew Trailer" },
    );
    expect(next).toEqual([{ id: 5, name: "Crew Trailer" }]);
  });

  it("removes a deleted location and keeps the rest", () => {
    const next = removeInventoryLocation(
      [{ id: 2, name: "Warehouse" }, { id: 5, name: "Crew Trailer" }],
      5,
    );
    expect(next).toEqual([{ id: 2, name: "Warehouse" }]);
  });

  it("shows the server's reason when a delete is refused", () => {
    const message = inventoryLocationError(
      { data: { error: "Could not delete Trailer. It still holds stock: Pipe (4). Nothing was deleted, and stock quantities were not changed." } },
      "Could not delete this location",
    );
    expect(message).toContain("still holds stock");
    expect(message).toContain("Pipe (4)");
  });
});
