import { describe, expect, it } from "vitest";
import { AI_EMPLOYEE_ROLE } from "./roles";
import { checkPermission, resolvePermission } from "./rolePermissions";
import { applyAreaLevels, applyReportAmounts, aiAreaLevel, aiEmployeeDraftOnly, aiEmployeeMay, employeeGrantOn, publicAiAreas, reportAmountsOn } from "./aiEmployeeAccess";

const equipmentView = { "pages.equipment": true, "equipment:read": true };

describe("AI employee grants", () => {
  it("starts closed, and a view grant cannot edit or open another area", () => {
    expect(aiEmployeeMay({}, "equipment", "view")).toBe(false);
    expect(aiEmployeeMay({}, "equipment", "edit")).toBe(false);
    expect(aiEmployeeMay(equipmentView, "equipment", "view")).toBe(true);
    expect(aiEmployeeMay(equipmentView, "equipment", "edit")).toBe(false);
    expect(aiEmployeeMay(equipmentView, "customers", "view")).toBe(false);
    expect(aiEmployeeMay(equipmentView, "customers", "edit")).toBe(false);
    expect(aiEmployeeMay(equipmentView, "jobs", "view")).toBe(false);
    expect(aiEmployeeMay({ "pages.equipment": true }, "equipment", "view")).toBe(false);
    expect(employeeGrantOn({ "not-a-grant": true }, "not-a-grant")).toBe(false);
  });

  it("turns on edit only for the area that was set, using the existing keys", () => {
    const applied = applyAreaLevels({}, { equipment: "edit", customers: "view" });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(aiEmployeeMay(applied.grants, "equipment", "edit")).toBe(true);
    expect(aiEmployeeMay(applied.grants, "customers", "view")).toBe(true);
    expect(aiEmployeeMay(applied.grants, "customers", "edit")).toBe(false);
    expect(aiEmployeeMay(applied.grants, "tasks", "view")).toBe(false);
    expect(applied.grants["actions.manageEquipment"]).toBe(true);
    expect(applied.grants["actions.editCustomers"]).toBeUndefined();
  });

  it("does not let the shared role map open an employee who has no grants", () => {
    const widened = { ai_employee: { "actions.manageEquipment": true, "pages.equipment": true, "equipment:read": true } };
    expect(resolvePermission(AI_EMPLOYEE_ROLE, "actions.manageEquipment", widened)).toBe(true);
    expect(resolvePermission(AI_EMPLOYEE_ROLE, "actions.editCustomers", widened)).toBe(false);
    expect(resolvePermission(AI_EMPLOYEE_ROLE, "pages.equipment", null)).toBe(false);
    expect(resolvePermission("office_manager", "pages.billing", null)).toBe(true);
  });

  it("keeps office route checks closed for the AI role even when the tenant map is widened", async () => {
    await expect(checkPermission(1, AI_EMPLOYEE_ROLE, "actions.manageEquipment")).resolves.toBe(false);
    const billing = applyAreaLevels({}, { billing: "edit" });
    expect(billing.ok).toBe(true);
    if (billing.ok) expect(aiEmployeeMay(billing.grants, "billing", "edit")).toBe(true);
  });

  it("keeps an existing Write grant as Write and stores Draft write beside Read", () => {
    const existingWrite = applyAreaLevels({}, { customers: "edit" });
    expect(existingWrite.ok).toBe(true);
    if (!existingWrite.ok) return;
    expect(aiAreaLevel(existingWrite.grants, "customers")).toBe("edit");
    expect(existingWrite.grants["actions.editCustomers"]).toBe(true);
    expect(existingWrite.grants["ai.draftWrite.customers"]).toBeUndefined();

    const drafted = applyAreaLevels(existingWrite.grants, { customers: "draft", jobs: "view" });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    expect(aiAreaLevel(drafted.grants, "customers")).toBe("draft");
    expect(aiEmployeeMay(drafted.grants, "customers", "view")).toBe(true);
    expect(aiEmployeeMay(drafted.grants, "customers", "edit")).toBe(true);
    expect(aiEmployeeDraftOnly(drafted.grants, "customers")).toBe(true);
    expect(drafted.grants["actions.editCustomers"]).toBeUndefined();
    expect(drafted.grants["ai.draftWrite.customers"]).toBe(true);
    expect(aiAreaLevel(drafted.grants, "jobs")).toBe("view");
    expect(aiEmployeeMay(drafted.grants, "jobs", "edit")).toBe(false);
    expect(applyAreaLevels({}, { reports: "draft" }).ok).toBe(true);
    expect(applyAreaLevels({}, { reports: "edit" }).ok).toBe(true);
    expect(applyAreaLevels({}, { inventory: "view" }).ok).toBe(true);
    expect(applyAreaLevels({}, { properties: "draft" }).ok).toBe(true);
  });

  it("keeps leads, estimates, pricing, campaigns, and quote links separate from the older bundles", () => {
    const quoting = applyAreaLevels({}, { estimates: "draft", pricing: "view", services: "view", leads: "edit" });
    expect(quoting.ok).toBe(true);
    if (!quoting.ok) return;
    expect(aiAreaLevel(quoting.grants, "estimates")).toBe("draft");
    expect(aiAreaLevel(quoting.grants, "pricing")).toBe("view");
    expect(aiAreaLevel(quoting.grants, "billing")).toBe("none");
    expect(aiAreaLevel(quoting.grants, "customers")).toBe("none");
    expect(aiEmployeeMay(quoting.grants, "leads", "edit")).toBe(true);
    expect(aiEmployeeMay(quoting.grants, "campaigns", "view")).toBe(false);
    expect(aiEmployeeMay(quoting.grants, "templates", "view")).toBe(false);

    const marketing = applyAreaLevels({}, { campaigns: "draft", templates: "view" });
    expect(marketing.ok).toBe(true);
    if (!marketing.ok) return;
    expect(aiAreaLevel(marketing.grants, "campaigns")).toBe("draft");
    expect(aiAreaLevel(marketing.grants, "broadcast")).toBe("draft");
    expect(aiAreaLevel(marketing.grants, "templates")).toBe("view");
    expect(aiEmployeeMay(marketing.grants, "templates", "edit")).toBe(false);
    expect(aiEmployeeDraftOnly(marketing.grants, "campaigns")).toBe(true);

    const splitBroadcast = applyAreaLevels(marketing.grants, { broadcast: "none" });
    expect(splitBroadcast.ok).toBe(true);
    if (!splitBroadcast.ok) return;
    expect(aiAreaLevel(splitBroadcast.grants, "campaigns")).toBe("draft");
    expect(aiAreaLevel(splitBroadcast.grants, "broadcast")).toBe("none");
    expect(aiEmployeeMay(splitBroadcast.grants, "broadcast", "view")).toBe(false);

    const legacyBilling = applyAreaLevels({}, { billing: "edit" });
    expect(legacyBilling.ok).toBe(true);
    if (!legacyBilling.ok) return;
    expect(aiAreaLevel(legacyBilling.grants, "estimates")).toBe("edit");
    const split = applyAreaLevels(legacyBilling.grants, { estimates: "none" });
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    expect(aiAreaLevel(split.grants, "billing")).toBe("edit");
    expect(aiAreaLevel(split.grants, "estimates")).toBe("none");
  });

  it("splits Field Ops and Admin into separate page grants", () => {
    const field = applyAreaLevels({}, { visits: "draft", crews: "view", jobs: "edit" });
    expect(field.ok).toBe(true);
    if (!field.ok) return;
    expect(aiAreaLevel(field.grants, "visits")).toBe("draft");
    expect(aiAreaLevel(field.grants, "crews")).toBe("view");
    expect(aiAreaLevel(field.grants, "jobs")).toBe("edit");
    expect(aiAreaLevel(field.grants, "routes")).toBe("none");
    expect(aiAreaLevel(field.grants, "dispatch")).toBe("none");
    expect(aiEmployeeMay(field.grants, "visits", "edit")).toBe(true);
    expect(aiEmployeeDraftOnly(field.grants, "visits")).toBe(true);
    expect(aiEmployeeMay(field.grants, "crews", "edit")).toBe(false);

    const admin = applyAreaLevels(field.grants, { callbacks: "edit", whiteboard: "draft", tasks: "view" });
    expect(admin.ok).toBe(true);
    if (!admin.ok) return;
    expect(aiAreaLevel(admin.grants, "callbacks")).toBe("edit");
    expect(aiAreaLevel(admin.grants, "whiteboard")).toBe("draft");
    expect(aiAreaLevel(admin.grants, "tasks")).toBe("view");
    expect(aiAreaLevel(admin.grants, "staffMessages")).toBe("none");
    expect(aiAreaLevel({}, "staffMessages")).toBe("none");
    expect(aiAreaLevel({}, "customerReviews")).toBe("none");
    expect(aiAreaLevel({}, "propertyMeasurements")).toBe("none");
    expect(aiAreaLevel({}, "callDispatchNotes")).toBe("none");
    const notesWrite = applyAreaLevels({}, { customers: "edit", callDispatchNotes: "edit" });
    expect(notesWrite.ok).toBe(true);
    if (notesWrite.ok) {
      expect(aiEmployeeMay(notesWrite.grants, "callDispatchNotes", "edit")).toBe(true);
      expect(aiEmployeeMay({ "customers:read": true, "actions.editCustomers": true }, "callDispatchNotes", "view")).toBe(false);
    }
    const measurementDraft = applyAreaLevels({}, { propertyMeasurements: "draft" });
    expect(measurementDraft.ok).toBe(true);
    if (measurementDraft.ok) {
      expect(aiAreaLevel(measurementDraft.grants, "propertyMeasurements")).toBe("draft");
      expect(aiEmployeeDraftOnly(measurementDraft.grants, "propertyMeasurements")).toBe(true);
      expect(aiEmployeeMay(measurementDraft.grants, "properties", "view")).toBe(false);
    }
    const reviewDraft = applyAreaLevels({}, { customers: "view", customerReviews: "draft" });
    expect(reviewDraft.ok).toBe(true);
    if (reviewDraft.ok) {
      expect(aiAreaLevel(reviewDraft.grants, "customers")).toBe("view");
      expect(aiEmployeeMay(reviewDraft.grants, "customers", "edit")).toBe(false);
      expect(aiAreaLevel(reviewDraft.grants, "customerReviews")).toBe("draft");
      expect(aiEmployeeDraftOnly(reviewDraft.grants, "customerReviews")).toBe(true);
    }
    const staffWrite = applyAreaLevels({}, { staffMessages: "edit" });
    expect(staffWrite.ok).toBe(true);
    if (staffWrite.ok) {
      expect(aiAreaLevel(staffWrite.grants, "staffMessages")).toBe("edit");
      expect(aiEmployeeMay(staffWrite.grants, "staffMessages", "edit")).toBe(true);
    }
    const staffDraft = applyAreaLevels({}, { staffMessages: "draft" });
    expect(staffDraft.ok).toBe(true);
    if (staffDraft.ok) expect(aiEmployeeDraftOnly(staffDraft.grants, "staffMessages")).toBe(true);
    expect(aiAreaLevel(admin.grants, "visits")).toBe("draft");
    expect(applyAreaLevels({}, { payroll: "draft" }).ok).toBe(true);
    expect(applyAreaLevels({}, { timeTracking: "edit" }).ok).toBe(true);
    expect(applyAreaLevels({}, { kpis: "edit" }).ok).toBe(true);
    expect(applyAreaLevels({}, { invoiceIntake: "draft" }).ok).toBe(true);
    expect(publicAiAreas().filter((area) => area.id !== "settings" && area.id !== "gettingStarted" && area.id !== "aiEmployees").every((area) => area.canEdit)).toBe(true);
    expect(publicAiAreas().find((area) => area.id === "settings")?.canEdit).toBe(false);
  });

  it("keeps one dollar-amount choice for every area and starts a new employee hidden", () => {
    expect(reportAmountsOn({})).toBe(false);
    const hidden = applyReportAmounts({ "pages.reports": true }, false);
    expect(hidden.ok).toBe(true);
    if (hidden.ok) expect(reportAmountsOn(hidden.grants)).toBe(false);

    const shown = applyReportAmounts({ "customers:read": true }, true);
    expect(shown.ok).toBe(true);
    if (!shown.ok) return;
    expect(reportAmountsOn(shown.grants)).toBe(true);
    expect(shown.grants["customers:read"]).toBe(true);

    const kept = applyAreaLevels(shown.grants, { reports: "none", customers: "view" });
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(reportAmountsOn(kept.grants)).toBe(true);
    expect(aiAreaLevel(kept.grants, "customers")).toBe("view");
  });
});
