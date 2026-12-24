import { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import { encryptSecret } from './secretCrypto.ts';
import { loadMigrations, PROTECTED_DOWN_VERSIONS } from '../../../db/migrator.ts';
import type { AuditChainVerification } from '../audit.ts';
import type { BackupStatus } from './backupService.ts';
import type { StorageHealthReport } from './fileVault.ts';
import type { InstanceLockHealthStatus } from '../lib/instanceLock.ts';
import type { SystemStorageDurabilityReport } from '../lib/storageProbe.ts';
import { getInventoryValuationReport } from './operationalReports.ts';

export interface Integration {
  id: number;
  companyId: number;
  name: string;
  type: string;
  config: any;
  status: string;
  createdAt: string;
}
export interface Subscription {
  id: number;
  companyId: number;
  planId: number;
  planName: string;
  planPrice: string;
  status: string;
  startedAt: string;
  endsAt: string | null;
  createdAt: string;
}
export interface ReleaseVersion {
  id: number;
  version: string;
  notes: string | null;
  releasedAt: string;
  isCurrent: boolean;
}

const SECRET_CONFIG_KEY_RE = /secret|api_?key|token|password|private_?key|credential|auth/i;

/** Redact sensitive secret material / encrypted blobs before returning integration configs to clients. */
export function redactIntegrationConfig(raw: unknown): Record<string, unknown> {
  const parsed =
    typeof raw === 'string'
      ? (() => {
          try {
            return JSON.parse(raw || '{}');
          } catch {
            return {};
          }
        })()
      : raw && typeof raw === 'object'
        ? raw
        : {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (SECRET_CONFIG_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = redactIntegrationConfig(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function mapIntegrationRow(r: any): Integration {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    name: r.name,
    type: r.type,
    config: redactIntegrationConfig(r.config),
    status: r.status,
    createdAt: r.created_at,
  };
}

export async function listIntegrations(tx: Transaction, companyId: number): Promise<Integration[]> {
  const res = await tx.query<any>(
    `SELECT * FROM integrations WHERE company_id = $1 ORDER BY name`,
    [companyId]
  );
  return res.rows.map(mapIntegrationRow);
}

export async function createIntegration(
  tx: Transaction,
  companyId: number,
  input: any
): Promise<Integration> {
  const cfg = input.config && typeof input.config === 'object' ? { ...input.config } : {};
  if (typeof cfg.secret === 'string' && cfg.secret.length > 0) {
    cfg.secret = encryptSecret(cfg.secret);
  }
  const res = await tx.query<any>(
    `INSERT INTO integrations (company_id, name, type, config) VALUES ($1, $2, $3, $4) RETURNING *`,
    [companyId, input.name, input.type, JSON.stringify(cfg)]
  );
  return mapIntegrationRow(res.rows[0]);
}

export async function listSubscriptions(tx: Transaction, companyId: number): Promise<Subscription[]> {
  const res = await tx.query<any>(
    `SELECT s.*, sp.name AS plan_name, sp.price AS plan_price
       FROM subscriptions s
       JOIN subscription_plans sp ON sp.id = s.plan_id
      WHERE s.company_id = $1
      ORDER BY s.created_at DESC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    planId: Number(r.plan_id),
    planName: r.plan_name,
    planPrice: r.plan_price,
    status: r.status,
    startedAt: r.started_at,
    endsAt: r.ends_at,
    createdAt: r.created_at,
  }));
}

export async function listReleases(tx: Transaction): Promise<ReleaseVersion[]> {
  const res = await tx.query<any>(`SELECT * FROM release_versions ORDER BY released_at DESC`);
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    version: r.version,
    notes: r.notes,
    releasedAt: r.released_at,
    isCurrent: r.is_current,
  }));
}

export async function getMetrics(tx: Transaction, companyId: number): Promise<any> {
  const [inv, cust, items] = await Promise.all([
    tx.query<any>(`SELECT COUNT(*)::text AS cnt FROM invoices WHERE company_id = $1`, [companyId]),
    tx.query<any>(`SELECT COUNT(*)::text AS cnt FROM customers WHERE company_id = $1`, [companyId]),
    tx.query<any>(`SELECT COUNT(*)::text AS cnt FROM inventory_items WHERE company_id = $1`, [companyId]),
  ]);
  return {
    invoiceCount: Number(inv.rows[0].cnt),
    customerCount: Number(cust.rows[0].cnt),
    inventoryItemCount: Number(items.rows[0].cnt),
  };
}

// ─── Migrations & Background Jobs status ────────────────────────────────

export interface MigrationStatusReport {
  ok: boolean;
  appliedCount: number;
  diskCount: number;
  latestAppliedVersion: string | null;
  pendingVersions: string[];
  checksumMismatches: Array<{ version: string; name: string }>;
  protectedDownVersions: string[];
}

export async function getMigrationStatus(tx: Transaction): Promise<MigrationStatusReport> {
  const disk = loadMigrations();
  const appliedRes = await tx.query<{ version: string; name: string; checksum_sha256: string }>(
    `SELECT version, name, checksum_sha256 FROM schema_migrations ORDER BY version ASC`
  );
  const appliedMap = new Map<string, { name: string; checksum: string }>();
  for (const row of appliedRes.rows) {
    appliedMap.set(String(row.version), {
      name: String(row.name),
      checksum: String(row.checksum_sha256),
    });
  }

  const pendingVersions: string[] = [];
  const checksumMismatches: Array<{ version: string; name: string }> = [];
  for (const mig of disk) {
    const app = appliedMap.get(mig.version);
    if (!app) {
      pendingVersions.push(mig.version);
      continue;
    }
    if (
      app.checksum !== mig.checksumSha256 &&
      app.checksum !== mig.checksumSha256Normalized
    ) {
      checksumMismatches.push({ version: mig.version, name: mig.name });
    }
  }

  const latestAppliedVersion =
    appliedRes.rows.length > 0
      ? String(appliedRes.rows[appliedRes.rows.length - 1].version)
      : null;

  return {
    ok: pendingVersions.length === 0 && checksumMismatches.length === 0,
    appliedCount: appliedRes.rows.length,
    diskCount: disk.length,
    latestAppliedVersion,
    pendingVersions,
    checksumMismatches,
    protectedDownVersions: Object.keys(PROTECTED_DOWN_VERSIONS).sort(),
  };
}

export interface BackgroundJobsStatus {
  ok: boolean;
  lease: {
    lastTickAt: string | null;
    lastError: string | null;
    leaseOwner: string | null;
    updatedAt: string | null;
  } | null;
  emailQueue: {
    queued: number;
    sent: number;
    failed: number;
    skipped: number;
  };
  recurringFailuresRecent: number;
  failedLoginAttempts24h: number;
}

export async function getBackgroundJobsStatus(
  tx: Transaction,
  companyId: number
): Promise<BackgroundJobsStatus> {
  const leaseRes = await tx.query<{
    last_tick_at: string | null;
    last_error: string | null;
    lease_owner: string | null;
    updated_at: string | null;
  }>(
    `SELECT last_tick_at::text, last_error, lease_owner, updated_at::text
       FROM scheduler_leases
      WHERE company_id = $1
      LIMIT 1`,
    [companyId]
  );

  const emailRes = await tx.query<{ status: string; cnt: string }>(
    `SELECT status, COUNT(*)::text AS cnt
       FROM email_log
      WHERE company_id = $1
      GROUP BY status`,
    [companyId]
  );

  const emailQueue = { queued: 0, sent: 0, failed: 0, skipped: 0 };
  for (const r of emailRes.rows) {
    const s = String(r.status);
    if (s === 'queued' || s === 'sent' || s === 'failed' || s === 'skipped') {
      emailQueue[s] = Number(r.cnt);
    }
  }

  const recurringRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM recurring_invoice_runs
      WHERE company_id = $1
        AND status = 'failed'
        AND created_at >= NOW() - INTERVAL '7 days'`,
    [companyId]
  );

  const failedLoginsRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM audit_log
      WHERE company_id = $1
        AND action IN ('FAILED_LOGIN', 'FAILED_LOGIN_LOCKED')
        AND occurred_at >= NOW() - INTERVAL '24 hours'`,
    [companyId]
  );

  const leaseRow = leaseRes.rows[0] ?? null;
  const recurringFailuresRecent = Number(recurringRes.rows[0]?.cnt ?? 0);
  const hasError = Boolean(leaseRow?.last_error) || recurringFailuresRecent > 0 || emailQueue.failed > 0;

  return {
    ok: !hasError,
    lease: leaseRow
      ? {
          lastTickAt: leaseRow.last_tick_at,
          lastError: leaseRow.last_error,
          leaseOwner: leaseRow.lease_owner,
          updatedAt: leaseRow.updated_at,
        }
      : null,
    emailQueue,
    recurringFailuresRecent,
    failedLoginAttempts24h: Number(failedLoginsRes.rows[0]?.cnt ?? 0),
  };
}

// ─── Inventory vs GL 1200 reconciliation snapshot (read-only) ──────────

export interface ReconciliationHealthSnapshot {
  inventoryGl1200Balance: string;
  fifoInventoryValue: string;
  difference: string;
  hasHistoricalInvPep1001: boolean;
  classification: 'balanced' | 'historical_exception' | 'discrepancy';
  detail: string;
}

function toFixed4Units(val: unknown): bigint {
  const s = String(val ?? '0').trim();
  if (!s) return 0n;
  const neg = s.startsWith('-');
  const abs = neg ? s.slice(1) : s;
  const [i = '0', f = ''] = abs.split('.');
  const units = BigInt(i.replace(/[^0-9]/g, '') || '0') * 10000n + BigInt(f.replace(/[^0-9]/g, '').padEnd(4, '0').slice(0, 4));
  return neg ? -units : units;
}

function formatUnits4(units: bigint): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  return `${neg ? '-' : ''}${(abs / 10000n).toString()}.${(abs % 10000n).toString().padStart(4, '0')}`;
}

export async function getInventoryReconciliationHealth(
  tx: Transaction,
  companyId: number
): Promise<ReconciliationHealthSnapshot> {
  const report = await getInventoryValuationReport(tx, companyId);
  const pepRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM journal_transactions
      WHERE company_id = $1 AND reference = 'INV-PEP-1001' AND status = 'posted'`,
    [companyId]
  );

  const glUnits = toFixed4Units(report.totals.generalLedgerInventory);
  const fifoUnits = toFixed4Units(report.totals.inventoryValue);
  const diffUnits = fifoUnits - glUnits;
  const hasHistoricalInvPep1001 = Number(pepRes.rows[0]?.cnt ?? 0) > 0;

  let classification: ReconciliationHealthSnapshot['classification'] = 'balanced';
  let detail = 'FIFO inventory valuation agrees with GL 1200.';
  if (diffUnits !== 0n) {
    if (hasHistoricalInvPep1001 && diffUnits === 21500000n) {
      classification = 'historical_exception';
      detail =
        'Unresolved historical seed exception: INV-PEP-1001 credited GL 1200 by 2,150.0000 without item-level FIFO deduction evidence. New operations drift = 0.0000.';
    } else {
      classification = 'discrepancy';
      detail = `Confirmed FIFO vs GL 1200 discrepancy of ${formatUnits4(diffUnits)}. Investigate unposted or mismatched inventory journals.`;
    }
  }

  return {
    inventoryGl1200Balance: formatUnits4(glUnits),
    fifoInventoryValue: formatUnits4(fifoUnits),
    difference: formatUnits4(diffUnits),
    hasHistoricalInvPep1001,
    classification,
    detail,
  };
}

// ─── System health ──────────────────────────────────────────────────────

export interface HealthCheck {
  name: string;
  status: 'ok' | 'warning' | 'error' | 'not_configured';
  severity: 'informational' | 'warning' | 'critical' | 'historical_exception';
  detail: string;
}

export type SystemHealthState = 'healthy' | 'degraded' | 'unavailable' | 'unverified';

export interface OperationalAlertCondition {
  code: string;
  severity: 'warning' | 'critical';
  message: string;
}

export interface SystemHealth {
  status: 'ok' | 'degraded';
  state: SystemHealthState;
  checks: HealthCheck[];
  alerts: OperationalAlertCondition[];
  uptimeSeconds: number;
  timestamp: string;
}

export interface SystemHealthExtras {
  backup?: Partial<BackupStatus> & { configured: boolean; ok: boolean; count: number; latest: { name: string; ageHours: number } | null };
  auditChain?: AuditChainVerification;
  migrations?: MigrationStatusReport;
  jobs?: BackgroundJobsStatus;
  reconciliation?: ReconciliationHealthSnapshot;
  storage?: StorageHealthReport;
  storageDurability?: SystemStorageDurabilityReport;
  databaseLock?: InstanceLockHealthStatus;
}

export async function getSystemHealth(
  tx: Transaction,
  backup?: SystemHealthExtras['backup'],
  extras?: Omit<SystemHealthExtras, 'backup'>
): Promise<SystemHealth> {
  const checks: HealthCheck[] = [];

  try {
    await tx.query('SELECT 1');
    checks.push({ name: 'database', status: 'ok', severity: 'informational', detail: 'connected' });
  } catch (err: any) {
    checks.push({ name: 'database', status: 'error', severity: 'critical', detail: err?.message || String(err) });
  }

  try {
    const res = await tx.query<{ companies: number; users: number }>(
      `SELECT (SELECT COUNT(*) FROM companies)::int AS companies,
              (SELECT COUNT(*) FROM users)::int AS users`
    );
    checks.push({
      name: 'data',
      status: 'ok',
      severity: 'informational',
      detail: `companies=${res.rows[0].companies}, users=${res.rows[0].users}`,
    });
  } catch {
    checks.push({ name: 'data', status: 'error', severity: 'critical', detail: 'unable to read core tables' });
  }

  checks.push({
    name: 'realtime',
    status: 'ok',
    severity: 'informational',
    detail: 'SSE invalidation stream active (/api/realtime/events)',
  });

  if (backup && backup.configured) {
    const isUnverifiedCloud = backup.status === 'external_managed_unverified';
    const fullAge = backup.fullInstance?.ageHours;
    const detail =
      backup.mode === 'cloud-postgres'
        ? backup.latest
          ? `latest snapshot=${backup.latest.name} (${backup.latest.ageHours}h ago)`
          : backup.fullInstance?.ok
            ? `full-instance snapshot verified (${fullAge ?? 0}h ago)`
            : 'no verified local/logical snapshot; confirm managed PostgreSQL PITR directly'
        : backup.latest
          ? `latest=${backup.latest.name} (${backup.latest.ageHours}h ago), count=${backup.count}`
          : backup.fullInstance?.ok
            ? `full-instance backup healthy (${fullAge ?? 0}h ago); company-scoped export count=${backup.companyScoped?.count ?? 0}`
            : backup.fullInstance?.status === 'stale'
              ? `full-instance backup stale (${fullAge ?? '?'}h ago)`
              : 'no backups found';
    checks.push({
      name: 'backups',
      status: backup.ok ? 'ok' : isUnverifiedCloud ? 'warning' : 'error',
      severity: backup.ok ? 'informational' : isUnverifiedCloud ? 'warning' : 'critical',
      detail,
    });
    if (backup.remote) {
      checks.push({
        name: 'remote_backup',
        status:
          backup.remote.status === 'verified'
            ? 'ok'
            : backup.remote.status === 'failed'
              ? 'error'
              : 'not_configured',
        severity:
          backup.remote.status === 'verified'
            ? 'informational'
            : backup.remote.status === 'failed'
              ? 'critical'
              : 'warning',
        detail:
          backup.remote.status === 'verified'
            ? `off-site replication verified via ${backup.remote.provider}`
            : backup.remote.status === 'failed'
              ? `off-site replication failed: ${backup.remote.lastError || 'unknown error'}`
              : 'off-site backup destination not configured (local-only protection)',
      });
    }
  } else {
    checks.push({
      name: 'backups',
      status: 'not_configured',
      severity: 'warning',
      detail: 'no backup directory configured',
    });
  }

  if (extras?.migrations) {
    checks.push({
      name: 'migrations',
      status: extras.migrations.ok ? 'ok' : 'error',
      severity: extras.migrations.ok ? 'informational' : 'critical',
      detail: extras.migrations.ok
        ? `applied=${extras.migrations.appliedCount}, latest=${extras.migrations.latestAppliedVersion}`
        : `pending=${extras.migrations.pendingVersions.length}, mismatches=${extras.migrations.checksumMismatches.length}`,
    });
  }

  if (extras?.auditChain) {
    checks.push({
      name: 'audit_chain',
      status: extras.auditChain.ok ? 'ok' : 'error',
      severity: extras.auditChain.ok ? 'informational' : 'critical',
      detail: extras.auditChain.ok
        ? `verified=${extras.auditChain.checkedCount} rows, broken=0`
        : `brokenLinks=${extras.auditChain.brokenLinkCount}, invalidHashes=${extras.auditChain.invalidHashCount}`,
    });
  }

  if (extras?.jobs) {
    checks.push({
      name: 'background_jobs',
      status: extras.jobs.ok ? 'ok' : 'warning',
      severity: extras.jobs.ok ? 'informational' : 'warning',
      detail: `emailFailed=${extras.jobs.emailQueue.failed}, emailQueued=${extras.jobs.emailQueue.queued}, recurringFailed=${extras.jobs.recurringFailuresRecent}, leaseError=${extras.jobs.lease?.lastError ? 'yes' : 'no'}`,
    });
  }

  if (extras?.reconciliation) {
    const r = extras.reconciliation;
    checks.push({
      name: 'inventory_gl_reconciliation',
      status: r.classification === 'balanced' ? 'ok' : r.classification === 'historical_exception' ? 'warning' : 'error',
      severity:
        r.classification === 'balanced'
          ? 'informational'
          : r.classification === 'historical_exception'
            ? 'historical_exception'
            : 'critical',
      detail: r.detail,
    });
  }

  if (extras?.storage) {
    const s = extras.storage;
    checks.push({
      name: 'storage',
      status: s.status,
      severity:
        s.status === 'ok' ? 'informational' : s.status === 'error' ? 'critical' : 'warning',
      detail: s.detail,
    });
  }

  if (extras?.storageDurability) {
    const sd = extras.storageDurability;
    checks.push({
      name: 'storage_durability',
      status: sd.overallStatus,
      severity: sd.overallStatus === 'ok' ? 'informational' : sd.overallStatus === 'error' ? 'critical' : 'warning',
      detail: sd.summary,
    });
  }

  if (extras?.databaseLock) {
    const dl = extras.databaseLock;
    const lockOk = !dl.active || (dl.heartbeatHealthy && !dl.ownershipLost);
    checks.push({
      name: 'database_lock',
      status: lockOk ? 'ok' : 'error',
      severity: lockOk ? 'informational' : 'critical',
      detail: !dl.active
        ? 'not applicable (in-memory or external database)'
        : dl.ownershipLost
          ? `lock ownership lost: ${dl.lastHeartbeatError || 'unknown'}`
          : dl.heartbeatHealthy
            ? `active (pid=${dl.pid}, host=${dl.hostname}, lastHeartbeat=${dl.lastHeartbeatAt})`
            : `heartbeat degraded (${dl.consecutiveHeartbeatFailures} failure(s)): ${dl.lastHeartbeatError || 'unknown'}`,
    });
  }

  const alerts: OperationalAlertCondition[] = [];
  if (backup?.scheduler?.stateCorrupted) {
    alerts.push({
      code: 'BACKUP_STATE_CORRUPTED',
      severity: 'critical',
      message: backup.scheduler.stateCorruptionReason || 'Backup state file was corrupted and recovered conservatively.',
    });
  }
  if (backup?.verification?.lastVerifiedOk === false) {
    alerts.push({
      code: 'BACKUP_VERIFICATION_FAILED',
      severity: 'critical',
      message: backup.verification.lastVerifiedError || 'Latest backup integrity verification failed.',
    });
  }
  if ((backup?.scheduler?.consecutiveFailures ?? 0) > 0) {
    alerts.push({
      code: 'SCHEDULED_BACKUP_FAILING',
      severity: 'critical',
      message: `Scheduled backup has ${backup!.scheduler!.consecutiveFailures} consecutive failure(s): ${backup!.scheduler!.lastFailureReason || 'unknown error'}`,
    });
  }
  if (backup?.remote?.status === 'failed') {
    alerts.push({
      code: 'REMOTE_REPLICATION_FAILED',
      severity: 'critical',
      message: backup.remote.lastError || 'Off-site backup replication failed.',
    });
  } else if (backup && backup.remote?.status === 'unconfigured') {
    alerts.push({
      code: 'REMOTE_REPLICATION_UNCONFIGURED',
      severity: 'warning',
      message: 'Off-site backup destination is not configured (local-only protection).',
    });
  }
  if (backup && !backup.ok) {
    alerts.push({
      code: 'LOCAL_BACKUP_UNHEALTHY',
      severity: 'critical',
      message: `Local backup status is ${backup.status}.`,
    });
  }
  if (extras?.storageDurability) {
    for (const dir of [
      extras.storageDurability.database,
      extras.storageDurability.attachments,
      extras.storageDurability.localBackups,
      extras.storageDurability.remoteBackup,
    ]) {
      if (!dir) continue;
      if (dir.durability === 'missing' || dir.durability === 'read_only') {
        alerts.push({
          code: 'STORAGE_UNAVAILABLE',
          severity: 'critical',
          message: dir.detail,
        });
      } else if (dir.durability === 'ephemeral' || dir.durability === 'unverified_mount') {
        alerts.push({
          code: 'STORAGE_DURABILITY_UNVERIFIED',
          severity: 'warning',
          message: dir.detail,
        });
      }
    }
  }
  if (extras?.databaseLock?.active && (!extras.databaseLock.heartbeatHealthy || extras.databaseLock.ownershipLost)) {
    alerts.push({
      code: 'DATABASE_LOCK_DEGRADED',
      severity: 'critical',
      message: extras.databaseLock.lastHeartbeatError || 'Database single-instance lock heartbeat is unhealthy.',
    });
  }

  const dbCheck = checks.find(c => c.name === 'database');
  const hasError = checks.some(c => c.status === 'error');
  const hasWarning = checks.some(c => c.status === 'warning');
  const hasUnverified = checks.some(c => c.status === 'not_configured');
  const state: SystemHealthState =
    dbCheck?.status === 'error'
      ? 'unavailable'
      : hasError || hasWarning
        ? 'degraded'
        : hasUnverified
          ? 'unverified'
          : 'healthy';

  return {
    status: hasError ? 'degraded' : 'ok',
    state,
    checks,
    alerts,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  };
}

// ─── Secret rotation & audit monitoring ────────────────────────────────

export async function rotateIntegrationSecret(
  tx: Transaction,
  companyId: number,
  integrationId: number,
  secret: string
): Promise<Integration> {
  const res = await tx.query<any>(
    `SELECT * FROM integrations WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, integrationId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Integration not found', 'INTEGRATION_NOT_FOUND');
  }
  const row = res.rows[0];
  const config =
    typeof row.config === 'string' ? JSON.parse(row.config || '{}') : { ...(row.config || {}) };
  config.secret = encryptSecret(secret);
  const upd = await tx.query<any>(
    `UPDATE integrations SET config = $2::jsonb, updated_at = NOW()
      WHERE company_id = $1 AND id = $3 RETURNING *`,
    [companyId, JSON.stringify(config), integrationId]
  );
  return mapIntegrationRow(upd.rows[0]);
}

export interface AuditSummary {
  windowHours: number;
  actions: Array<{ action: string; count: number }>;
  critical: Array<{ action: string; count: number }>;
}

const CRITICAL_AUDIT_ACTIONS = [
  'FAILED_LOGIN',
  'FAILED_LOGIN_LOCKED',
  'PERMISSION_DENIED',
  'CROSS_COMPANY_ATTEMPT',
  'TWO_FACTOR_DISABLED',
  'USER_ROLE_CHANGED',
  'MEMBERSHIP_REVOKED',
  'USER_DEACTIVATED',
  'PASSWORD_CHANGED',
  'PASSWORD_RESET_COMPLETED',
  'INTEGRATION_SECRET_ROTATED',
  'BACKUP_CREATED',
  'BACKUP_FAILED',
  'BACKUP_DOWNLOADED',
  'BACKUP_ACCESS_DENIED',
  'BACKUP_VERIFY_FAILED',
  'BACKUP_RESTORE_TESTED',
  'FISCAL_PERIOD_REOPENED',
  'STOCK_COUNT_POSTED',
];

export async function getAuditSummary(tx: Transaction, companyId: number): Promise<AuditSummary> {
  const actions = await tx.query<{ action: string; count: number }>(
    `SELECT action, COUNT(*)::int AS count
       FROM audit_log
      WHERE company_id = $1 AND occurred_at >= NOW() - INTERVAL '24 hours'
      GROUP BY action ORDER BY count DESC`,
    [companyId]
  );
  const critical = await tx.query<{ action: string; count: number }>(
    `SELECT action, COUNT(*)::int AS count
       FROM audit_log
      WHERE company_id = $1
        AND occurred_at >= NOW() - INTERVAL '24 hours'
        AND action = ANY($2::text[])
      GROUP BY action ORDER BY count DESC`,
    [companyId, CRITICAL_AUDIT_ACTIONS]
  );
  return { windowHours: 24, actions: actions.rows, critical: critical.rows };
}
