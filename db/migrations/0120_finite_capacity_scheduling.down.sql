-- Down migration for 0120_finite_capacity_scheduling

DROP TABLE IF EXISTS production_schedule_slots;

ALTER TABLE printing_jobs
  DROP CONSTRAINT IF EXISTS ck_printing_jobs_priority_level,
  DROP CONSTRAINT IF EXISTS ck_printing_jobs_setup_minutes,
  DROP COLUMN IF EXISTS due_date,
  DROP COLUMN IF EXISTS priority_level,
  DROP COLUMN IF EXISTS setup_minutes,
  DROP COLUMN IF EXISTS scheduled_start_at,
  DROP COLUMN IF EXISTS scheduled_end_at,
  DROP COLUMN IF EXISTS estimated_completion_at,
  DROP COLUMN IF EXISTS schedule_locked;

DROP TABLE IF EXISTS machine_calendar_exceptions;
DROP TABLE IF EXISTS machine_shift_calendars;
