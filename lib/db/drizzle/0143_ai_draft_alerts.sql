-- Recipient choice for the AI draft review popup. Existing users keep the popup on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_draft_alert_popup boolean NOT NULL DEFAULT true;
