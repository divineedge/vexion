export type CardFeeType = "percent" | "flat";
export type CardFeeRule = { type: CardFeeType; amount: number };

type CardFeeSource = {
  stripeEnabled?: boolean | null;
  cardFeeEnabled?: boolean | null;
  cardFeeType?: string | null;
  cardFeeAmount?: number | null;
} | null | undefined;

/** Nothing is owed until cards are accepted, the business turns the fee on, and the amount is above zero. */
export function cardFeeRule(tenant: CardFeeSource): CardFeeRule | null {
  if (!tenant?.stripeEnabled || tenant.cardFeeEnabled !== true) return null;
  const amount = Number(tenant.cardFeeAmount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const type: CardFeeType = tenant.cardFeeType === "flat" ? "flat" : "percent";
  if (type === "percent" && amount > 100) return null;
  return { type, amount };
}

/** Extra cents on a card charge. Zero when the fee is off or the base is not a positive whole number of cents. */
export function cardFeeCents(rule: CardFeeRule | null, baseCents: number): number {
  if (!rule || !Number.isSafeInteger(baseCents) || baseCents <= 0) return 0;
  if (rule.type === "flat") {
    const cents = Math.round(rule.amount * 100);
    return cents > 0 ? cents : 0;
  }
  return Math.max(0, Math.round((baseCents * rule.amount) / 100));
}
