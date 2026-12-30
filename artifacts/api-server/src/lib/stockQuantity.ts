/** Inventory amounts may be fractional, including pounds and partial pounds. */
export function roundStockAmount(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** A stored or entered quantity of 0 or more. Blank and negative values are rejected. */
export function parseStockAmount(value: unknown): number | null {
  if (typeof value === "string" && value.trim() === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return roundStockAmount(amount);
}

/** A non-zero stock change. Positive adds stock and negative removes it. */
export function parseStockDelta(value: unknown): number | null {
  if (typeof value === "string" && value.trim() === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount === 0) return null;
  const rounded = roundStockAmount(amount);
  return rounded === 0 ? null : rounded;
}
