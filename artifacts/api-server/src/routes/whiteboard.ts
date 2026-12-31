import { Router, type IRouter } from "express";
import {
  db, whiteboardNotesTable, whiteboardNoteRecipientsTable, whiteboardNoteRepliesTable,
  usersTable, divisionsTable, crewMembersTable, taskNotificationsTable,
} from "@workspace/db";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { ADMIN_ROLES, getCallerRole } from "../lib/roles";

const router: IRouter = Router();

type Note = typeof whiteboardNotesTable.$inferSelect;

function asId(value: unknown): number | null {
  const id = typeof value === "number" ? value : parseInt(String(value ?? ""), 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function asIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(asId).filter((id): id is number => id != null))];
}

async function divisionIdsForUser(tenantId: number, userId: number, role: string): Promise<number[]> {
  const divisions = await db.select().from(divisionsTable).where(and(eq(divisionsTable.tenantId, tenantId), eq(divisionsTable.isArchived, 0)));
  if (ADMIN_ROLES.has(role) || role === "company_owner") return divisions.map((row) => row.id);
  const memberships = await db.select({ crewId: crewMembersTable.crewId }).from(crewMembersTable)
    .where(and(eq(crewMembersTable.tenantId, tenantId), eq(crewMembersTable.userId, userId)));
  const crewIds = new Set(memberships.map((row) => row.crewId));
  return divisions.filter((division) => {
    const technicians = Array.isArray(division.technicianIds) ? division.technicianIds as number[] : [];
    const crews = Array.isArray(division.crewIds) ? division.crewIds as number[] : [];
    return technicians.includes(userId) || crews.some((crewId) => crewIds.has(crewId));
  }).map((row) => row.id);
}

async function canSeeNote(note: Note, tenantId: number, userId: number, role: string, recipientNoteIds: Set<number>): Promise<boolean> {
  if (note.tenantId !== tenantId) return false;
  if (recipientNoteIds.has(note.id) || note.createdById === userId) return true;
  if (note.scope === "company") return true;
  if (note.scope === "personal") return note.ownerUserId === userId;
  if (note.scope === "division" && note.divisionId) {
    const ids = await divisionIdsForUser(tenantId, userId, role);
    return ids.includes(note.divisionId);
  }
  return false;
}

async function notifyUsers(tenantId: number, userIds: number[], type: string, message: string, noteId: number) {
  const unique = [...new Set(userIds.filter((id) => id > 0))];
  if (!unique.length) return;
  await db.insert(taskNotificationsTable).values(unique.map((recipientUserId) => ({
    tenantId,
    recipientUserId,
    taskId: null,
    type,
    message,
    linkPath: `/whiteboard?noteId=${noteId}`,
    isRead: false,
  })));
}

async function enrichNotes(tenantId: number, notes: Note[]) {
  const noteIds = notes.map((note) => note.id);
  const userIds = [...new Set(notes.map((note) => note.createdById))];
  const users = userIds.length
    ? await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(eq(usersTable.tenantId, tenantId))
    : [];
  const userMap = new Map(users.map((user) => [user.id, user.name]));
  const recipients = noteIds.length
    ? await db.select().from(whiteboardNoteRecipientsTable).where(inArray(whiteboardNoteRecipientsTable.noteId, noteIds))
    : [];
  const replies = noteIds.length
    ? await db.select().from(whiteboardNoteRepliesTable).where(inArray(whiteboardNoteRepliesTable.noteId, noteIds)).orderBy(whiteboardNoteRepliesTable.createdAt)
    : [];
  return notes.map((note) => ({
    ...note,
    reminderAt: note.reminderAt?.toISOString() ?? null,
    reminderSentAt: note.reminderSentAt?.toISOString() ?? null,
    archivedAt: note.archivedAt?.toISOString() ?? null,
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
    createdByName: userMap.get(note.createdById) ?? null,
    recipients: recipients.filter((row) => row.noteId === note.id).map((row) => ({
      userId: row.userId,
      name: userMap.get(row.userId) ?? users.find((user) => user.id === row.userId)?.name ?? null,
    })),
    replies: replies.filter((row) => row.noteId === note.id).map((row) => ({
      id: row.id,
      authorId: row.authorId,
      authorName: userMap.get(row.authorId) ?? users.find((user) => user.id === row.authorId)?.name ?? null,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
    })),
  }));
}

router.get("/whiteboard/boards", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  const divisionIds = await divisionIdsForUser(tenantId, userId, role);
  const divisions = divisionIds.length
    ? await db.select({ id: divisionsTable.id, name: divisionsTable.name }).from(divisionsTable)
      .where(and(eq(divisionsTable.tenantId, tenantId), inArray(divisionsTable.id, divisionIds)))
    : [];
  res.json({
    company: true,
    personal: true,
    divisions,
  });
});

router.get("/whiteboard/notes", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  const scope = typeof req.query.scope === "string" ? req.query.scope : "company";
  const divisionId = asId(req.query.divisionId);
  const includeArchived = req.query.archived === "1";
  const inbox = req.query.inbox === "1";
  const all = scope === "all";

  const recipientRows = await db.select({ noteId: whiteboardNoteRecipientsTable.noteId })
    .from(whiteboardNoteRecipientsTable)
    .where(and(eq(whiteboardNoteRecipientsTable.tenantId, tenantId), eq(whiteboardNoteRecipientsTable.userId, userId)));
  const recipientNoteIds = new Set(recipientRows.map((row) => row.noteId));

  const rows = await db.select().from(whiteboardNotesTable)
    .where(and(eq(whiteboardNotesTable.tenantId, tenantId), includeArchived ? undefined : isNull(whiteboardNotesTable.archivedAt)))
    .orderBy(
      ...(all
        ? [desc(whiteboardNotesTable.createdAt), desc(whiteboardNotesTable.id)]
        : [desc(whiteboardNotesTable.pinned), desc(whiteboardNotesTable.createdAt)]),
    );

  const visible: Note[] = [];
  for (const note of rows) {
    if (!(await canSeeNote(note, tenantId, userId, role, recipientNoteIds))) continue;
    if (all) {
      visible.push(note);
      continue;
    }
    if (inbox) {
      if (recipientNoteIds.has(note.id)) visible.push(note);
      continue;
    }
    if (scope === "company" && note.scope === "company") visible.push(note);
    else if (scope === "personal" && note.scope === "personal" && note.ownerUserId === userId) visible.push(note);
    else if (scope === "division" && note.scope === "division" && note.divisionId === divisionId) visible.push(note);
  }
  res.json({ notes: await enrichNotes(tenantId, visible) });
});

router.get("/whiteboard/notes/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid note" }); return; }
  const [note] = await db.select().from(whiteboardNotesTable).where(and(eq(whiteboardNotesTable.id, id), eq(whiteboardNotesTable.tenantId, tenantId)));
  if (!note) { res.status(404).json({ error: "Note not found" }); return; }
  const recipientRows = await db.select({ noteId: whiteboardNoteRecipientsTable.noteId })
    .from(whiteboardNoteRecipientsTable)
    .where(and(eq(whiteboardNoteRecipientsTable.noteId, id), eq(whiteboardNoteRecipientsTable.userId, userId)));
  if (!(await canSeeNote(note, tenantId, userId, role, new Set(recipientRows.map((row) => row.noteId))))) {
    res.status(404).json({ error: "Note not found" });
    return;
  }
  const [enriched] = await enrichNotes(tenantId, [note]);
  const { markWhiteboardNoteSeen } = await import("../lib/staffAlerts");
  await markWhiteboardNoteSeen(tenantId, userId, id);
  res.json(enriched);
});

router.post("/whiteboard/notes", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const scope = req.body?.scope === "division" || req.body?.scope === "personal" ? req.body.scope : "company";
  const divisionId = asId(req.body?.divisionId);
  if (!body) { res.status(400).json({ error: "Note text is required" }); return; }
  if (scope === "division") {
    if (!divisionId) { res.status(400).json({ error: "Choose a division" }); return; }
    const allowed = await divisionIdsForUser(tenantId, userId, role);
    if (!allowed.includes(divisionId)) { res.status(403).json({ error: "You cannot add a note to that division" }); return; }
  }
  const reminderAt = typeof req.body?.reminderAt === "string" && req.body.reminderAt ? new Date(req.body.reminderAt) : null;
  if (reminderAt && Number.isNaN(reminderAt.getTime())) { res.status(400).json({ error: "Reminder time is invalid" }); return; }
  const remindGroup = req.body?.remindGroup !== false;

  const [note] = await db.insert(whiteboardNotesTable).values({
    tenantId,
    scope,
    divisionId: scope === "division" ? divisionId : null,
    ownerUserId: scope === "personal" ? userId : null,
    title,
    body,
    color: typeof req.body?.color === "string" ? req.body.color.slice(0, 20) : null,
    pinned: req.body?.pinned === true,
    reminderAt,
    remindGroup,
    createdById: userId,
  }).returning();

  const recipientIds = asIds(req.body?.recipientIds).filter((id) => id !== userId);
  if (recipientIds.length) {
    const people = await db.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true), inArray(usersTable.id, recipientIds)));
    const valid = people.map((person) => person.id);
    if (valid.length) {
      await db.insert(whiteboardNoteRecipientsTable).values(valid.map((recipientId) => ({ tenantId, noteId: note.id, userId: recipientId })));
      const [author] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId));
      await notifyUsers(tenantId, valid, "note_sent", `${author?.name ?? "Someone"} sent you a whiteboard message: ${(title || body).slice(0, 80)}`, note.id);
    }
  }

  if (scope === "personal" && note.ownerUserId && note.ownerUserId !== userId) {
    await notifyUsers(tenantId, [note.ownerUserId], "note_added", "A note was added for you", note.id);
  }

  const [enriched] = await enrichNotes(tenantId, [note]);
  res.status(201).json(enriched);
});

router.patch("/whiteboard/notes/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid note" }); return; }
  const [note] = await db.select().from(whiteboardNotesTable).where(and(eq(whiteboardNotesTable.id, id), eq(whiteboardNotesTable.tenantId, tenantId)));
  if (!note) { res.status(404).json({ error: "Note not found" }); return; }
  const canEdit = note.createdById === userId || ADMIN_ROLES.has(role) || (note.scope === "personal" && note.ownerUserId === userId);
  if (!canEdit) { res.status(403).json({ error: "You can edit only your own notes" }); return; }

  const updates: Partial<typeof whiteboardNotesTable.$inferInsert> = {};
  if (typeof req.body?.title === "string") updates.title = req.body.title.trim();
  if (typeof req.body?.body === "string" && req.body.body.trim()) updates.body = req.body.body.trim();
  if (typeof req.body?.color === "string" || req.body?.color === null) updates.color = req.body.color;
  if (typeof req.body?.pinned === "boolean") updates.pinned = req.body.pinned;
  if (req.body?.reminderAt === null) {
    updates.reminderAt = null;
    updates.reminderSentAt = null;
  } else if (typeof req.body?.reminderAt === "string") {
    const reminderAt = new Date(req.body.reminderAt);
    if (Number.isNaN(reminderAt.getTime())) { res.status(400).json({ error: "Reminder time is invalid" }); return; }
    updates.reminderAt = reminderAt;
    updates.reminderSentAt = null;
  }
  if (typeof req.body?.remindGroup === "boolean") updates.remindGroup = req.body.remindGroup;
  if (req.body?.archived === true) updates.archivedAt = new Date();
  if (req.body?.archived === false) updates.archivedAt = null;

  const [updated] = Object.keys(updates).length
    ? await db.update(whiteboardNotesTable).set(updates).where(and(eq(whiteboardNotesTable.id, id), eq(whiteboardNotesTable.tenantId, tenantId))).returning()
    : [note];

  if (Array.isArray(req.body?.recipientIds)) {
    const recipientIds = asIds(req.body.recipientIds).filter((recipientId) => recipientId !== userId);
    const existing = await db.select().from(whiteboardNoteRecipientsTable).where(eq(whiteboardNoteRecipientsTable.noteId, id));
    const existingIds = new Set(existing.map((row) => row.userId));
    const people = recipientIds.length
      ? await db.select({ id: usersTable.id }).from(usersTable).where(and(eq(usersTable.tenantId, tenantId), inArray(usersTable.id, recipientIds)))
      : [];
    const valid = people.map((person) => person.id);
    const added = valid.filter((recipientId) => !existingIds.has(recipientId));
    if (added.length) {
      await db.insert(whiteboardNoteRecipientsTable).values(added.map((recipientId) => ({ tenantId, noteId: id, userId: recipientId })));
      const [author] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId));
      await notifyUsers(tenantId, added, "note_sent", `${author?.name ?? "Someone"} sent you a whiteboard message: ${(updated.title || updated.body).slice(0, 80)}`, id);
    }
  }

  const [enriched] = await enrichNotes(tenantId, [updated]);
  res.json(enriched);
});

router.post("/whiteboard/notes/:id/replies", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  const id = asId(req.params.id);
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (!id || !body) { res.status(400).json({ error: "Reply text is required" }); return; }
  const [note] = await db.select().from(whiteboardNotesTable).where(and(eq(whiteboardNotesTable.id, id), eq(whiteboardNotesTable.tenantId, tenantId)));
  if (!note) { res.status(404).json({ error: "Note not found" }); return; }
  const recipientRows = await db.select({ noteId: whiteboardNoteRecipientsTable.noteId })
    .from(whiteboardNoteRecipientsTable)
    .where(and(eq(whiteboardNoteRecipientsTable.noteId, id), eq(whiteboardNoteRecipientsTable.userId, userId)));
  if (!(await canSeeNote(note, tenantId, userId, role, new Set(recipientRows.map((row) => row.noteId))))) {
    res.status(404).json({ error: "Note not found" });
    return;
  }
  await db.insert(whiteboardNoteRepliesTable).values({ tenantId, noteId: id, authorId: userId, body });
  const recipientRowsForAlert = await db.select({ userId: whiteboardNoteRecipientsTable.userId })
    .from(whiteboardNoteRecipientsTable)
    .where(eq(whiteboardNoteRecipientsTable.noteId, id));
  const commentTargets = new Set<number>();
  if (note.createdById !== userId) commentTargets.add(note.createdById);
  if (note.ownerUserId && note.ownerUserId !== userId) commentTargets.add(note.ownerUserId);
  for (const row of recipientRowsForAlert) {
    if (row.userId !== userId) commentTargets.add(row.userId);
  }
  if (commentTargets.size) {
    const [author] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId));
    await notifyUsers(
      tenantId,
      [...commentTargets],
      "note_comment",
      `${author?.name ?? "Someone"} commented on a note: ${body.slice(0, 80)}`,
      id,
    );
  }
  const [enriched] = await enrichNotes(tenantId, [note]);
  res.status(201).json(enriched);
});

export default router;
