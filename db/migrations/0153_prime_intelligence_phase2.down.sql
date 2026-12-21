-- Revert 0153: Prime Intelligence Phase 2

ALTER TABLE ocr_extractions
  DROP COLUMN IF EXISTS prepared_action_id,
  DROP COLUMN IF EXISTS matched_vendor_id,
  DROP COLUMN IF EXISTS page_count;

DROP INDEX IF EXISTS idx_ai_automations_event;
ALTER TABLE ai_automations
  DROP COLUMN IF EXISTS last_notification_at,
  DROP COLUMN IF EXISTS failure_count,
  DROP COLUMN IF EXISTS dedup_window_minutes,
  DROP COLUMN IF EXISTS trigger_event;

DROP INDEX IF EXISTS idx_ai_workflow_runs_recovery;
ALTER TABLE ai_workflow_steps
  DROP COLUMN IF EXISTS duration_ms,
  DROP COLUMN IF EXISTS failure_class,
  DROP COLUMN IF EXISTS max_retries,
  DROP COLUMN IF EXISTS is_idempotent,
  DROP COLUMN IF EXISTS depends_on_step_key;

ALTER TABLE ai_workflow_runs
  DROP COLUMN IF EXISTS evidence_hash,
  DROP COLUMN IF EXISTS records_touched_jsonb,
  DROP COLUMN IF EXISTS tools_invoked_jsonb,
  DROP COLUMN IF EXISTS recovery_checkpoint,
  DROP COLUMN IF EXISTS timeout_ms,
  DROP COLUMN IF EXISTS max_retries,
  DROP COLUMN IF EXISTS retry_count,
  DROP COLUMN IF EXISTS failure_class,
  DROP COLUMN IF EXISTS requesting_role;

ALTER TABLE ai_automations DROP CONSTRAINT IF EXISTS ck_ai_automations_frequency;
UPDATE ai_automations SET frequency = 'manual' WHERE frequency = 'event';
ALTER TABLE ai_automations
  ADD CONSTRAINT ck_ai_automations_frequency
  CHECK (frequency IN ('hourly', 'daily', 'weekly', 'monthly', 'manual'));

ALTER TABLE ai_workflow_steps DROP CONSTRAINT IF EXISTS ck_ai_workflow_steps_status;
UPDATE ai_workflow_steps SET status = 'skipped' WHERE status = 'rejected';
ALTER TABLE ai_workflow_steps
  ADD CONSTRAINT ck_ai_workflow_steps_status
  CHECK (status IN ('pending', 'proposed', 'prepared', 'approved', 'executing', 'completed', 'failed', 'skipped'));

ALTER TABLE ai_workflow_runs DROP CONSTRAINT IF EXISTS ck_ai_workflow_runs_status;
UPDATE ai_workflow_runs SET status = 'failed' WHERE status = 'partially_completed';
UPDATE ai_workflow_runs SET status = 'cancelled' WHERE status = 'rejected';
ALTER TABLE ai_workflow_runs
  ADD CONSTRAINT ck_ai_workflow_runs_status
  CHECK (status IN ('pending', 'proposed', 'prepared', 'awaiting_approval', 'approved', 'executing', 'completed', 'failed', 'cancelled'));
