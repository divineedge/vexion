-- A business customer stays one account. People at that business are contacts.
-- Existing customers stay person accounts. This does not create a contact from a current name.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_kind text NOT NULL DEFAULT 'person';

CREATE TABLE IF NOT EXISTS customer_contacts (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  customer_id integer NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text,
  email text,
  role text,
  is_call_contact boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_contacts_customer_idx ON customer_contacts (tenant_id, customer_id);
