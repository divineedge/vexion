import { afterEach, describe, expect, it } from "vitest";
import { ADMIN_APP_ORIGIN } from "./publicAccess";
import { customerPortalBusinessUrl, customerPortalHref, customerPortalLoginUrl, customerPortalLoginUrlFromBase, parseFullPortalAddress, portalHrefFromBase, publicPortalOrigin } from "./publicPortalUrl";

const previous = { ...process.env };

afterEach(() => {
  process.env = { ...previous };
});

describe("public portal URL", () => {
  it("builds an absolute login URL with scheme, host, and path", () => {
    expect(customerPortalLoginUrl("https://workspacedivine-edge-os-production.up.railway.app", "pat@example.com", 12))
      .toBe("https://workspacedivine-edge-os-production.up.railway.app/portal?email=pat%40example.com&tenant=12");
  });

  it("uses the configured public app URL", () => {
    process.env.PUBLIC_APP_URL = "https://portal.example.com/";
    delete process.env.APP_URL;
    expect(publicPortalOrigin()).toBe("https://portal.example.com");
  });

  it("uses the browser office origin instead of a relative path", () => {
    delete process.env.PUBLIC_APP_URL;
    delete process.env.APP_URL;
    delete process.env.PUBLIC_PORTAL_URL;
    delete process.env.REPLIT_DOMAINS;
    delete process.env.REPLIT_DEV_DOMAIN;
    process.env.NODE_ENV = "development";
    expect(publicPortalOrigin({
      get: (name) => name === "origin" ? "http://localhost:3000" : undefined,
    })).toBe("http://localhost:3000");
  });

  it("does not use the API host as the portal origin", () => {
    delete process.env.PUBLIC_APP_URL;
    delete process.env.APP_URL;
    delete process.env.PUBLIC_PORTAL_URL;
    delete process.env.REPLIT_DOMAINS;
    delete process.env.REPLIT_DEV_DOMAIN;
    process.env.NODE_ENV = "production";
    expect(publicPortalOrigin({
      get: (name) => name === "origin" ? "https://workspaceapi-server-production-21ea.up.railway.app" : undefined,
    })).toBe(ADMIN_APP_ORIGIN);
  });

  it("falls back to the live office origin in production", () => {
    delete process.env.PUBLIC_APP_URL;
    delete process.env.APP_URL;
    delete process.env.PUBLIC_PORTAL_URL;
    delete process.env.REPLIT_DOMAINS;
    delete process.env.REPLIT_DEV_DOMAIN;
    process.env.NODE_ENV = "production";
    expect(publicPortalOrigin()).toBe(ADMIN_APP_ORIGIN);
  });

  it("ignores a stale Replit public URL", () => {
    process.env.PUBLIC_APP_URL = "https://divine-edge--divineedgepm.replit.app";
    delete process.env.APP_URL;
    delete process.env.PUBLIC_PORTAL_URL;
    delete process.env.REPLIT_DOMAINS;
    delete process.env.REPLIT_DEV_DOMAIN;
    process.env.NODE_ENV = "production";
    expect(publicPortalOrigin()).toBe(ADMIN_APP_ORIGIN);
  });

  it("builds a full /portal business URL", () => {
    delete process.env.PUBLIC_APP_URL;
    delete process.env.APP_URL;
    delete process.env.PUBLIC_PORTAL_URL;
    delete process.env.REPLIT_DOMAINS;
    delete process.env.REPLIT_DEV_DOMAIN;
    process.env.NODE_ENV = "production";
    expect(customerPortalBusinessUrl("divine-edge"))
      .toBe("https://workspacedivine-edge-os-production.up.railway.app/portal/business/divine-edge");
    expect(customerPortalHref("/portal/profile"))
      .toBe("https://workspacedivine-edge-os-production.up.railway.app/portal/profile");
  });

  it("accepts only a full portal URL", () => {
    expect(parseFullPortalAddress("https://workspacedivine-edge-os-production.up.railway.app/portal"))
      .toBe("https://workspacedivine-edge-os-production.up.railway.app/portal");
    expect(parseFullPortalAddress("https://customers.example.com")).toBe("https://customers.example.com/portal");
    expect(parseFullPortalAddress("")).toBeNull();
    expect(parseFullPortalAddress("/portal")).toBeNull();
    expect(parseFullPortalAddress("workspacedivine-edge-os-production.up.railway.app/portal")).toBeNull();
    expect(parseFullPortalAddress("https://example.com/login")).toBeNull();
  });

  it("keeps customer query params on a custom portal base", () => {
    expect(customerPortalLoginUrlFromBase("https://customers.example.com/portal", "pat@example.com", 12))
      .toBe("https://customers.example.com/portal?email=pat%40example.com&tenant=12");
    expect(portalHrefFromBase("https://customers.example.com/portal", "/portal/profile"))
      .toBe("https://customers.example.com/portal/profile");
  });
});
