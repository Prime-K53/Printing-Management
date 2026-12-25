/**
 * PrintFlow Manager — Phase 2B-1 Payment Integrity Acceptance Tests
 *
 * Covers all 18 mandatory scenarios from Phase 2B-1:
 *   1. Exact invoice amount accepted
 *   2. Underpayment rejected (submission + approval defense-in-depth)
 *   3. Overpayment rejected (submission + approval defense-in-depth)
 *   4. Zero, negative, malformed, and excessive amounts rejected
 *   5. Payment cannot be approved against a paid invoice
 *   6. Payment cannot be approved against a cancelled or void invoice
 *   7. Two different payment references cannot settle the same invoice
 *   8. Concurrent approval attempts cannot extend the subscription twice
 *   9. Concurrent duplicate references return HTTP 409 (never HTTP 500)
 *  10. Repeated approval requests are idempotent (no duplicate extension/audit)
 *  11. Evidence belonging to another company is rejected
 *  12. Missing or invalid evidence is rejected
 *  13. Unauthorized company Administrator cannot approve payments
 *  14. Unauthorized Billing Administrator cannot approve payments
 *  15. Authorized Platform Super Administrator can approve valid payments
 *  16. Failed subscription activation rolls back invoice settlement & payment approval
 *  17. Failed invoice settlement does not activate the subscription
 *  18. Rejected operations do not leave partial financial or subscription records
 *
 * Plus:
 *  - Migration 0170 up/down/up verification
 *  - DB-level partial unique indexes (uq_sub_pay_one_pending_per_invoice,
 *    uq_sub_pay_one_approved_per_invoice, uq_sub_pay_company_idempotency)
 *  - Idempotency-key replay (200) and conflicting payload rejection (409)
 *
 * NOTE: PGlite executes over a single WASM PostgreSQL connection serialized by
 * `db.withSystemDb`. Real multi-backend lock contention MUST be verified against
 * a disposable PostgreSQL instance using `phase2b1-payment-concurrency.pg.test.ts`.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServerDatabase } from '../../src/server/db.ts';
import { loadServerConfig } from '../../src/server/config.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { migrateUp, migrateDown } from '../../db/migrator.ts';
import {
  bootstrapPlatformSuperAdmin,
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  setBillingAdmin,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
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
  opts: { token?: string; idempotencyKey?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'content-type': 'application/json', connection: 'close' };
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.idempotencyKey !== undefined) headers['idempotency-key'] = opts.idempotencyKey;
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

async function insertStoredFile(db: ReturnType<typeof createServerDatabase> extends Promise<infer D> ? D : never, companyId: number, createdBy: number, name: string): Promise<number> {
  return db.withSystemDb(async (tx) => {
    const r = await tx.query<{ id: number }>(
      `INSERT INTO stored_files (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by)
       VALUES ($1, 'local', $2, 'application/pdf', 1024, $3, $4, $5)
       RETURNING id`,
      [companyId, name, crypto.createHash('sha256').update(name + companyId).digest('hex'), `evidence/${companyId}/${crypto.randomUUID()}.pdf`, createdBy]
    );
    return Number(r.rows[0].id);
  });
}

async function main() {
  console.log('Running Phase 2B-1 Payment Integrity Acceptance Tests (PGlite)...');

  await test('Migration 0170 applies cleanly, rolls back, and re-applies', async () => {
    const pg = new PGlite();
    await migrateUp(pg, { targetVersion: '0169' });
    await migrateUp(pg, { targetVersion: '0170' });

    const idxRes = await pg.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE tablename = 'subscription_payment_submissions'
          AND indexname IN (
            'uq_sub_pay_one_pending_per_invoice',
            'uq_sub_pay_one_approved_per_invoice',
            'uq_sub_pay_company_idempotency'
          )`
    );
    assert.equal(idxRes.rows.length, 3);

    await migrateDown(pg, { steps: 1 });
    await migrateUp(pg, { targetVersion: '0170' });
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
    // Bootstrap Platform Super Admin
    const superAdminId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('p2b1_super', 'p2b1-super@prime.local', 'Super Admin', $1, TRUE)
         RETURNING id`,
        [hashPassword('SuperPass#2026')]
      );
      return Number(u.rows[0].id);
    });
    const boot = await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx, 'p2b1-super@prime.local'));
    assert.equal(boot.bootstrapped, true);
    await db.withSystemDb(tx =>
      tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active)
         VALUES (1, $1, 'Administrator', TRUE)
         ON CONFLICT (company_id, user_id) DO NOTHING`,
        [superAdminId]
      )
    );
    const superLogin = await reqJson(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'p2b1_super', password: 'SuperPass#2026' },
    });
    assert.equal(superLogin.status, 200);
    const superToken = superLogin.json.sessionToken;

    // Register Company A (Owner + Billing Admin)
    const regA = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        username: 'p2b1_owner_a',
        email: 'owner-a@p2b1.mw',
        displayName: 'Owner A',
        password: 'StrongPassword99!',
        companyName: 'Alpha Print Works Ltd',
      },
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.json.sessionToken;
    const companyA = regA.json.activeCompany.id;
    const ownerA = regA.json.user.id;

    // Register Company B (for cross-company evidence tests)
    const regB = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        username: 'p2b1_owner_b',
        email: 'owner-b@p2b1.mw',
        displayName: 'Owner B',
        password: 'StrongPassword99!',
        companyName: 'Beta Litho House Ltd',
      },
    });
    assert.equal(regB.status, 201);
    const companyB = regB.json.activeCompany.id;
    const ownerB = regB.json.user.id;

    // Create Billing Admin user in Company A
    const billingUserA = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('p2b1_billing_a', 'billing-a@p2b1.mw', 'Billing A', $1, TRUE)
         RETURNING id`,
        [hashPassword('BillingPass#2026')]
      );
      const uid = Number(u.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active)
         VALUES ($1, $2, 'Bookkeeper', TRUE)`,
        [companyA, uid]
      );
      await setBillingAdmin(tx, {
        companyId: companyA,
        targetUserId: uid,
        active: true,
        actor: { userId: ownerA, username: 'p2b1_owner_a', scope: 'owner' },
      });
      return uid;
    });
    const billingLoginA = await reqJson(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'p2b1_billing_a', password: 'BillingPass#2026' },
    });
    assert.equal(billingLoginA.status, 200);
    const billingTokenA = billingLoginA.json.sessionToken;

    const evidenceA = await insertStoredFile(db, companyA, ownerA, 'receipt-a.pdf');
    const evidenceB = await insertStoredFile(db, companyB, ownerB, 'receipt-b.pdf');

    const makeInvoice = async (companyId: number, subtotal: string, planSlug = 'silver', createdBy = ownerA) => {
      return db.withSystemDb(async tx => {
        const sub = await getCompanySubscription(tx, companyId);
        const plan = await getPlanBySlug(tx, planSlug);
        return createSubscriptionInvoice(tx, {
          companyId,
          subscriptionId: sub!.id,
          invoiceType: 'new',
          planId: plan!.id,
          billingCycle: 'monthly',
          subtotal,
          createdBy,
        });
      });
    };

    const countPaymentsAndAudits = async (invoiceId: number) => {
      return db.withSystemDb(async tx => {
        const p = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_payment_submissions WHERE invoice_id = $1`,
          [invoiceId]
        );
        const a = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE entity_type = 'subscription_payment_submissions' AND new_state->>'invoiceId' = $1`,
          [String(invoiceId)]
        );
        return { payments: Number(p.rows[0].cnt), audits: Number(a.rows[0].cnt) };
      });
    };

    // 1. Exact invoice amount accepted
    // 11. Evidence belonging to another company rejected
    // 12. Missing or invalid evidence rejected
    // 2, 3, 4. Underpayment, overpayment, zero, negative, malformed, excessive amounts rejected
    await test('#2, #3, #4, #11, #12, #18: Amount validation & evidence ownership reject bad submissions with zero partial records', async () => {
      const inv = await makeInvoice(companyA, '50000.00');
      const invId = Number(inv.id);

      // Underpayment
      const under = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: { invoiceId: invId, paymentMethod: 'bank_transfer', paymentReference: 'REF-UNDER-001', amountPaid: '49999.99' },
      });
      assert.equal(under.status, 400);
      assert.equal(under.json.code, 'PAYMENT_AMOUNT_UNDERPAID');

      // Overpayment
      const over = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: { invoiceId: invId, paymentMethod: 'bank_transfer', paymentReference: 'REF-OVER-001', amountPaid: '50000.01' },
      });
      assert.equal(over.status, 400);
      assert.equal(over.json.code, 'PAYMENT_AMOUNT_OVERPAID');

      // Zero, negative, malformed, excessive
      for (const badAmt of ['0', '0.00', '-100.00', 'abc', '100.123', '9999999999999.00', 1e30]) {
        const res = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
          token: tokenA,
          body: { invoiceId: invId, paymentMethod: 'bank_transfer', paymentReference: `REF-BAD-${Math.random().toString(36).slice(2, 8)}`, amountPaid: badAmt },
        });
        assert.equal(res.status, 400, `Expected 400 for amount ${String(badAmt)}, got ${res.status}`);
        assert.equal(res.json.code, 'INVALID_PAYMENT_AMOUNT');
      }

      // Cross-company evidence
      const crossFile = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'REF-CROSS-FILE-1',
          amountPaid: '50000.00',
          evidenceStoredFileId: evidenceB,
        },
      });
      assert.equal(crossFile.status, 403);
      assert.equal(crossFile.json.code, 'EVIDENCE_FILE_UNAUTHORIZED');

      // Missing evidence
      const missingFile = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'REF-MISS-FILE-1',
          amountPaid: '50000.00',
          evidenceStoredFileId: 99999999,
        },
      });
      assert.equal(missingFile.status, 400);
      assert.equal(missingFile.json.code, 'EVIDENCE_FILE_NOT_FOUND');

      // Invalid evidence format
      const invalidFile = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'REF-INV-FILE-1',
          amountPaid: '50000.00',
          evidenceStoredFileId: 'not-a-number',
        },
      });
      assert.equal(invalidFile.status, 400);
      assert.equal(invalidFile.json.code, 'INVALID_EVIDENCE_FILE');

      // #18: Zero partial payment or audit records left behind; invoice still open
      const counts = await countPaymentsAndAudits(invId);
      assert.equal(counts.payments, 0);
      assert.equal(counts.audits, 0);
      const invAfter = await db.withSystemDb(tx =>
        tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [invId])
      );
      assert.equal(invAfter.rows[0].status, 'open');
    });

    // 1, 13, 14, 15, 10, 8: Exact payment, authorization, approval, idempotency, concurrent approvals
    await test('#1, #8, #10, #13, #14, #15: Exact payment, RBAC denial, authorized approval & idempotent repeat', async () => {
      const inv = await makeInvoice(companyA, '45000.00', 'silver');
      const invId = Number(inv.id);

      const submit = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: billingTokenA,
        idempotencyKey: 'idem-pay-001',
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'NB-2026-P2B1-01',
          amountPaid: '45000.00',
          paidOn: '2026-12-20',
          evidenceStoredFileId: evidenceA,
        },
      });
      assert.equal(submit.status, 201, JSON.stringify(submit.json));
      const subId = Number(submit.json.payment.id);
      assert.equal(submit.json.payment.status, 'pending_verification');

      // Safe idempotency replay returns 200 with same submission and zero extra rows
      const replay = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: billingTokenA,
        idempotencyKey: 'idem-pay-001',
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'nb 2026 p2b1 01',
          amountPaid: '45000.00',
          paidOn: '2026-12-20',
          evidenceStoredFileId: evidenceA,
        },
      });
      assert.equal(replay.status, 200);
      assert.equal(Number(replay.json.payment.id), subId);
      assert.equal(replay.json.payment.idempotentReplay, true);

      // Conflicting idempotency key returns 409
      const idemConflict = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: billingTokenA,
        idempotencyKey: 'idem-pay-001',
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'DIFFERENT-REF-99',
          amountPaid: '45000.00',
        },
      });
      assert.equal(idemConflict.status, 409);
      assert.equal(idemConflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

      // #13: Company Administrator cannot approve
      const denyAdmin = await reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
        token: tokenA,
        body: { decision: 'approve' },
      });
      assert.equal(denyAdmin.status, 403);
      assert.equal(denyAdmin.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // #14: Billing Administrator cannot approve
      const denyBilling = await reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
        token: billingTokenA,
        body: { decision: 'approve' },
      });
      assert.equal(denyBilling.status, 403);
      assert.equal(denyBilling.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // #15 + #8: Concurrent approvals by Platform Super Admin cannot double-extend
      const concurrent = await Promise.all([
        reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
          token: superToken,
          body: { decision: 'approve' },
        }),
        reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
          token: superToken,
          body: { decision: 'approve' },
        }),
      ]);
      assert.equal(concurrent[0].status, 200);
      assert.equal(concurrent[1].status, 200);
      const replays = concurrent.filter(r => r.json.idempotentReplay === true);
      const fresh = concurrent.filter(r => r.json.idempotentReplay === false);
      assert.equal(fresh.length, 1);
      assert.equal(replays.length, 1);
      const periodEndAfterFirst = fresh[0].json.subscription.currentPeriodEnd;

      // #10: Repeated sequential approval is idempotent (no period change, no duplicate audit)
      const repeatApprove = await reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
        token: superToken,
        body: { decision: 'approve' },
      });
      assert.equal(repeatApprove.status, 200);
      assert.equal(repeatApprove.json.idempotentReplay, true);
      assert.equal(repeatApprove.json.subscription.currentPeriodEnd, periodEndAfterFirst);

      // Verify exactly 1 PAYMENT_APPROVED & 1 SUBSCRIPTION_ACTIVATED event for this submission/invoice
      const auditCounts = await db.withSystemDb(async tx => {
        const appEv = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_APPROVED' AND entity_id = $2`,
          [companyA, subId]
        );
        const actEv = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'SUBSCRIPTION_ACTIVATED'`,
          [companyA]
        );
        return { approved: Number(appEv.rows[0].cnt), activated: Number(actEv.rows[0].cnt) };
      });
      assert.equal(auditCounts.approved, 1);
      assert.equal(auditCounts.activated, 1);

      // Attempting to reject an already-approved payment returns 409
      const rejectAfterApprove = await reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
        token: superToken,
        body: { decision: 'reject', rejectionReason: 'Attempt late reversal' },
      });
      assert.equal(rejectAfterApprove.status, 409);
      assert.equal(rejectAfterApprove.json.code, 'PAYMENT_ALREADY_DECIDED');

      // #5: Cannot submit or approve another payment against the paid invoice
      const submitOnPaid = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'REF-SECOND-ON-PAID',
          amountPaid: '45000.00',
        },
      });
      assert.equal(submitOnPaid.status, 409);
      assert.equal(submitOnPaid.json.code, 'INVOICE_ALREADY_PAID');
    });

    // #2/#3 approval defense-in-depth (even if a legacy row bypassed submission validation)
    await test('#2, #3 (approval defense-in-depth): Approval rejects tampered underpaid/overpaid pending submissions', async () => {
      const inv = await makeInvoice(companyA, '80000.00', 'gold');
      const invId = Number(inv.id);
      const subId = await db.withSystemDb(async tx => {
        const sub = await getCompanySubscription(tx, companyA);
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'LEGACY-UNDER-1', 'LEGACYUNDER1', 79999.99, 'MWK', 'pending_verification', $4)
           RETURNING id`,
          [companyA, sub!.id, invId, ownerA]
        );
        return Number(r.rows[0].id);
      });

      const verifyUnder = await reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
        token: superToken,
        body: { decision: 'approve' },
      });
      assert.equal(verifyUnder.status, 400);
      assert.equal(verifyUnder.json.code, 'PAYMENT_AMOUNT_UNDERPAID');

      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscription_payment_submissions SET amount_paid = 80000.01 WHERE id = $1`, [subId])
      );
      const verifyOver = await reqJson(baseUrl, 'POST', `/api/platform/payments/${subId}/verify`, {
        token: superToken,
        body: { decision: 'approve' },
      });
      assert.equal(verifyOver.status, 400);
      assert.equal(verifyOver.json.code, 'PAYMENT_AMOUNT_OVERPAID');
    });

    // #5, #6: Approval blocked on paid / cancelled / void invoices
    await test('#5 & #6: Approval rejected against paid, cancelled, and void invoices', async () => {
      for (const blockedStatus of ['paid', 'cancelled', 'void'] as const) {
        const inv = await makeInvoice(companyA, '55000.00', 'silver');
        const invId = Number(inv.id);
        const pendingSubId = await db.withSystemDb(async tx => {
          const sub = await getCompanySubscription(tx, companyA);
          const r = await tx.query<{ id: number }>(
            `INSERT INTO subscription_payment_submissions (
               company_id, subscription_id, invoice_id, payment_method, payment_reference,
               normalized_reference, amount_paid, currency, status, submitted_by
             ) VALUES ($1, $2, $3, 'bank_transfer', $4, $5, 55000.00, 'MWK', 'pending_verification', $6)
             RETURNING id`,
            [companyA, sub!.id, invId, `REF-BLK-${blockedStatus}`, `REFBLK${blockedStatus.toUpperCase()}`, ownerA]
          );
          await tx.query(`UPDATE subscription_invoices SET status = $2 WHERE id = $1`, [invId, blockedStatus]);
          return Number(r.rows[0].id);
        });

        const res = await reqJson(baseUrl, 'POST', `/api/platform/payments/${pendingSubId}/verify`, {
          token: superToken,
          body: { decision: 'approve' },
        });
        assert.equal(res.status, 409, `Expected 409 for ${blockedStatus} invoice, got ${res.status}`);
      }
    });

    // #7: Two different payment references cannot settle the same invoice (service + DB constraint)
    await test('#7: Two different payment references cannot settle the same invoice (app & DB constraint)', async () => {
      const inv = await makeInvoice(companyA, '60000.00', 'silver');
      const invId = Number(inv.id);
      const p1 = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: { invoiceId: invId, paymentMethod: 'bank_transfer', paymentReference: 'REF-COMPETE-1', amountPaid: '60000.00' },
      });
      assert.equal(p1.status, 201);

      const p2 = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: tokenA,
        body: { invoiceId: invId, paymentMethod: 'bank_transfer', paymentReference: 'REF-COMPETE-2', amountPaid: '60000.00' },
      });
      assert.equal(p2.status, 409);
      assert.equal(p2.json.code, 'PAYMENT_ALREADY_PENDING');

      // Direct DB check: partial unique index blocks second approved row for same invoice
      await reqJson(baseUrl, 'POST', `/api/platform/payments/${p1.json.payment.id}/verify`, {
        token: superToken,
        body: { decision: 'approve' },
      });
      await assert.rejects(
        () =>
          db.withSystemDb(async tx => {
            const sub = await getCompanySubscription(tx, companyA);
            await tx.query(
              `INSERT INTO subscription_payment_submissions (
                 company_id, subscription_id, invoice_id, payment_method, payment_reference,
                 normalized_reference, amount_paid, currency, status, submitted_by
               ) VALUES ($1, $2, $3, 'bank_transfer', 'REF-DB-BYPASS-2', 'REFDBBYPASS2', 60000.00, 'MWK', 'approved', $4)`,
              [companyA, sub!.id, invId, ownerA]
            );
          }),
        /unique|duplicate/i
      );
    });

    // #9: Concurrent duplicate references return HTTP 409 (never HTTP 500)
    await test('#9: Concurrent duplicate payment references return 201 + 409 (never 500)', async () => {
      const inv1 = await makeInvoice(companyA, '40000.00', 'silver');
      const inv2 = await makeInvoice(companyB, '40000.00', 'silver', ownerB);
      const tokenB = (
        await reqJson(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'p2b1_owner_b', password: 'StrongPassword99!' },
        })
      ).json.sessionToken;

      const results = await Promise.all([
        reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
          token: tokenA,
          body: { invoiceId: Number(inv1.id), paymentMethod: 'bank_transfer', paymentReference: 'RACE-REF-2026', amountPaid: '40000.00' },
        }),
        reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
          token: tokenB,
          body: { invoiceId: Number(inv2.id), paymentMethod: 'bank_transfer', paymentReference: 'race ref 2026', amountPaid: '40000.00' },
        }),
      ]);
      const statuses = results.map(r => r.status).sort();
      assert.deepEqual(statuses, [201, 409]);
      const conflict = results.find(r => r.status === 409)!;
      assert.equal(conflict.json.code, 'DUPLICATE_PAYMENT_REFERENCE');
    });

    // #16: Failed subscription activation rolls back invoice settlement and payment approval
    await test('#16: Failed subscription activation rolls back invoice settlement and payment approval atomically', async () => {
      const inv = await makeInvoice(companyA, '75000.00', 'gold');
      const invId = Number(inv.id);
      const subBefore = await db.withSystemDb(tx => getCompanySubscription(tx, companyA));

      const pay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: companyA,
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'REF-ROLLBACK-16',
          amountPaid: '75000.00',
          actor: { userId: ownerA, username: 'p2b1_owner_a', scope: 'owner' },
        })
      );

      // Force activation failure inside the transaction via a temporary trigger on subscriptions
      await db.withSystemDb(tx =>
        tx.exec(`
          CREATE OR REPLACE FUNCTION trg_test_fail_sub_activation() RETURNS TRIGGER AS $$
          BEGIN
            RAISE EXCEPTION 'Simulated activation failure';
          END;
          $$ LANGUAGE plpgsql;
          CREATE TRIGGER trg_test_fail_sub_activation
            BEFORE UPDATE ON subscriptions
            FOR EACH ROW EXECUTE FUNCTION trg_test_fail_sub_activation();
        `)
      );

      try {
        await assert.rejects(
          () =>
            db.withSystemDb(tx =>
              verifyManualPayment(tx, {
                submissionId: Number(pay.id),
                decision: 'approve',
                actor: { userId: superAdminId, username: 'p2b1_super' },
              })
            ),
          /Simulated activation failure/
        );
      } finally {
        await db.withSystemDb(tx =>
          tx.exec(`
            DROP TRIGGER IF EXISTS trg_test_fail_sub_activation ON subscriptions;
            DROP FUNCTION IF EXISTS trg_test_fail_sub_activation();
          `)
        );
      }

      // Verify full rollback: payment still pending_verification, invoice still pending_verification, subscription unchanged
      const after = await db.withSystemDb(async tx => {
        const p = await tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [pay.id]);
        const i = await tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [invId]);
        const s = await getCompanySubscription(tx, companyA);
        const ev = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE event_type = 'PAYMENT_APPROVED' AND entity_id = $1`,
          [pay.id]
        );
        return { payStatus: p.rows[0].status, invStatus: i.rows[0].status, subEnd: s!.currentPeriodEnd, approvedAudits: Number(ev.rows[0].cnt) };
      });
      assert.equal(after.payStatus, 'pending_verification');
      assert.equal(after.invStatus, 'pending_verification');
      assert.equal(after.subEnd, subBefore!.currentPeriodEnd);
      assert.equal(after.approvedAudits, 0);
    });

    // #17: Failed invoice settlement does not activate the subscription
    await test('#17: Failed invoice settlement rolls back payment approval and does not activate subscription', async () => {
      const inv = await makeInvoice(companyA, '95000.00', 'gold');
      const invId = Number(inv.id);
      const subBefore = await db.withSystemDb(tx => getCompanySubscription(tx, companyA));

      const pay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: companyA,
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'REF-ROLLBACK-17',
          amountPaid: '95000.00',
          actor: { userId: ownerA, username: 'p2b1_owner_a', scope: 'owner' },
        })
      );

      await db.withSystemDb(tx =>
        tx.exec(`
          CREATE OR REPLACE FUNCTION trg_test_fail_inv_settle() RETURNS TRIGGER AS $$
          BEGIN
            IF NEW.status = 'paid' THEN
              RAISE EXCEPTION 'Simulated invoice settlement failure';
            END IF;
            RETURN NEW;
          END;
          $$ LANGUAGE plpgsql;
          CREATE TRIGGER trg_test_fail_inv_settle
            BEFORE UPDATE ON subscription_invoices
            FOR EACH ROW EXECUTE FUNCTION trg_test_fail_inv_settle();
        `)
      );

      try {
        await assert.rejects(
          () =>
            db.withSystemDb(tx =>
              verifyManualPayment(tx, {
                submissionId: Number(pay.id),
                decision: 'approve',
                actor: { userId: superAdminId, username: 'p2b1_super' },
              })
            ),
          /Simulated invoice settlement failure/
        );
      } finally {
        await db.withSystemDb(tx =>
          tx.exec(`
            DROP TRIGGER IF EXISTS trg_test_fail_inv_settle ON subscription_invoices;
            DROP FUNCTION IF EXISTS trg_test_fail_inv_settle();
          `)
        );
      }

      const after = await db.withSystemDb(async tx => {
        const p = await tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [pay.id]);
        const i = await tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [invId]);
        const s = await getCompanySubscription(tx, companyA);
        return { payStatus: p.rows[0].status, invStatus: i.rows[0].status, subPlan: s!.planSlug, subEnd: s!.currentPeriodEnd };
      });
      assert.equal(after.payStatus, 'pending_verification');
      assert.equal(after.invStatus, 'pending_verification');
      assert.equal(after.subPlan, subBefore!.planSlug);
      assert.equal(after.subEnd, subBefore!.currentPeriodEnd);
    });

    // Phase 2B-1.2: Migration 0171 up/down/up verification
    await test('Phase 2B-1.2: Migration 0171 applies cleanly, rolls back, and re-applies', async () => {
      const pg = new PGlite();
      await migrateUp(pg, { targetVersion: '0170' });
      await migrateUp(pg, { targetVersion: '0171' });
      const col1 = await pg.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'subscription_payment_submissions' AND column_name = 'idempotency_request_hash'`
      );
      assert.equal(col1.rows.length, 1);

      await migrateDown(pg, { steps: 1 });
      const col2 = await pg.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'subscription_payment_submissions' AND column_name = 'idempotency_request_hash'`
      );
      assert.equal(col2.rows.length, 0);

      await migrateUp(pg, { targetVersion: '0171' });
      const col3 = await pg.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'subscription_payment_submissions' AND column_name = 'idempotency_request_hash'`
      );
      assert.equal(col3.rows.length, 1);
      await pg.close();
    });

    // Phase 2B-1.2: Defect A & Defect B (advisory-lock concurrent replay, full fingerprint, legacy NULL fallback, blank header)
    await test('Phase 2B-1.2: Complete idempotency fingerprint, CRLF/method normalization, legacy fallback, concurrent same-key replay & blank header', async () => {
      const inv = await makeInvoice(companyA, '62000.00', 'silver');
      const invId = Number(inv.id);
      const file1 = await insertStoredFile(db, companyA, ownerA, 'idem-receipt-1.pdf');
      const file2 = await insertStoredFile(db, companyA, ownerA, 'idem-receipt-2.pdf');

      // Blank/whitespace-only Idempotency-Key header -> 400 INVALID_IDEMPOTENCY_KEY
      const blankHdr = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: billingTokenA,
        idempotencyKey: '   ',
        body: {
          invoiceId: invId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'REF-IDEM-BLANK-1',
          amountPaid: '62000.00',
        },
      });
      assert.equal(blankHdr.status, 400);
      assert.equal(blankHdr.json.code, 'INVALID_IDEMPOTENCY_KEY');

      const key = 'idem-2b12-full-fingerprint';
      const baseBody = {
        invoiceId: invId,
        paymentMethod: 'bank_transfer',
        paymentReference: 'REF-IDEM-2B12-1',
        amountPaid: '62000.00',
        paidOn: '2026-12-22',
        evidenceStoredFileId: file1,
        notes: 'Deposit slip A\r\nBranch Lilongwe  ',
      };

      // Concurrent identical requests (one with CRLF/trailing whitespace, one normalized, case-varied method)
      const [c1, c2] = await Promise.all([
        reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
          token: billingTokenA,
          idempotencyKey: key,
          body: baseBody,
        }),
        reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
          token: billingTokenA,
          idempotencyKey: key,
          body: {
            ...baseBody,
            paymentMethod: 'BANK_TRANSFER',
            notes: 'Deposit slip A\nBranch Lilongwe',
          },
        }),
      ]);
      const statuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 201], `Expected [200, 201] for concurrent identical requests, got ${JSON.stringify(statuses)}`);
      assert.equal(Number(c1.json.payment.id), Number(c2.json.payment.id));
      assert.equal([c1.json.payment.idempotentReplay, c2.json.payment.idempotentReplay].filter(Boolean).length, 1);

      // Fingerprint mismatch on EACH previously omitted field -> 409 IDEMPOTENCY_KEY_CONFLICT
      const mutations = [
        { label: 'paymentMethod', patch: { paymentMethod: 'mobile_money' } },
        { label: 'paidOn', patch: { paidOn: '2026-12-23' } },
        { label: 'evidenceStoredFileId', patch: { evidenceStoredFileId: file2 } },
        { label: 'notes', patch: { notes: 'Deposit slip B' } },
      ];
      for (const m of mutations) {
        const res = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
          token: billingTokenA,
          idempotencyKey: key,
          body: { ...baseBody, ...m.patch },
        });
        assert.equal(res.status, 409, `Expected 409 when changing ${m.label}`);
        assert.equal(res.json.code, 'IDEMPOTENCY_KEY_CONFLICT', `Expected IDEMPOTENCY_KEY_CONFLICT for ${m.label}`);
      }

      // Legacy NULL hash fallback still enforces full field equality
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscription_payment_submissions SET idempotency_request_hash = NULL WHERE id = $1`,
          [c1.json.payment.id]
        )
      );
      const legacyReplay = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: billingTokenA,
        idempotencyKey: key,
        body: { ...baseBody, notes: 'Deposit slip A\nBranch Lilongwe' },
      });
      assert.equal(legacyReplay.status, 200);
      assert.equal(legacyReplay.json.payment.idempotentReplay, true);

      const legacyConflict = await reqJson(baseUrl, 'POST', '/api/subscriptions/payments', {
        token: billingTokenA,
        idempotencyKey: key,
        body: { ...baseBody, notes: 'Tampered after legacy fallback' },
      });
      assert.equal(legacyConflict.status, 409);
      assert.equal(legacyConflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

      const auditCnt = await db.withSystemDb(async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND entity_type = 'subscription_payment_submissions'
              AND entity_id = $2 AND event_type = 'PAYMENT_SUBMITTED'`,
          [companyA, c1.json.payment.id]
        );
        return Number(r.rows[0].cnt);
      });
      assert.equal(auditCnt, 1, 'Expected exactly one PAYMENT_SUBMITTED audit event');
    });

    console.log(`\nALL ${passed} PHASE 2B-1 PAYMENT INTEGRITY TESTS PASSED.`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
  }
}

main().catch(err => {
  console.error('Phase 2B-1 Payment Integrity tests FAILED:', err);
  process.exit(1);
});
