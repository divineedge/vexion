import { ADMIN_APP_ORIGIN } from "./publicAccess";

const API_HOST_MARKERS = ["workspaceapi-server-production", "api-server-production"];

function stripTrailingSlash(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function asOrigin(value: string | undefined | null): string | null {
  if (!value?.trim()) return null;
  const raw = stripTrailingSlash(value);
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isApiOnlyOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return API_HOST_MARKERS.some((marker) => host.includes(marker));
  } catch {
    return false;
  }
}

function requestHeaderOrigin(req?: { get(name: string): string | undefined }): string | null {
  if (!req) return null;
  const origin = asOrigin(req.get("origin"));
  if (origin && !isApiOnlyOrigin(origin)) return origin;
  const referer = req.get("referer");
  if (referer) {
    try {
      const fromReferer = asOrigin(new URL(referer).origin);
      if (fromReferer && !isApiOnlyOrigin(fromReferer)) return fromReferer;
    } catch {
      // Ignore a malformed Referer and keep looking.
    }
  }
  return null;
}

/**
 * Public website origin that serves the customer portal.
 * Prefer a configured public URL, then the live office origin. Never return
 * a relative path, the API host, or a stale Replit preview domain.
 */
export function publicPortalOrigin(req?: { get(name: string): string | undefined }): string {
  const configured = asOrigin(process.env.PUBLIC_APP_URL || process.env.APP_URL || process.env.PUBLIC_PORTAL_URL);
  if (configured && !isApiOnlyOrigin(configured)) return configured;

  const fromBrowser = requestHeaderOrigin(req);
  if (fromBrowser) return fromBrowser;

  const replit = process.env.REPLIT_DOMAINS?.split(",")[0]?.trim() || process.env.REPLIT_DEV_DOMAIN?.trim();
  const fromReplit = asOrigin(replit);
  if (fromReplit) return fromReplit;

  if (process.env.NODE_ENV === "production") return ADMIN_APP_ORIGIN;

  return "http://localhost:3000";
}

export function customerPortalLoginUrl(
  origin: string,
  email: string | null | undefined,
  tenantId: number,
): string {
  const url = new URL("/portal", `${stripTrailingSlash(origin)}/`);
  if (email) url.searchParams.set("email", email);
  url.searchParams.set("tenant", String(tenantId));
  return url.toString();
}
