import { db, jobMessageReadsTable, staffMessageReadsTable } from "@workspace/db";
import { inArray } from "drizzle-orm";

type MessageRef = { id: number; senderId: number };

function firstSeenAt(
  messages: MessageRef[],
  reads: Array<{ messageId: number; userId: number; readAt: Date }>,
): Map<number, string | null> {
  const senderById = new Map(messages.map(message => [message.id, message.senderId]));
  const seen = new Map<number, string | null>(messages.map(message => [message.id, null]));
  for (const read of reads) {
    if (read.userId === senderById.get(read.messageId)) continue;
    const iso = read.readAt.toISOString();
    const current = seen.get(read.messageId);
    if (!current || iso < current) seen.set(read.messageId, iso);
  }
  return seen;
}

/** First time someone other than the sender opened the staff message. Null until that happens. */
export async function staffMessageSeenAt(messages: MessageRef[]): Promise<Map<number, string | null>> {
  if (!messages.length) return new Map();
  const reads = await db.select({
    messageId: staffMessageReadsTable.messageId,
    userId: staffMessageReadsTable.userId,
    readAt: staffMessageReadsTable.readAt,
  }).from(staffMessageReadsTable).where(inArray(staffMessageReadsTable.messageId, messages.map(message => message.id)));
  return firstSeenAt(messages, reads);
}

/** First time someone other than the sender opened the job staff message. Null until that happens. */
export async function jobMessageSeenAt(messages: MessageRef[]): Promise<Map<number, string | null>> {
  if (!messages.length) return new Map();
  const reads = await db.select({
    messageId: jobMessageReadsTable.messageId,
    userId: jobMessageReadsTable.userId,
    readAt: jobMessageReadsTable.readAt,
  }).from(jobMessageReadsTable).where(inArray(jobMessageReadsTable.messageId, messages.map(message => message.id)));
  return firstSeenAt(messages, reads);
}
