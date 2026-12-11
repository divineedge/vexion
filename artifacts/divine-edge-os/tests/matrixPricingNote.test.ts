import { describe, expect, it } from "vitest";
import { matrixPricingNote } from "../src/lib/pricingMatrix";

const service = {
  pricingMode: "matrix",
  basePrice: 40,
  pricingMatrix: [
    { minSqft: 0, maxSqft: 1000, price: 80 },
    { minSqft: 1001, maxSqft: null, price: 150 },
  ],
};

describe("matrix pricing note", () => {
  it("names the tier a property measurement selects", () => {
    expect(matrixPricingNote(service, { serviceableAreaSqft: 2500 })).toContain("Matrix pricing");
    expect(matrixPricingNote(service, { serviceableAreaSqft: 2500 })).toContain("$150.00");
    expect(matrixPricingNote(service, null)).toContain("Catalog base is $40.00");
    expect(matrixPricingNote({ ...service, pricingMode: "flat" }, { serviceableAreaSqft: 2500 })).toBeNull();
  });
});
