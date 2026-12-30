import { describe, expect, it } from "vitest";
import { isAutomatedViewer, isSafeHttpUrl, shouldWrapUrl } from "./customerViewTracking";

describe("customer view tracking filters", () => {
  it("treats scanners, empty agents, and prefetch as automated", () => {
    expect(isAutomatedViewer({ method: "GET", headers: { "user-agent": "Mozilla/5.0" } })).toBe(false);
    expect(isAutomatedViewer({ method: "GET", headers: {} })).toBe(true);
    expect(isAutomatedViewer({ method: "HEAD", headers: { "user-agent": "Mozilla/5.0" } })).toBe(true);
    expect(isAutomatedViewer({ method: "GET", headers: { "user-agent": "Googlebot/2.1" } })).toBe(true);
    expect(isAutomatedViewer({ method: "GET", headers: { "user-agent": "Mozilla/5.0", purpose: "prefetch" } })).toBe(true);
  });

  it("wraps ordinary http links and leaves preference links alone", () => {
    expect(shouldWrapUrl("https://example.com/invoice/abc")).toBe(true);
    expect(shouldWrapUrl("https://example.com/api/public/campaign-preferences/tok?action=unsubscribe")).toBe(false);
    expect(shouldWrapUrl("https://example.com/api/public/outreach-preferences/tok")).toBe(false);
    expect(shouldWrapUrl("https://example.com/api/public/l/abcd")).toBe(false);
    expect(shouldWrapUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("https://example.com/invoice/abc")).toBe(true);
    expect(isSafeHttpUrl("ftp://example.com/file")).toBe(false);
  });
});
