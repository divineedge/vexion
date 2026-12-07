-- Google and Facebook ads are their own records, not marketing campaigns.
CREATE TABLE IF NOT EXISTS ads (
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
);
CREATE INDEX IF NOT EXISTS ads_tenant_idx ON ads (tenant_id, status);

CREATE TABLE IF NOT EXISTS ad_uploads (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  ad_id integer NOT NULL REFERENCES ads(id),
  file_name text NOT NULL,
  content_type text NOT NULL,
  bytes bytea NOT NULL,
  size integer NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ad_uploads_ad_idx ON ad_uploads (ad_id, created_at DESC);
