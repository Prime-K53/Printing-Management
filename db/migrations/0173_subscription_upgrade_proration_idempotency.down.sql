DROP INDEX IF EXISTS uq_sub_invoice_upgrade_idempotency;
ALTER TABLE subscription_invoices
  DROP COLUMN IF EXISTS idempotency_request_hash,
  DROP COLUMN IF EXISTS idempotency_key;
