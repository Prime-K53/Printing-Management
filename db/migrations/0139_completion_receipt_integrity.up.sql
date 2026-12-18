-- Migration 0139: Assessment Completion Receipt Integrity, Issuance Metadata & Unique Numbering
-- Adds explicit financial transaction date and receipt issuance timestamp columns on
-- contract_assessment_milestones, deduplicates any legacy completion_receipt_number values,
-- backfills historical completed milestones, and enforces per-company uniqueness on
-- completion_receipt_number.

ALTER TABLE contract_assessment_milestones
  ADD COLUMN IF NOT EXISTS receipt_issued_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS financial_txn_date DATE;

DO $$
BEGIN
  SET LOCAL app.bypass_rls = 'on';

  -- Backfill financial_txn_date and receipt_issued_at for already-completed milestones.
  UPDATE contract_assessment_milestones m
     SET financial_txn_date = COALESCE(
           m.financial_txn_date,
           (SELECT jt.txn_date
              FROM journal_transactions jt
             WHERE jt.company_id = m.company_id
               AND jt.id = m.journal_txn_id
             LIMIT 1),
           m.completed_date
         ),
         receipt_issued_at = COALESCE(m.receipt_issued_at, m.completed_at, NOW())
   WHERE m.status = 'completed'
     AND (m.financial_txn_date IS NULL OR m.receipt_issued_at IS NULL);

  -- Ensure no legacy duplicate completion_receipt_number blocks unique index creation.
  WITH ranked AS (
    SELECT id,
           company_id,
           completion_receipt_number,
           ROW_NUMBER() OVER (PARTITION BY company_id, completion_receipt_number ORDER BY id ASC) AS rn
      FROM contract_assessment_milestones
     WHERE completion_receipt_number IS NOT NULL
  )
  UPDATE contract_assessment_milestones m
     SET completion_receipt_number = m.completion_receipt_number || '-' || m.id::TEXT
    FROM ranked r
   WHERE m.id = r.id
     AND m.company_id = r.company_id
     AND r.rn > 1;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_contract_milestones_receipt_number
  ON contract_assessment_milestones (company_id, completion_receipt_number)
  WHERE completion_receipt_number IS NOT NULL;
