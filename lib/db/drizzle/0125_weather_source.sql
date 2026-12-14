-- Company weather source, and the source plus rainfast watch stored on each chemical record.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS weather_source text NOT NULL DEFAULT 'estimated';
ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS weather_source text;
ALTER TABLE chemical_applications ADD COLUMN IF NOT EXISTS rainfast_watch jsonb;
