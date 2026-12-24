-- Waitlist deadlines, complete-after dates, and reminder tracking.
-- Existing jobs keep their current values. New columns start null.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_deadline text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_complete_after text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_remind_days_before integer;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waitlist_reminder_sent_on text;
