-- Existing invoice lines stay classified so they remain in history.
-- New uploads set classified to false until staff finish Send to on every line.
ALTER TABLE vendor_invoice_line_items ADD COLUMN IF NOT EXISTS classified boolean NOT NULL DEFAULT true;
