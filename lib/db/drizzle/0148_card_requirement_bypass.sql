ALTER TABLE customers ADD COLUMN IF NOT EXISTS card_requirement_bypassed boolean NOT NULL DEFAULT false;
