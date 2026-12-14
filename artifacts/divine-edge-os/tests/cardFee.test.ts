import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asCardFeeRule, cardFeeCents, cardFeeLabel, cardFeeRule } from "../src/lib/cardFee";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const on = { stripeEnabled: true, cardFeeEnabled: true, cardFeeType: "percent" as const, cardFeeAmount: 3 };

describe("card fee on invoices and estimates", () => {
  it("stays off until cards are accepted, the fee is on, and the amount is above zero", () => {
    expect(cardFeeRule({ ...on, stripeEnabled: false })).toBeNull();
    expect(cardFeeRule({ ...on, cardFeeEnabled: false })).toBeNull();
    expect(cardFeeRule({ ...on, cardFeeAmount: 0 })).toBeNull();
    expect(asCardFeeRule(null)).toBeNull();
    expect(asCardFeeRule({ type: "percent", amount: 0 })).toBeNull();
    expect(cardFeeRule(on)).toEqual({ type: "percent", amount: 3 });
    expect(cardFeeCents(cardFeeRule(on), 10000)).toBe(300);
    expect(cardFeeLabel({ type: "percent", amount: 3 })).toBe("Card fee (3%)");
    expect(cardFeeRule({ ...on, cardFeeType: "flat", cardFeeAmount: 2.5 })).toEqual({ type: "flat", amount: 2.5 });
    expect(cardFeeCents(cardFeeRule({ ...on, cardFeeType: "flat", cardFeeAmount: 2.5 }), 4000)).toBe(250);
    expect(cardFeeLabel({ type: "flat", amount: 2.5 })).toBe("Card fee");
    expect(read("../src/components/documents/CardFeeLine.tsx")).toContain("if (!active) return null");
  });

  it("puts percent or flat controls next to credit-card acceptance and on both documents", () => {
    const settings = read("../src/pages/settings.tsx");
    const payments = settings.slice(settings.indexOf('data-testid="credit-card-acceptance"'), settings.indexOf("Accounting"));
    expect(payments).toContain("Accept credit cards and ACH");
    expect(payments).toContain("<CardFeeSettings");

    const feeSettings = read("../src/components/settings/CardFeeSettings.tsx");
    expect(feeSettings).toContain("Percent (%)");
    expect(feeSettings).toContain("Flat ($)");

    for (const path of [
      "../src/components/documents/InvoiceDocument.tsx",
      "../src/components/documents/EstimateDocument.tsx",
      "../src/pages/estimate-public.tsx",
    ]) {
      expect(read(path)).toContain("<CardFeeLine");
    }
    expect(read("../src/lib/printUtils.ts")).toContain("cardFeePrintRow");
    expect(read("../src/components/documents/InvoiceDocument.tsx")).toContain("inv.status !== 'paid' && inv.status !== 'cancelled'");
  });
});
