import { readFileSync } from "node:fs";
import { pool } from "@workspace/db";
import { logger } from "./logger";

/**
 * Same statements as lib/db/drizzle/0133_whiteboard_operating_system.sql.
 * Inlined so the production bundle can apply them. The bundled server cannot
 * read that drizzle file from disk.
 */
export const WHITEBOARD_OPERATING_SQL = `-- Additive whiteboard and operating-system tables. Existing rows stay in place.

ALTER TABLE internal_tasks ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE internal_tasks ADD COLUMN IF NOT EXISTS source_id integer;
CREATE INDEX IF NOT EXISTS internal_tasks_source_idx ON internal_tasks (tenant_id, source, source_id);

CREATE TABLE IF NOT EXISTS whiteboard_notes (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  scope text NOT NULL,
  division_id integer REFERENCES divisions(id),
  owner_user_id integer REFERENCES users(id),
  title text NOT NULL DEFAULT '',
  body text NOT NULL,
  color text,
  pinned boolean NOT NULL DEFAULT false,
  reminder_at timestamptz,
  reminder_sent_at timestamptz,
  remind_group boolean NOT NULL DEFAULT true,
  created_by_id integer NOT NULL REFERENCES users(id),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS whiteboard_notes_tenant_scope_idx ON whiteboard_notes (tenant_id, scope, archived_at);
CREATE INDEX IF NOT EXISTS whiteboard_notes_reminder_idx ON whiteboard_notes (reminder_at) WHERE reminder_at IS NOT NULL AND reminder_sent_at IS NULL AND archived_at IS NULL;
ALTER TABLE whiteboard_notes ADD COLUMN IF NOT EXISTS remind_group boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS whiteboard_note_recipients (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  note_id integer NOT NULL REFERENCES whiteboard_notes(id),
  user_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS whiteboard_note_recipients_note_user_uidx ON whiteboard_note_recipients (note_id, user_id);
CREATE INDEX IF NOT EXISTS whiteboard_note_recipients_user_idx ON whiteboard_note_recipients (tenant_id, user_id);

CREATE TABLE IF NOT EXISTS whiteboard_note_replies (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  note_id integer NOT NULL REFERENCES whiteboard_notes(id),
  author_id integer NOT NULL REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS whiteboard_note_replies_note_idx ON whiteboard_note_replies (note_id, created_at);

CREATE TABLE IF NOT EXISTS operating_settings (
  tenant_id integer PRIMARY KEY REFERENCES tenants(id),
  hidden_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  custom_labels jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS operating_direction (
  tenant_id integer PRIMARY KEY REFERENCES tenants(id),
  core_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  core_focus_purpose text NOT NULL DEFAULT '',
  core_focus_niche text NOT NULL DEFAULT '',
  ten_year_target text NOT NULL DEFAULT '',
  five_year_picture text NOT NULL DEFAULT '',
  three_year_picture text NOT NULL DEFAULT '',
  one_year_plan text NOT NULL DEFAULT '',
  marketing_target_market text NOT NULL DEFAULT '',
  marketing_differences text NOT NULL DEFAULT '',
  marketing_process text NOT NULL DEFAULT '',
  marketing_promise text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS operating_core_focus (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  level text NOT NULL,
  division_id integer REFERENCES divisions(id),
  user_id integer REFERENCES users(id),
  purpose text NOT NULL DEFAULT '',
  niche text NOT NULL DEFAULT '',
  shared_with_manager boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS operating_core_focus_division_uidx ON operating_core_focus (tenant_id, division_id) WHERE level = 'division' AND division_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS operating_core_focus_person_uidx ON operating_core_focus (tenant_id, user_id) WHERE level = 'person' AND user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS operating_priorities (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  owner_user_id integer REFERENCES users(id),
  quarter text NOT NULL,
  done_definition text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'on_track',
  archived_at timestamptz,
  created_by_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS operating_priorities_tenant_quarter_idx ON operating_priorities (tenant_id, quarter);

CREATE TABLE IF NOT EXISTS operating_issues (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  details text NOT NULL DEFAULT '',
  horizon text NOT NULL DEFAULT 'short_term',
  status text NOT NULL DEFAULT 'open',
  created_by_id integer NOT NULL REFERENCES users(id),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS operating_issues_tenant_idx ON operating_issues (tenant_id, status);

CREATE TABLE IF NOT EXISTS operating_meetings (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  title text NOT NULL DEFAULT 'Weekly meeting',
  meeting_date text NOT NULL,
  notes text NOT NULL DEFAULT '',
  transcript text NOT NULL DEFAULT '',
  rating integer,
  attendee_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS operating_meetings_tenant_date_idx ON operating_meetings (tenant_id, meeting_date DESC);

CREATE TABLE IF NOT EXISTS operating_assignments (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  meeting_id integer REFERENCES operating_meetings(id),
  task_id integer REFERENCES internal_tasks(id),
  title text NOT NULL,
  assigned_to_user_id integer REFERENCES users(id),
  due_date text,
  status text NOT NULL DEFAULT 'draft',
  created_by_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS operating_assignments_meeting_idx ON operating_assignments (tenant_id, meeting_id);
CREATE INDEX IF NOT EXISTS operating_assignments_task_idx ON operating_assignments (task_id);

CREATE TABLE IF NOT EXISTS operating_checkups (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  year integer NOT NULL,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text NOT NULL DEFAULT '',
  created_by_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS operating_checkups_tenant_year_uidx ON operating_checkups (tenant_id, year);
`;

function statements(sql: string): string[] {
  return sql
    .split(";")
    .map((part) => part.replace(/--.*$/gm, "").trim())
    .filter(Boolean);
}

export function drizzleMigrationMatchesInlineSql(): boolean {
  const file = readFileSync(new URL("../../../../lib/db/drizzle/0133_whiteboard_operating_system.sql", import.meta.url), "utf8");
  const normalize = (sql: string) => sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
  return normalize(file) === normalize(WHITEBOARD_OPERATING_SQL);
}

export async function installWhiteboardOperatingSchema(): Promise<void> {
  for (const statement of statements(WHITEBOARD_OPERATING_SQL)) {
    try {
      await pool.query(statement);
    } catch (error) {
      logger.error({ err: error, statement }, "Whiteboard operating schema step failed. Existing rows were not rewritten.");
    }
  }
}
