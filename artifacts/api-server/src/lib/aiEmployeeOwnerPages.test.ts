import { describe, expect, it } from "vitest";
import { AI_AREAS, applyAreaLevels, publicAiAreas } from "./aiEmployeeAccess";

/** Owner pages from the office nav, plus Settings and Getting Started. */
const OWNER_PAGES: Array<{ page: string; area: string }> = [
  { page: "Dashboard", area: "dashboard" },
  { page: "Customers", area: "customers" },
  { page: "Leads", area: "leads" },
  { page: "Properties", area: "properties" },
  { page: "Schedule", area: "jobs" },
  { page: "Jobs", area: "jobs" },
  { page: "Visits", area: "visits" },
  { page: "Daily Tasks", area: "dailyTasks" },
  { page: "Equipment", area: "equipment" },
  { page: "Forms", area: "forms" },
  { page: "Crews", area: "crews" },
  { page: "Routes", area: "routes" },
  { page: "Dispatch", area: "dispatch" },
  { page: "Blueprints", area: "blueprints" },
  { page: "Time Tracking", area: "timeTracking" },
  { page: "Efficiency", area: "efficiency" },
  { page: "P4P Payroll", area: "payroll" },
  { page: "Inventory", area: "inventory" },
  { page: "Estimates", area: "estimates" },
  { page: "Invoices", area: "billing" },
  { page: "KPI Dashboard", area: "kpis" },
  { page: "Reports", area: "reports" },
  { page: "Budget", area: "budget" },
  { page: "Pricing Review", area: "pricingReview" },
  { page: "Vendors", area: "vendors" },
  { page: "Invoice intake", area: "invoiceIntake" },
  { page: "Invoice history", area: "invoiceIntake" },
  { page: "Services", area: "services" },
  { page: "Plans", area: "plans" },
  { page: "Chemicals", area: "chemicals" },
  { page: "Growth", area: "campaigns" },
  { page: "Templates", area: "templates" },
  { page: "Reviews", area: "reviews" },
  { page: "Website Forms", area: "websiteForms" },
  { page: "Employees", area: "employees" },
  { page: "Interested", area: "interested" },
  { page: "Hiring", area: "hiring" },
  { page: "Callbacks", area: "callbacks" },
  { page: "Tasks", area: "tasks" },
  { page: "Whiteboard", area: "whiteboard" },
  { page: "Operating system", area: "operatingSystem" },
  { page: "Calls", area: "calls" },
  { page: "Follow-Up Queue", area: "followUpQueue" },
  { page: "Portal Inbox", area: "portalInbox" },
  { page: "Staff Messages", area: "staffMessages" },
  { page: "AI Employees", area: "aiEmployees" },
  { page: "Getting Started", area: "gettingStarted" },
  { page: "Settings", area: "settings" },
  { page: "Waitlist", area: "waitlist" },
];

describe("AI employee owner-page coverage", () => {
  it("gives every owner page a permission area", () => {
    const ids = new Set(AI_AREAS.map((area) => area.id));
    for (const row of OWNER_PAGES) {
      expect(ids.has(row.area as typeof AI_AREAS[number]["id"]), `${row.page} is missing area ${row.area}`).toBe(true);
    }
  });

  it("keeps Settings, Getting Started, and AI Employees view-only", () => {
    for (const id of ["settings", "gettingStarted", "aiEmployees"] as const) {
      expect(publicAiAreas().find((area) => area.id === id)?.canEdit).toBe(false);
      expect(applyAreaLevels({}, { [id]: "view" }).ok).toBe(true);
      expect(applyAreaLevels({}, { [id]: "edit" }).ok).toBe(false);
    }
  });

  it("describes inventory as the full staff record, including size", () => {
    const inventory = AI_AREAS.find((area) => area.id === "inventory");
    expect(inventory?.description).toMatch(/size/i);
    expect(inventory?.description).toMatch(/automatically/i);
    expect(inventory?.description).toMatch(/photoUrl/);
  });
});
