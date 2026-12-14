CREATE TABLE IF NOT EXISTS ai_employee_grants (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  grants jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS ai_employee_grants_tenant_idx ON ai_employee_grants (tenant_id);

CREATE TABLE IF NOT EXISTS ai_provider_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  label text NOT NULL DEFAULT '',
  api_key_encrypted text NOT NULL,
  api_key_hint text NOT NULL,
  base_url text,
  enabled boolean NOT NULL DEFAULT true,
  created_by_user_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_provider_connections_tenant_provider_uidx ON ai_provider_connections (tenant_id, provider);
