-- One company-wide default estimate template. Invoice templates already use default_invoice_template_id.
ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS default_estimate_template_id INTEGER;
