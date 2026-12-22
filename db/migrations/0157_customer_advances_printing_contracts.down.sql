-- 0157_customer_advances_printing_contracts.down.sql
-- Safe rollback ONLY in a disposable/empty-of-0157-data environment.
-- Refuses to drop columns or constraints if any printing_contract allocations,
-- printing_contract source references, or non-zero contract funding movements exist,
-- because rolling back would otherwise destroy financial audit history.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM customer_advance_allocations WHERE destination_type = 'printing_contract'
  ) THEN
    RAISE EXCEPTION 'Cannot roll back 0157 while printing_contract advance allocations exist';
  END IF;

  IF EXISTS (
    SELECT 1 FROM customer_advances WHERE source_type = 'printing_contract'
  ) THEN
    RAISE EXCEPTION 'Cannot roll back 0157 while customer_advances reference printing_contract sources';
  END IF;

  IF EXISTS (
    SELECT 1 FROM customer_advance_allocations WHERE source_doc_type = 'printing_contract'
  ) THEN
    RAISE EXCEPTION 'Cannot roll back 0157 while customer_advance_allocations reference printing_contract sources';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM printing_contracts
     WHERE COALESCE(topup_amount, 0) > 0
        OR COALESCE(released_to_advance_amount, 0) > 0
        OR COALESCE(forfeited_amount, 0) > 0
  ) THEN
    RAISE EXCEPTION 'Cannot roll back 0157 while printing_contracts contain topup, release, or forfeiture history';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_cust_adv_alloc_ownership_guard ON customer_advance_allocations;
DROP FUNCTION IF EXISTS trg_cust_adv_alloc_ownership_guard();

ALTER TABLE customer_advances
  DROP CONSTRAINT IF EXISTS ck_customer_advances_source_type,
  DROP CONSTRAINT IF EXISTS ck_customer_advances_source;

ALTER TABLE customer_advances
  ADD CONSTRAINT ck_customer_advances_source_type
  CHECK (source_type IN ('quote', 'sales_order', 'unallocated'));

ALTER TABLE customer_advances
  ADD CONSTRAINT ck_customer_advances_source
  CHECK (
    (source_type = 'unallocated' AND source_id IS NULL)
    OR (source_type IN ('quote', 'sales_order') AND source_id IS NOT NULL)
  );

ALTER TABLE customer_advance_allocations
  DROP CONSTRAINT IF EXISTS ck_cust_adv_alloc_source_doc_type;

ALTER TABLE customer_advance_allocations
  ADD CONSTRAINT ck_cust_adv_alloc_source_doc_type
  CHECK (source_doc_type IN ('quote', 'sales_order', 'unallocated'));

ALTER TABLE printing_contracts
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_forfeited_amount,
  DROP COLUMN IF EXISTS forfeited_amount,
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_released_to_adv,
  DROP COLUMN IF EXISTS released_to_advance_amount,
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_topup_amount,
  DROP COLUMN IF EXISTS topup_amount,
  DROP CONSTRAINT IF EXISTS ck_printing_contracts_funding_source,
  DROP COLUMN IF EXISTS funding_source;

DROP INDEX IF EXISTS ix_cust_adv_alloc_dest_type;
DROP INDEX IF EXISTS ix_cust_adv_alloc_contract;

ALTER TABLE customer_advance_allocations
  DROP CONSTRAINT IF EXISTS ck_cust_adv_alloc_dest_shape,
  DROP CONSTRAINT IF EXISTS fk_cust_adv_alloc_contract,
  DROP CONSTRAINT IF EXISTS ck_cust_adv_alloc_purpose,
  DROP COLUMN IF EXISTS allocation_purpose,
  DROP COLUMN IF EXISTS printing_contract_id,
  DROP CONSTRAINT IF EXISTS ck_cust_adv_alloc_dest_type,
  DROP COLUMN IF EXISTS destination_type;

ALTER TABLE customer_advance_allocations
  ALTER COLUMN invoice_id SET NOT NULL;

