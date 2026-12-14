ALTER TABLE "properties" ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone;
ALTER TABLE "properties" ADD COLUMN IF NOT EXISTS "is_archived" boolean DEFAULT false NOT NULL;
