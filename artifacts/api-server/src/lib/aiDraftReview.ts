export const BULK_CHANGE_LIMIT = 100;

export type DraftReviewField = {
  key: string;
  label: string;
  before: unknown;
  after: unknown;
  changed: boolean;
  image: boolean;
};

export type DraftReviewItem = {
  action: "create" | "edit";
  kind: string;
  recordName: string;
  recordId: number | null;
  stale: boolean;
  staleNote: string | null;
  applied: boolean;
  liveId: number | null;
  fields: DraftReviewField[];
  unchangedCount: number;
  payload: Record<string, unknown>;
};

export type DraftReview = {
  summary: string;
  bulk: boolean;
  changeCount: number;
  items: DraftReviewItem[];
};

const INTERNAL_KEYS = new Set([
  "recordKind",
  "lineItems",
  "templateKind",
  "audience",
  "purpose",
  "measurements",
  "area",
  "recordId",
  "customerId",
  "jobId",
  "equipmentId",
  "serviceId",
  "propertyId",
  "before",
  "applied",
  "liveId",
  "kind",
  "targetId",
  "draft",
  "status",
  "bulk",
  "changes",
  "previousTitle",
  "previousName",
  "previousPrice",
  "previousAmount",
  "previousCompany",
  "recordKey",
  "employeeId",
  "action",
  "confirm",
  "confirmInventory",
  "usesDefaultMarkup",
  "locationStock",
  "photoBase64",
  "photoMimeType",
  "removePhoto",
  "replace",
  "tenantId",
  "createdAt",
  "updatedAt",
]);

const NAME_GROUPS: Array<{ display: string; keys: string[] }> = [
  { display: "size", keys: ["sizeName", "size"] },
  { display: "type", keys: ["typeName", "type"] },
  { display: "vendor", keys: ["vendorName", "vendor"] },
  { display: "inventoryItem", keys: ["inventoryItemName", "itemName", "inventoryItem"] },
  { display: "line", keys: ["lineDescription", "line"] },
];

const CONTROL_KEYS = new Set([
  "action",
  "kind",
  "area",
  "recordId",
  "recordIds",
  "changes",
  "items",
  "change",
  "photo",
  "photoBase64",
  "photoMimeType",
  "removePhoto",
]);

const SECRET_KEY_RE = /(password|secret|api[_-]?key|access[_-]?code|refresh[_-]?token|approval[_-]?token|share[_-]?token|token|encrypted)/i;

const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  title: "Title",
  email: "Email",
  phone: "Phone",
  secondaryPhone: "Second phone",
  company: "Company",
  notes: "Notes",
  description: "Description",
  sku: "SKU",
  category: "Category",
  material: "Material",
  scheduleRating: "Schedule",
  quantity: "Quantity",
  reorderPoint: "Reorder point",
  taxInclusiveUnitCost: "Cost",
  costPrice: "Cost",
  unitCost: "Cost",
  sellPrice: "Sell price",
  markupPct: "Markup",
  vendor: "Vendor",
  vendorName: "Vendor",
  vendorId: "Vendor",
  type: "Type",
  typeName: "Type",
  typeId: "Type",
  size: "Size",
  sizeName: "Size",
  sizeId: "Size",
  purchaseSize: "Purchase size",
  purchaseUnit: "Purchase unit",
  usageUnit: "Usage unit",
  coverageAmount: "Coverage amount",
  coverageUnit: "Coverage unit",
  applicationRate: "Application rate",
  billingAddress: "Billing address",
  billingCity: "Billing city",
  billingState: "Billing state",
  billingZip: "Billing ZIP",
  physicalAddress: "Physical address",
  physicalCity: "Physical city",
  physicalState: "Physical state",
  physicalZip: "Physical ZIP",
  lat: "Latitude",
  lng: "Longitude",
  geofenceLat: "Geofence latitude",
  geofenceLng: "Geofence longitude",
  geofenceRadius: "Geofence radius",
  customerType: "Customer type",
  referralSource: "Referral source",
  tags: "Tags",
  staffNote: "Staff note",
  scheduledAt: "Scheduled",
  totalAmount: "Price",
  basePrice: "Price",
  channel: "Channel",
  subject: "Subject",
  body: "Message",
  photo: "Photo",
  photoUrl: "Photo",
  image: "Image",
  imageUrl: "Image",
  picture: "Picture",
  inventoryItem: "Inventory item",
  line: "Line",
  invoiceNumber: "Invoice",
};

export function fieldLabel(key: string): string {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

export function isSecretDraftKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

export function isIdDraftKey(key: string): boolean {
  return key === "id" || /Ids?$/.test(key);
}

export function isHiddenReviewKey(key: string): boolean {
  return INTERNAL_KEYS.has(key) || isSecretDraftKey(key) || isIdDraftKey(key);
}

function firstText(payload: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = textOf(payload[key]);
    if (value) return value;
  }
  return "";
}

/** Display copy of a draft or live record: names instead of ids, no technical keys. */
export function readableReviewRecord(payload: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (isHiddenReviewKey(key)) continue;
    next[key] = value;
  }
  for (const group of NAME_GROUPS) {
    const named = firstText(payload, group.keys);
    if (named) next[group.display] = named;
    for (const key of group.keys) {
      if (key !== group.display) delete next[key];
    }
  }
  return next;
}

export function looksLikeImage(key: string, value: unknown): boolean {
  if (/photo|image|picture|thumbnail|avatar/i.test(key)) return true;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^data:image\//i.test(trimmed)) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg)(\?|#|$)/i.test(trimmed);
}

function payloadOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

export function recordNameFrom(payload: Record<string, unknown>, fallback = "Record"): string {
  return textOf(payload.name)
    || textOf(payload.title)
    || textOf(payload.description)
    || textOf(payload.sku)
    || textOf(payload.address)
    || fallback;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left == null && right == null) return true;
  if (typeof left === "number" || typeof right === "number") {
    const a = typeof left === "number" ? left : Number(left);
    const b = typeof right === "number" ? right : Number(right);
    if (Number.isFinite(a) && Number.isFinite(b)) return a === b;
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function reviewKeys(payload: Record<string, unknown>, before: Record<string, unknown> | null): string[] {
  const keys = new Set<string>();
  for (const key of Object.keys(payload)) keys.add(key);
  if (before) {
    for (const key of Object.keys(before)) {
      if (payload[key] !== undefined) keys.add(key);
    }
  }
  return [...keys].filter((key) => !isHiddenReviewKey(key) && payload[key] !== undefined);
}

function previousValue(key: string, payload: Record<string, unknown>, before: Record<string, unknown> | null): unknown {
  if (before && before[key] !== undefined) return before[key];
  const previousKey = `previous${key.charAt(0).toUpperCase()}${key.slice(1)}`;
  if (payload[previousKey] !== undefined) return payload[previousKey];
  if (key === "title" && payload.previousTitle !== undefined) return payload.previousTitle;
  if (key === "name" && payload.previousName !== undefined) return payload.previousName;
  if (key === "basePrice" && payload.previousPrice !== undefined) return payload.previousPrice;
  if (key === "totalAmount" && payload.previousAmount !== undefined) return payload.previousAmount;
  if (key === "company" && payload.previousCompany !== undefined) return payload.previousCompany;
  return before?.[key] ?? null;
}

export function fieldsForReview(
  payload: Record<string, unknown>,
  before: Record<string, unknown> | null,
  action: "create" | "edit",
): { fields: DraftReviewField[]; unchangedCount: number } {
  const fields: DraftReviewField[] = [];
  let unchangedCount = 0;
  for (const key of reviewKeys(payload, before)) {
    const after = payload[key] ?? null;
    const prior = action === "edit" ? previousValue(key, payload, before) : null;
    const emptyAfter = after == null || after === "";
    const changed = action === "create" ? !emptyAfter : !valuesEqual(prior, after);
    if (action === "create" && emptyAfter) continue;
    if (action === "edit" && !changed) {
      unchangedCount += 1;
      continue;
    }
    fields.push({
      key,
      label: fieldLabel(key),
      before: action === "edit" ? prior : null,
      after,
      changed,
      image: looksLikeImage(key, after) || looksLikeImage(key, prior),
    });
  }
  return { fields, unchangedCount };
}

function staleAgainst(before: Record<string, unknown> | null, live: Record<string, unknown> | null, fields: DraftReviewField[]): boolean {
  if (!before || !live) return false;
  return fields.some((field) => field.changed && live[field.key] !== undefined && !valuesEqual(before[field.key], live[field.key]));
}

function areaLabel(area: string): string {
  if (area === "inventory") return "inventory items";
  if (area === "chemicals") return "chemicals";
  if (area === "customers") return "customers";
  if (area === "leads") return "leads";
  if (!area) return "records";
  return area.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

export function bulkSummary(area: string, items: Array<{ action: "create" | "edit" }>): string {
  const creates = items.filter((item) => item.action === "create").length;
  const edits = items.filter((item) => item.action === "edit").length;
  const noun = areaLabel(area);
  if (creates && edits) return `Add ${creates} and change ${edits} ${noun}`;
  if (creates) return creates === 1 ? `Add 1 ${noun.replace(/s$/, "")}` : `Add ${creates} ${noun}`;
  if (edits) return edits === 1 ? `Change 1 ${noun.replace(/s$/, "")}` : `Change ${edits} ${noun}`;
  return `Review ${items.length} ${noun}`;
}

export function presentDraftReview(
  draft: { kind: string; payload: Record<string, unknown>; targetId?: number | null },
  liveById: Map<string, Record<string, unknown>> = new Map(),
): DraftReview {
  const payload = payloadOf(draft.payload);
  if (draft.kind === "bulk" && Array.isArray(payload.changes)) {
    const area = typeof payload.area === "string" ? payload.area : "";
    const items = payload.changes.flatMap((raw, index) => {
      const change = payloadOf(raw);
      const itemPayload = payloadOf(change.payload);
      const displayPayload = readableReviewRecord(itemPayload);
      const targetId = typeof change.targetId === "number" ? change.targetId : (typeof itemPayload.recordId === "number" ? itemPayload.recordId : null);
      const action: "create" | "edit" = targetId ? "edit" : "create";
      const before = readableReviewRecord(payloadOf(change.before));
      const liveRaw = targetId ? liveById.get(`${change.kind ?? itemPayload.area ?? area}:${targetId}`) ?? liveById.get(String(targetId)) ?? null : null;
      const live = liveRaw ? readableReviewRecord(liveRaw) : null;
      const reviewed = fieldsForReview(displayPayload, Object.keys(before).length ? before : live, action);
      const stale = action === "edit" && staleAgainst(Object.keys(before).length ? before : null, live, reviewed.fields);
      return [{
        action,
        kind: typeof change.kind === "string" ? change.kind : draft.kind,
        recordName: textOf(change.recordName) || recordNameFrom(itemPayload, `Item ${index + 1}`),
        recordId: targetId,
        stale,
        staleNote: stale ? "This record changed after the draft was made. Check the current values before you approve." : null,
        applied: change.applied === true,
        liveId: typeof change.liveId === "number" ? change.liveId : null,
        fields: reviewed.fields,
        unchangedCount: reviewed.unchangedCount,
        payload: itemPayload,
      } satisfies DraftReviewItem];
    });
    return {
      summary: typeof payload.summary === "string" && payload.summary.trim() ? payload.summary : bulkSummary(area, items),
      bulk: true,
      changeCount: items.length,
      items,
    };
  }

  const targetId = draft.targetId ?? (typeof payload.recordId === "number" ? payload.recordId : typeof payload.customerId === "number" && draft.kind.endsWith("_update") ? payload.customerId : null);
  const action: "create" | "edit" = targetId || draft.kind.endsWith("_update") || draft.kind === "job_price" || draft.kind === "pricing_update" || draft.kind === "property_measurement" ? "edit" : "create";
  const displayPayload = readableReviewRecord(payload);
  const before = readableReviewRecord(payloadOf(payload.before));
  const liveRaw = targetId ? liveById.get(String(targetId)) ?? null : null;
  const live = liveRaw ? readableReviewRecord(liveRaw) : null;
  const reviewed = fieldsForReview(displayPayload, Object.keys(before).length ? before : live, action);
  const stale = action === "edit" && staleAgainst(Object.keys(before).length ? before : null, live, reviewed.fields);
  const linkLine = textOf(displayPayload.line);
  const linkItem = textOf(displayPayload.inventoryItem);
  const linking = payload.action === "link_inventory";
  if (linking) {
    reviewed.fields = reviewed.fields.filter((field) => field.key !== "name");
    const invoiceNumber = textOf(payload.name) || textOf(payload.invoiceNumber);
    if (invoiceNumber && !reviewed.fields.some((field) => field.key === "invoiceNumber")) {
      reviewed.fields.unshift({
        key: "invoiceNumber",
        label: "Invoice",
        before: null,
        after: invoiceNumber,
        changed: true,
        image: false,
      });
    }
  }
  const name = linking
    ? `${linkLine || "invoice line"} to ${linkItem || "inventory item"}`
    : recordNameFrom(displayPayload, action === "edit" ? "Existing record" : "New record");
  const summary = linking
    ? `Link ${name}`
    : payload.action === "delete" || payload.action === "archive"
      ? (payload.archived === true || payload.isArchived === true ? `Archive ${name}` : `Remove ${name}`)
      : payload.action === "merge"
        ? `Merge ${name}`
      : action === "edit"
        ? `Change ${name}`
        : `Add ${name}`;
  return {
    summary,
    bulk: false,
    changeCount: 1,
    items: [{
      action,
      kind: draft.kind,
      recordName: name,
      recordId: targetId,
      stale,
      staleNote: stale ? "This record changed after the draft was made. Check the current values before you approve." : null,
      applied: false,
      liveId: null,
      fields: reviewed.fields,
      unchangedCount: reviewed.unchangedCount,
      payload,
    }],
  };
}

/** Copy leftover input fields onto a draft so a later inventory column, including a photo, is kept. */
export function carryUnknownDraftFields(
  payload: Record<string, unknown>,
  input: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!input) return payload;
  const next = { ...payload };
  for (const [key, value] of Object.entries(input)) {
    if (CONTROL_KEYS.has(key) || INTERNAL_KEYS.has(key) || isSecretDraftKey(key)) continue;
    if (value === undefined) continue;
    if (next[key] === undefined) next[key] = value;
  }
  return next;
}

export function bulkWorkHelp() {
  return {
    limit: BULK_CHANGE_LIMIT,
    summary: "One work request can hold many changes in one area. Draft write and Write bulk requests wait as one draft unless Automatic add is on and the grant is Write.",
    areas: "Every area that can draft or write: inventory, customers, leads, chemicals, jobs, services, and the other editable pages.",
    sharedChange: "Send recordIds with one change to apply that change to many existing records.",
    listChange: "Send changes as a list. Each item can create a record or edit one by recordId.",
    examples: {
      bulkAddInventory: {
        area: "inventory",
        mode: "edit",
        changes: [
          { name: "Male Adapter", sku: "MA-34", category: "Irrigation", size: "3/4\"" },
          { name: "Female Adapter", sku: "FA-34", category: "Irrigation", size: "3/4\"" },
        ],
      },
      sharedInventoryEdit: {
        area: "inventory",
        mode: "edit",
        recordIds: [12, 15, 18],
        change: { quantity: 4 },
      },
      bulkCustomerEdit: {
        area: "customers",
        mode: "edit",
        changes: [
          { recordId: 2, change: { phone: "555-0142" } },
          { recordId: 8, change: { notes: "Gate on the left" } },
        ],
      },
    },
  };
}
