import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");
const inventory = readFileSync(new URL("../src/pages/inventory.tsx", import.meta.url), "utf8");
const chemicals = readFileSync(new URL("../src/pages/chemicals.tsx", import.meta.url), "utf8");
const property = readFileSync(new URL("../src/pages/property-detail.tsx", import.meta.url), "utf8");
const tasks = readFileSync(new URL("../src/pages/tasks.tsx", import.meta.url), "utf8");

describe("inventory coverage office screens", () => {
  it("shows the bot inventory and coverage requests next to the bot address", () => {
    expect(examples).toContain('{"area":"inventory","mode":"view"}');
    expect(examples).toContain('{"area":"chemicals","mode":"view"}');
    expect(examples).toContain('{"area":"inventory","mode":"view","change":{"page":1,"limit":50}}');
    expect(examples).toContain("taxInclusiveUnitCost");
    expect(examples).toContain("purchaseSize");
    expect(examples).toContain('"material":"PVC"');
    expect(examples).toContain('"scheduleRating":"Sch 40"');
    expect(examples).toContain("applicationRate");
    expect(examples).toContain("epaRegNumber");
    expect(examples).toContain("activeIngredients");
    expect(examples).toContain("labelSdsUrl");
    expect(examples).toContain("documents already stored for the product");
    expect(examples).toContain("PDF upload stays in the office Safety Sheets");
    expect(examples).toContain("16 wt oz = 1 lb");
    expect(examples).toContain('{"area":"chemicals","mode":"view","recordId":12}');
    expect(examples).toContain('{"area":"inventory","mode":"view","change":{"action":"estimate","propertyId":12}}');
    expect(examples).toContain("ai-employee-inventory-coverage-examples");
  });

  it("lets staff set purchase size, usage unit, and coverage on inventory and chemicals", () => {
    expect(inventory).toContain("Tax-inclusive unit cost");
    expect(inventory).toContain("input-purchase-size");
    expect(inventory).toContain("select-usage-unit");
    expect(inventory).toContain("input-coverage-amount");
    expect(chemicals).toContain("input-chemical-purchase-size");
    expect(chemicals).toContain("input-chemical-rate");
    expect(chemicals).toContain("input-chemical-epa");
    expect(chemicals).toContain("input-chemical-ingredients");
    expect(chemicals).toContain("input-chemical-label-sds-url");
    expect(chemicals).toContain("chemical-form-documents");
    expect(property).toContain("property-coverage-estimates");
    expect(property).toContain("purchaseSize");
    expect(tasks).toContain("inventory item");
    expect(tasks).toContain("Inventory item");
  });
});
