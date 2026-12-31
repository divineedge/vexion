import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  staffMessageConversationsTable,
  staffMessageReadsTable,
  staffMessagesTable,
  usersTable,
} from "@workspace/db";
import { AI_EMPLOYEE_ROLE } from "./roles";

function staffPairKey(userA: number, userB: number): string {
  return userA < userB ? `staff:${userA}:${userB}` : `staff:${userB}:${userA}`;
}

function staffConversationPair(
  conversation: typeof staffMessageConversationsTable.$inferSelect,
): [number, number] | null {
  if (conversation.audienceType !== "staff") return null;
  const scoped = /^staff:(\d+):sender:(\d+)$/.exec(conversation.audienceKey);
  if (scoped) return [Number(scoped[2]), Number(scoped[1])];
  const canonical = /^staff:(\d+):(\d+)$/.exec(conversation.audienceKey);
  if (canonical) return [Number(canonical[1]), Number(canonical[2])];
  if (Number.isInteger(conversation.audienceId) && Number.isInteger(conversation.createdBy)) {
    return [conversation.createdBy, conversation.audienceId as number];
  }
  return null;
}

function sameStaffPair(pair: [number, number] | null, userA: number, userB: number): boolean {
  if (!pair) return false;
  const left = pair[0] < pair[1] ? pair : [pair[1], pair[0]];
  const right = userA < userB ? [userA, userB] : [userB, userA];
  return left[0] === right[0] && left[1] === right[1];
}

async function staffPairConversations(tenantId: number, userA: number, userB: number) {
  const conversations = await db.select().from(staffMessageConversationsTable).where(and(
    eq(staffMessageConversationsTable.tenantId, tenantId),
    eq(staffMessageConversationsTable.audienceType, "staff"),
  ));
  return conversations
    .filter((conversation) => sameStaffPair(staffConversationPair(conversation), userA, userB))
    .sort((left, right) => {
      const leftCanonical = left.audienceKey === staffPairKey(userA, userB) ? 1 : 0;
      const rightCanonical = right.audienceKey === staffPairKey(userA, userB) ? 1 : 0;
      return rightCanonical - leftCanonical || right.updatedAt.getTime() - left.updatedAt.getTime() || right.id - left.id;
    });
}

async function conversationMembers(
  tenantId: number,
  conversation: typeof staffMessageConversationsTable.$inferSelect,
): Promise<number[]> {
  const pair = staffConversationPair(conversation);
  if (!pair) return [];
  const ids = [...new Set(pair)];
  const active = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true), inArray(usersTable.id, ids)));
  return active.map((row) => row.id);
}

async function getOrCreateDirectConversation(tenantId: number, senderId: number, recipientId: number, recipientName: string) {
  const existingPair = await staffPairConversations(tenantId, senderId, recipientId);
  if (existingPair[0]) return existingPair[0];
  const audienceKey = staffPairKey(senderId, recipientId);
  const [existing] = await db.select().from(staffMessageConversationsTable).where(and(
    eq(staffMessageConversationsTable.tenantId, tenantId),
    eq(staffMessageConversationsTable.audienceKey, audienceKey),
  )).limit(1);
  if (existing) return existing;
  const [created] = await db.insert(staffMessageConversationsTable).values({
    tenantId,
    audienceType: "staff",
    audienceId: recipientId,
    audienceKey,
    title: recipientName,
    createdBy: senderId,
  }).onConflictDoNothing().returning();
  return created ?? (await db.select().from(staffMessageConversationsTable).where(and(
    eq(staffMessageConversationsTable.tenantId, tenantId),
    eq(staffMessageConversationsTable.audienceKey, audienceKey),
  )).limit(1))[0];
}

async function notifyDirectStaffMessage(
  tenantId: number,
  senderId: number,
  conversation: typeof staffMessageConversationsTable.$inferSelect,
  message: typeof staffMessagesTable.$inferSelect,
) {
  const members = await conversationMembers(tenantId, conversation);
  const [sender] = await db.select({ name: usersTable.name }).from(usersTable)
    .where(and(eq(usersTable.id, senderId), eq(usersTable.tenantId, tenantId))).limit(1);
  void import("./staffWebPush").then(({ notifyStaffAlertPhones }) => notifyStaffAlertPhones({
    tenantId,
    recipientUserIds: members.filter((id) => id !== senderId),
    eventKey: `staff-message:${message.id}`,
    title: sender?.name ?? "New staff message",
    body: message.body,
    url: "/staff-messages",
    data: { type: "staff_message", route: "messages", conversationId: conversation.id },
  }));
}

export function readStaffRecipientId(input: Record<string, unknown> | undefined): number | null {
  if (!input) return null;
  for (const key of ["threadUserId", "audienceId", "recipientId", "toUserId", "staffId"]) {
    const parsed = typeof input[key] === "number" ? input[key] : typeof input[key] === "string" ? Number(input[key]) : NaN;
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export async function listStaffConversationsForUser(tenantId: number, userId: number) {
  const conversations = await db.select({
    id: staffMessageConversationsTable.id,
    title: staffMessageConversationsTable.title,
    audienceType: staffMessageConversationsTable.audienceType,
    audienceId: staffMessageConversationsTable.audienceId,
    audienceKey: staffMessageConversationsTable.audienceKey,
    createdBy: staffMessageConversationsTable.createdBy,
  }).from(staffMessageConversationsTable).where(eq(staffMessageConversationsTable.tenantId, tenantId));
  return conversations
    .filter((conversation) => {
      const pair = staffConversationPair(conversation as typeof staffMessageConversationsTable.$inferSelect);
      return pair?.includes(userId) === true;
    })
    .map((conversation) => ({
      id: conversation.id,
      title: conversation.title,
      audienceType: conversation.audienceType,
      audienceId: conversation.audienceId,
      audienceKey: conversation.audienceKey,
      createdBy: conversation.createdBy,
    }));
}

export async function listStaffMessageRecipients(tenantId: number, senderId: number) {
  const rows = await db.select({
    id: usersTable.id, name: usersTable.name, role: usersTable.role,
  }).from(usersTable).where(and(
    eq(usersTable.tenantId, tenantId),
    eq(usersTable.isActive, true),
  ));
  return rows
    .filter((row) => row.id !== senderId && row.role !== AI_EMPLOYEE_ROLE)
    .map((row) => ({ id: row.id, name: row.name }));
}

export async function sendDirectStaffMessage(input: {
  tenantId: number;
  senderId: number;
  recipientId: number;
  body: string;
  clientMessageId?: string;
}): Promise<{ ok: true; messageId: number; conversationId: number } | { ok: false; status: number; error: string }> {
  const body = input.body.trim();
  if (!body) return { ok: false, status: 400, error: "body is required" };
  if (body.length > 4000) return { ok: false, status: 400, error: "Message must be 4000 characters or fewer" };
  if (input.recipientId === input.senderId) return { ok: false, status: 400, error: "Choose another staff member" };
  const [recipient] = await db.select({
    id: usersTable.id, name: usersTable.name, role: usersTable.role, isActive: usersTable.isActive,
  }).from(usersTable).where(and(
    eq(usersTable.id, input.recipientId),
    eq(usersTable.tenantId, input.tenantId),
  )).limit(1);
  if (!recipient || !recipient.isActive) return { ok: false, status: 404, error: "Staff member not found" };
  if (recipient.role === AI_EMPLOYEE_ROLE) return { ok: false, status: 400, error: "Choose a staff member" };
  const [sender] = await db.select({ id: usersTable.id }).from(usersTable).where(and(
    eq(usersTable.id, input.senderId),
    eq(usersTable.tenantId, input.tenantId),
    eq(usersTable.isActive, true),
  )).limit(1);
  if (!sender) return { ok: false, status: 404, error: "Sender not found" };

  const conversation = await getOrCreateDirectConversation(input.tenantId, input.senderId, recipient.id, recipient.name);
  if (!conversation) return { ok: false, status: 500, error: "Unable to create staff conversation" };
  const clientMessageId = input.clientMessageId && input.clientMessageId.length >= 8
    ? input.clientMessageId.slice(0, 100)
    : `ai-${randomBytes(12).toString("hex")}`;
  const [inserted] = await db.insert(staffMessagesTable).values({
    tenantId: input.tenantId,
    threadUserId: conversation.createdBy,
    conversationId: conversation.id,
    senderId: input.senderId,
    body,
    clientMessageId,
  }).returning();
  if (!inserted) return { ok: false, status: 500, error: "Unable to create message" };
  await db.insert(staffMessageReadsTable).values({ messageId: inserted.id, userId: input.senderId }).onConflictDoNothing();
  await db.update(staffMessageConversationsTable).set({ updatedAt: new Date() })
    .where(eq(staffMessageConversationsTable.id, conversation.id));
  await notifyDirectStaffMessage(input.tenantId, input.senderId, conversation, inserted);
  return { ok: true, messageId: inserted.id, conversationId: conversation.id };
}

export async function replyStaffConversation(input: {
  tenantId: number;
  senderId: number;
  conversationId: number;
  body: string;
}): Promise<{ ok: true; messageId: number; conversationId: number } | { ok: false; status: number; error: string }> {
  const [conversation] = await db.select().from(staffMessageConversationsTable).where(and(
    eq(staffMessageConversationsTable.id, input.conversationId),
    eq(staffMessageConversationsTable.tenantId, input.tenantId),
  )).limit(1);
  if (!conversation) return { ok: false, status: 404, error: "Staff conversation not found" };
  const members = await conversationMembers(input.tenantId, conversation);
  if (!members.includes(input.senderId)) return { ok: false, status: 404, error: "Staff conversation not found" };
  const pair = staffConversationPair(conversation);
  const recipientId = pair?.find((id) => id !== input.senderId);
  if (!recipientId) return { ok: false, status: 400, error: "Choose a staff member" };
  return sendDirectStaffMessage({
    tenantId: input.tenantId,
    senderId: input.senderId,
    recipientId,
    body: input.body,
  });
}
