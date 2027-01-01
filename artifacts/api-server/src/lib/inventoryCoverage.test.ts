import { describe, expect, it } from "vitest";
import { convertStockAmount } from "./chemicalInventory";
import { coverageFieldError, estimateCoverage, lawnSizeFromProperty, readCoverageFields } from "./inventoryCoverage";
import { readChemicalLabelFields } from "./chemicalLabelFields";

describe("inventory coverage", () => {
  it("converts gallons to fluid ounces at 128 and refuses pounds to gallons", () => {
    expect(convertStockAmount(1, "gal", "fl oz")).toEqual({ ok: true, amount: 128, unit: "oz" });
    expect(convertStockAmount(2.5, "gal", "fl oz")).toEqual({ ok: true, amount: 320, unit: "oz" });
    const cross = convertStockAmount(50, "lb", "gal");
    expect(cross.ok).toBe(false);
    if (!cross.ok) expect(cross.message).toContain("Pounds and weight ounces cannot be converted");
  });

  it("reads lawn size from quoting measurements before property size", () => {
    const lawn = lawnSizeFromProperty({
      size: 1000,
      sizeUnit: "sqft",
      serviceableAreaSqft: 2000,
      measurementPolygons: [
        { label: "Front Lawn", areaSqft: 4000, enabled: true },
        { label: "Back Yard", areaSqft: 1500, enabled: true },
        { label: "Driveway", areaSqft: 800, enabled: false },
      ],
    });
    expect(lawn).toEqual({ sqft: 4000, source: "lawn measurements" });
  });

  it("estimates product needed, treated area, and reorder from lawn size", () => {
    const fields = readCoverageFields({
      purchaseSize: 50,
      purchaseUnit: "lb",
      usageUnit: "lb",
      coverageAmount: 5000,
      coverageUnit: "sqft",
    });
    const estimated = estimateCoverage({
      lawn: { sqft: 10000, source: "lawn measurements" },
      fields,
      onHand: 40,
      stockUnit: "lb",
      reorderPoint: 10,
    });
    expect(estimated.ok).toBe(true);
    if (!estimated.ok) return;
    expect(estimated.estimate.neededPurchase).toBe(2);
    expect(estimated.estimate.neededUsage).toBe(100);
    expect(estimated.estimate.remainingSqft).toBe(4000);
    expect(estimated.estimate.reorder).toBe(true);
  });

  it("estimates a chemical rate in ounces per 1,000 sq ft", () => {
    const fields = readCoverageFields({
      purchaseSize: 2.5,
      purchaseUnit: "gal",
      usageUnit: "fl oz",
      applicationRate: 4,
      applicationRateUnit: "fl oz",
      applicationRateArea: 1000,
      applicationRateAreaUnit: "sqft",
    });
    const estimated = estimateCoverage({
      lawn: { sqft: 8000, source: "serviceable area" },
      fields,
      onHand: 320,
      stockUnit: "fl oz",
      usedAmount: 16,
      usedUnit: "fl oz",
    });
    expect(estimated.ok).toBe(true);
    if (!estimated.ok) return;
    expect(estimated.estimate.neededUsage).toBe(32);
    expect(estimated.estimate.neededPurchase).toBe(0.1);
    expect(estimated.estimate.treatedSqft).toBe(4000);
    expect(estimated.estimate.remainingSqft).toBe(80000);
  });

  it("allows foot, each, and count usage units", () => {
    expect(coverageFieldError(readCoverageFields({ usageUnit: "ft" }))).toBeNull();
    expect(coverageFieldError(readCoverageFields({ usageUnit: "each" }))).toBeNull();
    expect(coverageFieldError(readCoverageFields({ usageUnit: "count" }))).toBeNull();
    expect(coverageFieldError(readCoverageFields({ purchaseUnit: "ft", usageUnit: "ft" }))).toBeNull();
    expect(coverageFieldError(readCoverageFields({ usageUnit: "bucket" }))).toBe("Usage unit must be wt oz, fl oz, lb, gal, L, ft, each, count, or pack.");
  });

  it("allows pack as a purchase unit sold individually", () => {
    expect(coverageFieldError(readCoverageFields({ purchaseSize: 5, purchaseUnit: "pack", usageUnit: "each" }))).toBeNull();
    expect(coverageFieldError(readCoverageFields({ purchaseUnit: "packs", usageUnit: "count" }))).toBeNull();
  });

  it("rejects a weight purchase with a volume usage unit", () => {
    expect(coverageFieldError(readCoverageFields({
      purchaseSize: 50,
      purchaseUnit: "lb",
      usageUnit: "fl oz",
    }))).toBe("Pounds and weight ounces cannot be converted to gallons or fluid ounces.");
  });

  it("converts weight ounces to pounds and keeps bare oz as fluid ounces", () => {
    expect(convertStockAmount(16, "wt oz", "lb")).toEqual({ ok: true, amount: 1, unit: "lb" });
    expect(convertStockAmount(1, "lb", "weight oz")).toEqual({ ok: true, amount: 16, unit: "wt oz" });
    expect(convertStockAmount(16, "oz", "lb").ok).toBe(false);
    expect(convertStockAmount(1, "wt oz", "fl oz").ok).toBe(false);
    expect(coverageFieldError(readCoverageFields({
      purchaseSize: 1,
      purchaseUnit: "lb",
      usageUnit: "wt oz",
      applicationRate: 8,
      applicationRateUnit: "wt oz",
    }))).toBeNull();
    const estimated = estimateCoverage({
      lawn: { sqft: 2000, source: "property size" },
      fields: readCoverageFields({
        purchaseSize: 1,
        purchaseUnit: "lb",
        usageUnit: "wt oz",
        applicationRate: 8,
        applicationRateUnit: "wt oz",
        applicationRateArea: 1000,
        applicationRateAreaUnit: "sqft",
      }),
      onHand: 32,
      stockUnit: "wt oz",
      reorderPoint: 4,
    });
    expect(estimated.ok).toBe(true);
    if (!estimated.ok) return;
    expect(estimated.estimate.neededUsage).toBe(16);
    expect(estimated.estimate.neededPurchase).toBe(1);
  });

  it("reads EPA, ingredient, and label URL fields and keeps omitted values", () => {
    const created = readChemicalLabelFields({
      epaRegNumber: " 524-343 ",
      activeIngredients: "Glyphosate 41%",
      labelSdsUrl: "https://example.com/label-sds",
    });
    expect(created).toEqual({
      ok: true,
      fields: { epaRegNumber: "524-343", activeIngredients: "Glyphosate 41%", labelSdsUrl: "https://example.com/label-sds" },
    });
    const kept = readChemicalLabelFields({ name: "Broadleaf" }, {
      epaRegNumber: "524-343",
      activeIngredients: "Glyphosate 41%",
      labelSdsUrl: "https://example.com/label-sds",
    });
    expect(kept.ok && kept.fields.epaRegNumber).toBe("524-343");
    const cleared = readChemicalLabelFields({ epaRegNumber: "", activeIngredients: null, labelSdsUrl: "  " }, {
      epaRegNumber: "524-343",
      activeIngredients: "Glyphosate 41%",
      labelSdsUrl: "https://example.com/label-sds",
    });
    expect(cleared).toEqual({
      ok: true,
      fields: { epaRegNumber: null, activeIngredients: null, labelSdsUrl: null },
    });
    expect(readChemicalLabelFields({ epaRegNumber: 12 }).ok).toBe(false);
  });
});
