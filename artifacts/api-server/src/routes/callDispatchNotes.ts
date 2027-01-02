import { Router, type IRouter } from "express";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import {
  createCallDispatchNote,
  listCallDispatchNotes,
  readCallDispatchNoteChange,
  viewCallDispatchNote,
} from "../lib/callDispatchNotes";

const router: IRouter = Router();

function asId(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

router.get("/call-dispatch-notes", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const customerId = asId(req.query.customerId);
  const propertyId = asId(req.query.propertyId);
  const noteId = asId(req.query.id);
  if (!customerId && !propertyId && !noteId) {
    res.status(400).json({ error: "customerId, propertyId, or id is required" });
    return;
  }
  if (noteId) {
    const note = await viewCallDispatchNote(tenantId, noteId);
    if (!note) { res.status(404).json({ error: "Note not found" }); return; }
    res.json(note);
    return;
  }
  const notes = await listCallDispatchNotes(tenantId, {
    customerId: customerId ?? undefined,
    propertyId: propertyId ?? undefined,
  });
  res.json(notes);
});

router.post("/call-dispatch-notes", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const authorId = getUserId(req);
  const parsed = readCallDispatchNoteChange(req.body as Record<string, unknown>);
  if (!parsed.ok) { res.status(400).json({ error: parsed.error }); return; }
  const created = await createCallDispatchNote({
    tenantId,
    authorId,
    kind: parsed.kind,
    body: parsed.body,
    customerId: parsed.customerId,
    propertyId: parsed.propertyId,
  });
  if (!created.ok) { res.status(created.status).json({ error: created.error }); return; }
  res.status(201).json(created.note);
});

export default router;
