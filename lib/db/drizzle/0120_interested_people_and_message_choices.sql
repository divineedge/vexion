-- Interested people stay their own records. Customers and employees are not rewritten.
CREATE TABLE IF NOT EXISTS prospective_people (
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
);
CREATE INDEX IF NOT EXISTS prospective_people_tenant_idx ON prospective_people (tenant_id);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS receive_texts boolean;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS receive_emails boolean;
UPDATE customers SET receive_texts = NOT COALESCE(sms_opt_out, false) WHERE receive_texts IS NULL;
UPDATE customers SET receive_emails = NOT COALESCE(email_opt_out, false) WHERE receive_emails IS NULL;
ALTER TABLE customers ALTER COLUMN receive_texts SET DEFAULT true;
ALTER TABLE customers ALTER COLUMN receive_emails SET DEFAULT true;
ALTER TABLE customers ALTER COLUMN receive_texts SET NOT NULL;
ALTER TABLE customers ALTER COLUMN receive_emails SET NOT NULL;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_invoice_delivery text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_estimate_delivery text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_contact_method text;

ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'customers';
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'marketing';
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS provider_state text;

ALTER TABLE broadcast_recipients ADD COLUMN IF NOT EXISTS prospective_person_id integer;
ALTER TABLE broadcast_recipients ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE broadcast_recipients ALTER COLUMN customer_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS outreach_preference_links (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  token_hash text NOT NULL UNIQUE,
  channel text NOT NULL,
  customer_id integer,
  prospective_person_id integer,
  broadcast_id integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outreach_preference_links_tenant_idx ON outreach_preference_links (tenant_id);
