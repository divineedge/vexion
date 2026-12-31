import { describe, expect, it } from "vitest";
import {
  formatPhoneInput,
  formatStoredPhone,
  phoneMatchKey,
  phonesMatch,
  toSmsAddress,
} from "./index";

describe("formatStoredPhone", () => {
  it("dashes 10-digit US numbers and 11-digit numbers with a leading 1", () => {
    expect(formatStoredPhone("5551234567")).toBe("555-123-4567");
    expect(formatStoredPhone("(555) 123-4567")).toBe("555-123-4567");
    expect(formatStoredPhone("555.123.4567")).toBe("555-123-4567");
    expect(formatStoredPhone("+1 555 123 4567")).toBe("555-123-4567");
    expect(formatStoredPhone("1-555-123-4567")).toBe("555-123-4567");
    expect(formatStoredPhone("15551234567")).toBe("555-123-4567");
  });

  it("keeps an already dashed number unchanged", () => {
    expect(formatStoredPhone("555-123-4567")).toBe("555-123-4567");
  });

  it("formats a clear US number and keeps the extension", () => {
    expect(formatStoredPhone("5551234567 ext 89")).toBe("555-123-4567 x89");
    expect(formatStoredPhone("(555) 123-4567 x12")).toBe("555-123-4567 x12");
  });

  it("leaves international, short, and unclear values intact", () => {
    expect(formatStoredPhone("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(formatStoredPhone("555-0100")).toBe("555-0100");
    expect(formatStoredPhone("5550100")).toBe("5550100");
    expect(formatStoredPhone("call the office")).toBe("call the office");
    expect(formatStoredPhone("")).toBe("");
  });
});

describe("formatPhoneInput", () => {
  it("inserts dashes as a US number is typed", () => {
    expect(formatPhoneInput("5")).toBe("5");
    expect(formatPhoneInput("5551")).toBe("555-1");
    expect(formatPhoneInput("555123")).toBe("555-123");
    expect(formatPhoneInput("5551234567")).toBe("555-123-4567");
    expect(formatPhoneInput("(555) 123-4567")).toBe("555-123-4567");
  });

  it("does not rewrite letters or non-US plus numbers while typing", () => {
    expect(formatPhoneInput("5551234567 ext")).toBe("5551234567 ext");
    expect(formatPhoneInput("+44 20")).toBe("+44 20");
  });
});

describe("matching and SMS", () => {
  it("matches the same US number across stored and provider formats", () => {
    expect(phoneMatchKey("+15551234567")).toBe("5551234567");
    expect(phonesMatch("555-123-4567", "+15551234567")).toBe(true);
    expect(phonesMatch("555-123-4567", "5551234567")).toBe(true);
    expect(phonesMatch("555-0100", "5550100")).toBe(true);
    expect(phonesMatch("555-123-4567", "555-123-9999")).toBe(false);
  });

  it("sends dashed US numbers as E.164", () => {
    expect(toSmsAddress("555-123-4567")).toBe("+15551234567");
    expect(toSmsAddress("+15551234567")).toBe("+15551234567");
    expect(toSmsAddress("+44 20 7946 0958")).toBe("+44 20 7946 0958");
  });
});
