-- A light schedule hold waits for an existing deposit or prepayment record.
-- payment_hold_until in the future occupies the time. Clearing it locks the time after payment.
-- payment_hold_released_at means the window passed and the time is open again.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payment_hold_until timestamptz;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payment_hold_kind text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS payment_hold_released_at timestamptz;
COMMENT ON COLUMN jobs.payment_hold_until IS 'Light schedule hold. In the future, the job occupies the time until a deposit or prepayment is recorded. Null locks the time.';
COMMENT ON COLUMN jobs.payment_hold_kind IS 'deposit = payment to get on the schedule. prepayment = payment before the job is done.';
COMMENT ON COLUMN jobs.payment_hold_released_at IS 'The hold window passed without payment. This job no longer occupies the time.';
