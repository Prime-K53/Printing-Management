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
import { createCookieClient, loginAdmin, startTestServer } from '../helpers/testServer.ts';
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
import crypto from 'node:crypto';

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

    const admin = await loginAdmin(srv.baseUrl);
    const csrfHeaders = (tok: string) => ({ 'x-csrf-token': tok, 'Content-Type': 'application/json' });

    // Promote seeded admin to Platform Super Admin for platform checks
    await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      await grantPlatformAdmin(tx, {
        userId: Number(u.rows[0].id),
        username: 'admin',
        actor: { userId: null, username: 'system' },
        reason: 'Phase 2B-3 test bootstrap',
      });
    });

    // Register two production companies (A and B)
    const regA = await createCookieClient(srv.baseUrl).post('/api/auth/register', {
      username: 'p2b3_owner_a',
      email: 'p2b3_owner_a@example.test',
      displayName: 'Owner A',
      password: 'StrongPassword!123',
      companyName: 'P2B3 Press A',
    });
    assert.equal(regA.status, 201);
    const clientA = createCookieClient(srv.baseUrl);
    const loginA = await clientA.post('/api/auth/login', {
      identifier: 'p2b3_owner_a',
      password: 'StrongPassword!123',
    });
    assert.equal(loginA.status, 200);
    const csrfA = loginA.data.csrfToken;
    const companyAId = Number(loginA.data.companyId ?? regA.data.companyId);

    const regB = await createCookieClient(srv.baseUrl).post('/api/auth/register', {
      username: 'p2b3_owner_b',
      email: 'p2b3_owner_b@example.test',
      displayName: 'Owner B',
      password: 'StrongPassword!123',
      companyName: 'P2B3 Press B',
    });
    assert.equal(regB.status, 201);
    const ownerBId = Number(regB.data.user?.id ?? regB.data.userId);

    // Non-billing employee in Company A
    const empAId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('p2b3_cashier_a', 'p2b3_cashier_a@example.test', 'Cashier A', $1, TRUE)
         RETURNING id`,
        [regA.data.user?.password_hash || 'unused']
      );
      const uid = Number(u.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (user_id, company_id, role, is_default, is_active)
         VALUES ($1, $2, 'Cashier', TRUE, TRUE)`,
        [uid, companyAId]
      );
      return uid;
    });

    // Update password hash of cashier to match login helper via existing user hash
    await db.withSystemDb(async tx => {
      const srcHash = await tx.query<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE username = 'p2b3_owner_a' LIMIT 1`
      );
      await tx.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
        srcHash.rows[0].password_hash,
        empAId,
      ]);
    });

    // 2. Billing authorization on GET reads & cross-tenant delegation block
    {
      const cashier = createCookieClient(srv.baseUrl);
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
      const crossDelegate = await clientA.post(
        '/api/subscriptions/billing-admins',
        { userId: ownerBId },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(crossDelegate.status, 400);
      assert.equal(crossDelegate.data.code, 'TARGET_USER_NOT_MEMBER');

      // Same-company active member delegation succeeds
      await db.withSystemDb(tx =>
        setBillingAdmin(tx, {
          companyId: companyAId,
          targetUserId: empAId,
          active: true,
          actor: { userId: Number(regA.data.user?.id ?? 1), username: 'p2b3_owner_a', scope: 'owner' },
        })
      );
      const allowedRead = await cashier.get('/api/subscriptions/invoices');
      assert.equal(allowedRead.status, 200);
      console.log('  PASS  2. Billing read auth (403 for non-billing, 200 after delegation) & cross-tenant delegation block');
    }

    // 3. Zero-price, quote-only Diamond, and annual 10x pricing rule
    {
      const silverId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'silver'))!.id);
      const goldId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'gold'))!.id);
      const diamondId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'diamond'))!.id);

      // Zero-price self-service checkout blocked
      const zeroCheckout = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(zeroCheckout.status, 409);
      assert.equal(zeroCheckout.data.code, 'PLAN_PRICE_NOT_CONFIGURED');

      // Quote-only Diamond checkout blocked
      const diamondCheckout = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'diamond', billingCycle: 'monthly', invoiceType: 'new' },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(diamondCheckout.status, 409);
      assert.equal(diamondCheckout.data.code, 'QUOTE_ONLY_PLAN');

      // Annual price != 10x monthly blocked without override reason
      const badAnnual = await admin.client.patch(
        `/api/platform/plans/${silverId}`,
        { monthlyPrice: '20000.00', annualPrice: '240000.00' },
        { headers: csrfHeaders(admin.csrfToken) }
      );
      assert.equal(badAnnual.status, 400);
      assert.equal(badAnnual.data.code, 'ANNUAL_PRICING_RULE_VIOLATION');

      // Annual price == 10x monthly succeeds
      const okSilver = await admin.client.patch(
        `/api/platform/plans/${silverId}`,
        { monthlyPrice: '20000.00', annualPrice: '200000.00' },
        { headers: csrfHeaders(admin.csrfToken) }
      );
      assert.equal(okSilver.status, 200);
      const okGold = await admin.client.patch(
        `/api/platform/plans/${goldId}`,
        { monthlyPrice: '50000.00', annualPrice: '500000.00' },
        { headers: csrfHeaders(admin.csrfToken) }
      );
      assert.equal(okGold.status, 200);
      assert.ok(diamondId > 0);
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

      // Upgrade quote applied automatically on upgrade_proration invoice
      const upInvRes = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(upInvRes.status, 201);
      assert.ok(Number(upInvRes.data.invoice.proration_credit) >= 0);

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
      const blockedWrite = await clientA.post(
        '/api/customers',
        { name: 'Blocked Customer' },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(blockedWrite.status, 403);

      // Bad MIME type rejected
      const badMime = await clientA.post(
        '/api/subscriptions/payments/evidence',
        {
          originalName: 'malware.exe',
          contentType: 'application/octet-stream',
          contentBase64: Buffer.from('nope').toString('base64'),
        },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(badMime.status, 400);
      assert.equal(badMime.data.code, 'INVALID_EVIDENCE_TYPE');

      // Valid PDF evidence succeeds even while company is read-only
      const goodEv = await clientA.post(
        '/api/subscriptions/payments/evidence',
        {
          originalName: 'receipt.pdf',
          contentType: 'application/pdf',
          contentBase64: Buffer.from('%PDF-1.4 sample receipt').toString('base64'),
        },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(goodEv.status, 201, JSON.stringify(goodEv.data));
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
      const payRes = await clientA.post(
        '/api/subscriptions/payments',
        {
          invoiceId: Number(inv.id),
          paymentMethod: 'bank_transfer',
          paymentReference: 'P2B3-EVIDENCE-001',
          amountPaid: '20000.00',
          evidenceStoredFileId: fileId,
        },
        { headers: csrfHeaders(csrfA) }
      );
      assert.equal(payRes.status, 201, JSON.stringify(payRes.data));
      const subId = Number(payRes.data.payment.id);

      const evMeta = await admin.client.get(`/api/platform/payments/${subId}/evidence`);
      assert.equal(evMeta.status, 200);
      assert.equal(evMeta.data.evidence.fileId, fileId);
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
