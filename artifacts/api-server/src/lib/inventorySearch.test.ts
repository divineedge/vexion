import { describe, expect, it } from "vitest";
import { inventorySearchTokens, readInventoryLabel } from "./inventoryCatalog";

describe("inventory fitting fields", () => {
  it("splits a combined search into words", () => {
    expect(inventorySearchTokens("  3/4 male adapter ")).toEqual(["3/4", "male", "adapter"]);
    expect(inventorySearchTokens("")).toEqual([]);
  });

  it("stores a blank material or schedule as empty", () => {
    expect(readInventoryLabel("  PVC  ", "material")).toEqual({ ok: true, value: "PVC" });
    expect(readInventoryLabel("   ", "scheduleRating")).toEqual({ ok: true, value: null });
    expect(readInventoryLabel(null, "material")).toEqual({ ok: true, value: null });
    expect(readInventoryLabel(12, "material")).toEqual({ ok: false, error: "material must be text" });
  });
});
