-- Rollback Migration 0168: Remove printing job completion event ledger and columns.
DROP TRIGGER IF EXISTS trg_printing_jobs_log_completion_event ON printing_jobs;
DROP TRIGGER IF EXISTS trg_printing_jobs_track_completion_before ON printing_jobs;
DROP FUNCTION IF EXISTS fn_printing_jobs_log_completion_event();
DROP FUNCTION IF EXISTS fn_printing_jobs_track_completion_before();

DROP TRIGGER IF EXISTS trg_pjce_immutable ON printing_job_completion_events;
DROP FUNCTION IF EXISTS fn_pjce_immutable();
DROP TABLE IF EXISTS printing_job_completion_events;

DROP INDEX IF EXISTS ix_printing_jobs_company_completed_at;
ALTER TABLE printing_jobs
  DROP COLUMN IF EXISTS reopened_count,
  DROP COLUMN IF EXISTS completed_at;
