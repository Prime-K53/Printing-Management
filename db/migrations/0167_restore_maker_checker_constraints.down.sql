-- Rollback Migration 0167: No-op.
-- Do NOT drop chk_ai_action_approved_identity or chk_ai_action_executed_identity
-- because they belong to migration 0084 (maker-checker integrity invariant).
SELECT 1;
