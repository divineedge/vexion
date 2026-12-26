-- Per-employee API credentials. Existing business-wide connections stay unbound.
ALTER TABLE external_connections
  ADD COLUMN IF NOT EXISTS employee_id integer REFERENCES users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS external_connections_employee_uidx
  ON external_connections (employee_id) WHERE employee_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ai_employee_access_codes (
  employee_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES external_connections(id) ON DELETE CASCADE,
  access_code_hash text NOT NULL,
  access_code_prefix text NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_employee_access_codes_hash_uidx ON ai_employee_access_codes (access_code_hash);
CREATE INDEX IF NOT EXISTS ai_employee_access_codes_tenant_idx ON ai_employee_access_codes (tenant_id);
