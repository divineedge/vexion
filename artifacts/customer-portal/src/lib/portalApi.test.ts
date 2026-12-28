import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("portal API URL", () => {
  it("keeps same-origin paths when no API host is configured", async () => {
    vi.stubEnv("VITE_API_URL", "");
    const { portalApiUrl } = await import("./portalApi");
    expect(portalApiUrl("/api/portal/auth/login")).toBe("/api/portal/auth/login");
  });

  it("sends portal requests to the configured API host", async () => {
    vi.stubEnv("VITE_API_URL", "https://workspaceapi-server-production-21ea.up.railway.app/");
    const { portalApiUrl } = await import("./portalApi");
    expect(portalApiUrl("/api/portal/tenant-info?tenantId=1"))
      .toBe("https://workspaceapi-server-production-21ea.up.railway.app/api/portal/tenant-info?tenantId=1");
  });
});
