/**
 * Phase 4 — Backup Automation, Single-Instance Protection, Storage Safeguards,
 * Multi-Company Monitoring, Encrypted Remote Replication & Branch-Aware Attachments.
 *
 * Environment scope:
 * - Strictly isolated temporary disk-backed PGlite dirs, local attachment vaults,
 *   local backup dir, and separate simulated vault dir (NOT cloud object storage).
 * - Uses real child Node.js process to verify cross-process lock exclusion.
 * - Does NOT touch workspace `.data/` and does NOT depend on Supabase or INV-PEP-1001.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig, validateProductionConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import {
  acquireDatabaseInstanceLock,
  DatabaseInstanceLockedError,
  INSTANCE_LOCK_FILE,
} from '../../src/server/lib/instanceLock.ts';
import {
  decryptBackupPayload,
  FilesystemVaultRemoteAdapter,
  UnconfiguredRemoteAdapter,
} from '../../src/server/services/backupReplication.ts';
import {
  createDatabaseBackup,
  getBackupStatus,
  readBackupState,
  replicateBackupIfConfigured,
  restoreBackupToIsolatedDirectory,
  runScheduledBackupTick,
  verifyBackupIntegrity,
  writeBackupState,
} from '../../src/server/services/backupService.ts';
import { createCookieClient, loginAdmin } from '../helpers/testServer.ts';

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

async function main() {
  const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prime-phase4-'));
  const origDbDir = path.join(rootTmp, 'orig-db');
  const origAttDir = path.join(rootTmp, 'orig-att');
  const backupDir = path.join(rootTmp, 'backups');
  const schedBackupDir = path.join(rootTmp, 'sched-backups');
  const remoteDir = path.join(rootTmp, 'remote-vault');
  const restoredDbDir = path.join(rootTmp, 'restored-db');
  const restoredAttDir = path.join(rootTmp, 'restored-att');
  const lockTestDir = path.join(rootTmp, 'lock-test');
  const missingDbDir = path.join(rootTmp, 'missing-db');

  const prevEnv = {
    BACKUP_DIR: process.env.BACKUP_DIR,
    PMS_BACKUP_DIR: process.env.PMS_BACKUP_DIR,
    PMS_ATTACHMENTS_DIR: process.env.PMS_ATTACHMENTS_DIR,
    PMS_CSRF: process.env.PMS_CSRF,
    PMS_REQUIRE_EXISTING_DB: process.env.PMS_REQUIRE_EXISTING_DB,
    BACKUP_REMOTE_DIR: process.env.BACKUP_REMOTE_DIR,
    BACKUP_ENCRYPTION_KEY: process.env.BACKUP_ENCRYPTION_KEY,
  };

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
    // ── 1. Persistent storage & deployment safeguards ──
    const baseCfg = {
      ...loadServerConfig(),
      isProduction: true,
      nodeEnv: 'production',
      databaseUrl: '',
      supabaseUrl: '',
      supabaseSecretKey: '',
      supabaseStorageBucket: null,
      appUrl: 'https://erp.example.com',
      dbDataDir: '/var/lib/prime-erp/db',
      attachmentsDir: '/var/lib/prime-erp/attachments',
    };
    const strongKey = crypto.randomBytes(32).toString('hex');
    const badDbInDist = validateProductionConfig(
      { ...baseCfg, dbDataDir: path.resolve(process.cwd(), 'dist', 'pg') },
      { BACKUP_DIR: '/var/lib/prime-erp/backups' }
    );
    assert.equal(badDbInDist.ok, false, 'PMS_PG_DATA_DIR inside dist/ must fail fast');

    const badAttInTmp = validateProductionConfig(
      { ...baseCfg, attachmentsDir: '/tmp/attachments' },
      { BACKUP_DIR: '/var/lib/prime-erp/backups' }
    );
    assert.equal(badAttInTmp.ok, false, 'PMS_ATTACHMENTS_DIR inside /tmp must fail fast');

    const badBackupInPublic = validateProductionConfig(baseCfg, {
      BACKUP_DIR: path.resolve(process.cwd(), 'public', 'backups'),
    });
    assert.equal(badBackupInPublic.ok, false, 'BACKUP_DIR inside public/ must fail fast');

    const remoteMissingKey = validateProductionConfig(baseCfg, {
      BACKUP_DIR: '/var/lib/prime-erp/backups',
      BACKUP_REMOTE_DIR: '/mnt/backup-vault',
    });
    assert.equal(remoteMissingKey.ok, false, 'BACKUP_REMOTE_DIR without BACKUP_ENCRYPTION_KEY must fail fast');

    const remoteReusesSession = validateProductionConfig(baseCfg, {
      AUTH_SESSION_SECRET: strongKey,
      BACKUP_DIR: '/var/lib/prime-erp/backups',
      BACKUP_REMOTE_DIR: '/mnt/backup-vault',
      BACKUP_ENCRYPTION_KEY: strongKey,
    });
    assert.equal(remoteReusesSession.ok, false, 'BACKUP_ENCRYPTION_KEY must not reuse AUTH_SESSION_SECRET');

    const goodEmbedded = validateProductionConfig(baseCfg, {
      AUTH_SESSION_SECRET: strongKey,
      TOTP_ENC_KEY: crypto.randomBytes(32).toString('hex'),
      BACKUP_DIR: '/var/lib/prime-erp/backups',
      BACKUP_REMOTE_DIR: '/mnt/backup-vault',
      BACKUP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
      TRUST_PROXY: '1',
    });
    assert.equal(goodEmbedded.ok, true, `valid embedded prod config failed: ${goodEmbedded.errors.join('; ')}`);

    // Verify PMS_REQUIRE_EXISTING_DB=1 refuses creating an empty replacement DB
    process.env.PMS_REQUIRE_EXISTING_DB = '1';
    let missingDbRejected = false;
    try {
      await createServerDatabase(
        { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, databaseUrl: '', dbDataDir: missingDbDir, attachmentsDir: origAttDir },
        { inMemory: false, seedDemo: false }
      );
    } catch (err: any) {
      missingDbRejected = /missing or uninitialized/i.test(String(err?.message || ''));
    } finally {
      delete process.env.PMS_REQUIRE_EXISTING_DB;
    }
    assert.equal(missingDbRejected, true, 'PMS_REQUIRE_EXISTING_DB=1 must reject missing DB dir');
    assert.equal(fs.existsSync(missingDbDir), false, 'missing DB dir must not be created');
    console.log('✓ 1. Persistent storage & missing-volume deployment safeguards passed');

    // ── 2. Single-instance database lock (cross-process + stale + foreign host) ──
    const lock = acquireDatabaseInstanceLock(lockTestDir);
    assert.equal(fs.existsSync(lock.lockPath), true);
    // Real second Node.js child process attempting to lock the same directory MUST fail!
    let childRejected = false;
    try {
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '-e',
          `import { acquireDatabaseInstanceLock } from './src/server/lib/instanceLock.ts'; acquireDatabaseInstanceLock(${JSON.stringify(lockTestDir)});`,
        ],
        { cwd: process.cwd(), stdio: 'pipe' }
      );
    } catch (err: any) {
      const stderr = String(err?.stderr || '') + String(err?.stdout || '');
      childRejected = stderr.includes('DB_INSTANCE_LOCKED') || stderr.includes('already locked');
    }
    assert.equal(childRejected, true, 'second OS process must be blocked by instance lock');
    lock.release();
    assert.equal(fs.existsSync(lock.lockPath), false, 'lock file must be removed cleanly on release');

    // Dead PID on same host -> safe stale reclaim
    fs.writeFileSync(
      path.join(lockTestDir, INSTANCE_LOCK_FILE),
      JSON.stringify({
        instanceId: 'dead-instance',
        pid: 999999,
        hostname: os.hostname(),
        startedAt: new Date(Date.now() - 1000).toISOString(),
        heartbeatAt: new Date(Date.now() - 1000).toISOString(),
      }),
      'utf8'
    );
    const reclaimed = acquireDatabaseInstanceLock(lockTestDir);
    assert.notEqual(reclaimed.metadata.instanceId, 'dead-instance');
    reclaimed.release();

    // Foreign host with recent heartbeat -> MUST NOT steal lock!
    fs.writeFileSync(
      path.join(lockTestDir, INSTANCE_LOCK_FILE),
      JSON.stringify({
        instanceId: 'other-host-active',
        pid: 42,
        hostname: 'other-container-host.internal',
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      }),
      'utf8'
    );
    let foreignBlocked = false;
    try {
      acquireDatabaseInstanceLock(lockTestDir);
    } catch (err) {
      foreignBlocked = err instanceof DatabaseInstanceLockedError;
    }
    assert.equal(foreignBlocked, true, 'fresh foreign-host lock must not be stolen');
    fs.unlinkSync(path.join(lockTestDir, INSTANCE_LOCK_FILE));
    console.log('✓ 2. Single-instance DB lock (real child process, stale reclaim & foreign-host guard) passed');

    // ── 3. Boot disk-backed server & test first real backup via HTTP workflow ──
    srv = await startDiskServer({ dbDataDir: origDbDir, attachmentsDir: origAttDir, seedDemo: true });
    const admin = await loginAdmin(srv.baseUrl);
    const authStatus = await admin.client.request('GET', '/api/auth/status');
    const companyId = Number(authStatus.json.activeCompany.id);
    const pdfBytes = makePdf(`phase4-http-${Date.now()}`);
    const pdfSha = sha256(pdfBytes);

    // Upload a shared customer PDF
    const upRes = await fetch(
      `${srv.baseUrl}/api/uploads?fileName=shared-contract.pdf&contentType=application%2Fpdf&entityType=customer&entityId=1`,
      {
        method: 'POST',
        headers: {
          Cookie: admin.client.cookie,
          'X-CSRF-Token': admin.csrfToken!,
          'Content-Type': 'application/pdf',
        },
        body: new Uint8Array(pdfBytes),
      }
    );
    assert.equal(upRes.status, 201);
    const uploadedSharedAttId = Number((await upRes.json()).attachment.attachmentId);

    // Take first real full backup directly through backupService (since demo seeds 2 companies, HTTP /api/backup restricts full scope to single-company mode)
    const firstFullBackup = await createDatabaseBackup(srv.db, backupDir, 5, undefined, {
      scope: 'full',
      attachmentsDir: origAttDir,
    });
    const firstVerify = verifyBackupIntegrity(backupDir, firstFullBackup.fileName);
    assert.equal(firstVerify.ok, true);
    writeBackupState(backupDir, {
      lastVerificationAt: new Date().toISOString(),
      lastVerificationOk: true,
      lastVerificationError: null,
    });

    // Also test normal HTTP POST /api/backup (tenant-isolated in 2-company DB)
    const httpBackupRes = await admin.client.request('POST', '/api/backup', {
      headers: { 'X-CSRF-Token': admin.csrfToken! },
      body: { retention: 5 },
    });
    assert.equal(httpBackupRes.status, 201, `HTTP backup failed: ${httpBackupRes.text}`);
    assert.equal(httpBackupRes.json.verification.ok, true);
    assert.equal(httpBackupRes.json.offsite.status, 'unconfigured');

    // Verify GET /api/backups lists tenant backup & hides full-instance archive in multi-company mode
    const listRes = await admin.client.request('GET', '/api/backups');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.scopeMode, 'tenant_isolated');
    assert.ok(listRes.json.backups.includes(httpBackupRes.json.fileName));
    assert.equal(listRes.json.backups.includes(firstFullBackup.fileName), false, 'multi-company list must not expose full archive name');

    // Verify multi-company monitoring reports ok WITHOUT leaking full archive filename!
    const statusRes = await admin.client.request('GET', '/api/admin/backup/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.ok, true);
    assert.equal(statusRes.json.fullInstance.ok, true);
    assert.equal(statusRes.json.fullInstance.latestName, undefined, 'fullInstance.latestName must stay hidden in multi-company mode');
    assert.equal(statusRes.json.remote.status, 'unconfigured');
    assert.equal(statusRes.json.attachments.snapshotPresent, true);

    const healthRes = await admin.client.request('GET', '/api/admin/health');
    assert.equal(healthRes.status, 200, `expected /api/admin/health 200 with fresh backup: ${healthRes.text}`);
    const checkMap = new Map<string, { status: string; detail: string }>(
      (healthRes.json.checks as Array<{ name: string; status: string; detail: string }>).map(c => [c.name, { status: c.status, detail: c.detail }])
    );
    assert.equal(checkMap.get('backups')?.status, 'ok');
    assert.equal(checkMap.get('remote_backup')?.status, 'not_configured');
    assert.equal(checkMap.get('backups')?.detail.includes(firstFullBackup.fileName), false, 'health detail must not leak full archive name');
    console.log('✓ 3. First real backup, multi-company monitoring isolation & honest unconfigured remote status passed');

    // ── 4. Automated scheduled backup tick & duplicate/backoff prevention ──
    const sched1 = await runScheduledBackupTick(srv.db, {
      backupDir: schedBackupDir,
      attachmentsDir: origAttDir,
      enabled: true,
      intervalHours: 24,
      retention: 5,
      auditCompanyId: companyId,
    });
    assert.equal(sched1.ran, true);
    assert.equal(sched1.ok, true);
    assert.equal(sched1.verified, true);
    assert.equal(sched1.offsiteStatus, 'unconfigured');

    // Second immediate tick MUST skip (not_due -> zero duplicate backups!)
    const sched2 = await runScheduledBackupTick(srv.db, {
      backupDir: schedBackupDir,
      attachmentsDir: origAttDir,
      enabled: true,
      intervalHours: 24,
      auditCompanyId: companyId,
    });
    assert.equal(sched2.ran, false);
    assert.equal(sched2.skippedReason, 'not_due');

    // Failure backoff prevents retry storm
    writeBackupState(schedBackupDir, {
      lastSuccessAt: null,
      lastFailureAt: new Date().toISOString(),
      consecutiveFailures: 2,
    });
    const schedBackoff = await runScheduledBackupTick(srv.db, {
      backupDir: schedBackupDir,
      attachmentsDir: origAttDir,
      enabled: true,
      intervalHours: 24,
      auditCompanyId: companyId,
    });
    assert.equal(schedBackoff.ran, false);
    assert.equal(schedBackoff.skippedReason, 'backoff');
    console.log('✓ 4. Automated daily backup schedule, duplicate prevention & retry backoff passed');

    // ── 5. Encrypted off-site replication interface (simulated separate-directory vault) ──
    const uncfgRep = await replicateBackupIfConfigured(backupDir, firstFullBackup, {
      adapter: new UnconfiguredRemoteAdapter(),
    });
    assert.equal(uncfgRep.status, 'unconfigured');

    const backupEncKey = crypto.randomBytes(32).toString('hex');
    const vaultAdapter = new FilesystemVaultRemoteAdapter(remoteDir);
    const repOk = await replicateBackupIfConfigured(backupDir, firstFullBackup, {
      adapter: vaultAdapter,
      encryptionKey: backupEncKey,
    });
    assert.equal(repOk.status, 'verified', `simulated vault replication failed: ${repOk.error}`);
    assert.ok(repOk.remoteKey);

    const encBuf = await vaultAdapter.download(repOk.remoteKey!);
    assert.ok(encBuf);
    const origBuf = fs.readFileSync(firstFullBackup.filePath);
    assert.equal(encBuf.equals(origBuf), false, 'replicated payload must be encrypted, not plaintext');

    const decryptedBuf = decryptBackupPayload(encBuf, backupEncKey);
    assert.equal(decryptedBuf.equals(origBuf), true, 'decrypted envelope must match original archive byte-for-byte');

    let wrongKeyFailed = false;
    try {
      decryptBackupPayload(encBuf, crypto.randomBytes(32).toString('hex'));
    } catch {
      wrongKeyFailed = true;
    }
    assert.equal(wrongKeyFailed, true, 'wrong encryption key must fail decryption');

    // Failed replication must NOT delete local backup
    const failingAdapter = {
      provider: 'simulated-failing',
      configured: true,
      async uploadAndVerify() {
        return { ok: false, provider: 'simulated-failing', remoteKey: null, verifiedSha256: null, error: 'Simulated network timeout' };
      },
    };
    const repFail = await replicateBackupIfConfigured(backupDir, firstFullBackup, {
      adapter: failingAdapter,
      encryptionKey: backupEncKey,
    });
    assert.equal(repFail.status, 'failed');
    assert.equal(fs.existsSync(firstFullBackup.filePath), true, 'local backup MUST remain intact after remote failure');
    assert.equal(readBackupState(backupDir).lastOffsiteStatus, 'failed');
    console.log('✓ 5. Encrypted off-site replication interface (AES-256-GCM, checksum, wrong-key & failure preservation) passed');

    // ── 6. Branch-aware attachment access rules ──
    const { branchAId, branchBId, invAId, invBId } =
      await srv.db.withSystemDb(async tx => {
        const custRes = await tx.query<{ id: string }>(
          `SELECT id::text FROM customers WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
          [companyId]
        );
        const custId = Number(custRes.rows[0].id);

        const bA = await tx.query<{ id: string }>(
          `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code, is_active)
           VALUES ($1, $2, 'Phase 4 Branch A', 'P4-BR-A', TRUE) RETURNING id::text`,
          [companyId, custId]
        );
        const bB = await tx.query<{ id: string }>(
          `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code, is_active)
           VALUES ($1, $2, 'Phase 4 Branch B', 'P4-BR-B', TRUE) RETURNING id::text`,
          [companyId, custId]
        );
        const brA = Number(bA.rows[0].id);
        const brB = Number(bB.rows[0].id);

        const iA = await tx.query<{ id: string }>(
          `INSERT INTO invoices (company_id, customer_id, branch_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, balance_due, status)
           VALUES ($1, $2, $3, 'P4-INV-A-001', CURRENT_DATE, CURRENT_DATE + 30, 100.0000, 0.0000, 100.0000, 100.0000, 'draft') RETURNING id::text`,
          [companyId, custId, brA]
        );
        const iB = await tx.query<{ id: string }>(
          `INSERT INTO invoices (company_id, customer_id, branch_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, balance_due, status)
           VALUES ($1, $2, $3, 'P4-INV-B-001', CURRENT_DATE, CURRENT_DATE + 30, 200.0000, 0.0000, 200.0000, 200.0000, 'draft') RETURNING id::text`,
          [companyId, custId, brB]
        );

        // Create a branch-restricted user inside the SAME company with ONLY Branch A allowed
        const { hashPassword } = await import('../../src/server/supabaseAuth.ts');
        const pwHash = hashPassword('BranchUser#2026');
        const uRes = await tx.query<{ id: string }>(
          `INSERT INTO users (username, email, display_name, password_hash, is_active)
           VALUES ('p4_branch_a_user', 'p4_branch_a@example.test', 'Branch A Staff', $1, TRUE) RETURNING id::text`,
          [pwHash]
        );
        const uId = Number(uRes.rows[0].id);
        await tx.query(
          `INSERT INTO company_memberships (company_id, user_id, role, is_active, allowed_branch_ids)
           VALUES ($1, $2, 'Accountant', TRUE, $3::bigint[])`,
          [companyId, uId, [brA]]
        );

        return { branchAId: brA, branchBId: brB, invAId: Number(iA.rows[0].id), invBId: Number(iB.rows[0].id) };
      });
    assert.ok(branchAId && branchBId && invAId && invBId);

    // Admin uploads attachments for Branch A invoice and Branch B invoice
    const upA = await fetch(
      `${srv.baseUrl}/api/uploads?fileName=inv-a.pdf&contentType=application%2Fpdf&entityType=invoice&entityId=${invAId}`,
      {
        method: 'POST',
        headers: { Cookie: admin.client.cookie, 'X-CSRF-Token': admin.csrfToken!, 'Content-Type': 'application/pdf' },
        body: new Uint8Array(makePdf('inv-a-evidence')),
      }
    );
    assert.equal(upA.status, 201);
    const attAId = Number((await upA.json()).attachment.attachmentId);

    const upB = await fetch(
      `${srv.baseUrl}/api/uploads?fileName=inv-b.pdf&contentType=application%2Fpdf&entityType=invoice&entityId=${invBId}`,
      {
        method: 'POST',
        headers: { Cookie: admin.client.cookie, 'X-CSRF-Token': admin.csrfToken!, 'Content-Type': 'application/pdf' },
        body: new Uint8Array(makePdf('inv-b-evidence')),
      }
    );
    assert.equal(upB.status, 201);
    const attBId = Number((await upB.json()).attachment.attachmentId);

    const brClient = createCookieClient(srv.baseUrl);
    const brLogin = await brClient.request('POST', '/api/auth/login', {
      body: { identifier: 'p4_branch_a_user', password: 'BranchUser#2026' },
    });
    assert.equal(brLogin.status, 200);
    const brCsrfRes = await brClient.request('GET', '/api/auth/csrf-token');
    const brCsrf = String(brCsrfRes.json.csrfToken || '');

    // List attachments: sees shared customer doc + Branch A, NOT Branch B
    const brList = await brClient.request('GET', '/api/attachments');
    assert.equal(brList.status, 200);
    const visibleIds = (brList.json.attachments as Array<{ attachmentId: number }>).map(a => a.attachmentId);
    assert.equal(visibleIds.includes(uploadedSharedAttId), true, 'branch-restricted user must access shared customer document');
    assert.equal(visibleIds.includes(attAId), true, 'branch-restricted user must access own Branch A attachment');
    assert.equal(visibleIds.includes(attBId), false, 'branch-restricted user must NOT see Branch B attachment');

    // Preview own Branch A -> 200, shared -> 200, Branch B -> 403
    assert.equal((await fetch(`${srv.baseUrl}/api/attachments/${uploadedSharedAttId}/preview`, { headers: { Cookie: brClient.cookie } })).status, 200);
    assert.equal((await fetch(`${srv.baseUrl}/api/attachments/${attAId}/preview`, { headers: { Cookie: brClient.cookie } })).status, 200);
    assert.equal((await fetch(`${srv.baseUrl}/api/attachments/${attBId}/preview`, { headers: { Cookie: brClient.cookie } })).status, 403);

    // Upload to Branch B -> 403
    const brUpB = await fetch(
      `${srv.baseUrl}/api/uploads?fileName=hack-b.pdf&contentType=application%2Fpdf&entityType=invoice&entityId=${invBId}`,
      {
        method: 'POST',
        headers: { Cookie: brClient.cookie, 'X-CSRF-Token': brCsrf, 'Content-Type': 'application/pdf' },
        body: new Uint8Array(makePdf('unauthorized')),
      }
    );
    assert.equal(brUpB.status, 403, 'branch-restricted user must NOT upload to Branch B invoice');

    // Delete Branch B -> 403
    const brDelB = await brClient.request('DELETE', `/api/attachments/${attBId}`, {
      headers: { 'X-CSRF-Token': brCsrf },
    });
    assert.equal(brDelB.status, 403, 'branch-restricted user must NOT delete Branch B attachment');
    console.log('✓ 6. Branch-aware attachment inheritance (shared OK, own branch OK, cross-branch upload/list/preview/delete 403) passed');

    // ── 7. Restore into fresh dir, write post-restore txn, RESTART & confirm persistence ──
    await srv.close();
    srv = null;

    const dirRestore = await restoreBackupToIsolatedDirectory(backupDir, firstFullBackup.fileName, restoredDbDir, restoredAttDir);
    assert.equal(dirRestore.ok, true);
    process.env.PMS_ATTACHMENTS_DIR = restoredAttDir;
    restoredSrv = await startDiskServer({ dbDataDir: restoredDbDir, attachmentsDir: restoredAttDir, seedDemo: false });

    const postAdmin = await loginAdmin(restoredSrv.baseUrl);
    const pdfDl = await fetch(`${restoredSrv.baseUrl}/api/attachments/${uploadedSharedAttId}/preview`, {
      headers: { Cookie: postAdmin.client.cookie },
    });
    assert.equal(pdfDl.status, 200);
    assert.equal(sha256(Buffer.from(await pdfDl.arrayBuffer())), pdfSha);

    const newCustRes = await postAdmin.client.request('POST', '/api/customers', {
      headers: { 'X-CSRF-Token': postAdmin.csrfToken!, 'idempotency-key': `p4-persist-${Date.now()}` },
      body: { name: 'Phase 4 Restart-Persisted Client', email: 'persist@example.test' },
    });
    assert.equal(newCustRes.status, 201);
    const persistedCustId = Number(newCustRes.json.customer.id);

    // Stop restored server and REBOOT a second time to verify real disk persistence!
    await restoredSrv.close();
    restoredSrv = null;
    restartedSrv = await startDiskServer({ dbDataDir: restoredDbDir, attachmentsDir: restoredAttDir, seedDemo: false });
    const reAdmin = await loginAdmin(restartedSrv.baseUrl);
    const custListRes = await reAdmin.client.request('GET', '/api/customers');
    assert.equal(custListRes.status, 200);
    assert.ok(
      (custListRes.json.customers as Array<{ id: number }>).some(c => Number(c.id) === persistedCustId),
      'post-restore transaction must persist across server restart'
    );
    console.log('✓ 7. Restore, post-recovery write & restart persistence verified');

    console.log('\n✅ ALL Phase 4 operational-closure checks PASSED.');
  } finally {
    if (srv) await srv.close().catch(() => undefined);
    if (restoredSrv) await restoredSrv.close().catch(() => undefined);
    if (restartedSrv) await restartedSrv.close().catch(() => undefined);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('❌ Phase 4 operational closure test failed:', err);
  process.exit(1);
});
