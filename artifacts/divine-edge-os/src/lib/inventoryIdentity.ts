export const MATERIAL_PRESETS = ["PVC", "Poly", "Brass", "Galvanized", "Drip", "Other"] as const;
export const SCHEDULE_PRESETS = ["Sch 40", "Sch 80", "Class 200", "Class 315"] as const;

export function inventoryIdentityBits(item: {
  sizeName?: string | null;
  material?: string | null;
  scheduleRating?: string | null;
}): string[] {
  return [item.sizeName, item.material, item.scheduleRating]
    .map(value => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean);
}

export function inventoryIdentityLabel(item: {
  sizeName?: string | null;
  material?: string | null;
  scheduleRating?: string | null;
}): string {
  return inventoryIdentityBits(item).join(" · ");
}

export function inventoryChoiceLabel(item: {
  name: string;
  sku?: string | null;
  sizeName?: string | null;
  material?: string | null;
  scheduleRating?: string | null;
}): string {
  const identity = inventoryIdentityLabel(item);
  const sku = item.sku?.trim();
  return [item.name, identity, sku ? `SKU ${sku}` : ""].filter(Boolean).join(" · ");
}
