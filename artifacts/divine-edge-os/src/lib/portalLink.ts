/** Turn a portal path or absolute URL into a full website address for copying. */
export function absolutePortalLink(url: string, pageOrigin = typeof window !== "undefined" ? window.location.origin : ""): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const configured = (import.meta.env.VITE_PUBLIC_APP_URL || "").replace(/\/$/, "");
  const origin = (configured || pageOrigin).replace(/\/$/, "");
  if (!origin) return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return new URL(trimmed.startsWith("/") ? trimmed : `/${trimmed}`, `${origin}/`).href;
}
