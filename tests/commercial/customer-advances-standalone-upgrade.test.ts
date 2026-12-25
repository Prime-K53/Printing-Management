import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createCookieClient } from '../helpers/testServer.ts';
import { ActorContext } from '../../src/server/services/accountingEngine.ts';
import {
  allocateCustomerAdvance,
  createCustomerAdvanceReceipt,
  getCustomerAdvanceDetails,
  getCustomerAdvanceReport,
  getCustomerAdvancesOverview,
  getCustomerAdvancesReconciliation,
  getCustomerAdvanceSummaryForCustomer,
  listAdvanceAuditEvents,
  reallocateCustomerAdvance,
  reverseAdvanceAllocation,
  reverseCustomerAdvanceReceipt,
  type AdvanceReportType,
} from '../../src/server/services/customerAdvanceService.ts';
import {
  createInvoiceOrSalesReceipt,
  recordCustomerPayment,
} from '../../src/server/services/salesService.ts';
import { parseDecimal4, formatDecimal4 } from '../../src/shared/decimal.ts';

async function loginAs(baseUrl: string, identifier: string, password = 'PrintingAdmin#2026') {
  const client = createCookieClient(baseUrl);
  const res = await client.request('POST', '/api/auth/login', { body: { identifier, password } });
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${res.status} ${res.text}`);
  const csrfRes = await client.request('GET', '/api/auth/csrf-token');
  const csrfToken: string = csrfRes.json?.csrfToken || '';
  return { client, csrfToken };
}

test('Customer Advances Standalone Upgrade: independent receipt, optional refs, partial/multi/re-allocation, single reversal, immutable audit, customer summary separation, 10 reports, GL 2320 reconciliation & RBAC', async () => {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const db = srv.db;
    const today = new Date().toISOString().slice(0, 10);

    const boot = await db.withSystemDb(async (tx: any) => {
      const users = await tx.query(
        `SELECT u.id, u.username, m.company_id, m.role
           FROM users u
           JOIN company_memberships m ON m.user_id = u.id
          WHERE u.is_active = TRUE
          ORDER BY m.company_id ASC, u.id ASC`
      );
      return users.rows;
    });

    const adminRow = boot.find((u: any) => u.username === 'admin');
    const accountantRow = boot.find((u: any) => u.username === 'accountant');
    const bookkeeperRow = boot.find((u: any) => u.username === 'bookkeeper');
    assert.ok(adminRow && accountantRow && bookkeeperRow, 'Seed users exist');

    const companyId = Number(adminRow.company_id);
    const adminActor: ActorContext = { userId: Number(adminRow.id), username: 'admin', role: 'Administrator' };

    // ── Fixture setup ────────────────────────────────────────────────────────
    const fx = await db.withCompanyDb(companyId, async (tx) => {
      const bank = (await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id ASC LIMIT 1`,
        [companyId]
      )).rows[0];
      assert.ok(bank, 'Bank account exists');

      const income = (await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id ASC LIMIT 1`,
        [companyId]
      )).rows[0];
      assert.ok(income, 'Income account exists');

      const custA = Number((await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, is_active)
         VALUES ($1, 'Alpha Print Client', 'Alpha Print Client', TRUE) RETURNING id`,
        [companyId]
      )).rows[0].id);

      const custB = Number((await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, is_active)
         VALUES ($1, 'Beta Other Client', 'Beta Other Client', TRUE) RETURNING id`,
        [companyId]
      )).rows[0].id);

      const quoteA = Number((await tx.query<{ id: number }>(
        `INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total)
         VALUES ($1, 'QT-ADV-UPG-A', $2, 'Q4 Brochures Draft', 'draft', 20000.0000) RETURNING id`,
        [companyId, custA]
      )).rows[0].id);

      const quoteB = Number((await tx.query<{ id: number }>(
        `INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total)
         VALUES ($1, 'QT-ADV-UPG-B', $2, 'Beta Quote Draft', 'draft', 15000.0000) RETURNING id`,
        [companyId, custB]
      )).rows[0].id);

      const invA1 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: custA,
        invoiceDate: today,
        dueDate: today,
        lines: [{ description: 'Brochures batch 1', quantity: 1, rate: '40000.00', incomeAccountId: Number(income.id), taxable: false }],
      });
      const invA2 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: custA,
        invoiceDate: today,
        dueDate: today,
        lines: [{ description: 'Posters batch 2', quantity: 1, rate: '30000.00', incomeAccountId: Number(income.id), taxable: false }],
      });
      const invA3 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: custA,
        invoiceDate: today,
        dueDate: today,
        lines: [{ description: 'Banners batch 3', quantity: 1, rate: '25000.00', incomeAccountId: Number(income.id), taxable: false }],
      });
      const invB1 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: custB,
        invoiceDate: today,
        dueDate: today,
        lines: [{ description: 'Beta Flyers', quantity: 1, rate: '10000.00', incomeAccountId: Number(income.id), taxable: false }],
      });

      // Record an ordinary unapplied customer payment for custA (separate from GL 2320)
      const ordinaryPmt = await recordCustomerPayment(tx, companyId, adminActor, {
        customerId: custA,
        paymentDate: today,
        amount: '12345.00',
        paymentMethod: 'Bank Transfer',
        depositToAccountId: Number(bank.id),
        referenceNumber: 'ORD-UNAPPLIED-001',
        allocations: [],
      });

      return {
        bankAccountId: Number(bank.id),
        incomeAccountId: Number(income.id),
        custA,
        custB,
        quoteA,
        quoteB,
        invA1Id: Number(invA1.invoice.id),
        invA1Num: String(invA1.invoice.invoiceNumber),
        invA2Id: Number(invA2.invoice.id),
        invA2Num: String(invA2.invoice.invoiceNumber),
        invA3Id: Number(invA3.invoice.id),
        invA3Num: String(invA3.invoice.invoiceNumber),
        invB1Id: Number(invB1.invoice.id),
        ordinaryPmtId: Number((ordinaryPmt as any).payment?.id ?? (ordinaryPmt as any).id),
      };
    });

    // ── 1. Reject cross-customer optional reference ──────────────────────────
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, (tx) =>
          createCustomerAdvanceReceipt(tx, companyId, adminActor, {
            customerId: fx.custA,
            sourceType: 'unallocated',
            paymentDate: today,
            paymentMethod: 'Bank Transfer',
            depositToAccountId: fx.bankAccountId,
            amount: '10000.00',
            referenceNumber: 'ADV-XREF-BAD',
            relatedQuoteId: fx.quoteB,
          })
        ),
      /customer|not found|match|mismatch/i,
      'Cross-customer optional commercial reference must be rejected'
    );

    // ── 2. Standalone unallocated receipt (no quote/SO/contract required) ────
    const rec1 = await db.withCompanyDb(companyId, async (tx) => {
      const beforeRev = (await tx.query<{ s: string }>(
        `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::text AS s
           FROM journal_lines jl
           JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
           JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
          WHERE jl.company_id = $1 AND a.account_type = 'Income' AND jt.source_type = 'customer_advance'`,
        [companyId]
      )).rows[0].s;

      const r1 = await createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custA,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        depositToAccountId: fx.bankAccountId,
        amount: '100000.00',
        referenceNumber: 'ADV-STANDALONE-001',
        externalPaymentReference: 'EFT-NBM-998877',
        description: 'Upfront print credit deposit for Q4 campaigns',
        relatedQuoteId: fx.quoteA, // draft quote — informational only, no auto-allocation
      });

      const afterRev = (await tx.query<{ s: string }>(
        `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::text AS s
           FROM journal_lines jl
           JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
           JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
          WHERE jl.company_id = $1 AND a.account_type = 'Income' AND jt.source_type = 'customer_advance'`,
        [companyId]
      )).rows[0].s;

      assert.equal(parseDecimal4(beforeRev), 0n);
      assert.equal(parseDecimal4(afterRev), 0n, 'Advance receipt must NOT recognize premature revenue');
      assert.equal(r1.advance.sourceType, 'unallocated');
      assert.equal(r1.advance.availableBalance, 100000);
      assert.equal(r1.advance.allocatedAmount, 0);
      assert.equal(r1.advance.externalPaymentReference, 'EFT-NBM-998877');
      assert.equal(r1.advance.description, 'Upfront print credit deposit for Q4 campaigns');
      assert.equal(r1.advance.relatedQuoteNumber, 'QT-ADV-UPG-A');

      // Second standalone receipt for multi-advance -> 1 invoice test
      const r2 = await createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custA,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Mobile Money',
        depositToAccountId: fx.bankAccountId,
        amount: '20000.00',
        referenceNumber: 'ADV-STANDALONE-002',
        externalPaymentReference: 'AIRTEL-MM-5566',
        description: 'Top-up standalone advance',
      });

      // Third receipt to verify reversed advance cannot be allocated
      const r3 = await createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custA,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        depositToAccountId: fx.bankAccountId,
        amount: '5000.00',
        referenceNumber: 'ADV-TO-REVERSE-003',
      });
      await reverseCustomerAdvanceReceipt(tx, companyId, adminActor, r3.advance.id, 'Entered in error');

      return { r1, r2, r3 };
    });

    // Reject allocating reversed advance
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, (tx) =>
          allocateCustomerAdvance(tx, companyId, adminActor, {
            advanceId: rec1.r3.advance.id,
            allocations: [{ invoiceId: fx.invA1Id, amount: '1000.00' }],
            reason: 'Should fail',
          })
        ),
      /reversed/i,
      'Reversed advance cannot be allocated'
    );

    // Reject cross-customer allocation
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, (tx) =>
          allocateCustomerAdvance(tx, companyId, adminActor, {
            advanceId: rec1.r1.advance.id,
            allocations: [{ invoiceId: fx.invB1Id, amount: '5000.00' }],
            reason: 'Cross customer attempt',
          })
        ),
      /customer|ownership|mismatch/i,
      'Cross-customer allocation must be rejected'
    );

    // Reject over-allocation exceeding invoice balance due
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, (tx) =>
          allocateCustomerAdvance(tx, companyId, adminActor, {
            advanceId: rec1.r1.advance.id,
            allocations: [{ invoiceId: fx.invA1Id, amount: '99999.00' }],
            reason: 'Over invoice due',
          })
        ),
      /exceed|balance/i,
      'Allocation exceeding invoice balance due must be rejected'
    );

    // ── 3. Partial allocation + 1 advance -> multiple invoices ──────────────
    const multiAlloc = await db.withCompanyDb(companyId, async (tx) => {
      // Apply r1 (100,000) to invA1 (25,000 partial of 40,000) and invA2 (30,000 full) -> carry forward 45,000
      const res = await allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: rec1.r1.advance.id,
        allocations: [
          { invoiceId: fx.invA1Id, amount: '25000.00' },
          { invoiceId: fx.invA2Id, amount: '30000.00' },
        ],
        reason: 'Partial + full multi-invoice allocation',
      });
      assert.equal(res.remainingAdvanceBalance, 45000);
      assert.equal(res.advanceStatus, 'partially_allocated');

      // Apply r2 (20,000) to remaining 15,000 on invA1 -> multiple advances -> 1 invoice!
      const res2 = await allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: rec1.r2.advance.id,
        allocations: [{ invoiceId: fx.invA1Id, amount: '15000.00' }],
        reason: 'Second advance settling remainder of invoice A1',
      });
      assert.equal(res2.remainingAdvanceBalance, 5000);

      const invA1Bal = (await tx.query<{ balance_due: string; status: string }>(
        `SELECT balance_due::text, status FROM invoices WHERE company_id = $1 AND id = $2`,
        [companyId, fx.invA1Id]
      )).rows[0];
      assert.equal(parseDecimal4(invA1Bal.balance_due), 0n, 'invA1 fully settled by two advances');
      assert.equal(invA1Bal.status, 'paid');

      return { allocToA1FromR1: res.allocations[0], allocToA2FromR1: res.allocations[1] };
    });

    // ── 4. Single allocation reversal (no duplicate cash receipt) ────────────
    const bankCountBeforeRev = await db.withCompanyDb(companyId, async (tx) => {
      return Number((await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM bank_transactions WHERE company_id = $1`,
        [companyId]
      )).rows[0].cnt);
    });

    const revRes = await db.withCompanyDb(companyId, async (tx) => {
      const r = await reverseAdvanceAllocation(tx, companyId, adminActor, {
        allocationId: multiAlloc.allocToA1FromR1.id,
        reason: 'Applied to wrong invoice batch',
      });
      assert.equal(r.restoredAmount, 25000);
      assert.equal(r.availableBalance, 70000); // 45,000 + 25,000
      assert.equal(r.invoiceBalanceDue, 25000);
      return r;
    });

    const bankCountAfterRev = await db.withCompanyDb(companyId, async (tx) => {
      return Number((await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM bank_transactions WHERE company_id = $1`,
        [companyId]
      )).rows[0].cnt);
    });
    assert.equal(bankCountAfterRev, bankCountBeforeRev, 'Allocation reversal must NOT duplicate cash/bank transactions');
    assert.ok(revRes.reversalJournalTxnId > 0, 'Reversal journal posted');

    // Duplicate reversal must fail
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, (tx) =>
          reverseAdvanceAllocation(tx, companyId, adminActor, {
            allocationId: multiAlloc.allocToA1FromR1.id,
            reason: 'Second reversal attempt',
          })
        ),
      /already.*reversed/i,
      'Duplicate allocation reversal must be rejected'
    );

    // ── 5. Atomic reallocation from invA2 -> invA3 ───────────────────────────
    const reallocOut = await db.withCompanyDb(companyId, async (tx) => {
      const realloc = await reallocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: rec1.r1.advance.id,
        reverseAllocationId: multiAlloc.allocToA2FromR1.id, // 30,000
        allocations: [{ invoiceId: fx.invA3Id, amount: '25000.00' }],
        reason: 'Move credit from batch 2 to urgent batch 3',
      });
      assert.equal(realloc.reversed.restoredAmount, 30000);
      assert.equal(realloc.reallocated.allocatedTotal, 25000);
      // Available: 70,000 + 30,000 - 25,000 = 75,000
      assert.equal(realloc.reallocated.remainingAdvanceBalance, 75000);

      // Verify full immutable audit timeline on r1
      const events = await listAdvanceAuditEvents(tx, companyId, rec1.r1.advance.id);
      const types = events.map((e) => e.eventType);
      assert.ok(types.includes('receipt_posted'), 'audit includes receipt_posted');
      assert.ok(types.includes('partial_allocation'), 'audit includes partial_allocation');
      assert.ok(types.includes('allocation_reversed'), 'audit includes allocation_reversed');
      assert.ok(types.includes('reallocation'), 'audit includes reallocation');

      // Check detail payload includes journal entries & audit events
      const detail = await getCustomerAdvanceDetails(tx, companyId, rec1.r1.advance.id);
      assert.ok((detail.journalEntries || []).length >= 3, 'detail returns GL journal entries');
      assert.ok((detail.auditEvents || []).length >= 4, 'detail returns audit events');
      assert.ok(
        detail.allocations.some((a) => a.id === multiAlloc.allocToA1FromR1.id && a.isReversed),
        'reversed allocation flagged as isReversed'
      );

      return { auditEventId: events[0].id };
    });

    // Verify DB append-only trigger blocks UPDATE and DELETE on customer_advance_audit_events (separate txs!)
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, (tx) =>
          tx.query(
            `UPDATE customer_advance_audit_events SET reason = 'tampered' WHERE company_id = $1 AND id = $2`,
            [companyId, reallocOut.auditEventId]
          )
        ),
      /append-only|immutable|cannot/i,
      'Audit event UPDATE must be blocked by DB trigger'
    );
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, (tx) =>
          tx.query(
            `DELETE FROM customer_advance_audit_events WHERE company_id = $1 AND id = $2`,
            [companyId, reallocOut.auditEventId]
          )
        ),
      /append-only|immutable|cannot/i,
      'Audit event DELETE must be blocked by DB trigger'
    );

    // ── 6. Customer summary separates advances from ordinary unapplied pmts ──
    await db.withCompanyDb(companyId, async (tx) => {
      const summary = await getCustomerAdvanceSummaryForCustomer(tx, companyId, fx.custA);
      // Active advances for custA: r1 (100k, alloc 25k, avail 75k) + r2 (20k, alloc 15k, avail 5k)
      assert.equal(summary.summary.activeCount, 2);
      assert.equal(summary.summary.totalReceived, 120000);
      assert.equal(summary.summary.totalAllocated, 40000);
      assert.equal(summary.summary.availableBalance, 80000);
      // Ordinary unapplied payment reported separately (no double counting!)
      assert.equal(summary.summary.ordinaryUnappliedPaymentsCount, 1);
      assert.equal(summary.summary.ordinaryUnappliedPaymentsTotal, 12345);
    });

    // ── 7. All 10 Reports run & reconcile to GL 2320 ─────────────────────────
    await db.withCompanyDb(companyId, async (tx) => {
      const recon = await getCustomerAdvancesReconciliation(tx, companyId, adminActor);
      assert.equal(recon.isReconciled, true, `GL 2320 must reconcile (variance=${recon.variance4})`);
      assert.equal(formatDecimal4(parseDecimal4(recon.variance4)), '0.0000');
      assert.ok(recon.subledger.netSubledgerLiability >= 80000);

      const ov = await getCustomerAdvancesOverview(tx, companyId, {});
      assert.ok(ov.totalAdvancesReceived >= 120000);
      assert.equal(ov.totalUnallocated, recon.subledger.netSubledgerLiability);
      assert.ok((ov.partiallyAllocatedCount ?? 0) >= 2);
      assert.equal(ov.outstandingLiability, recon.subledger.netSubledgerLiability);

      const allReports: AdvanceReportType[] = [
        'register',
        'available',
        'partially_allocated',
        'fully_allocated',
        'allocation_history',
        'refunds',
        'liability_summary',
        'ageing',
        'customer_balances',
        'invoice_reconciliation',
      ];
      for (const rType of allReports) {
        const rep = await getCustomerAdvanceReport(tx, companyId, adminActor, rType);
        assert.equal(rep.reportType, rType);
        assert.ok(rep.title.length > 0);
        assert.ok(Array.isArray(rep.rows));
        assert.equal(rep.reconciliation?.isReconciled, true, `Report ${rType} must show reconciled GL 2320`);
      }
    });

    // ── 8. HTTP API & RBAC permission checks ─────────────────────────────────
    const bookkeeper = await loginAs(srv.baseUrl, 'bookkeeper');
    const accountant = await loginAs(srv.baseUrl, 'accountant');

    // Bookkeeper can view customer summary and reports, CANNOT reverse allocations
    const bkSum = await bookkeeper.client.request('GET', `/api/customer-advances/customer/${fx.custA}/summary`);
    assert.equal(bkSum.status, 200);
    assert.equal(bkSum.json.summary.ordinaryUnappliedPaymentsTotal, 12345);

    const bkRep = await bookkeeper.client.request('GET', '/api/customer-advances/reports/register');
    assert.equal(bkRep.status, 200);

    const bkRev = await bookkeeper.client.request(
      'POST',
      `/api/customer-advances/allocations/${multiAlloc.allocToA2FromR1.id}/reverse`,
      { body: { reason: 'Unauthorized attempt' }, headers: { 'x-csrf-token': bookkeeper.csrfToken } }
    );
    assert.equal(bkRev.status, 403, 'Bookkeeper must be denied customer_advances:reverse_allocations');

    // Accountant can view audit history & reports
    const accAudit = await accountant.client.request('GET', `/api/customer-advances/${rec1.r1.advance.id}/audit`);
    assert.equal(accAudit.status, 200);
    assert.ok(accAudit.json.events.length >= 4);

    const accRep = await accountant.client.request('GET', '/api/customer-advances/reports/invoice_reconciliation');
    assert.equal(accRep.status, 200);
    assert.equal(accRep.json.reconciliation.isReconciled, true);

    console.log('✓ Customer Advances standalone upgrade verification test passed!');
  } finally {
    await srv.close();
  }
});
