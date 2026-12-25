-- Migration 0170 rollback: Subscription Payment Integrity (Phase 2B-1)

DROP INDEX IF EXISTS uq_sub_pay_one_approved_per_invoice;
DROP INDEX IF EXISTS uq_sub_pay_one_pending_per_invoice;
DROP INDEX IF EXISTS uq_sub_pay_company_idempotency;

ALTER TABLE subscription_payment_submissions
  DROP COLUMN IF EXISTS idempotency_key;

ALTER TABLE subscription_invoices
  DROP CONSTRAINT IF EXISTS chk_subscription_invoices_status;

UPDATE subscription_invoices
   SET status = 'void'
 WHERE status = 'cancelled';

ALTER TABLE subscription_invoices
  ADD CONSTRAINT subscription_invoices_status_check
    CHECK (status IN ('open', 'pending_verification', 'paid', 'void', 'rejected'));
