import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig, resolveDatabaseSsl } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { generateCsrfToken, validateCsrfToken } from '../../src/server/middleware/csrf.ts';
import { createDatabaseBackup, getBackupStatus, listBackups } from '../../src/server/services/backupService.ts';

async function httpJson(
  baseUrl: string,
  method: string,
  pathname: string,
  options: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; headers: Headers; json: any; setCookie: string | null }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.cookie ? { Cookie: options.cookie } : {}),
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const setCookieHeader = res.headers.get('set-cookie');
  const setCookie = setCookieHeader ? setCookieHeader.split(';')[0] : null;
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, setCookie };
}

async function main() {
  console.log('=== Web Multi-Tenancy, Cloud SSL, Stateless CSRF & Tenant Backup Suite ===\n');

  // 1. Database SSL mode resolution for Supabase / Cloud PG vs localhost
  assert.deepEqual(
    resolveDatabaseSsl('postgresql://postgres:pw@db.xyz.supabase.co:5432/postgres', 'auto'),
    { rejectUnauthorized: false }
  );
  assert.equal(resolveDatabaseSsl('postgresql://postgres:pw@localhost:5432/pms', 'auto'), false);
  assert.equal(
    resolveDatabaseSsl('postgresql://postgres:pw@db.xyz.supabase.co:5432/postgres', 'disable'),
    false
  );
  assert.deepEqual(resolveDatabaseSsl('postgresql://postgres:pw@localhost:5432/pms', 'require'), {
    rejectUnauthorized: false,
  });
  console.log('  [PASS] resolveDatabaseSsl handles Supabase, localhost, disable, and require modes');

  // 2. Stateless HMAC CSRF tokens
  const secret = 'test-stateless-csrf-secret';
  const csrfA = generateCsrfToken('session-a', secret);
  assert.equal(validateCsrfToken('session-a', csrfA, secret), true);
  assert.equal(validateCsrfToken('session-b', csrfA, secret), false, 'Wrong session must reject CSRF token');
  assert.equal(validateCsrfToken('session-a', `${csrfA.slice(0, -1)}x`, secret), false, 'Tampered HMAC must reject');
  console.log('  [PASS] Stateless HMAC CSRF tokens bind to session and reject tampering');

  // 3. Multi-tab per-request X-Company-Id isolation + tenant JSON backup isolation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-web-mt-'));
  const baseCfg = loadServerConfig();
  const testCfg = {
    ...baseCfg,
    nodeEnv: 'test',
    isProduction: false,
    attachmentsDir: path.join(tmpDir, 'attachments'),
  };

  const db: ServerDatabase = await createServerDatabase(testCfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);

  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Sign in as admin (member of Company 1 & Company 2) and register an outsider in Company 3
    const loginAdmin = await httpJson(baseUrl, 'POST', '/api/auth/login', {
      body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginAdmin.status, 200);
    const sharedCookie = loginAdmin.setCookie!;
    assert.ok(sharedCookie);
    assert.equal(loginAdmin.json.activeCompany.id, 1);

    const regOutsider = await httpJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        username: 'cloud_outsider',
        email: 'outsider@cloudpress.zm',
        displayName: 'Cloud Outsider',
        password: 'StrongPassword#2026',
        companyName: 'Cloud Press 3',
      },
    });
    assert.equal(regOutsider.status, 201);
    const compCId = Number(regOutsider.json.activeCompany.id);
    assert.ok(compCId > 2);

    // Tab 2 switches to Company 2 using tabOnly: true so Tab 1's Company 1 context is NOT overwritten
    const tab2Switch = await httpJson(baseUrl, 'POST', '/api/auth/switch-company', {
      cookie: sharedCookie,
      body: { companyId: 2, tabOnly: true },
    });
    assert.equal(tab2Switch.status, 200);
    assert.equal(tab2Switch.json.activeCompany.id, 2);

    // Concurrent reads across Tab 1 (X-Company-Id: 1) and Tab 2 (X-Company-Id: 2) sharing the same cookie
    const [tab1Invoices, tab2Invoices, tab1Status, tab2Status, defaultStatus] = await Promise.all([
      httpJson(baseUrl, 'GET', '/api/invoices', { cookie: sharedCookie, headers: { 'X-Company-Id': '1' } }),
      httpJson(baseUrl, 'GET', '/api/invoices', { cookie: sharedCookie, headers: { 'X-Company-Id': '2' } }),
      httpJson(baseUrl, 'GET', '/api/auth/status', { cookie: sharedCookie, headers: { 'X-Company-Id': '1' } }),
      httpJson(baseUrl, 'GET', '/api/auth/status', { cookie: sharedCookie, headers: { 'X-Company-Id': '2' } }),
      httpJson(baseUrl, 'GET', '/api/auth/status', { cookie: sharedCookie }),
    ]);

    assert.equal(tab1Invoices.status, 200);
    assert.equal(tab2Invoices.status, 200);
    assert.ok(tab1Invoices.json.invoices.some((i: any) => i.invoice_number === 'INV-PEP-1001'));
    assert.ok(!tab1Invoices.json.invoices.some((i: any) => i.invoice_number === 'INV-CB-9001'));
    assert.ok(tab2Invoices.json.invoices.some((i: any) => i.invoice_number === 'INV-CB-9001'));
    assert.ok(!tab2Invoices.json.invoices.some((i: any) => i.invoice_number === 'INV-PEP-1001'));

    assert.equal(tab1Status.json.activeCompany.id, 1);
    assert.equal(tab2Status.json.activeCompany.id, 2);
    assert.equal(defaultStatus.json.activeCompany.id, 1, 'tabOnly switch must not overwrite session default');
    console.log('  [PASS] Concurrent tabs sharing one cookie stay isolated via X-Company-Id without mutating each other');

    // Unauthorized X-Company-Id & mismatch rejection without killing valid cookie
    const forgedTab = await httpJson(baseUrl, 'GET', '/api/invoices', {
      cookie: sharedCookie,
      headers: { 'X-Company-Id': String(compCId) },
    });
    assert.equal(forgedTab.status, 403);
    assert.equal(forgedTab.setCookie, null, '403 cross-tenant header check must not wipe the session cookie');

    const malformedTab = await httpJson(baseUrl, 'GET', '/api/invoices', {
      cookie: sharedCookie,
      headers: { 'X-Company-Id': 'abc' },
    });
    assert.equal(malformedTab.status, 403);

    const queryMismatch = await httpJson(baseUrl, 'GET', '/api/invoices?companyId=2', {
      cookie: sharedCookie,
      headers: { 'X-Company-Id': '1' },
    });
    assert.equal(queryMismatch.status, 403);

    const validAfter403 = await httpJson(baseUrl, 'GET', '/api/invoices', {
      cookie: sharedCookie,
      headers: { 'X-Company-Id': '1' },
    });
    assert.equal(validAfter403.status, 200);
    console.log('  [PASS] Unauthorized/mismatched X-Company-Id rejected (403) while keeping valid session intact');

    // Cloud PostgreSQL mode logical tenant JSON backup isolation
    const cloudLikeDb: ServerDatabase = {
      ...db,
      pg: new Proxy(db.pg, {
        get(target, prop) {
          if (prop === 'dumpDataDir') return undefined;
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
    };
    const backupDir = path.join(tmpDir, 'backups');
    const b1 = await createDatabaseBackup(cloudLikeDb, backupDir, 10, 1);
    const b2 = await createDatabaseBackup(cloudLikeDb, backupDir, 10, 2);
    assert.equal(b1.format, 'tenant-json');
    assert.equal(b2.format, 'tenant-json');

    const snap1 = JSON.parse(fs.readFileSync(b1.filePath, 'utf8'));
    const snap2 = JSON.parse(fs.readFileSync(b2.filePath, 'utf8'));
    assert.equal(snap1.companyId, 1);
    assert.equal(snap2.companyId, 2);
    assert.ok(snap1.tables.invoices.some((i: any) => i.invoice_number === 'INV-PEP-1001'));
    assert.ok(!snap1.tables.invoices.some((i: any) => i.invoice_number === 'INV-CB-9001'));
    assert.ok(snap2.tables.invoices.some((i: any) => i.invoice_number === 'INV-CB-9001'));
    assert.ok(!snap2.tables.invoices.some((i: any) => i.invoice_number === 'INV-PEP-1001'));

    assert.deepEqual(listBackups(backupDir, 1), [b1.fileName]);
    assert.deepEqual(listBackups(backupDir, 2), [b2.fileName]);
    assert.equal(getBackupStatus(backupDir, 24, { isCloudPostgres: true, companyId: 1 }).ok, true);
    console.log('  [PASS] Cloud Postgres logical JSON backups are strictly tenant-scoped');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
