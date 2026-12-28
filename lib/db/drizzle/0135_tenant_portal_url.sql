-- Optional owner-set customer portal address. Existing rows stay null and keep the live /portal URL.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS portal_url text;
