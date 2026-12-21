-- 0152: Prime Intelligence platform foundation
--  1. Harden ocr_extractions with FORCE ROW LEVEL SECURITY (matches 0106/0107).
--  2. Extend ai_anomaly_alerts for per-entity deduplication, severity escalation,
--     impact summary, and recommended actions.
--  3. Add ai_workflow_runs & ai_workflow_steps for multi-step controlled execution.
--  4. Add ai_automations & ai_automation_runs for scheduled/event-triggered intelligence.

-- 1) Harden ocr_extractions RLS
ALTER TABLE ocr_extractions FORCE ROW LEVEL SECURITY;

-- 2) Enrich ai_anomaly_alerts
ALTER TABLE ai_anomaly_alerts
  ADD COLUMN IF NOT EXISTS entity_type VARCHAR(64),
  ADD COLUMN IF NOT EXISTS entity_id VARCHAR(64),
  ADD COLUMN IF NOT EXISTS impact_summary TEXT,
  ADD COLUMN IF NOT EXISTS recommended_action TEXT,
  ADD COLUMN IF NOT EXISTS occurrence_count INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_ai_anomaly_alerts_dedup
  ON ai_anomaly_alerts (company_id, anomaly_type, entity_type, entity_id, status);

-- 3) Multi-step workflow runs & steps
CREATE TABLE IF NOT EXISTS ai_workflow_runs (
  id BIGSERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  workflow_type VARCHAR(64) NOT NULL,
  title VARCHAR(255) NOT NULL,
  instruction TEXT,
  idempotency_key VARCHAR(128),
  authority_level VARCHAR(16) NOT NULL DEFAULT 'prepare'
    CHECK (authority_level IN ('observe', 'recommend', 'prepare', 'execute')),
  status VARCHAR(24) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'proposed', 'prepared', 'awaiting_approval', 'approved', 'executing', 'completed', 'failed', 'cancelled')),
  context_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary_jsonb JSONB,
  error TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_workflow_runs_idempotency
  ON ai_workflow_runs (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_workflow_runs_company_status
  ON ai_workflow_runs (company_id, status, created_at DESC);

ALTER TABLE ai_workflow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_workflow_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY p_ai_workflow_runs_isolation ON ai_workflow_runs
  USING (company_id = current_setting('app.current_company_id', TRUE)::INTEGER)
  WITH CHECK (company_id = current_setting('app.current_company_id', TRUE)::INTEGER);

CREATE TABLE IF NOT EXISTS ai_workflow_steps (
  id BIGSERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  workflow_run_id BIGINT NOT NULL REFERENCES ai_workflow_runs(id) ON DELETE CASCADE,
  step_order INTEGER NOT NULL,
  step_key VARCHAR(64) NOT NULL,
  title VARCHAR(255) NOT NULL,
  agent_name VARCHAR(64) NOT NULL,
  authority_level VARCHAR(16) NOT NULL DEFAULT 'observe'
    CHECK (authority_level IN ('observe', 'recommend', 'prepare', 'execute')),
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'proposed', 'prepared', 'approved', 'executing', 'completed', 'failed', 'skipped')),
  input_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_jsonb JSONB,
  proposed_action_id INTEGER REFERENCES ai_proposed_actions(id) ON DELETE SET NULL,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workflow_run_id, step_order)
);

CREATE INDEX IF NOT EXISTS idx_ai_workflow_steps_run
  ON ai_workflow_steps (company_id, workflow_run_id, step_order ASC);

ALTER TABLE ai_workflow_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_workflow_steps FORCE ROW LEVEL SECURITY;
CREATE POLICY p_ai_workflow_steps_isolation ON ai_workflow_steps
  USING (company_id = current_setting('app.current_company_id', TRUE)::INTEGER)
  WITH CHECK (company_id = current_setting('app.current_company_id', TRUE)::INTEGER);

-- 4) Recurring & event-triggered AI automations
CREATE TABLE IF NOT EXISTS ai_automations (
  id BIGSERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  automation_type VARCHAR(64) NOT NULL,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  frequency VARCHAR(24) NOT NULL DEFAULT 'daily'
    CHECK (frequency IN ('hourly', 'daily', 'weekly', 'monthly', 'manual')),
  authority_level VARCHAR(16) NOT NULL DEFAULT 'observe'
    CHECK (authority_level IN ('observe', 'recommend', 'prepare')),
  config_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  paused_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_status VARCHAR(24),
  last_error TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_automations_due
  ON ai_automations (company_id, enabled, paused_at, next_run_at);

ALTER TABLE ai_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_automations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_ai_automations_isolation ON ai_automations
  USING (company_id = current_setting('app.current_company_id', TRUE)::INTEGER)
  WITH CHECK (company_id = current_setting('app.current_company_id', TRUE)::INTEGER);

CREATE TABLE IF NOT EXISTS ai_automation_runs (
  id BIGSERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  automation_id BIGINT NOT NULL REFERENCES ai_automations(id) ON DELETE CASCADE,
  trigger_source VARCHAR(24) NOT NULL DEFAULT 'scheduler'
    CHECK (trigger_source IN ('scheduler', 'manual', 'event')),
  status VARCHAR(24) NOT NULL
    CHECK (status IN ('running', 'completed', 'failed')),
  summary TEXT,
  result_jsonb JSONB,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_automation_runs_automation
  ON ai_automation_runs (company_id, automation_id, started_at DESC);

ALTER TABLE ai_automation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_automation_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY p_ai_automation_runs_isolation ON ai_automation_runs
  USING (company_id = current_setting('app.current_company_id', TRUE)::INTEGER)
  WITH CHECK (company_id = current_setting('app.current_company_id', TRUE)::INTEGER);
