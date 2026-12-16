-- Revert Migration 0130

DROP INDEX IF EXISTS ix_invoices_company_status_due;
DROP INDEX IF EXISTS ix_customers_company_company_name_lower;
DROP INDEX IF EXISTS ix_customers_company_name_lower;
CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_company_name_lower ON customers (company_id, LOWER(name));

DROP POLICY IF EXISTS p_recurring_invoice_runs_isolation ON recurring_invoice_runs;
DROP TABLE IF EXISTS recurring_invoice_runs;

ALTER TABLE recurring_invoices
  DROP COLUMN IF EXISTS last_run_error,
  DROP COLUMN IF EXISTS last_run_status,
  DROP COLUMN IF EXISTS requires_approval,
  DROP COLUMN IF EXISTS auto_post,
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS paused_at,
  DROP COLUMN IF EXISTS version;

ALTER TABLE quote_versions
  DROP COLUMN IF EXISTS exchange_rate,
  DROP COLUMN IF EXISTS currency_code;

ALTER TABLE quotes
  DROP COLUMN IF EXISTS exchange_rate,
  DROP COLUMN IF EXISTS currency_code;

ALTER TABLE estimates
  DROP COLUMN IF EXISTS exchange_rate,
  DROP COLUMN IF EXISTS currency_code;

ALTER TABLE credit_memos
  DROP CONSTRAINT IF EXISTS ck_credit_memos_exchange_rate,
  DROP COLUMN IF EXISTS foreign_remaining_credit,
  DROP COLUMN IF EXISTS foreign_total,
  DROP COLUMN IF EXISTS exchange_rate,
  DROP COLUMN IF EXISTS currency_code;

DROP INDEX IF EXISTS ix_credit_applications_company_memo_status;
ALTER TABLE credit_applications
  DROP CONSTRAINT IF EXISTS ck_credit_applications_status,
  DROP COLUMN IF EXISTS reversal_reason,
  DROP COLUMN IF EXISTS reversed_by,
  DROP COLUMN IF EXISTS reversed_at,
  DROP COLUMN IF EXISTS status;
