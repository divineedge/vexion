CREATE TABLE IF NOT EXISTS private_objects (
  object_path text PRIMARY KEY,
  content_type text NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
