-- Short links and QR codes for public quote and information collection.
-- Existing customers, leads, quotes, and website submissions stay unchanged.
CREATE TABLE IF NOT EXISTS quote_links (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  channel text NOT NULL,
  purpose text NOT NULL DEFAULT 'quote',
  form_template_id integer,
  active boolean NOT NULL DEFAULT true,
  open_count integer NOT NULL DEFAULT 0,
  created_by integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS quote_links_code_key ON quote_links (code);
CREATE INDEX IF NOT EXISTS quote_links_tenant_idx ON quote_links (tenant_id, id);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS quote_link_id integer;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS quote_link_channel text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS quote_link_name text;
