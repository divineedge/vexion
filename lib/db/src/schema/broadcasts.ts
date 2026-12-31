import { pgTable, text, serial, timestamp, integer, jsonb, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tenantsTable } from "./tenants";

// ─── Bulk Messaging (Broadcasts) ────────────────────────────────────────────
// A single "blast" sent to a filtered segment of customers, respecting opt-outs.

export const broadcastsTable = pgTable("broadcasts", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  /** 'sms' | 'email' */
  channel: text("channel").notNull(),
  subject: text("subject"),
  notInterestedCampaignId: integer("not_interested_campaign_id"),
  body: text("body").notNull(),
  /** Segment filter used to resolve recipients: { tag, city, state, customerType, lastServiceBefore, lastServiceAfter, campaignId, allCustomers } */
  recipientFilter: jsonb("recipient_filter").notNull().default("{}"),
  recipientCount: integer("recipient_count").notNull().default(0),
  /** 'draft' | 'scheduled' | 'sending' | 'completed' | 'failed' | 'cancelled' */
  status: text("status").notNull().default("draft"),
  /** When set, the broadcast is queued to send at this time instead of immediately */
  scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  /** 'customers' | 'active_customers' | 'past_customers' | 'leads' | 'customers_and_leads' | 'prospective' */
  audience: text("audience").notNull().default("customers"),
  /** 'marketing' | 'schedule_change' */
  purpose: text("purpose").notNull().default("marketing"),
  /** 'configured' | 'no_provider' */
  providerState: text("provider_state"),
  /** { sent, failed, optedOut, recorded } */
  stats: jsonb("stats").default('{"sent":0,"failed":0,"optedOut":0,"recorded":0}'),
  createdBy: integer("created_by"),
  /** Photos attached to this broadcast: [{ id, fileKey, mimeType, sizeBytes, caption }] */
  photos: jsonb("photos").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("idx_broadcasts_tenant").on(t.tenantId),
]);

export const broadcastRecipientsTable = pgTable("broadcast_recipients", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  broadcastId: integer("broadcast_id").notNull().references(() => broadcastsTable.id, { onDelete: "cascade" }),
  customerId: integer("customer_id"),
  prospectivePersonId: integer("prospective_person_id"),
  /** 'sent' | 'failed' | 'skipped_opt_out' | 'recorded' */
  status: text("status").notNull(),
  error: text("error"),
  /** Staff-visible note, including the unsubscribe path for a recorded marketing send. */
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("idx_broadcast_recipients_broadcast").on(t.broadcastId),
]);

export const campaignResponsesTable = pgTable("campaign_responses", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  broadcastId: integer("broadcast_id").notNull().references(() => broadcastsTable.id, { onDelete: "cascade" }),
  customerId: integer("customer_id").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  sourceCampaignId: integer("source_campaign_id"),
  destinationCampaignId: integer("destination_campaign_id"),
  action: text("action"),
  respondedAt: timestamp("responded_at", { withTimezone: true }),
}, t => [index("campaign_responses_customer").on(t.tenantId, t.customerId)]);

export const insertBroadcastSchema = createInsertSchema(broadcastsTable).omit({ id: true, createdAt: true });
export const insertBroadcastRecipientSchema = createInsertSchema(broadcastRecipientsTable).omit({ id: true, createdAt: true });
export type InsertBroadcast = z.infer<typeof insertBroadcastSchema>;
export type InsertBroadcastRecipient = z.infer<typeof insertBroadcastRecipientSchema>;
export type Broadcast = typeof broadcastsTable.$inferSelect;
export type BroadcastRecipient = typeof broadcastRecipientsTable.$inferSelect;
