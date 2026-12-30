-- Additive customer view, open, and click tracking. Existing rows stay in place.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS view_count integer NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS first_viewed_at timestamptz;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_viewed_at timestamptz;
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS view_count integer NOT NULL DEFAULT 0;
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS first_viewed_at timestamptz;
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS last_viewed_at timestamptz;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS open_token text;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS open_count integer NOT NULL DEFAULT 0;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS first_opened_at timestamptz;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS last_opened_at timestamptz;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS click_count integer NOT NULL DEFAULT 0;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS first_clicked_at timestamptz;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS last_clicked_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS communications_log_open_token_uidx ON communications_log (open_token) WHERE open_token IS NOT NULL;
CREATE TABLE IF NOT EXISTS document_views (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  document_type text NOT NULL,
  document_id integer NOT NULL,
  customer_id integer REFERENCES customers(id),
  source text NOT NULL,
  viewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS document_views_document_idx ON document_views (tenant_id, document_type, document_id, viewed_at DESC);
CREATE TABLE IF NOT EXISTS communication_opens (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  communication_id integer NOT NULL REFERENCES communications_log(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS communication_opens_communication_idx ON communication_opens (communication_id, opened_at DESC);
CREATE TABLE IF NOT EXISTS tracked_links (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  token text NOT NULL UNIQUE,
  destination_url text NOT NULL,
  communication_id integer REFERENCES communications_log(id) ON DELETE SET NULL,
  document_delivery_id integer,
  document_type text,
  document_id integer,
  broadcast_id integer,
  customer_id integer,
  click_count integer NOT NULL DEFAULT 0,
  first_clicked_at timestamptz,
  last_clicked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tracked_links_communication_idx ON tracked_links (communication_id);
CREATE INDEX IF NOT EXISTS tracked_links_document_idx ON tracked_links (tenant_id, document_type, document_id);
CREATE TABLE IF NOT EXISTS tracked_link_clicks (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  tracked_link_id integer NOT NULL REFERENCES tracked_links(id) ON DELETE CASCADE,
  clicked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tracked_link_clicks_link_idx ON tracked_link_clicks (tracked_link_id, clicked_at DESC);
