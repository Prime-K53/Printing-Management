-- Rollback Migration 0166: Phase 4 — Enterprise-Wide Business Intelligence.

DROP INDEX IF EXISTS idx_ai_proposed_actions_finding;
DROP INDEX IF EXISTS uq_ai_proposed_actions_idempotency;

ALTER TABLE ai_proposed_actions
  DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS last_error,
  DROP COLUMN IF EXISTS business_hub,
  DROP COLUMN IF EXISTS requires_human_approval,
  DROP COLUMN IF EXISTS authority_level,
  DROP COLUMN IF EXISTS source_finding_id;

ALTER TABLE ai_proposed_actions DROP CONSTRAINT IF EXISTS ck_ai_proposed_actions_status;
UPDATE ai_proposed_actions SET status = 'rejected' WHERE status = 'failed';
ALTER TABLE ai_proposed_actions
  ADD CONSTRAINT ai_proposed_actions_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'executed'));

DROP TABLE IF EXISTS ai_monitoring_config;
DROP TABLE IF EXISTS ai_finding_history;

DROP INDEX IF EXISTS idx_ai_alerts_active_dedup;
DROP INDEX IF EXISTS idx_ai_alerts_priority_status;
DROP INDEX IF EXISTS idx_ai_alerts_assignee_status;
DROP INDEX IF EXISTS idx_ai_alerts_cat_status;

ALTER TABLE ai_anomaly_alerts
  DROP COLUMN IF EXISTS resolved_by,
  DROP COLUMN IF EXISTS acknowledged_at,
  DROP COLUMN IF EXISTS acknowledged_by,
  DROP COLUMN IF EXISTS dismissal_reason,
  DROP COLUMN IF EXISTS resolution_note,
  DROP COLUMN IF EXISTS authority_level,
  DROP COLUMN IF EXISTS responsible_role,
  DROP COLUMN IF EXISTS assigned_to_user_id,
  DROP COLUMN IF EXISTS priority,
  DROP COLUMN IF EXISTS data_completeness,
  DROP COLUMN IF EXISTS confidence_pct,
  DROP COLUMN IF EXISTS detection_method,
  DROP COLUMN IF EXISTS source_refs_jsonb,
  DROP COLUMN IF EXISTS source_module,
  DROP COLUMN IF EXISTS finding_category;

ALTER TABLE ai_anomaly_alerts DROP CONSTRAINT IF EXISTS ck_ai_anomaly_alerts_status;
UPDATE ai_anomaly_alerts SET status = 'acknowledged' WHERE status = 'investigating';
ALTER TABLE ai_anomaly_alerts
  ADD CONSTRAINT ai_anomaly_alerts_status_check
  CHECK (status IN ('open', 'acknowledged', 'resolved', 'dismissed'));
