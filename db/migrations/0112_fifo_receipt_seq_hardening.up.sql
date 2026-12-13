-- 0112 — FIFO ordering hardening
--
-- FIFO allocation must follow the order in which stock was actually posted.
-- `receipt_at` is an editable business timestamp and can be backdated, so it
-- cannot be the authoritative ordering key: a backdated lot posted today must
-- not jump ahead of lots already consumed. `receipt_seq` is database-assigned
-- at insert time, unique, and never re-used.

-- Identity values are already unique (one global sequence). Enforce that at
-- the schema level and stop callers from supplying an arbitrary sequence.
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_lots_receipt_seq
  ON inventory_lots (receipt_seq);

ALTER TABLE inventory_lots
  ALTER COLUMN receipt_seq SET NOT NULL;

ALTER TABLE inventory_lots
  ALTER COLUMN receipt_seq SET GENERATED ALWAYS;

CREATE INDEX IF NOT EXISTS ix_inventory_lots_fifo_receipt_seq
  ON inventory_lots (company_id, item_id, receipt_seq ASC, id ASC);

-- The posting sequence joins the immutable fields of a posted lot.
CREATE OR REPLACE FUNCTION reject_lot_financial_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.received_qty_base IS DISTINCT FROM OLD.received_qty_base
     OR NEW.landed_total_cost IS DISTINCT FROM OLD.landed_total_cost
     OR NEW.landed_unit_cost_base IS DISTINCT FROM OLD.landed_unit_cost_base
     OR NEW.purchase_unit_price IS DISTINCT FROM OLD.purchase_unit_price
     OR NEW.receipt_at IS DISTINCT FROM OLD.receipt_at
     OR NEW.receipt_seq IS DISTINCT FROM OLD.receipt_seq
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.source_id IS DISTINCT FROM OLD.source_id THEN
    RAISE EXCEPTION 'inventory_lots original quantity/cost/sequence is immutable after posting'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
