import { describe, expect, it } from "vitest";
import {
  includeInMarketing,
  isCustomerAudience,
  parseOutreachAudience,
  readOutreachAudience,
} from "./outreachAccess";

describe("campaign audience and unsubscribe choices", () => {
  it("reads active customers, past customers, and leads", () => {
    expect(parseOutreachAudience("active_customers")).toBe("active_customers");
    expect(parseOutreachAudience("Active customers")).toBe("active_customers");
    expect(parseOutreachAudience("past customer")).toBe("past_customers");
    expect(parseOutreachAudience("leads")).toBe("leads");
    expect(readOutreachAudience("unknown-group")).toBeNull();
    expect(parseOutreachAudience("unknown-group")).toBe("customers");
    expect(isCustomerAudience("active_customers")).toBe(true);
    expect(isCustomerAudience("past_customers")).toBe(true);
    expect(isCustomerAudience("leads")).toBe(false);
  });

  it("skips people who unsubscribed from texts or emails", () => {
    const optedOut = {
      receiveTexts: false, receiveEmails: false, phone: "555-0100", email: "pat@example.invalid",
      smsOptOut: true, emailOptOut: true,
    };
    expect(includeInMarketing("sms", optedOut)).toBe(false);
    expect(includeInMarketing("email", optedOut)).toBe(false);
    expect(includeInMarketing("sms", { ...optedOut, receiveTexts: true, smsOptOut: false })).toBe(true);
    expect(includeInMarketing("email", { ...optedOut, receiveEmails: true, emailOptOut: false })).toBe(true);
  });
});
