import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("chemical records on invoices", () => {
  it("shows recorded applications on the office invoice and keeps them off the public document", () => {
    const sheet = read("../src/pages/financials.tsx");
    const records = read("../src/components/documents/InvoiceChemicalRecords.tsx");
    const publicDocument = read("../src/components/documents/InvoiceDocument.tsx");
    const publicPage = read("../src/pages/invoice-public.tsx");

    expect(sheet).toContain("InvoiceChemicalRecords");
    expect(sheet).toContain("delete publicInvoice.chemicalApplications");
    expect(records).toContain("Water timer");
    expect(records).toContain("Re-entry");
    expect(records).toContain("Applied");
    expect(publicDocument).not.toContain("Water timer");
    expect(publicDocument).not.toContain("chemicalApplications");
    expect(publicPage).not.toContain("InvoiceChemicalRecords");
    expect(publicPage).not.toContain("Water timer");
  });
});
