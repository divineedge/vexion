import { describe, expect, it } from "vitest";
import { catalogPriceForProperty, servicePriceForProperty } from "../src/lib/pricingMatrix";
import { eachTimeServicePrice, serviceRateForFrequency } from "../src/lib/jobServicePrice";

const service = {
  pricingMode: "matrix",
  basePrice: 25,
  linkedZoneTypeId: "mower",
  linkedZoneTypeIds: ["mower", "fence"],
  pricingMatrix: {
    priceRounding: "nearest_5" as const,
    sections: [
      {
        zoneTypeId: "mower",
        label: "Lawn area",
        basis: "area" as const,
        includePerimeter: false,
        tiers: [{ minSqft: 0, maxSqft: null, price: 42, calculationMode: "flat" as const }],
      },
      {
        zoneTypeId: "mower",
        label: "Lawn edge trim",
        basis: "linear" as const,
        includePerimeter: true,
        unitRate: 0.1,
        tiers: [],
      },
      {
        zoneTypeId: "fence",
        label: "Fence trim",
        basis: "linear" as const,
        unitRate: 0.2,
        tiers: [],
      },
    ],
  },
};

const property = {
  measurementPolygons: [
    { zoneTypeId: "mower", mode: "area", areaSqft: 1800, lengthFt: 160 },
    { zoneTypeId: "fence", mode: "linear", lengthFt: 50 },
  ],
};

describe("job and quote multi-zone price", () => {
  it("shows one rounded visit price from every linked measurement", () => {
    // 42 + 16 + 10 = 68 → nearest $5 = 70
    expect(servicePriceForProperty(service, property)).toBe(70);
    expect(eachTimeServicePrice(service, property)).toBe(70);
    expect(catalogPriceForProperty(service, property)).toBe(70);
    expect(serviceRateForFrequency({ ...service, weeklyRate: 0 }, "weekly", property)).toBe(70);
  });

  it("keeps the existing single-zone matrix price", () => {
    const single = {
      pricingMode: "matrix",
      basePrice: 25,
      linkedZoneTypeId: "mower",
      pricingMatrix: [
        { minSqft: 0, maxSqft: 999, price: 50 },
        { minSqft: 1000, maxSqft: null, price: 80 },
      ],
    };
    expect(servicePriceForProperty(single, property)).toBe(80);
  });
});
