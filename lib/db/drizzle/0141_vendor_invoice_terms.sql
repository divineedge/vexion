-- Vendor invoice terms and due dates. Existing invoice rows stay.
ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS payment_terms text;
ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS payment_terms_days integer;
ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS due_date date;
CREATE INDEX IF NOT EXISTS vendor_invoice_records_due_idx ON vendor_invoice_records (company_id, due_date);
