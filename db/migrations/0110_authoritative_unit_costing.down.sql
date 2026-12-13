-- Revert Migration 0110: Authoritative Raw Material Purchase-to-Inventory Conversion & Unit Costing
ALTER TABLE inventory_items
  DROP COLUMN IF EXISTS costing_method,
  DROP COLUMN IF EXISTS purchase_unit_cost;
