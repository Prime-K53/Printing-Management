/**
 * Phase 4.1 — Operational Acceptance, Failure Testing & Targeted Corrections.
 *
 * Covers Priorities A–F using strictly isolated temporary disk-backed PGlite
 * directories, local attachment vaults, local backup directories, and a
 * simulated separate-directory encrypted vault (NOT cloud object storage).
 *
 * Does NOT touch workspace `.data/`. Does NOT reference Supabase or INV-PEP-1001.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { verifyAuditChain } from '../../src/server/audit.ts';
import {
  acquireDatabaseInstanceLock,
  DatabaseInstanceLockedError,
  getActiveInstanceLockStatus,
  INSTANCE_LOCK_FILE,
} from '../../src/server/lib/instanceLock.ts';
import {
  checkAllStorageDurability,
  MountEntry,
  probeDirectoryDurability,
  verifyExistingDatabaseLayout,
} from '../../src/server/lib/storageProbe.ts';
import { startScheduler } from '../../src/server/scheduler.ts';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  FilesystemVaultRemoteAdapter,
  isValidEncryptedEnvelope,
  UnconfiguredRemoteAdapter,
} from '../../src/server/services/backupReplication.ts';
import {
  createDatabaseBackup,
  listBackups,
  readBackupManifest,
  readBackupState,
  replicateBackupIfConfigured,
  restoreBackupToIsolatedDirectory,
  runScheduledBackupTick,
  testRestoreBackupToIsolatedDb,
  verifyBackupIntegrity,
  writeBackupState,
} from '../../src/server/services/backupService.ts';
import { loginAdmin } from '../helpers/testServer.ts';

interface RunningDiskServer {
  baseUrl: string;
  db: ServerDatabase;
  close(): Promise<void>;
}

async function startDiskServer(opts: {
  dbDataDir: string;
  attachmentsDir: string;
  seedDemo: boolean;
}): Promise<RunningDiskServer> {
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    {
      ...baseCfg,
      nodeEnv: 'test',
      isProduction: false,
      databaseUrl: '',
      dbDataDir: opts.dbDataDir,
      attachmentsDir: opts.attachmentsDir,
    },
    { inMemory: false, seedDemo: opts.seedDemo }
  );
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    db,
    close: async () => {
      await db.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function makePdf(tag: string): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${tag}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`, 'utf8');
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(fn: () => Promise<boolean> | boolean, timeoutMs: number, stepMs = 50): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await sleep(stepMs);
  }
  return false;
}

async function main() {
  const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prime-phase4-1-'));
  const origDbDir = path.join(rootTmp, 'orig-db');
  const origAttDir = path.join(rootTmp, 'orig-att');
  const backupDir = path.join(rootTmp, 'backups');
  const schedDir = path.join(rootTmp, 'sched-backups');
  const stateDir = path.join(rootTmp, 'state-backups');
  const remoteDir = path.join(rootTmp, 'remote-vault');
  const restoredDbDir = path.join(rootTmp, 'restored-db');
  const restoredAttDir = path.join(rootTmp, 'restored-att');
  const lockDir = path.join(rootTmp, 'lock-dir');
  const incompleteDbDir = path.join(rootTmp, 'incomplete-db');
  const missingDbDir = path.join(rootTmp, 'missing-db');
  const durableMockDir = path.join(rootTmp, 'durable-mock');
  const missingAttDir = path.join(rootTmp, 'missing-att');
  const missingBackupDir = path.join(rootTmp, 'missing-bkp');

  const envKeys = [
    'BACKUP_DIR',
    'PMS_BACKUP_DIR',
    'PMS_ATTACHMENTS_DIR',
    'PMS_CSRF',
    'PMS_REQUIRE_EXISTING_DB',
    'BACKUP_REMOTE_DIR',
    'BACKUP_ENCRYPTION_KEY',
    'AUTH_SESSION_SECRET',
    'TOTP_ENC_KEY',
  ] as const;
  const prevEnv = new Map<string, string | undefined>();
  for (const k of envKeys) prevEnv.set(k, process.env[k]);

  process.env.BACKUP_DIR = backupDir;
  delete process.env.PMS_BACKUP_DIR;
  process.env.PMS_ATTACHMENTS_DIR = origAttDir;
  process.env.PMS_CSRF = 'enforce';
  delete process.env.PMS_REQUIRE_EXISTING_DB;
  delete process.env.BACKUP_REMOTE_DIR;
  delete process.env.BACKUP_ENCRYPTION_KEY;

  let srv: RunningDiskServer | null = null;
  let restoredSrv: RunningDiskServer | null = null;
  let restartedSrv: RunningDiskServer | null = null;

  try {
    // ── Priority C: Persistent-volume verification & DB layout guards ──
    fs.mkdirSync(durableMockDir, { recursive: true });
    // Incomplete DB dir (has PG_VERSION but missing base/ and global/)
    fs.mkdirSync(incompleteDbDir, { recursive: true });
    fs.writeFileSync(path.join(incompleteDbDir, 'PG_VERSION'), '16\n', 'utf8');
    const layoutIncomplete = verifyExistingDatabaseLayout(incompleteDbDir);
    assert.equal(layoutIncomplete.ok, false);
    assert.ok(layoutIncomplete.missing.includes('base'));
    assert.ok(layoutIncomplete.missing.includes('global'));

    process.env.PMS_REQUIRE_EXISTING_DB = '1';
    let missingRejected = false;
    try {
      await createServerDatabase(
        { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, databaseUrl: '', dbDataDir: missingDbDir, attachmentsDir: origAttDir },
        { inMemory: false, seedDemo: false }
      );
    } catch (err: any) {
      missingRejected = /missing or uninitialized/i.test(String(err?.message || ''));
    }
    assert.equal(missingRejected, true, 'PMS_REQUIRE_EXISTING_DB=1 must reject missing DB directory');
    assert.equal(fs.existsSync(missingDbDir), false);

    let incompleteRejected = false;
    try {
      await createServerDatabase(
        { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, databaseUrl: '', dbDataDir: incompleteDbDir, attachmentsDir: origAttDir },
        { inMemory: false, seedDemo: false }
      );
    } catch (err: any) {
      incompleteRejected = /missing|incomplete|uninitialized/i.test(String(err?.message || ''));
    } finally {
      delete process.env.PMS_REQUIRE_EXISTING_DB;
    }
    assert.equal(incompleteRejected, true, 'PMS_REQUIRE_EXISTING_DB=1 must reject DB dir missing base/global');

    // Storage durability classifications with controlled mount tables
    const tmpProbe = probeDirectoryDurability('Temp Path', durableMockDir, {
      mounts: [{ device: 'tmpfs', mountPoint: '/tmp', fsType: 'tmpfs', options: ['rw'] }],
    });
    assert.equal(tmpProbe.durability, 'ephemeral', '/tmp path on tmpfs must classify as ephemeral');

    const rootExt4Mounts: MountEntry[] = [
      { device: 'overlay', mountPoint: '/', fsType: 'overlay', options: ['rw'] },
    ];
    const overlayProbe = probeDirectoryDurability('Overlay Path', path.join(rootTmp), {
      mounts: rootExt4Mounts,
    });
    assert.equal(overlayProbe.durability, 'ephemeral', 'overlay mount must classify as ephemeral');

    // Non-tmp path on root ext4 (not a dedicated persistent volume mount) -> unverified_mount
    const mockRootMount: MountEntry[] = [
      { device: '/dev/sda1', mountPoint: '/', fsType: 'ext4', options: ['rw'] },
    ];
    const unverifiedProbe = probeDirectoryDurability('Root Ext4', process.cwd(), {
      mounts: mockRootMount,
      skipWriteProbe: true,
    });
    assert.equal(unverifiedProbe.durability, 'unverified_mount', 'root / mount must be unverified_mount, not verified_persistent_mount');

    // Dedicated non-root ext4 rw mount -> verified_persistent_mount
    const dedicatedMount: MountEntry[] = [
      { device: '/dev/sda1', mountPoint: '/', fsType: 'ext4', options: ['rw'] },
      { device: '/dev/sdb1', mountPoint: process.cwd(), fsType: 'ext4', options: ['rw'] },
    ];
    const verifiedProbe = probeDirectoryDurability('Dedicated Mount', process.cwd(), {
      mounts: dedicatedMount,
      skipWriteProbe: true,
    });
    assert.equal(verifiedProbe.durability, 'verified_persistent_mount');

    // Read-only mount -> read_only
    const roMount: MountEntry[] = [
      { device: '/dev/sdb1', mountPoint: process.cwd(), fsType: 'ext4', options: ['ro'] },
    ];
    const roProbe = probeDirectoryDurability('RO Mount', process.cwd(), {
      mounts: roMount,
      skipWriteProbe: true,
    });
    assert.equal(roProbe.durability, 'read_only');

    // Missing attachment & backup dirs -> overallStatus error
    const allDur = checkAllStorageDurability({
      dbDataDir: missingDbDir,
      attachmentsDir: missingAttDir,
      backupDir: missingBackupDir,
      isProduction: true,
    });
    assert.equal(allDur.database?.durability, 'missing');
    assert.equal(allDur.attachments.durability, 'missing');
    assert.equal(allDur.localBackups.durability, 'missing');
    assert.equal(allDur.overallStatus, 'error');
    console.log('✓ Priority C: Storage durability classes & DB layout safeguards passed');

    // ── Priority E: Single-instance lock fail-closed recovery & heartbeat loss ──
    const lock = acquireDatabaseInstanceLock(lockDir, { heartbeatIntervalMs: 60_000 });
    assert.equal(fs.existsSync(lock.lockPath), true);
    assert.equal(fs.statSync(lock.lockPath).mode & 0o777, 0o600);
    assert.equal(getActiveInstanceLockStatus(lockDir).heartbeatHealthy, true);
    assert.equal(getActiveInstanceLockStatus(lockDir).ownershipLost, false);

    // Real second OS process blocked
    let secondProcBlocked = false;
    try {
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '-e',
          `import { acquireDatabaseInstanceLock } from './src/server/lib/instanceLock.ts'; acquireDatabaseInstanceLock(${JSON.stringify(lockDir)});`,
        ],
        { cwd: process.cwd(), stdio: 'pipe' }
      );
    } catch (err: any) {
      const out = String(err?.stderr || '') + String(err?.stdout || '');
      secondProcBlocked = out.includes('DB_INSTANCE_LOCKED') || out.includes('same_host_active') || out.includes('already locked');
    }
    assert.equal(secondProcBlocked, true, 'real second OS process must be rejected');

    // Simulate lockfile hijacked while active -> heartbeat must detect ownershipLost loudly
    const origError = console.error;
    const lockErrors: string[] = [];
    console.error = (...args: unknown[]) => {
      lockErrors.push(args.map(String).join(' '));
    };
    try {
      fs.writeFileSync(
        lock.lockPath,
        JSON.stringify({
          instanceId: 'hijacked-by-other',
          pid: 12345,
          hostname: 'rogue-host',
          startedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
        })
      );
      lock.tickHeartbeat();
    } finally {
      console.error = origError;
    }
    const degradedStatus = lock.getStatus();
    assert.equal(degradedStatus.ownershipLost, true, 'heartbeat must detect hijacked lock ownership');
    assert.equal(degradedStatus.heartbeatHealthy, false);
    assert.ok(degradedStatus.consecutiveHeartbeatFailures >= 1);
    assert.ok(lockErrors.some(e => e.includes('ownership lost')), 'must log loudly on lost ownership');

    // Release must NOT unlink another instance's lockfile
    lock.release();
    assert.equal(fs.existsSync(lock.lockPath), true, 'release must not delete a lock owned by another instanceId');
    fs.unlinkSync(lock.lockPath);

    // Dead same-host PID -> atomic reclaim
    fs.writeFileSync(
      path.join(lockDir, INSTANCE_LOCK_FILE),
      JSON.stringify({
        instanceId: 'dead-local',
        pid: 999999,
        hostname: os.hostname(),
        startedAt: new Date(Date.now() - 10_000).toISOString(),
        heartbeatAt: new Date(Date.now() - 10_000).toISOString(),
      })
    );
    const reclaimed = acquireDatabaseInstanceLock(lockDir);
    assert.notEqual(reclaimed.metadata.instanceId, 'dead-local');
    reclaimed.release();
    assert.equal(fs.existsSync(reclaimed.lockPath), false, 'graceful release removes own lockfile');

    // Foreign host active heartbeat -> BLOCKED (foreign_host_active)
    fs.writeFileSync(
      path.join(lockDir, INSTANCE_LOCK_FILE),
      JSON.stringify({
        instanceId: 'foreign-active',
        pid: 50,
        hostname: 'remote-node-a.internal',
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      })
    );
    let foreignActiveReason = '';
    try {
      acquireDatabaseInstanceLock(lockDir);
    } catch (err: any) {
      assert.ok(err instanceof DatabaseInstanceLockedError);
      foreignActiveReason = err.reason;
    }
    assert.equal(foreignActiveReason, 'foreign_host_active');

    // Foreign host EXPIRED heartbeat -> STILL BLOCKED (fail closed: foreign_host_stale)
    fs.writeFileSync(
      path.join(lockDir, INSTANCE_LOCK_FILE),
      JSON.stringify({
        instanceId: 'foreign-stale',
        pid: 51,
        hostname: 'remote-node-b.internal',
        startedAt: new Date(Date.now() - 600_000).toISOString(),
        heartbeatAt: new Date(Date.now() - 600_000).toISOString(),
      })
    );
    let foreignStaleReason = '';
    try {
      acquireDatabaseInstanceLock(lockDir, { staleLockMs: 1_000 });
    } catch (err: any) {
      assert.ok(err instanceof DatabaseInstanceLockedError);
      foreignStaleReason = err.reason;
    }
    assert.equal(foreignStaleReason, 'foreign_host_stale', 'expired foreign-host lock must NEVER auto-steal');

    // Corrupt lock metadata -> BLOCKED (fail closed: corrupt_metadata)
    fs.writeFileSync(path.join(lockDir, INSTANCE_LOCK_FILE), '{truncated-corrupt-json', 'utf8');
    let corruptReason = '';
    try {
      acquireDatabaseInstanceLock(lockDir);
    } catch (err: any) {
      assert.ok(err instanceof DatabaseInstanceLockedError);
      corruptReason = err.reason;
    }
    assert.equal(corruptReason, 'corrupt_metadata', 'corrupt lock file must fail closed');
    fs.unlinkSync(path.join(lockDir, INSTANCE_LOCK_FILE));
    console.log('✓ Priority E: Single-instance lock fail-closed recovery & heartbeat detection passed');

    // ── Priority D: Backup state durability & corruption recovery ──
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const written = writeBackupState(stateDir, {
      scheduleEnabled: true,
      intervalHours: 12,
      retentionCount: 7,
      lastSuccessAt: '2026-12-01T00:00:00.000Z',
      lastSuccessFileName: 'pms-backup-old.tar',
      lastVerificationOk: true,
    });
    assert.equal(written.intervalHours, 12);
    const statePath = path.join(stateDir, '.backup-state.json');
    assert.equal(fs.statSync(statePath).mode & 0o777, 0o600, 'state file must be mode 0600');
    const leftoverTmp = fs.readdirSync(stateDir).filter(f => f.includes('.tmp.'));
    assert.equal(leftoverTmp.length, 0, 'atomic state write must leave no .tmp files');

    // Backward-compat loading of legacy state file missing new fields
    fs.writeFileSync(
      statePath,
      JSON.stringify({ scheduleEnabled: true, intervalHours: 24, retentionCount: 5 }),
      'utf8'
    );
    const legacyLoaded = readBackupState(stateDir);
    assert.equal(legacyLoaded.scheduleEnabled, true);
    assert.equal(legacyLoaded.stateCorrupted, false);
    assert.equal(legacyLoaded.consecutiveFailures, 0);

    // Corrupt/truncated JSON -> preserved to .corrupt.*.bak, stateCorrupted=true, lastSuccessAt=null, scheduleEnabled intact
    const origErr2 = console.error;
    console.error = () => {};
    let corruptLoaded;
    try {
      fs.writeFileSync(statePath, '{"scheduleEnabled":true,"lastSuccessAt":', 'utf8');
      corruptLoaded = readBackupState(stateDir);
    } finally {
      console.error = origErr2;
    }
    assert.equal(corruptLoaded.stateCorrupted, true);
    assert.equal(corruptLoaded.lastSuccessAt, null, 'corrupt state must never be treated as having a valid backup');
    assert.equal(corruptLoaded.lastVerificationOk, null);
    assert.ok(corruptLoaded.stateCorruptionReason);
    const corruptCopies = fs.readdirSync(stateDir).filter(f => f.startsWith('.backup-state.json.corrupt.') && f.endsWith('.bak'));
    assert.equal(corruptCopies.length, 1, 'corrupt state file must be preserved exactly once');
    const secondCorruptRead = readBackupState(stateDir);
    assert.equal(secondCorruptRead.stateCorrupted, true);
    const corruptCopiesAfter = fs.readdirSync(stateDir).filter(f => f.startsWith('.backup-state.json.corrupt.') && f.endsWith('.bak'));
    assert.equal(corruptCopiesAfter.length, 1, 'repeated reads must not duplicate .corrupt.*.bak files');

    // Write undefined patch must not wipe existing valid fields
    writeBackupState(stateDir, { scheduleEnabled: true, intervalHours: 8, lastSuccessAt: '2026-12-10T00:00:00.000Z' });
    const afterUndefined = writeBackupState(stateDir, { lastSuccessAt: undefined });
    assert.equal(afterUndefined.lastSuccessAt, '2026-12-10T00:00:00.000Z', 'undefined patch keys must not wipe valid fields');
    console.log('✓ Priority D: Backup state atomicity, legacy compat & corruption recovery passed');

    // ── Boot real disk-backed server for Priorities A, B, F & Full Acceptance Restore ──
    srv = await startDiskServer({ dbDataDir: origDbDir, attachmentsDir: origAttDir, seedDemo: true });
    const admin = await loginAdmin(srv.baseUrl);
    const authStatus = await admin.client.request('GET', '/api/auth/status');
    const companyId = Number(authStatus.json.activeCompany.id);

    // Confirm /api/admin/health reports degraded (503) before first backup with honest alerts & active lock
    const initHealth = await admin.client.request('GET', '/api/admin/health');
    assert.equal(initHealth.status, 503, `expected 503 before first backup, got ${initHealth.status}: ${initHealth.text}`);
    assert.ok(Array.isArray(initHealth.json.alerts));
    assert.ok(
      initHealth.json.alerts.some((a: any) => a.code === 'LOCAL_BACKUP_UNHEALTHY'),
      'health must surface LOCAL_BACKUP_UNHEALTHY alert before first backup'
    );
    assert.ok(
      initHealth.json.alerts.some((a: any) => a.code === 'REMOTE_REPLICATION_UNCONFIGURED'),
      'health must surface REMOTE_REPLICATION_UNCONFIGURED alert'
    );
    const initCheckMap = new Map<string, any>(
      (initHealth.json.checks as Array<any>).map(c => [c.name, c])
    );
    assert.equal(initCheckMap.get('database_lock')?.status, 'ok');
    assert.ok(initCheckMap.get('storage_durability'));

    // ── Priority A: Snapshot consistency with concurrent uploads, versioned replacement & deletion ──
    const basePdf = makePdf('phase4-1-primary-doc');
    const basePdfSha = sha256(basePdf);

    // Upload primary customer PDF (also kept for final restore check)
    const primaryUp = await fetch(
      `${srv.baseUrl}/api/uploads?fileName=primary-contract.pdf&contentType=application%2Fpdf&entityType=customer&entityId=1`,
      {
        method: 'POST',
        headers: { Cookie: admin.client.cookie, 'X-CSRF-Token': admin.csrfToken!, 'Content-Type': 'application/pdf' },
        body: new Uint8Array(basePdf),
      }
    );
    assert.equal(primaryUp.status, 201);
    const primaryAttId = Number((await primaryUp.json()).attachment.attachmentId);

    // Seed an attachment we'll delete concurrently and one we'll supersede
    const delSeedRes = await fetch(
      `${srv.baseUrl}/api/uploads?fileName=to-delete.pdf&contentType=application%2Fpdf&entityType=customer&entityId=1`,
      {
        method: 'POST',
        headers: { Cookie: admin.client.cookie, 'X-CSRF-Token': admin.csrfToken!, 'Content-Type': 'application/pdf' },
        body: new Uint8Array(makePdf('delete-me')),
      }
    );
    assert.equal(delSeedRes.status, 201);
    const delAttId = Number((await delSeedRes.json()).attachment.attachmentId);

    const v1Res = await admin.client.request('POST', '/api/attachments', {
      headers: { 'X-CSRF-Token': admin.csrfToken! },
      body: {
        fileName: 'spec-v1.pdf',
        contentType: 'application/pdf',
        entityType: 'customer',
        entityId: 1,
        contentBase64: makePdf('spec-v1').toString('base64'),
      },
    });
    assert.equal(v1Res.status, 201);
    const v1AttId = Number(v1Res.json.attachment.attachmentId);

    // Drop a synthetic in-flight upload temp file to ensure archiveAttachmentsSnapshot skips it
    const compAttDir = path.join(origAttDir, `company_${companyId}`);
    fs.mkdirSync(compAttDir, { recursive: true });
    const fakeTmpFile = path.join(compAttDir, `company_${companyId}_inflight.tmp.${process.pid}.deadbeef`);
    fs.writeFileSync(fakeTmpFile, 'partial-inflight-bytes');

    // Run concurrent: full backup + upload + versioned replacement + deletion + DB metadata update
    const [bkpOutcome, concUploadRes, concReplaceRes, concDeleteRes] = await Promise.all([
      createDatabaseBackup(srv.db, backupDir, 3, undefined, {
        scope: 'full',
        attachmentsDir: origAttDir,
        skipPrune: true,
      }),
      fetch(
        `${srv.baseUrl}/api/uploads?fileName=concurrent-new.pdf&contentType=application%2Fpdf&entityType=customer&entityId=1`,
        {
          method: 'POST',
          headers: { Cookie: admin.client.cookie, 'X-CSRF-Token': admin.csrfToken!, 'Content-Type': 'application/pdf' },
          body: new Uint8Array(makePdf('concurrent-upload')),
        }
      ),
      admin.client.request('POST', '/api/attachments', {
        headers: { 'X-CSRF-Token': admin.csrfToken! },
        body: {
          fileName: 'spec-v2.pdf',
          contentType: 'application/pdf',
          entityType: 'customer',
          entityId: 1,
          supersedesAttachmentId: v1AttId,
          contentBase64: makePdf('spec-v2').toString('base64'),
        },
      }),
      admin.client.request('DELETE', `/api/attachments/${delAttId}`, {
        headers: { 'X-CSRF-Token': admin.csrfToken! },
      }),
    ]);

    assert.equal(concUploadRes.status, 201);
    assert.equal(concReplaceRes.status, 201);
    assert.equal(concDeleteRes.status, 200);
    fs.unlinkSync(fakeTmpFile);

    // Concurrent snapshot MUST be internally consistent (every DB stored_file present in snapshot!)
    const concVerify = verifyBackupIntegrity(backupDir, bkpOutcome.fileName);
    assert.equal(concVerify.ok, true, `concurrent backup verification failed: ${concVerify.errors.join('; ')}`);
    const concManifest = readBackupManifest(backupDir, bkpOutcome.fileName);
    assert.ok(concManifest?.attachmentsInventory?.files);
    assert.equal(
      concManifest!.attachmentsInventory!.files!.some(f => f.storageKey.includes('.tmp.')),
      false,
      'snapshot must skip in-flight .tmp.* upload files'
    );
    const concRestoreCheck = await testRestoreBackupToIsolatedDb(backupDir, bkpOutcome.fileName);
    assert.equal(concRestoreCheck.ok, true, `isolated restore check failed: ${concRestoreCheck.errors.join('; ')}`);
    assert.equal(concRestoreCheck.missingAttachmentCount, 0);
    assert.equal(concRestoreCheck.checks.attachmentsVerified, true);

    // Tenant-scoped backup consistency check (reuses same exclusive barrier without deadlock)
    const tenantBkp = await createDatabaseBackup(srv.db, backupDir, 3, companyId, {
      scope: 'tenant',
      attachmentsDir: origAttDir,
    });
    assert.equal(verifyBackupIntegrity(backupDir, tenantBkp.fileName, companyId).ok, true);
    assert.equal(readBackupState(backupDir).lastSuccessFileName, tenantBkp.fileName);

    // Failure injection: corrupt a DB-referenced attachment on disk -> backup must FAIL cleanly,
    // leave zero partial .files/.stage.* dirs, and NOT prune the prior valid full backup!
    const poisonRow = await srv.db.withSystemDb(async tx => {
      const r = await tx.query<{ storage_key: string; company_id: string }>(
        `SELECT company_id::text, storage_key FROM stored_files WHERE storage_kind = 'local' ORDER BY id DESC LIMIT 1`
      );
      return r.rows[0];
    });
    const poisonPath = path.join(origAttDir, `company_${poisonRow.company_id}`, path.basename(poisonRow.storage_key));
    const poisonOrigBytes = fs.readFileSync(poisonPath);
    fs.writeFileSync(poisonPath, Buffer.from('CORRUPTED-DISK-BYTES'));

    let midSnapFailed = false;
    const prevGoodCount = listBackups(backupDir).filter(f => f.endsWith('.tar')).length;
    try {
      await createDatabaseBackup(srv.db, backupDir, 3, undefined, {
        scope: 'full',
        attachmentsDir: origAttDir,
        skipPrune: true,
      });
    } catch (err: any) {
      midSnapFailed = /checksum mismatch|consistency check failed/i.test(String(err?.message || ''));
    } finally {
      fs.writeFileSync(poisonPath, poisonOrigBytes);
    }
    assert.equal(midSnapFailed, true, 'corrupted DB-referenced attachment must abort backup');
    const attSnapDir = path.join(backupDir, 'attachments');
    const leftoverStages = fs.existsSync(attSnapDir)
      ? fs.readdirSync(attSnapDir).filter(f => f.includes('.stage.'))
      : [];
    assert.equal(leftoverStages.length, 0, 'failed backup must leave zero .stage.* directories');
    assert.equal(
      listBackups(backupDir).filter(f => f.endsWith('.tar')).length,
      prevGoodCount,
      'failed backup must not delete prior valid archive'
    );

    // Post-failure clean full backup succeeds (and contains the uploaded primary PDF)
    const cleanFullBkp = await createDatabaseBackup(srv.db, backupDir, 3, undefined, {
      scope: 'full',
      attachmentsDir: origAttDir,
    });
    assert.equal(verifyBackupIntegrity(backupDir, cleanFullBkp.fileName).ok, true);
    console.log('✓ Priority A: Snapshot consistency (concurrent ops, replacement, deletion, fault injection & cleanup) passed');

    // ── Priority B: Real startScheduler() timers, lease renewal, expiry recovery, backoff & no-prune on bad verify ──
    const origBackupDirEnv = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = schedDir;
    fs.mkdirSync(schedDir, { recursive: true, mode: 0o700 });
    // Pre-seed corrupt state file to prove next scheduled run clears stateCorrupted!
    fs.writeFileSync(path.join(schedDir, '.backup-state.json'), '{broken', 'utf8');

    const schedHandle = startScheduler(srv.db, 60_000, {
      backupDir: schedDir,
      backupStartupDelayMs: 120,
      backupCheckIntervalMs: 60_000,
      backupLeaseTtlMs: 1_500,
      backupEnabled: true,
      backupIntervalHours: 24,
      backupOwnerId: 'phase4-1-test-owner',
    });

    try {
      const ranByTimer = await waitFor(() => {
        const st = readBackupState(schedDir);
        return Boolean(st.lastSuccessAt && st.lastVerificationOk === true && !st.stateCorrupted);
      }, 10_000, 100);
      assert.equal(ranByTimer, true, 'real startScheduler() startup timer must execute and verify backup + clear corrupt state');
      const afterTimerState = readBackupState(schedDir);
      assert.equal(afterTimerState.consecutiveFailures, 0);
      assert.equal(afterTimerState.stateCorrupted, false);

      // Duplicate tick skips (not_due)
      const dupTick = await schedHandle.runBackupNow({ force: false });
      assert.equal(dupTick.ran, false);
      assert.equal(dupTick.skippedReason, 'not_due');

      // Lease exclusion: inject ACTIVE foreign lease -> scheduled tick skips (in_progress)
      await srv.db.withSystemDb(tx =>
        tx.query(
          `INSERT INTO scheduler_leases (company_id, lease_owner, lease_expires_at, updated_at)
           VALUES ($1, 'other-active-worker', NOW() + INTERVAL '30 seconds', NOW())
           ON CONFLICT (company_id) DO UPDATE
              SET lease_owner = 'other-active-worker',
                  lease_expires_at = NOW() + INTERVAL '30 seconds',
                  updated_at = NOW()`,
          [companyId]
        )
      );
      const blockedByLease = await schedHandle.runBackupNow({ force: true });
      assert.equal(blockedByLease.ran, false);
      assert.equal(blockedByLease.skippedReason, 'in_progress');

      // Lease expiry recovery: expire the abandoned lease -> scheduled tick recovers & succeeds!
      await srv.db.withSystemDb(tx =>
        tx.query(
          `UPDATE scheduler_leases SET lease_expires_at = NOW() - INTERVAL '10 seconds' WHERE company_id = $1`,
          [companyId]
        )
      );
      const recoveredAfterLeaseExpiry = await schedHandle.runBackupNow({ force: true });
      assert.equal(recoveredAfterLeaseExpiry.ran, true);
      assert.equal(recoveredAfterLeaseExpiry.ok, true);
      assert.equal(recoveredAfterLeaseExpiry.verified, true);
    } finally {
      schedHandle.stop();
    }

    // Failure -> persistent failure state -> retry backoff -> recovery resets consecutiveFailures
    const poisonRow2 = await srv.db.withSystemDb(async tx => {
      const r = await tx.query<{ storage_key: string; company_id: string }>(
        `SELECT company_id::text, storage_key FROM stored_files WHERE storage_kind = 'local' ORDER BY id DESC LIMIT 1`
      );
      return r.rows[0];
    });
    const poisonPath2 = path.join(origAttDir, `company_${poisonRow2.company_id}`, path.basename(poisonRow2.storage_key));
    const poisonOrig2 = fs.readFileSync(poisonPath2);
    fs.writeFileSync(poisonPath2, Buffer.from('FAIL-SCHEDULER-BACKUP'));
    let failTick;
    try {
      failTick = await runScheduledBackupTick(srv.db, {
        backupDir: schedDir,
        attachmentsDir: origAttDir,
        enabled: true,
        intervalHours: 24,
        force: true,
        auditCompanyId: companyId,
      });
    } finally {
      fs.writeFileSync(poisonPath2, poisonOrig2);
    }
    assert.equal(failTick.ran, true);
    assert.equal(failTick.ok, false);
    const failedState = readBackupState(schedDir);
    assert.equal(failedState.consecutiveFailures, 1);
    assert.ok(failedState.lastFailureReason);

    const backoffTick = await runScheduledBackupTick(srv.db, {
      backupDir: schedDir,
      attachmentsDir: origAttDir,
      enabled: true,
      intervalHours: 24,
      force: false,
      auditCompanyId: companyId,
    });
    assert.equal(backoffTick.ran, false);
    assert.equal(backoffTick.skippedReason, 'backoff');

    // Recovery after root cause fixed resets consecutiveFailures to 0
    const retryOk = await runScheduledBackupTick(srv.db, {
      backupDir: schedDir,
      attachmentsDir: origAttDir,
      enabled: true,
      intervalHours: 24,
      force: true,
      auditCompanyId: companyId,
    });
    assert.equal(retryOk.ok, true);
    assert.equal(retryOk.verified, true);
    assert.equal(readBackupState(schedDir).consecutiveFailures, 0);

    // Concurrent manual + scheduled backup overlap rejected safely
    const origBackup = createDatabaseBackup(srv.db, schedDir, 5, undefined, { scope: 'full', attachmentsDir: origAttDir });
    const overlapTick = await runScheduledBackupTick(srv.db, {
      backupDir: schedDir,
      attachmentsDir: origAttDir,
      enabled: true,
      force: true,
    });
    await origBackup;
    assert.equal(overlapTick.ran, false);
    assert.equal(overlapTick.skippedReason, 'in_progress');
    process.env.BACKUP_DIR = origBackupDirEnv;
    console.log('✓ Priority B: Real startScheduler() timer, lease expiry recovery, failure backoff & overlap guard passed');

    // ── Priority F: Off-site replication hardening (simulated separate-directory vault) ──
    const uncfg = await replicateBackupIfConfigured(backupDir, cleanFullBkp, {
      adapter: new UnconfiguredRemoteAdapter(),
    });
    assert.equal(uncfg.status, 'unconfigured');

    const vault = new FilesystemVaultRemoteAdapter(remoteDir);
    // Plaintext upload rejected outright
    const plaintextReject = await vault.uploadAndVerify({
      fileName: cleanFullBkp.fileName,
      encryptedBuffer: Buffer.from('RAW-PLAINTEXT-TAR'),
      encryptedSha256: sha256(Buffer.from('RAW-PLAINTEXT-TAR')),
      plaintextSha256: sha256(Buffer.from('RAW-PLAINTEXT-TAR')),
      metadata: {
        scope: 'full',
        format: 'pglite-tar',
        createdAt: cleanFullBkp.createdAt,
        schemaMigrationVersion: cleanFullBkp.schemaMigrationVersion,
        attachmentsFileCount: cleanFullBkp.attachmentsInventory?.fileCount ?? 0,
      },
    });
    assert.equal(plaintextReject.ok, false, 'remote adapter must refuse unencrypted plaintext payload');
    assert.equal(isValidEncryptedEnvelope(Buffer.from('RAW-PLAINTEXT-TAR')), false);

    // Reusing AUTH_SESSION_SECRET or TOTP_ENC_KEY rejected
    const sharedSecret = crypto.randomBytes(32).toString('hex');
    process.env.AUTH_SESSION_SECRET = sharedSecret;
    const reuseReject = await replicateBackupIfConfigured(backupDir, cleanFullBkp, {
      adapter: vault,
      encryptionKey: sharedSecret,
    });
    assert.equal(reuseReject.status, 'failed');
    assert.match(String(reuseReject.error || ''), /independent/i);
    delete process.env.AUTH_SESSION_SECRET;

    // Independent AES-256-GCM key succeeds with staged atomic write + sidecar meta verification
    const independentKey = crypto.randomBytes(32).toString('hex');
    const repOk = await replicateBackupIfConfigured(backupDir, cleanFullBkp, {
      adapter: vault,
      encryptionKey: independentKey,
    });
    assert.equal(repOk.status, 'verified', `replication failed: ${repOk.error}`);
    assert.ok(repOk.remoteKey);
    const leftParts = fs.readdirSync(remoteDir).filter(f => f.includes('.part.'));
    assert.equal(leftParts.length, 0, 'remote staging must leave no .part.* files');
    assert.equal((await vault.verifyRemoteObject(repOk.remoteKey!)).ok, true);

    // Failed second upload (e.g. corrupt envelope) must preserve prior valid remote object!
    const priorRemoteBytes = await vault.download(repOk.remoteKey!);
    assert.ok(priorRemoteBytes);
    const badOverwrite = await vault.uploadAndVerify({
      fileName: cleanFullBkp.fileName,
      encryptedBuffer: Buffer.from('not-an-envelope'),
      encryptedSha256: sha256(Buffer.from('not-an-envelope')),
      plaintextSha256: sha256(Buffer.from('not-an-envelope')),
      metadata: {
        scope: 'full',
        format: 'pglite-tar',
        createdAt: cleanFullBkp.createdAt,
        schemaMigrationVersion: cleanFullBkp.schemaMigrationVersion,
        attachmentsFileCount: 0,
      },
    });
    assert.equal(badOverwrite.ok, false);
    assert.equal((await vault.download(repOk.remoteKey!))?.equals(priorRemoteBytes), true, 'prior valid remote object must be preserved');

    // Decrypt matches original local archive byte-for-byte
    const origTar = fs.readFileSync(cleanFullBkp.filePath);
    const decrypted = decryptBackupPayload(priorRemoteBytes, independentKey);
    assert.equal(decrypted.equals(origTar), true);

    // Tampered remote object caught by verifyRemoteObject
    const remoteFilePath = path.join(remoteDir, repOk.remoteKey!);
    fs.writeFileSync(remoteFilePath, Buffer.concat([priorRemoteBytes, Buffer.from('X')]));
    assert.equal((await vault.verifyRemoteObject(repOk.remoteKey!)).ok, false);

    // Verify independent encrypt/decrypt helper rejects wrong key
    const envObj = encryptBackupPayload(Buffer.from('secret-backup'), independentKey);
    assert.throws(() => decryptBackupPayload(envObj.envelopeBuffer, crypto.randomBytes(32).toString('hex')));
    console.log('✓ Priority F: Encrypted replication hardening (simulated separate-directory vault) passed');

    // ── End-to-end acceptance restore -> PDF SHA-256 -> write -> restart -> accounting/FIFO/audit integrity ──
    await srv.close();
    srv = null;

    const dirRestore = await restoreBackupToIsolatedDirectory(backupDir, cleanFullBkp.fileName, restoredDbDir, restoredAttDir);
    assert.equal(dirRestore.ok, true);
    process.env.PMS_ATTACHMENTS_DIR = restoredAttDir;
    restoredSrv = await startDiskServer({ dbDataDir: restoredDbDir, attachmentsDir: restoredAttDir, seedDemo: false });

    const rAdmin = await loginAdmin(restoredSrv.baseUrl);
    const dlPdf = await fetch(`${restoredSrv.baseUrl}/api/attachments/${primaryAttId}/preview`, {
      headers: { Cookie: rAdmin.client.cookie },
    });
    assert.equal(dlPdf.status, 200);
    assert.equal(sha256(Buffer.from(await dlPdf.arrayBuffer())), basePdfSha, 'restored PDF bytes must match SHA-256');

    const newCust = await rAdmin.client.request('POST', '/api/customers', {
      headers: { 'X-CSRF-Token': rAdmin.csrfToken!, 'idempotency-key': `p41-cust-${Date.now()}` },
      body: { name: 'Phase 4.1 Post-Restore Customer', email: 'p41@example.test' },
    });
    assert.equal(newCust.status, 201);
    const newCustId = Number(newCust.json.customer.id);

    // Second shutdown + restart proves disk persistence of post-restore write
    await restoredSrv.close();
    restoredSrv = null;
    restartedSrv = await startDiskServer({ dbDataDir: restoredDbDir, attachmentsDir: restoredAttDir, seedDemo: false });

    const reAdmin = await loginAdmin(restartedSrv.baseUrl);
    const custs = await reAdmin.client.request('GET', '/api/customers');
    assert.equal(custs.status, 200);
    assert.ok((custs.json.customers as Array<{ id: number }>).some(c => Number(c.id) === newCustId));

    // Verify trial balance, FIFO non-negative lots, and audit hash chain integrity
    const integrity = await restartedSrv.db.withCompanyDb(companyId, async tx => {
      const tb = await tx.query<{ diff: string }>(
        `SELECT (COALESCE(SUM(debit),0) - COALESCE(SUM(credit),0))::NUMERIC(19,4)::text AS diff FROM journal_lines`
      );
      const negLots = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM inventory_lots WHERE quantity_on_hand < 0`
      );
      const audit = await verifyAuditChain(tx, companyId);
      return {
        trialBalanceDiff: tb.rows[0].diff,
        fifoNegativeLotCount: Number(negLots.rows[0].cnt),
        auditOk: audit.ok,
      };
    });
    assert.equal(integrity.trialBalanceDiff, '0.0000', `trial balance drift: ${integrity.trialBalanceDiff}`);
    assert.equal(integrity.fifoNegativeLotCount, 0);
    assert.equal(integrity.auditOk, true);
    console.log('✓ Full acceptance restore, PDF SHA-256, post-restore write, restart persistence & integrity checks passed');

    console.log('\n✅ ALL Phase 4.1 operational acceptance tests PASSED.');
  } finally {
    if (srv) await srv.close().catch(() => undefined);
    if (restoredSrv) await restoredSrv.close().catch(() => undefined);
    if (restartedSrv) await restartedSrv.close().catch(() => undefined);
    for (const [k, v] of prevEnv.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('❌ Phase 4.1 acceptance test failed:', err);
  process.exit(1);
});
