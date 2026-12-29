-- Shared property tags. Existing property rows stay. A label that matches a
-- settings tag ignoring case and extra spaces is stored as that settings name.
ALTER TABLE properties ADD COLUMN IF NOT EXISTS tags text[] DEFAULT '{}';
UPDATE properties AS p
SET tags = attached.tags
FROM (
  SELECT p2.id,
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
          FROM unnest(p2.tags) WITH ORDINALITY AS u(tag, ord)
          LEFT JOIN business_tags bt
            ON bt.tenant_id = p2.tenant_id
           AND lower(regexp_replace(btrim(bt.name), '\s+', ' ', 'g'))
             = lower(regexp_replace(btrim(u.tag), '\s+', ' ', 'g'))
          ORDER BY identity, u.ord
        ) picked
      ), '{}'::text[])
    ) AS tags
  FROM properties p2
  WHERE p2.tags IS NOT NULL
) attached
WHERE p.id = attached.id
  AND p.tags IS DISTINCT FROM attached.tags;
