-- Migration 0128 down.
ALTER TABLE inventory_movements
  DROP COLUMN IF EXISTS location_allocations;

DROP INDEX IF EXISTS ix_inventory_movements_location_allocations;