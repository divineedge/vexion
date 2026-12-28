import { hasSoftwareFeature } from "./softwareFeatures";
import { isOwnerRole } from "./roles";
import { parseFullPortalAddress } from "./publicPortalUrl";

export const PORTAL_ADDRESS_FEATURE = "portal_address";

export async function portalAddressChangeDenial(input: {
  tenantId: number;
  userId: number;
  unlocked: unknown;
  confirmed: unknown;
  portalUrl: unknown;
}): Promise<{ status: number; error: string; code?: string } | { url: string }> {
  if (!(await isOwnerRole(input.tenantId, input.userId))) {
    return { status: 403, error: "Only the business owner can change the portal address." };
  }
  if (!(await hasSoftwareFeature(input.tenantId, PORTAL_ADDRESS_FEATURE))) {
    return {
      status: 403,
      code: "software_feature_not_included",
      error: "Changing the customer portal address is not included in this business's software plan. Upgrade the software plan to use this feature.",
    };
  }
  if (input.unlocked !== true) {
    return { status: 400, error: "Unlock the portal address before changing it." };
  }
  if (input.confirmed !== true) {
    return { status: 400, error: "Confirm the portal address change before saving." };
  }
  const url = parseFullPortalAddress(input.portalUrl);
  if (!url) {
    return { status: 400, error: "Enter a full portal URL, including https:// and the host." };
  }
  return { url };
}
