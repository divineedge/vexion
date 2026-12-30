-- Company lead time for vendor bill due alerts. Existing tenants get the 3-day default.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS vendor_bill_alert_days integer NOT NULL DEFAULT 3;
ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS due_alert_pushed text;
