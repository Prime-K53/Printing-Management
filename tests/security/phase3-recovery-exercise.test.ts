/**
 * Phase 3 — Embedded Disk-Backed PGlite & Local Vault Full Recovery Exercise.
 *
 * Environment scope:
 * - Strictly isolated temporary DISK-BACKED PGlite database directories,
 *   local filesystem attachment vaults, and backup directory.
 * - Real Express HTTP server booted BEFORE backup, torn down, restored into
 *   brand-new empty directories, and rebooted strictly against restored disk data.
 * - Does NOT touch workspace `.data/pms-pg`, `.data/attachments`, or `.data/backups`.
 * - Does NOT depend on Supabase or investigate closed historical records.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig, validateProductionConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { verifyAuditChain } from '../../src/server/audit.ts';
import { postJournalEntry } from '../../src/server/services/accountingEngine.ts';
import {
  createDatabaseBackup,
  verifyBackupIntegrity,
  testRestoreBackupToIsolatedDb,
  restoreBackupToIsolatedDirectory,
  getBackupStatus,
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

function makePdfBuffer(label: string): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${label}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`, 'utf8');
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function collectRecordSnapshot(db: ServerDatabase, companyId: number) {
  return db.withCompanyDb(companyId, async tx => {
    const tables = [
      'customers',
      'vendors',
      'invoices',
      'customer_advances',
      'printing_contracts',
      'inventory_items',
      'inventory_lots',
      'delivery_notes',
      'journal_transactions',
      'stored_files',
      'audit_log',
    ];
    const counts: Record<string, number> = {};
    for (const t of tables) {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM "${t}" WHERE company_id = $1`,
        [companyId]
      );
      counts[t] = Number(r.rows[0]?.cnt ?? 0);
    }

    const tb = await tx.query<{ diff: string }>(
      `SELECT (COALESCE(SUM(debit), 0) - COALESCE(SUM(credit), 0))::text AS diff
         FROM journal_lines
        WHERE company_id = $1`,
      [companyId]
    );
    const fifoNeg = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM inventory_lots
        WHERE company_id = $1 AND quantity_on_hand < 0`,
      [companyId]
    );
    return {
      counts,
      trialBalanceDiff: tb.rows[0]?.diff ?? '0.0000',
      fifoNegativeLotCount: Number(fifoNeg.rows[0]?.cnt ?? 0),
    };
  });
}

async function main() {
  const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prime-phase3-recovery-'));
  const origDbDir = path.join(rootTmp, 'orig-db');
  const origAttDir = path.join(rootTmp, 'orig-attachments');
  const backupDir = path.join(rootTmp, 'backups');
  const tamperedBackupDir = path.join(rootTmp, 'backups-tampered');
  const restoredDbDir = path.join(rootTmp, 'restored-db');
  const restoredAttDir = path.join(rootTmp, 'restored-attachments');

  const prevEnv = {
    BACKUP_DIR: process.env.BACKUP_DIR,
    PMS_BACKUP_DIR: process.env.PMS_BACKUP_DIR,
    PMS_ATTACHMENTS_DIR: process.env.PMS_ATTACHMENTS_DIR,
    PMS_CSRF: process.env.PMS_CSRF,
  };
  process.env.BACKUP_DIR = backupDir;
  delete process.env.PMS_BACKUP_DIR;
  process.env.PMS_ATTACHMENTS_DIR = origAttDir;
  process.env.PMS_CSRF = 'enforce';

  let origSrv: RunningDiskServer | null = null;
  let restoredSrv: RunningDiskServer | null = null;
  const startedAll = Date.now();

  try {
    // ── 1. Local embedded production config validation (no Supabase required) ──
    const strongSession = crypto.randomBytes(32).toString('hex');
    const strongTotp = crypto.randomBytes(32).toString('hex');
    const localProdCfg = {
      ...loadServerConfig(),
      isProduction: true,
      nodeEnv: 'production',
      databaseUrl: '',
      supabaseUrl: '',
      supabaseSecretKey: '',
      supabaseStorageBucket: null,
      appUrl: 'https://erp.local.example',
      dbDataDir: '/var/lib/prime-erp/db',
      attachmentsDir: '/var/lib/prime-erp/attachments',
    };
    const localCheck = validateProductionConfig(localProdCfg, {
      AUTH_SESSION_SECRET: strongSession,
      TOTP_ENC_KEY: strongTotp,
      BACKUP_DIR: '/var/lib/prime-erp/backups',
    });
    assert.equal(localCheck.ok, true, `local embedded prod config should pass: ${localCheck.errors.join('; ')}`);
    assert.equal(
      localCheck.warnings.some(w => w.includes('SUPABASE_STORAGE_BUCKET')),
      false,
      'SUPABASE_STORAGE_BUCKET warning must NOT fire when Supabase is not configured'
    );
    console.log('✓ 1. Single-instance embedded prod config validation passed (no Supabase required)');

    // ── 2. Boot original disk-backed PGlite server & populate records ──
    const bootOrigStart = Date.now();
    origSrv = await startDiskServer({
      dbDataDir: origDbDir,
      attachmentsDir: origAttDir,
      seedDemo: true,
    });
    const bootOrigMs = Date.now() - bootOrigStart;

    const admin = await loginAdmin(origSrv.baseUrl);
    assert.ok(admin.csrfToken, 'admin must receive CSRF token');
    const statusRes = await admin.client.request('GET', '/api/auth/status');
    assert.equal(statusRes.status, 200);
    const companyId = Number(statusRes.json.activeCompany.id);
    const userId = Number(statusRes.json.user.id);

    // Create a second session and revoke it via logout to prove revocation persists after restore
    const revokedAdmin = await loginAdmin(origSrv.baseUrl);
    const revokedCookie = revokedAdmin.client.cookie;
    const logoutRes = await revokedAdmin.client.request('POST', '/api/auth/logout', {
      headers: revokedAdmin.csrfToken ? { 'X-CSRF-Token': revokedAdmin.csrfToken } : {},
    });
    assert.equal(logoutRes.status, 200);

    // Create a business customer via HTTP API
    const custRes = await admin.client.request('POST', '/api/customers', {
      headers: {
        'X-CSRF-Token': admin.csrfToken!,
        'idempotency-key': `phase3-cust-${Date.now()}`,
      },
      body: {
        name: 'Phase 3 Recovery Print Client',
        email: 'recovery-client@example.test',
        phone: '+265999000111',
      },
    });
    assert.equal(custRes.status, 201, `customer create failed: ${custRes.text}`);
    const createdCustomerId = Number(custRes.json.customer.id);

    // Post a balanced manual journal entry
    const preJe = await origSrv.db.withCompanyDb(companyId, async tx => {
      const cash = await tx.query<{ id: string }>(
        `SELECT id::text FROM accounts WHERE company_id = $1 AND code = '1000' LIMIT 1`,
        [companyId]
      );
      const rev = await tx.query<{ id: string }>(
        `SELECT id::text FROM accounts WHERE company_id = $1 AND code = '4900' LIMIT 1`,
        [companyId]
      );
      return postJournalEntry(
        tx,
        companyId,
        { userId, username: 'admin', role: 'Administrator' },
        {
          txnDate: new Date().toISOString().slice(0, 10),
          description: 'Phase 3 recovery test balanced entry',
          sourceType: 'manual',
          idempotencyKey: `phase3-je-${Date.now()}`,
          lines: [
            { accountId: Number(cash.rows[0].id), debit: '250.0000', credit: '0.0000', description: 'Recovery cash receipt' },
            { accountId: Number(rev.rows[0].id), debit: '0.0000', credit: '250.0000', description: 'Recovery misc income' },
          ],
        }
      );
    });
    assert.ok(preJe.transaction.id, 'balanced journal entry must post');

    // Upload a real PDF attachment to local vault
    const pdfBytes = makePdfBuffer(`phase3-recovery-${Date.now()}`);
    const expectedPdfHash = sha256(pdfBytes);
    const uploadRes = await fetch(
      `${origSrv.baseUrl}/api/uploads?fileName=phase3-recovery.pdf&contentType=application%2Fpdf&entityType=company_vault&entityId=1`,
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
    assert.equal(uploadRes.status, 201, 'PDF upload must return 201');
    const uploaded = (await uploadRes.json()) as {
      attachment: { attachmentId: number; fileId: number; sha256: string };
    };
    const attId = uploaded.attachment.attachmentId;
    const storedMeta = await origSrv.db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ storage_key: string }>(
        `SELECT storage_key FROM stored_files WHERE company_id = $1 AND id = $2`,
        [companyId, uploaded.attachment.fileId]
      );
      return r.rows[0];
    });
    const origPdfPath = path.join(origAttDir, `company_${companyId}`, path.basename(storedMeta.storage_key));
    assert.equal(fs.existsSync(origPdfPath), true, 'uploaded PDF must exist on disk');

    // ── 3. Verify missing-attachment detection degrades /api/admin/health ──
    const overviewOkRes = await admin.client.request('GET', '/api/admin/security/overview');
    assert.equal(overviewOkRes.status, 200);
    assert.equal(overviewOkRes.json.storage.status, 'ok');
    assert.ok(['healthy', 'degraded'].includes(overviewOkRes.json.health.state), 'health.state must be populated');

    const movedAsidePath = `${origPdfPath}.missing-test`;
    fs.renameSync(origPdfPath, movedAsidePath);
    try {
      const healthMissingRes = await admin.client.request('GET', '/api/admin/health');
      assert.equal(healthMissingRes.status, 503, 'missing local attachment must degrade /api/admin/health to 503');
      assert.equal(healthMissingRes.json.state, 'degraded');
      const storageCheck = (healthMissingRes.json.checks as Array<{ name: string; status: string; severity: string }>).find(
        c => c.name === 'storage'
      );
      assert.equal(storageCheck?.status, 'error');
      assert.equal(storageCheck?.severity, 'critical');

      const overviewMissingRes = await admin.client.request('GET', '/api/admin/security/overview');
      assert.equal(overviewMissingRes.status, 200);
      assert.equal(overviewMissingRes.json.storage.status, 'error');
    } finally {
      fs.renameSync(movedAsidePath, origPdfPath);
    }
    console.log(`✓ 2. Disk-backed server boot (${bootOrigMs}ms), records, upload & missing-attachment detection passed`);

    // ── 4. Snapshot counts, create full backup (DB + companion attachments) ──
    const preSnapshot = await collectRecordSnapshot(origSrv.db, companyId);
    assert.equal(preSnapshot.trialBalanceDiff, '0.0000', 'pre-backup trial balance must be 0.0000');
    assert.equal(preSnapshot.fifoNegativeLotCount, 0, 'pre-backup FIFO lots must be non-negative');
    assert.ok(preSnapshot.counts.customers >= 1 && preSnapshot.counts.stored_files >= 1);

    const backupStart = Date.now();
    const backup = await createDatabaseBackup(origSrv.db, backupDir, 5, undefined, {
      scope: 'full',
      attachmentsDir: origAttDir,
    });
    const backupMs = Date.now() - backupStart;

    assert.equal(backup.format, 'pglite-tar');
    assert.ok(backup.attachmentsInventory, 'backup must include attachmentsInventory');
    assert.ok(backup.attachmentsInventory.snapshotDirName, 'backup must include companion attachment snapshot dir');
    assert.ok(backup.attachmentsInventory.fileCount >= 1, 'backup must archive uploaded PDF bytes');

    const statusAfterBackup = getBackupStatus(backupDir, 24, { isCloudPostgres: false });
    assert.equal(statusAfterBackup.ok, true);
    assert.equal(statusAfterBackup.status, 'ok');

    const verifyOk = verifyBackupIntegrity(backupDir, backup.fileName);
    assert.equal(verifyOk.ok, true, `backup verification failed: ${verifyOk.errors.join('; ')}`);

    // Verify isolated in-memory restore drill also validates archived attachments
    const isoDrillStart = Date.now();
    const isoDrill = await testRestoreBackupToIsolatedDb(backupDir, backup.fileName);
    const isoDrillMs = Date.now() - isoDrillStart;
    assert.equal(isoDrill.ok, true, `isolated restore drill failed: ${isoDrill.errors.join('; ')}`);
    assert.equal(isoDrill.checks.attachmentsVerified, true);
    assert.equal(isoDrill.missingAttachmentCount, 0);
    assert.equal(isoDrill.trialBalanceDiffUnits, '0.0000');
    assert.equal(isoDrill.fifoNegativeLotCount, 0);

    // Verify tampering with a companion attachment copy FAILS verification
    fs.cpSync(backupDir, tamperedBackupDir, { recursive: true });
    const tamperedPdfPath = path.join(
      tamperedBackupDir,
      'attachments',
      backup.attachmentsInventory.snapshotDirName!,
      `company_${companyId}`,
      path.basename(storedMeta.storage_key)
    );
    fs.writeFileSync(tamperedPdfPath, Buffer.from('%PDF-1.4\nTAMPERED\n%%EOF\n', 'utf8'));
    const verifyTampered = verifyBackupIntegrity(tamperedBackupDir, backup.fileName);
    assert.equal(verifyTampered.ok, false, 'tampered companion attachment must fail integrity check');
    console.log(
      `✓ 3. Full backup (${backupMs}ms), attachment SHA-256 verification, isolated drill (${isoDrillMs}ms) & tamper detection passed`
    );

    // ── 5. Shut down original server & restore into brand-new EMPTY disk dirs ──
    await origSrv.close();
    origSrv = null;

    // Confirm restore refuses non-empty target directory
    const refuseNonEmpty = await restoreBackupToIsolatedDirectory(backupDir, backup.fileName, origDbDir, restoredAttDir);
    assert.equal(refuseNonEmpty.ok, false, 'restore must refuse non-empty target DB directory');

    const restoreStart = Date.now();
    const dirRestore = await restoreBackupToIsolatedDirectory(
      backupDir,
      backup.fileName,
      restoredDbDir,
      restoredAttDir
    );
    const restoreMs = Date.now() - restoreStart;
    assert.equal(dirRestore.ok, true, `disk restore failed: ${dirRestore.errors.join('; ')}`);
    assert.ok(dirRestore.filesRestored >= 1, 'restore must copy companion attachment files');

    // ── 6. Boot brand-new Express server against RESTORED disk dirs only ──
    process.env.PMS_ATTACHMENTS_DIR = restoredAttDir;
    const bootRestoredStart = Date.now();
    restoredSrv = await startDiskServer({
      dbDataDir: restoredDbDir,
      attachmentsDir: restoredAttDir,
      seedDemo: false,
    });
    const bootRestoredMs = Date.now() - bootRestoredStart;

    // (a) Revoked pre-backup session MUST still be rejected
    const revokedCheck = await fetch(`${restoredSrv.baseUrl}/api/auth/status`, {
      headers: { Cookie: revokedCookie },
    });
    assert.equal(revokedCheck.status, 401, 'revoked session must stay rejected after recovery');

    // (b) Login works on restored DB
    const postAdmin = await loginAdmin(restoredSrv.baseUrl);
    assert.ok(postAdmin.csrfToken);

    // (c) Health check reports database, migrations, audit_chain, background_jobs & storage ok
    // (Note: demo seeds 2 active companies, so company-scoped backups check intentionally hides full archives.)
    const postHealthRes = await postAdmin.client.request('GET', '/api/admin/health');
    assert.ok([200, 503].includes(postHealthRes.status), `unexpected /api/admin/health status: ${postHealthRes.status}`);
    assert.ok(['healthy', 'degraded'].includes(postHealthRes.json.state), 'health.state must be populated');
    const postChecks = new Map<string, string>(
      (postHealthRes.json.checks as Array<{ name: string; status: string }>).map(c => [c.name, c.status])
    );
    assert.equal(postChecks.get('database'), 'ok', 'recovered database check must be ok');
    assert.equal(postChecks.get('migrations'), 'ok', 'recovered migrations check must be ok');
    assert.equal(postChecks.get('audit_chain'), 'ok', 'recovered audit_chain check must be ok');
    assert.equal(postChecks.get('background_jobs'), 'ok', 'recovered background_jobs check must be ok');
    assert.equal(postChecks.get('storage'), 'ok', 'recovered storage check must be ok');

    // (d) All key business & file table counts match pre-backup snapshot exactly
    // (audit_log increments by 1 from the post-recovery admin login above.)
    const postSnapshot = await collectRecordSnapshot(restoredSrv.db, companyId);
    const { audit_log: postAuditCount, ...postBizCounts } = postSnapshot.counts;
    const { audit_log: preAuditCount, ...preBizCounts } = preSnapshot.counts;
    assert.deepEqual(postBizCounts, preBizCounts, 'restored business table counts must match pre-backup exactly');
    assert.equal(postAuditCount, preAuditCount + 1, 'audit_log must retain all pre-backup rows plus the recovery login event');
    assert.equal(postSnapshot.trialBalanceDiff, '0.0000');
    assert.equal(postSnapshot.fifoNegativeLotCount, 0);

    // (e) Pre-backup created customer exists with exact name
    const custCheckRes = await postAdmin.client.request('GET', '/api/customers');
    assert.equal(custCheckRes.status, 200);
    const recoveredCust = (custCheckRes.json.customers as Array<{ id: number; name?: string; displayName?: string; display_name?: string }>).find(
      c => Number(c.id) === createdCustomerId
    );
    assert.ok(recoveredCust, 'pre-backup customer must exist after restore');
    assert.equal(
      recoveredCust.name || recoveredCust.displayName || recoveredCust.display_name,
      'Phase 3 Recovery Print Client'
    );

    // (f) Pre-backup uploaded PDF downloads byte-for-byte via HTTP API
    const previewRes = await fetch(`${restoredSrv.baseUrl}/api/attachments/${attId}/preview`, {
      headers: { Cookie: postAdmin.client.cookie },
    });
    assert.equal(previewRes.status, 200, 'restored attachment preview must return 200');
    assert.equal(previewRes.headers.get('x-content-type-options'), 'nosniff');
    const restoredPdfBytes = Buffer.from(await previewRes.arrayBuffer());
    assert.equal(sha256(restoredPdfBytes), expectedPdfHash, 'restored PDF SHA-256 must match original byte-for-byte');

    // (g) Audit chain integrity verified post-restore
    const postAudit = await restoredSrv.db.withCompanyDb(companyId, tx =>
      verifyAuditChain(tx, companyId)
    );
    assert.equal(postAudit.ok, true, 'audit chain must verify cleanly after restore');

    // (h) Execute a NEW write transaction post-recovery & verify persistence + balance
    const postCustRes = await postAdmin.client.request('POST', '/api/customers', {
      headers: {
        'X-CSRF-Token': postAdmin.csrfToken!,
        'idempotency-key': `phase3-post-cust-${Date.now()}`,
      },
      body: {
        name: 'Post-Recovery Live Customer',
        email: 'post-recovery@example.test',
      },
    });
    assert.equal(postCustRes.status, 201, `post-recovery write failed: ${postCustRes.text}`);

    const finalSnap = await collectRecordSnapshot(restoredSrv.db, companyId);
    assert.equal(finalSnap.counts.customers, preSnapshot.counts.customers + 1);
    assert.equal(finalSnap.trialBalanceDiff, '0.0000');
    const finalAudit = await restoredSrv.db.withCompanyDb(companyId, tx =>
      verifyAuditChain(tx, companyId)
    );
    assert.equal(finalAudit.ok, true);

    console.log(
      `✓ 4. Full disk-backed recovery exercise PASSED: backup=${backupMs}ms, isoDrill=${isoDrillMs}ms, diskRestore=${restoreMs}ms, reboot=${bootRestoredMs}ms, total=${Date.now() - startedAll}ms, filesRestored=${dirRestore.filesRestored}, counts=${JSON.stringify(preSnapshot.counts)}`
    );
  } finally {
    if (origSrv) await origSrv.close().catch(() => undefined);
    if (restoredSrv) await restoredSrv.close().catch(() => undefined);
    if (prevEnv.BACKUP_DIR === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = prevEnv.BACKUP_DIR;
    if (prevEnv.PMS_BACKUP_DIR === undefined) delete process.env.PMS_BACKUP_DIR;
    else process.env.PMS_BACKUP_DIR = prevEnv.PMS_BACKUP_DIR;
    if (prevEnv.PMS_ATTACHMENTS_DIR === undefined) delete process.env.PMS_ATTACHMENTS_DIR;
    else process.env.PMS_ATTACHMENTS_DIR = prevEnv.PMS_ATTACHMENTS_DIR;
    if (prevEnv.PMS_CSRF === undefined) delete process.env.PMS_CSRF;
    else process.env.PMS_CSRF = prevEnv.PMS_CSRF;
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('❌ Phase 3 recovery exercise failed:', err);
  process.exit(1);
});
