import crypto from 'node:crypto';
import { SqlExecutor } from '../../db/migrator.ts';

export interface AuditEntryInput {
  companyId: number;
  actorUserId?: number | null;
  actorUsername?: string | null;
  action: string;
  tableName: string;
  recordId: number;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  changedFields?: string[];
  source?: string;
}

export async function writeAuditLog(db: SqlExecutor, entry: AuditEntryInput): Promise<void> {
  const payload = JSON.stringify({
    companyId: entry.companyId,
    actorUserId: entry.actorUserId ?? null,
    actorUsername: entry.actorUsername ?? null,
    action: entry.action,
    tableName: entry.tableName,
    recordId: entry.recordId,
    oldValues: entry.oldValues ?? null,
    newValues: entry.newValues ?? null,
    changedFields: entry.changedFields ?? [],
    ts: new Date().toISOString(),
  });

  // Chain to the previous row (per company) so tampering is detectable.
  const prevRes = await db.query<{ sha256_hash: string }>(
    `SELECT sha256_hash FROM audit_log WHERE company_id = $1 ORDER BY id DESC LIMIT 1`,
    [entry.companyId]
  );
  const prevHash = prevRes.rows[0]?.sha256_hash || null;
  const sha256Hash = crypto
    .createHash('sha256')
    .update(`${prevHash || ''}${payload}`, 'utf8')
    .digest('hex');

  await db.query(
    `INSERT INTO audit_log (
       company_id, actor_user_id, actor_username, action, table_name, record_id,
       old_values, new_values, changed_fields, sha256_hash, prev_hash, source
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::text[], $10, $11, $12)`,
    [
      entry.companyId,
      entry.actorUserId ?? null,
      entry.actorUsername ?? 'system',
      entry.action,
      entry.tableName,
      entry.recordId,
      entry.oldValues ? JSON.stringify(entry.oldValues) : null,
      entry.newValues ? JSON.stringify(entry.newValues) : null,
      entry.changedFields ?? [],
      sha256Hash,
      prevHash,
      entry.source ?? 'api',
    ]
  );
}

export async function recordLoginAttempt(
  db: SqlExecutor,
  params: { username: string; ipAddress: string; userAgent: string; success: boolean }
): Promise<void> {
  await db.query(
    `INSERT INTO login_attempts (username, ip_address, user_agent, success)
     VALUES ($1, $2, $3, $4)`,
    [params.username.slice(0, 100), params.ipAddress.slice(0, 64), params.userAgent.slice(0, 500), params.success]
  );
}

export interface AuditChainVerification {
  ok: boolean;
  companyId: number;
  checkedCount: number;
  brokenLinkCount: number;
  invalidHashCount: number;
  firstBrokenId: number | null;
  latestHash: string | null;
  verificationMode: 'hash_chain_link_verification';
  note: string;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * Verifies the per-company append-only audit hash chain linkage and hash format.
 * Detects deleted rows, reordered rows, or forged prev_hash/sha256_hash values.
 */
export async function verifyAuditChain(
  db: SqlExecutor,
  companyId: number
): Promise<AuditChainVerification> {
  const res = await db.query<{
    id: number;
    sha256_hash: string | null;
    prev_hash: string | null;
  }>(
    `SELECT id, sha256_hash, prev_hash
       FROM audit_log
      WHERE company_id = $1
      ORDER BY id ASC`,
    [companyId]
  );

  let expectedPrev: string | null = null;
  let brokenLinkCount = 0;
  let invalidHashCount = 0;
  let firstBrokenId: number | null = null;

  for (const row of res.rows) {
    const id = Number(row.id);
    const hash = typeof row.sha256_hash === 'string' ? row.sha256_hash : '';
    const prev = row.prev_hash === null || row.prev_hash === undefined ? null : String(row.prev_hash);

    if (!SHA256_HEX_RE.test(hash)) {
      invalidHashCount += 1;
      if (firstBrokenId === null) firstBrokenId = id;
    }
    if (prev !== expectedPrev) {
      brokenLinkCount += 1;
      if (firstBrokenId === null) firstBrokenId = id;
    }
    expectedPrev = hash || null;
  }

  return {
    ok: brokenLinkCount === 0 && invalidHashCount === 0,
    companyId,
    checkedCount: res.rows.length,
    brokenLinkCount,
    invalidHashCount,
    firstBrokenId,
    latestHash: expectedPrev,
    verificationMode: 'hash_chain_link_verification',
    note: 'Verifies append-only hash-chain linkage and SHA-256 format. Original JSON timestamp string is not persisted separately, so full payload re-hash requires external immutable archival.',
  };
}
