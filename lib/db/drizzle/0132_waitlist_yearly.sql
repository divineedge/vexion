-- Yearly waitlist jobs with a seasonal window.
-- Existing jobs keep their current values. New columns start null.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_recurs_yearly boolean;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_window_start text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_window_end text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_series_id integer;
