import { pgTable, text, serial, timestamp, integer, real, jsonb, boolean, date, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tenantsTable } from "./tenants";

export const customersTable = pgTable("customers", {
  acquiredByEmployeeId: integer("acquired_by_employee_id"),
  doorHangerVisitId: integer("door_hanger_visit_id"),
  acquisitionRewardSnapshot: jsonb("acquisition_reward_snapshot"),
  referralShareToken: text("referral_share_token"),
  paymentPolicy: jsonb("payment_policy"),
  /** Invoice due days for this customer. Existing rows stay Net 7. */
  paymentTermsDays: integer("payment_terms_days").notNull().default(7),
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenantsTable.id),
  name: text("name").notNull(),
  email: text("email").notNull(),
  phone: text("phone").notNull(),
  secondaryPhone: text("secondary_phone"),
  company: text("company"),
  /**
   * person: one name with their own phone and email.
   * business: this customer's name is the business. People are customer_contacts.
   * Existing rows stay person so a current name is not split into a contact.
   */
  accountKind: text("account_kind").notNull().default("person"),
  customerType: text("customer_type"),
  referralSource: text("referral_source"),
  referringCustomerId: integer("referring_customer_id").references((): AnyPgColumn => customersTable.id, { onDelete: "set null" }),
  /** Tracked short link or QR that brought this lead in. Null on older rows. */
  quoteLinkId: integer("quote_link_id"),
  quoteLinkChannel: text("quote_link_channel"),
  quoteLinkName: text("quote_link_name"),
  billingAddress: text("billing_address"),
  billingCity: text("billing_city"),
  billingState: text("billing_state"),
  billingZip: text("billing_zip"),
  /** When set, the mailing address is this customer's property. Null is a billing-only address. */
  billingPropertyId: integer("billing_property_id"),
  /** Service/property address. Billing fields above remain the mailing address. */
  physicalAddress: text("physical_address"),
  physicalCity: text("physical_city"),
  physicalState: text("physical_state"),
  physicalZip: text("physical_zip"),
  notes: text("notes"),
  tags: text("tags").array().default([]),
  customFieldValues: jsonb("custom_field_values").default("{}"),
  /** Campaign that acquired this customer (denormalised for quick lookup) */
  acquiredFromCampaignId: integer("acquired_from_campaign_id"),
  /** Customer opted out of SMS communications */
  smsOptOut: boolean("sms_opt_out").notNull().default(false),
  /** Customer opted out of email communications */
  emailOptOut: boolean("email_opt_out").notNull().default(false),
  /** Marketing texts. Schedule notices do not use this choice. */
  receiveTexts: boolean("receive_texts").notNull().default(true),
  /** Marketing emails. Schedule notices do not use this choice. */
  receiveEmails: boolean("receive_emails").notNull().default(true),
  /** Id of a delivery method the company turned on for invoices. */
  preferredInvoiceDelivery: text("preferred_invoice_delivery"),
  /** Id of a delivery method the company turned on for estimates. */
  preferredEstimateDelivery: text("preferred_estimate_delivery"),
  /** Id of a contact method the company turned on. */
  preferredContactMethod: text("preferred_contact_method"),
  /** Automatically create and send invoice when a job is marked complete */
  autoInvoiceOnCompletion: boolean("auto_invoice_on_completion").notNull().default(false),
  /**
   * When true, this customer's jobs require prepayment even under the company job amount.
   * The company hold or block choice still applies. Existing rows stay false.
   */
  requirePrepayment: boolean("require_prepayment").notNull().default(false),
  /** Profile photo URL (stored objectPath) */
  profilePhotoUrl: text("profile_photo_url"),
  /** Stripe Customer ID (cus_xxx) — set when customer first provides a payment method */
  stripeCustomerId: text("stripe_customer_id"),
  /** Stripe PaymentMethod ID (pm_xxx) saved as default for off-session use */
  stripeDefaultPaymentMethodId: text("stripe_default_payment_method_id"),
  /** Safe provider metadata only; a saved bank account must not satisfy an explicit credit-card requirement. */
  stripeDefaultPaymentMethodType: text("stripe_default_payment_method_type").notNull().default("card"),
  automaticPaymentAuthorizedAt: timestamp("automatic_payment_authorized_at", { withTimezone: true }),
  paymentAuthorizationMethodId: text("payment_authorization_method_id"),
  /** When true, the "no card on file" alert is suppressed for this customer */
  noCardAlertSilenced: boolean("no_card_alert_silenced").notNull().default(false),
  /** Admin waived the saved-card scheduling rule so this customer can be placed on the calendar. */
  cardRequirementBypassed: boolean("card_requirement_bypassed").notNull().default(false),
  /** Last day of the month the saved card expires — stored so the scheduler can query without hitting Stripe */
  cardExpiresAt: date("card_expires_at"),
  /** When the card-expiry reminder was last sent; null = never sent */
  cardExpiryReminderSentAt: timestamp("card_expiry_reminder_sent_at", { withTimezone: true }),
  totalSpend: real("total_spend").notNull().default(0),
  /**
   * lead: contacted the company for work and has not yet become a customer.
   * customer: accepted work that is done or paid, or added directly by staff.
   */
  recordKind: text("record_kind").notNull().default("customer"),
  /** cold, warm, or active. Staff can move a lead or a customer between these. */
  engagement: text("engagement").notNull().default("active"),
  /** Staff marked that this customer left a Google review. */
  googleReviewLeft: boolean("google_review_left").notNull().default(false),
  googleReviewLeftAt: timestamp("google_review_left_at", { withTimezone: true }),
  /** Staff marked that this customer left a Facebook review. */
  facebookReviewLeft: boolean("facebook_review_left").notNull().default(false),
  facebookReviewLeftAt: timestamp("facebook_review_left_at", { withTimezone: true }),
  /** Last review request recorded for this customer. Existing review_requests rows still count. */
  lastReviewRequestSentAt: timestamp("last_review_request_sent_at", { withTimezone: true }),
  /** email | sms | both */
  lastReviewRequestChannel: text("last_review_request_channel"),
  /** Set when the customer is archived; null means active */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  /** Hidden from the default list. Jobs, invoices, and blueprints are left in place. */
  hiddenAt: timestamp("hidden_at", { withTimezone: true }),
  mergedIntoCustomerId: integer("merged_into_customer_id").references((): AnyPgColumn => customersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertCustomerSchema = createInsertSchema(customersTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertCustomer = z.infer<typeof insertCustomerSchema>;
export type Customer = typeof customersTable.$inferSelect;
