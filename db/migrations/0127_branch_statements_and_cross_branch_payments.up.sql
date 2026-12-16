-- Migration 0127: Independent branch statement scope & confirmation-based cross-branch payment tracking.
-- Additive only. Preserves protected-column privileges on customers from migration 0123.

-- 1. Cross-branch payment allocation metadata on payments
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS target_branch_id BIGINT,
  ADD COLUMN IF NOT EXISTS cross_branch_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allocation_confirmed_by_user_id BIGINT,
  ADD COLUMN IF NOT EXISTS allocation_confirmed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payments_target_branch') THEN
    ALTER TABLE payments
      ADD CONSTRAINT fk_payments_target_branch
      FOREIGN KEY (company_id, target_branch_id)
      REFERENCES customer_branches (company_id, id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payments_alloc_confirmed_by') THEN
    ALTER TABLE payments
      ADD CONSTRAINT fk_payments_alloc_confirmed_by
      FOREIGN KEY (allocation_confirmed_by_user_id)
      REFERENCES users (id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_payments_target_branch_id
  ON payments (company_id, target_branch_id)
  WHERE target_branch_id IS NOT NULL;

-- 2. Allocation-level paying vs receiving billing account + confirmation audit columns
ALTER TABLE payment_allocations
  ADD COLUMN IF NOT EXISTS payer_branch_id BIGINT,
  ADD COLUMN IF NOT EXISTS target_branch_id BIGINT,
  ADD COLUMN IF NOT EXISTS confirmed_by_user_id BIGINT,
  ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payment_allocations_payer_branch') THEN
    ALTER TABLE payment_allocations
      ADD CONSTRAINT fk_payment_allocations_payer_branch
      FOREIGN KEY (company_id, payer_branch_id)
      REFERENCES customer_branches (company_id, id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payment_allocations_target_branch') THEN
    ALTER TABLE payment_allocations
      ADD CONSTRAINT fk_payment_allocations_target_branch
      FOREIGN KEY (company_id, target_branch_id)
      REFERENCES customer_branches (company_id, id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payment_allocations_confirmed_by') THEN
    ALTER TABLE payment_allocations
      ADD CONSTRAINT fk_payment_allocations_confirmed_by
      FOREIGN KEY (confirmed_by_user_id)
      REFERENCES users (id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_payment_allocations_target_branch_id
  ON payment_allocations (company_id, target_branch_id)
  WHERE target_branch_id IS NOT NULL;

-- Backfill target_branch_id on existing allocations from the linked invoice's branch_id
UPDATE payment_allocations pa
   SET target_branch_id = inv.branch_id,
       payer_branch_id = COALESCE(pa.payer_branch_id, p.branch_id)
  FROM invoices inv, payments p
 WHERE pa.company_id = inv.company_id
   AND pa.invoice_id = inv.id
   AND pa.company_id = p.company_id
   AND pa.payment_id = p.id
   AND (pa.target_branch_id IS DISTINCT FROM inv.branch_id OR pa.payer_branch_id IS DISTINCT FROM p.branch_id);

-- 3. Scope & branch tracking on archived customer_statements
ALTER TABLE customer_statements
  ADD COLUMN IF NOT EXISTS statement_scope VARCHAR(32) NOT NULL DEFAULT 'individual',
  ADD COLUMN IF NOT EXISTS branch_id BIGINT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_customer_statements_scope') THEN
    ALTER TABLE customer_statements
      ADD CONSTRAINT ck_customer_statements_scope
      CHECK (statement_scope IN ('individual', 'head_office', 'branch', 'consolidated'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_customer_statements_branch') THEN
    ALTER TABLE customer_statements
      ADD CONSTRAINT fk_customer_statements_branch
      FOREIGN KEY (company_id, branch_id)
      REFERENCES customer_branches (company_id, id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_customer_statements_scope_branch
  ON customer_statements (company_id, customer_id, statement_scope, branch_id);

-- 4. Align payments_payment_method_check with application services ('Bank Transfer')
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_payment_method_check;
ALTER TABLE payments
  ADD CONSTRAINT payments_payment_method_check
  CHECK (payment_method IN ('Check', 'Credit Card', 'Cash', 'ACH / Wire', 'Mobile Money', 'Wallet', 'Bank Transfer'));

