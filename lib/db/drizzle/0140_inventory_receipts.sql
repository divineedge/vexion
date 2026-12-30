-- Inventory receipts from vendor invoices. Existing stock and invoice rows stay.
-- A pending receipt does not change quantity or unit cost.
ALTER TABLE vendor_invoice_line_items ADD COLUMN IF NOT EXISTS inventory_item_id integer;
CREATE TABLE IF NOT EXISTS inventory_receipts (
  id uuid PRIMARY KEY,
  company_id integer NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL REFERENCES vendor_invoice_records(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received')),
  stock_applied boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz,
  received_by integer
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_receipts_invoice_uidx ON inventory_receipts (company_id, invoice_id);
CREATE INDEX IF NOT EXISTS inventory_receipts_company_status_idx ON inventory_receipts (company_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS inventory_receipt_lines (
  id uuid PRIMARY KEY,
  receipt_id uuid NOT NULL REFERENCES inventory_receipts(id) ON DELETE CASCADE,
  invoice_line_id uuid NOT NULL REFERENCES vendor_invoice_line_items(id) ON DELETE CASCADE,
  inventory_item_id integer NOT NULL REFERENCES inventory_items(id),
  item_name text NOT NULL,
  sku text NOT NULL DEFAULT '',
  quantity numeric(12, 3) NOT NULL,
  unit_cost numeric(12, 4) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS inventory_receipt_lines_receipt_idx ON inventory_receipt_lines (receipt_id);
