import { describe, expect, it } from "vitest";
import { absolutePortalLink } from "../src/lib/portalLink";

describe("absolute portal link", () => {
  it("keeps a full website URL", () => {
    expect(absolutePortalLink(
      "https://workspacedivine-edge-os-production.up.railway.app/portal?email=pat%40example.com&tenant=12",
      "http://localhost:3000",
    )).toBe("https://workspacedivine-edge-os-production.up.railway.app/portal?email=pat%40example.com&tenant=12");
  });

  it("adds scheme and host to a relative portal path", () => {
    expect(absolutePortalLink("/portal?email=pat%40example.com&tenant=12", "http://localhost:3000"))
      .toBe("http://localhost:3000/portal?email=pat%40example.com&tenant=12");
  });

  it("rewrites a stale Replit portal host to the current office origin", () => {
    expect(absolutePortalLink(
      "https://divine-edge--divineedgepm.replit.app/portal/business/divine-edge",
      "https://workspacedivine-edge-os-production.up.railway.app",
    )).toBe("https://workspacedivine-edge-os-production.up.railway.app/portal/business/divine-edge");
  });
});
