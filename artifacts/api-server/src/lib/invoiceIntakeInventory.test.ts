import { describe, expect, it } from "vitest";
import {
  invoiceMatchesLinkedInventory,
  readInventoryListFilter,
  readInventorySearchQuery,
  skuHintsFromText,
} from "./invoiceIntakeInventory";

describe("invoice intake inventory search helpers", () => {
  it("reads a catalog query from the obvious fields", () => {
    expect(readInventorySearchQuery({ q: " BLD-1 " })).toBe("BLD-1");
    expect(readInventorySearchQuery({ sku: "HDG-99" })).toBe("HDG-99");
    expect(readInventorySearchQuery({})).toBe("");
  });

  it("reads an invoice list filter for a linked inventory item", () => {
    expect(readInventoryListFilter({ inventory: "Mower blade" })).toBe("Mower blade");
    expect(readInventoryListFilter({ inventoryItem: "BLD-1" })).toBe("BLD-1");
    expect(readInventoryListFilter({ q: "ignored" })).toBeUndefined();
  });

  it("matches only linked inventory names, SKUs, and ids", () => {
    const lines = [
      { inventoryItemId: null, inventoryItemName: null, inventoryItemSku: null },
      { inventoryItemId: 12, inventoryItemName: "Mower blade", inventoryItemSku: "BLD-1" },
    ];
    expect(invoiceMatchesLinkedInventory(lines, "blade")).toBe(true);
    expect(invoiceMatchesLinkedInventory(lines, "BLD-1")).toBe(true);
    expect(invoiceMatchesLinkedInventory(lines, "12")).toBe(true);
    expect(invoiceMatchesLinkedInventory(lines, "trimmer")).toBe(false);
    expect(invoiceMatchesLinkedInventory([{ inventoryItemId: null, inventoryItemName: "Mower blade", inventoryItemSku: "BLD-1" }], "blade")).toBe(false);
  });

  it("reads SKU-like tokens from an invoice line description", () => {
    expect(skuHintsFromText("Hedge shears HDG-99")).toEqual(["HDG-99"]);
    expect(skuHintsFromText("Spring fertilizer FERT-50")).toEqual(["FERT-50"]);
    expect(skuHintsFromText("Mower blade")).toEqual([]);
  });
});
