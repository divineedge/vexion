import { pgTable, text, serial, timestamp, integer, boolean, index } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";

/** People who may work here later. They are not customers and not employees. */
export const prospectivePeopleTable = pgTable("prospective_people", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  name: text("name").notNull(),
  phone: text("phone"),
  email: text("email"),
  receiveTexts: boolean("receive_texts").notNull().default(true),
  receiveEmails: boolean("receive_emails").notNull().default(true),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("prospective_people_tenant_idx").on(t.tenantId),
]);

export type ProspectivePerson = typeof prospectivePeopleTable.$inferSelect;

/** One-time links that turn a marketing text or email choice off. */
export const outreachPreferenceLinksTable = pgTable("outreach_preference_links", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  tokenHash: text("token_hash").notNull().unique(),
  channel: text("channel").notNull(),
  customerId: integer("customer_id"),
  prospectivePersonId: integer("prospective_person_id"),
  broadcastId: integer("broadcast_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("outreach_preference_links_tenant_idx").on(t.tenantId),
]);

export type OutreachPreferenceLink = typeof outreachPreferenceLinksTable.$inferSelect;
