-- Migration 0170: Subscription Payment Integrity, Settlement Uniqueness & Idempotency (Phase 2B-1)
--
-- Strictly additive & non-destructive:
--   1. Adds optional idempotency_key to subscription_payment_submissions with a
--      per-company partial unique index for safe retry handling.
--   2. Adds partial unique index uq_sub_pay_one_approved_per_invoice guaranteeing
--      at the database level that at most one payment submission can ever settle
--      a given subscription invoice.
--   3. Adds partial unique index uq_sub_pay_one_pending_per_invoice preventing
--      competing pending verification submissions against the same invoice.
--   4. Expands subscription_invoices.status CHECK constraint to explicitly include
--      'cancelled' alongside 'open', 'pending_verification', 'paid', 'void', 'rejected'.
--   5. Preserves existing RLS policies, foreign keys, and append-only audit guard.
--      No redundant tenant/company columns added.

-- ─── 1. Expand subscription_invoices.status CHECK to include 'cancelled' ─────
DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
     WHERE rel.relname = 'subscription_invoices'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE subscription_invoices DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE subscription_invoices
  ADD CONSTRAINT chk_subscription_invoices_status
    CHECK (status IN ('open', 'pending_verification', 'paid', 'void', 'cancelled', 'rejected'));

-- ─── 2. Optional idempotency key on payment submissions ──────────────────────
ALTER TABLE subscription_payment_submissions
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_pay_company_idempotency
  ON subscription_payment_submissions (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ─── 3. Enforce single pending & single approved settlement per invoice ───────
-- Note: Guarded so pre-existing anomalous duplicates (if any existed in legacy
-- databases) fail loudly rather than silently deleting financial records.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_pay_one_pending_per_invoice
  ON subscription_payment_submissions (invoice_id)
  WHERE status = 'pending_verification';

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_pay_one_approved_per_invoice
  ON subscription_payment_submissions (invoice_id)
  WHERE status = 'approved';
