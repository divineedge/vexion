import { describe, expect, it } from "vitest";
import { wantsPagedInvoiceIntake } from "./invoiceIntakeAi";

describe("invoice intake paging", () => {
  it("uses the paged bookkeeper list when page or limit is present", () => {
    expect(wantsPagedInvoiceIntake({ page: 1, limit: 50 })).toBe(true);
    expect(wantsPagedInvoiceIntake({ limit: 10 })).toBe(true);
    expect(wantsPagedInvoiceIntake({ invoiceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })).toBe(false);
    expect(wantsPagedInvoiceIntake(undefined)).toBe(false);
    expect(wantsPagedInvoiceIntake({})).toBe(false);
  });
});
