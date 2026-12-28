const STALE_PORTAL_HOSTS = ["divine-edge--divineedgepm.replit.app"];

function isStalePortalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return STALE_PORTAL_HOSTS.includes(host) || host.endsWith(".replit.app") || host.endsWith(".replit.dev");
}

function portalOrigin(pageOrigin: string): string {
  const configured = (import.meta.env.VITE_PUBLIC_APP_URL || "").replace(/\/$/, "");
  return (configured || pageOrigin).replace(/\/$/, "");
}

/** Turn a portal path or absolute URL into a full website address for copying. */
export function absolutePortalLink(url: string, pageOrigin = typeof window !== "undefined" ? window.location.origin : ""): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  const origin = portalOrigin(pageOrigin);
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (origin && isStalePortalHost(parsed.hostname)) {
        return new URL(`${parsed.pathname}${parsed.search}${parsed.hash}`, `${origin}/`).href;
      }
    } catch {
      return trimmed;
    }
    return trimmed;
  }
  if (!origin) return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return new URL(trimmed.startsWith("/") ? trimmed : `/${trimmed}`, `${origin}/`).href;
}
