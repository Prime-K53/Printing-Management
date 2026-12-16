-- Rollback Migration 0127: Remove branch statement scope and cross-branch payment metadata

UPDATE payments SET payment_method = 'ACH / Wire' WHERE payment_method = 'Bank Transfer';
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_payment_method_check;
ALTER TABLE payments
  ADD CONSTRAINT payments_payment_method_check
  CHECK (payment_method IN ('Check', 'Credit Card', 'Cash', 'ACH / Wire', 'Mobile Money', 'Wallet'));

DROP INDEX IF EXISTS idx_customer_statements_scope_branch;
ALTER TABLE customer_statements DROP CONSTRAINT IF EXISTS fk_customer_statements_branch;
ALTER TABLE customer_statements DROP CONSTRAINT IF EXISTS ck_customer_statements_scope;
ALTER TABLE customer_statements
  DROP COLUMN IF EXISTS branch_id,
  DROP COLUMN IF EXISTS statement_scope;

DROP INDEX IF EXISTS idx_payment_allocations_target_branch_id;
ALTER TABLE payment_allocations DROP CONSTRAINT IF EXISTS fk_payment_allocations_confirmed_by;
ALTER TABLE payment_allocations DROP CONSTRAINT IF EXISTS fk_payment_allocations_target_branch;
ALTER TABLE payment_allocations DROP CONSTRAINT IF EXISTS fk_payment_allocations_payer_branch;
ALTER TABLE payment_allocations
  DROP COLUMN IF EXISTS confirmed_at,
  DROP COLUMN IF EXISTS confirmed_by_user_id,
  DROP COLUMN IF EXISTS target_branch_id,
  DROP COLUMN IF EXISTS payer_branch_id;

DROP INDEX IF EXISTS idx_payments_target_branch_id;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS fk_payments_alloc_confirmed_by;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS fk_payments_target_branch;
ALTER TABLE payments
  DROP COLUMN IF EXISTS allocation_confirmed_at,
  DROP COLUMN IF EXISTS allocation_confirmed_by_user_id,
  DROP COLUMN IF EXISTS cross_branch_confirmed,
  DROP COLUMN IF EXISTS target_branch_id;
