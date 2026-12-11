import { describe, expect, it } from "vitest";
import { jobIdsOnInvoice, recordedChemicalName } from "./invoiceChemicalRecords";

describe("recorded chemical names", () => {
  it("uses the product or mixture stored on the application", () => {
    expect(recordedChemicalName("Prodiamine", null)).toBe("Prodiamine");
    expect(recordedChemicalName(null, "Spring tank mix")).toBe("Spring tank mix");
    expect(recordedChemicalName("Prodiamine", "Spring tank mix")).toBe("Prodiamine (Spring tank mix)");
    expect(recordedChemicalName("  ", "")).toBe("Recorded chemical");
  });
});

describe("invoice job links", () => {
  it("keeps only real job ids from the invoice and its lines", () => {
    expect(jobIdsOnInvoice({
      jobId: 4,
      lineItems: [{ jobId: 9 }, { jobId: 4 }, { description: "Service" }, { jobId: 0 }, { jobId: "9" }],
    })).toEqual([4, 9]);
    expect(jobIdsOnInvoice({ jobId: null, lineItems: [] })).toEqual([]);
  });
});
