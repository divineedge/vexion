import { ADMIN_APP_ORIGIN } from "./publicAccess";
import { publicAppUrl } from "./publicSite";

const API_HOST_MARKERS = ["workspaceapi-server-production", "api-server-production"];
const STALE_PUBLIC_HOSTS = new Set([
  new URL(publicAppUrl).hostname.toLowerCase(),
  "divine-edge--divineedgepm.replit.app",
]);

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

function hostnameOf(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isApiOnlyOrigin(origin: string): boolean {
  const host = hostnameOf(origin);
  return !!host && API_HOST_MARKERS.some((marker) => host.includes(marker));
}

function isStalePublicOrigin(origin: string): boolean {
  const host = hostnameOf(origin);
  return !!host && (STALE_PUBLIC_HOSTS.has(host) || host.endsWith(".replit.app") || host.endsWith(".replit.dev"));
}

function usablePortalOrigin(origin: string | null): string | null {
  if (!origin || isApiOnlyOrigin(origin) || isStalePublicOrigin(origin)) return null;
  return origin;
}

function requestHeaderOrigin(req?: { get(name: string): string | undefined }): string | null {
  if (!req) return null;
  const origin = usablePortalOrigin(asOrigin(req.get("origin")));
  if (origin) return origin;
  const referer = req.get("referer");
  if (referer) {
    try {
      const fromReferer = usablePortalOrigin(asOrigin(new URL(referer).origin));
      if (fromReferer) return fromReferer;
    } catch {
      // Ignore a malformed Referer and keep looking.
    }
  }
  return null;
}

/**
 * Public website origin that serves the customer portal.
 * Prefer a configured public URL, then the live office origin. Never return
 * a relative path, the API host, the staff site without /portal, or a stale
 * Replit preview domain.
 */
export function publicPortalOrigin(req?: { get(name: string): string | undefined }): string {
  const configured = usablePortalOrigin(asOrigin(process.env.PUBLIC_APP_URL || process.env.APP_URL || process.env.PUBLIC_PORTAL_URL));
  if (configured) return configured;

  const fromBrowser = requestHeaderOrigin(req);
  if (fromBrowser) return fromBrowser;

  const replit = process.env.REPLIT_DOMAINS?.split(",")[0]?.trim() || process.env.REPLIT_DEV_DOMAIN?.trim();
  const fromReplit = usablePortalOrigin(asOrigin(replit));
  if (fromReplit) return fromReplit;

  if (process.env.NODE_ENV === "production") return ADMIN_APP_ORIGIN;

  return "http://localhost:3000";
}

/** Full customer portal URL, always including scheme, host, and /portal. */
export function customerPortalHref(
  path = "/portal",
  req?: { get(name: string): string | undefined },
): string {
  const origin = publicPortalOrigin(req);
  const trimmed = path.trim() || "/portal";
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const portalPath = normalized === "/portal" || normalized.startsWith("/portal/") || normalized.startsWith("/portal?")
    ? normalized
    : `/portal${normalized === "/" ? "" : normalized}`;
  return new URL(portalPath, `${stripTrailingSlash(origin)}/`).toString();
}

export function customerPortalBusinessUrl(
  slug: string,
  req?: { get(name: string): string | undefined },
): string {
  return customerPortalHref(`/portal/business/${encodeURIComponent(slug)}`, req);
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

/** Accept only a full http(s) URL. Blank, relative, and host-only values are rejected. */
export function parseFullPortalAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || url.username || url.password) return null;
    if (!trimmed.includes("://")) return null;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/") url.pathname = "/portal";
    else if (path !== "/portal" && !path.startsWith("/portal/")) return null;
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function portalBaseUrl(
  stored: string | null | undefined,
  req?: { get(name: string): string | undefined },
): string {
  return parseFullPortalAddress(stored) ?? customerPortalHref("/portal", req);
}

export function portalHrefFromBase(base: string, path: string): string {
  const parsedBase = new URL(parseFullPortalAddress(base) ?? customerPortalHref("/portal"));
  const trimmed = path.trim() || "/portal";
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const portalPath = normalized === "/portal" || normalized.startsWith("/portal/") || normalized.startsWith("/portal?")
    ? normalized
    : `/portal${normalized === "/" ? "" : normalized}`;
  const suffix = portalPath === "/portal" ? "" : portalPath.replace(/^\/portal/, "");
  const joined = `${parsedBase.origin}${parsedBase.pathname.replace(/\/+$/, "")}${suffix}`;
  const url = new URL(joined);
  const queryIndex = portalPath.indexOf("?");
  if (queryIndex >= 0) url.search = portalPath.slice(queryIndex);
  return url.toString().replace(/\/+$/, "") || url.toString();
}

export function customerPortalLoginUrlFromBase(
  base: string,
  email: string | null | undefined,
  tenantId: number,
): string {
  const url = new URL(portalHrefFromBase(base, "/portal"));
  if (email) url.searchParams.set("email", email);
  url.searchParams.set("tenant", String(tenantId));
  return url.toString();
}
