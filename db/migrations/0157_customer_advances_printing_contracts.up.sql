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
