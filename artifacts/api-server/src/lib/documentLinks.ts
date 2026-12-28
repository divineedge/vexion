import { db, tenantsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { publicAppUrl } from "./publicSite";
import { customerPortalHref, portalHrefFromBase } from "./publicPortalUrl";
import { tenantPortalBase } from "./tenantPortalUrl";

export function documentLink(kind: "invoice" | "estimate", token: string, destination: string | null | undefined, portalBase?: string) {
  const encoded = encodeURIComponent(token);
  if (destination === "portal") {
    const path = `/portal/share/${kind}/${encoded}`;
    return portalBase ? portalHrefFromBase(portalBase, path) : customerPortalHref(path);
  }
  return `${publicAppUrl}/${kind}/${encoded}`;
}
export async function companyDocumentLink(tenantId: number, kind: "invoice" | "estimate", token: string) {
  const [company] = await db.select({ destination: tenantsTable.documentLinkDestination }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  if (!company) throw new Error("Document company not found");
  const portalBase = company.destination === "portal" ? await tenantPortalBase(tenantId) : undefined;
  return documentLink(kind, token, company.destination, portalBase);
}
