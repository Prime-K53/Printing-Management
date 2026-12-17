-- Migration 0132 down: remove the partial unique index.
-- Duplicate cancellations performed by the up migration are data cleanup and
-- are not restored.
SET LOCAL app.bypass_rls = 'on';
DROP INDEX IF EXISTS uq_approval_requests_one_pending_per_entity;