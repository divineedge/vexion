-- The mailing address can point at one of this customer's properties.
-- A different billing address leaves the column null and is not stored as a property.
-- Existing customers and properties are left unchanged.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_property_id integer REFERENCES properties(id) ON DELETE SET NULL;
