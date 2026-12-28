/** API origin for portal requests. Empty keeps same-origin /api for local Replit routing. */
export function portalApiUrl(path: string): string {
  const base = String(import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${base}${normalized}`;
}
