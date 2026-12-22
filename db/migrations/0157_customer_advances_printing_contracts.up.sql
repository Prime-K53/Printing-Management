-- 0157_customer_advances_printing_contracts.up.sql
-- Integrate Customer Advances (GL 2320) with Printing Contracts (GL 2300).
-- Extends customer_advance_allocations with first-class printing_contract destination
-- and adds backward-compatible funding metadata to printing_contracts.
-- Preserves all existing RLS, append-only triggers, reversal uniqueness, and historical wallet contracts.

-- 1. Extend customer_advance_allocations for printing_contract destination
ALTER TABLE customer_advance_allocations
  ADD COLUMN IF NOT EXISTS destination_type VARCHAR(24) NOT NULL DEFAULT 'invoice';

ALTER TABLE customer_advance_allocations
  DROP CONSTRAINT IF EXISTS ck_cust_adv_alloc_dest_type;

ALTER TABLE customer_advance_allocations
  ADD CONSTRAINT ck_cust_adv_alloc_dest_type
  CHECK (destination_type IN ('invoice', 'printing_contract'));

ALTER TABLE customer_advance_allocations
  ALTER COLUMN invoice_id DROP NOT NULL;

ALTER TABLE customer_advance_allocations
  ADD COLUMN IF NOT EXISTS printing_contract_id BIGINT;

ALTER TABLE customer_advance_allocations
  ADD COLUMN IF NOT EXISTS allocation_purpose VARCHAR(24);

UPDATE customer_advance_allocations
   SET allocation_purpose = 'invoice_settlement'
 WHERE allocation_purpose IS NULL AND destination_type = 'invoice';

ALTER TABLE customer_advance_allocations
  DROP CONSTRAINT IF EXISTS ck_cust_adv_alloc_purpose;

ALTER TABLE customer_advance_allocations
  ADD CONSTRAINT ck_cust_adv_alloc_purpose
  CHECK (
    allocation_purpose IS NULL OR
    allocation_purpose IN ('invoice_settlement', 'contract_funding', 'contract_topup')
  );

ALTER TABLE customer_advance_allocations
  DROP CONSTRAINT IF EXISTS fk_cust_adv_alloc_contract;

ALTER TABLE customer_advance_allocations
  ADD CONSTRAINT fk_cust_adv_alloc_contract
  FOREIGN KEY (company_id, printing_contract_id)
  REFERENCES printing_contracts (company_id, id) ON DELETE RESTRICT;

ALTER TABLE customer_advance_allocations
  DROP CONSTRAINT IF EXISTS ck_cust_adv_alloc_dest_shape;

ALTER TABLE customer_advance_allocations
  ADD CONSTRAINT ck_cust_adv_alloc_dest_shape
  CHECK (
    (destination_type = 'invoice' AND invoice_id IS NOT NULL AND printing_contract_id IS NULL)
    OR
    (destination_type = 'printing_contract' AND printing_contract_id IS NOT NULL AND invoice_id IS NULL)
  );

CREATE INDEX IF NOT EXISTS ix_cust_adv_alloc_contract
  ON customer_advance_allocations (company_id, printing_contract_id, id ASC)
  WHERE printing_contract_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_cust_adv_alloc_dest_type
  ON customer_advance_allocations (company_id, destination_type, created_at DESC);

-- 2. Add funding source and lifecycle accounting tracking columns on printing_contracts
ALTER TABLE printing_contracts
  ADD COLUMN IF NOT EXISTS funding_source VARCHAR(24) NOT NULL DEFAULT 'customer_advance';

ALTER TABLE printing_contracts
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_funding_source;

ALTER TABLE printing_contracts
  ADD CONSTRAINT ck_printing_contracts_funding_source
  CHECK (funding_source IN ('customer_advance', 'legacy_wallet'));

ALTER TABLE printing_contracts
  ADD COLUMN IF NOT EXISTS topup_amount NUMERIC(19,4) NOT NULL DEFAULT 0.0000;

ALTER TABLE printing_contracts
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_topup_amount;

ALTER TABLE printing_contracts
  ADD CONSTRAINT ck_printing_contracts_topup_amount
  CHECK (topup_amount >= 0);

ALTER TABLE printing_contracts
  ADD COLUMN IF NOT EXISTS released_to_advance_amount NUMERIC(19,4) NOT NULL DEFAULT 0.0000;

ALTER TABLE printing_contracts
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_released_to_adv;

ALTER TABLE printing_contracts
  ADD CONSTRAINT ck_printing_contracts_released_to_adv
  CHECK (released_to_advance_amount >= 0);

ALTER TABLE printing_contracts
  ADD COLUMN IF NOT EXISTS forfeited_amount NUMERIC(19,4) NOT NULL DEFAULT 0.0000;

ALTER TABLE printing_contracts
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_forfeited_amount;

ALTER TABLE printing_contracts
  ADD CONSTRAINT ck_printing_contracts_forfeited_amount
  CHECK (forfeited_amount >= 0);

-- Backfill historical wallet-funded contracts safely so they remain intact and identifiable.
-- Do NOT perform blind balance conversion or rewrite historical journals/wallet rows.
UPDATE printing_contracts pc
   SET funding_source = 'legacy_wallet'
 WHERE pc.funding_source = 'customer_advance'
   AND EXISTS (
     SELECT 1
       FROM customer_wallet_allocations cwa
      WHERE cwa.company_id = pc.company_id
        AND cwa.contract_id = pc.id
        AND cwa.allocation_type = 'contract'
   )
   AND NOT EXISTS (
     SELECT 1
       FROM customer_advance_allocations caa
      WHERE caa.company_id = pc.company_id
        AND caa.printing_contract_id = pc.id
        AND caa.destination_type = 'printing_contract'
   );

-- Ensure GL 2300 (Unearned Contract Retainers) account metadata stays distinct from 2310 and 2320.
COMMENT ON COLUMN customer_advance_allocations.destination_type IS
  'Allocation target: invoice (reduces AR) or printing_contract (reclassifies 2320 -> contract liability e.g. 2300).';
COMMENT ON COLUMN printing_contracts.funding_source IS
  'Authoritative funding channel: customer_advance (GL 2320 -> 2300) for new contracts, or legacy_wallet (GL 2310 -> 2300) for historical contracts.';

-- 3. Allow 'printing_contract' as a valid source_type on customer_advances and source_doc_type on allocations
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'customer_advances'::regclass
       AND contype = 'c'
       AND (pg_get_constraintdef(oid) ILIKE '%source_type%' OR conname = 'ck_customer_advances_source')
  LOOP
    EXECUTE format('ALTER TABLE customer_advances DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'customer_advance_allocations'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%source_doc_type%'
  LOOP
    EXECUTE format('ALTER TABLE customer_advance_allocations DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE customer_advances
  ADD CONSTRAINT ck_customer_advances_source_type
  CHECK (source_type IN ('quote', 'sales_order', 'printing_contract', 'unallocated'));

ALTER TABLE customer_advances
  ADD CONSTRAINT ck_customer_advances_source
  CHECK (
    (source_type = 'unallocated' AND source_id IS NULL)
    OR (source_type IN ('quote', 'sales_order', 'printing_contract') AND source_id IS NOT NULL)
  );

ALTER TABLE customer_advance_allocations
  ADD CONSTRAINT ck_cust_adv_alloc_source_doc_type
  CHECK (source_doc_type IN ('quote', 'sales_order', 'printing_contract', 'unallocated'));

-- 4. Database-level ownership & integrity guard on customer_advance_allocations inserts.
--    Preserves append-only update/delete trigger, RLS, FORCE ROW LEVEL SECURITY, and uq_cust_adv_alloc_reversal_once.
CREATE OR REPLACE FUNCTION trg_cust_adv_alloc_ownership_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_adv_cust       BIGINT;
  v_adv_dept       BIGINT;
  v_adv_branch     BIGINT;
  v_dest_cust      BIGINT;
  v_dest_branch    BIGINT;
  v_funding_source VARCHAR(24);
  v_orig           RECORD;
BEGIN
  SELECT customer_id, department_customer_id, receiving_branch_id
    INTO v_adv_cust, v_adv_dept, v_adv_branch
    FROM customer_advances
   WHERE company_id = NEW.company_id
     AND id = NEW.advance_id;

  IF v_adv_cust IS NULL THEN
    RAISE EXCEPTION 'ADVANCE_NOT_FOUND: advance % not found in company %', NEW.advance_id, NEW.company_id;
  END IF;

  IF NEW.customer_id <> v_adv_cust OR NEW.customer_id <> v_adv_dept THEN
    RAISE EXCEPTION 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED: allocation customer does not match advance owner';
  END IF;

  IF NEW.destination_type = 'printing_contract' THEN
    SELECT school_customer_id, branch_id, COALESCE(funding_source, 'customer_advance')
      INTO v_dest_cust, v_dest_branch, v_funding_source
      FROM printing_contracts
     WHERE company_id = NEW.company_id
       AND id = NEW.printing_contract_id;

    IF v_dest_cust IS NULL THEN
      RAISE EXCEPTION 'CONTRACT_NOT_FOUND: printing contract % not found in company %', NEW.printing_contract_id, NEW.company_id;
    END IF;
    IF v_dest_cust <> NEW.customer_id THEN
      RAISE EXCEPTION 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED: printing contract belongs to a different customer or department';
    END IF;
    IF v_funding_source = 'legacy_wallet' THEN
      RAISE EXCEPTION 'LEGACY_WALLET_CONTRACT: customer advances cannot allocate to a legacy wallet contract';
    END IF;
    IF v_adv_branch IS NOT NULL AND v_dest_branch IS NOT NULL AND v_adv_branch <> v_dest_branch THEN
      RAISE EXCEPTION 'BRANCH_OWNERSHIP_MISMATCH: advance branch does not match printing contract branch';
    END IF;
  ELSIF NEW.destination_type = 'invoice' THEN
    SELECT customer_id, branch_id
      INTO v_dest_cust, v_dest_branch
      FROM invoices
     WHERE company_id = NEW.company_id
       AND id = NEW.invoice_id;

    IF v_dest_cust IS NULL THEN
      RAISE EXCEPTION 'INVOICE_NOT_FOUND: invoice % not found in company %', NEW.invoice_id, NEW.company_id;
    END IF;
    IF v_dest_cust <> NEW.customer_id THEN
      RAISE EXCEPTION 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED: invoice belongs to a different customer or department';
    END IF;
    IF v_adv_branch IS NOT NULL AND v_dest_branch IS NOT NULL AND v_adv_branch <> v_dest_branch THEN
      RAISE EXCEPTION 'BRANCH_OWNERSHIP_MISMATCH: advance branch does not match invoice branch';
    END IF;
  END IF;

  IF NEW.entry_type = 'reversal' THEN
    SELECT advance_id, customer_id, destination_type, invoice_id, printing_contract_id, amount, entry_type
      INTO v_orig
      FROM customer_advance_allocations
     WHERE company_id = NEW.company_id
       AND id = NEW.reverses_allocation_id;

    IF NOT FOUND OR v_orig.entry_type <> 'allocation' THEN
      RAISE EXCEPTION 'INVALID_REVERSAL: referenced allocation % not found or not reversible', NEW.reverses_allocation_id;
    END IF;
    IF v_orig.advance_id <> NEW.advance_id
       OR v_orig.customer_id <> NEW.customer_id
       OR v_orig.destination_type <> NEW.destination_type
       OR v_orig.invoice_id IS DISTINCT FROM NEW.invoice_id
       OR v_orig.printing_contract_id IS DISTINCT FROM NEW.printing_contract_id THEN
      RAISE EXCEPTION 'INVALID_REVERSAL: reversal ownership or destination does not match original allocation';
    END IF;
    IF NEW.amount > v_orig.amount THEN
      RAISE EXCEPTION 'INVALID_REVERSAL: reversal amount exceeds original allocation amount';
    END IF;
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_cust_adv_alloc_ownership_guard ON customer_advance_allocations;
CREATE TRIGGER trg_cust_adv_alloc_ownership_guard
  BEFORE INSERT ON customer_advance_allocations
  FOR EACH ROW EXECUTE FUNCTION trg_cust_adv_alloc_ownership_guard();

