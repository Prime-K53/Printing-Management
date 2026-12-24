-- 0159_stock_count_workflow_and_disputes.down.sql
ALTER TABLE delivery_disputes
  DROP COLUMN IF EXISTS evidence_note;

DROP INDEX IF EXISTS ix_stock_counts_company_status;

ALTER TABLE stock_counts
  DROP COLUMN IF EXISTS approval_request_id,
  DROP COLUMN IF EXISTS posted_at,
  DROP COLUMN IF EXISTS posted_by,
  DROP COLUMN IF EXISTS recount_requested_at,
  DROP COLUMN IF EXISTS recount_requested_by,
  DROP COLUMN IF EXISTS recount_reason,
  DROP COLUMN IF EXISTS review_note,
  DROP COLUMN IF EXISTS reviewed_at,
  DROP COLUMN IF EXISTS reviewed_by,
  DROP COLUMN IF EXISTS submitted_at,
  DROP COLUMN IF EXISTS submitted_by;

ALTER TABLE stock_counts
  DROP CONSTRAINT IF EXISTS ck_stock_counts_status;

UPDATE stock_counts
   SET status = 'draft'
 WHERE status = 'submitted';

ALTER TABLE stock_counts
  ADD CONSTRAINT stock_counts_status_check
  CHECK (status IN ('draft', 'posted', 'voided'));
