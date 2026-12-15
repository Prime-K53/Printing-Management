-- Revert Migration 0125
ALTER TABLE inventory_items
  DROP COLUMN IF EXISTS image_url;
