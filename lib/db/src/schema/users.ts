import { pgTable, text, serial, timestamp, boolean, integer, real, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tenantsTable } from "./tenants";

export const usersTable = pgTable("users", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull().default("employee"),
  /** Direct manager for crew-schedule access. Null for people who do not report to another user. */
  managerId: integer("manager_id").references((): AnyPgColumn => usersTable.id),
  passwordHash: text("password_hash").notNull().default("mock"),
  avatarUrl: text("avatar_url"),
  isActive: boolean("is_active").notNull().default(true),
  /** Assigned inventory location (e.g., their trailer). Used for location-scoped inventory views. */
  assignedLocationId: integer("assigned_location_id"),
  /** Hourly pay rate ($/hr). Null = not set. */
  hourlyRate: real("hourly_rate"),
  /** Date this team member was hired. */
  hireDate: timestamp("hire_date", { withTimezone: true }),
  /** When true, a pending AI draft opens the staff alert popup. The top banner still shows either way. */
  aiDraftAlertPopup: boolean("ai_draft_alert_popup").notNull().default(true),
  /** Pesticide applicator license number. Required before the user can be assigned to a chemical application job. */
  applicatorLicense: text("applicator_license"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertUserSchema = createInsertSchema(usersTable).omit({ id: true, createdAt: true });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
