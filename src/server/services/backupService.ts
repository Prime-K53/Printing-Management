import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { migrateUp } from '../../../db/migrator.ts';
import { writeAuditLog } from '../audit.ts';
import { INSTANCE_LOCK_FILE } from '../lib/instanceLock.ts';
import {
  BackupRemoteAdapter,
  encryptBackupPayload,
  RemoteReplicationStatus,
  resolveConfiguredRemoteAdapter,
} from './backupReplication.ts';

export const MIN_BACKUP_RETENTION = 3;
export const MAX_BACKUP_RETENTION = 100;
export const DEFAULT_BACKUP_RETENTION = 10;
export const DEFAULT_BACKUP_INTERVAL_HOURS = 24;
const BACKUP_STATE_FILE = '.backup-state.json';

export interface BackupOperationalState {
  scheduleEnabled: boolean;
  intervalHours: number;
  retentionCount: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastSuccessFileName: string | null;
  lastVerificationAt: string | null;
  lastVerificationOk: boolean | null;
  lastVerificationError: string | null;
  lastFailureAt: string | null;
  lastFailureReason: string | null;
  consecutiveFailures: number;
  nextScheduledAt: string | null;
  lastOffsiteStatus: RemoteReplicationStatus;
  lastOffsiteProvider: string;
  lastOffsiteAt: string | null;
  lastOffsiteRemoteKey: string | null;
  lastOffsiteError: string | null;
  stateCorrupted?: boolean;
  stateCorruptionReason?: string | null;
}

let inFlightBackup = false;

function defaultBackupState(): BackupOperationalState {
  const defaultInterval = Math.max(
    1,
    Math.min(168, Number.parseInt(process.env.BACKUP_INTERVAL_HOURS || '', 10) || DEFAULT_BACKUP_INTERVAL_HOURS)
  );
  return {
    scheduleEnabled:
      process.env.BACKUP_AUTO_ENABLED !== '0' &&
      process.env.BACKUP_AUTO_ENABLED !== 'false' &&
      process.env.NODE_ENV !== 'test',
    intervalHours: defaultInterval,
    retentionCount: clampRetention(process.env.PMS_BACKUP_RETENTION || DEFAULT_BACKUP_RETENTION),
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastSuccessFileName: null,
    lastVerificationAt: null,
    lastVerificationOk: null,
    lastVerificationError: null,
    lastFailureAt: null,
    lastFailureReason: null,
    consecutiveFailures: 0,
    nextScheduledAt: null,
    lastOffsiteStatus: 'unconfigured',
    lastOffsiteProvider: resolveConfiguredRemoteAdapter().provider,
    lastOffsiteAt: null,
    lastOffsiteRemoteKey: null,
    lastOffsiteError: null,
    stateCorrupted: false,
    stateCorruptionReason: null,
  };
}

function preserveCorruptedStateFile(
  statePath: string,
  reason: string,
  defaults: BackupOperationalState
): BackupOperationalState {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupCopy = `${statePath}.corrupt.${stamp}.bak`;
  const quarantineState: BackupOperationalState = {
    ...defaults,
    lastSuccessAt: null,
    lastSuccessFileName: null,
    lastVerificationOk: null,
    stateCorrupted: true,
    stateCorruptionReason: reason,
  };
  try {
    if (fs.existsSync(statePath)) {
      fs.renameSync(statePath, backupCopy);
      try { fs.chmodSync(backupCopy, 0o600); } catch {}
    }
    // Persist the quarantined conservative marker once so repeated health polls
    // do not spam duplicate .corrupt.*.bak files or log floods while keeping the
    // BACKUP_STATE_CORRUPTED alert active until the next verified backup clears it.
    writePrivateFile(statePath, JSON.stringify(quarantineState, null, 2));
  } catch {
    // Best-effort forensic preservation if the directory is read-only.
  }
  console.error(`[backupService] Corrupted backup state file detected (${statePath}): ${reason}`);
  return quarantineState;
}

export function readBackupState(backupDir: string): BackupOperationalState {
  const defaults = defaultBackupState();
  const statePath = path.join(path.resolve(backupDir), BACKUP_STATE_FILE);
  if (!fs.existsSync(statePath)) return defaults;
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return preserveCorruptedStateFile(
        statePath,
        'Backup state file root is not a JSON object; treating prior backup status as unverified.',
        defaults
      );
    }
    const merged: BackupOperationalState = {
      ...defaults,
      ...parsed,
      // Sanitize numeric fields conservatively for backward compatibility.
      intervalHours: Math.max(1, Math.min(168, Number(parsed.intervalHours) || defaults.intervalHours)),
      retentionCount: clampRetention(parsed.retentionCount ?? defaults.retentionCount),
      consecutiveFailures: Math.max(0, Math.floor(Number(parsed.consecutiveFailures) || 0)),
      scheduleEnabled: typeof parsed.scheduleEnabled === 'boolean' ? parsed.scheduleEnabled : defaults.scheduleEnabled,
      stateCorrupted: Boolean(parsed.stateCorrupted),
      stateCorruptionReason: typeof parsed.stateCorruptionReason === 'string' ? parsed.stateCorruptionReason : null,
    };
    return merged;
  } catch (err: any) {
    const reason = `Unreadable or corrupted JSON in ${BACKUP_STATE_FILE}: ${String(err?.message || err).slice(0, 180)}`;
    // Conservative recovery: never assume a valid recent backup when state is corrupted,
    // while leaving scheduleEnabled intact so the next scheduled run can recover.
    return preserveCorruptedStateFile(statePath, reason, defaults);
  }
}

export function writeBackupState(backupDir: string, patch: Partial<BackupOperationalState>): BackupOperationalState {
  const resolvedDir = path.resolve(backupDir);
  ensurePrivateDir(resolvedDir);
  const current = readBackupState(resolvedDir);
  // Strip undefined entries so callers never wipe existing valid fields accidentally.
  const cleanPatch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) cleanPatch[k] = v;
  }
  const next: BackupOperationalState = {
    ...current,
    ...(cleanPatch as Partial<BackupOperationalState>),
  };
  const statePath = path.join(resolvedDir, BACKUP_STATE_FILE);
  writePrivateFile(statePath, JSON.stringify(next, null, 2));
  return next;
}

export function isBackupInProgress(): boolean {
  return inFlightBackup;
}

export interface AttachmentBackupEntry {
  companyId: number;
  storageKey: string;
  sizeBytes: number;
  sha256: string;
}

export interface AttachmentsInventory {
  directory: string;
  exists: boolean;
  fileCount: number;
  totalBytes: number;
  snapshotDirName?: string | null;
  files?: AttachmentBackupEntry[];
}

export interface BackupManifest {
  version: 1;
  fileName: string;
  format: 'pglite-tar' | 'tenant-json';
  scope: 'full' | 'tenant';
  companyId: number | null;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  retention: number;
  schemaMigrationVersion: string | null;
  tableRowCounts: Record<string, number>;
  attachmentsInventory: AttachmentsInventory | null;
}

export interface BackupResult {
  fileName: string;
  filePath: string;
  manifestFileName: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  format: 'pglite-tar' | 'tenant-json';
  scope: 'full' | 'tenant';
  companyId: number | null;
  retention: number;
  schemaMigrationVersion: string | null;
  tableRowCounts: Record<string, number>;
  attachmentsInventory: AttachmentsInventory | null;
}

export interface BackupCreateOptions {
  scope?: 'full' | 'tenant';
  attachmentsDir?: string;
  /** When true, caller is responsible for calling pruneVerifiedBackups() after integrity verification. */
  skipPrune?: boolean;
  /** Suppresses writing failure state inside createDatabaseBackup when caller (e.g. scheduler) writes authoritative failure state. */
  deferFailureState?: boolean;
}

export interface BackupVerificationResult {
  ok: boolean;
  fileName: string;
  format: 'pglite-tar' | 'tenant-json' | 'unknown';
  manifestPresent: boolean;
  sizeBytes: number | null;
  actualSha256: string | null;
  expectedSha256: string | null;
  companyId: number | null;
  schemaMigrationVersion: string | null;
  errors: string[];
}

export interface IsolatedRestoreTestResult {
  ok: boolean;
  isolated: true;
  fileName: string;
  format: 'pglite-tar' | 'tenant-json';
  schemaMigrationVersion: string | null;
  tableRowCounts: Record<string, number>;
  checks: {
    checksumValid: boolean;
    companyIsolationValid: boolean;
    journalsBalanced: boolean;
    fifoQuantitiesNonNegative: boolean;
    migrationsPresent: boolean;
    attachmentsVerified: boolean;
  };
  missingAttachmentCount: number;
  trialBalanceDiffUnits: string;
  fifoNegativeLotCount: number;
  durationMs: number;
  errors: string[];
}

const SAFE_PG_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const KEY_TABLES = [
  'companies',
  'accounts',
  'journal_transactions',
  'journal_lines',
  'inventory_items',
  'inventory_lots',
  'customers',
  'vendors',
  'invoices',
  'delivery_notes',
  'audit_log',
];

const EXCLUDED_SNAPSHOT_TABLES = new Set([
  'priv_capabilities',
  'api_tokens',
  'auth_sessions',
  'password_recovery_tokens',
  'user_backup_codes',
]);

export function resolveBackupDir(override?: string): string {
  const configured = (override || process.env.BACKUP_DIR || process.env.PMS_BACKUP_DIR || '').trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), '.data', 'backups');
}

export function clampRetention(raw: unknown): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_BACKUP_RETENTION;
  const intVal = Math.floor(parsed);
  if (intVal < MIN_BACKUP_RETENTION) return MIN_BACKUP_RETENTION;
  if (intVal > MAX_BACKUP_RETENTION) return MAX_BACKUP_RETENTION;
  return intVal;
}

function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Best-effort on filesystems that ignore POSIX permissions.
  }
}

function writePrivateFile(filePath: string, data: Buffer | string): void {
  const resolvedTarget = path.resolve(filePath);
  const tmpPath = `${resolvedTarget}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    if (typeof data === 'string') {
      fs.writeFileSync(fd, data, 'utf8');
    } else {
      fs.writeFileSync(fd, data);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try { fs.chmodSync(tmpPath, 0o600); } catch {}
    fs.renameSync(tmpPath, resolvedTarget);
    try { fs.chmodSync(resolvedTarget, 0o600); } catch {}
    // Best-effort directory fsync for durability across unexpected host crashes.
    try {
      const dirFd = fs.openSync(path.dirname(resolvedTarget), 'r');
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch {}
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return sha256Buffer(buf);
}

function attachmentSnapshotPath(backupDir: string, snapshotDirName: string): string {
  return path.resolve(backupDir, 'attachments', path.basename(snapshotDirName));
}

/**
 * Copies real attachment files into a private companion directory under backupDir
 * using atomic staging (stage -> verify SHA-256 -> rename) so interrupted snapshots
 * never leave partial/corrupted companion directories behind.
 */
function archiveAttachmentsSnapshot(
  backupDir: string,
  archiveFileName: string,
  attachmentsDir?: string,
  companyId?: number
): AttachmentsInventory | null {
  if (!attachmentsDir) return null;
  const resolved = path.resolve(attachmentsDir);
  if (!fs.existsSync(resolved)) {
    return {
      directory: path.basename(resolved),
      exists: false,
      fileCount: 0,
      totalBytes: 0,
      snapshotDirName: null,
      files: [],
    };
  }

  const snapshotDirName = `${path.basename(archiveFileName)}.files`;
  const destRoot = attachmentSnapshotPath(backupDir, snapshotDirName);
  const stageRoot = `${destRoot}.stage.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const files: AttachmentBackupEntry[] = [];
  let totalBytes = 0;

  try {
    const entries = fs.readdirSync(resolved, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = /^company_(\d+)$/.exec(entry.name);
      if (!match) continue;
      const dirCompanyId = Number(match[1]);
      if (companyId && dirCompanyId !== companyId) continue;

      const srcCompanyDir = path.join(resolved, entry.name);
      const companyFiles = fs.readdirSync(srcCompanyDir, { withFileTypes: true });
      for (const f of companyFiles) {
        if (!f.isFile()) continue;
        // Skip ephemeral in-flight upload temp files if any ever exist.
        if (/\.tmp\.\d+\.[0-9a-f]+$/.test(f.name)) continue;
        const safeKey = path.basename(f.name);
        const srcFile = path.join(srcCompanyDir, safeKey);
        const buf = fs.readFileSync(srcFile);
        const sha256 = sha256Buffer(buf);

        const stageCompanyDir = path.join(stageRoot, entry.name);
        ensurePrivateDir(stageCompanyDir);
        const stagedFilePath = path.join(stageCompanyDir, safeKey);
        writePrivateFile(stagedFilePath, buf);

        // Immediately verify copied bytes match source SHA-256.
        const copiedSha = sha256File(stagedFilePath);
        if (copiedSha !== sha256) {
          throw new Error(`Attachment snapshot verification failed for ${entry.name}/${safeKey}`);
        }

        totalBytes += buf.length;
        files.push({ companyId: dirCompanyId, storageKey: safeKey, sizeBytes: buf.length, sha256 });
      }
    }

    if (files.length > 0) {
      ensurePrivateDir(path.dirname(destRoot));
      fs.renameSync(stageRoot, destRoot);
    }
  } catch (err) {
    try {
      fs.rmSync(stageRoot, { recursive: true, force: true });
    } catch {}
    try {
      fs.rmSync(destRoot, { recursive: true, force: true });
    } catch {}
    throw err;
  }

  return {
    directory: path.basename(resolved),
    exists: true,
    fileCount: files.length,
    totalBytes,
    snapshotDirName: files.length > 0 ? snapshotDirName : null,
    files,
  };
}

export function pruneVerifiedBackups(
  backupDir: string,
  scope: 'full' | 'tenant',
  retention: number,
  companyId?: number
): void {
  const resolvedDir = path.resolve(backupDir);
  if (!fs.existsSync(resolvedDir)) return;
  const effectiveRetention = clampRetention(retention);
  if (scope === 'full') {
    pruneBackups(resolvedDir, f => f.startsWith('pms-backup-') && f.endsWith('.tar'), effectiveRetention);
  } else if (companyId && Number.isInteger(companyId) && companyId > 0) {
    const prefix = `pms-backup-company-${companyId}-`;
    pruneBackups(
      resolvedDir,
      f => f.startsWith(prefix) && f.endsWith('.json') && !f.endsWith('.manifest.json'),
      effectiveRetention
    );
  }
}

export function collectAttachmentsInventory(attachmentsDir?: string): AttachmentsInventory | null {
  if (!attachmentsDir) return null;
  const resolved = path.resolve(attachmentsDir);
  if (!fs.existsSync(resolved)) {
    return { directory: path.basename(resolved), exists: false, fileCount: 0, totalBytes: 0 };
  }
  let fileCount = 0;
  let totalBytes = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'migration-backups') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          totalBytes += fs.statSync(full).size;
          fileCount += 1;
        } catch {
          // Ignore transient files removed mid-walk.
        }
      }
    }
  };
  walk(resolved, 0);
  return { directory: path.basename(resolved), exists: true, fileCount, totalBytes };
}

function manifestPathFor(filePath: string): string {
  return `${filePath}.manifest.json`;
}

export function readBackupManifest(backupDir: string, fileName: string): BackupManifest | null {
  const safeName = path.basename(fileName);
  const fullPath = path.resolve(backupDir, safeName);
  if (!fullPath.startsWith(path.resolve(backupDir) + path.sep)) return null;
  const mPath = manifestPathFor(fullPath);
  if (!fs.existsSync(mPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.fileName === safeName) {
      return parsed as BackupManifest;
    }
    return null;
  } catch {
    return null;
  }
}

function toFixed4Units(val: unknown): bigint {
  const s = String(val ?? '0').trim();
  if (!s) return 0n;
  const neg = s.startsWith('-');
  const abs = neg ? s.slice(1) : s;
  const [intPartRaw, fracPartRaw = ''] = abs.split('.');
  const intPart = intPartRaw.replace(/[^0-9]/g, '') || '0';
  const fracPart = fracPartRaw.replace(/[^0-9]/g, '').padEnd(4, '0').slice(0, 4);
  const units = BigInt(intPart) * 10000n + BigInt(fracPart);
  return neg ? -units : units;
}

function formatUnits4(units: bigint): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const whole = abs / 10000n;
  const frac = (abs % 10000n).toString().padStart(4, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`;
}

async function queryLatestMigrationVersion(tx: { query: <T>(sql: string, params?: any[]) => Promise<{ rows: T[] }> }): Promise<string | null> {
  try {
    const res = await tx.query<{ version: string }>(
      `SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1`
    );
    return res.rows[0]?.version ? String(res.rows[0].version) : null;
  } catch {
    return null;
  }
}

async function queryKeyTableCounts(
  tx: { query: <T>(sql: string, params?: any[]) => Promise<{ rows: T[] }> },
  companyId?: number
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of KEY_TABLES) {
    if (!SAFE_PG_IDENTIFIER.test(table)) continue;
    try {
      if (companyId && table !== 'companies') {
        const res = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM "${table}" WHERE company_id = $1`,
          [companyId]
        );
        counts[table] = Number(res.rows[0]?.cnt ?? 0);
      } else if (companyId && table === 'companies') {
        const res = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM companies WHERE id = $1`,
          [companyId]
        );
        counts[table] = Number(res.rows[0]?.cnt ?? 0);
      } else {
        const res = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "${table}"`);
        counts[table] = Number(res.rows[0]?.cnt ?? 0);
      }
    } catch {
      // Table may not exist in older fixtures.
    }
  }
  return counts;
}

function pruneBackups(backupDir: string, filterFn: (name: string) => boolean, retention: number): void {
  const files = fs
    .readdirSync(backupDir)
    .filter(filterFn)
    .map(f => ({ name: f, mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (let i = retention; i < files.length; i++) {
    const filePath = path.join(backupDir, files[i].name);
    try { fs.unlinkSync(filePath); } catch {}
    try { fs.unlinkSync(manifestPathFor(filePath)); } catch {}
    try {
      fs.rmSync(attachmentSnapshotPath(backupDir, `${files[i].name}.files`), {
        recursive: true,
        force: true,
      });
    } catch {}
  }
}

export async function createDatabaseBackup(
  db: ServerDatabase,
  backupDir: string,
  retention = DEFAULT_BACKUP_RETENTION,
  companyId?: number,
  options?: BackupCreateOptions
): Promise<BackupResult> {
  if (inFlightBackup) {
    throw Object.assign(new Error('Another backup operation is already in progress.'), {
      code: 'BACKUP_IN_PROGRESS',
    });
  }
  inFlightBackup = true;
  const effectiveRetention = clampRetention(retention);
  const resolvedDir = path.resolve(backupDir);
  try {
    ensurePrivateDir(resolvedDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const effectiveAttachmentsDir = options?.attachmentsDir ?? db.config?.attachmentsDir;

    const requestedTenantScope = options?.scope === 'tenant';
    if (!requestedTenantScope && db.pg.dumpDataDir) {
      const fileName = `pms-backup-${stamp}.tar`;
      const filePath = path.join(resolvedDir, fileName);

      // Flush CHECKPOINT, dump PGlite, read metadata + stored_files, and snapshot
      // attachments inside the SAME exclusive DB+attachment barrier so DB records
      // and attachment files represent a single mutually consistent point in time.
      const runConsistentCapture = async () => {
        await db.pg.exec('CHECKPOINT;').catch(() => undefined);
        const blob = await db.pg.dumpDataDir!();
        const meta = await db.pg.transaction(async tx => {
          await tx.exec(`SET LOCAL app.bypass_rls = 'on';`);
          const schemaMigrationVersion = await queryLatestMigrationVersion(tx);
          const tableRowCounts = await queryKeyTableCounts(tx);
          const localFilesRes = await tx.query<{ company_id: string; storage_key: string; sha256_hex: string | null }>(
            `SELECT company_id::text, storage_key, sha256_hex FROM stored_files WHERE storage_kind = 'local'`
          ).catch(() => ({ rows: [] as Array<{ company_id: string; storage_key: string; sha256_hex: string | null }> }));
          return { schemaMigrationVersion, tableRowCounts, localFiles: localFilesRes.rows };
        });
        const attachmentsInventory = archiveAttachmentsSnapshot(
          resolvedDir,
          fileName,
          effectiveAttachmentsDir
        );
        // Verify every DB-referenced local attachment exists in the captured snapshot.
        if (attachmentsInventory && meta.localFiles.length > 0) {
          const capturedMap = new Map<string, string>();
          for (const f of attachmentsInventory.files ?? []) {
            capturedMap.set(`${f.companyId}/${f.storageKey}`, f.sha256);
          }
          for (const row of meta.localFiles) {
            const key = `${Number(row.company_id)}/${path.basename(row.storage_key)}`;
            const capturedSha = capturedMap.get(key);
            if (!capturedSha) {
              if (attachmentsInventory.snapshotDirName) {
                try { fs.rmSync(attachmentSnapshotPath(resolvedDir, attachmentsInventory.snapshotDirName), { recursive: true, force: true }); } catch {}
              }
              throw new Error(`Backup consistency check failed: DB references missing local attachment company_${key}`);
            }
            if (row.sha256_hex && /^[0-9a-f]{64}$/i.test(row.sha256_hex) && capturedSha !== row.sha256_hex.toLowerCase()) {
              if (attachmentsInventory.snapshotDirName) {
                try { fs.rmSync(attachmentSnapshotPath(resolvedDir, attachmentsInventory.snapshotDirName), { recursive: true, force: true }); } catch {}
              }
              throw new Error(`Backup consistency check failed: checksum mismatch on company_${key}`);
            }
          }
        }
        return { blob, attachmentsInventory, meta };
      };
      const { blob, attachmentsInventory, meta } = db.runExclusiveMaintenance
        ? await db.runExclusiveMaintenance(runConsistentCapture)
        : await runConsistentCapture();

      const buf = Buffer.from(await blob.arrayBuffer());
      writePrivateFile(filePath, buf);

      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size === 0) {
        try { fs.unlinkSync(filePath); } catch {}
        throw new Error('Backup integrity check failed: empty or missing file');
      }

      const sha256 = sha256Buffer(buf);
      const createdAt = new Date().toISOString();

      const manifest: BackupManifest = {
        version: 1,
        fileName,
        format: 'pglite-tar',
        scope: 'full',
        companyId: null,
        createdAt,
        sizeBytes: stat.size,
        sha256,
        retention: effectiveRetention,
        schemaMigrationVersion: meta.schemaMigrationVersion,
        tableRowCounts: meta.tableRowCounts,
        attachmentsInventory,
      };
      const manifestFileName = `${fileName}.manifest.json`;
      writePrivateFile(manifestPathFor(filePath), JSON.stringify(manifest, null, 2));

      if (!options?.skipPrune) {
        pruneVerifiedBackups(resolvedDir, 'full', effectiveRetention);
      }

      writeBackupState(resolvedDir, {
        lastAttemptAt: createdAt,
        lastSuccessAt: createdAt,
        lastSuccessFileName: fileName,
        lastFailureReason: null,
        consecutiveFailures: 0,
        retentionCount: effectiveRetention,
        stateCorrupted: false,
        stateCorruptionReason: null,
      });

      return {
        fileName,
        filePath,
        manifestFileName,
        sizeBytes: stat.size,
        sha256,
        createdAt,
        format: 'pglite-tar',
        scope: 'full',
        companyId: null,
        retention: effectiveRetention,
        schemaMigrationVersion: meta.schemaMigrationVersion,
        tableRowCounts: meta.tableRowCounts,
        attachmentsInventory,
      };
    }

    // Strictly tenant-isolated logical JSON snapshot through RLS inside the SAME
    // exclusive DB+attachment barrier so metadata and companion files stay consistent.
    if (!companyId || !Number.isInteger(companyId) || companyId <= 0) {
      throw new Error('Company context is required for tenant-scoped backups.');
    }

    const fileName = `pms-backup-company-${companyId}-${stamp}.json`;
    const filePath = path.join(resolvedDir, fileName);

    const runTenantCapture = async () => {
      const snapshotResult = await db.pg.transaction(async tx => {
        await tx.exec(`SET LOCAL ROLE pms_app_role;`);
        await tx.exec(`SELECT set_config('app.bypass_rls', 'off', true);`);
        await tx.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(companyId)]);

        const companyRes = await tx.query<Record<string, unknown>>(
          `SELECT id, slug, name, legal_name, tax_id_ein, base_currency, currency_symbol,
                  fiscal_year_start_month, accounting_method, sales_tax_rate::text,
                  rounding_mode, decimal_places, theme, is_active, created_at
             FROM companies
            WHERE id = $1
            LIMIT 1`,
          [companyId]
        );

        const tablesRes = await tx.query<{ table_name: string }>(
          `SELECT DISTINCT c.table_name
             FROM information_schema.columns c
             JOIN information_schema.tables t
               ON t.table_schema = c.table_schema AND t.table_name = c.table_name
            WHERE c.table_schema = 'public'
              AND t.table_type = 'BASE TABLE'
              AND c.column_name = 'company_id'
            ORDER BY c.table_name ASC`
        );

        const tables: Record<string, Record<string, unknown>[]> = {};
        for (const row of tablesRes.rows) {
          const tableName = String(row.table_name || '');
          if (!SAFE_PG_IDENTIFIER.test(tableName)) continue;
          if (EXCLUDED_SNAPSHOT_TABLES.has(tableName)) continue;
          const dataRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM "${tableName}" WHERE company_id = $1`,
            [companyId]
          );
          tables[tableName] = dataRes.rows;
        }

        const schemaMigrationVersion = await queryLatestMigrationVersion(tx);
        const tableRowCounts = await queryKeyTableCounts(tx, companyId);
        const exportedAt = new Date().toISOString();

        return {
          snapshot: {
            format: 'pms-tenant-backup-v1',
            exportedAt,
            companyId,
            schemaMigrationVersion,
            company: companyRes.rows[0] ?? null,
            tables,
          },
          schemaMigrationVersion,
          tableRowCounts,
          exportedAt,
        };
      });

      const attachmentsInventory = archiveAttachmentsSnapshot(
        resolvedDir,
        fileName,
        effectiveAttachmentsDir,
        companyId
      );

      // Verify every tenant DB-referenced local stored_file exists in the companion snapshot.
      const storedFiles = Array.isArray(snapshotResult.snapshot.tables.stored_files)
        ? snapshotResult.snapshot.tables.stored_files
        : [];
      const localRows = storedFiles.filter(sf => !sf.storage_kind || sf.storage_kind === 'local');
      if (attachmentsInventory && localRows.length > 0) {
        const capturedMap = new Map<string, string>();
        for (const f of attachmentsInventory.files ?? []) {
          capturedMap.set(`${f.companyId}/${f.storageKey}`, f.sha256);
        }
        for (const sf of localRows) {
          const key = `${companyId}/${path.basename(String(sf.storage_key || ''))}`;
          const capturedSha = capturedMap.get(key);
          if (!capturedSha) {
            if (attachmentsInventory.snapshotDirName) {
              try { fs.rmSync(attachmentSnapshotPath(resolvedDir, attachmentsInventory.snapshotDirName), { recursive: true, force: true }); } catch {}
            }
            throw new Error(`Tenant backup consistency check failed: DB references missing local attachment company_${key}`);
          }
          const expectedSha = typeof sf.sha256_hex === 'string' ? sf.sha256_hex.toLowerCase() : null;
          if (expectedSha && /^[0-9a-f]{64}$/.test(expectedSha) && capturedSha !== expectedSha) {
            if (attachmentsInventory.snapshotDirName) {
              try { fs.rmSync(attachmentSnapshotPath(resolvedDir, attachmentsInventory.snapshotDirName), { recursive: true, force: true }); } catch {}
            }
            throw new Error(`Tenant backup consistency check failed: checksum mismatch on company_${key}`);
          }
        }
      }

      return { snapshotResult, attachmentsInventory };
    };

    const { snapshotResult, attachmentsInventory } = db.runExclusiveMaintenance
      ? await db.runExclusiveMaintenance(runTenantCapture)
      : await runTenantCapture();

    const payloadBuf = Buffer.from(JSON.stringify(snapshotResult.snapshot, null, 2), 'utf8');
    writePrivateFile(filePath, payloadBuf);

    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      try { fs.unlinkSync(filePath); } catch {}
      throw new Error('Backup integrity check failed: empty or missing file');
    }

    const sha256 = sha256Buffer(payloadBuf);
    const manifest: BackupManifest = {
      version: 1,
      fileName,
      format: 'tenant-json',
      scope: 'tenant',
      companyId,
      createdAt: snapshotResult.exportedAt,
      sizeBytes: stat.size,
      sha256,
      retention: effectiveRetention,
      schemaMigrationVersion: snapshotResult.schemaMigrationVersion,
      tableRowCounts: snapshotResult.tableRowCounts,
      attachmentsInventory,
    };
    const manifestFileName = `${fileName}.manifest.json`;
    writePrivateFile(manifestPathFor(filePath), JSON.stringify(manifest, null, 2));

    if (!options?.skipPrune) {
      pruneVerifiedBackups(resolvedDir, 'tenant', effectiveRetention, companyId);
    }

    writeBackupState(resolvedDir, {
      lastAttemptAt: snapshotResult.exportedAt,
      lastSuccessAt: snapshotResult.exportedAt,
      lastSuccessFileName: fileName,
      lastFailureReason: null,
      consecutiveFailures: 0,
      retentionCount: effectiveRetention,
      stateCorrupted: false,
      stateCorruptionReason: null,
    });

    return {
      fileName,
      filePath,
      manifestFileName,
      sizeBytes: stat.size,
      sha256,
      createdAt: snapshotResult.exportedAt,
      format: 'tenant-json',
      scope: 'tenant',
      companyId,
      retention: effectiveRetention,
      schemaMigrationVersion: snapshotResult.schemaMigrationVersion,
      tableRowCounts: snapshotResult.tableRowCounts,
      attachmentsInventory,
    };
  } catch (err: any) {
    if (!options?.deferFailureState) {
      try {
        const cur = readBackupState(resolvedDir);
        const nowIso = new Date().toISOString();
        writeBackupState(resolvedDir, {
          lastAttemptAt: nowIso,
          lastFailureAt: nowIso,
          lastFailureReason: String(err?.message || err).slice(0, 300),
          consecutiveFailures: cur.consecutiveFailures + 1,
        });
      } catch {
        // Never mask original backup error if backup dir itself is unwritable.
      }
    }
    throw err;
  } finally {
    inFlightBackup = false;
  }
}

export interface ScheduledBackupResult {
  ran: boolean;
  skippedReason?: 'disabled' | 'not_due' | 'in_progress' | 'backoff';
  ok: boolean;
  fileName: string | null;
  verified: boolean;
  offsiteStatus: RemoteReplicationStatus;
  error: string | null;
}

/**
 * Encrypts and transfers a local verified backup archive using the configured
 * provider-neutral BackupRemoteAdapter. Never deletes local backups on failure.
 */
export async function replicateBackupIfConfigured(
  backupDir: string,
  backup: BackupResult,
  options?: { adapter?: BackupRemoteAdapter; encryptionKey?: string }
): Promise<{ status: RemoteReplicationStatus; provider: string; remoteKey: string | null; error: string | null }> {
  const adapter = options?.adapter ?? resolveConfiguredRemoteAdapter();
  const encKey = (options?.encryptionKey ?? process.env.BACKUP_ENCRYPTION_KEY ?? '').trim();

  if (!adapter.configured) {
    return {
      status: 'unconfigured',
      provider: adapter.provider,
      remoteKey: null,
      error: null,
    };
  }

  try {
    const rawSession = (process.env.AUTH_SESSION_SECRET || '').trim();
    const rawTotp = (process.env.TOTP_ENC_KEY || '').trim();
    if ((rawSession && encKey === rawSession) || (rawTotp && encKey === rawTotp)) {
      throw new Error('BACKUP_ENCRYPTION_KEY must be independent from AUTH_SESSION_SECRET and TOTP_ENC_KEY.');
    }
    const plaintext = fs.readFileSync(backup.filePath);
    const { envelopeBuffer, plaintextSha256, encryptedSha256 } = encryptBackupPayload(plaintext, encKey);
    const upload = await adapter.uploadAndVerify({
      fileName: backup.fileName,
      encryptedBuffer: envelopeBuffer,
      encryptedSha256,
      plaintextSha256,
      metadata: {
        scope: backup.scope,
        format: backup.format,
        createdAt: backup.createdAt,
        schemaMigrationVersion: backup.schemaMigrationVersion,
        attachmentsFileCount: backup.attachmentsInventory?.fileCount ?? 0,
      },
    });
    const nowIso = new Date().toISOString();
    if (upload.ok) {
      writeBackupState(backupDir, {
        lastOffsiteStatus: 'verified',
        lastOffsiteProvider: upload.provider,
        lastOffsiteAt: nowIso,
        lastOffsiteRemoteKey: upload.remoteKey,
        lastOffsiteError: null,
      });
      return { status: 'verified', provider: upload.provider, remoteKey: upload.remoteKey, error: null };
    }
    writeBackupState(backupDir, {
      lastOffsiteStatus: 'failed',
      lastOffsiteProvider: upload.provider,
      lastOffsiteError: upload.error || 'Off-site verification failed',
    });
    return { status: 'failed', provider: upload.provider, remoteKey: upload.remoteKey, error: upload.error };
  } catch (err: any) {
    const msg = String(err?.message || err).slice(0, 300);
    writeBackupState(backupDir, {
      lastOffsiteStatus: 'failed',
      lastOffsiteProvider: adapter.provider,
      lastOffsiteError: msg,
    });
    return { status: 'failed', provider: adapter.provider, remoteKey: null, error: msg };
  }
}

/**
 * Automated daily backup tick executed under the existing scheduler lease framework.
 * Reuses single-flight lock, persistent schedule state, SHA-256 verification, and
 * optional encrypted off-site replication.
 */
export async function runScheduledBackupTick(
  db: ServerDatabase,
  options?: {
    backupDir?: string;
    attachmentsDir?: string;
    force?: boolean;
    enabled?: boolean;
    intervalHours?: number;
    retention?: number;
    now?: Date;
    auditCompanyId?: number;
    remoteAdapter?: BackupRemoteAdapter;
    encryptionKey?: string;
  }
): Promise<ScheduledBackupResult> {
  const backupDir = resolveBackupDir(options?.backupDir);
  const now = options?.now ?? new Date();
  const state = readBackupState(backupDir);
  const enabled = options?.enabled ?? state.scheduleEnabled;
  const intervalHours = Math.max(1, Math.min(168, options?.intervalHours ?? state.intervalHours));
  const retention = clampRetention(options?.retention ?? state.retentionCount);

  if (!enabled && !options?.force) {
    return {
      ran: false,
      skippedReason: 'disabled',
      ok: true,
      fileName: null,
      verified: false,
      offsiteStatus: state.lastOffsiteStatus,
      error: null,
    };
  }
  if (inFlightBackup) {
    return {
      ran: false,
      skippedReason: 'in_progress',
      ok: true,
      fileName: null,
      verified: false,
      offsiteStatus: state.lastOffsiteStatus,
      error: null,
    };
  }

  if (!options?.force) {
    // Honor failure retry backoff (exponential: 15m, 30m, 1h, 2h, 4h, capped at 6h).
    if (state.consecutiveFailures > 0 && state.lastFailureAt) {
      const backoffMs = Math.min(15 * 60_000 * 2 ** (state.consecutiveFailures - 1), 6 * 3_600_000);
      const retryAtMs = Date.parse(state.lastFailureAt) + backoffMs;
      if (Number.isFinite(retryAtMs) && now.getTime() < retryAtMs) {
        return {
          ran: false,
          skippedReason: 'backoff',
          ok: true,
          fileName: null,
          verified: false,
          offsiteStatus: state.lastOffsiteStatus,
          error: null,
        };
      }
    }
    if (state.lastSuccessAt) {
      const nextDueMs = Date.parse(state.lastSuccessAt) + intervalHours * 3_600_000;
      if (Number.isFinite(nextDueMs) && now.getTime() < nextDueMs) {
        return {
          ran: false,
          skippedReason: 'not_due',
          ok: true,
          fileName: null,
          verified: false,
          offsiteStatus: state.lastOffsiteStatus,
          error: null,
        };
      }
    }
  }

  const attemptIso = now.toISOString();
  try {
    const scope: 'full' | 'tenant' = db.pg.dumpDataDir ? 'full' : 'tenant';
    const result = await createDatabaseBackup(db, backupDir, retention, options?.auditCompanyId, {
      scope,
      attachmentsDir: options?.attachmentsDir ?? db.config?.attachmentsDir,
      skipPrune: true,
      deferFailureState: true,
    });
    const verification = verifyBackupIntegrity(backupDir, result.fileName);
    const verifiedAt = new Date().toISOString();
    const nextScheduledAt = new Date(now.getTime() + intervalHours * 3_600_000).toISOString();

    // Only prune older archives AFTER the new archive passes SHA-256 verification.
    if (verification.ok) {
      pruneVerifiedBackups(backupDir, result.scope, retention, options?.auditCompanyId);
    }

    const rep = verification.ok
      ? await replicateBackupIfConfigured(backupDir, result, {
          adapter: options?.remoteAdapter,
          encryptionKey: options?.encryptionKey,
        })
      : {
          status: state.lastOffsiteStatus,
          provider: state.lastOffsiteProvider,
          remoteKey: null,
          error: 'Skipped replication because local backup verification failed',
        };

    writeBackupState(backupDir, {
      scheduleEnabled: enabled,
      intervalHours,
      retentionCount: retention,
      lastAttemptAt: attemptIso,
      lastSuccessAt: verification.ok ? result.createdAt : state.lastSuccessAt,
      lastSuccessFileName: verification.ok ? result.fileName : state.lastSuccessFileName,
      lastVerificationAt: verifiedAt,
      lastVerificationOk: verification.ok,
      lastVerificationError: verification.ok ? null : verification.errors.join('; ').slice(0, 300),
      lastFailureAt: verification.ok ? state.lastFailureAt : verifiedAt,
      lastFailureReason: verification.ok ? null : verification.errors.join('; ').slice(0, 300),
      consecutiveFailures: verification.ok ? 0 : state.consecutiveFailures + 1,
      nextScheduledAt,
      lastOffsiteStatus: rep.status,
      lastOffsiteProvider: rep.provider,
      stateCorrupted: false,
      stateCorruptionReason: null,
    });

    if (options?.auditCompanyId) {
      await db.withCompanyDb(options.auditCompanyId, tx =>
        writeAuditLog(tx, {
          companyId: options.auditCompanyId!,
          actorUsername: 'scheduler',
          action: verification.ok ? 'BACKUP_CREATED' : 'BACKUP_VERIFY_FAILED',
          tableName: 'backups',
          recordId: options.auditCompanyId!,
          newValues: {
            source: 'scheduled',
            fileName: result.fileName,
            scope: result.scope,
            verified: verification.ok,
            attachmentsFileCount: result.attachmentsInventory?.fileCount ?? 0,
            offsiteStatus: rep.status,
          },
        })
      ).catch(() => undefined);
    }

    return {
      ran: true,
      ok: verification.ok,
      fileName: result.fileName,
      verified: verification.ok,
      offsiteStatus: rep.status,
      error: verification.ok ? null : verification.errors.join('; '),
    };
  } catch (err: any) {
    const msg = String(err?.message || err).slice(0, 300);
    const nextFailures = state.consecutiveFailures + 1;
    try {
      writeBackupState(backupDir, {
        lastAttemptAt: attemptIso,
        lastFailureAt: new Date().toISOString(),
        lastFailureReason: msg,
        consecutiveFailures: nextFailures,
      });
    } catch {}
    if (options?.auditCompanyId) {
      await db.withCompanyDb(options.auditCompanyId, tx =>
        writeAuditLog(tx, {
          companyId: options.auditCompanyId!,
          actorUsername: 'scheduler',
          action: 'BACKUP_FAILED',
          tableName: 'backups',
          recordId: options.auditCompanyId!,
          newValues: { source: 'scheduled', error: msg, consecutiveFailures: nextFailures },
        })
      ).catch(() => undefined);
    }
    return {
      ran: true,
      ok: false,
      fileName: null,
      verified: false,
      offsiteStatus: state.lastOffsiteStatus,
      error: msg,
    };
  }
}

export function listBackups(
  backupDir: string,
  companyId?: number,
  options?: { includeFullArchives?: boolean }
): string[] {
  if (!fs.existsSync(backupDir)) return [];
  const includeFull = options?.includeFullArchives ?? !companyId;
  const prefix = companyId ? `pms-backup-company-${companyId}-` : null;
  return fs
    .readdirSync(backupDir)
    .filter(f => {
      if (f.endsWith('.manifest.json')) return false;
      if (includeFull && f.startsWith('pms-backup-') && f.endsWith('.tar')) return true;
      if (prefix && f.startsWith(prefix) && f.endsWith('.json')) return true;
      return false;
    })
    .sort()
    .reverse();
}

export interface BackupSummaryItem {
  fileName: string;
  format: 'pglite-tar' | 'tenant-json';
  scope: 'full' | 'tenant';
  companyId: number | null;
  sizeBytes: number;
  createdAt: string;
  sha256: string | null;
  manifestPresent: boolean;
  schemaMigrationVersion: string | null;
  attachmentsFileCount: number | null;
}

export function listBackupSummaries(
  backupDir: string,
  companyId?: number,
  options?: { includeFullArchives?: boolean }
): BackupSummaryItem[] {
  const names = listBackups(backupDir, companyId, options);
  return names.map(fileName => {
    const fullPath = path.resolve(backupDir, fileName);
    const stat = fs.statSync(fullPath);
    const manifest = readBackupManifest(backupDir, fileName);
    const isTar = fileName.endsWith('.tar');
    return {
      fileName,
      format: manifest?.format ?? (isTar ? 'pglite-tar' : 'tenant-json'),
      scope: manifest?.scope ?? (isTar ? 'full' : 'tenant'),
      companyId: manifest?.companyId ?? (companyId ?? null),
      sizeBytes: stat.size,
      createdAt: manifest?.createdAt ?? stat.mtime.toISOString(),
      sha256: manifest?.sha256 ?? null,
      manifestPresent: Boolean(manifest),
      schemaMigrationVersion: manifest?.schemaMigrationVersion ?? null,
      attachmentsFileCount: manifest?.attachmentsInventory?.fileCount ?? null,
    };
  });
}

export function verifyBackupIntegrity(
  backupDir: string,
  fileName: string,
  expectedCompanyId?: number
): BackupVerificationResult {
  const errors: string[] = [];
  const safeName = path.basename(String(fileName || ''));
  const resolvedDir = path.resolve(backupDir);
  const fullPath = path.resolve(resolvedDir, safeName);
  const isTar = /^pms-backup-[A-Za-z0-9._-]+\.tar$/.test(safeName);
  const isTenantJson = /^pms-backup-company-(\d+)-[A-Za-z0-9._-]+\.json$/.test(safeName);
  const format: BackupVerificationResult['format'] = isTar
    ? 'pglite-tar'
    : isTenantJson
      ? 'tenant-json'
      : 'unknown';

  if (format === 'unknown' || !fullPath.startsWith(resolvedDir + path.sep)) {
    return {
      ok: false,
      fileName: safeName,
      format,
      manifestPresent: false,
      sizeBytes: null,
      actualSha256: null,
      expectedSha256: null,
      companyId: null,
      schemaMigrationVersion: null,
      errors: ['Invalid backup filename or path'],
    };
  }

  if (isTenantJson && expectedCompanyId) {
    const match = /^pms-backup-company-(\d+)-/.exec(safeName);
    if (!match || Number(match[1]) !== expectedCompanyId) {
      errors.push('Backup file does not belong to the active company');
    }
  }

  if (!fs.existsSync(fullPath)) {
    return {
      ok: false,
      fileName: safeName,
      format,
      manifestPresent: false,
      sizeBytes: null,
      actualSha256: null,
      expectedSha256: null,
      companyId: null,
      schemaMigrationVersion: null,
      errors: [...errors, 'Backup archive file not found'],
    };
  }

  const stat = fs.statSync(fullPath);
  if (!stat.isFile() || stat.size === 0) {
    errors.push('Backup archive is empty or not a regular file');
  }

  const actualSha256 = stat.isFile() ? sha256File(fullPath) : null;
  const manifest = readBackupManifest(resolvedDir, safeName);
  if (!manifest) {
    errors.push('Sidecar integrity manifest (.manifest.json) is missing or invalid');
  } else {
    if (manifest.sizeBytes !== stat.size) {
      errors.push(`Size mismatch: manifest=${manifest.sizeBytes}, actual=${stat.size}`);
    }
    if (actualSha256 && manifest.sha256 !== actualSha256) {
      errors.push('SHA-256 checksum mismatch — archive may be corrupted or tampered with');
    }
    if (expectedCompanyId && manifest.scope === 'tenant' && manifest.companyId !== expectedCompanyId) {
      errors.push('Manifest companyId does not match the active company');
    }
    const inv = manifest.attachmentsInventory;
    if (inv?.snapshotDirName && Array.isArray(inv.files) && inv.files.length > 0) {
      const snapRoot = attachmentSnapshotPath(resolvedDir, inv.snapshotDirName);
      for (const f of inv.files) {
        const fp = path.resolve(snapRoot, `company_${f.companyId}`, path.basename(f.storageKey));
        if (!fp.startsWith(snapRoot + path.sep) || !fs.existsSync(fp)) {
          errors.push(`Archived attachment missing: company_${f.companyId}/${f.storageKey}`);
          continue;
        }
        if (sha256File(fp) !== f.sha256) {
          errors.push(`Archived attachment checksum mismatch: company_${f.companyId}/${f.storageKey}`);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    fileName: safeName,
    format,
    manifestPresent: Boolean(manifest),
    sizeBytes: stat.size,
    actualSha256,
    expectedSha256: manifest?.sha256 ?? null,
    companyId: manifest?.companyId ?? null,
    schemaMigrationVersion: manifest?.schemaMigrationVersion ?? null,
    errors,
  };
}

/**
 * Isolated restore drill: ALWAYS restores into a brand-new in-memory PGlite instance
 * (never touches the live server database or default local data directory).
 */
export async function testRestoreBackupToIsolatedDb(
  backupDir: string,
  fileName: string,
  options?: { expectedCompanyId?: number }
): Promise<IsolatedRestoreTestResult> {
  const startedAt = Date.now();
  const verification = verifyBackupIntegrity(backupDir, fileName, options?.expectedCompanyId);
  const resolvedDir = path.resolve(backupDir);
  const fullPath = path.resolve(resolvedDir, path.basename(fileName));
  const errors = [...verification.errors];

  const baseChecks = {
    checksumValid: verification.ok,
    companyIsolationValid: false,
    journalsBalanced: false,
    fifoQuantitiesNonNegative: false,
    migrationsPresent: false,
    attachmentsVerified: false,
  };
  let missingAttachmentCount = 0;

  if (!fs.existsSync(fullPath) || verification.format === 'unknown') {
    return {
      ok: false,
      isolated: true,
      fileName: verification.fileName,
      format: verification.format === 'tenant-json' ? 'tenant-json' : 'pglite-tar',
      schemaMigrationVersion: verification.schemaMigrationVersion,
      tableRowCounts: {},
      checks: baseChecks,
      missingAttachmentCount,
      trialBalanceDiffUnits: '0.0000',
      fifoNegativeLotCount: 0,
      durationMs: Date.now() - startedAt,
      errors,
    };
  }

  const manifest = readBackupManifest(resolvedDir, verification.fileName);
  const snapRoot = manifest?.attachmentsInventory?.snapshotDirName
    ? attachmentSnapshotPath(resolvedDir, manifest.attachmentsInventory.snapshotDirName)
    : null;

  let tempPg: PGlite | null = null;
  try {
    if (verification.format === 'pglite-tar') {
      const buf = fs.readFileSync(fullPath);
      tempPg = new PGlite({ loadDataDir: new Blob([buf]) });
      await tempPg.waitReady;

      const migrationVersion = await queryLatestMigrationVersion(tempPg);
      baseChecks.migrationsPresent = Boolean(migrationVersion);
      if (!migrationVersion) errors.push('Restored database has no schema_migrations history');

      const tableRowCounts = await queryKeyTableCounts(tempPg);

      const tbRes = await tempPg.query<{ debit: string; credit: string }>(
        `SELECT COALESCE(SUM(debit), 0)::text AS debit,
                COALESCE(SUM(credit), 0)::text AS credit
           FROM journal_lines`
      );
      const diff = toFixed4Units(tbRes.rows[0]?.debit) - toFixed4Units(tbRes.rows[0]?.credit);
      baseChecks.journalsBalanced = diff === 0n;
      if (!baseChecks.journalsBalanced) {
        errors.push(`Trial balance mismatch after restore: ${formatUnits4(diff)}`);
      }

      const negRes = await tempPg.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM inventory_lots WHERE quantity_on_hand < 0`
      );
      const negCount = Number(negRes.rows[0]?.cnt ?? 0);
      baseChecks.fifoQuantitiesNonNegative = negCount === 0;
      if (negCount > 0) errors.push(`${negCount} inventory lot(s) have negative quantity_on_hand`);

      // Verify every local stored_files record exists in the companion attachment snapshot
      const filesRes = await tempPg.query<{ company_id: string; storage_key: string; sha256_hex: string }>(
        `SELECT company_id::text, storage_key, sha256_hex
           FROM stored_files
          WHERE storage_kind = 'local'`
      );
      for (const row of filesRes.rows) {
        if (!snapRoot) {
          missingAttachmentCount += 1;
          continue;
        }
        const fp = path.resolve(snapRoot, `company_${row.company_id}`, path.basename(row.storage_key));
        if (!fp.startsWith(snapRoot + path.sep) || !fs.existsSync(fp)) {
          missingAttachmentCount += 1;
        } else if (row.sha256_hex && sha256File(fp) !== row.sha256_hex.toLowerCase()) {
          missingAttachmentCount += 1;
          errors.push(`Restored attachment checksum mismatch: company_${row.company_id}/${row.storage_key}`);
        }
      }
      baseChecks.attachmentsVerified = missingAttachmentCount === 0;
      if (missingAttachmentCount > 0) {
        errors.push(`${missingAttachmentCount} referenced local attachment(s) missing or corrupted in backup snapshot`);
      }

      baseChecks.companyIsolationValid = true;
      return {
        ok: errors.length === 0,
        isolated: true,
        fileName: verification.fileName,
        format: 'pglite-tar',
        schemaMigrationVersion: migrationVersion,
        tableRowCounts,
        checks: baseChecks,
        missingAttachmentCount,
        trialBalanceDiffUnits: formatUnits4(diff),
        fifoNegativeLotCount: negCount,
        durationMs: Date.now() - startedAt,
        errors,
      };
    }

    // Tenant JSON snapshot restore drill: parse JSON, verify isolation, verify
    // double-entry balance and FIFO lots, and confirm target schema accepts migrations.
    const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (raw?.format !== 'pms-tenant-backup-v1' || !raw.tables || typeof raw.tables !== 'object') {
      errors.push('Invalid tenant JSON snapshot format');
      return {
        ok: false,
        isolated: true,
        fileName: verification.fileName,
        format: 'tenant-json',
        schemaMigrationVersion: verification.schemaMigrationVersion,
        tableRowCounts: {},
        checks: baseChecks,
        missingAttachmentCount,
        trialBalanceDiffUnits: '0.0000',
        fifoNegativeLotCount: 0,
        durationMs: Date.now() - startedAt,
        errors,
      };
    }

    const snapCompanyId = Number(raw.companyId);
    let isolationOk = Number.isInteger(snapCompanyId) && snapCompanyId > 0;
    if (options?.expectedCompanyId && snapCompanyId !== options.expectedCompanyId) {
      isolationOk = false;
      errors.push('Snapshot companyId does not match expected company');
    }

    const tableRowCounts: Record<string, number> = {};
    for (const [tableName, rows] of Object.entries(raw.tables)) {
      if (!Array.isArray(rows)) continue;
      if (KEY_TABLES.includes(tableName)) tableRowCounts[tableName] = rows.length;
      for (const row of rows as Array<Record<string, unknown>>) {
        if (row && row.company_id !== undefined && Number(row.company_id) !== snapCompanyId) {
          isolationOk = false;
          errors.push(`Cross-company row detected in snapshot table ${tableName}`);
          break;
        }
      }
    }
    tableRowCounts.companies = raw.company ? 1 : 0;
    baseChecks.companyIsolationValid = isolationOk;

    const journalLines = Array.isArray(raw.tables.journal_lines)
      ? (raw.tables.journal_lines as Array<Record<string, unknown>>)
      : [];
    let debitSum = 0n;
    let creditSum = 0n;
    for (const line of journalLines) {
      debitSum += toFixed4Units(line.debit);
      creditSum += toFixed4Units(line.credit);
    }
    const tbDiff = debitSum - creditSum;
    baseChecks.journalsBalanced = tbDiff === 0n;
    if (!baseChecks.journalsBalanced) {
      errors.push(`Tenant snapshot trial balance mismatch: ${formatUnits4(tbDiff)}`);
    }

    const lots = Array.isArray(raw.tables.inventory_lots)
      ? (raw.tables.inventory_lots as Array<Record<string, unknown>>)
      : [];
    const negCount = lots.filter(l => toFixed4Units(l.quantity_on_hand) < 0n).length;
    baseChecks.fifoQuantitiesNonNegative = negCount === 0;
    if (negCount > 0) errors.push(`${negCount} inventory lot(s) have negative quantity_on_hand`);

    const storedFiles = Array.isArray(raw.tables.stored_files)
      ? (raw.tables.stored_files as Array<Record<string, unknown>>)
      : [];
    for (const sf of storedFiles) {
      if (sf.storage_kind && sf.storage_kind !== 'local') continue;
      if (!snapRoot) {
        missingAttachmentCount += 1;
        continue;
      }
      const fp = path.resolve(snapRoot, `company_${snapCompanyId}`, path.basename(String(sf.storage_key || '')));
      if (!fp.startsWith(snapRoot + path.sep) || !fs.existsSync(fp)) {
        missingAttachmentCount += 1;
      }
    }
    baseChecks.attachmentsVerified = missingAttachmentCount === 0;
    if (missingAttachmentCount > 0) {
      errors.push(`${missingAttachmentCount} referenced attachment(s) missing from tenant backup snapshot`);
    }

    // Prove migrations apply cleanly to a fresh isolated in-memory database.
    tempPg = new PGlite();
    await tempPg.waitReady;
    await migrateUp(tempPg);
    const migVersion = await queryLatestMigrationVersion(tempPg);
    baseChecks.migrationsPresent = Boolean(migVersion);
    if (!migVersion) errors.push('Isolated recovery database failed to apply schema_migrations');

    return {
      ok: errors.length === 0,
      isolated: true,
      fileName: verification.fileName,
      format: 'tenant-json',
      schemaMigrationVersion: raw.schemaMigrationVersion ?? migVersion,
      tableRowCounts,
      checks: baseChecks,
      missingAttachmentCount,
      trialBalanceDiffUnits: formatUnits4(tbDiff),
      fifoNegativeLotCount: negCount,
      durationMs: Date.now() - startedAt,
      errors,
    };
  } catch (err: any) {
    errors.push(err?.message || String(err));
    return {
      ok: false,
      isolated: true,
      fileName: verification.fileName,
      format: verification.format === 'tenant-json' ? 'tenant-json' : 'pglite-tar',
      schemaMigrationVersion: verification.schemaMigrationVersion,
      tableRowCounts: {},
      checks: baseChecks,
      missingAttachmentCount,
      trialBalanceDiffUnits: '0.0000',
      fifoNegativeLotCount: 0,
      durationMs: Date.now() - startedAt,
      errors,
    };
  } finally {
    if (tempPg) {
      try { await tempPg.close(); } catch {}
    }
  }
}

/**
 * Restores a verified `pglite-tar` archive + its companion attachment snapshot
 * into brand-new EMPTY isolated directories so the real application server can
 * be booted against the restored disk data. Refuses non-empty targets.
 */
export async function restoreBackupToIsolatedDirectory(
  backupDir: string,
  fileName: string,
  targetDbDir: string,
  targetAttachmentsDir: string
): Promise<{ ok: boolean; filesRestored: number; durationMs: number; errors: string[] }> {
  const startedAt = Date.now();
  const verification = verifyBackupIntegrity(backupDir, fileName);
  if (!verification.ok || verification.format !== 'pglite-tar') {
    return {
      ok: false,
      filesRestored: 0,
      durationMs: Date.now() - startedAt,
      errors: verification.ok
        ? ['Full directory restore requires a pglite-tar archive']
        : verification.errors,
    };
  }

  const resolvedDb = path.resolve(targetDbDir);
  const resolvedAtt = path.resolve(targetAttachmentsDir);
  if (fs.existsSync(resolvedDb) && fs.readdirSync(resolvedDb).length > 0) {
    return {
      ok: false,
      filesRestored: 0,
      durationMs: Date.now() - startedAt,
      errors: ['Refusing to overwrite non-empty target database directory'],
    };
  }

  const resolvedBackup = path.resolve(backupDir);
  const archivePath = path.resolve(resolvedBackup, path.basename(fileName));
  const buf = fs.readFileSync(archivePath);
  fs.mkdirSync(resolvedDb, { recursive: true, mode: 0o700 });
  const pg = new PGlite({ dataDir: resolvedDb, loadDataDir: new Blob([buf]) });
  try {
    await pg.waitReady;
    await pg.exec('CHECKPOINT;');
  } finally {
    await pg.close();
  }

  // Strip runtime lock artifacts captured in dumpDataDir() so a restored copy
  // never inherits an active PID/host lock (critical for same-host DR & PID-1 containers).
  for (const runtimeArtifact of [INSTANCE_LOCK_FILE, 'postmaster.pid']) {
    const artifactPath = path.join(resolvedDb, runtimeArtifact);
    if (fs.existsSync(artifactPath)) {
      try { fs.unlinkSync(artifactPath); } catch {}
    }
  }

  // Restore companion attachment files preserving company_{id}/ structure & checksums
  let filesRestored = 0;
  const manifest = readBackupManifest(resolvedBackup, fileName);
  const snapDirName = manifest?.attachmentsInventory?.snapshotDirName;
  fs.mkdirSync(resolvedAtt, { recursive: true, mode: 0o700 });
  if (snapDirName && Array.isArray(manifest?.attachmentsInventory?.files)) {
    const snapRoot = attachmentSnapshotPath(resolvedBackup, snapDirName);
    for (const f of manifest.attachmentsInventory.files) {
      const src = path.resolve(snapRoot, `company_${f.companyId}`, path.basename(f.storageKey));
      if (!src.startsWith(snapRoot + path.sep) || !fs.existsSync(src)) {
        return {
          ok: false,
          filesRestored,
          durationMs: Date.now() - startedAt,
          errors: [`Missing attachment during restore: company_${f.companyId}/${f.storageKey}`],
        };
      }
      const data = fs.readFileSync(src);
      if (sha256Buffer(data) !== f.sha256) {
        return {
          ok: false,
          filesRestored,
          durationMs: Date.now() - startedAt,
          errors: [`Attachment checksum mismatch during restore: company_${f.companyId}/${f.storageKey}`],
        };
      }
      const dstCompany = path.join(resolvedAtt, `company_${f.companyId}`);
      ensurePrivateDir(dstCompany);
      writePrivateFile(path.join(dstCompany, path.basename(f.storageKey)), data);
      filesRestored += 1;
    }
  }

  return { ok: true, filesRestored, durationMs: Date.now() - startedAt, errors: [] };
}

export interface BackupStatus {
  configured: boolean;
  backupDir: string;
  count: number;
  latest: {
    name: string;
    ageHours: number;
    sha256: string | null;
    manifestPresent: boolean;
  } | null;
  ok: boolean;
  status: 'ok' | 'stale' | 'missing' | 'external_managed_unverified' | 'verified_snapshot';
  mode: 'pglite-local' | 'cloud-postgres';
  retentionPolicy: {
    minCount: number;
    maxCount: number;
    defaultCount: number;
  };
  rpoHoursTarget: number;
  rtoMinutesTarget: number;
  fullInstance: {
    ok: boolean;
    status: 'ok' | 'stale' | 'missing';
    ageHours: number | null;
    /** Exposed only to system-level / single-company callers. */
    count?: number;
    latestName?: string | null;
  };
  companyScoped: {
    ok: boolean;
    status: 'ok' | 'stale' | 'missing';
    count: number;
    ageHours: number | null;
  };
  attachments: {
    snapshotPresent: boolean;
    archivedFileCount: number | null;
  };
  local: {
    status: 'ok' | 'stale' | 'missing';
    ok: boolean;
  };
  remote: {
    status: RemoteReplicationStatus;
    provider: string;
    lastSuccessAt: string | null;
    lastError: string | null;
  };
  verification: {
    lastVerifiedAt: string | null;
    lastVerifiedOk: boolean | null;
    lastVerifiedError: string | null;
  };
  scheduler: {
    enabled: boolean;
    intervalHours: number;
    retentionCount: number;
    inProgress: boolean;
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastFailureReason: string | null;
    consecutiveFailures: number;
    nextScheduledAt: string | null;
    stateCorrupted?: boolean;
    stateCorruptionReason?: string | null;
  };
}

function summarizeArchiveAge(backupDir: string, fileName: string | null, maxAgeHours: number) {
  if (!fileName) {
    return { status: 'missing' as const, ok: false, ageHours: null as number | null, latest: null as BackupStatus['latest'] };
  }
  const fullPath = path.join(backupDir, fileName);
  const mtime = fs.statSync(fullPath).mtimeMs;
  const ageHours = Math.round(((Date.now() - mtime) / 3_600_000) * 100) / 100;
  const manifest = readBackupManifest(backupDir, fileName);
  const ok = ageHours <= maxAgeHours;
  return {
    status: ok ? ('ok' as const) : ('stale' as const),
    ok,
    ageHours,
    latest: {
      name: fileName,
      ageHours,
      sha256: manifest?.sha256 ?? null,
      manifestPresent: Boolean(manifest),
    },
    manifest,
  };
}

/**
 * Computes backup health separating full-instance, company-scoped, attachment snapshot,
 * local, remote, verification, and scheduler status without leaking cross-tenant metadata.
 */
export function getBackupStatus(
  backupDir: string,
  maxAgeHours = 24,
  options?: {
    isCloudPostgres?: boolean;
    companyId?: number;
    includeFullArchives?: boolean;
    isSystemCaller?: boolean;
  }
): BackupStatus {
  const resolvedDir = path.resolve(backupDir);
  const dirExists = fs.existsSync(resolvedDir);
  const canExposeFullDetails = Boolean(options?.isSystemCaller || options?.includeFullArchives);
  const state = readBackupState(resolvedDir);

  const fullFiles = dirExists ? listBackups(resolvedDir, undefined, { includeFullArchives: true }).filter(f => f.endsWith('.tar')) : [];
  const companyFiles =
    dirExists && options?.companyId
      ? listBackups(resolvedDir, options.companyId, { includeFullArchives: false })
      : [];

  const fullSummary = summarizeArchiveAge(resolvedDir, fullFiles[0] ?? null, maxAgeHours);
  const companySummary = summarizeArchiveAge(resolvedDir, companyFiles[0] ?? null, maxAgeHours);

  // Visible archives returned in top-level `count`/`latest` obey strict caller scope.
  const files = listBackups(resolvedDir, options?.companyId, {
    includeFullArchives: options?.includeFullArchives,
  });
  const latestName = files[0] ?? null;
  const visibleSummary = summarizeArchiveAge(resolvedDir, latestName, maxAgeHours);

  // Determine effective local protection status WITHOUT leaking full-archive filenames to multi-tenant callers.
  const effectiveLocalOk = visibleSummary.ok || fullSummary.ok;
  const effectiveLocalStatus: 'ok' | 'stale' | 'missing' =
    visibleSummary.status === 'ok' || fullSummary.status === 'ok'
      ? 'ok'
      : visibleSummary.status === 'stale' || fullSummary.status === 'stale'
        ? 'stale'
        : 'missing';

  const manifestForAtt = (canExposeFullDetails ? fullSummary.manifest : null) ?? companySummary.manifest ?? visibleSummary.manifest;
  const attachments = {
    snapshotPresent: Boolean(manifestForAtt?.attachmentsInventory?.snapshotDirName || (manifestForAtt?.attachmentsInventory?.exists && manifestForAtt?.attachmentsInventory?.fileCount === 0)),
    archivedFileCount: manifestForAtt?.attachmentsInventory?.fileCount ?? null,
  };

  const remoteAdapter = resolveConfiguredRemoteAdapter();
  const remote: BackupStatus['remote'] = {
    status: remoteAdapter.configured ? state.lastOffsiteStatus : 'unconfigured',
    provider: remoteAdapter.provider,
    lastSuccessAt: state.lastOffsiteAt,
    lastError: state.lastOffsiteError,
  };

  const verification: BackupStatus['verification'] = {
    lastVerifiedAt: state.lastVerificationAt,
    lastVerifiedOk: state.lastVerificationOk,
    lastVerifiedError: state.lastVerificationError,
  };

  const scheduler: BackupStatus['scheduler'] = {
    enabled: state.scheduleEnabled,
    intervalHours: state.intervalHours,
    retentionCount: state.retentionCount,
    inProgress: inFlightBackup,
    lastAttemptAt: state.lastAttemptAt,
    lastSuccessAt: state.lastSuccessAt,
    lastFailureAt: state.lastFailureAt,
    lastFailureReason: state.lastFailureReason,
    consecutiveFailures: state.consecutiveFailures,
    nextScheduledAt: state.nextScheduledAt,
    stateCorrupted: Boolean(state.stateCorrupted),
    stateCorruptionReason: state.stateCorruptionReason ?? null,
  };

  const fullInstance: BackupStatus['fullInstance'] = canExposeFullDetails
    ? {
        ok: fullSummary.ok,
        status: fullSummary.status,
        ageHours: fullSummary.ageHours,
        count: fullFiles.length,
        latestName: fullFiles[0] ?? null,
      }
    : {
        ok: fullSummary.ok,
        status: fullSummary.status,
        ageHours: fullSummary.ageHours,
      };

  const companyScoped: BackupStatus['companyScoped'] = {
    ok: companySummary.ok,
    status: companySummary.status,
    count: companyFiles.length,
    ageHours: companySummary.ageHours,
  };

  const retentionPolicy = {
    minCount: MIN_BACKUP_RETENTION,
    maxCount: MAX_BACKUP_RETENTION,
    defaultCount: DEFAULT_BACKUP_RETENTION,
  };

  if (options?.isCloudPostgres) {
    const cloudOk = Boolean(visibleSummary.ok || fullSummary.ok);
    return {
      configured: true,
      backupDir: resolvedDir,
      count: files.length,
      latest: visibleSummary.latest,
      ok: cloudOk,
      status: cloudOk ? 'verified_snapshot' : 'external_managed_unverified',
      mode: 'cloud-postgres',
      retentionPolicy,
      rpoHoursTarget: maxAgeHours,
      rtoMinutesTarget: 60,
      fullInstance,
      companyScoped,
      attachments,
      local: { status: effectiveLocalStatus, ok: effectiveLocalOk },
      remote,
      verification,
      scheduler,
    };
  }

  return {
    configured: dirExists,
    backupDir: resolvedDir,
    count: files.length,
    latest: visibleSummary.latest,
    ok: effectiveLocalOk,
    status: effectiveLocalStatus,
    mode: 'pglite-local',
    retentionPolicy,
    rpoHoursTarget: maxAgeHours,
    rtoMinutesTarget: 60,
    fullInstance,
    companyScoped,
    attachments,
    local: { status: effectiveLocalStatus, ok: effectiveLocalOk },
    remote,
    verification,
    scheduler,
  };
}
