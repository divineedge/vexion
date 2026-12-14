import { asCardFeeRule, cardFeeCents, cardFeeLabel } from "@/lib/cardFee";

/** Renders nothing unless the business has turned a card fee on and set an amount. */
export function CardFeeLine({ rule, base, className }: { rule: unknown; base: number; className?: string }) {
  const active = asCardFeeRule(rule);
  if (!active) return null;
  const cents = cardFeeCents(active, Math.round(Number(base) * 100));
  if (cents <= 0) return null;
  return (
    <div className={className ?? "flex justify-between gap-4 text-sm"} data-testid="card-fee-line">
      <span>{cardFeeLabel(active)} <span className="font-normal text-muted-foreground">when paying by card</span></span>
      <span className="shrink-0" data-testid="card-fee-amount">${(cents / 100).toFixed(2)}</span>
    </div>
  );
}
