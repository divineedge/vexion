-- People who contact the company for work stay leads until accepted work is done or paid.
-- Existing rows remain customers in the active group.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS record_kind text NOT NULL DEFAULT 'customer';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS engagement text NOT NULL DEFAULT 'active';
CREATE INDEX IF NOT EXISTS customers_tenant_record_kind_idx ON customers (tenant_id, record_kind, engagement);
