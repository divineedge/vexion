import { pgTable, text, serial, timestamp, integer, real, boolean, jsonb, doublePrecision } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tenantsTable } from "./tenants";
import { customersTable } from "./customers";

export const propertiesTable = pgTable("properties", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  customerId: integer("customer_id").notNull().references(() => customersTable.id),
  address: text("address").notNull(),
  /** Optional short name shown with the street address. Empty means no nickname. */
  nickname: text("nickname"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  lat: doublePrecision("lat"),
  lng: doublePrecision("lng"),
  geofenceLat: doublePrecision("geofence_lat"),
  geofenceLng: doublePrecision("geofence_lng"),
  geofenceRadius: integer("geofence_radius").notNull().default(100),
  notes: text("notes"),
  type: text("type"),
  /** Property size for chemical rate calculations */
  size: real("size"),
  sizeUnit: text("size_unit").default("sqft"), // sqft | acres
  /** Labeled measurement zones drawn on the satellite map */
  measurementPolygons: jsonb("measurement_polygons").default("[]"),
  /** Total serviceable area in sqft (sum of all active measurement zones) */
  serviceableAreaSqft: real("serviceable_area_sqft"),
  /** Total perimeter in feet (sum of active section perimeters) */
  perimeterLinearFeet: real("perimeter_linear_feet"),
  /** Cover photo URL (stored objectPath) */
  profilePhotoUrl: text("profile_photo_url"),
  /** Tags applied to this property — names drawn from the tenant's businessTagsTable library */
  tags: text("tags").array().default([]),
  /** Inactive after a sale or move. History, measurements, and notes stay on the row. */
  isArchived: boolean("is_archived").notNull().default(false),
  /** Set when the property is archived; null means active */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertPropertySchema = createInsertSchema(propertiesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertProperty = z.infer<typeof insertPropertySchema>;
export type Property = typeof propertiesTable.$inferSelect;
