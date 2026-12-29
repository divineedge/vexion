-- Customer review tracking. Existing rows stay unmarked and keep their other fields.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_review_left boolean NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_review_left_at timestamptz;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS facebook_review_left boolean NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS facebook_review_left_at timestamptz;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_review_request_sent_at timestamptz;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_review_request_channel text;
