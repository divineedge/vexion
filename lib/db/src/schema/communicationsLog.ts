import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tenantsTable } from "./tenants";
import { customersTable } from "./customers";

export const communicationsLogTable = pgTable("communications_log", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  customerId: integer("customer_id").references(() => customersTable.id),
  /** 'inbound' | 'outbound' */
  direction: text("direction").notNull(),
  /** 'sms' | 'email' */
  channel: text("channel").notNull(),
  fromAddress: text("from_address"),
  toAddress: text("to_address"),
  subject: text("subject"),
  body: text("body").notNull(),
  /** 'queued' | 'scheduled' | 'sending' | 'sent' | 'delivered' | 'failed' | 'received' | 'recorded' | 'cancelled' */
  status: text("status").notNull().default("queued"),
  /** External message ID from the provider */
  externalId: text("external_id"),
  /** Error message when status='failed' */
  errorNote: text("error_note"),
  /** 'reminder_7d' | 'reminder_24h' | 'manual' | 'marketing' */
  messageType: text("message_type").notNull().default("manual"),
  /** Job this message is associated with, if any */
  jobId: integer("job_id"),
  /** When set, a scheduled text or email waits until this time. */
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  /** Tracking image token for outbound customer email. Null when the send was not tracked. */
  openToken: text("open_token"),
  openCount: integer("open_count").notNull().default(0),
  firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
  lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
  clickCount: integer("click_count").notNull().default(0),
  firstClickedAt: timestamp("first_clicked_at", { withTimezone: true }),
  lastClickedAt: timestamp("last_clicked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertCommunicationsLogSchema = createInsertSchema(communicationsLogTable).omit({ id: true, createdAt: true });
export type InsertCommunicationsLog = z.infer<typeof insertCommunicationsLogSchema>;
export type CommunicationsLog = typeof communicationsLogTable.$inferSelect;
