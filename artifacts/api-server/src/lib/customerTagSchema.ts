/** Additive customer-tag storage. Existing customer rows and unmatched labels stay. */
export const REWRITE_CUSTOMER_TAG_LABELS_SQL = `UPDATE customers
SET tags = (
  SELECT COALESCE((
    SELECT array_agg(chosen ORDER BY ord)
    FROM (
      SELECT DISTINCT ON (identity)
        CASE WHEN lower(regexp_replace(btrim(tag), '\\s+', ' ', 'g')) = $2
               OR lower(regexp_replace(btrim(tag), '\\s+', ' ', 'g')) = $3
          THEN $4 ELSE tag END AS chosen,
        CASE WHEN lower(regexp_replace(btrim(tag), '\\s+', ' ', 'g')) = $2
               OR lower(regexp_replace(btrim(tag), '\\s+', ' ', 'g')) = $3
          THEN 'lib:' || $5 ELSE 'raw:' || tag END AS identity,
        ord
      FROM unnest(customers.tags) WITH ORDINALITY AS u(tag, ord)
      ORDER BY identity, ord
    ) picked
  ), '{}'::text[])
)
WHERE tenant_id = $1
  AND tags IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM unnest(tags) AS tag
    WHERE lower(regexp_replace(btrim(tag), '\\s+', ' ', 'g')) = $2
       OR lower(regexp_replace(btrim(tag), '\\s+', ' ', 'g')) = $3
  )`;

export const CUSTOMER_TAG_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS business_tags (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  slug text NOT NULL,
  color text NOT NULL DEFAULT '#6b7280',
  created_at timestamptz NOT NULL DEFAULT now()
)`,
  `ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS tenant_id integer`,
  `ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS name text`,
  `ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS slug text`,
  `ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS color text DEFAULT '#6b7280'`,
  `ALTER TABLE business_tags ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now()`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS tags text[] DEFAULT '{}'`,
  `DELETE FROM business_tags newer
USING business_tags older
WHERE newer.tenant_id = older.tenant_id
  AND newer.slug = older.slug
  AND newer.id > older.id`,
  `CREATE UNIQUE INDEX IF NOT EXISTS business_tags_tenant_slug_uidx ON business_tags (tenant_id, slug)`,
  `UPDATE customers AS c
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
              THEN 'lib:' || lower(regexp_replace(btrim(bt.name), '\\s+', ' ', 'g'))
              ELSE 'raw:' || u.tag
            END AS identity,
            u.ord
          FROM unnest(c2.tags) WITH ORDINALITY AS u(tag, ord)
          LEFT JOIN business_tags bt
            ON bt.tenant_id = c2.tenant_id
           AND lower(regexp_replace(btrim(bt.name), '\\s+', ' ', 'g'))
             = lower(regexp_replace(btrim(u.tag), '\\s+', ' ', 'g'))
          ORDER BY identity, u.ord
        ) picked
      ), '{}'::text[])
    ) AS tags
  FROM customers c2
  WHERE c2.tags IS NOT NULL
) attached
WHERE c.id = attached.id
  AND c.tags IS DISTINCT FROM attached.tags`,
];
