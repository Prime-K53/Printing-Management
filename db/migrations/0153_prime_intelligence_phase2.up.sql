-- 0153: Prime Intelligence Phase 2 — Advanced Orchestration & Operational Reliability
--  1. Expand workflow run/step status CHECKs to support partially_completed & rejected.
--  2. Add governance, failure classification, timeout, retry, checkpoint, and evidence
--     columns to ai_workflow_runs and ai_workflow_steps.
--  3. Expand ai_automations frequency CHECK to support event-triggered automations,
--     plus trigger_event, dedup_window_minutes, failure_count, last_notification_at.
--  4. Extend ocr_extractions with page_count, matched_vendor_id, and prepared_action_id.

-- 1) Drop existing unnamed inline CHECK constraints safely via pg_constraint lookup
DO $$
DECLARE
  rec RECORD;
BEGIN
  -- ai_workflow_runs.status CHECK
  FOR rec IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
     WHERE c.conrelid = 'ai_workflow_runs'::regclass
       AND c.contype = 'c'
       AND a.attname = 'status'
  LOOP
    EXECUTE format('ALTER TABLE ai_workflow_runs DROP CONSTRAINT IF EXISTS %I', rec.conname);
  END LOOP;

  -- ai_workflow_steps.status CHECK
  FOR rec IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
     WHERE c.conrelid = 'ai_workflow_steps'::regclass
       AND c.contype = 'c'
       AND a.attname = 'status'
  LOOP
    EXECUTE format('ALTER TABLE ai_workflow_steps DROP CONSTRAINT IF EXISTS %I', rec.conname);
  END LOOP;

  -- ai_automations.frequency CHECK
  FOR rec IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
     WHERE c.conrelid = 'ai_automations'::regclass
       AND c.contype = 'c'
       AND a.attname = 'frequency'
  LOOP
    EXECUTE format('ALTER TABLE ai_automations DROP CONSTRAINT IF EXISTS %I', rec.conname);
  END LOOP;
END $$;

ALTER TABLE ai_workflow_runs
  ADD CONSTRAINT ck_ai_workflow_runs_status
  CHECK (status IN (
    'pending', 'proposed', 'prepared', 'awaiting_approval',
    'approved', 'executing', 'partially_completed',
    'completed', 'failed', 'cancelled', 'rejected'
  ));

ALTER TABLE ai_workflow_steps
  ADD CONSTRAINT ck_ai_workflow_steps_status
  CHECK (status IN (
    'pending', 'proposed', 'prepared', 'approved',
    'executing', 'completed', 'failed', 'skipped', 'rejected'
  ));

ALTER TABLE ai_automations
  ADD CONSTRAINT ck_ai_automations_frequency
  CHECK (frequency IN ('hourly', 'daily', 'weekly', 'monthly', 'manual', 'event'));

-- 2) Governance, failure recovery, and audit evidence columns on workflows
ALTER TABLE ai_workflow_runs
  ADD COLUMN IF NOT EXISTS requesting_role VARCHAR(64),
  ADD COLUMN IF NOT EXISTS failure_class VARCHAR(32),
  ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_retries INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS timeout_ms INTEGER NOT NULL DEFAULT 30000,
  ADD COLUMN IF NOT EXISTS recovery_checkpoint VARCHAR(64),
  ADD COLUMN IF NOT EXISTS tools_invoked_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS records_touched_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS evidence_hash VARCHAR(64);

ALTER TABLE ai_workflow_steps
  ADD COLUMN IF NOT EXISTS depends_on_step_key VARCHAR(64),
  ADD COLUMN IF NOT EXISTS is_idempotent BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS max_retries INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS failure_class VARCHAR(32),
  ADD COLUMN IF NOT EXISTS duration_ms INTEGER;

CREATE INDEX IF NOT EXISTS idx_ai_workflow_runs_recovery
  ON ai_workflow_runs (company_id, status, updated_at DESC)
  WHERE status IN ('executing', 'failed', 'partially_completed');

-- 3) Event-driven triggers, deduplication window, and failure tracking on automations
ALTER TABLE ai_automations
  ADD COLUMN IF NOT EXISTS trigger_event VARCHAR(64),
  ADD COLUMN IF NOT EXISTS dedup_window_minutes INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS failure_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_notification_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ai_automations_event
  ON ai_automations (company_id, trigger_event, enabled)
  WHERE frequency = 'event' AND enabled = TRUE AND paused_at IS NULL;

-- 4) PDF page count, fuzzy vendor match, and pending proposed action link on ocr_extractions
ALTER TABLE ocr_extractions
  ADD COLUMN IF NOT EXISTS page_count INTEGER,
  ADD COLUMN IF NOT EXISTS matched_vendor_id INTEGER REFERENCES vendors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS prepared_action_id INTEGER REFERENCES ai_proposed_actions(id) ON DELETE SET NULL;
