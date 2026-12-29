-- Invoice history keeps every uploaded vendor invoice. Existing rows stay.
-- Duplicate uploads are flagged in the app. They are not deleted here.
ALTER TABLE vendor_invoice_records ADD COLUMN IF NOT EXISTS expense_id integer;
CREATE INDEX IF NOT EXISTS vendor_invoice_records_dup_lookup_idx
  ON vendor_invoice_records (company_id, invoice_number, total_amount);
CREATE INDEX IF NOT EXISTS vendor_invoice_records_uploaded_idx
  ON vendor_invoice_records (company_id, created_at DESC);
