import { reportAmountsOn, type AiAreaId } from "./aiEmployeeAccess";
import { prepareAiWork } from "./aiEmployeeWork";
import { saveDraft, type DraftKind } from "./aiEmployeeDrafts";
import {
  bulkSummary,
  carryUnknownDraftFields,
  recordNameFrom,
} from "./aiDraftReview";
import { snapshotLiveRecord } from "./aiDraftLiveReview";
import { readBulkWork, type BulkItem } from "./aiEmployeeBulkParse";

export { readBulkWork };

type BulkResult =
  | { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> }
  | { ok: false; status: number; error: string };

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stripHoldMeta(data: Record<string, unknown>): {
  kind: DraftKind;
  targetId: number | null;
  payload: Record<string, unknown>;
} | null {
  const kind = typeof data.kind === "string" ? data.kind as DraftKind : null;
  const nested = asObject(data.payload);
  if (kind && nested) {
    return {
      kind,
      targetId: typeof data.targetId === "number" ? data.targetId : null,
      payload: nested,
    };
  }
  if (data.draft === true && kind) {
    const { draft: _draft, kind: _kind, targetId, payload: _payload, ...payload } = data;
    return {
      kind,
      targetId: typeof targetId === "number" ? targetId : (typeof payload.recordId === "number" ? payload.recordId : null),
      payload,
    };
  }
  return null;
}

export async function prepareBulkAiWork(input: {
  tenantId: number;
  employeeId: number;
  area: AiAreaId;
  items: BulkItem[];
  draftOnly: boolean;
  grants?: Record<string, boolean>;
}): Promise<BulkResult> {
  const preparedItems: Array<{
    kind: DraftKind;
    targetId: number | null;
    payload: Record<string, unknown>;
    before: Record<string, unknown> | null;
    recordName: string;
    applied: boolean;
    liveId: number | null;
  }> = [];

  for (const [index, item] of input.items.entries()) {
    const prepared = await prepareAiWork({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      area: input.area,
      mode: "edit",
      recordId: item.recordId,
      recordKey: item.recordKey,
      change: item.change,
      draftOnly: true,
      holdDraft: true,
      grants: input.grants,
    });
    if (!prepared.ok) {
      return { ok: false, status: prepared.status, error: `Change ${index + 1}: ${prepared.error}` };
    }
    const held = stripHoldMeta(prepared.data);
    if (!held) {
      return { ok: false, status: 400, error: `Change ${index + 1}: this area cannot put that change in a draft` };
    }
    const payload = carryUnknownDraftFields(held.payload, item.change);
    const before = await snapshotLiveRecord(input.tenantId, held.kind, held.targetId, payload);
    preparedItems.push({
      kind: held.kind,
      targetId: held.targetId,
      payload,
      before,
      recordName: recordNameFrom(payload, before ? recordNameFrom(before, `Record ${held.targetId}`) : `New record ${index + 1}`),
      applied: false,
      liveId: null,
    });
  }

  const summary = bulkSummary(input.area, preparedItems.map((item) => ({ action: item.targetId ? "edit" : "create" })));
  const payload = {
    area: input.area,
    bulk: true,
    summary,
    changes: preparedItems,
  };
  const dollars = reportAmountsOn(input.grants);
  const hideDollars = !dollars && (input.area === "inventory" || input.area === "chemicals");
  const { withoutDollarFields } = hideDollars ? await import("./inventoryCoverageAi") : { withoutDollarFields: (data: Record<string, unknown>) => data };

  return {
    ok: true,
    data: {
      draft: true,
      kind: "bulk",
      summary,
      changeCount: preparedItems.length,
      changes: preparedItems.map((item) => ({
        kind: item.kind,
        targetId: item.targetId,
        recordName: item.recordName,
        ...(hideDollars ? withoutDollarFields(item.payload) : item.payload),
      })),
    },
    commit: async () => {
      const saved = await saveDraft({
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        kind: "bulk",
        payload,
        targetId: null,
        forcePending: input.draftOnly,
      });
      return {
        draft: saved.status === "pending",
        kind: "bulk",
        draftId: saved.id,
        status: saved.status,
        liveId: saved.liveId,
        summary,
        changeCount: preparedItems.length,
        area: input.area,
      };
    },
  };
}
