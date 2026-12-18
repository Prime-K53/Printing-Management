-- Rollback Migration 0139
DROP INDEX IF EXISTS uq_contract_milestones_receipt_number;

ALTER TABLE contract_assessment_milestones
  DROP COLUMN IF EXISTS financial_txn_date,
  DROP COLUMN IF EXISTS receipt_issued_at;
