import { describe, expect, it } from "vitest";
import { lineGoesOnInventoryReceipt, lineIsClassified, linkedInventoryItemId } from "./inventoryReceipts";
import { invoiceClassificationComplete, readInvoiceQueue } from "./vendorInvoiceHistory";

describe("invoice receipt destinations", () => {
  it("puts only inventory lines on a receipt", () => {
    expect(lineGoesOnInventoryReceipt("inventory")).toBe(true);
    expect(lineGoesOnInventoryReceipt("overhead")).toBe(false);
    expect(lineGoesOnInventoryReceipt("bulk_fuel")).toBe(false);
    expect(lineGoesOnInventoryReceipt("equipment")).toBe(false);
    expect(lineGoesOnInventoryReceipt("job_direct_expense")).toBe(false);
  });

  it("does not treat an overhead line as linked inventory", () => {
    expect(linkedInventoryItemId({ destinationType: "overhead", inventoryItemId: 12, destinationId: "12" })).toBeNull();
    expect(linkedInventoryItemId({ destinationType: "inventory", inventoryItemId: 12 })).toBe(12);
    expect(linkedInventoryItemId({ destinationType: "inventory", destinationId: "9" })).toBe(9);
  });

  it("treats a missing classified flag as already classified", () => {
    expect(lineIsClassified(undefined)).toBe(true);
    expect(lineIsClassified(true)).toBe(true);
    expect(lineIsClassified(false)).toBe(false);
  });
});

describe("invoice classification queue", () => {
  it("keeps an upload in intake until every line is classified", () => {
    expect(invoiceClassificationComplete({ vendorConfirmed: false }, [{ classified: false }, { classified: true }])).toBe(false);
    expect(invoiceClassificationComplete({ vendorConfirmed: false }, [{ classified: true }, { classified: true }])).toBe(true);
    expect(invoiceClassificationComplete({ vendorConfirmed: false }, [])).toBe(false);
    expect(invoiceClassificationComplete({ vendorConfirmed: true }, [{ classified: false }])).toBe(true);
  });

  it("reads the intake and history queues", () => {
    expect(readInvoiceQueue({ queue: "intake" })).toBe("intake");
    expect(readInvoiceQueue({ queue: "history" })).toBe("history");
    expect(readInvoiceQueue({})).toBe("all");
  });
});
