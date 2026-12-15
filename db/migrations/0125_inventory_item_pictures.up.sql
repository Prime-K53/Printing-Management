-- Migration 0125: Add optional picture storage column on inventory_items
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS image_url TEXT;
