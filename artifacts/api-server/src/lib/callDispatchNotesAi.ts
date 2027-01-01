import {
  createCallDispatchNote,
  listCallDispatchNotes,
  readCallDispatchNoteChange,
  staffVisibleCallDispatchNote,
  viewCallDispatchNote,
} from "./callDispatchNotes";
import { saveDraft } from "./aiEmployeeDrafts";

type WorkResult =
  | { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> }
  | { ok: false; status: number; error: string };

function asId(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export async function callDispatchNotesWork(input: {
  tenantId: number;
  employeeId: number;
  mode: "view" | "edit";
  recordId?: number;
  change?: Record<string, unknown>;
  draftOnly?: boolean;
  holdDraft?: boolean;
}): Promise<WorkResult> {
  if (input.mode === "view") {
    if (input.recordId) {
      const note = await viewCallDispatchNote(input.tenantId, input.recordId);
      if (!note) return { ok: false, status: 404, error: "Record not found" };
      return { ok: true, data: staffVisibleCallDispatchNote(note) };
    }
    const notes = await listCallDispatchNotes(input.tenantId, {
      customerId: asId(input.change?.customerId),
      propertyId: asId(input.change?.propertyId),
    });
    return {
      ok: true,
      data: {
        records: notes.map(staffVisibleCallDispatchNote),
        total: notes.length,
      },
    };
  }

  const parsed = readCallDispatchNoteChange(input.change);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  if (input.draftOnly) {
    const draft = await saveDraft({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      kind: "call_dispatch_note",
      targetId: parsed.propertyId ?? parsed.customerId,
      payload: {
        kind: parsed.kind,
        body: parsed.body,
        customerId: parsed.customerId,
        propertyId: parsed.propertyId,
      },
      forcePending: input.holdDraft === true || input.draftOnly === true,
    });
    return { ok: true, data: { draftId: draft.id, status: draft.status, kind: draft.kind, payload: draft.payload } };
  }
  return {
    ok: true,
    data: { pending: true },
    commit: async () => {
      const created = await createCallDispatchNote({
        tenantId: input.tenantId,
        authorId: input.employeeId,
        kind: parsed.kind,
        body: parsed.body,
        customerId: parsed.customerId,
        propertyId: parsed.propertyId,
      });
      if (!created.ok) throw Object.assign(new Error(created.error), { status: created.status });
      return staffVisibleCallDispatchNote(created.note);
    },
  };
}

export async function applyCallDispatchNoteDraft(
  tenantId: number,
  employeeId: number,
  payload: Record<string, unknown>,
): Promise<number> {
  const parsed = readCallDispatchNoteChange(payload);
  if (!parsed.ok) throw new Error(parsed.error);
  const created = await createCallDispatchNote({
    tenantId,
    authorId: employeeId,
    kind: parsed.kind,
    body: parsed.body,
    customerId: parsed.customerId,
    propertyId: parsed.propertyId,
  });
  if (!created.ok) throw new Error(created.error);
  return created.note.id;
}
