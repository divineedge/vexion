export const AD_PLATFORMS = ["google", "facebook"] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

export function adSourceValue(id: number): string {
  return `ad:${id}`;
}

export function parseAdSource(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^ad:(\d+)$/.exec(value.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function adSourceShapeError(value: string | null | undefined): string | null {
  if (!value || !value.trim().toLowerCase().startsWith("ad:")) return null;
  if (parseAdSource(value) == null) return "Choose an ad from the list";
  return null;
}

export function adChoiceLabel(ad: { platform: string; name: string }): string {
  const platform = ad.platform === "facebook" ? "Facebook" : "Google";
  return `${platform} ad · ${ad.name}`;
}

/** Archived ads stay on a customer who already has them, and cannot be chosen again. */
export function adAssignmentError(
  source: string | null | undefined,
  ad: { status: string } | null,
  previous?: string | null,
): string | null {
  const shape = adSourceShapeError(source);
  if (shape) return shape;
  if (parseAdSource(source) == null) return null;
  if (!ad) return "Choose an ad from this business";
  if (ad.status === "archived" && (source ?? "").trim() !== (previous ?? "").trim()) {
    return "That ad is archived. Choose an active ad.";
  }
  return null;
}

export const MAX_AD_FILE_BYTES = 10 * 1024 * 1024;

export function detectAdFile(bytes: Buffer): { contentType: "application/pdf" | "image/jpeg" } | null {
  if (bytes.length > MAX_AD_FILE_BYTES) return null;
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString("latin1") === "%PDF-") return { contentType: "application/pdf" };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { contentType: "image/jpeg" };
  return null;
}

export function adFileName(name: string, contentType: string): string {
  const base = (name.replace(/\\/g, "/").split("/").pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 160);
  const fallback = contentType === "application/pdf" ? "ad.pdf" : "ad.jpg";
  return base || fallback;
}
