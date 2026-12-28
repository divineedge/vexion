import { db, tenantsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { customerPortalHref, portalBaseUrl, portalHrefFromBase } from "./publicPortalUrl";

export async function tenantPortalBase(
  tenantId: number,
  req?: { get(name: string): string | undefined },
): Promise<string> {
  const [tenant] = await db.select({ portalUrl: tenantsTable.portalUrl }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  return portalBaseUrl(tenant?.portalUrl, req);
}

export async function tenantPortalHref(
  tenantId: number,
  path: string,
  req?: { get(name: string): string | undefined },
): Promise<string> {
  return portalHrefFromBase(await tenantPortalBase(tenantId, req), path);
}

export function displayedPortalAddress(
  tenant: { portalUrl?: string | null; slug?: string | null },
  req?: { get(name: string): string | undefined },
): string | null {
  if (tenant.portalUrl) return portalBaseUrl(tenant.portalUrl, req);
  if (tenant.slug) return customerPortalHref(`/portal/business/${encodeURIComponent(tenant.slug)}`, req);
  return customerPortalHref("/portal", req);
}
