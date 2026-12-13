-- Migration 0116 down: Drop notification engine tables and revert milestone columns.

DROP TABLE IF EXISTS notification_deliveries CASCADE;
DROP TABLE IF EXISTS notification_reads CASCADE;
DROP TABLE IF EXISTS notifications CASCADE;
DROP TABLE IF EXISTS notification_rules CASCADE;

UPDATE contract_assessment_milestones SET status = 'pending' WHERE status = 'cancelled';

ALTER TABLE contract_assessment_milestones
  DROP CONSTRAINT IF EXISTS contract_assessment_milestones_status_check;

ALTER TABLE contract_assessment_milestones
  ADD CONSTRAINT contract_assessment_milestones_status_check
  CHECK (status IN ('pending', 'completed'));

ALTER TABLE contract_assessment_milestones
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS schedule_version;
