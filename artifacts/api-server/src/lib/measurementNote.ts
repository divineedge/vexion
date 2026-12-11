/** Shown on the invoice and in the portal. It never includes map coordinates. */
export const MEASUREMENT_NOTE_TEXT =
  "View what we measured. Sign in to your customer portal to open the same outline the office uses. If it looks too small or too large, tell us and we will adjust the dots.";

export type MeasuredPropertyRef = { id: number; address: string };

export type MeasurementNote = {
  text: string;
  properties: Array<MeasuredPropertyRef & { href: string }>;
};

/** Customer-visible zones. Suggested geocoder outlines are not a measurement. */
export function usableMeasuredZones(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(zone => {
    if (!zone || typeof zone !== "object") return false;
    const candidate = zone as { id?: unknown; label?: unknown; enabled?: unknown; vertices?: unknown };
    if (candidate.id === "boundary" || candidate.label === "Suggested Boundary") return false;
    if (candidate.enabled === false) return false;
    return Array.isArray(candidate.vertices) && candidate.vertices.length >= 2;
  });
}

export function measurementNote(properties: MeasuredPropertyRef[], slug?: string | null): MeasurementNote | null {
  if (!properties.length) return null;
  const company = slug ? `&tenant=${encodeURIComponent(slug)}` : "";
  return {
    text: MEASUREMENT_NOTE_TEXT,
    properties: properties.map(property => ({
      id: property.id,
      address: property.address,
      href: `/portal/properties/${property.id}?measurement=1${company}`,
    })),
  };
}

export function parseMeasurementSizeOpinion(message: string): "too_small" | "too_large" | null {
  if (message.includes("too small")) return "too_small";
  if (message.includes("too large")) return "too_large";
  return null;
}
