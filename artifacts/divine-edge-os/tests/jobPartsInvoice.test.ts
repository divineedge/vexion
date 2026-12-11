import { describe, expect, it } from "vitest";
import { collapsedJobPartsLine as uiLine } from "../src/lib/jobPartsInvoice";
import { collapsedJobPartsLine as apiLine } from "../../api-server/src/lib/jobPartsInvoice";
import { invoiceLinePayload } from "../src/lib/lineEntry";

const used = [
  {
    inventoryItemId: 1,
    name: "Valve",
    quantity: 2,
    unit: "each",
    unitPrice: 48,
    total: 96,
    _stockUsage: { total: 80 },
  },
  {
    inventoryItemId: 2,
    name: "Zone kit",
    quantity: 1,
    unit: "each",
    unitPrice: 77.1,
    total: 77.1,
    kitComponents: [{ inventoryItemId: 3, name: "Elbow", quantity: 2, unit: "each" }],
    _kitUsage: [{ inventoryItemId: 3 }],
  },
];

describe("job parts invoice line", () => {
  it("matches the API snapshot of what the job used", () => {
    expect(uiLine(used, { jobId: 9, propertyId: 4 })).toEqual(apiLine(used, { jobId: 9, propertyId: 4 }));
    expect(uiLine([])).toBeNull();
  });

  it("keeps each part cost on the invoice payload", () => {
    const line = uiLine(used, { jobId: 9, propertyId: 4 });
    expect(line).not.toBeNull();
    const stored = invoiceLinePayload({ ...line!, description: "Parts" });
    expect(stored.kind).toBe("job_parts");
    expect(stored.quantity).toBe(1);
    expect(stored.total).toBe(173.1);
    expect(stored.parts).toHaveLength(2);
    expect(stored.parts?.[0]).toMatchObject({ name: "Valve", total: 96 });
    expect(stored.parts?.[1]).toMatchObject({ name: "Zone kit", total: 77.1 });
    expect(JSON.stringify(stored)).not.toContain("_stockUsage");
  });
});
