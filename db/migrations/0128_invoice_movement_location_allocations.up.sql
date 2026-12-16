-- Migration 0128: Record the per-location stock deductions made by invoice issues.
--
-- stock_balances is the per-location ledger, but inventory issues historically
-- wrote inventory_items.on_hand / item_variants.on_hand without recording which
-- locations were debited. Voiding an invoice therefore restored the company-wide
-- quantity but could not restore each location accurately.
--
-- location_allocations stores the exact [{location, qty}] debits for an issue
-- movement so void/reversal can add the quantities back to the same locations.
ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS location_allocations JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS ix_inventory_movements_location_allocations
  ON inventory_movements USING GIN (location_allocations);