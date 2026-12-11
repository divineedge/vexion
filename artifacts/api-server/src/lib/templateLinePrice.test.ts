import { describe, expect, it } from "vitest";
import { callerSuppliedLines, priceCatalogLine } from "./templateLinePrice";

const matrix = {
  id: 1,
  pricingMode: "matrix",
  basePrice: 40,
  pricingMatrix: [
    { minSqft: 0, maxSqft: 1000, price: 80 },
    { minSqft: 1001, maxSqft: null, price: 150 },
  ],
};

const property = { serviceableAreaSqft: 2500, measurementPolygons: [] };

describe("template catalog prices", () => {
  it("uses the matrix tier for a service and leaves other line kinds alone", () => {
    expect(priceCatalogLine({ serviceId: 1, kind: "service", unitPrice: 40, qty: 1 }, matrix, property).unitPrice).toBe(150);
    expect(priceCatalogLine({ kind: "kit", inventoryItemId: 9, unitPrice: 25, qty: 1 }, matrix, property).unitPrice).toBe(25);
    expect(priceCatalogLine({ kind: "custom", description: "Dump fee", unitPrice: 30, qty: 1 }, matrix, property).unitPrice).toBe(30);
    expect(priceCatalogLine({ serviceId: 1, kind: "service", unitPrice: 999, priceOverridden: true, qty: 1 }, matrix, property).unitPrice).toBe(999);
    expect(priceCatalogLine({ serviceId: 1, jobId: 4, unitPrice: 10, qty: 1 }, matrix, property).unitPrice).toBe(10);
    expect(priceCatalogLine({ serviceId: 1, kind: "service", unitPrice: 40, qty: 1 }, matrix, null).unitPrice).toBe(40);
  });

  it("treats a blank row as not supplied and a catalog line as supplied", () => {
    expect(callerSuppliedLines([{ description: "", qty: 1, unitPrice: 0 }])).toBe(false);
    expect(callerSuppliedLines([{ type: "text_block", role: "intro", content: "Hello" }])).toBe(false);
    expect(callerSuppliedLines([{ description: "Weekly mow", serviceId: 1, kind: "service" }])).toBe(true);
    expect(callerSuppliedLines([{ description: "Startup kit", kind: "kit", inventoryItemId: 3 }])).toBe(true);
    expect(callerSuppliedLines([{ description: "Haul off", kind: "custom" }])).toBe(true);
  });
});
