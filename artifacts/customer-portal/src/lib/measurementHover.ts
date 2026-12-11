export type CustomerHoverShare = "sqft" | "linear" | "both";

/** Missing or unknown values share both units, which is what existing businesses already show. */
export function customerHoverShare(value: unknown): CustomerHoverShare {
  return value === "sqft" || value === "linear" ? value : "both";
}

function sqft(value: number | null | undefined) {
  return `${Math.round(value ?? 0).toLocaleString()} sq ft`;
}

function linearFt(value: number | null | undefined) {
  return `${Math.round(value ?? 0).toLocaleString()} linear ft`;
}

/**
 * Size shown when a signed-in customer hovers a measured area.
 * The business chooses which units to share. A unit is shown only when that
 * area was measured that way and the business left it on.
 */
export function customerHoverText(
  zone: { mode?: string | null; areaSqft?: number | null; lengthFt?: number | null },
  share: CustomerHoverShare,
): string | null {
  const measuredArea = zone.mode !== "linear";
  const measuredLinear = zone.mode === "linear" || zone.mode === "both";
  const shareArea = share === "sqft" || share === "both";
  const shareLinear = share === "linear" || share === "both";
  const parts: string[] = [];
  if (measuredArea && shareArea) parts.push(sqft(zone.areaSqft));
  if (measuredLinear && shareLinear) parts.push(linearFt(zone.lengthFt));
  return parts.length ? parts.join(" · ") : null;
}
