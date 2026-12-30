import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const estimate = readFileSync(new URL("../src/pages/estimate-public.tsx", import.meta.url), "utf8");
const consent = readFileSync(new URL("../src/components/payments/AutopayConsent.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");
const customer = readFileSync(new URL("../src/pages/customer-detail.tsx", import.meta.url), "utf8");
const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");
const processors = readFileSync(new URL("../src/components/billing/PaymentProcessorSettings.tsx", import.meta.url), "utf8");
const agreement = readFileSync(new URL("../src/components/billing/AutopayAgreementEditor.tsx", import.meta.url), "utf8");

describe("autopay office screens", () => {
  it("requires the authorization checkbox before autopay or prepay", () => {
    expect(consent).toContain("checkbox-autopay-authorization");
    expect(estimate).toContain("AutopayConsent");
    expect(estimate).toContain("button-choose-autopay");
    expect(estimate).toContain("disabled={!autopayChecked");
  });

  it("shows Helcim, Square, bank discount, and owner-only custom processor settings", () => {
    expect(settings).toContain("PaymentProcessorSettings");
    expect(processors).toContain("switch-helcim");
    expect(processors).toContain("switch-square");
    expect(processors).toContain("checkbox-custom-risk");
    expect(processors).toContain("select-bank-discount-type");
  });

  it("shows autopay fields on the customer profile", () => {
    expect(customer).toContain("Autopay on file");
    expect(customer).toContain("Autopay consent date");
  });

  it("lets each company edit, preview, and reset the autopay authorization", () => {
    expect(settings).toContain("AutopayAgreementEditor");
    expect(agreement).toContain("textarea-autopay-agreement");
    expect(agreement).toContain("button-preview-autopay-agreement");
    expect(agreement).toContain("button-reset-autopay-agreement");
    expect(agreement).toContain("{{plan}}");
    expect(agreement).toContain("{{bankDiscount}}");
  });

  it("shows autopay API examples next to the bot address", () => {
    expect(examples).toContain("ai-employee-autopay-examples");
    expect(examples).toContain('{"area":"customers","mode":"view","recordId":1}');
  });
});
