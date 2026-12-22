-- 0157_customer_advances_printing_contracts.down.sql
-- Safe rollback only when no printing_contract allocations exist.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM customer_advance_allocations WHERE destination_type = 'printing_contract'
  ) THEN
    RAISE EXCEPTION 'Cannot roll back 0157 while printing_contract advance allocations exist';
  END IF;
END $$;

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
