import { pool } from "@workspace/db";
import { logger } from "./logger";

/** Additive autopay tables and customer columns. Existing rows stay. */
export const AUTOPAY_SCHEMA_SQL = [
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS autopay_on_file boolean NOT NULL DEFAULT false`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS autopay_method_type text`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS autopay_last4 text`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS autopay_processor text`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS autopay_consent_at timestamptz`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS autopay_failed_at timestamptz`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS processor_customer_ref text`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS processor_payment_token text`,
  `CREATE TABLE IF NOT EXISTS tenant_payment_processors (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    processor text NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    encrypted_credentials text,
    bank_discount_type text NOT NULL DEFAULT 'none',
    bank_discount_amount numeric(12, 2) NOT NULL DEFAULT 0,
    preferred_method text NOT NULL DEFAULT 'bank',
    custom_name text,
    custom_api_base text,
    risk_acknowledged_at timestamptz,
    risk_acknowledged_by integer,
    risk_acknowledgment_text text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS tenant_payment_processors_tenant_processor_uidx ON tenant_payment_processors (tenant_id, processor)`,
  `CREATE TABLE IF NOT EXISTS customer_autopay_consents (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    customer_id integer NOT NULL REFERENCES customers(id),
    estimate_id integer,
    plan_name text,
    frequency text,
    amount_text text,
    wording text NOT NULL,
    agreement_version text NOT NULL,
    ip_address text,
    signature text,
    method_preference text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS customer_autopay_consents_customer_idx ON customer_autopay_consents (tenant_id, customer_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS customer_autopay_changes (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    customer_id integer NOT NULL REFERENCES customers(id),
    action text NOT NULL,
    method_type text,
    last4 text,
    actor text NOT NULL,
    ip_address text,
    detail text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS customer_autopay_changes_customer_idx ON customer_autopay_changes (tenant_id, customer_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS payment_checkout_sessions (
    id text PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    customer_id integer NOT NULL REFERENCES customers(id),
    estimate_id integer,
    processor text NOT NULL,
    purpose text NOT NULL,
    method_preference text,
    amount_cents integer NOT NULL DEFAULT 0,
    checkout_token text,
    secret_token text,
    processor_checkout_id text,
    status text NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS payment_checkout_sessions_tenant_idx ON payment_checkout_sessions (tenant_id, customer_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS tenant_autopay_agreements (
    tenant_id integer PRIMARY KEY REFERENCES tenants(id),
    template text NOT NULL,
    version integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by integer
  )`,
];

const APPEND_ONLY_SQL = `
CREATE OR REPLACE FUNCTION reject_autopay_log_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Autopay consent records and change logs are append-only';
END;
$$ LANGUAGE plpgsql;
`;

export async function installAutopaySchema(): Promise<void> {
  for (const statement of AUTOPAY_SCHEMA_SQL) {
    try {
      await pool.query(statement);
    } catch (error) {
      logger.error({ err: error, statement }, "Autopay schema step failed. Existing customer rows were left in place.");
    }
  }
  try {
    await pool.query(APPEND_ONLY_SQL);
    await pool.query(`DROP TRIGGER IF EXISTS customer_autopay_consents_append_only ON customer_autopay_consents`);
    await pool.query(`CREATE TRIGGER customer_autopay_consents_append_only BEFORE UPDATE OR DELETE ON customer_autopay_consents FOR EACH ROW EXECUTE PROCEDURE reject_autopay_log_mutation()`);
    await pool.query(`DROP TRIGGER IF EXISTS customer_autopay_changes_append_only ON customer_autopay_changes`);
    await pool.query(`CREATE TRIGGER customer_autopay_changes_append_only BEFORE UPDATE OR DELETE ON customer_autopay_changes FOR EACH ROW EXECUTE PROCEDURE reject_autopay_log_mutation()`);
  } catch (error) {
    logger.error({ err: error }, "Autopay append-only triggers were not installed. Consent inserts still run.");
  }
}
