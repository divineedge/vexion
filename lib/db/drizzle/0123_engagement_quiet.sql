-- Quiet period before a lead or customer moves down one stage.
-- A null amount leaves everyone where they are until the company chooses a period.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS engagement_quiet_amount integer;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS engagement_quiet_unit text NOT NULL DEFAULT 'days';
