import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collapsedJobPartsLine, partsSellTotal, subtotalWithUsedParts, withCollapsedJobParts } from "./jobPartsInvoice";

const used = [
  {
    inventoryItemId: 1,
    name: "Valve",
    quantity: 2,
    unit: "each",
    unitPrice: 48,
    total: 96,
    _stockUsage: { total: 80, allocations: [{ quantity: 2 }] },
  },
  {
    inventoryItemId: 2,
    name: "Zone kit",
    quantity: 1,
    unit: "each",
    unitPrice: 77.1,
    total: 77.1,
    _kitUsage: [{ inventoryItemId: 3, quantity: 2 }],
    kitComponents: [{ inventoryItemId: 3, name: "Elbow", quantity: 2, unit: "each" }],
  },
];

describe("collapsed job parts invoice line", () => {
  it("puts every used part on one line and keeps each recorded sell total", () => {
    const line = collapsedJobPartsLine(used, { jobId: 9, propertyId: 4 });
    expect(line).toMatchObject({
      kind: "job_parts",
      description: "Parts",
      quantity: 1,
      unitPrice: 173.1,
      total: 173.1,
      jobId: 9,
      propertyId: 4,
    });
    expect(line?.parts).toEqual([
      { inventoryItemId: 1, name: "Valve", quantity: 2, unit: "each", unitPrice: 48, total: 96 },
      {
        inventoryItemId: 2,
        name: "Zone kit",
        quantity: 1,
        unit: "each",
        unitPrice: 77.1,
        total: 77.1,
        kitComponents: [{ inventoryItemId: 3, name: "Elbow", quantity: 2, unit: "each" }],
      },
    ]);
    expect(JSON.stringify(line)).not.toContain("_stockUsage");
    expect(JSON.stringify(line)).not.toContain("_kitUsage");
    expect(partsSellTotal(used)).toBe(173.1);
    expect(subtotalWithUsedParts(100, used)).toBe(273.1);
  });

  it("does not add a second parts line or a zero-quantity use", () => {
    const first = withCollapsedJobParts([{ description: "Mow", quantity: 1, unitPrice: 100, total: 100 }], used, { jobId: 9 });
    expect(withCollapsedJobParts(first, used, { jobId: 9 })).toHaveLength(2);
    expect(collapsedJobPartsLine([{ inventoryItemId: 1, name: "Valve", quantity: 0, unitPrice: 48, total: 0 }])).toBeNull();
    expect(subtotalWithUsedParts(40, [])).toBe(40);
  });

  it("only reads recorded use and does not deduct stock", () => {
    const source = readFileSync(new URL("./jobPartsInvoice.ts", import.meta.url), "utf8");
    expect(source).not.toContain("consumeInventoryUnits");
    expect(source).not.toContain("setJobPart");
    expect(source).not.toContain("@workspace/db");
  });
});
