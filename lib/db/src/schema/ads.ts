import { customType, integer, numeric, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/** A Google or Facebook ad. These are not email or text campaigns. */
export const adsTable = pgTable("ads", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  platform: text("platform").notNull(),
  name: text("name").notNull(),
  externalId: text("external_id"),
  status: text("status").notNull().default("active"),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  notes: text("notes"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One uploaded creative. Older rows stay after a newer file is added. */
export const adUploadsTable = pgTable("ad_uploads", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  adId: integer("ad_id").notNull().references(() => adsTable.id),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  bytes: bytea("bytes").notNull(),
  size: integer("size").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
