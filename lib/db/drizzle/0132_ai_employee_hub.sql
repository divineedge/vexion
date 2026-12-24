CREATE TABLE IF NOT EXISTS ai_employee_sops (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id integer REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  body text NOT NULL,
  category text NOT NULL DEFAULT 'general',
  source text NOT NULL DEFAULT 'internal',
  created_by_user_id integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_employee_sops_tenant_idx ON ai_employee_sops (tenant_id);

CREATE TABLE IF NOT EXISTS ai_employee_notifications (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id integer REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL,
  question text NOT NULL,
  answer text,
  status text NOT NULL DEFAULT 'open',
  sop_id integer REFERENCES ai_employee_sops(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  answered_by_user_id integer REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS ai_employee_notifications_tenant_status_idx ON ai_employee_notifications (tenant_id, status);
