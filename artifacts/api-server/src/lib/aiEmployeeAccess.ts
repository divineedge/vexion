import { EXTERNAL_SCOPES, type ExternalScope } from "./externalAccess";
import { ALL_PERMISSION_KEYS, resolvePermission, type PermissionKey } from "./rolePermissions";
import { AI_EMPLOYEE_ROLE } from "./roles";

export type AiAccessLevel = "none" | "view" | "edit";
export type AiAreaId = "customers" | "jobs" | "equipment" | "services" | "tasks" | "billing" | "reports";
type GrantKey = PermissionKey | ExternalScope;

/**
 * Areas an AI employee can be given. View and edit keys are the office role
 * permissions and external-access scopes already on main. Nothing here is on
 * until the business turns that area on for this employee.
 */
export const AI_AREAS: ReadonlyArray<{
  id: AiAreaId;
  label: string;
  description: string;
  view: readonly GrantKey[];
  edit: readonly GrantKey[];
}> = [
  {
    id: "customers",
    label: "Customers",
    description: "Read is view only. Write can add a customer for review.",
    view: ["customers:read"],
    edit: ["actions.editCustomers"],
  },
  {
    id: "jobs",
    label: "Jobs",
    description: "Read is view only. Write can add a job or a job price for review.",
    view: ["jobs:read"],
    edit: ["actions.createJobs"],
  },
  {
    id: "equipment",
    label: "Equipment",
    description: "Equipment name and type. Costs, history, and private notes stay off.",
    view: ["pages.equipment", "equipment:read"],
    edit: ["actions.manageEquipment"],
  },
  {
    id: "services",
    label: "Services",
    description: "Service name. Prices stay off.",
    view: ["pages.services"],
    edit: ["actions.manageServices"],
  },
  {
    id: "tasks",
    label: "Tasks",
    description: "Follow-up task title and status.",
    view: ["tasks:read"],
    edit: ["tasks:create"],
  },
  {
    id: "billing",
    label: "Billing",
    description: "Read is view only. Write can add an invoice or estimate for review.",
    view: ["pages.billing", "invoices:read"],
    edit: ["financials.invoiceAmounts"],
  },
  {
    id: "reports",
    label: "Reports",
    description: "A count of jobs. Dollar amounts stay off.",
    view: ["pages.reports"],
    edit: [],
  },
];

const KNOWN_KEYS = new Set<string>([
  ...ALL_PERMISSION_KEYS,
  ...EXTERNAL_SCOPES,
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

export function aiAreaLevel(grants: Record<string, boolean> | null | undefined, areaId: AiAreaId): AiAccessLevel {
  const area = AI_AREAS.find((item) => item.id === areaId);
  if (!area) return "none";
  const view = area.view.every((key) => employeeGrantOn(grants, key));
  const edit = area.edit.length > 0 && area.edit.every((key) => employeeGrantOn(grants, key));
  if (view && edit) return "edit";
  if (view) return "view";
  return "none";
}

export function aiEmployeeMay(grants: Record<string, boolean> | null | undefined, areaId: string, mode: string): boolean {
  const area = AI_AREAS.find((item) => item.id === areaId);
  if (!area || (mode !== "view" && mode !== "edit")) return false;
  const level = aiAreaLevel(grants, area.id);
  if (mode === "view") return level === "view" || level === "edit";
  return level === "edit";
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
  for (const key of KNOWN_KEYS) {
    if (current?.[key] === true) next[key] = true;
  }
  for (const [areaId, level] of Object.entries(levels)) {
    const area = AI_AREAS.find((item) => item.id === areaId);
    if (!area) return { ok: false, error: "Unknown area" };
    if (level !== "none" && level !== "view" && level !== "edit") return { ok: false, error: "Access must be none, view, or edit" };
    if (level === "edit" && area.edit.length === 0) return { ok: false, error: `${area.label} can only be viewed` };
    for (const key of [...area.view, ...area.edit]) delete next[key];
    if (level === "view" || level === "edit") {
      for (const key of area.view) next[key] = true;
    }
    if (level === "edit") {
      for (const key of area.edit) next[key] = true;
    }
  }
  return { ok: true, grants: next };
}

export function readGrantMap(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const grants: Record<string, boolean> = {};
  for (const [key, enabled] of Object.entries(value as Record<string, unknown>)) {
    if (enabled === true && isKnownGrantKey(key)) grants[key] = true;
  }
  return grants;
}
