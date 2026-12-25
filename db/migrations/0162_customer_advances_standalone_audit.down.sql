-- Rollback migration 0162: drop audit events table and optional reference columns.
DROP TABLE IF EXISTS customer_advance_audit_events;

ALTER TABLE customer_advances
  DROP CONSTRAINT IF EXISTS fk_customer_advances_rel_quote,
  DROP CONSTRAINT IF EXISTS fk_customer_advances_rel_so,
  DROP CONSTRAINT IF EXISTS fk_customer_advances_rel_contract,
  DROP CONSTRAINT IF EXISTS fk_customer_advances_rel_pjob,
  DROP CONSTRAINT IF EXISTS fk_customer_advances_rel_invoice;

DROP INDEX IF EXISTS ix_customer_advances_rel_quote;
DROP INDEX IF EXISTS ix_customer_advances_rel_so;
DROP INDEX IF EXISTS ix_customer_advances_rel_contract;
DROP INDEX IF EXISTS ix_customer_advances_rel_pjob;
DROP INDEX IF EXISTS ix_customer_advances_rel_invoice;

ALTER TABLE customer_advances
  DROP COLUMN IF EXISTS external_payment_reference,
  DROP COLUMN IF EXISTS description,
  DROP COLUMN IF EXISTS related_quote_id,
  DROP COLUMN IF EXISTS related_sales_order_id,
  DROP COLUMN IF EXISTS related_contract_id,
  DROP COLUMN IF EXISTS related_printing_job_id,
  DROP COLUMN IF EXISTS related_invoice_id;
