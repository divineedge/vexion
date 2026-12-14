-- Per-area view/edit grants for API and MCP connections. Empty means no access.
ALTER TABLE external_connections
  ADD COLUMN IF NOT EXISTS area_access jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Keep an existing explicit scope list. Do not turn a scope list into access
-- to every area, and do not grant areas that were not already scoped.
UPDATE external_connections
SET area_access = jsonb_strip_nulls(jsonb_build_object(
  'customers', CASE WHEN 'customers:read' = ANY(scopes) OR 'customers:contact' = ANY(scopes) THEN 'view' END,
  'customerPhone', CASE WHEN 'customers:contact' = ANY(scopes) THEN 'view' END,
  'customerEmail', CASE WHEN 'customers:contact' = ANY(scopes) THEN 'view' END,
  'jobs', CASE WHEN 'jobs:read' = ANY(scopes) THEN 'view' END,
  'equipment', CASE WHEN 'equipment:read' = ANY(scopes) THEN 'view' END,
  'billing', CASE WHEN 'invoices:read' = ANY(scopes) THEN 'view' END,
  'invoiceAmounts', CASE WHEN 'invoices:read' = ANY(scopes) THEN 'view' END,
  'tasks', CASE
    WHEN 'tasks:create' = ANY(scopes) AND allow_writes THEN 'edit'
    WHEN 'tasks:read' = ANY(scopes) OR 'tasks:create' = ANY(scopes) THEN 'view'
  END,
  'communications', CASE
    WHEN 'communications:ingest' = ANY(scopes) AND allow_writes THEN 'edit'
    WHEN 'communications:read' = ANY(scopes) OR 'communications:content' = ANY(scopes) OR 'communications:ingest' = ANY(scopes) THEN 'view'
  END,
  'messageContent', CASE
    WHEN 'communications:content' = ANY(scopes)
      AND ('communications:read' = ANY(scopes) OR 'communications:ingest' = ANY(scopes) OR 'communications:content' = ANY(scopes))
    THEN 'view'
  END
))
WHERE area_access = '{}'::jsonb AND cardinality(scopes) > 0;
