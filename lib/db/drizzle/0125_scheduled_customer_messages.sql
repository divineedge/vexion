-- A text or email can wait until a chosen time. The existing senders dispatch it.
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;
CREATE INDEX IF NOT EXISTS communications_log_scheduled_idx ON communications_log (scheduled_at) WHERE status = 'scheduled';
