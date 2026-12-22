import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';

export async function listAccountingControlEvents(tx: Transaction, companyId: number, limit = 100) {
  const res = await tx.query<any>(
    `SELECT id, control_type, entity_type, entity_id, severity, message, details_json, created_at
       FROM accounting_control_events WHERE company_id=$1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [companyId, Math.max(1, Math.min(500, Number(limit || 100)))]
  );
  return res.rows.map(r => ({ id: Number(r.id), controlType: r.control_type, entityType: r.entity_type, entityId: r.entity_id == null ? null : Number(r.entity_id), severity: r.severity, message: r.message, details: r.details_json || {}, createdAt: r.created_at }));
}

export async function logAccountingControlEvent(tx: Transaction, companyId: number, actor: ActorContext, input: { controlType: string; entityType?: string | null; entityId?: number | null; severity?: 'info'|'warning'|'error'; message: string; details?: any }) {
  const controlType = String(input.controlType || '').trim();
  if (!controlType) throw new AccountingError(400, 'controlType is required', 'INVALID_CONTROL');
  const ins = await tx.query<any>(
    `INSERT INTO accounting_control_events (company_id, control_type, entity_type, entity_id, severity, message, details_json, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING id, created_at`,
    [companyId, controlType, input.entityType || null, input.entityId ?? null, input.severity || 'info', String(input.message || '').trim(), JSON.stringify(input.details || {}), actor.userId]
  );
  return { id: Number(ins.rows[0].id), createdAt: ins.rows[0].created_at };
}

const ALLOWED_JOURNAL_APPROVAL_STATUSES = new Set([
  'draft',
  'pending_approval',
  'approved',
  'rejected',
]);

export async function setJournalApprovalStatus(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  journalTxnId: number,
  status: 'draft' | 'pending_approval' | 'approved' | 'rejected',
  reason?: string | null
) {
  const normalizedStatus = String(status || '').trim() as 'draft' | 'pending_approval' | 'approved' | 'rejected';
  if (!ALLOWED_JOURNAL_APPROVAL_STATUSES.has(normalizedStatus)) {
    throw new AccountingError(400, `Invalid journal approval status '${normalizedStatus}'`, 'INVALID_APPROVAL_STATUS');
  }
  const cleanReason = reason ? String(reason).trim() : null;

  const existingRes = await tx.query<{
    id: number;
    status: string;
    is_posted: boolean;
    approval_status: string;
    created_by: number | null;
    posted_by: number | null;
  }>(
    `SELECT id, status, is_posted, approval_status, created_by, posted_by
       FROM journal_transactions
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, journalTxnId]
  );
  if (existingRes.rows.length === 0) {
    throw new AccountingError(404, 'Journal transaction not found', 'NOT_FOUND');
  }
  const existing = existingRes.rows[0];
  if (existing.status === 'voided') {
    throw new AccountingError(409, 'Approval status cannot be changed on a voided/reversed journal entry', 'JOURNAL_VOIDED');
  }

  // Idempotent no-op when re-confirming an already-approved journal entry
  if (existing.approval_status === 'approved' && normalizedStatus === 'approved') {
    return { id: Number(existing.id), approvalStatus: existing.approval_status, idempotentReplay: true };
  }

  // Block regressing an already-approved posted journal back to draft/pending/rejected
  if (existing.approval_status === 'approved' && existing.is_posted && normalizedStatus !== 'approved') {
    throw new AccountingError(
      409,
      'An already-approved posted journal cannot be reverted; post a controlled reversal instead.',
      'ALREADY_APPROVED'
    );
  }

  // Prevent skipping review from rejected straight to approved
  if (existing.approval_status === 'rejected' && normalizedStatus === 'approved') {
    throw new AccountingError(
      409,
      'A rejected journal must be resubmitted to pending_approval before it can be approved.',
      'INVALID_APPROVAL_TRANSITION'
    );
  }

  // Maker-checker separation of duties: creator/poster cannot approve or reject their own journal
  if (normalizedStatus === 'approved' || normalizedStatus === 'rejected') {
    const makerIds = [existing.created_by, existing.posted_by]
      .filter(v => v !== null && v !== undefined)
      .map(v => Number(v));
    if (makerIds.includes(Number(actor.userId))) {
      throw new AccountingError(
        403,
        'Separation of duties violation: you cannot approve or reject a journal entry you created or posted.',
        'SELF_APPROVAL_FORBIDDEN'
      );
    }
  }

  if (normalizedStatus === 'rejected' && !cleanReason) {
    throw new AccountingError(400, 'A reason is required when rejecting a journal entry.', 'REJECTION_REASON_REQUIRED');
  }

  const res = await tx.query<{ id: number; approval_status: string }>(
    `UPDATE journal_transactions
        SET approval_status = $3::text,
            approved_by = CASE WHEN $3::text = 'approved' THEN $4::bigint ELSE NULL::bigint END,
            approved_at = CASE WHEN $3::text = 'approved' THEN NOW() ELSE NULL::timestamptz END
      WHERE company_id = $1 AND id = $2
      RETURNING id, approval_status`,
    [companyId, journalTxnId, normalizedStatus, actor.userId]
  );

  await logAccountingControlEvent(tx, companyId, actor, {
    controlType: `journal_${normalizedStatus}`,
    entityType: 'journal_transactions',
    entityId: journalTxnId,
    severity: normalizedStatus === 'rejected' ? 'warning' : 'info',
    message: `Journal #${journalTxnId} approval status changed from '${existing.approval_status}' to '${normalizedStatus}'${cleanReason ? `: ${cleanReason}` : ''}`,
    details: { previousStatus: existing.approval_status, newStatus: normalizedStatus, reason: cleanReason },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'JOURNAL_APPROVAL_STATUS_SET',
    tableName: 'journal_transactions',
    recordId: journalTxnId,
    oldValues: { approvalStatus: existing.approval_status },
    newValues: { approvalStatus: normalizedStatus, reason: cleanReason },
  });

  return { id: Number(res.rows[0].id), approvalStatus: res.rows[0].approval_status };
}

