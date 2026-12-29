-- Bookkeeper fields. Existing customer, invoice, and vendor invoice rows stay.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 7;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS interest_amount real NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS amount_paid real NOT NULL DEFAULT 0;
ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE TABLE IF NOT EXISTS stripe_ledger_entries (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  amount real NOT NULL,
  fee real NOT NULL DEFAULT 0,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  customer_id integer REFERENCES customers(id),
  invoice_id integer REFERENCES invoices(id),
  stripe_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stripe_ledger_entries_tenant_idx ON stripe_ledger_entries (tenant_id, occurred_at DESC);
