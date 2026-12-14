const SCOPE_ORDER = [
  "customers:read", "customers:contact", "jobs:read", "equipment:read", "invoices:read",
  "tasks:read", "tasks:create", "communications:read", "communications:content", "communications:ingest",
] as const;
type ScopeName = typeof SCOPE_ORDER[number];

/**
 * Areas an MCP or API connection can be granted. They follow the office role
 * areas this external surface can actually enforce. Missing areas stay off.
 * Office user roles are a separate control and are not read or changed here.
 */
export const EXTERNAL_AREA_IDS = [
  "customers", "customerPhone", "customerEmail", "jobs", "equipment",
  "billing", "invoiceAmounts", "tasks", "communications", "messageContent",
] as const;
export type ExternalAreaId = typeof EXTERNAL_AREA_IDS[number];
export type ExternalAreaLevel = "none" | "view" | "edit";
export type ExternalAreaAccess = Record<ExternalAreaId, ExternalAreaLevel>;

const LEVELS = new Set<ExternalAreaLevel>(["none", "view", "edit"]);
const EDITABLE = new Set<ExternalAreaId>(["tasks", "communications"]);
const WRITE_SCOPES = new Set<ScopeName>(["tasks:create", "communications:ingest"]);

export const externalAreaCatalog = [
  { id: "customers", group: "Customers", label: "Customer records", description: "Name, company, and status only. Notes and access codes stay in the office app. Access is business-wide, not limited to one employee.", levels: ["view"], sensitive: false, roleKey: null, requires: null },
  { id: "customerPhone", group: "Customer information", label: "Phone number", description: "Customer phone and secondary phone, the same area office roles call “View phone number.” Requires customer records.", levels: ["view"], sensitive: true, roleKey: "customerInfo.phone", requires: "customers" },
  { id: "customerEmail", group: "Customer information", label: "Email address", description: "Customer email, the same area office roles call “View email address.” Requires customer records.", levels: ["view"], sensitive: true, roleKey: "customerInfo.email", requires: "customers" },
  { id: "jobs", group: "Jobs", label: "Jobs", description: "Schedule and status only. Prices, notes, and access codes are not included.", levels: ["view"], sensitive: false, roleKey: null, requires: null },
  { id: "equipment", group: "Equipment", label: "Equipment", description: "Basic equipment records, the same area as the Equipment page. Costs, history, and private notes are not included.", levels: ["view"], sensitive: false, roleKey: "pages.equipment", requires: null },
  { id: "billing", group: "Billing & finance", label: "Billing", description: "Invoice number and status, without dollar amounts. Same area as the Billing & Finance tab.", levels: ["view"], sensitive: true, roleKey: "pages.billing", requires: null },
  { id: "invoiceAmounts", group: "Billing & finance", label: "Invoice amounts", description: "Invoice totals and balances. Same area as “Invoice & quote amounts.” Requires Billing.", levels: ["view"], sensitive: true, roleKey: "financials.invoiceAmounts", requires: "billing" },
  { id: "tasks", group: "Tasks", label: "Follow-up tasks", description: "View lists office follow-up tasks for the business. Edit can create a follow-up task and nothing else.", levels: ["view", "edit"], sensitive: true, roleKey: "tasks.seeAll", requires: null },
  { id: "communications", group: "Communications", label: "Call and SMS metadata", description: "View lists call and message metadata. Edit can import one normalized call or SMS event and nothing else.", levels: ["view", "edit"], sensitive: true, roleKey: null, requires: null },
  { id: "messageContent", group: "Communications", label: "Message text", description: "Message body and subject. Requires call and SMS metadata.", levels: ["view"], sensitive: true, roleKey: null, requires: "communications" },
] as const;

/** Role-protected office areas this connection cannot be given. They stay off. */
export const lockedOfficeAreas = [
  { id: "pages.reports", label: "Reports", description: "Business reports stay in the office app." },
  { id: "pages.services", label: "Services", description: "The service catalog stays in the office app." },
  { id: "financials.jobPrices", label: "Job prices", description: "Job prices are not included in API or MCP results." },
  { id: "financials.costData", label: "Cost / purchase price", description: "Costs are not included in API or MCP results." },
  { id: "actions.createJobs", label: "Create jobs", description: "Connections cannot create or change jobs." },
  { id: "actions.editCustomers", label: "Edit customer info", description: "Connections cannot change customer records." },
  { id: "actions.manageEquipment", label: "Add / edit equipment", description: "Connections cannot change equipment." },
  { id: "actions.manageServices", label: "Add / edit services", description: "Connections cannot change the service catalog." },
  { id: "callbacks.seeAll", label: "Callbacks", description: "Callbacks stay in the office app." },
] as const;

export function emptyAreaAccess(): ExternalAreaAccess {
  return {
    customers: "none", customerPhone: "none", customerEmail: "none", jobs: "none", equipment: "none",
    billing: "none", invoiceAmounts: "none", tasks: "none", communications: "none", messageContent: "none",
  };
}

function rank(level: ExternalAreaLevel): number {
  return level === "edit" ? 2 : level === "view" ? 1 : 0;
}

export function areaAllows(access: ExternalAreaAccess, area: ExternalAreaId, level: "view" | "edit"): boolean {
  return rank(access[area]) >= rank(level);
}

export function areaAccessAllowsWrites(access: ExternalAreaAccess): boolean {
  return access.tasks === "edit" || access.communications === "edit";
}

function isAreaId(value: string): value is ExternalAreaId {
  return (EXTERNAL_AREA_IDS as readonly string[]).includes(value);
}

/** Owner input. Unknown areas, edit on a view-only area, and broken dependencies are rejected. */
export function parseAreaAccess(input: unknown): { ok: true; value: ExternalAreaAccess } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "areaAccess must be an object" };
  const raw = input as Record<string, unknown>;
  const access = emptyAreaAccess();
  for (const [key, level] of Object.entries(raw)) {
    if (!isAreaId(key)) return { ok: false, error: `Unknown access area: ${key}` };
    if (typeof level !== "string" || !LEVELS.has(level as ExternalAreaLevel)) return { ok: false, error: `${key} must be none, view, or edit` };
    if (level === "edit" && !EDITABLE.has(key)) return { ok: false, error: `${key} can be viewed, not edited, by an API or MCP connection` };
    access[key] = level as ExternalAreaLevel;
  }
  if ((access.customerPhone !== "none" || access.customerEmail !== "none") && access.customers === "none") {
    return { ok: false, error: "Customer phone or email requires customer records" };
  }
  if (access.invoiceAmounts !== "none" && access.billing === "none") return { ok: false, error: "Invoice amounts require billing" };
  if (access.messageContent !== "none" && access.communications === "none") return { ok: false, error: "Message text requires call and SMS metadata" };
  return { ok: true, value: access };
}

/** Stored JSON. Invalid entries are dropped, which denies them, and never become full access. */
export function coerceAreaAccess(stored: unknown): ExternalAreaAccess {
  const access = emptyAreaAccess();
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return access;
  for (const [key, level] of Object.entries(stored as Record<string, unknown>)) {
    if (!isAreaId(key) || typeof level !== "string" || !LEVELS.has(level as ExternalAreaLevel)) continue;
    if (level === "edit" && !EDITABLE.has(key)) continue;
    access[key] = level as ExternalAreaLevel;
  }
  if (access.customers === "none") { access.customerPhone = "none"; access.customerEmail = "none"; }
  if (access.billing === "none") access.invoiceAmounts = "none";
  if (access.communications === "none") access.messageContent = "none";
  return access;
}

/**
 * A missing area grant (rows from before this column) keeps the explicit scope
 * list already saved. An empty object is an explicit "no areas" grant and does
 * not fall open to every scope.
 */
export function resolveStoredAreaAccess(stored: unknown, scopes: readonly string[], allowWrites: boolean): ExternalAreaAccess {
  if (stored == null) return areaAccessFromScopes(scopes, allowWrites);
  return coerceAreaAccess(stored);
}

export function areaAccessFromScopes(scopes: readonly string[], allowWrites: boolean): ExternalAreaAccess {
  const has = (scope: ScopeName) => scopes.includes(scope);
  const access = emptyAreaAccess();
  if (has("customers:read") || has("customers:contact")) access.customers = "view";
  if (has("customers:contact")) { access.customerPhone = "view"; access.customerEmail = "view"; }
  if (has("jobs:read")) access.jobs = "view";
  if (has("equipment:read")) access.equipment = "view";
  if (has("invoices:read")) { access.billing = "view"; access.invoiceAmounts = "view"; }
  if (has("tasks:create") && allowWrites) access.tasks = "edit";
  else if (has("tasks:read") || has("tasks:create")) access.tasks = "view";
  if (has("communications:ingest") && allowWrites) access.communications = "edit";
  else if (has("communications:read") || has("communications:content") || has("communications:ingest")) access.communications = "view";
  if (has("communications:content") && access.communications !== "none") access.messageContent = "view";
  return access;
}

export function scopesFromAreaAccess(access: ExternalAreaAccess): ScopeName[] {
  const scopes = new Set<ScopeName>();
  if (areaAllows(access, "customers", "view")) scopes.add("customers:read");
  if (areaAllows(access, "customerPhone", "view") || areaAllows(access, "customerEmail", "view")) {
    scopes.add("customers:read");
    scopes.add("customers:contact");
  }
  if (areaAllows(access, "jobs", "view")) scopes.add("jobs:read");
  if (areaAllows(access, "equipment", "view")) scopes.add("equipment:read");
  if (areaAllows(access, "billing", "view")) scopes.add("invoices:read");
  if (areaAllows(access, "tasks", "view")) scopes.add("tasks:read");
  if (areaAllows(access, "tasks", "edit")) scopes.add("tasks:create");
  if (areaAllows(access, "communications", "view")) scopes.add("communications:read");
  if (areaAllows(access, "communications", "edit")) scopes.add("communications:ingest");
  if (areaAllows(access, "messageContent", "view")) scopes.add("communications:content");
  return SCOPE_ORDER.filter((scope) => scopes.has(scope));
}

export function grantForConnection(
  connection: { scopes?: readonly string[] | null; allowWrites?: boolean | null; areaAccess?: unknown },
  token?: { scopes: readonly string[]; allowWrites: boolean },
): { areaAccess: ExternalAreaAccess; scopes: ScopeName[]; allowWrites: boolean } {
  const storedScopes = Array.isArray(connection.scopes) ? connection.scopes : [];
  const connectionWrites = connection.allowWrites === true;
  const areaAccess = resolveStoredAreaAccess(connection.areaAccess, storedScopes, connectionWrites);
  const ceiling = new Set<string>(scopesFromAreaAccess(areaAccess));
  const requested = token ? token.scopes : storedScopes;
  const writesRequested = token ? token.allowWrites && connectionWrites : connectionWrites;
  const allowWrites = areaAccessAllowsWrites(areaAccess) && writesRequested;
  const scopes = requested.filter((scope): scope is ScopeName => (
    ceiling.has(scope) && (allowWrites || !WRITE_SCOPES.has(scope as ScopeName))
  ));
  return { areaAccess, scopes, allowWrites: allowWrites && scopes.some((scope) => WRITE_SCOPES.has(scope)) };
}

export function sparseAreaAccess(access: ExternalAreaAccess): Partial<ExternalAreaAccess> {
  return Object.fromEntries(Object.entries(access).filter(([, level]) => level !== "none")) as Partial<ExternalAreaAccess>;
}
