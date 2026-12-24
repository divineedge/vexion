import { pgTable, text, serial, timestamp, integer, boolean, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";
import { usersTable } from "./users";
import { divisionsTable } from "./routing";
import { internalTasksTable } from "./internalTasks";

export const operatingSettingsTable = pgTable("operating_settings", {
  tenantId: integer("tenant_id").primaryKey().references(() => tenantsTable.id),
  hiddenItems: jsonb("hidden_items").$type<string[]>().notNull().default([]),
  customLabels: jsonb("custom_labels").$type<Record<string, string>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const operatingDirectionTable = pgTable("operating_direction", {
  tenantId: integer("tenant_id").primaryKey().references(() => tenantsTable.id),
  coreValues: jsonb("core_values").$type<string[]>().notNull().default([]),
  coreFocusPurpose: text("core_focus_purpose").notNull().default(""),
  coreFocusNiche: text("core_focus_niche").notNull().default(""),
  tenYearTarget: text("ten_year_target").notNull().default(""),
  fiveYearPicture: text("five_year_picture").notNull().default(""),
  threeYearPicture: text("three_year_picture").notNull().default(""),
  oneYearPlan: text("one_year_plan").notNull().default(""),
  marketingTargetMarket: text("marketing_target_market").notNull().default(""),
  marketingDifferences: text("marketing_differences").notNull().default(""),
  marketingProcess: text("marketing_process").notNull().default(""),
  marketingPromise: text("marketing_promise").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const operatingCoreFocusTable = pgTable("operating_core_focus", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  /** division | person */
  level: text("level").notNull(),
  divisionId: integer("division_id").references(() => divisionsTable.id),
  userId: integer("user_id").references(() => usersTable.id),
  purpose: text("purpose").notNull().default(""),
  niche: text("niche").notNull().default(""),
  sharedWithManager: boolean("shared_with_manager").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const operatingPrioritiesTable = pgTable("operating_priorities", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  title: text("title").notNull(),
  ownerUserId: integer("owner_user_id").references(() => usersTable.id),
  quarter: text("quarter").notNull(),
  doneDefinition: text("done_definition").notNull().default(""),
  /** on_track | off_track | done | not_done */
  status: text("status").notNull().default("on_track"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("operating_priorities_tenant_quarter_idx").on(table.tenantId, table.quarter),
]);

export const operatingIssuesTable = pgTable("operating_issues", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  title: text("title").notNull(),
  details: text("details").notNull().default(""),
  /** short_term | long_term */
  horizon: text("horizon").notNull().default("short_term"),
  /** open | solved */
  status: text("status").notNull().default("open"),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("operating_issues_tenant_idx").on(table.tenantId, table.status),
]);

export const operatingMeetingsTable = pgTable("operating_meetings", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  title: text("title").notNull().default("Weekly meeting"),
  meetingDate: text("meeting_date").notNull(),
  notes: text("notes").notNull().default(""),
  transcript: text("transcript").notNull().default(""),
  rating: integer("rating"),
  attendeeIds: jsonb("attendee_ids").$type<number[]>().notNull().default([]),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("operating_meetings_tenant_date_idx").on(table.tenantId, table.meetingDate),
]);

export const operatingAssignmentsTable = pgTable("operating_assignments", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  meetingId: integer("meeting_id").references(() => operatingMeetingsTable.id),
  taskId: integer("task_id").references(() => internalTasksTable.id),
  title: text("title").notNull(),
  assignedToUserId: integer("assigned_to_user_id").references(() => usersTable.id),
  dueDate: text("due_date"),
  /** draft | open | done */
  status: text("status").notNull().default("draft"),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("operating_assignments_meeting_idx").on(table.tenantId, table.meetingId),
  index("operating_assignments_task_idx").on(table.taskId),
]);

export const operatingCheckupsTable = pgTable("operating_checkups", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  year: integer("year").notNull(),
  answers: jsonb("answers").$type<Record<string, number>>().notNull().default({}),
  notes: text("notes").notNull().default(""),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  uniqueIndex("operating_checkups_tenant_year_uidx").on(table.tenantId, table.year),
]);
