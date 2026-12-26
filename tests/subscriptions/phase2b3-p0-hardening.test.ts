/**
 * PrintFlow Manager — Phase 2B-3 P0 Hardening Regression Suite
 *
 * Covers all 5 remaining P0 commercial-readiness fixes:
 *   1. Calendar-correct billing periods & upgrade proration (no period double-stacking)
 *   2. AI funding-source integrity (server-side credential provenance, never client input)
 *   3. Billing authorization on read routes & same-company membership check for delegation
 *   4. Read-only billing evidence upload + Platform Super Admin audited evidence retrieval
 *   5. Zero-price, quote-only Diamond, and annual 10x pricing rule enforcement
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  activateOrRenewSubscription,
  addCalendarMonths,
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  setBillingAdmin,
} from '../../src/server/services/subscriptionService.ts';
import { resolveAiFundingSource, reserveAttempt } from '../../src/server/services/aiService.ts';

function wrapClient(client: CookieClient, csrfToken: string | null = null) {
  let token = csrfToken;
  const req = async (method: string, pathname: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token && method !== 'GET') headers['X-CSRF-Token'] = token;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      token = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    patch: (p: string, b?: unknown, h?: Record<string, string>) => req('PATCH', p, b, h),
  };
}

async function main() {
  console.log('Running Phase 2B-3 P0 Hardening Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    // 1. Calendar-correct month arithmetic (no 30/365-day drift)
    {
      const jan31NonLeap = new Date('2025-01-31T10:00:00.000Z');
      assert.equal(addCalendarMonths(jan31NonLeap, 1).toISOString(), '2025-02-28T10:00:00.000Z');
      const jan31Leap = new Date('2024-01-31T10:00:00.000Z');
      assert.equal(addCalendarMonths(jan31Leap, 1).toISOString(), '2024-02-29T10:00:00.000Z');
      assert.equal(addCalendarMonths(new Date('2024-02-29T12:00:00.000Z'), 12).toISOString(), '2025-02-28T12:00:00.000Z');
      console.log('  PASS  1. Calendar-correct UTC month arithmetic (Jan 31 clamping & leap years)');
    }

    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    // Promote seeded admin to Platform Super Admin for platform checks
    await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const adminId = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: adminId, username: 'admin' }, adminId, 'Phase 2B-3 test bootstrap');
    });

    // Register two production companies (A and B)
    const anon = wrapClient(createCookieClient(srv.baseUrl));
    const regA = await anon.post('/api/auth/register', {
      username: 'p2b3_owner_a',
      email: 'p2b3_owner_a@example.test',
      displayName: 'Owner A',
      password: 'StrongPassword!123',
      companyName: 'P2B3 Press A',
    });
    assert.equal(regA.status, 201, regA.text);

    const rawA = createCookieClient(srv.baseUrl);

    const clientA = wrapClient(rawA);
    const loginA = await clientA.post('/api/auth/login', {
      identifier: 'p2b3_owner_a',
      password: 'StrongPassword!123',
    });
    assert.equal(loginA.status, 200, loginA.text);
    const companyAId = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE name = 'P2B3 Press A' LIMIT 1`);
      return Number(r.rows[0].id);
    });
    const ownerAId = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'p2b3_owner_a' LIMIT 1`);
      return Number(r.rows[0].id);
    });

    const regB = await wrapClient(createCookieClient(srv.baseUrl)).post('/api/auth/register', {
      username: 'p2b3_owner_b',
      email: 'p2b3_owner_b@example.test',
      displayName: 'Owner B',
      password: 'StrongPassword!123',
      companyName: 'P2B3 Press B',
    });
    assert.equal(regB.status, 201, regB.text);
    const ownerBId = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'p2b3_owner_b' LIMIT 1`);
      return Number(r.rows[0].id);
    });

    // Non-billing employee in Company A (reuse owner A's valid scrypt hash)
    const empAId = await db.withSystemDb(async tx => {
      const srcHash = await tx.query<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE username = 'p2b3_owner_a' LIMIT 1`
      );
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('p2b3_cashier_a', 'p2b3_cashier_a@example.test', 'Cashier A', $1, TRUE)
         RETURNING id`,
        [srcHash.rows[0].password_hash]
      );
      const uid = Number(u.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (user_id, company_id, role, is_default, is_active)
         VALUES ($1, $2, 'Read-Only', TRUE, TRUE)`,
        [uid, companyAId]
      );
      return uid;
    });

    // 2. Billing authorization on GET reads & cross-tenant delegation block
    {
      const cashier = wrapClient(createCookieClient(srv.baseUrl));
      assert.equal(
        (await cashier.post('/api/auth/login', { identifier: 'p2b3_cashier_a', password: 'StrongPassword!123' })).status,
        200
      );
      for (const path of [
        '/api/subscriptions/invoices',
        '/api/subscriptions/payments',
        '/api/subscriptions/billing-admins',
        '/api/subscriptions/audit',
      ]) {
        const r = await cashier.get(path);
        assert.equal(r.status, 403, `Non-billing cashier must receive 403 on ${path}, got ${r.status}`);
      }

      // Cross-tenant delegation must be rejected
      const crossDelegate = await clientA.post('/api/subscriptions/billing-admins', { userId: ownerBId });
      assert.equal(crossDelegate.status, 400, crossDelegate.text);
      assert.equal(crossDelegate.data.code, 'TARGET_USER_NOT_MEMBER');

      // Same-company active member delegation succeeds
      await db.withSystemDb(tx =>
        setBillingAdmin(tx, {
          companyId: companyAId,
          targetUserId: empAId,
          active: true,
          actor: { userId: ownerAId, username: 'p2b3_owner_a', scope: 'owner' },
        })
      );
      const allowedRead = await cashier.get('/api/subscriptions/invoices');
      assert.equal(allowedRead.status, 200, allowedRead.text);
      console.log('  PASS  2. Billing read auth (403 for non-billing, 200 after delegation) & cross-tenant delegation block');
    }

    // 3. Zero-price, quote-only Diamond, and annual 10x pricing rule
    {
      const silverId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'silver'))!.id);
      const goldId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'gold'))!.id);

      // Zero-price self-service checkout blocked
      const zeroCheckout = await clientA.post('/api/subscriptions/invoices', {
        planSlug: 'silver',
        billingCycle: 'monthly',
        invoiceType: 'new',
      });
      assert.equal(zeroCheckout.status, 409, zeroCheckout.text);
      assert.equal(zeroCheckout.data.code, 'PLAN_PRICE_NOT_CONFIGURED');

      // Quote-only Diamond checkout blocked
      const diamondCheckout = await clientA.post('/api/subscriptions/invoices', {
        planSlug: 'diamond',
        billingCycle: 'monthly',
        invoiceType: 'new',
      });
      assert.equal(diamondCheckout.status, 409, diamondCheckout.text);
      assert.equal(diamondCheckout.data.code, 'QUOTE_ONLY_PLAN');

      // Annual price != 10x monthly blocked without override reason
      const badAnnual = await admin.patch(`/api/platform/plans/${silverId}`, {
        monthlyPrice: '20000.00',
        annualPrice: '240000.00',
      });
      assert.equal(badAnnual.status, 400, badAnnual.text);
      assert.equal(badAnnual.data.code, 'ANNUAL_PRICING_RULE_VIOLATION');

      // Annual price == 10x monthly succeeds
      const okSilver = await admin.patch(`/api/platform/plans/${silverId}`, {
        monthlyPrice: '20000.00',
        annualPrice: '200000.00',
      });
      assert.equal(okSilver.status, 200, okSilver.text);
      const okGold = await admin.patch(`/api/platform/plans/${goldId}`, {
        monthlyPrice: '50000.00',
        annualPrice: '500000.00',
      });
      assert.equal(okGold.status, 200, okGold.text);
      console.log('  PASS  3. Zero-price, quote-only Diamond, and annual 10x pricing rule enforced');
    }

    // 4. Upgrade proration calculation + no double-stacking of subscription period
    {
      const now = new Date('2026-06-15T12:00:00.000Z');
      const silverId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'silver'))!.id);
      const goldId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'gold'))!.id);

      await db.withSystemDb(tx =>
        activateOrRenewSubscription(tx, {
          companyId: companyAId,
          planId: silverId,
          billingCycle: 'monthly',
          invoiceType: 'new',
          actor: { userId: null, username: 'system', scope: 'system' },
          now: new Date('2026-06-01T12:00:00.000Z'),
        })
      );

      // Missing idempotency-key must fail closed with 400 IDEMPOTENCY_KEY_REQUIRED
      const missingKeyRes = await clientA.post('/api/subscriptions/invoices', {
        planSlug: 'gold',
        billingCycle: 'monthly',
        invoiceType: 'upgrade_proration',
      });
      assert.equal(missingKeyRes.status, 400, missingKeyRes.text);
      assert.equal(missingKeyRes.data.code, 'IDEMPOTENCY_KEY_REQUIRED');

      // Stable idempotency key creates the server-priced upgrade_proration invoice
      const upgradeKey = 'p2b3-upgrade-silver-to-gold-001';
      const upInvRes = await clientA.post(
        '/api/subscriptions/invoices',
        {
          planSlug: 'gold',
          billingCycle: 'monthly',
          invoiceType: 'upgrade_proration',
        },
        { 'Idempotency-Key': upgradeKey }
      );
      assert.equal(upInvRes.status, 201, upInvRes.text);
      assert.equal(upInvRes.data.idempotentReplay, false);
      assert.equal(upInvRes.data.invoice.idempotency_key, upgradeKey);
      assert.ok(Number(upInvRes.data.invoice.proration_credit) >= 0);

      // Same-key replay with identical payload returns 200 and the original invoice
      const replayRes = await clientA.post(
        '/api/subscriptions/invoices',
        {
          planSlug: 'gold',
          billingCycle: 'monthly',
          invoiceType: 'upgrade_proration',
        },
        { 'Idempotency-Key': upgradeKey }
      );
      assert.equal(replayRes.status, 200, replayRes.text);
      assert.equal(replayRes.data.idempotentReplay, true);
      assert.equal(Number(replayRes.data.invoice.id), Number(upInvRes.data.invoice.id));
      assert.equal(replayRes.data.invoice.invoice_number, upInvRes.data.invoice.invoice_number);

      // Same key with a different payload must conflict with 409 IDEMPOTENCY_KEY_REUSED
      const conflictRes = await clientA.post(
        '/api/subscriptions/invoices',
        {
          planSlug: 'gold',
          billingCycle: 'annual',
          invoiceType: 'upgrade_proration',
        },
        { 'Idempotency-Key': upgradeKey }
      );
      assert.equal(conflictRes.status, 409, conflictRes.text);
      assert.equal(conflictRes.data.code, 'IDEMPOTENCY_KEY_REUSED');

      // Different key while an upgrade obligation is still open must fail with 409 UPGRADE_PRORATION_ALREADY_OPEN
      const dupOpenRes = await clientA.post(
        '/api/subscriptions/invoices',
        {
          planSlug: 'gold',
          billingCycle: 'monthly',
          invoiceType: 'upgrade_proration',
        },
        { 'Idempotency-Key': 'p2b3-upgrade-silver-to-gold-002' }
      );
      assert.equal(dupOpenRes.status, 409, dupOpenRes.text);
      assert.equal(dupOpenRes.data.code, 'UPGRADE_PRORATION_ALREADY_OPEN');

      // Concurrent same-key replays and competing-key request must leave strictly one open upgrade obligation
      const concurrent = await Promise.all([
        clientA.post(
          '/api/subscriptions/invoices',
          { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
          { 'Idempotency-Key': upgradeKey }
        ),
        clientA.post(
          '/api/subscriptions/invoices',
          { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
          { 'Idempotency-Key': upgradeKey }
        ),
        clientA.post(
          '/api/subscriptions/invoices',
          { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
          { 'Idempotency-Key': 'p2b3-upgrade-silver-to-gold-concurrent-003' }
        ),
      ]);
      assert.equal(concurrent[0].status, 200, concurrent[0].text);
      assert.equal(concurrent[1].status, 200, concurrent[1].text);
      assert.equal(Number(concurrent[0].data.invoice.id), Number(upInvRes.data.invoice.id));
      assert.equal(Number(concurrent[1].data.invoice.id), Number(upInvRes.data.invoice.id));
      assert.equal(concurrent[2].status, 409, concurrent[2].text);
      assert.equal(concurrent[2].data.code, 'UPGRADE_PRORATION_ALREADY_OPEN');

      const openUpgradeCount = await db.withSystemDb(async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
             FROM subscription_invoices
            WHERE company_id = $1
              AND invoice_type = 'upgrade_proration'
              AND status IN ('open', 'pending_verification')`,
          [companyAId]
        );
        return Number(r.rows[0].cnt);
      });
      assert.equal(openUpgradeCount, 1, 'Exactly one open upgrade_proration obligation must exist');

      // Activating with invoiceType='upgrade_proration' MUST start at `now`, not stack onto existing end
      const upgraded = await db.withSystemDb(tx =>
        activateOrRenewSubscription(tx, {
          companyId: companyAId,
          planId: goldId,
          billingCycle: 'monthly',
          invoiceType: 'upgrade_proration',
          actor: { userId: null, username: 'system', scope: 'system' },
          now,
        })
      );
      assert.equal(new Date(upgraded.currentPeriodStart!).toISOString(), now.toISOString());
      assert.equal(
        new Date(upgraded.currentPeriodEnd!).toISOString(),
        addCalendarMonths(now, 1).toISOString()
      );

      // Close prior open upgrade invoice (simulated payment settled) and verify downgrade proration is rejected
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscription_invoices SET status = 'paid' WHERE id = $1`,
          [Number(upInvRes.data.invoice.id)]
        )
      );
      const downgradeRes = await clientA.post(
        '/api/subscriptions/invoices',
        {
          planSlug: 'silver',
          billingCycle: 'monthly',
          invoiceType: 'upgrade_proration',
        },
        { 'Idempotency-Key': 'p2b3-downgrade-gold-to-silver-001' }
      );
      assert.equal(downgradeRes.status, 409, downgradeRes.text);
      assert.equal(downgradeRes.data.code, 'DOWNGRADE_PRORATION_FORBIDDEN');

      // Audit INVOICE_CREATED recorded
      const invAudit = await db.withSystemDb(async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events WHERE company_id = $1 AND event_type = 'INVOICE_CREATED'`,
          [companyAId]
        );
        return Number(r.rows[0].cnt);
      });
      assert.ok(invAudit >= 1, 'INVOICE_CREATED audit event must be written');
      console.log('  PASS  4. Upgrade proration applied, no period double-stacking & INVOICE_CREATED audited');
    }

    // 5. AI funding-source derived from real server-side credential provenance
    {
      await db.withCompanyDb(companyAId, async tx => {
        await tx.query(`DELETE FROM ai_config WHERE company_id = $1`, [companyAId]);
        assert.equal(await resolveAiFundingSource(tx, companyAId, 1), 'prime_managed');

        // Insert company-owned key -> must derive 'byok'
        await tx.query(
          `INSERT INTO ai_config (company_id, provider, api_key_encrypted, model_name, enabled)
           VALUES ($1, 'gemini', 'enc:tenant-key', 'gemini-2.5-flash', TRUE)`,
          [companyAId]
        );
        assert.equal(await resolveAiFundingSource(tx, companyAId, 1), 'byok');

        // reserveAttempt without explicit fundingSource records real provenance ('byok')
        const att = await reserveAttempt(
          tx,
          companyAId,
          crypto.randomUUID(),
          1,
          'gemini',
          'gemini-2.5-flash',
          [{ role: 'user', content: 'hi' }],
          50
        );
        const rec = await tx.query<{ funding_source: string }>(
          `SELECT funding_source FROM ai_usage_attempts WHERE id = $1`,
          [att.attemptId]
        );
        assert.equal(rec.rows[0].funding_source, 'byok');
      });
      console.log('  PASS  5. AI funding-source derived server-side from ai_config credential provenance');
    }

    // 6. Read-only billing evidence upload + Platform Admin audited retrieval
    {
      // Force Company A into post-grace read-only mode
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'active',
                  current_period_end = NOW() - INTERVAL '30 days',
                  grace_ends_at = NOW() - INTERVAL '10 days'
            WHERE company_id = $1`,
          [companyAId]
        )
      );

      // General ERP write remains blocked in read-only mode
      const blockedWrite = await clientA.post('/api/customers', { name: 'Blocked Customer' });
      assert.equal(blockedWrite.status, 403, blockedWrite.text);

      // Bad MIME type rejected
      const badMime = await clientA.post('/api/subscriptions/payments/evidence', {
        originalName: 'malware.exe',
        contentType: 'application/octet-stream',
        contentBase64: Buffer.from('nope').toString('base64'),
      });
      assert.equal(badMime.status, 400, badMime.text);
      assert.equal(badMime.data.code, 'INVALID_EVIDENCE_TYPE');

      // Valid PDF evidence succeeds even while company is read-only
      const goodEv = await clientA.post('/api/subscriptions/payments/evidence', {
        originalName: 'receipt.pdf',
        contentType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4 sample receipt').toString('base64'),
      });
      assert.equal(goodEv.status, 201, goodEv.text);
      const fileId = Number(goodEv.data.evidence.id);

      // Create invoice & payment referencing evidence, then retrieve as Platform Super Admin
      const subA = (await db.withSystemDb(tx => getCompanySubscription(tx, companyAId)))!;
      const silverId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'silver'))!.id);
      const inv = await db.withSystemDb(tx =>
        createSubscriptionInvoice(tx, {
          companyId: companyAId,
          subscriptionId: subA.id,
          invoiceType: 'renewal',
          planId: silverId,
          billingCycle: 'monthly',
          subtotal: '20000.00',
          createdBy: null,
        })
      );
      const payRes = await clientA.post('/api/subscriptions/payments', {
        invoiceId: Number(inv.id),
        paymentMethod: 'bank_transfer',
        paymentReference: 'P2B3-EVIDENCE-001',
        amountPaid: '20000.00',
        evidenceStoredFileId: fileId,
      });
      assert.equal(payRes.status, 201, payRes.text);
      const subId = Number(payRes.data.payment.id);

      // Non-platform company owner must not access the Platform Super Admin evidence endpoint
      const deniedEv = await clientA.get(`/api/platform/payments/${subId}/evidence`);
      assert.equal(deniedEv.status, 403, deniedEv.text);

      // Platform Super Admin receives the verified raw PDF bytes (digest checked server-side)
      const evRes = await admin.get(`/api/platform/payments/${subId}/evidence`);
      assert.equal(evRes.status, 200, evRes.text);
      assert.equal(evRes.headers.get('content-type'), 'application/pdf');
      assert.match(evRes.headers.get('content-disposition') || '', /receipt\.pdf/);
      assert.equal(evRes.text, '%PDF-1.4 sample receipt');

      // Retrieval must record PAYMENT_EVIDENCE_VIEWED in subscription audit trail
      const evAudit = await db.withSystemDb(async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
             FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_EVIDENCE_VIEWED' AND entity_id = $2`,
          [companyAId, fileId]
        );
        return Number(r.rows[0].cnt);
      });
      assert.equal(evAudit, 1, 'PAYMENT_EVIDENCE_VIEWED audit event must be written once');
      console.log('  PASS  6. Read-only billing evidence upload (general writes blocked) & Platform Admin retrieval');
    }

    console.log('\nALL 6 PHASE 2B-3 P0 HARDENING TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Phase 2B-3 P0 hardening test FAILED:', err);
  process.exit(1);
});
