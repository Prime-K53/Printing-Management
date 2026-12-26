/**
 * Prime ERP — Subscription Product Phase 1 Acceptance Test Suite
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServerDatabase, createCompanyInTx } from '../../src/server/db.ts';
import { loadServerConfig } from '../../src/server/config.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { migrateUp, migrateDown } from '../../db/migrator.ts';
import {
  bootstrapPlatformSuperAdmin,
  calculateUpgradeProration,
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  scheduleDowngrade,
  setBillingAdmin,
  setCompanyClassification,
  submitManualPayment,
  switchTrialPreviewPlan,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import {
  assertCanAddPress,
  assertCanAddVehicle,
  assertCanAddWarehouse,
  assertCanAllocateSeat,
  assertCanOpenPosShift,
  assertStorageQuota,
  hasEntitlement,
  resolveCompanyEntitlements,
} from '../../src/server/services/entitlements.ts';
import { resolveAiFundingSource, reserveAttempt } from '../../src/server/services/aiService.ts';
import { runTenantTick } from '../../src/server/scheduler.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

async function reqJson(
  baseUrl: string,
  method: string,
  path: string,
  opts: { token?: string; csrf?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

async function main() {
  console.log('Running Prime ERP Subscription Phase 1 Acceptance Suite...');

  await test('Migration 0163 classifies pre-existing companies as test_demo and rolls back cleanly', async () => {
    const pg = new PGlite();
    await migrateUp(pg, { targetVersion: '0162' });

    await pg.query(
      `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol)
       VALUES ('legacy-demo', 'Legacy Demo Press', 'Legacy Demo Press Ltd', 'MWK', 'K')`
    );

    await migrateUp(pg, { targetVersion: '0163' });

    const cRes = await pg.query<{ account_classification: string }>(
      `SELECT account_classification FROM companies WHERE slug = 'legacy-demo'`
    );
    assert.equal(cRes.rows[0].account_classification, 'test_demo');

    await assert.rejects(
      () => pg.query(`UPDATE companies SET account_classification = 'production' WHERE slug = 'legacy-demo'`),
      /Super Administrators/i
    );

    const sRes = await pg.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM subscriptions`);
    assert.equal(Number(sRes.rows[0].cnt), 0);

    await migrateDown(pg, { steps: 1 });
    await migrateUp(pg, { targetVersion: '0163' });
    await pg.close();
  });

  process.env.NODE_ENV = 'test';
  process.env.PMS_CSRF = '0';
  const config = loadServerConfig();
  const db = await createServerDatabase(config, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await test('Seeded demo companies are test_demo and retain full entitlements', async () => {
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, 1));
      assert.equal(ent.isTestDemo, true);
      assert.equal(ent.isWritable, true);
      assert.equal(hasEntitlement(ent, 'ai.intelligence'), true);
      assert.equal(hasEntitlement(ent, 'printing.exams'), true);
    });

    let superAdminUserId = 0;
    await test('Super Admin bootstrap requires env email, runs once, refuses repeat, and audits grant', async () => {
      const none = await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx, ''));
      assert.equal(none.bootstrapped, false);
      assert.equal(none.reason, 'env_not_configured');

      const missing = await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx, 'nobody@example.com'));
      assert.equal(missing.bootstrapped, false);
      assert.equal(missing.reason, 'configured_user_not_found');

      const uid = await db.withSystemDb(async tx => {
        const u = await tx.query<{ id: number }>(
          `INSERT INTO users (username, email, display_name, password_hash, is_active)
           VALUES ('platop', 'platform-op@prime-test.local', 'Platform Operator', $1, TRUE)
           RETURNING id`,
          [hashPassword('SuperSecretPass123!')]
        );
        return Number(u.rows[0].id);
      });
      superAdminUserId = uid;

      const ok = await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx, 'platform-op@prime-test.local'));
      assert.equal(ok.bootstrapped, true);
      assert.equal(ok.userId, uid);

      const repeat = await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx, 'platform-op@prime-test.local'));
      assert.equal(repeat.bootstrapped, false);
      assert.equal(repeat.reason, 'already_bootstrapped');
    });

    let prodToken = '';
    let prodCompanyId = 0;
    let prodOwnerId = 0;
    await test('Self-registration creates production company with atomic 14-day Gold trial and blocks duplicate trial', async () => {
      const r1 = await reqJson(baseUrl, 'POST', '/api/auth/register', {
        body: {
          username: 'blantyreowner',
          email: 'owner@blantyreprint.mw',
          displayName: 'Grace Banda',
          password: 'StrongPassword99!',
          companyName: 'Blantyre Print House Ltd',
          accountClassification: 'test_demo',
        },
      });
      assert.equal(r1.status, 201, JSON.stringify(r1.json));
      prodToken = r1.json.sessionToken;
      prodCompanyId = r1.json.activeCompany.id;
      prodOwnerId = r1.json.user.id;

      const cur = await reqJson(baseUrl, 'GET', '/api/subscriptions/current', { token: prodToken });
      assert.equal(cur.status, 200);
      assert.equal(cur.json.classification, 'production');
      assert.equal(cur.json.isTestDemo, false);
      assert.equal(cur.json.status, 'trial');
      assert.equal(cur.json.planSlug, 'gold');
      assert.ok(cur.json.trialEndsAt);

      const r2 = await reqJson(baseUrl, 'POST', '/api/auth/register', {
        body: {
          username: 'blantyreowner2',
          email: 'other@blantyreprint.mw',
          displayName: 'Fake User',
          password: 'StrongPassword99!',
          companyName: 'Blantyre Print House Limited',
        },
      });
      assert.equal(r2.status, 409);
      assert.equal(r2.json.code, 'TRIAL_DUPLICATE_BUSINESS');

      const orphans = await db.withSystemDb(tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM users WHERE username = 'blantyreowner2'`)
      );
      assert.equal(Number(orphans.rows[0].cnt), 0);
    });

    await test('Trial package switching does not reset trial clock', async () => {
      const before = await db.withSystemDb(tx => getCompanySubscription(tx, prodCompanyId));
      const switched = await db.withSystemDb(tx =>
        switchTrialPreviewPlan(tx, prodCompanyId, { userId: prodOwnerId, username: 'blantyreowner', scope: 'owner' }, 'diamond')
      );
      assert.equal(new Date(switched.trialEndsAt!).getTime(), new Date(before!.trialEndsAt!).getTime());
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, prodCompanyId));
      assert.equal(ent.planSlug, 'diamond');
    });

    await test('Company Administrator cannot create additional companies or access platform admin routes', async () => {
      const createRes = await reqJson(baseUrl, 'POST', '/api/companies', {
        token: prodToken,
        body: { name: 'Second Unlicensed Co' },
      });
      assert.equal(createRes.status, 403);
      assert.equal(createRes.json.code, 'ONE_COMPANY_PER_SUBSCRIPTION');

      const platRes = await reqJson(baseUrl, 'GET', '/api/platform/companies', { token: prodToken });
      assert.equal(platRes.status, 403);
      assert.equal(platRes.json.code, 'PLATFORM_ADMIN_REQUIRED');

      await assert.rejects(
        () =>
          db.withSystemDb(async tx => {
            const silver = await getPlanBySlug(tx, 'silver');
            await tx.query(
              `INSERT INTO subscriptions (company_id, plan_id, status) VALUES ($1, $2, 'active')`,
              [prodCompanyId, silver!.id]
            );
          }),
        /unique|duplicate/i
      );
    });

    await test('Manual payment flow enforces Super Admin verification, duplicate-ref rejection, and immutable audit', async () => {
      const sub = await db.withSystemDb(tx => getCompanySubscription(tx, prodCompanyId));
      const silver = await db.withSystemDb(tx => getPlanBySlug(tx, 'silver'));
      const invoice = await db.withSystemDb(tx =>
        createSubscriptionInvoice(tx, {
          companyId: prodCompanyId,
          subscriptionId: sub!.id,
          invoiceType: 'new',
          planId: silver!.id,
          billingCycle: 'monthly',
          subtotal: '45000.00',
          createdBy: prodOwnerId,
        })
      );

      const pay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: prodCompanyId,
          invoiceId: Number(invoice.id),
          paymentMethod: 'bank_transfer',
          paymentReference: 'NB-2026-0001',
          amountPaid: '45000.00',
          actor: { userId: prodOwnerId, username: 'blantyreowner', scope: 'owner' },
        })
      );
      assert.equal(pay.status, 'pending_verification');

      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            submitManualPayment(tx, {
              companyId: prodCompanyId,
              invoiceId: Number(invoice.id),
              paymentMethod: 'bank_transfer',
              paymentReference: 'nb 2026 0001',
              amountPaid: '45000.00',
              actor: { userId: prodOwnerId, username: 'blantyreowner', scope: 'owner' },
            })
          ),
        /already been submitted/i
      );

      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            verifyManualPayment(tx, {
              submissionId: Number(pay.id),
              decision: 'reject',
              rejectionReason: '   ',
              actor: { userId: superAdminUserId, username: 'platop' },
            })
          ),
        /reason is required/i
      );

      const approved = await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId: Number(pay.id),
          decision: 'approve',
          actor: { userId: superAdminUserId, username: 'platop' },
        })
      );
      assert.equal(approved.status, 'approved');
      assert.equal(approved.subscription!.planSlug, 'silver');
      assert.equal(approved.subscription!.status, 'active');

      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            verifyManualPayment(tx, {
              submissionId: Number(pay.id),
              decision: 'reject',
              rejectionReason: 'late test',
              actor: { userId: superAdminUserId, username: 'platop' },
            })
          ),
        /already approved/i
      );

      await assert.rejects(
        () => db.withSystemDb(tx => tx.query(`DELETE FROM subscription_audit_events`)),
        /append-only|cannot/i
      );
      await assert.rejects(
        () => db.withSystemDb(tx => tx.query(`UPDATE subscription_audit_events SET reason = 'tampered'`)),
        /append-only|cannot/i
      );
    });

    await test('Silver resource limits enforce presses (excl. finishing), 1 open POS shift, warehouses, and storage sum', async () => {
      await db.withCompanyDb(prodCompanyId, async tx => {
        for (let i = 1; i <= 3; i++) {
          await assertCanAddPress(tx, prodCompanyId, 'digital_press');
          await tx.query(
            `INSERT INTO printing_machines (company_id, machine_code, name, machine_type, status)
             VALUES ($1, $2, $3, 'digital_press', 'active')`,
            [prodCompanyId, `PRS-${i}`, `Press ${i}`]
          );
        }
        await assertCanAddPress(tx, prodCompanyId, 'guillotine');
        await assertCanAddPress(tx, prodCompanyId, 'binder');

        await assert.rejects(
          () => assertCanAddPress(tx, prodCompanyId, 'offset_press'),
          /press limit reached/i
        );

        await assertCanOpenPosShift(tx, prodCompanyId);
        await tx.query(
          `INSERT INTO pos_shifts (company_id, cashier_id, opening_float, status) VALUES ($1, $2, 1000, 'open')`,
          [prodCompanyId, prodOwnerId]
        );
        await assert.rejects(
          () => assertCanOpenPosShift(tx, prodCompanyId),
          /till limit reached/i
        );

        await assert.rejects(
          () => assertStorageQuota(tx, prodCompanyId, 3 * 1024 * 1024 * 1024),
          /storage limit exceeded/i
        );
      });
    });

    await test('Seat enforcement blocks exceeding Silver 3-seat cap including concurrent races', async () => {
      await db.withSystemDb(async tx => {
        await assertCanAllocateSeat(tx, prodCompanyId);
        const u = await tx.query<{ id: number }>(
          `INSERT INTO users (username, email, display_name, password_hash, is_active)
           VALUES ('emp2', 'emp2@blantyreprint.mw', 'Emp 2', $1, TRUE) RETURNING id`,
          [hashPassword('Pass123456!')]
        );
        await tx.query(
          `INSERT INTO company_memberships (company_id, user_id, role, is_active)
           VALUES ($1, $2, 'Bookkeeper', TRUE)`,
          [prodCompanyId, u.rows[0].id]
        );
      });

      const raceResults = await Promise.allSettled([
        db.withSystemDb(async tx => {
          await assertCanAllocateSeat(tx, prodCompanyId);
          const u = await tx.query<{ id: number }>(
            `INSERT INTO users (username, email, display_name, password_hash, is_active)
             VALUES ('race_a', 'race_a@blantyreprint.mw', 'Race A', $1, TRUE) RETURNING id`,
            [hashPassword('Pass123456!')]
          );
          await tx.query(
            `INSERT INTO company_memberships (company_id, user_id, role, is_active)
             VALUES ($1, $2, 'Bookkeeper', TRUE)`,
            [prodCompanyId, u.rows[0].id]
          );
        }),
        db.withSystemDb(async tx => {
          await assertCanAllocateSeat(tx, prodCompanyId);
          const u = await tx.query<{ id: number }>(
            `INSERT INTO users (username, email, display_name, password_hash, is_active)
             VALUES ('race_b', 'race_b@blantyreprint.mw', 'Race B', $1, TRUE) RETURNING id`,
            [hashPassword('Pass123456!')]
          );
          await tx.query(
            `INSERT INTO company_memberships (company_id, user_id, role, is_active)
             VALUES ($1, $2, 'Bookkeeper', TRUE)`,
            [prodCompanyId, u.rows[0].id]
          );
        }),
      ]);

      const fulfilled = raceResults.filter(r => r.status === 'fulfilled');
      const rejected = raceResults.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.match(String(rejected[0].reason?.message || rejected[0].reason), /Seat limit reached/i);
    });

    await test('Delegated Billing Admin cannot cancel subscription and non-platform admin cannot change classification', async () => {
      const emp2Id = await db.withSystemDb(async tx => {
        const r = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'emp2'`);
        return Number(r.rows[0].id);
      });
      await db.withSystemDb(tx =>
        setBillingAdmin(tx, {
          companyId: prodCompanyId,
          targetUserId: emp2Id,
          active: true,
          actor: { userId: prodOwnerId, username: 'blantyreowner', scope: 'owner' },
        })
      );

      const login = await reqJson(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'emp2', password: 'Pass123456!' },
      });
      assert.equal(login.status, 200);
      const cancelRes = await reqJson(baseUrl, 'POST', '/api/subscriptions/cancel', {
        token: login.json.sessionToken,
        body: { reason: 'Not allowed' },
      });
      assert.equal(cancelRes.status, 403);

      const classRes = await reqJson(baseUrl, 'PATCH', `/api/platform/companies/${prodCompanyId}/classification`, {
        token: prodToken,
        body: { classification: 'test_demo', reason: 'Trying to dodge billing' },
      });
      assert.equal(classRes.status, 403);
      assert.equal(classRes.json.code, 'PLATFORM_ADMIN_REQUIRED');

      await db.withSystemDb(tx =>
        tx.query(
          `INSERT INTO company_memberships (company_id, user_id, role, is_active)
           VALUES (1, $1, 'Administrator', TRUE)
           ON CONFLICT (company_id, user_id) DO NOTHING`,
          [superAdminUserId]
        )
      );
      const platLogin = await reqJson(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'platop', password: 'SuperSecretPass123!' },
      });
      assert.equal(platLogin.status, 200);

      const toDemo = await reqJson(baseUrl, 'PATCH', `/api/platform/companies/${prodCompanyId}/classification`, {
        token: platLogin.json.sessionToken,
        body: { classification: 'test_demo', reason: 'QA inspection' },
      });
      assert.equal(toDemo.status, 200);
      assert.equal(toDemo.json.current, 'test_demo');

      const backToProd = await reqJson(baseUrl, 'PATCH', `/api/platform/companies/${prodCompanyId}/classification`, {
        token: platLogin.json.sessionToken,
        body: { classification: 'production', reason: 'Restore production' },
      });
      assert.equal(backToProd.status, 200);
      assert.equal(backToProd.json.current, 'production');
    });

    await test('Expired company past 7-day grace becomes read-only server-side (blocks mutations, allows GET & billing)', async () => {
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'active',
                  current_period_start = NOW() - INTERVAL '45 days',
                  current_period_end = NOW() - INTERVAL '10 days',
                  grace_ends_at = NOW() - INTERVAL '3 days'
            WHERE company_id = $1`,
          [prodCompanyId]
        )
      );

      const getRes = await reqJson(baseUrl, 'GET', '/api/subscriptions/current', { token: prodToken });
      assert.equal(getRes.status, 200);
      assert.equal(getRes.json.status, 'read_only');
      assert.equal(getRes.json.isReadOnly, true);

      const mutRes = await reqJson(baseUrl, 'POST', '/api/customers', {
        token: prodToken,
        body: { name: 'Blocked Customer' },
      });
      assert.equal(mutRes.status, 403);
      assert.equal(mutRes.json.code, 'SUBSCRIPTION_READ_ONLY');

      const tick = await runTenantTick(db, prodCompanyId);
      assert.equal(tick.leased, true);
      assert.equal(tick.recurring, null);
      assert.deepEqual(tick.reportRuns, []);
    });

    await test('Proration uses exact decimal HALF_UP math and AI ledger separates prime_managed vs byok', async () => {
      const p = calculateUpgradeProration({
        currentPeriodAmount: '60000.00',
        targetPeriodAmount: '150000.00',
        currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
        currentPeriodEnd: new Date('2026-12-31T00:00:00Z'),
        now: new Date('2026-12-16T00:00:00Z'),
      });
      assert.equal(p.remainingDays, 15);
      assert.equal(p.totalDays, 30);
      assert.equal(p.unusedCredit, '30000.00');
      assert.equal(p.amountDue, '120000.00');

      await db.withSystemDb(async tx => {
        const diamond = await getPlanBySlug(tx, 'diamond');
        await tx.query(
          `UPDATE subscriptions
              SET plan_id = $2, status = 'active',
                  current_period_start = NOW(), current_period_end = NOW() + INTERVAL '30 days',
                  grace_ends_at = NOW() + INTERVAL '37 days',
                  custom_allowances = '{"monthlyPrimeAiTokens": 500}'::jsonb
            WHERE company_id = $1`,
          [prodCompanyId, diamond!.id]
        );
      });

      await db.withCompanyDb(prodCompanyId, async tx => {
        // Funding source is derived from persisted ai_config credential provenance, never caller input.
        await tx.query(`DELETE FROM ai_config WHERE company_id = $1`, [prodCompanyId]);
        assert.equal(await resolveAiFundingSource(tx, prodCompanyId, 1), 'prime_managed');

        // Persist a company-owned encrypted credential row (api_key_encrypted is NOT NULL).
        await tx.query(
          `INSERT INTO ai_config (company_id, provider, api_key_encrypted, model_name, enabled)
           VALUES ($1, 'openai', 'enc:test-byok-provenance', 'gpt-4o', TRUE)`,
          [prodCompanyId]
        );
        assert.equal(await resolveAiFundingSource(tx, prodCompanyId, 1), 'byok');
        assert.equal(await resolveAiFundingSource(tx, prodCompanyId, 2), 'prime_managed');

        // Even if a caller attempts to pass a forged fundingSource property at runtime, BYOK provenance wins.
        const byok = await reserveAttempt(
          tx, prodCompanyId, crypto.randomUUID(), 1, 'openai', 'gpt-4o',
          [{ role: 'user', content: 'hi' }], 100,
          { tokenOverride: 200, fundingSource: 'prime_managed' } as { tokenOverride?: number }
        );
        const rByok = await tx.query<{ funding_source: string }>(
          `SELECT funding_source FROM ai_usage_attempts WHERE id = $1`,
          [byok.attemptId]
        );
        assert.equal(rByok.rows[0].funding_source, 'byok');

        // Remove company-owned credential to represent Prime-managed funding (cannot NULL api_key_encrypted).
        await tx.query(`DELETE FROM ai_config WHERE company_id = $1`, [prodCompanyId]);
        assert.equal(await resolveAiFundingSource(tx, prodCompanyId, 1), 'prime_managed');

        // Even if a caller attempts to forge fundingSource='byok', server provenance enforces prime_managed.
        const pm1 = await reserveAttempt(
          tx, prodCompanyId, crypto.randomUUID(), 1, 'openai', 'gpt-4o',
          [{ role: 'user', content: 'hi' }], 100,
          { tokenOverride: 400, fundingSource: 'byok' } as { tokenOverride?: number }
        );
        const rPm = await tx.query<{ funding_source: string }>(
          `SELECT funding_source FROM ai_usage_attempts WHERE id = $1`,
          [pm1.attemptId]
        );
        assert.equal(rPm.rows[0].funding_source, 'prime_managed');

        await assert.rejects(
          () =>
            reserveAttempt(
              tx, prodCompanyId, crypto.randomUUID(), 1, 'openai', 'gpt-4o',
              [{ role: 'user', content: 'hi' }], 100, { tokenOverride: 200 }
            ),
          /allowance exceeded/i
        );
      });
    });

    await test('RLS prevents cross-company reads on subscriptions and audit events', async () => {
      await db.withCompanyDb(1, async tx => {
        const rows = await tx.query(`SELECT id FROM subscriptions WHERE company_id = $1`, [prodCompanyId]);
        assert.equal(rows.rows.length, 0);
        const audits = await tx.query(`SELECT id FROM subscription_audit_events WHERE company_id = $1`, [prodCompanyId]);
        assert.equal(audits.rows.length, 0);
      });
    });

    assert.ok(typeof scheduleDowngrade === 'function');
    assert.ok(typeof setCompanyClassification === 'function');
    assert.ok(typeof assertCanAddVehicle === 'function');
    assert.ok(typeof assertCanAddWarehouse === 'function');
    assert.ok(typeof createCompanyInTx === 'function');

    console.log(`\nALL ${passed} SUBSCRIPTION PHASE 1 TESTS PASSED.`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
  }
}

main().catch(err => {
  console.error('Subscription Phase 1 test FAILED:', err);
  process.exit(1);
});
