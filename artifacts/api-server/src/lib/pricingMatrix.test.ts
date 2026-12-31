import { describe, expect, it } from "vitest";
import {
  catalogPriceForProperty,
  resolveServicePrice,
  servicePriceBreakdown,
  servicePriceForProperty,
  storedPricingMatrix,
  type PricingTier,
} from "./pricingMatrix";

const matrix: PricingTier[] = [
  { minSqft: 0, maxSqft: 999, price: 50 },
  { minSqft: 1000, maxSqft: null, price: 0, perSqftRate: 0.1 },
];

const mowingMatrix = {
  priceRounding: "nearest_5" as const,
  sections: [
    {
      zoneTypeId: "mower",
      label: "Lawn area",
      basis: "area" as const,
      includePerimeter: false,
      tiers: [
        { minSqft: 0, maxSqft: 2000, price: 40, calculationMode: "flat" as const },
        { minSqft: 2001, maxSqft: null, price: 55, calculationMode: "flat" as const },
      ],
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
      includePerimeter: true,
      unitRate: 0.25,
      tiers: [],
    },
    {
      zoneTypeId: "push",
      label: "Push Lawn Mower",
      basis: "area" as const,
      includePerimeter: false,
      unitRate: 0.03,
      tiers: [],
    },
  ],
};

const property = {
  measurementPolygons: [
    { zoneTypeId: "mower", mode: "area", areaSqft: 2500, lengthFt: 180, enabled: true },
    { zoneTypeId: "fence", mode: "linear", areaSqft: 0, lengthFt: 80, enabled: true },
    { zoneTypeId: "push", mode: "area", areaSqft: 400, lengthFt: 90, enabled: true },
  ],
};

describe("resolveServicePrice", () => {
  it("keeps flat pricing unchanged", () => {
    expect(resolveServicePrice("flat", 75, matrix, 2500, 120)).toBe(75);
  });

  it("prices square-foot services from area", () => {
    expect(resolveServicePrice("per_sqft", 0.04, null, 2500, 120)).toBe(100);
  });

  it("prices linear services from length without using area", () => {
    expect(resolveServicePrice("per_linear_ft", 2.5, null, 0, 120)).toBe(300);
  });

  it("keeps existing area matrix behavior", () => {
    expect(resolveServicePrice("matrix", 75, matrix, 2500, 120)).toBe(250);
  });

  it("adds a per-square-foot charge and a per-linear-foot charge", () => {
    expect(resolveServicePrice("area_and_linear", 0.04, null, 2500, 120, 1.5)).toBe(280);
  });

  it("lets a matrix tier price area and perimeter together", () => {
    const combined: PricingTier[] = [
      { minSqft: 0, maxSqft: null, price: 0, perSqftRate: 0.05, perLinearFtRate: 2, basis: "both" },
    ];
    expect(resolveServicePrice("matrix", 10, combined, 1000, 40)).toBe(130);
  });

  it("prices any number of tiers and lets the last tier cover everything above it", () => {
    const tiers: PricingTier[] = [
      { minSqft: 0, maxSqft: 1000, price: 50, calculationMode: "flat" },
      { minSqft: 1001, maxSqft: 1999, price: 80, calculationMode: "flat" },
      { minSqft: 2000, maxSqft: 3000, price: 40, calculationMode: "per_unit_above_base", unitRate: 1 },
      { minSqft: 3001, maxSqft: 4000, price: 120, calculationMode: "flat" },
    ];
    expect(resolveServicePrice("matrix", 10, tiers, 1500, 0)).toBe(80);
    expect(resolveServicePrice("matrix", 10, tiers, 2100, 0)).toBe(140);
    expect(resolveServicePrice("matrix", 10, tiers, 9000, 0)).toBe(120);
  });

  it("adds the per-unit rate only for measurement above the tier minimum and rounds it", () => {
    const tiers: PricingTier[] = [
      { minSqft: 1000, maxSqft: null, price: 100, calculationMode: "per_unit_above_base", unitRate: 0.33, priceRounding: "nearest_5" },
    ];
    expect(resolveServicePrice("matrix", 10, tiers, 1010, 0)).toBe(105);
    const exact: PricingTier[] = [{ ...tiers[0], priceRounding: "none" }];
    expect(resolveServicePrice("matrix", 10, exact, 1010, 0)).toBe(103.3);
    const dollars: PricingTier[] = [{ ...tiers[0], priceRounding: "nearest_1" }];
    expect(resolveServicePrice("matrix", 10, dollars, 1010, 0)).toBe(103);
    const tens: PricingTier[] = [{ ...tiers[0], priceRounding: "nearest_10" }];
    expect(resolveServicePrice("matrix", 10, tens, 1010, 0)).toBe(100);
  });
});

describe("multi-zone matrix pricing", () => {
  const service = {
    pricingMode: "matrix",
    basePrice: 25,
    linkedZoneTypeId: "mower",
    linkedZoneTypeIds: ["mower", "fence", "push"],
    pricingMatrix: mowingMatrix,
  };

  it("sums lawn area, lawn edge, fence trim, and push-mower sections, then rounds to $5", () => {
    // 55 + 18 + 20 + 12 = 105, already on a $5 boundary
    expect(servicePriceForProperty(service, property)).toBe(105);
    const breakdown = servicePriceBreakdown(service, property);
    expect(breakdown.components.map(component => component.label)).toEqual([
      "Lawn area",
      "Lawn edge trim",
      "Fence trim",
      "Push Lawn Mower",
    ]);
    expect(breakdown.components[0]).toMatchObject({ areaSqft: 2500, amount: 55 });
    expect(breakdown.components[1]).toMatchObject({ lengthFt: 180, amount: 18 });
    expect(breakdown.components[2]).toMatchObject({ lengthFt: 80, amount: 20 });
    expect(breakdown.components[3]).toMatchObject({ areaSqft: 400, amount: 12 });
  });

  it("rounds the combined total after summing the sections", () => {
    const odd = {
      ...service,
      pricingMatrix: {
        ...mowingMatrix,
        sections: [
          { ...mowingMatrix.sections[0], tiers: [{ minSqft: 0, maxSqft: null, price: 41, calculationMode: "flat" as const }] },
          mowingMatrix.sections[1],
        ],
      },
    };
    // 41 + 18 = 59 → nearest $5 = 60
    expect(servicePriceForProperty(odd, property)).toBe(60);
  });

  it("ignores lawn perimeter when the lawn section leaves it off", () => {
    const noEdge = {
      ...service,
      pricingMatrix: {
        priceRounding: "none" as const,
        sections: [mowingMatrix.sections[0], mowingMatrix.sections[2]],
      },
    };
    expect(servicePriceForProperty(noEdge, property)).toBe(75);
    const withEdge = {
      ...service,
      pricingMatrix: {
        priceRounding: "none" as const,
        sections: [
          { ...mowingMatrix.sections[0], includePerimeter: true, perimeterRate: 0.1 },
          mowingMatrix.sections[2],
        ],
      },
    };
    expect(servicePriceForProperty(withEdge, property)).toBe(93);
  });

  it("keeps a single-zone array matrix on the existing path", () => {
    const single = {
      pricingMode: "matrix",
      basePrice: 25,
      linkedZoneTypeId: "mower",
      pricingMatrix: [
        { minSqft: 0, maxSqft: 2000, price: 40 },
        { minSqft: 2001, maxSqft: null, price: 55 },
      ],
    };
    expect(servicePriceForProperty(single, property)).toBe(55);
    expect(catalogPriceForProperty(single, { measurementPolygons: [] })).toBe(25);
  });

  it("stores a simple single-zone matrix as the existing tier array", () => {
    expect(storedPricingMatrix("matrix", [
      { minSqft: 0, maxSqft: 999, price: 50 },
      { minSqft: 1000, maxSqft: null, price: 80 },
    ], "nearest_5")).toEqual([
      { minSqft: 0, maxSqft: 999, price: 50, priceRounding: "nearest_5" },
      { minSqft: 1000, maxSqft: null, price: 80, priceRounding: "nearest_5" },
    ]);
  });
});
