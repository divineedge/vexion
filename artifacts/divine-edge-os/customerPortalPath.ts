/** True for the customer portal, not staff routes such as /portal-inbox. */
export function isCustomerPortalPath(url: string | undefined): boolean {
  if (!url) return false;
  const pathname = url.split("?")[0] || "";
  return pathname === "/portal" || pathname.startsWith("/portal/");
}
