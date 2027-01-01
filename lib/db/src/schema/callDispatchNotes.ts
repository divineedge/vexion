import { pgTable, text, serial, timestamp, integer, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tenantsTable } from "./tenants";
import { usersTable } from "./users";
import { customersTable } from "./customers";
import { propertiesTable } from "./properties";

/** Rolling call and dispatch notes. Each row is kept; a later note never overwrites an earlier one. */
export const callDispatchNotesTable = pgTable("call_dispatch_notes", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  authorId: integer("author_id").notNull().references(() => usersTable.id),
  customerId: integer("customer_id").notNull().references(() => customersTable.id),
  /** Set when the note is about a property. Null means the note is on the customer. */
  propertyId: integer("property_id").references(() => propertiesTable.id),
  /** 'call' or 'dispatch' */
  kind: text("kind").notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("call_dispatch_notes_tenant_customer_idx").on(table.tenantId, table.customerId, table.createdAt),
  index("call_dispatch_notes_tenant_property_idx").on(table.tenantId, table.propertyId, table.createdAt),
]);

export const insertCallDispatchNoteSchema = createInsertSchema(callDispatchNotesTable).omit({
  id: true, createdAt: true,
});
export type InsertCallDispatchNote = z.infer<typeof insertCallDispatchNoteSchema>;
export type CallDispatchNote = typeof callDispatchNotesTable.$inferSelect;
