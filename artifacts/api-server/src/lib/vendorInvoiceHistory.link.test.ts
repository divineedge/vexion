import { describe, expect, it } from "vitest";
import { resolveEditedInventoryItemId } from "./vendorInvoiceHistory";

describe("invoice line inventory link", () => {
  it("clears the link when inventoryItemId is blank and keeps it when the field is omitted", () => {
    const stored = { inventoryItemId: 52 };
    expect(resolveEditedInventoryItemId({ inventoryItemId: "" }, stored, "inventory", "52")).toBeNull();
    expect(resolveEditedInventoryItemId({ inventoryItemId: null }, stored, "inventory", "52")).toBeNull();
    expect(resolveEditedInventoryItemId({}, stored, "inventory", "52")).toBe(52);
    expect(resolveEditedInventoryItemId({ inventoryItemId: 18 }, stored, "overhead", null)).toBe(18);
  });
});
