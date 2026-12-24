-- 0159_stock_count_workflow_and_disputes.up.sql
-- Operational control completion:
--   1. Stock count workflow states ('submitted'), review/recount/post attribution,
--      and linked approval_request_id for maker-checker write-off approvals.
--   2. Supporting evidence note column on delivery_disputes.

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'stock_counts'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%status%'
  ) LOOP
    EXECUTE format('ALTER TABLE stock_counts DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE stock_counts
  ADD CONSTRAINT ck_stock_counts_status
  CHECK (status IN ('draft', 'submitted', 'posted', 'voided'));

ALTER TABLE stock_counts
  ADD COLUMN IF NOT EXISTS submitted_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reviewed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS review_note TEXT,
  ADD COLUMN IF NOT EXISTS recount_reason TEXT,
  ADD COLUMN IF NOT EXISTS recount_requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recount_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS posted_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approval_request_id BIGINT REFERENCES approval_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_stock_counts_company_status
  ON stock_counts (company_id, status, count_date DESC);

ALTER TABLE delivery_disputes
  ADD COLUMN IF NOT EXISTS evidence_note TEXT;
