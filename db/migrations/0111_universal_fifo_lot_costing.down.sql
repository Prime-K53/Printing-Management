-- Rollback for 0111 universal FIFO lot costing.
DROP TRIGGER IF EXISTS trg_lot_allocations_append_only ON inventory_lot_allocations;
DROP FUNCTION IF EXISTS reject_lot_allocation_mutation();
DROP TRIGGER IF EXISTS trg_inventory_lots_financial_immutable ON inventory_lots;
DROP FUNCTION IF EXISTS reject_lot_financial_mutation();

ALTER TABLE inventory_movements DROP CONSTRAINT IF EXISTS fk_inv_mov_lot;
ALTER TABLE inventory_movements DROP COLUMN IF EXISTS lot_id;

DROP TABLE IF EXISTS inventory_lot_cost_adjustments;
DROP TABLE IF EXISTS inventory_lot_allocations;

DELETE FROM inventory_lots WHERE is_opening_migration = TRUE;

DROP INDEX IF EXISTS ix_inventory_lots_open;
DROP INDEX IF EXISTS ix_inventory_lots_fifo_order;

ALTER TABLE inventory_lots
  DROP CONSTRAINT IF EXISTS inventory_lots_conversion_check,
  DROP CONSTRAINT IF EXISTS inventory_lots_reserved_qty_check,
  DROP CONSTRAINT IF EXISTS inventory_lots_remaining_qty_base_check,
  DROP CONSTRAINT IF EXISTS inventory_lots_received_qty_base_check,
  DROP CONSTRAINT IF EXISTS inventory_lots_status_check;

ALTER TABLE inventory_lots DROP CONSTRAINT IF EXISTS fk_inventory_lots_parent;

ALTER TABLE inventory_lots
  DROP COLUMN IF EXISTS created_by,
  DROP COLUMN IF EXISTS parent_lot_id,
  DROP COLUMN IF EXISTS receipt_seq,
  DROP COLUMN IF EXISTS notes,
  DROP COLUMN IF EXISTS is_opening_migration,
  DROP COLUMN IF EXISTS receipt_at,
  DROP COLUMN IF EXISTS supplier_id,
  DROP COLUMN IF EXISTS purchase_order_id,
  DROP COLUMN IF EXISTS goods_receipt_id,
  DROP COLUMN IF EXISTS source_id,
  DROP COLUMN IF EXISTS source_type,
  DROP COLUMN IF EXISTS lot_status,
  DROP COLUMN IF EXISTS location,
  DROP COLUMN IF EXISTS fx_rate,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS cost_adjustment_total,
  DROP COLUMN IF EXISTS landed_unit_cost_base,
  DROP COLUMN IF EXISTS landed_total_cost,
  DROP COLUMN IF EXISTS other_landed_cost,
  DROP COLUMN IF EXISTS tax_allocated,
  DROP COLUMN IF EXISTS freight_allocated,
  DROP COLUMN IF EXISTS discount_amount,
  DROP COLUMN IF EXISTS purchase_unit_price,
  DROP COLUMN IF EXISTS conversion_factor,
  DROP COLUMN IF EXISTS purchase_unit,
  DROP COLUMN IF EXISTS base_unit,
  DROP COLUMN IF EXISTS reserved_qty_base,
  DROP COLUMN IF EXISTS remaining_qty_base,
  DROP COLUMN IF EXISTS received_qty_base;

ALTER TABLE inventory_items DROP CONSTRAINT IF EXISTS ck_items_non_stocked_types;
ALTER TABLE inventory_items
  ADD CONSTRAINT ck_items_non_stocked_types CHECK (
    item_type IN ('raw_material', 'stationery') OR on_hand = 0
  );

ALTER TABLE inventory_items DROP COLUMN IF EXISTS is_stock_managed;
