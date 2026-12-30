import { describe, expect, it } from "vitest";
import { jobIsRecurring, jobServiceIds, presentInvoice, presentJob, readPage } from "./bookkeeperLists";

describe("bookkeeper list helpers", () => {
  it("pages from 1 and caps the page size", () => {
    expect(readPage({ page: "2", limit: "500" })).toEqual({ page: 2, limit: 200, offset: 200 });
    expect(readPage({})).toEqual({ page: 1, limit: 50, offset: 0 });
  });

  it("marks a plan or recurrence as recurring and collects service ids", () => {
    expect(jobIsRecurring({ planId: 9 })).toBe(true);
    expect(jobIsRecurring({})).toBe(false);
    expect(jobServiceIds({ serviceId: 3, lineItems: [{ serviceId: 4 }, { serviceId: 3 }] })).toEqual([3, 4]);
  });

  it("hides job and invoice dollars unless amounts are included", () => {
    const job = presentJob({
      id: 1, title: "Mow", status: "completed", scheduledAt: new Date("2026-12-02T15:00:00Z"),
      completedAt: new Date("2026-12-02T16:00:00Z"), customerId: 8, serviceId: 3, totalAmount: 80,
      planId: null, invoiceId: null,
    } as any, false);
    expect(job.amount).toBeUndefined();
    expect(job.invoiced).toBe(false);
    const invoice = presentInvoice({
      id: 4, invoiceNumber: "INV-1", customerId: 8, status: "sent", total: 80, creditApplied: 0, depositApplied: 0,
      amountPaid: 0, lateFeeAmount: 5, interestAmount: 1, invoiceDate: "2026-12-03", dueDate: new Date("2026-12-10T00:00:00Z"),
      createdAt: new Date("2026-12-03T00:00:00Z"), lineItems: [{ description: "Mow", total: 80 }],
    } as any, false, "Pat");
    expect(invoice.total).toBeUndefined();
    expect(invoice.invoiceNumber).toBe("INV-1");
  });
});
