import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createCookieClient } from '../helpers/testServer.ts';

test('route hardening: invalid numeric IDs return 400 and health stays sanitized', async () => {
  process.env.PMS_CSRF = 'enforce';
  const srv = await startTestServer();
  try {
    const anon = createCookieClient(srv.baseUrl);

    // 1. Health endpoint returns clean public payload without internal error strings
    const health = await anon.request('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json?.status, 'ok');
    assert.equal(health.json?.database, 'ok');
    assert.equal(health.json?.error, undefined);

    // 2. Unauthenticated requests rejected
    const unauth = await anon.request('GET', '/api/quotes/abc');
    assert.equal(unauth.status, 401);

    // 3. Authenticate as administrator
    const client = createCookieClient(srv.baseUrl);
    const login = await client.request('POST', '/api/auth/login', {
      body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
    });
    assert.equal(login.status, 200, `login failed: ${JSON.stringify(login.json)}`);
    const csrfToken = login.json?.csrfToken;
    assert.ok(csrfToken, 'expected csrfToken from login');

    // 4. Invalid non-numeric / zero / negative path IDs return 400
    const getChecks: string[] = [
      '/api/quotes/abc',
      '/api/quotes/0',
      '/api/banking/accounts/abc/gl-drilldown',
      '/api/customers/abc/contacts',
      '/api/fixed-assets/abc',
      '/api/leave/balances/-5',
      '/api/payroll/runs/abc/payslips/1',
      '/api/payroll/runs/1/payslips/abc',
      '/api/ai/conversations/abc/messages',
      '/api/migrations/slowbooks/batches/abc',
    ];

    for (const url of getChecks) {
      const r = await client.request('GET', url);
      assert.equal(r.status, 400, `Expected 400 for GET ${url}, got ${r.status}: ${JSON.stringify(r.json)}`);
      assert.ok(r.json?.error, `Expected error message for GET ${url}`);
    }

    const mutChecks: Array<{ method: 'POST' | 'DELETE'; url: string; body?: any }> = [
      { method: 'POST', url: '/api/accounting/journals/abc/approval', body: { action: 'approve' } },
      { method: 'POST', url: '/api/production/jobs/0/move-stage', body: { stage: 'printing' } },
      { method: 'DELETE', url: '/api/inventory/lots/abc' },
      { method: 'POST', url: '/api/admin/integrations/abc/rotate-secret' },
      { method: 'POST', url: '/api/leave/requests/-1/approve' },
    ];

    for (const chk of mutChecks) {
      const r = await client.request(chk.method, chk.url, {
        body: chk.body,
        headers: { 'X-CSRF-Token': csrfToken },
      });
      assert.equal(r.status, 400, `Expected 400 for ${chk.method} ${chk.url}, got ${r.status}: ${JSON.stringify(r.json)}`);
      assert.ok(r.json?.error, `Expected error message for ${chk.method} ${chk.url}`);
    }
  } finally {
    delete process.env.PMS_CSRF;
    await srv.close();
  }
});
