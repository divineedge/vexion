import { db, whiteboardNotesTable, whiteboardNoteRecipientsTable, taskNotificationsTable } from "@workspace/db";
import { and, eq, isNotNull, isNull, lte } from "drizzle-orm";
import { logger } from "./logger";

export async function processWhiteboardReminders(now = new Date()): Promise<number> {
  const due = await db.select().from(whiteboardNotesTable).where(and(
    isNotNull(whiteboardNotesTable.reminderAt),
    isNull(whiteboardNotesTable.reminderSentAt),
    isNull(whiteboardNotesTable.archivedAt),
    eq(whiteboardNotesTable.remindGroup, true),
    lte(whiteboardNotesTable.reminderAt, now),
  ));
  let sent = 0;
  for (const note of due) {
    const [claimed] = await db.update(whiteboardNotesTable)
      .set({ reminderSentAt: now })
      .where(and(eq(whiteboardNotesTable.id, note.id), isNull(whiteboardNotesTable.reminderSentAt)))
      .returning({ id: whiteboardNotesTable.id });
    if (!claimed) continue;
    const recipients = await db.select({ userId: whiteboardNoteRecipientsTable.userId })
      .from(whiteboardNoteRecipientsTable)
      .where(eq(whiteboardNoteRecipientsTable.noteId, note.id));
    const recipientIds = new Set<number>([note.createdById, ...recipients.map((row) => row.userId)]);
    const title = note.title.trim() || note.body.slice(0, 80);
    await Promise.all([...recipientIds].map((recipientUserId) => db.insert(taskNotificationsTable).values({
      tenantId: note.tenantId,
      recipientUserId,
      taskId: null,
      type: "note_reminder",
      message: `Reminder: ${title}`,
      linkPath: `/whiteboard?noteId=${note.id}`,
      isRead: false,
    })));
    sent += 1;
  }
  return sent;
}

export function startWhiteboardReminderScheduler(): void {
  const tick = () => {
    void processWhiteboardReminders().catch((error) => {
      logger.error({ err: error }, "Whiteboard reminder scan failed");
    });
  };
  tick();
  setInterval(tick, 60_000);
}
