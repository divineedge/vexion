import { describe, expect, it } from "vitest";
import { isCustomerPortalPath } from "../customerPortalPath";

describe("customer portal path", () => {
  it("matches the customer portal and its nested pages", () => {
    expect(isCustomerPortalPath("/portal")).toBe(true);
    expect(isCustomerPortalPath("/portal?email=pat%40example.com&tenant=1")).toBe(true);
    expect(isCustomerPortalPath("/portal/")).toBe(true);
    expect(isCustomerPortalPath("/portal/home")).toBe(true);
    expect(isCustomerPortalPath("/portal/business/divine-edge")).toBe(true);
  });

  it("leaves staff routes on the office app", () => {
    expect(isCustomerPortalPath("/login")).toBe(false);
    expect(isCustomerPortalPath("/portal-inbox")).toBe(false);
    expect(isCustomerPortalPath("/portal-inbox/12")).toBe(false);
    expect(isCustomerPortalPath("/customers/1")).toBe(false);
  });
});
