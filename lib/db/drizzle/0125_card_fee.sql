ALTER TABLE tenants ADD COLUMN IF NOT EXISTS card_fee_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS card_fee_type text NOT NULL DEFAULT 'percent';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS card_fee_amount real NOT NULL DEFAULT 0;
