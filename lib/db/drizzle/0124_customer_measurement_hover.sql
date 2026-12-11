-- What a signed-in customer sees when hovering a measured area.
-- 'both' keeps the previous behavior: each area shows the units it was measured with.
ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS customer_measurement_hover text NOT NULL DEFAULT 'both';
