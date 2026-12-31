import { describe, expect, it } from "vitest";
import { mergeInventoryStaffRecord } from "./inventoryPresent";
import { staffVisibleRecord } from "./staffVisibleRecord";

describe("staff-visible records", () => {
  it("keeps a later inventory column, including size, without a second whitelist", () => {
    const stored = {
      id: 4,
      name: "Main line",
      sku: "PIPE-1",
      sizeId: 9,
      description: "Black poly",
      material: "poly",
      scheduleRating: "SDR-11",
      unitPrice: 12,
    };
    const presented = {
      id: 4,
      name: "Main line",
      sku: "PIPE-1",
      sizeId: 9,
      sizeName: "1 inch",
      typeName: "Pipe",
    };
    const merged = mergeInventoryStaffRecord(stored as never, presented);
    expect(merged.sizeId).toBe(9);
    expect(merged.sizeName).toBe("1 inch");
    expect(merged.description).toBe("Black poly");
    expect(merged.material).toBe("poly");
    expect(merged.scheduleRating).toBe("SDR-11");
    const hidden = staffVisibleRecord(merged, false);
    expect(hidden.sizeName).toBe("1 inch");
    expect(hidden.material).toBe("poly");
    expect(hidden.unitPrice).toBeUndefined();
    expect(hidden.passwordHash).toBeUndefined();
  });

  it("strips credentials and payment secrets", () => {
    const visible = staffVisibleRecord({
      id: 1,
      name: "Pat",
      passwordHash: "secret",
      stripeCustomerId: "cus_123",
      notes: "Gate code is on the property",
    }, true);
    expect(visible.name).toBe("Pat");
    expect(visible.notes).toBe("Gate code is on the property");
    expect(visible.passwordHash).toBeUndefined();
    expect(visible.stripeCustomerId).toBeUndefined();
  });
});
