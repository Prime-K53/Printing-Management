DROP TABLE IF EXISTS ai_automation_runs;
DROP TABLE IF EXISTS ai_automations;
DROP TABLE IF EXISTS ai_workflow_steps;
DROP TABLE IF EXISTS ai_workflow_runs;

DROP INDEX IF EXISTS idx_ai_anomaly_alerts_dedup;
ALTER TABLE ai_anomaly_alerts
  DROP COLUMN IF EXISTS last_seen_at,
  DROP COLUMN IF EXISTS occurrence_count,
  DROP COLUMN IF EXISTS recommended_action,
  DROP COLUMN IF EXISTS impact_summary,
  DROP COLUMN IF EXISTS entity_id,
  DROP COLUMN IF EXISTS entity_type;

ALTER TABLE ocr_extractions NO FORCE ROW LEVEL SECURITY;
