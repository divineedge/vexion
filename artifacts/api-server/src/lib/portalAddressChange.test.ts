import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isOwnerRole: vi.fn(),
  hasSoftwareFeature: vi.fn(),
}));

vi.mock("./roles", () => ({ isOwnerRole: mocks.isOwnerRole }));
vi.mock("./softwareFeatures", () => ({ hasSoftwareFeature: mocks.hasSoftwareFeature }));

import { portalAddressChangeDenial } from "./portalAddressChange";

describe("portal address change gate", () => {
  beforeEach(() => {
    mocks.isOwnerRole.mockReset();
    mocks.hasSoftwareFeature.mockReset();
  });

  it("lets the owner save a full URL after unlock and confirm", async () => {
    mocks.isOwnerRole.mockResolvedValue(true);
    mocks.hasSoftwareFeature.mockResolvedValue(true);
    await expect(portalAddressChangeDenial({
      tenantId: 1, userId: 2, unlocked: true, confirmed: true,
      portalUrl: "https://workspacedivine-edge-os-production.up.railway.app/portal",
    })).resolves.toEqual({ url: "https://workspacedivine-edge-os-production.up.railway.app/portal" });
  });

  it("refuses a non-owner", async () => {
    mocks.isOwnerRole.mockResolvedValue(false);
    mocks.hasSoftwareFeature.mockResolvedValue(true);
    await expect(portalAddressChangeDenial({
      tenantId: 1, userId: 3, unlocked: true, confirmed: true,
      portalUrl: "https://workspacedivine-edge-os-production.up.railway.app/portal",
    })).resolves.toMatchObject({ status: 403, error: "Only the business owner can change the portal address." });
  });

  it("asks a plan without the feature to upgrade", async () => {
    mocks.isOwnerRole.mockResolvedValue(true);
    mocks.hasSoftwareFeature.mockResolvedValue(false);
    await expect(portalAddressChangeDenial({
      tenantId: 1, userId: 2, unlocked: true, confirmed: true,
      portalUrl: "https://workspacedivine-edge-os-production.up.railway.app/portal",
    })).resolves.toMatchObject({
      status: 403,
      code: "software_feature_not_included",
    });
  });

  it("rejects a blank or partial address", async () => {
    mocks.isOwnerRole.mockResolvedValue(true);
    mocks.hasSoftwareFeature.mockResolvedValue(true);
    await expect(portalAddressChangeDenial({
      tenantId: 1, userId: 2, unlocked: true, confirmed: true, portalUrl: "",
    })).resolves.toMatchObject({ status: 400 });
    await expect(portalAddressChangeDenial({
      tenantId: 1, userId: 2, unlocked: true, confirmed: true, portalUrl: "/portal",
    })).resolves.toMatchObject({ status: 400 });
  });
});
