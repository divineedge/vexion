import { pgTable, text, serial, timestamp, integer, real, jsonb, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tenantsTable } from "./tenants";
import { jobsTable } from "./jobs";
import { usersTable } from "./users";
import { inventoryItemsTable } from "./inventory";
import { vendorsTable } from "./vendors";

// ── Chemical Products library ─────────────────────────────────────────────────

export const chemicalProductsTable = pgTable("chemical_products", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  name: text("name").notNull(),
  epaRegNumber: text("epa_reg_number"),
  activeIngredients: text("active_ingredients"), // comma-separated list
  signalWord: text("signal_word"), // CAUTION | WARNING | DANGER
  rei: integer("rei"), // restricted entry interval in hours (re-entry hours)
  phi: integer("phi"), // pre-harvest interval in days
  rainfastHours: real("rainfast_hours"), // hours product needs to dry before rain is okay
  safetyNotes: text("safety_notes"),
  labelSdsUrl: text("label_sds_url"),
  labelPdfUrl: text("label_pdf_url"),
  quantityOnHand: real("quantity_on_hand").notNull().default(0),
  unit: text("unit").notNull().default("oz"), // oz, fl oz, lb, gal, etc.
  category: text("category"),
  vendorId: integer("vendor_id").references(() => vendorsTable.id, { onDelete: "set null" }),
  /** Tax-inclusive unit cost. Hidden unless the viewer may see dollar amounts. */
  unitCost: real("unit_cost"),
  purchaseSize: real("purchase_size"),
  purchaseUnit: text("purchase_unit"),
  usageUnit: text("usage_unit"),
  coverageAmount: real("coverage_amount"),
  coverageUnit: text("coverage_unit"),
  applicationRate: real("application_rate"),
  applicationRateUnit: text("application_rate_unit"),
  applicationRateArea: real("application_rate_area"),
  applicationRateAreaUnit: text("application_rate_area_unit"),
  /** Inventory item this spray product draws from. Null keeps the product usable without stock. */
  inventoryItemId: integer("inventory_item_id").references(() => inventoryItemsTable.id, { onDelete: "set null" }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertChemicalProductSchema = createInsertSchema(chemicalProductsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertChemicalProduct = z.infer<typeof insertChemicalProductSchema>;
export type ChemicalProduct = typeof chemicalProductsTable.$inferSelect;

// ── Chemical Mixtures (named tank mixes) ─────────────────────────────────────

export const chemicalMixturesTable = pgTable("chemical_mixtures", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  name: text("name").notNull(),
  description: text("description"),
  tankCapacityGallons: real("tank_capacity_gallons"),
  coverageSqft: real("coverage_sqft"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertChemicalMixtureSchema = createInsertSchema(chemicalMixturesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertChemicalMixture = z.infer<typeof insertChemicalMixtureSchema>;
export type ChemicalMixture = typeof chemicalMixturesTable.$inferSelect;

// ── Mixture Items (ratio of products within a mixture) ────────────────────────

export const chemicalMixtureItemsTable = pgTable("chemical_mixture_items", {
  id: serial("id").primaryKey(),
  mixtureId: integer("mixture_id").notNull().references(() => chemicalMixturesTable.id),
  productId: integer("product_id").notNull().references(() => chemicalProductsTable.id),
  /** Amount of this product per unit volume of mixture (e.g. 2 oz per gallon) */
  ratioAmount: real("ratio_amount").notNull(),
  ratioUnit: text("ratio_unit").notNull().default("oz"), // oz per gallon of total mix
  /** per_gallon uses ratio_amount. per_1000_sqft uses rate_per_1000. */
  rateBasis: text("rate_basis").notNull().default("per_gallon"),
  ratePer1000: real("rate_per_1000"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertChemicalMixtureItemSchema = createInsertSchema(chemicalMixtureItemsTable).omit({ id: true, createdAt: true });
export type InsertChemicalMixtureItem = z.infer<typeof insertChemicalMixtureItemSchema>;
export type ChemicalMixtureItem = typeof chemicalMixtureItemsTable.$inferSelect;

// ── Chemical Applications (logged on a job) ───────────────────────────────────

export const chemicalApplicationsTable = pgTable("chemical_applications", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  jobId: integer("job_id").references(() => jobsTable.id, { onDelete: "set null" }),
  serviceId: integer("service_id"),
  serviceName: text("service_name"),
  applicatorId: integer("applicator_id").references(() => usersTable.id, { onDelete: "set null" }),
  applicatorName: text("applicator_name"), // stored for reporting even if user deleted
  applicatorLicenseNumber: text("applicator_license_number"),

  /** Either mixtureId OR productId is set (not both) */
  mixtureId: integer("mixture_id").references(() => chemicalMixturesTable.id),
  productId: integer("product_id").references(() => chemicalProductsTable.id),

  /** Name at time of application (denormalized for reporting) */
  mixtureName: text("mixture_name"),
  productName: text("product_name"),

  volumeApplied: real("volume_applied").notNull(),
  volumeUnit: text("volume_unit").notNull().default("gal"),

  /** Treated area (as entered by the technician). Used for rate calculation. */
  treatedArea: real("treated_area"),
  areaUnit: text("area_unit"), // sqft | acres

  /** Optional zone name (from property blueprint/measurement polygons) the technician selected */
  treatedZoneName: text("treated_zone_name"),

  targetPest: text("target_pest"),
  applicationMethod: text("application_method"), // spray | granular | drench | etc.

  windSpeed: real("wind_speed"), // mph
  windDirection: text("wind_direction"),
  temperature: real("temperature"), // °F
  humidity: real("humidity"),
  precipitationChance: real("precipitation_chance"),
  rainStatus: text("rain_status"),
  dilutionRate: text("dilution_rate"),
  customFieldValues: jsonb("custom_field_values").default("{}"),
  clockInAt: timestamp("clock_in_at", { withTimezone: true }),
  clockOutAt: timestamp("clock_out_at", { withTimezone: true }),

  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull(),

  /** Set at job completion: completedAt + product rainfastHours */
  rainfastUntil: timestamp("rainfast_until", { withTimezone: true }),
  /** Set at job completion: completedAt + product rei (re-entry interval) hours */
  reentryUntil: timestamp("reentry_until", { withTimezone: true }),

  /**
   * Auto-expanded breakdown: [{productId, productName, activeIngredients, amountApplied, unit, ratePerAcre, ratePer1000Sqft}]
   * Computed server-side on save and stored for reporting.
   */
  breakdown: jsonb("breakdown").default("[]"),

  /** Inventory amounts removed for this application, in the inventory unit. Restored on edit or delete. */
  inventoryDeductions: jsonb("inventory_deductions").default("[]"),

  notes: text("notes"),
  /** Label of the weather source used when this application was recorded. */
  weatherSource: text("weather_source"),
  /** Station watch until rainfastUntil: recorded rain, or a message when a station could not be reached. */
  rainfastWatch: jsonb("rainfast_watch"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertChemicalApplicationSchema = createInsertSchema(chemicalApplicationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertChemicalApplication = z.infer<typeof insertChemicalApplicationSchema>;
export type ChemicalApplication = typeof chemicalApplicationsTable.$inferSelect;
