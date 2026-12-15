-- A customer can require prepayment even when the job is under the company amount.
-- Existing customers stay unmarked. The company hold or block choice is unchanged.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS require_prepayment boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN customers.require_prepayment IS 'When true, this customer''s jobs require prepayment even under the company job amount. Scheduling still uses the company hold or block mode and existing payment records.';
