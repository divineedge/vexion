import { BULK_CHANGE_LIMIT } from "./aiDraftReview";

export type BulkItem = {
  recordId?: number;
  recordKey?: string;
  change: Record<string, unknown>;
};

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asId(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function itemFrom(raw: unknown, shared?: Record<string, unknown>): BulkItem | { error: string } {
  if (typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw))) {
    const recordId = asId(raw);
    if (!recordId) return { error: "Each record id must be a positive number" };
    return { recordId, change: { ...(shared ?? {}) } };
  }
  const row = asObject(raw);
  if (!row) return { error: "Each bulk change must be a record id or an object" };
  const nested = asObject(row.change);
  const recordId = asId(row.recordId) ?? asId(row.id);
  const recordKey = typeof row.recordId === "string" && !/^\d+$/.test(row.recordId) ? row.recordId : undefined;
  const change = { ...(shared ?? {}), ...(nested ?? row) };
  delete change.recordId;
  delete change.recordIds;
  delete change.changes;
  delete change.items;
  delete change.change;
  return { recordId, recordKey, change };
}

export function readBulkWork(body: Record<string, unknown> | undefined): { ok: true; items: BulkItem[] } | { ok: false; error: string } | null {
  if (!body) return null;
  const change = body.change;
  const changeObject = asObject(change);
  const rawChanges = Array.isArray(body.changes)
    ? body.changes
    : Array.isArray(change)
      ? change
      : Array.isArray(changeObject?.changes)
        ? changeObject.changes
        : Array.isArray(changeObject?.items)
          ? changeObject.items
          : null;
  const rawIds = Array.isArray(body.recordIds)
    ? body.recordIds
    : Array.isArray(changeObject?.recordIds)
      ? changeObject.recordIds
      : null;
  if (!rawChanges && !rawIds) return null;
  const shared = changeObject && !Array.isArray(change) ? { ...changeObject } : undefined;
  if (shared) {
    delete shared.changes;
    delete shared.items;
    delete shared.recordIds;
  }
  const source = rawChanges ?? rawIds ?? [];
  if (source.length === 0) return { ok: false, error: "Send at least one change" };
  if (source.length > BULK_CHANGE_LIMIT) {
    return { ok: false, error: `A bulk draft can hold at most ${BULK_CHANGE_LIMIT} changes` };
  }
  const items: BulkItem[] = [];
  for (const raw of source) {
    const item = itemFrom(raw, rawChanges ? undefined : shared);
    if ("error" in item) return { ok: false, error: item.error };
    if (!rawChanges && shared) item.change = { ...shared, ...item.change };
    items.push(item);
  }
  return { ok: true, items };
}
