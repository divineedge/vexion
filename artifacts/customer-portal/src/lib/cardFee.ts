export type CardFeeRule = { type: "percent" | "flat"; amount: number; fee?: number };

export function asCardFeeRule(value: unknown): CardFeeRule | null {
  if (!value || typeof value !== "object") return null;
  const rule = value as { type?: unknown; amount?: unknown; fee?: unknown };
  if (rule.type !== "percent" && rule.type !== "flat") return null;
  const amount = Number(rule.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (rule.type === "percent" && amount > 100) return null;
  const fee = Number(rule.fee);
  return { type: rule.type, amount, fee: Number.isFinite(fee) ? fee : undefined };
}

export function cardFeeCents(rule: CardFeeRule | null, baseCents: number): number {
  if (!rule || !Number.isSafeInteger(baseCents) || baseCents <= 0) return 0;
  if (rule.type === "flat") {
    const cents = Math.round(rule.amount * 100);
    return cents > 0 ? cents : 0;
  }
  return Math.max(0, Math.round((baseCents * rule.amount) / 100));
}

export function cardFeeLabel(rule: CardFeeRule): string {
  if (rule.type === "flat") return "Card fee";
  const amount = Number.isInteger(rule.amount) ? String(rule.amount) : String(Math.round(rule.amount * 100) / 100);
  return `Card fee (${amount}%)`;
}
