import { describe, expect, it } from "vitest";
import { addDays, invoiceTermsView, matchesDueFilter, parseTermsDays, resolveVendorTerms } from "./vendorInvoiceTerms";

describe("vendor invoice terms", () => {
  it("reads Net 30 and derives a due date from the invoice date", () => {
    expect(parseTermsDays("Net 30")).toBe(30);
    expect(parseTermsDays("due on receipt")).toBe(0);
    expect(addDays("2026-12-01", 30)).toBe("2026-12-31");
    const resolved = resolveVendorTerms({ terms: "Net 30", invoiceDate: "2026-12-01" });
    expect(resolved.dueDate).toBe("2026-12-31");
    expect(resolved.terms).toBe("Net 30");
  });

  it("keeps an explicit due date and flags unpaid overdue bills", () => {
    const resolved = resolveVendorTerms({ terms: "Net 30", dueDate: "2026-12-15", invoiceDate: "2026-12-01", dueDateProvided: true });
    expect(resolved.dueDate).toBe("2026-12-15");
    const view = invoiceTermsView({ terms: "Net 30", invoiceDate: "2026-11-01", paymentStatus: "unpaid" }, "2026-12-30");
    expect(view.dueDate).toBe("2026-12-01");
    expect(view.overdue).toBe(true);
    expect(invoiceTermsView({ terms: "Net 30", dueDate: "2026-12-01", paymentStatus: "paid" }, "2026-12-30").overdue).toBe(false);
    expect(matchesDueFilter(view, { overdue: true })).toBe(true);
    expect(matchesDueFilter(view, { dueFrom: "2026-12-15" })).toBe(false);
  });
});
