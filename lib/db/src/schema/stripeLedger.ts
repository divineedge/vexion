import { pgTable, serial, integer, real, text, timestamp } from "drizzle-orm/pg-core";
import { tenantsTable } from "./tenants";
import { customersTable } from "./customers";
import { invoicesTable } from "./invoices";

/** Read-only Stripe payment and payout rows for bookkeeping. */
export const stripeLedgerEntriesTable = pgTable("stripe_ledger_entries", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  kind: text("kind").notNull(),
  amount: real("amount").notNull(),
  fee: real("fee").notNull().default(0),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  customerId: integer("customer_id").references(() => customersTable.id),
  invoiceId: integer("invoice_id").references(() => invoicesTable.id),
  stripeId: text("stripe_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
