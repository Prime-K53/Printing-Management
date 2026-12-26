-- One server-authoritative upgrade-proration obligation per company/key.
ALTER TABLE subscription_invoices
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS idempotency_request_hash CHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_invoice_upgrade_idempotency
  ON subscription_invoices (company_id, idempotency_key)
  WHERE invoice_type = 'upgrade_proration' AND idempotency_key IS NOT NULL;
