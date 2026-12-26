import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { externalConnectionsTable } from "./externalAccess";
import { tenantsTable } from "./tenants";
import { usersTable } from "./users";

/**
 * Per-employee allow list. Missing keys are off. This is not a staff session.
 * View and edit keys keep their current meaning. Draft write stores
 * ai.draftWrite.<area> beside the view keys. Existing edit grants stay Write.
 */
export const aiEmployeeGrantsTable = pgTable("ai_employee_grants", {
  userId: integer("user_id").primaryKey().references(() => usersTable.id, { onDelete: "cascade" }),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id, { onDelete: "cascade" }),
  grants: jsonb("grants").notNull().default({}),
  /**
   * Job role from the existing staff role list, such as office_manager or technician.
   * This is a label for the work they do. It does not change users.role, which stays ai_employee,
   * and it does not grant staff login, office permissions, or code access.
   */
  jobRole: text("job_role"),
}, (table) => [
  index("ai_employee_grants_tenant_idx").on(table.tenantId),
]);

/**
 * Hash-only access code for one AI employee. The raw code is shown once at
 * create or rotate. The matching API code lives on the bound external connection.
 */
export const aiEmployeeAccessCodesTable = pgTable("ai_employee_access_codes", {
  employeeId: integer("employee_id").primaryKey().references(() => usersTable.id, { onDelete: "cascade" }),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull().references(() => externalConnectionsTable.id, { onDelete: "cascade" }),
  accessCodeHash: text("access_code_hash").notNull(),
  accessCodePrefix: text("access_code_prefix").notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  uniqueIndex("ai_employee_access_codes_hash_uidx").on(table.accessCodeHash),
  index("ai_employee_access_codes_tenant_idx").on(table.tenantId),
]);

/**
 * One business's key for an outside model provider.
 * The ciphertext is the only copy of the key. Responses never return it.
 */
export const aiProviderConnectionsTable = pgTable("ai_provider_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  label: text("label").notNull().default(""),
  apiKeyEncrypted: text("api_key_encrypted").notNull(),
  apiKeyHint: text("api_key_hint").notNull(),
  baseUrl: text("base_url"),
  enabled: boolean("enabled").notNull().default(true),
  createdByUserId: integer("created_by_user_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  uniqueIndex("ai_provider_connections_tenant_provider_uidx").on(table.tenantId, table.provider),
]);

/**
 * Company choice for AI-created records. Missing row means review everything.
 * Existing businesses are not rewritten.
 */
export const aiEmployeeSettingsTable = pgTable("ai_employee_settings", {
  tenantId: integer("tenant_id").primaryKey().references(() => tenantsTable.id, { onDelete: "cascade" }),
  autoAdd: boolean("auto_add").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

/**
 * A proposed customer, job, job price, invoice, estimate, or other AI change.
 * The payload uses the same fields as the live record. It is not a live row
 * until an admin approves it, unless the company turned automatic add on.
 * Draft write always stays pending until an employee approves it.
 */
export const aiEmployeeDraftsTable = pgTable("ai_employee_drafts", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id, { onDelete: "cascade" }),
  employeeId: integer("employee_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  status: text("status").notNull().default("pending"),
  payload: jsonb("payload").notNull().default({}),
  targetId: integer("target_id"),
  liveId: integer("live_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewedByUserId: integer("reviewed_by_user_id").references(() => usersTable.id),
}, (table) => [
  index("ai_employee_drafts_tenant_status_idx").on(table.tenantId, table.status),
]);

/**
 * Company playbook an AI employee follows. External playbooks are rules that
 * came from outside this app. Existing businesses start with no rows.
 */
export const aiEmployeeSopsTable = pgTable("ai_employee_sops", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id, { onDelete: "cascade" }),
  employeeId: integer("employee_id").references(() => usersTable.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  body: text("body").notNull(),
  category: text("category").notNull().default("general"),
  /** internal | external */
  source: text("source").notNull().default("internal"),
  createdByUserId: integer("created_by_user_id").references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("ai_employee_sops_tenant_idx").on(table.tenantId),
]);

/**
 * A missing-rule or I'm-lost question from an AI employee, plus other hub alerts.
 * An admin can save an answer and copy that answer into a playbook.
 */
export const aiEmployeeNotificationsTable = pgTable("ai_employee_notifications", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id, { onDelete: "cascade" }),
  employeeId: integer("employee_id").references(() => usersTable.id, { onDelete: "set null" }),
  /** missing_rule | lost | alert */
  kind: text("kind").notNull(),
  question: text("question").notNull(),
  answer: text("answer"),
  /** open | answered */
  status: text("status").notNull().default("open"),
  sopId: integer("sop_id").references(() => aiEmployeeSopsTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  answeredByUserId: integer("answered_by_user_id").references(() => usersTable.id),
}, (table) => [
  index("ai_employee_notifications_tenant_status_idx").on(table.tenantId, table.status),
]);
