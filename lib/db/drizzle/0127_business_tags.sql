-- Shared customer tags. Existing customer labels stay; a label that matches a
-- settings tag ignoring case and extra spaces is stored as that settings name.
CREATE TABLE IF NOT EXISTS business_tags (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  slug text NOT NULL,
  color text NOT NULL DEFAULT '#6b7280',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS tenant_id integer;
ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS color text DEFAULT '#6b7280';
ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tags text[] DEFAULT '{}';
DELETE FROM business_tags newer
USING business_tags older
WHERE newer.tenant_id = older.tenant_id
  AND newer.slug = older.slug
  AND newer.id > older.id;
CREATE UNIQUE INDEX IF NOT EXISTS business_tags_tenant_slug_uidx ON business_tags (tenant_id, slug);
UPDATE customers AS c
SET tags = attached.tags
FROM (
  SELECT c2.id,
    (
      SELECT COALESCE((
        SELECT array_agg(chosen ORDER BY ord)
        FROM (
          SELECT DISTINCT ON (identity)
            CASE WHEN bt.name IS NOT NULL THEN bt.name ELSE u.tag END AS chosen,
            CASE WHEN bt.name IS NOT NULL
              THEN 'lib:' || lower(regexp_replace(btrim(bt.name), '\s+', ' ', 'g'))
              ELSE 'raw:' || u.tag
            END AS identity,
            u.ord
          FROM unnest(c2.tags) WITH ORDINALITY AS u(tag, ord)
          LEFT JOIN business_tags bt
            ON bt.tenant_id = c2.tenant_id
           AND lower(regexp_replace(btrim(bt.name), '\s+', ' ', 'g'))
             = lower(regexp_replace(btrim(u.tag), '\s+', ' ', 'g'))
          ORDER BY identity, u.ord
        ) picked
      ), '{}'::text[])
    ) AS tags
  FROM customers c2
  WHERE c2.tags IS NOT NULL
) attached
WHERE c.id = attached.id
  AND c.tags IS DISTINCT FROM attached.tags;
