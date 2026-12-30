import { getTableColumns } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { db, pool, tenantsTable } from "@workspace/db";
import { INVENTORY_KIT_CLASSIFY_SQL, INVENTORY_KIT_SQL } from "./inventoryKitSchema";
import { LINE_CATALOG_SQL } from "./lineCatalogSchema";
import { logger } from "./logger";
import { isMissingColumnError } from "./settingsFallback";
import { JOB_BILLABLE_MINUTES_SQL } from "./jobBillableMinutes";
import { CUSTOMER_TAG_SCHEMA_SQL } from "./customerTagSchema";
import { PROPERTY_TAG_SCHEMA_SQL } from "./propertyTagSchema";

export { isMissingColumnError };

/** Additive statements only. Each one keeps every existing row and settings key. */
const ADDITIVE_SETTINGS_SQL = [
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS weather_source text NOT NULL DEFAULT 'estimated'`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS portal_url text`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS weather_source text`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS rainfast_watch jsonb`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS estimate_reminder_settings jsonb DEFAULT '{"enabled":false,"rules":[]}'::jsonb`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS service_reminders_mode text NOT NULL DEFAULT 'enabled'`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS excluded_reminder_service_ids integer[] NOT NULL DEFAULT '{}'`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS require_card_on_acceptance boolean NOT NULL DEFAULT false`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS require_prepayment_on_acceptance boolean NOT NULL DEFAULT false`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS chemical_record_config jsonb DEFAULT '{}'::jsonb`,
  `ALTER TABLE chemical_products ADD COLUMN IF NOT EXISTS safety_notes text`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS humidity real`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS precipitation_chance real`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS rain_status text`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS dilution_rate text`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS custom_field_values jsonb DEFAULT '{}'::jsonb`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS clock_in_at timestamptz`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS clock_out_at timestamptz`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS pre_trip_enabled boolean NOT NULL DEFAULT true`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS post_trip_enabled boolean NOT NULL DEFAULT false`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS prompt_equipment_hours boolean NOT NULL DEFAULT false`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS prompt_fuel_fillup boolean NOT NULL DEFAULT false`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS equipment_category_thresholds jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `CREATE TABLE IF NOT EXISTS service_categories (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS service_categories_tenant_name ON service_categories (tenant_id, lower(name))`,
  `CREATE TABLE IF NOT EXISTS document_uploads (id uuid PRIMARY KEY, company_id integer NOT NULL REFERENCES tenants(id), file_url text NOT NULL, file_name text NOT NULL, file_type text NOT NULL CHECK (file_type IN ('pdf', 'image')), uploaded_at timestamptz NOT NULL DEFAULT now(), processed_status text NOT NULL DEFAULT 'pending' CHECK (processed_status IN ('pending', 'processed', 'error')))`,
  `CREATE INDEX IF NOT EXISTS document_uploads_company_idx ON document_uploads (company_id, uploaded_at DESC)`,
  `CREATE TABLE IF NOT EXISTS vendor_invoice_records (id uuid PRIMARY KEY, company_id integer NOT NULL REFERENCES tenants(id), document_id uuid NOT NULL REFERENCES document_uploads(id), vendor_id integer REFERENCES vendors(id), draft_vendor_name text, invoice_number text, invoice_date date, total_amount numeric(12, 2) NOT NULL DEFAULT 0, tax_amount numeric(12, 2) NOT NULL DEFAULT 0, shipping_amount numeric(12, 2) NOT NULL DEFAULT 0, payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'partially_paid')), vendor_confirmed boolean NOT NULL DEFAULT false, raw_ocr_json jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS vendor_invoice_records_company_idx ON vendor_invoice_records (company_id, invoice_date DESC)`,
  `ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS expense_id integer`,
  `ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS archived_at timestamptz`,
  `ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS payment_terms text`,
  `ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS payment_terms_days integer`,
  `ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS due_date date`,
  `CREATE INDEX IF NOT EXISTS vendor_invoice_records_due_idx ON vendor_invoice_records (company_id, due_date)`,
  `CREATE INDEX IF NOT EXISTS vendor_invoice_records_dup_lookup_idx ON vendor_invoice_records (company_id, invoice_number, total_amount)`,
  `CREATE INDEX IF NOT EXISTS vendor_invoice_records_uploaded_idx ON vendor_invoice_records (company_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS vendor_invoice_line_items (id uuid PRIMARY KEY, invoice_id uuid NOT NULL REFERENCES vendor_invoice_records(id) ON DELETE CASCADE, description text NOT NULL, quantity numeric(12, 3) NOT NULL DEFAULT 1, unit_price numeric(12, 4) NOT NULL DEFAULT 0, total_price numeric(12, 2) NOT NULL DEFAULT 0, destination_type text NOT NULL DEFAULT 'overhead' CHECK (destination_type IN ('inventory', 'bulk_fuel', 'equipment', 'job_direct_expense', 'overhead')), destination_id text, fill_date date, bbox jsonb NOT NULL DEFAULT '{}'::jsonb)`,
  `ALTER TABLE vendor_invoice_line_items ADD COLUMN IF NOT EXISTS inventory_item_id integer`,
  `CREATE TABLE IF NOT EXISTS inventory_receipts (id uuid PRIMARY KEY, company_id integer NOT NULL REFERENCES tenants(id), invoice_id uuid NOT NULL REFERENCES vendor_invoice_records(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received')), stock_applied boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), received_at timestamptz, received_by integer)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS inventory_receipts_invoice_uidx ON inventory_receipts (company_id, invoice_id)`,
  `CREATE INDEX IF NOT EXISTS inventory_receipts_company_status_idx ON inventory_receipts (company_id, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS inventory_receipt_lines (id uuid PRIMARY KEY, receipt_id uuid NOT NULL REFERENCES inventory_receipts(id) ON DELETE CASCADE, invoice_line_id uuid NOT NULL REFERENCES vendor_invoice_line_items(id) ON DELETE CASCADE, inventory_item_id integer NOT NULL REFERENCES inventory_items(id), item_name text NOT NULL, sku text NOT NULL DEFAULT '', quantity numeric(12, 3) NOT NULL, unit_cost numeric(12, 4) NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS inventory_receipt_lines_receipt_idx ON inventory_receipt_lines (receipt_id)`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS is_draft boolean NOT NULL DEFAULT false`,
  `ALTER TABLE bulk_fuel_tanks ADD COLUMN IF NOT EXISTS current_gallons numeric(12, 3)`,
  `ALTER TABLE bulk_fuel_tanks ADD COLUMN IF NOT EXISTS max_capacity numeric(12, 3)`,
  `ALTER TABLE bulk_fuel_tanks ADD COLUMN IF NOT EXISTS rolling_avg_cost_per_gallon numeric(12, 4)`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS reserved_for_job_id integer`,
  `CREATE TABLE IF NOT EXISTS inventory_part_types (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), name text NOT NULL, sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS inventory_part_types_tenant_name ON inventory_part_types (tenant_id, lower(name))`,
  `CREATE TABLE IF NOT EXISTS inventory_part_sizes (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), type_id integer NOT NULL REFERENCES inventory_part_types(id) ON DELETE CASCADE, name text NOT NULL, sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS inventory_part_sizes_type_name ON inventory_part_sizes (type_id, lower(name))`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS type_id integer REFERENCES inventory_part_types(id) ON DELETE SET NULL`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS size_id integer REFERENCES inventory_part_sizes(id) ON DELETE SET NULL`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS length_received real`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS price_per_foot real`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS markup_pct real`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS vendor_id integer REFERENCES vendors(id) ON DELETE SET NULL`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS stock_item_id integer REFERENCES inventory_items(id)`,
  `ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS stock_alerts boolean NOT NULL DEFAULT true`,
  `ALTER TABLE inventory_part_sizes ADD COLUMN IF NOT EXISTS volume_amount double precision`,
  `ALTER TABLE inventory_part_sizes ADD COLUMN IF NOT EXISTS volume_unit text`,
  `ALTER TABLE inventory_part_sizes ADD COLUMN IF NOT EXISTS coverage_amount double precision`,
  `ALTER TABLE inventory_part_sizes ADD COLUMN IF NOT EXISTS coverage_unit text`,
  `ALTER TABLE inventory_part_sizes ADD COLUMN IF NOT EXISTS length_amount double precision`,
  `ALTER TABLE inventory_part_sizes ADD COLUMN IF NOT EXISTS length_unit text`,
  `CREATE TABLE IF NOT EXISTS blueprint_inventory_uses (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), blueprint_id integer NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE, inventory_item_id integer NOT NULL REFERENCES inventory_items(id), amount double precision NOT NULL, unit text NOT NULL, deducted_quantity double precision NOT NULL, deducted_unit text NOT NULL, element_id text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS blueprint_inventory_uses_blueprint_idx ON blueprint_inventory_uses (tenant_id, blueprint_id)`,
  `CREATE TABLE IF NOT EXISTS user_dashboard_layouts (user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, tenant_id integer NOT NULL REFERENCES tenants(id), widgets jsonb NOT NULL, task_sources jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS user_dashboard_layouts_tenant_idx ON user_dashboard_layouts (tenant_id)`,
  `CREATE TABLE IF NOT EXISTS user_schedule_forecast_views (user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, tenant_id integer NOT NULL REFERENCES tenants(id), start_hour integer NOT NULL DEFAULT 0, end_hour integer NOT NULL DEFAULT 23, hourly_minimized boolean NOT NULL DEFAULT false, minimized_days jsonb NOT NULL DEFAULT '[]'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS user_schedule_forecast_views_tenant_idx ON user_schedule_forecast_views (tenant_id)`,
  `ALTER TABLE portal_messages ADD COLUMN IF NOT EXISTS handled_at timestamptz`,
  `ALTER TABLE portal_messages ADD COLUMN IF NOT EXISTS handled_by_user_id integer`,
  `ALTER TABLE estimates ADD COLUMN IF NOT EXISTS response_handled_at timestamptz`,
  `ALTER TABLE estimates ADD COLUMN IF NOT EXISTS response_handled_by_user_id integer`,
  `ALTER TABLE equipment ADD COLUMN IF NOT EXISTS maintenance_alert_ack text`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS rain_warning_cleared_on text`,
  `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS due_attention_handled_at timestamptz`,
  `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS due_attention_handled_by_user_id integer`,
  `CREATE INDEX IF NOT EXISTS inventory_items_stock_item_idx ON inventory_items (stock_item_id)`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS inventory_group_by text NOT NULL DEFAULT 'type'`,
  `CREATE TABLE IF NOT EXISTS inventory_reservations (id uuid PRIMARY KEY, company_id integer NOT NULL REFERENCES tenants(id), inventory_item_id integer NOT NULL REFERENCES inventory_items(id), job_id integer NOT NULL REFERENCES jobs(id), invoice_line_id uuid, quantity numeric(12, 3) NOT NULL, consumed_quantity numeric(12, 3) NOT NULL DEFAULT 0, unit_cost numeric(12, 4) NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'reconciled')), created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS inventory_reservations_job_idx ON inventory_reservations (company_id, job_id, status)`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS budget_data jsonb`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS default_estimate_template_id integer`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS linear_rate real NOT NULL DEFAULT 0`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS p4p_percentage real`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS pricing_mode text NOT NULL DEFAULT 'flat'`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS hourly_rate real`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS minimum_billable_minutes integer`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS pricing_matrix jsonb`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS linked_zone_type_id text`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS off_season_start text`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS off_season_end text`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS weekly_rate real NOT NULL DEFAULT 0`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS monthly_rate real NOT NULL DEFAULT 0`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS invoice_frequency text NOT NULL DEFAULT 'each_time'`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payment_hold_until timestamptz`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payment_hold_kind text`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payment_hold_released_at timestamptz`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_deadline text`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_complete_after text`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_remind_days_before integer`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_reminder_sent_on text`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_recurs_yearly boolean`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_window_start text`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_window_end text`,
  `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_series_id integer`,
  JOB_BILLABLE_MINUTES_SQL,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS field_requirements jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE services ADD COLUMN IF NOT EXISTS payment_policy jsonb`,
  `CREATE TABLE IF NOT EXISTS matrix_pricing_rules (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), service_id integer NOT NULL REFERENCES services(id) ON DELETE CASCADE, basis text NOT NULL DEFAULT 'area', price_rounding text NOT NULL DEFAULT 'none', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), CONSTRAINT matrix_pricing_rules_service_unique UNIQUE (service_id))`,
  `CREATE TABLE IF NOT EXISTS matrix_tiers (id serial PRIMARY KEY, rule_id integer NOT NULL REFERENCES matrix_pricing_rules(id) ON DELETE CASCADE, position integer NOT NULL, min_quantity real NOT NULL, max_quantity real, calculation_mode text NOT NULL DEFAULT 'flat', base_price real NOT NULL DEFAULT 0, unit_rate real, per_linear_ft_rate real, estimated_minutes integer, CONSTRAINT matrix_tiers_rule_position_unique UNIQUE (rule_id, position))`,
  `ALTER TABLE chemical_products ADD COLUMN IF NOT EXISTS label_pdf_url text`,
  `ALTER TABLE chemical_products ADD COLUMN IF NOT EXISTS quantity_on_hand real NOT NULL DEFAULT 0`,
  `ALTER TABLE chemical_mixtures ADD COLUMN IF NOT EXISTS tank_capacity_gallons real`,
  `ALTER TABLE chemical_mixtures ADD COLUMN IF NOT EXISTS coverage_sqft real`,
  `ALTER TABLE chemical_mixture_items ADD COLUMN IF NOT EXISTS rate_basis text NOT NULL DEFAULT 'per_gallon'`,
  `ALTER TABLE chemical_mixture_items ADD COLUMN IF NOT EXISTS rate_per_1000 real`,
  `ALTER TABLE plan_templates ADD COLUMN IF NOT EXISTS schedule_rule jsonb`,
  `CREATE TABLE IF NOT EXISTS broadcast_templates (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), name text NOT NULL, channel text NOT NULL, subject text, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS communication_templates (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), name text NOT NULL, channel text NOT NULL, category text NOT NULL, subject text, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS website_form_templates (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), name text NOT NULL, slug text NOT NULL, purpose text NOT NULL, service_id integer REFERENCES services(id), embed_token text NOT NULL, fields jsonb NOT NULL DEFAULT '[]'::jsonb, published boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS website_form_templates_slug ON website_form_templates (tenant_id, slug)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS website_form_templates_token ON website_form_templates (embed_token)`,
  `CREATE TABLE IF NOT EXISTS website_form_submissions (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), form_id integer NOT NULL REFERENCES website_form_templates(id), purpose text NOT NULL, answers jsonb NOT NULL DEFAULT '{}'::jsonb, customer_id integer, estimate_id integer, application_id integer, created_at timestamptz NOT NULL DEFAULT now())`,
  `ALTER TABLE chemical_products ADD COLUMN IF NOT EXISTS inventory_item_id integer REFERENCES inventory_items(id) ON DELETE SET NULL`,
  `ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS inventory_deductions jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE inventory_items ALTER COLUMN quantity TYPE double precision USING quantity::double precision`,
  `ALTER TABLE inventory_cost_lots ALTER COLUMN received_quantity TYPE double precision USING received_quantity::double precision`,
  `ALTER TABLE inventory_cost_lots ALTER COLUMN remaining_quantity TYPE double precision USING remaining_quantity::double precision`,
  `CREATE TABLE IF NOT EXISTS prospective_people (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    name text NOT NULL,
    phone text,
    email text,
    receive_texts boolean NOT NULL DEFAULT true,
    receive_emails boolean NOT NULL DEFAULT true,
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS prospective_people_tenant_idx ON prospective_people (tenant_id)`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS receive_texts boolean`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS receive_emails boolean`,
  `UPDATE customers SET receive_texts = NOT COALESCE(sms_opt_out, false) WHERE receive_texts IS NULL`,
  `UPDATE customers SET receive_emails = NOT COALESCE(email_opt_out, false) WHERE receive_emails IS NULL`,
  `ALTER TABLE customers ALTER COLUMN receive_texts SET DEFAULT true`,
  `ALTER TABLE customers ALTER COLUMN receive_emails SET DEFAULT true`,
  `ALTER TABLE customers ALTER COLUMN receive_texts SET NOT NULL`,
  `ALTER TABLE customers ALTER COLUMN receive_emails SET NOT NULL`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_invoice_delivery text`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_estimate_delivery text`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_contact_method text`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS require_prepayment boolean NOT NULL DEFAULT false`,
  `ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'customers'`,
  `ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'marketing'`,
  `ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS provider_state text`,
  `ALTER TABLE broadcast_recipients ADD COLUMN IF NOT EXISTS prospective_person_id integer`,
  `ALTER TABLE broadcast_recipients ADD COLUMN IF NOT EXISTS note text`,
  `ALTER TABLE broadcast_recipients ALTER COLUMN customer_id DROP NOT NULL`,
  `CREATE TABLE IF NOT EXISTS outreach_preference_links (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    token_hash text NOT NULL UNIQUE,
    channel text NOT NULL,
    customer_id integer,
    prospective_person_id integer,
    broadcast_id integer,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS outreach_preference_links_tenant_idx ON outreach_preference_links (tenant_id)`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS record_kind text NOT NULL DEFAULT 'customer'`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS engagement text NOT NULL DEFAULT 'active'`,
  `CREATE INDEX IF NOT EXISTS customers_tenant_record_kind_idx ON customers (tenant_id, record_kind, engagement)`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS engagement_quiet_amount integer`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS engagement_quiet_unit text NOT NULL DEFAULT 'days'`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS customer_measurement_hover text NOT NULL DEFAULT 'both'`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS card_fee_enabled boolean NOT NULL DEFAULT false`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS card_fee_type text NOT NULL DEFAULT 'percent'`,
  `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS card_fee_amount real NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS ads (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    platform text NOT NULL,
    name text NOT NULL,
    external_id text,
    status text NOT NULL DEFAULT 'active',
    spend numeric(12, 2) NOT NULL DEFAULT 0,
    notes text,
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS ads_tenant_idx ON ads (tenant_id, status)`,
  `CREATE TABLE IF NOT EXISTS ad_uploads (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    ad_id integer NOT NULL REFERENCES ads(id),
    file_name text NOT NULL,
    content_type text NOT NULL,
    bytes bytea NOT NULL,
    size integer NOT NULL,
    note text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS ad_uploads_ad_idx ON ad_uploads (ad_id, created_at DESC)`,
  `ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS scheduled_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS communications_log_scheduled_idx ON communications_log (scheduled_at) WHERE status = 'scheduled'`,
  ...INVENTORY_KIT_SQL,
  INVENTORY_KIT_CLASSIFY_SQL,
  ...LINE_CATALOG_SQL,
  ...CUSTOMER_TAG_SCHEMA_SQL,
  ...PROPERTY_TAG_SCHEMA_SQL,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_property_id integer REFERENCES properties(id) ON DELETE SET NULL`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_review_left boolean NOT NULL DEFAULT false`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_review_left_at timestamptz`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS facebook_review_left boolean NOT NULL DEFAULT false`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS facebook_review_left_at timestamptz`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_review_request_sent_at timestamptz`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_review_request_channel text`,
  `CREATE TABLE IF NOT EXISTS staff_messages (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), thread_user_id integer NOT NULL REFERENCES users(id), sender_id integer NOT NULL REFERENCES users(id), body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS staff_messages_tenant_thread_created_idx ON staff_messages (tenant_id, thread_user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS staff_messages_tenant_sender_idx ON staff_messages (tenant_id, sender_id)`,
  `CREATE TABLE IF NOT EXISTS staff_message_reads (message_id integer NOT NULL REFERENCES staff_messages(id) ON DELETE CASCADE, user_id integer NOT NULL REFERENCES users(id), read_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (message_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS staff_message_reads_user_idx ON staff_message_reads (user_id)`,
  `ALTER TABLE staff_messages ADD COLUMN IF NOT EXISTS client_message_id text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS staff_messages_tenant_sender_client_uidx ON staff_messages (tenant_id, sender_id, client_message_id) WHERE client_message_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS staff_messages_tenant_thread_id_desc_idx ON staff_messages (tenant_id, thread_user_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS staff_message_conversations (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id), audience_type text NOT NULL, audience_id integer, audience_key text NOT NULL, title text NOT NULL, created_by integer NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS audience_type text`,
  `ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS audience_id integer`,
  `ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS audience_key text`,
  `ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS title text`,
  `ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS created_by integer`,
  `ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,
  `ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,
  `CREATE UNIQUE INDEX IF NOT EXISTS staff_message_conversations_tenant_audience_uidx ON staff_message_conversations (tenant_id, audience_key)`,
  `CREATE INDEX IF NOT EXISTS staff_message_conversations_tenant_updated_idx ON staff_message_conversations (tenant_id, updated_at)`,
  `ALTER TABLE staff_messages ADD COLUMN IF NOT EXISTS conversation_id integer REFERENCES staff_message_conversations(id) ON DELETE CASCADE`,
  `CREATE INDEX IF NOT EXISTS staff_messages_tenant_conversation_id_desc_idx ON staff_messages (tenant_id, conversation_id, id DESC)`,
];

export async function installAdditiveSettingsSchema(): Promise<void> {
  for (const statement of ADDITIVE_SETTINGS_SQL) {
    try {
      await pool.query(statement);
    } catch (error) {
      logger.error({ err: error, statement }, "Additive settings migration failed. Existing tenant rows were not rewritten.");
    }
  }
}

export async function runStartupSchemaStep(name: string, step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch (error) {
    logger.error({ err: error, step: name }, "Startup schema step failed. Existing customers, properties, schedules, services, inventory, and settings were left in place.");
  }
}

/** Reads one tenant. A column the database has not added yet is filled with null instead of failing the request. */
export async function selectTenantById(tenantId: number): Promise<typeof tenantsTable.$inferSelect | null> {
  try {
    const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    return tenant ?? null;
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    logger.error({ err: error, tenantId }, "Tenant select referenced a column that is not in the database yet. Stored columns were kept and the missing ones defaulted.");
    const result = await pool.query<{ row: Record<string, unknown> }>("SELECT to_jsonb(tenants) AS row FROM tenants WHERE id = $1", [tenantId]);
    const stored = result.rows[0]?.row;
    if (!stored || typeof stored !== "object") return null;
    const row: Record<string, unknown> = {};
    for (const [key, column] of Object.entries(getTableColumns(tenantsTable))) {
      row[key] = Object.prototype.hasOwnProperty.call(stored, column.name) ? stored[column.name] : null;
    }
    return row as typeof tenantsTable.$inferSelect;
  }
}
