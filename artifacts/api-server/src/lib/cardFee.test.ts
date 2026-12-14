import { describe, expect, it } from "vitest";
import { cardFeeCents, cardFeeRule } from "./cardFee";

const on = { stripeEnabled: true, cardFeeEnabled: true, cardFeeType: "percent" as const, cardFeeAmount: 3 };

describe("card fee", () => {
  it("stays off until the business accepts cards, turns the fee on, and sets an amount", () => {
    expect(cardFeeRule(null)).toBeNull();
    expect(cardFeeRule({ ...on, stripeEnabled: false })).toBeNull();
    expect(cardFeeRule({ ...on, cardFeeEnabled: false })).toBeNull();
    expect(cardFeeRule({ ...on, cardFeeAmount: 0 })).toBeNull();
    expect(cardFeeRule({ ...on, cardFeeAmount: -1 })).toBeNull();
    expect(cardFeeRule({ ...on, cardFeeType: "percent", cardFeeAmount: 101 })).toBeNull();
    expect(cardFeeRule(on)).toEqual({ type: "percent", amount: 3 });
    expect(cardFeeRule({ ...on, cardFeeType: "flat", cardFeeAmount: 2.5 })).toEqual({ type: "flat", amount: 2.5 });
  });

  it("adds a percent of the card amount or a flat amount, and nothing on a zero balance", () => {
    expect(cardFeeCents(cardFeeRule(on), 10000)).toBe(300);
    expect(cardFeeCents(cardFeeRule({ ...on, cardFeeType: "flat", cardFeeAmount: 1.5 }), 10000)).toBe(150);
    expect(cardFeeCents(cardFeeRule(on), 0)).toBe(0);
    expect(cardFeeCents(null, 10000)).toBe(0);
  });
});
