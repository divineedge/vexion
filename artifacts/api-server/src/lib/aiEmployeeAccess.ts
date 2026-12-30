import { EXTERNAL_SCOPES, type ExternalScope } from "./externalAccess";
import { ALL_PERMISSION_KEYS, resolvePermission, type PermissionKey } from "./rolePermissions";
import { AI_EMPLOYEE_ROLE } from "./roles";

export type AiAccessLevel = "none" | "view" | "draft" | "edit";
export type AiAreaId =
  | "customers"
  | "customerReviews"
  | "leads"
  | "jobs"
  | "visits"
  | "dailyTasks"
  | "equipment"
  | "forms"
  | "crews"
  | "routes"
  | "dispatch"
  | "blueprints"
  | "timeTracking"
  | "efficiency"
  | "payroll"
  | "waitlist"
  | "services"
  | "pricing"
  | "tasks"
  | "billing"
  | "estimates"
  | "campaigns"
  | "broadcast"
  | "templates"
  | "quoteLinks"
  | "reports"
  | "callbacks"
  | "whiteboard"
  | "operatingSystem"
  | "calls"
  | "followUpQueue"
  | "portalInbox"
  | "staffMessages"
  | "dashboard"
  | "properties"
  | "propertyMeasurements"
  | "inventory"
  | "kpis"
  | "budget"
  | "pricingReview"
  | "vendors"
  | "invoiceIntake"
  | "plans"
  | "chemicals"
  | "ads"
  | "doorHangers"
  | "rewards"
  | "reviews"
  | "websiteForms"
  | "employees"
  | "interested"
  | "hiring";

export const REPORT_AMOUNTS_KEY = "ai.view.reportAmounts";
type AiGrantKey = `ai.${string}`;
type GrantKey = PermissionKey | ExternalScope | AiGrantKey;

function catalogArea(
  id: AiAreaId,
  label: string,
  description: string,
  group: string,
  dollarNote?: string,
): {
  id: AiAreaId;
  label: string;
  description: string;
  group: string;
  dollarNote?: string;
  view: readonly GrantKey[];
  edit: readonly GrantKey[];
  draft?: AiGrantKey;
} {
  return {
    id,
    label,
    description,
    group,
    dollarNote,
    view: [`ai.view.${id}`],
    edit: [`ai.edit.${id}`],
    draft: `ai.draftWrite.${id}`,
  };
}

/**
 * Areas an AI employee can be given. View and edit keys are the office role
 * permissions and external-access scopes already on main. Nothing here is on
 * until the business turns that area on for this employee.
 * Draft write stores ai.draftWrite.<area> beside the view keys. Existing edit
 * grants stay Write.
 * Leads, estimates, pricing, campaigns, and quote links are separate so a
 * marketing or quoting employee does not inherit a bundled grant.
 */
export const AI_AREAS: ReadonlyArray<{
  id: AiAreaId;
  label: string;
  description: string;
  group: string;
  view: readonly GrantKey[];
  edit: readonly GrantKey[];
  draft?: AiGrantKey;
  configured?: AiGrantKey;
  dollarNote?: string;
}> = [
  {
    id: "customers",
    label: "Customers",
    description: "Full customer record staff see and edit, including contact details, notes, tags, and related tabs when those grants are on. Secrets stay off. Leads are a separate area.",
    group: "Customers",
    view: ["customers:read"],
    edit: ["actions.editCustomers"],
    draft: "ai.draftWrite.customers",
  },
  catalogArea(
    "customerReviews",
    "Customer reviews",
    "Google and Facebook review left, and the last review request date and channel. Customers stays Read. Other customer fields stay off. Draft write waits for approval.",
    "Customers",
  ),
  catalogArea("properties", "Properties", "Property address and nickname. Access notes stay off.", "Customers"),
  catalogArea(
    "propertyMeasurements",
    "Property measurements",
    "Satellite area and linear measurements. Read returns the property location, imagery, and saved measurements. Write saves measurements computed from the submitted points. Draft write waits for approval.",
    "Customers",
  ),
  {
    id: "leads",
    label: "Leads",
    description: "Lead records staff see, including phone, secondary phone, email, and other contact fields. Secrets stay off. Draft write waits for approval.",
    group: "Customers",
    view: ["ai.view.leads"],
    edit: ["ai.edit.leads"],
    draft: "ai.draftWrite.leads",
  },
  {
    id: "jobs",
    label: "Schedule",
    description: "Schedule jobs.",
    dollarNote: "Job prices are included.",
    group: "Field Ops",
    view: ["jobs:read"],
    edit: ["actions.createJobs"],
    draft: "ai.draftWrite.jobs",
  },
  catalogArea("visits", "Visits", "Visit purpose and mode.", "Field Ops"),
  catalogArea("dailyTasks", "Daily Tasks", "Daily task bundle name and frequency.", "Field Ops"),
  {
    id: "equipment",
    label: "Equipment",
    description: "Equipment name and type. History and private notes stay off.",
    dollarNote: "Purchase price and repair and fuel costs are included.",
    group: "Field Ops",
    view: ["pages.equipment", "equipment:read"],
    edit: ["actions.manageEquipment"],
    draft: "ai.draftWrite.equipment",
  },
  catalogArea("forms", "Forms", "Job form template names.", "Field Ops"),
  catalogArea("crews", "Crews", "Crew names.", "Field Ops"),
  catalogArea("routes", "Routes", "Route template names.", "Field Ops"),
  catalogArea("dispatch", "Dispatch", "Scheduled jobs waiting to be assigned.", "Field Ops", "Job prices are included."),
  catalogArea("blueprints", "Blueprints", "Blueprint names. Layout and payout data stay off.", "Field Ops"),
  catalogArea("timeTracking", "Time Tracking", "Clock times and minutes. GPS stays off.", "Field Ops"),
  catalogArea("efficiency", "Efficiency", "Job counts.", "Field Ops", "Dollar amounts are included."),
  catalogArea("payroll", "P4P Payroll", "Payroll period dates.", "Field Ops", "Rates and pay amounts are included."),
  catalogArea("waitlist", "Waitlist", "Waitlist jobs and deadlines.", "Field Ops", "Job prices are included."),
  catalogArea("inventory", "Inventory", "Part name, SKU, category, vendor, purchase size, usage unit, and coverage.", "Inventory & Equipment", "Tax-inclusive unit cost and sell prices are included."),
  {
    id: "services",
    label: "Services",
    description: "Service name. Prices stay in Pricing.",
    group: "Service Breakdown",
    view: ["pages.services"],
    edit: ["actions.manageServices"],
    draft: "ai.draftWrite.services",
  },
  catalogArea("plans", "Plans", "Plan template names and sold plan status.", "Service Breakdown", "Plan prices are included."),
  catalogArea("chemicals", "Chemicals", "Chemical product name, category, vendor, purchase size, usage unit, application rate, EPA registration number, active ingredients, and label or SDS.", "Service Breakdown", "Tax-inclusive unit cost is included."),
  {
    id: "pricing",
    label: "Pricing",
    description: "Service names a quoting employee needs. Cost data stays off.",
    dollarNote: "Service prices are included.",
    group: "Service Breakdown",
    view: ["ai.view.pricing"],
    edit: ["ai.edit.pricing"],
    draft: "ai.draftWrite.pricing",
  },
  {
    id: "estimates",
    label: "Estimates",
    description: "Quotes and estimates. An older Billing Write grant still includes estimates until this row is set.",
    dollarNote: "Quote totals are included.",
    group: "Finance",
    view: ["ai.view.estimates"],
    edit: ["ai.edit.estimates"],
    draft: "ai.draftWrite.estimates",
    configured: "ai.area.estimates",
  },
  {
    id: "billing",
    label: "Billing",
    description: "Invoices. Estimates are a separate area.",
    dollarNote: "Invoice amounts are included.",
    group: "Finance",
    view: ["pages.billing", "invoices:read"],
    edit: ["financials.invoiceAmounts"],
    draft: "ai.draftWrite.billing",
  },
  catalogArea("kpis", "KPI Dashboard", "Job counts and dashboard choices.", "Finance", "Dollar amounts are included."),
  catalogArea("budget", "Budget", "Budget years and division names.", "Finance", "Budget dollar amounts are included."),
  catalogArea("pricingReview", "Pricing Review", "Completed jobs waiting for a price review.", "Finance", "Job prices are included."),
  {
    id: "reports",
    label: "Reports",
    description: "Job and invoice counts, and a generated report.",
    dollarNote: "Report dollar amounts are included.",
    group: "Finance",
    view: ["pages.reports"],
    edit: ["ai.edit.reports"],
    draft: "ai.draftWrite.reports",
  },
  catalogArea("vendors", "Vendors", "Vendor name and category. Phone numbers stay off.", "Vendors"),
  catalogArea("invoiceIntake", "Invoice intake", "Uploaded vendor invoices, including history, line items, payment status, and inventory search to link a line.", "Vendors", "Invoice totals are included."),
  {
    id: "campaigns",
    label: "Campaigns",
    description: "Marketing campaign names and channels.",
    group: "Marketing",
    view: ["ai.view.campaigns"],
    edit: ["ai.edit.campaigns"],
    draft: "ai.draftWrite.campaigns",
  },
  {
    id: "broadcast",
    label: "Broadcast",
    description: "Text and email broadcasts. Sends still follow receive-texts, receive-emails, and unsubscribe. An older Campaigns grant still includes Broadcast until this row is set.",
    group: "Marketing",
    view: ["ai.view.broadcast"],
    edit: ["ai.edit.broadcast"],
    draft: "ai.draftWrite.broadcast",
    configured: "ai.area.broadcast",
  },
  {
    id: "templates",
    label: "Templates",
    description: "Text and email campaign templates and communication templates.",
    group: "Marketing",
    view: ["ai.view.templates"],
    edit: ["ai.edit.templates"],
    draft: "ai.draftWrite.templates",
  },
  {
    id: "quoteLinks",
    label: "Quote links",
    description: "Tracked quote links and QR codes.",
    group: "Marketing",
    view: ["ai.view.quoteLinks"],
    edit: ["ai.edit.quoteLinks"],
    draft: "ai.draftWrite.quoteLinks",
  },
  catalogArea("ads", "Ads", "Ad name, platform, and status.", "Marketing", "Ad spend is included."),
  catalogArea("doorHangers", "Door Hangers", "Door hanger visit address. Share tokens stay off.", "Marketing"),
  catalogArea("rewards", "Rewards", "Reward kind and customer.", "Marketing", "Reward amounts are included."),
  catalogArea("reviews", "Reviews", "Review rating, status, and whether a Google or Facebook review was left. Public tokens stay off.", "Marketing"),
  catalogArea("websiteForms", "Website Forms", "Website form kind and submission status. Form answers stay off.", "Marketing"),
  catalogArea("dashboard", "Dashboard", "Job and customer counts for this business.", "Admin", "Dollar amounts are included."),
  catalogArea("employees", "Employees", "Staff names and roles. Contact details and HR notes stay off.", "People", "Pay rates are included."),
  catalogArea("interested", "Interested", "Interested people names. Phone and email stay off.", "People"),
  catalogArea("hiring", "Hiring", "Job posting titles and status. Applications stay off.", "People"),
  catalogArea("callbacks", "Callbacks", "Callback reason and status.", "Admin"),
  {
    id: "tasks",
    label: "Tasks",
    description: "Follow-up task title and status.",
    group: "Admin",
    view: ["tasks:read"],
    edit: ["tasks:create"],
    draft: "ai.draftWrite.tasks",
  },
  catalogArea("whiteboard", "Whiteboard", "Company whiteboard notes.", "Admin"),
  catalogArea("operatingSystem", "Operating system", "Operating priorities.", "Admin"),
  catalogArea("calls", "Calls", "Call and message log entries. Phone numbers stay off.", "Admin"),
  catalogArea("followUpQueue", "Follow-Up Queue", "Follow-up reasons and status.", "Admin"),
  catalogArea("portalInbox", "Portal Inbox", "Portal message direction. Message bodies stay off on Read.", "Admin"),
  catalogArea("staffMessages", "Staff Messages", "Staff conversation titles. Message bodies stay off on Read. Write sends a staff message. Draft write waits for approval.", "Admin"),
];

const AI_KEYS = new Set<string>(AI_AREAS.flatMap((area) => [
  ...area.view.filter((key) => String(key).startsWith("ai.")),
  ...area.edit.filter((key) => String(key).startsWith("ai.")),
  ...(area.draft ? [area.draft] : []),
  ...(area.configured ? [area.configured] : []),
  REPORT_AMOUNTS_KEY,
]));

const KNOWN_KEYS = new Set<string>([
  ...ALL_PERMISSION_KEYS,
  ...EXTERNAL_SCOPES,
  ...AI_KEYS,
]);

export function isKnownGrantKey(key: string): key is GrantKey {
  return KNOWN_KEYS.has(key);
}

/** True only when this employee's own map explicitly turns the key on. */
export function employeeGrantOn(grants: Record<string, boolean> | null | undefined, key: string): boolean {
  if (!isKnownGrantKey(key)) return false;
  if ((ALL_PERMISSION_KEYS as readonly string[]).includes(key)) {
    return resolvePermission(AI_EMPLOYEE_ROLE, key as PermissionKey, {
      [AI_EMPLOYEE_ROLE]: grants ?? {},
    });
  }
  return grants?.[key] === true;
}

function rawAreaLevel(grants: Record<string, boolean> | null | undefined, areaId: AiAreaId): AiAccessLevel {
  const area = AI_AREAS.find((item) => item.id === areaId);
  if (!area) return "none";
  const view = area.view.every((key) => employeeGrantOn(grants, key));
  const edit = area.edit.length > 0 && area.edit.every((key) => employeeGrantOn(grants, key));
  const draft = Boolean(area.draft && employeeGrantOn(grants, area.draft));
  if (view && edit) return "edit";
  if (view && draft) return "draft";
  if (view) return "view";
  return "none";
}

/** Older Billing Write still covers estimates, and an older Campaigns grant still covers Broadcast, until those rows are set on their own. */
export function effectiveGrants(grants: Record<string, boolean> | null | undefined): Record<string, boolean> {
  const next: Record<string, boolean> = { ...(grants ?? {}) };
  if (next["ai.area.estimates"] !== true && rawAreaLevel(next, "estimates") === "none") {
    const billing = rawAreaLevel(next, "billing");
    if (billing !== "none") {
      next["ai.view.estimates"] = true;
      if (billing === "edit") next["ai.edit.estimates"] = true;
      if (billing === "draft") next["ai.draftWrite.estimates"] = true;
    }
  }
  if (next["ai.area.broadcast"] !== true && rawAreaLevel(next, "broadcast") === "none") {
    const campaigns = rawAreaLevel(next, "campaigns");
    if (campaigns !== "none") {
      next["ai.view.broadcast"] = true;
      if (campaigns === "edit") next["ai.edit.broadcast"] = true;
      if (campaigns === "draft") next["ai.draftWrite.broadcast"] = true;
    }
  }
  return next;
}

export function aiAreaLevel(grants: Record<string, boolean> | null | undefined, areaId: AiAreaId): AiAccessLevel {
  return rawAreaLevel(effectiveGrants(grants), areaId);
}

export function aiEmployeeMay(grants: Record<string, boolean> | null | undefined, areaId: string, mode: string): boolean {
  const area = AI_AREAS.find((item) => item.id === areaId);
  if (!area || (mode !== "view" && mode !== "edit")) return false;
  const level = aiAreaLevel(grants, area.id);
  if (mode === "view") return level === "view" || level === "draft" || level === "edit";
  return level === "draft" || level === "edit";
}

export function aiEmployeeMayAnyView(grants: Record<string, boolean> | null | undefined): boolean {
  return AI_AREAS.some((area) => aiEmployeeMay(grants, area.id, "view"));
}

/** Draft write prepares a change. Write keeps the current live-or-review path. */
export function aiEmployeeDraftOnly(grants: Record<string, boolean> | null | undefined, areaId: string): boolean {
  const area = AI_AREAS.find((item) => item.id === areaId);
  return Boolean(area && aiAreaLevel(grants, area.id) === "draft");
}

export function areasSnapshot(grants: Record<string, boolean> | null | undefined): Record<AiAreaId, AiAccessLevel> {
  return Object.fromEntries(AI_AREAS.map((area) => [area.id, aiAreaLevel(grants, area.id)])) as Record<AiAreaId, AiAccessLevel>;
}

export function applyAreaLevels(
  current: Record<string, boolean> | null | undefined,
  levels: Record<string, unknown>,
): { ok: true; grants: Record<string, boolean> } | { ok: false; error: string } {
  if (!levels || typeof levels !== "object" || Array.isArray(levels)) return { ok: false, error: "areas must be an object" };
  const next: Record<string, boolean> = {};
  const seeded = effectiveGrants(current);
  for (const key of KNOWN_KEYS) {
    if (seeded[key] === true) next[key] = true;
  }
  if (rawAreaLevel(current, "billing") !== "none" && current?.["ai.area.estimates"] !== true) {
    next["ai.area.estimates"] = true;
  }
  if (rawAreaLevel(current, "campaigns") !== "none" && current?.["ai.area.broadcast"] !== true) {
    next["ai.area.broadcast"] = true;
  }
  for (const [areaId, level] of Object.entries(levels)) {
    const area = AI_AREAS.find((item) => item.id === areaId);
    if (!area) return { ok: false, error: "Unknown area" };
    if (level !== "none" && level !== "view" && level !== "draft" && level !== "edit") {
      return { ok: false, error: "Access must be none, view, draft, or edit" };
    }
    if ((level === "edit" || level === "draft") && area.edit.length === 0) return { ok: false, error: `${area.label} can only be viewed` };
    for (const key of [...area.view, ...area.edit, ...(area.draft ? [area.draft] : [])]) delete next[key];
    if (level === "view" || level === "draft" || level === "edit") {
      for (const key of area.view) next[key] = true;
    }
    if (level === "edit") {
      for (const key of area.edit) next[key] = true;
    }
    if (level === "draft" && area.draft) next[area.draft] = true;
    if (area.configured) next[area.configured] = true;
  }
  return { ok: true, grants: next };
}

/** One choice for every area that has dollar amounts. A missing grant stays hidden. */
export function reportAmountsOn(grants: Record<string, boolean> | null | undefined): boolean {
  return employeeGrantOn(grants, REPORT_AMOUNTS_KEY);
}

export function applyReportAmounts(
  current: Record<string, boolean> | null | undefined,
  enabled: unknown,
): { ok: true; grants: Record<string, boolean> } | { ok: false; error: string } {
  if (typeof enabled !== "boolean") return { ok: false, error: "reportAmounts must be true or false" };
  const next = { ...(current ?? {}) };
  if (enabled) next[REPORT_AMOUNTS_KEY] = true;
  else delete next[REPORT_AMOUNTS_KEY];
  return { ok: true, grants: next };
}

export function publicAiAreas() {
  return AI_AREAS.map((area) => ({
    id: area.id,
    label: area.label,
    description: area.description,
    group: area.group,
    canEdit: area.edit.length > 0,
    dollarNote: area.dollarNote ?? null,
  }));
}

export function readGrantMap(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const grants: Record<string, boolean> = {};
  for (const [key, enabled] of Object.entries(value as Record<string, unknown>)) {
    if (enabled === true && isKnownGrantKey(key)) grants[key] = true;
  }
  return grants;
}
