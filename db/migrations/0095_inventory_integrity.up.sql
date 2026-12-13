-- Migration 0095: Inventory integrity hardening.
--  * inventory_movements becomes a true append-only ledger (block UPDATE/DELETE).
--  * inventory_lots: non-negative quantity, consistent RLS, RESTRICT company FK.
--  * stock_counts / stock_transfers: posted/voided rows become immutable.
--  * item_bom_components: audit columns (created_by/created_at/updated_at).

-- 1) Append-only stock ledger ------------------------------------------------
CREATE OR REPLACE FUNCTION reject_inventory_movement_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'inventory_movements is append-only; % is not permitted', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_inventory_movements_append_only ON inventory_movements;
CREATE TRIGGER trg_inventory_movements_append_only
  BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION reject_inventory_movement_mutation();

-- 2) inventory_lots hardening ----------------------------------------------
ALTER TABLE inventory_lots
  DROP CONSTRAINT IF EXISTS inventory_lots_quantity_on_hand_check;
ALTER TABLE inventory_lots
  ADD CONSTRAINT inventory_lots_quantity_on_hand_check
  CHECK (quantity_on_hand >= 0) NOT VALID;

-- Company FK: CASCADE -> RESTRICT (match every other inventory table).
ALTER TABLE inventory_lots
  DROP CONSTRAINT IF EXISTS inventory_lots_company_id_fkey;
ALTER TABLE inventory_lots
  ADD CONSTRAINT inventory_lots_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE RESTRICT;

-- RLS: use the shared app_rls_allowed() helper (honours bypass, adds WITH CHECK).
DROP POLICY IF EXISTS p_inventory_lots_isolation ON inventory_lots;
CREATE POLICY p_inventory_lots_isolation ON inventory_lots
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 3) Posted/voided immutability for counts and transfers -------------------
CREATE OR REPLACE FUNCTION reject_posted_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status IN ('posted', 'voided') THEN
    RAISE EXCEPTION 'row is % and cannot be modified or deleted', OLD.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'posted/voided rows cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_stock_counts_posted_immutable ON stock_counts;
CREATE TRIGGER trg_stock_counts_posted_immutable
  BEFORE UPDATE OR DELETE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION reject_posted_mutation();

DROP TRIGGER IF EXISTS trg_stock_transfers_posted_immutable ON stock_transfers;
CREATE TRIGGER trg_stock_transfers_posted_immutable
  BEFORE UPDATE OR DELETE ON stock_transfers
  FOR EACH ROW EXECUTE FUNCTION reject_posted_mutation();

-- 4) BOM audit columns -----------------------------------------------------
ALTER TABLE item_bom_components
  ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS trg_item_bom_components_updated_at ON item_bom_components;
CREATE TRIGGER trg_item_bom_components_updated_at
  BEFORE UPDATE ON item_bom_components
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();