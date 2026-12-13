-- Revert migration 0095.
DROP TRIGGER IF EXISTS trg_item_bom_components_updated_at ON item_bom_components;
ALTER TABLE item_bom_components
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS created_at,
  DROP COLUMN IF EXISTS created_by;

DROP TRIGGER IF EXISTS trg_stock_transfers_posted_immutable ON stock_transfers;
DROP TRIGGER IF EXISTS trg_stock_counts_posted_immutable ON stock_counts;
DROP FUNCTION IF EXISTS reject_posted_mutation();

DROP POLICY IF EXISTS p_inventory_lots_isolation ON inventory_lots;
CREATE POLICY p_inventory_lots_isolation ON inventory_lots
  USING (company_id = app_current_company_id());

ALTER TABLE inventory_lots
  DROP CONSTRAINT IF EXISTS inventory_lots_company_id_fkey;
ALTER TABLE inventory_lots
  ADD CONSTRAINT inventory_lots_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE inventory_lots
  DROP CONSTRAINT IF EXISTS inventory_lots_quantity_on_hand_check;

DROP TRIGGER IF EXISTS trg_inventory_movements_append_only ON inventory_movements;
DROP FUNCTION IF EXISTS reject_inventory_movement_mutation();