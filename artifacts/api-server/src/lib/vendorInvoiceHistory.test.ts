import { describe, expect, it } from "vitest";
import { duplicateFingerprint, sameInvoiceDuplicate } from "./vendorInvoiceHistory";

describe("vendor invoice duplicates", () => {
  it("matches vendor, invoice number, and amount", () => {
    expect(sameInvoiceDuplicate(
      { vendorId: 4, vendorName: "Acme Fuel", invoiceNumber: "A-14", totalAmount: 362 },
      { vendorId: 4, vendorName: "Acme Fuel Inc", invoiceNumber: "a-14", totalAmount: 362.00 },
    )).toBe(true);
  });

  it("does not match a different amount or invoice number", () => {
    expect(sameInvoiceDuplicate(
      { vendorId: 4, vendorName: "Acme Fuel", invoiceNumber: "A-14", totalAmount: 362 },
      { vendorId: 4, vendorName: "Acme Fuel", invoiceNumber: "A-14", totalAmount: 100 },
    )).toBe(false);
    expect(sameInvoiceDuplicate(
      { vendorId: 4, vendorName: "Acme Fuel", invoiceNumber: "A-14", totalAmount: 362 },
      { vendorId: 4, vendorName: "Acme Fuel", invoiceNumber: "B-20", totalAmount: 362 },
    )).toBe(false);
  });

  it("uses the typed vendor name when no vendor id is stored yet", () => {
    expect(duplicateFingerprint({ vendorId: null, vendorName: "Great Basin Turf", invoiceNumber: "480584", totalAmount: 40 })).toContain("great basin turf");
    expect(sameInvoiceDuplicate(
      { vendorId: null, vendorName: "Great Basin Turf", invoiceNumber: "480584", totalAmount: 40 },
      { vendorId: null, vendorName: "Great Basin Turf LLC", invoiceNumber: "480584", totalAmount: 40 },
    )).toBe(true);
  });
});
