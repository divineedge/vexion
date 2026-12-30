import { pgTable, serial, integer, text, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";
import { customersTable } from "./customers";
import { communicationsLogTable } from "./communicationsLog";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const documentViewsTable = pgTable("document_views", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  documentType: text("document_type").notNull(),
  documentId: integer("document_id").notNull(),
  customerId: integer("customer_id").references(() => customersTable.id),
  source: text("source").notNull(),
  viewedAt: at("viewed_at").notNull().defaultNow(),
}, (table) => [
  index("document_views_document_idx").on(table.tenantId, table.documentType, table.documentId, table.viewedAt),
]);

export const communicationOpensTable = pgTable("communication_opens", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  communicationId: integer("communication_id").notNull().references(() => communicationsLogTable.id, { onDelete: "cascade" }),
  openedAt: at("opened_at").notNull().defaultNow(),
}, (table) => [
  index("communication_opens_communication_idx").on(table.communicationId, table.openedAt),
]);

export const trackedLinksTable = pgTable("tracked_links", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  token: text("token").notNull(),
  destinationUrl: text("destination_url").notNull(),
  communicationId: integer("communication_id").references(() => communicationsLogTable.id, { onDelete: "set null" }),
  documentDeliveryId: integer("document_delivery_id"),
  documentType: text("document_type"),
  documentId: integer("document_id"),
  broadcastId: integer("broadcast_id"),
  customerId: integer("customer_id"),
  clickCount: integer("click_count").notNull().default(0),
  firstClickedAt: at("first_clicked_at"),
  lastClickedAt: at("last_clicked_at"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("tracked_links_token_uidx").on(table.token),
  index("tracked_links_communication_idx").on(table.communicationId),
]);

export const trackedLinkClicksTable = pgTable("tracked_link_clicks", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  trackedLinkId: integer("tracked_link_id").notNull().references(() => trackedLinksTable.id, { onDelete: "cascade" }),
  clickedAt: at("clicked_at").notNull().defaultNow(),
}, (table) => [
  index("tracked_link_clicks_link_idx").on(table.trackedLinkId, table.clickedAt),
]);
