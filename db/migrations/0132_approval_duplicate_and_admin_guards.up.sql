-- Migration 0132: maker-checker and duplicate-approval guards.
--
-- 1. Collapse duplicate pending approval requests (keep the earliest per
--    company/action/entity) by cancelling the rest with an audit note.
-- 2. Cancel pending contract_activation requests raised by Administrators:
--    Administrator-initiated activation must go through customer
--    acceptance/signature, not an internal approval.
-- 3. Enforce one pending approval per company/action/entity with a partial
--    unique index so retries/concurrent requests cannot create duplicates.
SET LOCAL app.bypass_rls = 'on';

WITH ranked AS (
  SELECT id,
         FIRST_VALUE(id) OVER (
           PARTITION BY company_id, action_type, entity_type, entity_id
           ORDER BY id ASC
         ) AS keep_id
  FROM approval_requests
  WHERE status = 'pending'
    AND entity_id IS NOT NULL
)
UPDATE approval_requests ar
SET status = 'cancelled',
    decided_by = ar.requested_by,
    decided_at = NOW(),
    decision_note = 'Duplicate of approval request #' || r.keep_id || ' cancelled to prevent duplicate approvals'
FROM ranked r
WHERE ar.id = r.id
  AND r.keep_id <> ar.id;

UPDATE approval_requests ar
SET status = 'cancelled',
    decided_by = ar.requested_by,
    decided_at = NOW(),
    decision_note = 'Cancelled: administrator requester; customer acceptance/signature is required for contract activation'
WHERE ar.status = 'pending'
  AND ar.action_type = 'contract_activation'
  AND EXISTS (
    SELECT 1
    FROM company_memberships cm
    WHERE cm.company_id = ar.company_id
      AND cm.user_id = ar.requested_by
      AND cm.role = 'Administrator'
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_approval_requests_one_pending_per_entity
  ON approval_requests (company_id, action_type, entity_type, entity_id)
  WHERE status = 'pending' AND entity_id IS NOT NULL;