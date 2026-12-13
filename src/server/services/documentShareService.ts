import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { CompanyRole, hasPermission } from '../permissions.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { getDocumentPreviewPayload, UnifiedDocumentKind } from './documentsService.ts';

export const SHAREABLE_DOCUMENT_KINDS: readonly UnifiedDocumentKind[] = [
  'invoice',
  'sales_receipt',
  'estimate',
  'quote',
  'credit_memo',
  'payment_receipt',
  'bill',
  'purchase_order',
  'contract',
  'exam_batch',
  'printing_job',
  'attachment',
] as const;

let shareKeyFallback: string | null = null;
function shareTokenLookup(token: string): string {
  const key =
    process.env.DOCUMENT_SHARE_KEY ||
    process.env.QR_TOKEN_KEY ||
    process.env.AUTH_SESSION_SECRET ||
    (shareKeyFallback ??= crypto.randomBytes(32).toString('hex'));
  return crypto.createHmac('sha256', key).update(token).digest('hex');
}

export function hasDocumentKindReadPermission(role: CompanyRole, kind: UnifiedDocumentKind): boolean {
  if (!hasPermission(role, 'attachments:read')) return false;
  switch (kind) {
    case 'bill':
    case 'purchase_order':
      return hasPermission(role, 'bills:read');
    case 'invoice':
    case 'sales_receipt':
    case 'credit_memo':
    case 'payment_receipt':
      return hasPermission(role, 'invoices:read');
    case 'quote':
    case 'estimate':
      return hasPermission(role, 'estimates:read');
    case 'contract':
    case 'printing_job':
      return hasPermission(role, 'printing:read');
    case 'exam_batch':
      return hasPermission(role, 'exams:view') || hasPermission(role, 'printing:read');
    case 'attachment':
      return hasPermission(role, 'attachments:read');
    default:
      return false;
  }
}

export async function createDocumentShareLink(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    documentKind: UnifiedDocumentKind;
    documentId: number;
    expiresHours?: number;
    baseUrl?: string;
    attachmentsDir?: string;
  }
): Promise<{
  token: string;
  sharePath: string;
  shareUrl: string;
  expiresAt: string;
  documentKind: UnifiedDocumentKind;
  documentId: number;
}> {
  if (!SHAREABLE_DOCUMENT_KINDS.includes(input.documentKind)) {
    throw new AccountingError(400, `Unsupported document kind '${input.documentKind}'`, 'INVALID_DOCUMENT_KIND');
  }
  if (!Number.isInteger(input.documentId) || input.documentId <= 0) {
    throw new AccountingError(400, 'Invalid document id', 'INVALID_DOCUMENT_ID');
  }
  if (!hasDocumentKindReadPermission(actor.role, input.documentKind)) {
    throw new AccountingError(403, 'Insufficient permissions to share this document', 'FORBIDDEN');
  }

  // Verify existence & access inside the active company before issuing a token.
  await getDocumentPreviewPayload(tx, companyId, input.documentKind, input.documentId, {
    includeCosts: hasPermission(actor.role, 'estimates:read_costs'),
    canReadBills: hasPermission(actor.role, 'bills:read'),
    attachmentsDir: input.attachmentsDir,
  });

  const hours = Math.min(24 * 30, Math.max(1, Number(input.expiresHours ?? 72) || 72));
  const token = crypto.randomBytes(32).toString('hex');
  const lookup = shareTokenLookup(token);
  const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();

  const ins = await tx.query<{ id: number; expires_at: string }>(
    `INSERT INTO document_share_links (company_id, token_lookup, document_kind, document_id, expires_at, created_by)
     VALUES ($1, $2, $3, $4, $5::TIMESTAMPTZ, $6)
     RETURNING id, expires_at::text AS expires_at`,
    [companyId, lookup, input.documentKind, input.documentId, expiresAt, actor.userId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'WHATSAPP_SHARE_LINK_CREATED',
    tableName: 'document_share_links',
    recordId: Number(ins.rows[0].id),
    newValues: {
      documentKind: input.documentKind,
      documentId: input.documentId,
      expiresAt: ins.rows[0].expires_at,
    },
  });

  const baseUrl = String(input.baseUrl || '').replace(/\/+$/, '');
  const sharePath = `/api/documents/shared/${token}`;
  return {
    token,
    sharePath,
    shareUrl: baseUrl ? `${baseUrl}${sharePath}` : sharePath,
    expiresAt: ins.rows[0].expires_at,
    documentKind: input.documentKind,
    documentId: input.documentId,
  };
}

export async function resolveDocumentShareLink(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  token: string,
  attachmentsDir?: string
) {
  const lookup = shareTokenLookup(String(token || '').trim());
  const res = await tx.query<{
    id: number;
    company_id: number;
    document_kind: UnifiedDocumentKind;
    document_id: number;
    expires_at: string;
    revoked_at: string | null;
  }>(
    `SELECT id, company_id, document_kind, document_id, expires_at::text AS expires_at, revoked_at::text AS revoked_at
       FROM document_share_links
      WHERE company_id = $1 AND token_lookup = $2
      LIMIT 1`,
    [companyId, lookup]
  );

  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Protected document link not found for active company', 'DOCUMENT_SHARE_NOT_FOUND');
  }
  const row = res.rows[0];
  if (row.revoked_at) {
    throw new AccountingError(410, 'Document share link has been revoked', 'DOCUMENT_SHARE_REVOKED');
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    throw new AccountingError(410, 'Document share link has expired', 'DOCUMENT_SHARE_EXPIRED');
  }
  if (!hasDocumentKindReadPermission(actor.role, row.document_kind)) {
    throw new AccountingError(403, 'Insufficient permissions to view shared document', 'FORBIDDEN');
  }

  const preview = await getDocumentPreviewPayload(tx, companyId, row.document_kind, Number(row.document_id), {
    includeCosts: hasPermission(actor.role, 'estimates:read_costs'),
    canReadBills: hasPermission(actor.role, 'bills:read'),
    attachmentsDir,
  });

  return {
    linkId: Number(row.id),
    documentKind: row.document_kind,
    documentId: Number(row.document_id),
    expiresAt: row.expires_at,
    preview,
  };
}

export async function revokeDocumentShareLink(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  token: string
): Promise<{ revoked: boolean }> {
  const lookup = shareTokenLookup(String(token || '').trim());
  const res = await tx.query<{ id: number }>(
    `UPDATE document_share_links
        SET revoked_at = NOW()
      WHERE company_id = $1 AND token_lookup = $2 AND revoked_at IS NULL
      RETURNING id`,
    [companyId, lookup]
  );
  if (res.rows.length > 0) {
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'WHATSAPP_SHARE_LINK_REVOKED',
      tableName: 'document_share_links',
      recordId: Number(res.rows[0].id),
    });
    return { revoked: true };
  }
  return { revoked: false };
}
