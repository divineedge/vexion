import { describe, expect, it } from "vitest";
import { applyFeeToLines, methodForSend, normalizeMethodOptions, preferenceError, preferencePatch } from "./customerMethods";
import { decideOutreachSend } from "./outreachAccess";

describe("delivery fees", () => {
  const options = normalizeMethodOptions({
    deliveryMethods: [
      { id: "email", label: "Email", enabled: true, feeKind: "percent", feeAmount: 10, channel: "email" },
      { id: "mail", label: "Printed mail", enabled: true, feeKind: "flat", feeAmount: 3, channel: "mail" },
    ],
    contactMethods: [{ id: "phone", label: "Phone call", enabled: true }],
  });

  it("adds a percentage when email is used and a flat amount when mail is used", () => {
    const lines = [{ description: "Mowing", quantity: 2, unitPrice: 40, total: 80 }];
    const email = methodForSend(options, "email", null, "email").method;
    expect(applyFeeToLines(lines, email).fee).toBe(8);
    const mail = methodForSend(options, "mail", null, "email").method;
    expect(applyFeeToLines(lines, mail).fee).toBe(3);
  });

  it("replaces an earlier fee instead of stacking one", () => {
    const once = applyFeeToLines([{ description: "Mowing", qty: 1, unitPrice: 50 }], methodForSend(options, "email", "email", null).method);
    const again = applyFeeToLines(once.lines, methodForSend(options, "mail", "mail", null).method);
    expect(again.lines.filter(line => line.deliveryFee === true)).toHaveLength(1);
    expect(again.fee).toBe(3);
  });

  it("rejects a disabled preference", () => {
    const message = preferenceError(options, preferencePatch({ preferredContactMethod: "missing" }));
    expect(message).toBe("Choose an enabled contact method");
  });
});

describe("who can send", () => {
  it("blocks technicians and keeps schedule notices for a manager", () => {
    expect(decideOutreachSend("technician", "marketing").ok).toBe(false);
    expect(decideOutreachSend("technician", "schedule_change").ok).toBe(false);
    expect(decideOutreachSend("crew_manager", "schedule_change").ok).toBe(true);
    expect(decideOutreachSend("crew_manager", "marketing").ok).toBe(true);
    expect(decideOutreachSend("department_manager", "marketing").ok).toBe(true);
    expect(decideOutreachSend("office_manager", "marketing").ok).toBe(true);
    expect(decideOutreachSend("employee", "marketing").ok).toBe(false);
  });
});
