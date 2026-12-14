import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";
import { usersTable } from "./users";

/** Per-employee allow list. Missing keys are off. This is not a staff session. */
export const aiEmployeeGrantsTable = pgTable("ai_employee_grants", {
  userId: integer("user_id").primaryKey().references(() => usersTable.id, { onDelete: "cascade" }),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id, { onDelete: "cascade" }),
  grants: jsonb("grants").notNull().default({}),
}, (table) => [
  index("ai_employee_grants_tenant_idx").on(table.tenantId),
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
