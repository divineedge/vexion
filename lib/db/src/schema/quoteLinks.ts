import { pgTable, serial, integer, text, timestamp, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";
import { usersTable } from "./users";

export const quoteLinksTable = pgTable("quote_links", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  code: text("code").notNull(),
  name: text("name").notNull(),
  channel: text("channel").notNull(),
  purpose: text("purpose").notNull().default("quote"),
  formTemplateId: integer("form_template_id"),
  active: boolean("active").notNull().default(true),
  openCount: integer("open_count").notNull().default(0),
  createdBy: integer("created_by").references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("quote_links_code_key").on(table.code),
  index("quote_links_tenant_idx").on(table.tenantId, table.id),
]);
