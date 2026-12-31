import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const inventory = readFileSync(new URL("../src/pages/inventory.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");

describe("inventory grouping settings placement", () => {
  it("keeps inventory grouping on the Inventory page settings section", () => {
    expect(inventory).toContain("button-inventory-settings");
    expect(inventory).toContain("Inventory settings");
    expect(inventory).toContain("<InventoryGroupingCard />");
    expect(inventory).toContain("canManageOffice && (");
  });

  it("removes inventory grouping from business settings", () => {
    expect(settings).not.toContain("InventoryGroupingCard");
    expect(settings).not.toContain("Inventory grouping");
    expect(settings).toContain("Inventory Pricing");
  });
});
