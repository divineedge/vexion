import { describe, expect, it } from "vitest";
import { AI_EMPLOYEE_ROLE } from "./roles";
import { checkPermission, resolvePermission } from "./rolePermissions";
import { applyAreaLevels, aiEmployeeMay, employeeGrantOn } from "./aiEmployeeAccess";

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
});
