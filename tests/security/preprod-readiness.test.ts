/**
 * Pre-Production Readiness Verification & Business Recovery Exercise Suite.
 *
 * Environment scope: strictly isolated IN-MEMORY PGlite + temporary directories.
 * Does NOT prove native PostgreSQL, live Supabase RLS/Storage, or managed PITR.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { migrateUp } from '../../db/migrator.ts';
import { validateProductionConfig, loadServerConfig } from '../../src/server/config.ts';
import { checkStorageHealth } from '../../src/server/services/fileVault.ts';
import {
  createDatabaseBackup,
  verifyBackupIntegrity,
  testRestoreBackupToIsolatedDb,
  resolveBackupDir,
} from '../../src/server/services/backupService.ts';
import {
  getMigrationStatus,
  getInventoryReconciliationHealth,
} from '../../src/server/services/adminService.ts';
import { verifyAuditChain } from '../../src/server/audit.ts';
import { rateLimit, resetRateLimiterForTests } from '../../src/server/rateLimiter.ts';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';

function makeMinimalPdf(): Buffer {
  return Buffer.from(
    '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
    'utf8'
  );
}

async function main() {
  const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prime-preprod-backup-'));
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prime-preprod-attach-'));
  const prevBackupDir = process.env.BACKUP_DIR;
  const prevPmsBackupDir = process.env.PMS_BACKUP_DIR;
  const prevAttachDir = process.env.PMS_ATTACHMENTS_DIR;
  const prevCsrf = process.env.PMS_CSRF;

  process.env.BACKUP_DIR = tmpBackupDir;
  delete process.env.PMS_BACKUP_DIR;
  process.env.PMS_ATTACHMENTS_DIR = tmpAttachDir;
  process.env.PMS_CSRF = 'enforce';

  const srv = await startTestServer({ seedDemo: true });
  const startedAll = Date.now();

  try {
    // ── 1. Migration 0160 & RLS / grant / index verification (PGlite) ──
    const freshPg = new PGlite();
    try {
      const migRes = await migrateUp(freshPg);
      assert.ok(migRes.applied.length >= 158, `expected >=158 migrations, got ${migRes.applied.length}`);

      const mbRls = await freshPg.query<{ relrowsecurity: boolean }>(
        `SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'migration_batches'`
      );
      assert.equal(mbRls.rows[0]?.relrowsecurity, true, 'migration_batches must have RLS enabled');

      const mbPol = await freshPg.query<{ polname: string }>(
        `SELECT polname FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
          WHERE c.relname = 'migration_batches' AND p.polname = 'p_migration_batches_system_only'`
      );
      assert.equal(mbPol.rows.length, 1, 'migration_batches system-only policy must exist');

      const idxRes = await freshPg.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_login_attempts_user_created'`
      );
      assert.equal(idxRes.rows.length, 1, 'ix_login_attempts_user_created index must exist');

      const forcedTables = [
        'sales_exchanges',
        'sales_exchange_audit_log',
        'ai_workflow_runs',
        'ai_automations',
        'customer_advances',
        'customer_advance_allocations',
        'delivery_disputes',
      ];
      const fRes = await freshPg.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
        [forcedTables]
      );
      assert.equal(fRes.rows.length, forcedTables.length);
      for (const row of fRes.rows) {
        assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled`);
        assert.equal(row.relforcerowsecurity, true, `${row.relname} must have FORCE RLS`);
      }

      // Verify pms_app_role cannot read migration_batches without bypass_rls
      await freshPg.transaction(async tx => {
        await tx.exec(`SET LOCAL ROLE pms_app_role;`);
        await tx.exec(`SAVEPOINT sp_mb;`);
        let denied = false;
        try {
          await tx.query(`SELECT id FROM public.migration_batches LIMIT 1`);
        } catch (err: any) {
          denied = err?.code === '42501';
          await tx.exec(`ROLLBACK TO SAVEPOINT sp_mb;`);
        }
        assert.equal(denied, true, 'pms_app_role must be denied SELECT on migration_batches');
      });

      // Verify 0160 down + up reversibility
      const downSql = fs.readFileSync(
        path.resolve('db/migrations/0160_preprod_rls_and_security_hardening.down.sql'),
        'utf8'
      );
      const upSql = fs.readFileSync(
        path.resolve('db/migrations/0160_preprod_rls_and_security_hardening.up.sql'),
        'utf8'
      );
      await freshPg.exec(downSql);
      await freshPg.exec(upSql);

      const migStatus = await getMigrationStatus(freshPg as any);
      assert.equal(migStatus.ok, true, 'migration status must be clean after down+up');
      assert.equal(migStatus.pendingVersions.length, 0);
      assert.equal(migStatus.checksumMismatches.length, 0);
    } finally {
      await freshPg.close();
    }
    console.log('✓ 1. Migration 0160, RLS/FORCE RLS, grants, index & reversibility passed (PGlite)');

    // ── 2. Production config fail-fast validation ──
    const baseCfg = {
      ...loadServerConfig(),
      isProduction: true,
      nodeEnv: 'production',
      databaseUrl: 'postgresql://app:pw@db.example.com:5432/postgres',
      databaseSsl: 'auto' as const,
      appUrl: 'https://erp.example.com',
      supabaseUrl: 'https://staging.supabase.co',
      supabaseSecretKey: 'sb-secret-placeholder-for-unit-test',
      supabaseStorageBucket: 'erp-files',
    };
    const missingSecret = validateProductionConfig(baseCfg, {});
    assert.equal(missingSecret.ok, false, 'missing AUTH_SESSION_SECRET must fail fast');

    const weakSecret = validateProductionConfig(baseCfg, {
      AUTH_SESSION_SECRET: 'changeme-123456789012345678901234567890',
    });
    assert.equal(weakSecret.ok, false, 'placeholder AUTH_SESSION_SECRET must fail fast');

    const shortSecret = validateProductionConfig(baseCfg, { AUTH_SESSION_SECRET: 'too-short' });
    assert.equal(shortSecret.ok, false, 'short AUTH_SESSION_SECRET must fail fast');

    const reusedSecret = validateProductionConfig(baseCfg, {
      AUTH_SESSION_SECRET: 'a'.repeat(40),
      SUPABASE_SECRET_KEY: 'a'.repeat(40),
    });
    assert.equal(reusedSecret.ok, false, 'reusing SUPABASE_SECRET_KEY must fail fast');

    const disabledSsl = validateProductionConfig(
      { ...baseCfg, databaseSsl: 'disable' },
      { AUTH_SESSION_SECRET: crypto.randomBytes(32).toString('hex') }
    );
    assert.equal(disabledSsl.ok, false, 'DATABASE_SSL=disable on remote prod DB must fail fast');

    const badScheme = validateProductionConfig(
      { ...baseCfg, databaseUrl: 'mysql://user:pw@db.example.com/app' },
      { AUTH_SESSION_SECRET: crypto.randomBytes(32).toString('hex') }
    );
    assert.equal(badScheme.ok, false, 'non-postgres DATABASE_URL scheme must fail fast');

    const partialBucket = validateProductionConfig(
      { ...baseCfg, supabaseUrl: '', supabaseSecretKey: '', supabaseStorageBucket: 'erp-files' },
      { AUTH_SESSION_SECRET: crypto.randomBytes(32).toString('hex') }
    );
    assert.equal(partialBucket.ok, false, 'SUPABASE_STORAGE_BUCKET without URL/secret must fail fast');

    const partialSmtp = validateProductionConfig(baseCfg, {
      AUTH_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      SMTP_HOST: 'smtp.example.com',
      SMTP_USER: 'mailer',
    });
    assert.equal(partialSmtp.ok, false, 'SMTP_USER without SMTP_PASS must fail fast');

    const badBackupDir = validateProductionConfig(baseCfg, {
      AUTH_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      BACKUP_DIR: path.resolve(process.cwd(), 'dist', 'backups'),
    });
    assert.equal(badBackupDir.ok, false, 'BACKUP_DIR inside dist/ must fail fast');

    const strongSession = crypto.randomBytes(32).toString('hex');
    const strongTotp = crypto.randomBytes(32).toString('hex');
    const validProd = validateProductionConfig(
      { ...baseCfg, attachmentsDir: '/var/lib/prime-erp/attachments' },
      {
        AUTH_SESSION_SECRET: strongSession,
        TOTP_ENC_KEY: strongTotp,
        BACKUP_DIR: '/var/lib/prime-erp/backups',
        DATABASE_SSL_REJECT_UNAUTHORIZED: 'true',
        TRUST_PROXY: '1',
      }
    );
    assert.equal(validProd.ok, true, `strong independent prod config must pass: ${validProd.errors.join('; ')}`);
    assert.equal(validProd.warnings.length, 0, 'fully hardened prod config should have zero warnings');
    assert.ok(
      !JSON.stringify(validProd).includes(strongSession) &&
        !JSON.stringify(missingSecret).includes('pw'),
      'config validation output must never leak secrets'
    );
    console.log('✓ 2. Production config fail-fast validation passed');

    // ── 3. BACKUP_DIR / PMS_BACKUP_DIR harmonization ──
    delete process.env.BACKUP_DIR;
    process.env.PMS_BACKUP_DIR = tmpBackupDir;
    assert.equal(resolveBackupDir(), path.resolve(tmpBackupDir), 'PMS_BACKUP_DIR alias must resolve');
    process.env.BACKUP_DIR = tmpBackupDir;
    delete process.env.PMS_BACKUP_DIR;

    // ── 4. Bounded rate limiter ──
    resetRateLimiterForTests();
    const mw = rateLimit({ windowMs: 60_000, max: 2, keyFn: () => 'preprod-key' });
    let statusCode = 0;
    const headers: Record<string, string> = {};
    const mkRes = () => ({
      setHeader: (k: string, v: string) => {
        headers[k.toLowerCase()] = v;
      },
      status: (c: number) => {
        statusCode = c;
        return { json: () => undefined };
      },
    });
    let nextCount = 0;
    mw({}, mkRes(), () => { nextCount += 1; });
    mw({}, mkRes(), () => { nextCount += 1; });
    mw({}, mkRes(), () => { nextCount += 1; });
    assert.equal(nextCount, 2);
    assert.equal(statusCode, 429);
    assert.ok(headers['retry-after'], '429 response must include Retry-After header');
    console.log('✓ 3. BACKUP_DIR alias & bounded rate limiter passed');

    // ── 5. Cross-instance DB-backed login lockout (simulated via login_attempts) ──
    const dbLockUser = 'admin';
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      // (a) Per-IP+account lockout (5 failures) when TRUST_PROXY=1
      process.env.TRUST_PROXY = '1';
      await srv.db.withSystemDb(async tx => {
        for (let i = 0; i < 5; i++) {
          await tx.query(
            `INSERT INTO login_attempts (username, ip_address, user_agent, success, created_at)
             VALUES ($1, '203.0.113.99', 'other-node', FALSE, NOW())`,
            [dbLockUser]
          );
        }
      });
      const lockRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.99' },
        body: JSON.stringify({ identifier: dbLockUser, password: 'wrong-password' }),
      });
      assert.equal(lockRes.status, 429, 'DB-backed per-IP failures from another instance must trigger 429');

      // (b) Account-wide lockout (10 failures across distinct IPs) even when TRUST_PROXY is off
      delete process.env.TRUST_PROXY;
      await srv.db.withSystemDb(async tx => {
        await tx.query(
          `DELETE FROM login_attempts WHERE username = $1 AND user_agent = 'other-node'`,
          [dbLockUser]
        );
        for (let i = 0; i < 10; i++) {
          await tx.query(
            `INSERT INTO login_attempts (username, ip_address, user_agent, success, created_at)
             VALUES ($1, $2, 'other-node', FALSE, NOW())`,
            [dbLockUser, `198.51.100.${i + 1}`]
          );
        }
      });
      const acctLockRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: dbLockUser, password: 'wrong-password' }),
      });
      assert.equal(acctLockRes.status, 429, 'DB-backed account-wide failures across IPs must trigger 429');
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
      await srv.db.withSystemDb(async tx => {
        await tx.query(
          `DELETE FROM login_attempts WHERE username = $1 AND user_agent = 'other-node'`,
          [dbLockUser]
        );
      });
    }
    console.log('✓ 4. Cross-instance DB-backed failed-login lockout passed (PGlite)');

    // ── 6. Storage integrity: upload, preview, cross-tenant block, corruption & missing detection ──
    const adminA = await loginAdmin(srv.baseUrl);
    assert.ok(adminA.csrfToken, 'adminA must receive a CSRF token');
    const authStatus = await adminA.client.request('GET', '/api/auth/status');
    assert.equal(authStatus.status, 200);
    const companyAId = Number(authStatus.json.activeCompany.id);
    const pdfBytes = makeMinimalPdf();
    const uploadRes = await fetch(
      `${srv.baseUrl}/api/uploads?fileName=preprod-check.pdf&contentType=application%2Fpdf&entityType=company_vault&entityId=1`,
      {
        method: 'POST',
        headers: {
          Cookie: adminA.client.cookie,
          'X-CSRF-Token': adminA.csrfToken,
          'Content-Type': 'application/pdf',
        },
        body: new Uint8Array(pdfBytes),
      }
    );
    assert.equal(uploadRes.status, 201, 'PDF upload should return 201');
    const uploaded = (await uploadRes.json()) as {
      attachment: { attachmentId: number; fileId: number; sha256: string };
    };
    const attId = uploaded.attachment.attachmentId;

    const previewOk = await fetch(`${srv.baseUrl}/api/attachments/${attId}/preview`, {
      headers: { Cookie: adminA.client.cookie },
    });
    assert.equal(previewOk.status, 200, 'authorized attachment preview should return 200');
    assert.equal(previewOk.headers.get('x-content-type-options'), 'nosniff');
    const downloaded = Buffer.from(await previewOk.arrayBuffer());
    assert.equal(downloaded.equals(pdfBytes), true, 'downloaded bytes must match uploaded bytes');

    // Register a second isolated company & verify cross-tenant access is denied
    const tsSuffix = Date.now();
    const regB = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: `preprod_b_${tsSuffix}`,
        email: `preprod_b_${tsSuffix}@example.test`,
        displayName: 'Company B User',
        password: 'StrongPassword#2026',
        companyName: 'Isolated Tenant B Ltd',
      }),
    });
    assert.equal(regB.status, 201);
    const cookieB = (regB.headers.get('set-cookie') || '').split(';')[0];
    const bodyB = (await regB.json()) as { sessionToken: string };
    const authHeaderB: Record<string, string> = cookieB
      ? { Cookie: cookieB }
      : { Authorization: `Bearer ${bodyB.sessionToken}` };
    const crossTenantPreview = await fetch(`${srv.baseUrl}/api/attachments/${attId}/preview`, {
      headers: authHeaderB,
    });
    assert.equal(crossTenantPreview.status, 404, 'Company B must not preview Company A attachment');

    // Tamper with stored file on disk → server MUST reject with 500 ATTACHMENT_CORRUPTED
    const storedMeta = await srv.db.withCompanyDb(companyAId, async tx => {
      const r = await tx.query<{ storage_key: string }>(
        `SELECT storage_key FROM stored_files WHERE company_id = $1 AND id = $2`,
        [companyAId, uploaded.attachment.fileId]
      );
      return r.rows[0];
    });
    const diskPath = path.join(
      srv.db.config.attachmentsDir,
      `company_${companyAId}`,
      path.basename(storedMeta.storage_key)
    );
    fs.writeFileSync(diskPath, Buffer.from('%PDF-1.4\nCORRUPTED\n%%EOF\n', 'utf8'));
    const corruptRes = await fetch(`${srv.baseUrl}/api/attachments/${attId}/preview`, {
      headers: { Cookie: adminA.client.cookie },
    });
    assert.equal(corruptRes.status, 500, 'corrupted attachment must return 500');
    const corruptBody = (await corruptRes.json()) as { code: string };
    assert.equal(corruptBody.code, 'ATTACHMENT_CORRUPTED');

    // Delete underlying file on disk → server MUST return 404 ATTACHMENT_PAYLOAD_MISSING
    fs.unlinkSync(diskPath);
    const missingRes = await fetch(`${srv.baseUrl}/api/attachments/${attId}/preview`, {
      headers: { Cookie: adminA.client.cookie },
    });
    assert.equal(missingRes.status, 404, 'missing attachment payload must return 404');
    const missingBody = (await missingRes.json()) as { code: string };
    assert.equal(missingBody.code, 'ATTACHMENT_PAYLOAD_MISSING');

    // Restore valid PDF bytes before recovery exercise
    fs.writeFileSync(diskPath, pdfBytes);

    // Honest storage health checks
    const sbHealth = checkStorageHealth({
      ...srv.db.config,
      supabaseUrl: 'https://demo.supabase.co',
      supabaseSecretKey: 'dummy',
      supabaseStorageBucket: 'erp-attachments',
    });
    assert.equal(sbHealth.status, 'warning', 'Supabase Storage must report warning until live verified');
    const missingProdLocalHealth = checkStorageHealth({
      ...srv.db.config,
      isProduction: true,
      databaseUrl: 'postgresql://app:pw@db.example.com/db',
      supabaseUrl: '',
      supabaseSecretKey: '',
      supabaseStorageBucket: null,
      attachmentsDir: path.join(tmpAttachDir, 'does-not-exist'),
    });
    assert.equal(missingProdLocalHealth.status, 'error');
    console.log('✓ 5. Attachment storage integrity, cross-tenant block & health probes passed');

    // ── 7. Admin monitoring & storage check integration ──
    const unauthHealth = await fetch(`${srv.baseUrl}/api/admin/health`);
    assert.equal(unauthHealth.status, 401);
    const adminOverviewRes = await adminA.client.request('GET', '/api/admin/security/overview');
    assert.equal(adminOverviewRes.status, 200);
    const overview = adminOverviewRes.json as {
      storage: { status: string };
      health: { checks: Array<{ name: string; status: string }> };
      reconciliation: { classification: string; difference: string };
      auditChain: { ok: boolean };
    };
    assert.ok(overview.health.checks.some(c => c.name === 'storage'), 'health checks must include storage');
    assert.equal(overview.auditChain.ok, true, 'audit chain must verify before backup');
    assert.equal(
      overview.reconciliation.classification,
      'historical_exception',
      'INV-PEP-1001 historical exception must remain intact and honestly classified'
    );
    console.log('✓ 6. Admin health & security overview storage probe passed');

    // ── 8. Full Business Recovery Exercise (in-memory PGlite) ──
    const backupStart = Date.now();
    const backup = await createDatabaseBackup(srv.db, tmpBackupDir, 5, undefined, {
      scope: 'full',
      attachmentsDir: srv.db.config.attachmentsDir,
    });
    const backupMs = Date.now() - backupStart;

    const verify = verifyBackupIntegrity(tmpBackupDir, backup.fileName);
    assert.equal(verify.ok, true, `backup verification failed: ${verify.errors.join('; ')}`);

    const restoreStart = Date.now();
    const restore = await testRestoreBackupToIsolatedDb(tmpBackupDir, backup.fileName);
    const restoreMs = Date.now() - restoreStart;

    assert.equal(restore.ok, true, `isolated restore failed: ${restore.errors.join('; ')}`);
    assert.equal(restore.checks.checksumValid, true);
    assert.equal(restore.checks.companyIsolationValid, true);
    assert.equal(restore.checks.journalsBalanced, true);
    assert.equal(restore.checks.fifoQuantitiesNonNegative, true);
    assert.equal(restore.checks.migrationsPresent, true);
    assert.equal(restore.trialBalanceDiffUnits, '0.0000');
    assert.equal(restore.fifoNegativeLotCount, 0);

    // Check historical reconciliation & audit chain in live DB post-drill
    const liveRecon = await srv.db.withCompanyDb(companyAId, tx =>
      getInventoryReconciliationHealth(tx, companyAId)
    );
    assert.equal(liveRecon.classification, 'historical_exception');
    const liveAudit = await srv.db.withCompanyDb(companyAId, tx =>
      verifyAuditChain(tx, companyAId)
    );
    assert.equal(liveAudit.ok, true);

    console.log(
      `✓ 7. Full business recovery exercise passed (PGlite): backup=${backupMs}ms, restore=${restoreMs}ms, total=${Date.now() - startedAll}ms, trialBalanceDiff=${restore.trialBalanceDiffUnits}, fifoNeg=${restore.fifoNegativeLotCount}, rows=${JSON.stringify(restore.tableRowCounts)}`
    );
    console.log('\n✅ ALL pre-production readiness checks PASSED on in-memory PGlite.');
  } finally {
    await srv.close();
    if (prevBackupDir === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = prevBackupDir;
    if (prevPmsBackupDir === undefined) delete process.env.PMS_BACKUP_DIR;
    else process.env.PMS_BACKUP_DIR = prevPmsBackupDir;
    if (prevAttachDir === undefined) delete process.env.PMS_ATTACHMENTS_DIR;
    else process.env.PMS_ATTACHMENTS_DIR = prevAttachDir;
    if (prevCsrf === undefined) delete process.env.PMS_CSRF;
    else process.env.PMS_CSRF = prevCsrf;
    fs.rmSync(tmpBackupDir, { recursive: true, force: true });
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('❌ Pre-production readiness test failed:', err);
  process.exit(1);
});
