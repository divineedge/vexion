ALTER TABLE ai_employee_grants ADD COLUMN IF NOT EXISTS job_role text;

CREATE TABLE IF NOT EXISTS ai_employee_settings (
  tenant_id integer PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  auto_add boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_employee_drafts (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_id integer,
  live_id integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by_user_id integer REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS ai_employee_drafts_tenant_status_idx ON ai_employee_drafts (tenant_id, status);
