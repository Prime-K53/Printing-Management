-- Migration 0110: Authoritative Raw Material Purchase-to-Inventory Conversion & Unit Costing
-- Ensures inventory_items explicitly tracks purchase_unit_cost (cost per purchase_unit)
-- separately from unit_cost / avg_cost (cost per inventory/usage unit), plus costing_method.
-- Safe backfill normalizes legacy un-moved seeded/edited raw materials to usage-unit basis
-- without altering any posted GL journals or existing stock movement history.

ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS purchase_unit_cost NUMERIC(19,6) NOT NULL DEFAULT 0.000000 CHECK (purchase_unit_cost >= 0),
  ADD COLUMN IF NOT EXISTS costing_method VARCHAR(32) NOT NULL DEFAULT 'weighted_average';

UPDATE inventory_items
SET costing_method = CASE
  WHEN item_type = 'printed_product' THEN 'bom_rollup'
  WHEN item_type = 'printing_service' AND EXISTS (
    SELECT 1 FROM item_bom_components b
    WHERE b.company_id = inventory_items.company_id AND b.parent_item_id = inventory_items.id
  ) THEN 'bom_rollup'
  WHEN item_type = 'printing_service' THEN 'standard_cost'
  ELSE 'weighted_average'
END;

-- Case A: Raw materials with existing 'bill' or 'production_consume' movements ALREADY have
-- on_hand and avg_cost stored in inventory/usage units. Populate purchase_unit_cost cleanly
-- without touching historical movements or on_hand.
UPDATE inventory_items ii
SET
  purchase_unit_cost = CASE
    WHEN ii.conversion_factor > 0 AND ii.unit_cost > (ii.avg_cost * ii.conversion_factor * 0.5)
      THEN ROUND(ii.unit_cost, 6)
    WHEN ii.avg_cost > 0 AND ii.conversion_factor > 0
      THEN ROUND(ii.avg_cost * ii.conversion_factor, 6)
    ELSE ROUND(ii.unit_cost, 6)
  END,
  unit_cost = CASE
    WHEN ii.avg_cost > 0 THEN ROUND(ii.avg_cost, 6)
    WHEN ii.conversion_factor > 0 THEN ROUND(ii.unit_cost / ii.conversion_factor, 6)
    ELSE ROUND(ii.unit_cost, 6)
  END
WHERE ii.item_type = 'raw_material'
  AND EXISTS (
    SELECT 1 FROM inventory_movements m
    WHERE m.company_id = ii.company_id
      AND m.item_id = ii.id
      AND m.source_type IN ('bill', 'production_consume', 'production_issue', 'production_return')
  );

-- Case B: Raw materials with conversion_factor > 1 that have ONLY legacy un-converted
-- movements (none of the usage-unit sources above), e.g., seeded items or item master edits:
-- convert on_hand/reserved_qty/reorder_point to inventory/usage units and unit_cost/avg_cost
-- to per-usage-unit costs, preserving total inventory value (on_hand * avg_cost).
UPDATE inventory_items ii
SET
  purchase_unit_cost = ROUND(GREATEST(ii.unit_cost, 0), 6),
  on_hand = ROUND(ii.on_hand * ii.conversion_factor, 6),
  reserved_qty = ROUND(ii.reserved_qty * ii.conversion_factor, 6),
  reorder_point = ROUND(ii.reorder_point * ii.conversion_factor, 6),
  unit_cost = ROUND(ii.unit_cost / ii.conversion_factor, 6),
  avg_cost = ROUND(
    (CASE WHEN ii.unit_cost > 0 AND ii.avg_cost > 0 AND ii.unit_cost <> ii.avg_cost
       THEN ii.unit_cost
       WHEN ii.avg_cost > 0 THEN ii.avg_cost
       ELSE ii.unit_cost
     END) / ii.conversion_factor,
    6
  )
WHERE ii.item_type = 'raw_material'
  AND ii.conversion_factor > 1
  AND ii.purchase_unit_cost = 0
  AND NOT EXISTS (
    SELECT 1 FROM inventory_movements m
    WHERE m.company_id = ii.company_id
      AND m.item_id = ii.id
      AND m.source_type IN ('bill', 'production_consume', 'production_issue', 'production_return')
  );

-- Case C: Raw materials with conversion_factor = 1 and stationery items
UPDATE inventory_items
SET purchase_unit_cost = ROUND(unit_cost, 6)
WHERE item_type IN ('raw_material', 'stationery')
  AND purchase_unit_cost = 0;

-- Keep toner material_specifications.yield_per_purchase_unit synced with conversion_factor where out of sync
UPDATE material_specifications ms
SET yield_per_purchase_unit = ROUND(ii.conversion_factor, 4)
FROM inventory_items ii
WHERE ii.company_id = ms.company_id
  AND ii.id = ms.inventory_item_id
  AND ms.material_category = 'toner'
  AND ii.conversion_factor > 1
  AND COALESCE(ms.yield_per_purchase_unit, 0) <> ii.conversion_factor;
