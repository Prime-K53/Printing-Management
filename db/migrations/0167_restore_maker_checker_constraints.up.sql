-- Migration 0167: Phase 5 — Restore maker-checker identity CHECK constraints
-- on ai_proposed_actions for any database that already applied the initial
-- version of migration 0166 before the status-constraint drop loop was narrowed.
-- Fully idempotent and preserves existing legacy rows via NOT VALID.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'ai_proposed_actions'::regclass
       AND conname = 'chk_ai_action_approved_identity'
  ) THEN
    ALTER TABLE ai_proposed_actions
      ADD CONSTRAINT chk_ai_action_approved_identity
      CHECK (status NOT IN ('approved', 'executed') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'ai_proposed_actions'::regclass
       AND conname = 'chk_ai_action_executed_identity'
  ) THEN
    ALTER TABLE ai_proposed_actions
      ADD CONSTRAINT chk_ai_action_executed_identity
      CHECK (status <> 'executed' OR (executed_by IS NOT NULL AND executed_at IS NOT NULL))
      NOT VALID;
  END IF;
END $$;
