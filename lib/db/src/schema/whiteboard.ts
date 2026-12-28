import { pgTable, text, serial, timestamp, integer, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";
import { usersTable } from "./users";
import { divisionsTable } from "./routing";

export const whiteboardNotesTable = pgTable("whiteboard_notes", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  /** company | division | personal */
  scope: text("scope").notNull(),
  divisionId: integer("division_id").references(() => divisionsTable.id),
  ownerUserId: integer("owner_user_id").references(() => usersTable.id),
  title: text("title").notNull().default(""),
  body: text("body").notNull(),
  color: text("color"),
  pinned: boolean("pinned").notNull().default(false),
  reminderAt: timestamp("reminder_at", { withTimezone: true }),
  reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true }),
  /** When false, the note is kept for later and nobody is notified. Existing rows stay true. */
  remindGroup: boolean("remind_group").notNull().default(true),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("whiteboard_notes_tenant_scope_idx").on(table.tenantId, table.scope, table.archivedAt),
]);

export const whiteboardNoteRecipientsTable = pgTable("whiteboard_note_recipients", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  noteId: integer("note_id").notNull().references(() => whiteboardNotesTable.id),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("whiteboard_note_recipients_note_user_uidx").on(table.noteId, table.userId),
  index("whiteboard_note_recipients_user_idx").on(table.tenantId, table.userId),
]);

export const whiteboardNoteRepliesTable = pgTable("whiteboard_note_replies", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  noteId: integer("note_id").notNull().references(() => whiteboardNotesTable.id),
  authorId: integer("author_id").notNull().references(() => usersTable.id),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("whiteboard_note_replies_note_idx").on(table.noteId, table.createdAt),
]);

export type WhiteboardNote = typeof whiteboardNotesTable.$inferSelect;
export type WhiteboardNoteRecipient = typeof whiteboardNoteRecipientsTable.$inferSelect;
export type WhiteboardNoteReply = typeof whiteboardNoteRepliesTable.$inferSelect;
