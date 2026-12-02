ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS catalog_kind text NOT NULL DEFAULT 'part';

CREATE INDEX IF NOT EXISTS inventory_items_catalog_kind_idx ON inventory_items (tenant_id, catalog_kind);

-- Existing linked items become kits. Quantities and link rows stay as they are.
UPDATE inventory_items AS item
SET catalog_kind = 'kit'
WHERE item.catalog_kind = 'part'
  AND EXISTS (
    SELECT 1 FROM inventory_part_links AS link
    WHERE link.parent_item_id = item.id
      AND link.tenant_id = item.tenant_id
  );
