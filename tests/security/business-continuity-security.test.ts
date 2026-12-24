/**
 * Business Continuity, Security & Operational Accountability Regression Suite.
 *
 * Uses strictly isolated in-memory PGlite instances and a temporary backup directory
 * cleaned up in finally blocks. Never touches production or default local DB files.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { startTestServer, loginAdmin, createCookieClient } from '../helpers/testServer.ts';
import {
  clampRetention,
  createDatabaseBackup,
  getBackupStatus,
  verifyBackupIntegrity,
  testRestoreBackupToIsolatedDb,
} from '../../src/server/services/backupService.ts';
import { verifyAuditChain } from '../../src/server/audit.ts';
import { assertDownAllowed, migrateUp } from '../../db/migrator.ts';
import { csrfProtection } from '../../src/server/middleware/csrf.ts';
import { listAgreements } from '../../src/server/services/customerAgreementService.ts';
import { listSigAuthorisations } from '../../src/server/services/contractRecoveryService.ts';
import { logger } from '../../src/server/logger.ts';

async function main() {
  const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prime-erp-bc-test-'));
  const prevBackupDir = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = tmpBackupDir;
  process.env.PMS_CSRF = 'enforce';

  const srv = await startTestServer({ seedDemo: true });
  try {
    // ── 1. Backup creation, retention clamping, manifest, verify & isolated restore ──
    assert.equal(clampRetention(0), 3, 'retention 0 must clamp to minimum 3');
    assert.equal(clampRetention(-50), 3, 'negative retention must clamp to minimum 3');
    assert.equal(clampRetention(999), 100, 'huge retention must clamp to maximum 100');

    const emptyCloudStatus = getBackupStatus(tmpBackupDir, 24, {
      isCloudPostgres: true,
      companyId: 1,
    });
    assert.equal(emptyCloudStatus.ok, false, 'cloud-postgres with zero snapshots must not claim verified ok');
    assert.equal(emptyCloudStatus.status, 'external_managed_unverified');

    const { client: adminClient, csrfToken: adminCsrf } = await loginAdmin(srv.baseUrl);
    const csrfHeaders: Record<string, string> = adminCsrf ? { 'X-CSRF-Token': adminCsrf } : {};

    // HTTP backup in multi-company demo seed MUST automatically isolate to tenant-json
    const backupRes = await adminClient.request('POST', '/api/backup', {
      body: { retention: 0 },
      headers: csrfHeaders,
    });
    assert.equal(backupRes.status, 201, backupRes.text);
    const createdBackup = backupRes.json;
    assert.equal(createdBackup.retention, 3, 'server must clamp retention to min 3');
    assert.match(createdBackup.sha256, /^[0-9a-f]{64}$/, 'manifest must include SHA-256');
    assert.equal(createdBackup.format, 'tenant-json', 'multi-company HTTP backup must isolate to tenant-json');
    assert.equal(createdBackup.scope, 'tenant');

    const verifyRes = await adminClient.request(
      'POST',
      `/api/backups/${encodeURIComponent(createdBackup.fileName)}/verify`,
      { headers: csrfHeaders }
    );
    assert.equal(verifyRes.status, 200, verifyRes.text);
    assert.equal(verifyRes.json.ok, true);

    const restoreRes = await adminClient.request(
      'POST',
      `/api/backups/${encodeURIComponent(createdBackup.fileName)}/test-restore`,
      { headers: csrfHeaders }
    );
    assert.equal(restoreRes.status, 200, restoreRes.text);
    assert.equal(restoreRes.json.isolated, true);
    assert.equal(restoreRes.json.ok, true, JSON.stringify(restoreRes.json.errors));
    assert.equal(restoreRes.json.checks.checksumValid, true);
    assert.equal(restoreRes.json.checks.companyIsolationValid, true);
    assert.equal(restoreRes.json.checks.journalsBalanced, true);
    assert.equal(restoreRes.json.checks.fifoQuantitiesNonNegative, true);
    assert.equal(restoreRes.json.checks.migrationsPresent, true);
    assert.equal(restoreRes.json.trialBalanceDiffUnits, '0.0000');

    // Operator-level full PGlite tar archive + isolated restore drill
    const fullArchive = await createDatabaseBackup(srv.db, tmpBackupDir, 3, undefined, {
      scope: 'full',
      attachmentsDir: srv.db.config.attachmentsDir,
    });
    assert.equal(fullArchive.format, 'pglite-tar');
    assert.match(fullArchive.sha256, /^[0-9a-f]{64}$/);
    const fullRestore = await testRestoreBackupToIsolatedDb(tmpBackupDir, fullArchive.fileName);
    assert.equal(fullRestore.ok, true, JSON.stringify(fullRestore.errors));
    assert.equal(fullRestore.isolated, true);
    assert.equal(fullRestore.checks.journalsBalanced, true);
    assert.equal(fullRestore.checks.migrationsPresent, true);
    assert.equal(fullRestore.trialBalanceDiffUnits, '0.0000');

    // Tamper detection on a copied archive
    const tamperedName = 'pms-backup-tampered.tar';
    fs.copyFileSync(
      path.join(tmpBackupDir, fullArchive.fileName),
      path.join(tmpBackupDir, tamperedName)
    );
    const origManifest = JSON.parse(
      fs.readFileSync(path.join(tmpBackupDir, `${fullArchive.fileName}.manifest.json`), 'utf8')
    );
    fs.writeFileSync(
      path.join(tmpBackupDir, `${tamperedName}.manifest.json`),
      JSON.stringify({ ...origManifest, fileName: tamperedName, sha256: '0'.repeat(64) }),
      'utf8'
    );
    const tamperedCheck = verifyBackupIntegrity(tmpBackupDir, tamperedName);
    assert.equal(tamperedCheck.ok, false, 'tampered checksum must fail verification');
    assert.ok(tamperedCheck.errors.some(e => /SHA-256 checksum mismatch/i.test(e)));
    fs.unlinkSync(path.join(tmpBackupDir, tamperedName));
    fs.unlinkSync(path.join(tmpBackupDir, `${tamperedName}.manifest.json`));

    // Verify BACKUP_CREATED and BACKUP_RESTORE_TESTED are audited
    const summaryRes = await adminClient.request('GET', '/api/admin/audit/summary');
    assert.equal(summaryRes.status, 200);
    const critActions = summaryRes.json.critical.map((c: any) => c.action);
    assert.ok(critActions.includes('BACKUP_CREATED'), 'BACKUP_CREATED must be in critical audit summary');
    assert.ok(critActions.includes('BACKUP_RESTORE_TESTED'), 'BACKUP_RESTORE_TESTED must be in critical audit summary');

    // ── 2. Cross-tenant backup isolation & invitation account-takeover guard ──
    const tenantB = createCookieClient(srv.baseUrl);
    const regB = await tenantB.request('POST', '/api/auth/register', {
      body: {
        username: 'tenantb_admin',
        email: 'tenantb@example.test',
        password: 'TenantBPassword#2026',
        companyName: 'Tenant B Printing Ltd',
      },
    });
    assert.equal(regB.status, 201, regB.text);
    const csrfB = regB.json.csrfToken;

    // Now there are 2 active companies! Tenant B MUST NOT list/download Company 1's full .tar archive
    const listB = await tenantB.request('GET', '/api/backups');
    assert.equal(listB.status, 200);
    assert.equal(listB.json.scopeMode, 'tenant_isolated');
    assert.ok(!listB.json.backups.includes(createdBackup.fileName), 'Tenant B must not see full .tar backup');

    const dlTarB = await tenantB.request(
      'GET',
      `/api/backups/${encodeURIComponent(fullArchive.fileName)}/download`
    );
    assert.equal(dlTarB.status, 403, 'Tenant B must be blocked from downloading full multi-company tar');

    const fullReqB = await tenantB.request('POST', '/api/backup', {
      body: { scope: 'full' },
      headers: { 'X-CSRF-Token': csrfB },
    });
    assert.equal(fullReqB.status, 403, 'Tenant B must be blocked from requesting scope=full');

    // Tenant B creates its own tenant-isolated JSON backup and runs isolated restore drill
    const tenantBackupB = await tenantB.request('POST', '/api/backup', {
      body: { retention: 5 },
      headers: { 'X-CSRF-Token': csrfB },
    });
    assert.equal(tenantBackupB.status, 201, tenantBackupB.text);
    assert.equal(tenantBackupB.json.format, 'tenant-json');
    assert.equal(tenantBackupB.json.scope, 'tenant');

    const restoreB = await testRestoreBackupToIsolatedDb(tmpBackupDir, tenantBackupB.json.fileName, {
      expectedCompanyId: regB.json.activeCompany.id,
    });
    assert.equal(restoreB.ok, true, JSON.stringify(restoreB.errors));
    assert.equal(restoreB.checks.companyIsolationValid, true);
    assert.equal(restoreB.checks.journalsBalanced, true);

    // Company A cannot download Tenant B's backup (retry once if undici pooled a socket expired during 8s restore drill)
    const crossDlPath = `/api/backups/${encodeURIComponent(tenantBackupB.json.fileName)}/download`;
    let crossDl;
    try {
      crossDl = await adminClient.request('GET', crossDlPath);
    } catch {
      crossDl = await adminClient.request('GET', crossDlPath);
    }
    assert.equal(crossDl.status, 403, 'Company A must not download Company B backup');

    // Account takeover guard: Tenant B invites admin's email and tries to redeem it to reset admin's password
    const adminEmailRes = await srv.db.withSystemDb(tx =>
      tx.query<{ email: string }>(`SELECT email FROM users WHERE username = 'admin' LIMIT 1`)
    );
    const adminEmail = adminEmailRes.rows[0].email;
    const invRes = await tenantB.request('POST', '/api/invitations', {
      body: { email: adminEmail, username: 'spoofed_admin', role: 'Administrator' },
      headers: { 'X-CSRF-Token': csrfB },
    });
    assert.equal(invRes.status, 201, invRes.text);
    const acceptRes = await tenantB.request('POST', '/api/invitations/accept', {
      body: { token: invRes.json.invitation.oneTimeInviteToken, password: 'AttackerPassword#999' },
    });
    assert.equal(acceptRes.status, 409, 'invitation acceptance must refuse to overwrite existing user password');

    // ── 3. Secret redaction & atomic audit on secret rotation ──
    const intCreate = await adminClient.request('POST', '/api/admin/integrations', {
      body: { name: 'Gateway', type: 'payment', config: { secret: 'super-secret-123', endpoint: 'https://example.test' } },
      headers: csrfHeaders,
    });
    assert.equal(intCreate.status, 201, intCreate.text);
    assert.equal(intCreate.json.integration.config.secret, '[REDACTED]');
    assert.ok(!intCreate.text.includes('super-secret-123'), 'plaintext secret must never be returned');

    const intRotate = await adminClient.request(
      'POST',
      `/api/admin/integrations/${intCreate.json.integration.id}/rotate-secret`,
      { body: { secret: 'rotated-secret-456' }, headers: csrfHeaders }
    );
    assert.equal(intRotate.status, 200, intRotate.text);
    assert.equal(intRotate.json.integration.config.secret, '[REDACTED]');
    assert.ok(!intRotate.text.includes('rotated-secret-456'));

    // Non-existent integration rotation must NOT write phantom audit entry
    const beforeAuditCnt = await srv.db.withCompanyDb(1, async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM audit_log WHERE company_id = 1 AND action = 'INTEGRATION_SECRET_ROTATED'`
      );
      return Number(r.rows[0].cnt);
    });
    const badRotate = await adminClient.request(
      'POST',
      '/api/admin/integrations/999999/rotate-secret',
      { body: { secret: 'nope' }, headers: csrfHeaders }
    );
    assert.equal(badRotate.status, 404);
    const afterAuditCnt = await srv.db.withCompanyDb(1, async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM audit_log WHERE company_id = 1 AND action = 'INTEGRATION_SECRET_ROTATED'`
      );
      return Number(r.rows[0].cnt);
    });
    assert.equal(afterAuditCnt, beforeAuditCnt, 'failed secret rotation must not leave orphan audit row');

    // ── 4. Audit-log append-only enforcement & chain verification ──
    const chainRes = await adminClient.request('GET', '/api/admin/audit/verify');
    assert.equal(chainRes.status, 200, chainRes.text);
    assert.equal(chainRes.json.ok, true, JSON.stringify(chainRes.json));
    assert.ok(chainRes.json.checkedCount > 0);

    await assert.rejects(
      () =>
        srv.db.withCompanyDb(1, tx =>
          tx.query(`UPDATE audit_log SET action = 'TAMPERED' WHERE company_id = 1`)
        ),
      /append-only|immutable|cannot be updated/i,
      'audit_log must reject UPDATE via append-only trigger'
    );
    await assert.rejects(
      () =>
        srv.db.withCompanyDb(1, tx =>
          tx.query(`DELETE FROM audit_log WHERE company_id = 1`)
        ),
      /append-only|immutable|cannot be/i,
      'audit_log must reject DELETE via append-only trigger'
    );

    // Verify verifyAuditChain detects forged link in an isolated mock executor
    const mockTx = {
      exec: async () => {},
      query: async () => ({
        rows: [
          { id: 1, sha256_hash: 'a'.repeat(64), prev_hash: null },
          { id: 2, sha256_hash: 'b'.repeat(64), prev_hash: 'c'.repeat(64) },
        ],
      }),
    };
    const forged = await verifyAuditChain(mockTx as any, 1);
    assert.equal(forged.ok, false);
    assert.equal(forged.brokenLinkCount, 1);
    assert.equal(forged.firstBrokenId, 2);

    // ── 5. CSRF rejects client-supplied x-session-id spoofing ──
    let nextCalled = false;
    let csrfStatus = 0;
    const fakeReq: any = {
      method: 'POST',
      path: '/api/invoices',
      headers: { 'x-session-id': 'spoofed-1', 'x-csrf-token': 'invalid' },
      body: {},
    };
    const fakeRes: any = {
      status(code: number) {
        csrfStatus = code;
        return this;
      },
      json() {
        return this;
      },
    };
    csrfProtection(fakeReq, fakeRes, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(csrfStatus, 403, 'CSRF must reject spoofed x-session-id without req.auth.sessionId');

    // ── 6. Path traversal blocked on SlowBooks migration route ──
    const travRes = await adminClient.request('POST', '/api/migrations/slowbooks/dry-run', {
      body: { sourceFilePath: '../../etc/passwd' },
      headers: csrfHeaders,
    });
    assert.equal(travRes.status, 400, 'path traversal in sourceFilePath must be rejected');

    // ── 7. Empty allowedBranchIds fails CLOSED (zero rows) ──
    await srv.db.withCompanyDb(1, async tx => {
      const ag = await listAgreements(tx, 1, { allowedBranchIds: [] });
      assert.equal(ag.length, 0, 'empty allowedBranchIds must return zero agreements');
      const sig = await listSigAuthorisations(tx, 1, { allowedBranchIds: [] });
      assert.equal(sig.length, 0, 'empty allowedBranchIds must return zero SIG records');
    });

    // ── 8. System health, migrations parity & INV-PEP-1001 historical exception classification ──
    const overviewRes = await adminClient.request('GET', '/api/admin/security/overview');
    assert.equal(overviewRes.status, 200, overviewRes.text);
    assert.equal(overviewRes.json.migrations.ok, true);
    assert.equal(overviewRes.json.auditChain.ok, true);
    assert.equal(overviewRes.json.reconciliation.classification, 'historical_exception');
    assert.equal(overviewRes.json.reconciliation.difference, '2150.0000');
    assert.ok(Array.isArray(overviewRes.json.categories.unresolvedHistoricalExceptions));
    assert.equal(overviewRes.json.categories.unresolvedHistoricalExceptions.length, 1);
    assert.equal(overviewRes.json.categories.confirmedDiscrepancies.length, 0);
    assert.ok(overviewRes.json.offlineCapabilities.requiresConnection.length >= 3);

    // ── 9. Protected migration down guard & transactional rollback check ──
    assert.throws(() => assertDownAllowed('0087'), /Protected migration 0087/);
    assert.throws(() => assertDownAllowed('0088'), /Protected migration 0088/);

    const isoPg = new PGlite();
    try {
      await isoPg.waitReady;
      await migrateUp(isoPg);
      await assert.rejects(async () => {
        await isoPg.exec('BEGIN; CREATE TABLE __should_rollback (id int); SELECT * FROM nonexistent_table_xyz; COMMIT;');
      });
      await isoPg.exec('ROLLBACK;');
      const checkTbl = await isoPg.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM pg_tables WHERE schemaname = 'public' AND tablename = '__should_rollback'`
      );
      assert.equal(Number(checkTbl.rows[0].cnt), 0, 'failed DDL inside transaction must roll back cleanly');
    } finally {
      await isoPg.close();
    }

    // ── 10. Password change revokes prior sessions & failed login lockout + audit ──
    const userSession1 = createCookieClient(srv.baseUrl);
    let login1;
    try {
      login1 = await userSession1.request('POST', '/api/auth/login', {
        body: { identifier: 'tenantb_admin', password: 'TenantBPassword#2026' },
      });
    } catch {
      login1 = await userSession1.request('POST', '/api/auth/login', {
        body: { identifier: 'tenantb_admin', password: 'TenantBPassword#2026' },
      });
    }
    assert.equal(login1.status, 200);
    const changeRes = await userSession1.request('POST', '/api/auth/change-password', {
      body: { currentPassword: 'TenantBPassword#2026', newPassword: 'TenantBNewPassword#2027' },
      headers: { 'X-CSRF-Token': login1.json.csrfToken },
    });
    assert.equal(changeRes.status, 200, changeRes.text);
    const staleStatus = await tenantB.request('GET', '/api/backups');
    assert.equal(staleStatus.status, 401, 'old session must be revoked immediately after password change');

    // Failed login triggers FAILED_LOGIN audit and lockout (429) on 6th attempt
    const bruteClient = createCookieClient(srv.baseUrl);
    for (let i = 0; i < 5; i++) {
      const bad = await bruteClient.request('POST', '/api/auth/login', {
        body: { identifier: 'tenantb_admin', password: 'WrongPassword!' },
      });
      assert.equal(bad.status, 401);
    }
    const locked = await bruteClient.request('POST', '/api/auth/login', {
      body: { identifier: 'tenantb_admin', password: 'TenantBNewPassword#2027' },
    });
    assert.equal(locked.status, 429, '6th login attempt must trigger lockout');

    const tenantBAuditActions = await srv.db.withCompanyDb(regB.json.activeCompany.id, async tx => {
      const r = await tx.query<{ action: string }>(
        `SELECT DISTINCT action FROM audit_log WHERE company_id = $1`,
        [regB.json.activeCompany.id]
      );
      return r.rows.map(x => x.action);
    });
    assert.ok(tenantBAuditActions.includes('FAILED_LOGIN'));
    assert.ok(tenantBAuditActions.includes('FAILED_LOGIN_LOCKED'));
    assert.ok(tenantBAuditActions.includes('PASSWORD_CHANGED'));

    // Logger redaction sanity check
    const origLog = console.log;
    let captured = '';
    console.log = (s: string) => {
      captured = s;
    };
    try {
      logger.info('redaction_test', { apiKey: 'ak-123', totp: '123456', bankAccount: '999888', safe: 'ok' });
    } finally {
      console.log = origLog;
    }
    assert.ok(captured.includes('"safe":"ok"'));
    assert.ok(!captured.includes('ak-123'));
    assert.ok(!captured.includes('123456'));
    assert.ok(!captured.includes('999888'));

    console.log('✅ Business continuity, security & accountability tests passed');
  } finally {
    delete process.env.PMS_CSRF;
    if (prevBackupDir === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = prevBackupDir;
    await srv.close();
    try {
      fs.rmSync(tmpBackupDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
