import { describe, expect, it } from "vitest";
import { readBulkWork } from "./aiEmployeeBulkParse";

describe("AI employee bulk work requests", () => {
  it("reads a list of creates, nested edits, and one shared change for many records", () => {
    const creates = readBulkWork({
      changes: [
        { name: "Male Adapter", sku: "MA-34" },
        { name: "Female Adapter", sku: "FA-34" },
      ],
    });
    expect(creates).toMatchObject({ ok: true });
    if (creates?.ok) expect(creates.items).toHaveLength(2);

    const edits = readBulkWork({
      changes: [
        { recordId: 2, change: { phone: "555-0142" } },
        { recordId: 8, notes: "Gate on the left" },
      ],
    });
    expect(edits?.ok).toBe(true);
    if (edits?.ok) {
      expect(edits.items[0]).toMatchObject({ recordId: 2, change: { phone: "555-0142" } });
      expect(edits.items[1]).toMatchObject({ recordId: 8, change: { notes: "Gate on the left" } });
    }

    const shared = readBulkWork({
      recordIds: [12, 15, 18],
      change: { quantity: 4 },
    });
    expect(shared?.ok).toBe(true);
    if (shared?.ok) {
      expect(shared.items.map((item) => item.recordId)).toEqual([12, 15, 18]);
      expect(shared.items[0]?.change.quantity).toBe(4);
    }
  });

  it("leaves a single-change request alone and caps a bulk draft", () => {
    expect(readBulkWork({ change: { name: "Male Adapter" } })).toBeNull();
    const tooMany = readBulkWork({ changes: Array.from({ length: 101 }, (_, index) => ({ name: `Item ${index}` })) });
    expect(tooMany).toMatchObject({ ok: false });
  });
});
