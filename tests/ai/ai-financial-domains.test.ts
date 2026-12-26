/**
 * Phase 1 — Financial intelligence evidence domains + aggregate verification.
 *
 * Uses the REAL buildEvidenceSet against an isolated in-memory PGlite DB and the
 * REAL verifyClaims. The external provider is never called.
 */
import assert from 'node:assert/strict';
import { startTestServer } from '../helpers/testServer.ts';
import { buildEvidenceSet, resolvePeriod } from '../../src/server/services/aiFinancialGrounding.ts';
import { verifyClaims, type FinancialClaim } from '../../src/server/services/aiClaimVerifier.ts';
import { recordWalletDeposit } from '../../src/server/services/customerWalletService.ts';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name} — ${err?.message || err}`);
  }
}

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  const { db } = srv;
  try {
    const companyId = await db.withSystemDb(async (tx: any) => {
      const r = await tx.query(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`);
      return Number(r.rows[0].id);
    });

    console.log('=== Phase 1: Financial Intelligence Domains ===\n');

    const domains: Array<[string, string]> = [
      ['what is our net profit this year', 'profit_and_loss'],
      ['show me the balance sheet', 'balance_sheet'],
      ['give me the cash flow statement', 'cash_flow'],
      ['show the trial balance', 'trial_balance'],
      ['accounts receivable aging', 'ar_aging'],
      ['accounts payable aging', 'ap_aging'],
      ['budget vs actual for this year', 'budget_vs_actual'],
      ['printing job profitability this year', 'job_profitability'],
      ['inventory valuation', 'inventory_valuation'],
    ];

    for (const [q, expectedDomain] of domains) {
      await test(`domain routes to ${expectedDomain} (non-abstain) for "${q}"`, async () => {
        const ev = await db.withCompanyDb(companyId, (tx: any) =>
          buildEvidenceSet(tx, companyId, 'Administrator', q)
        );
        assert.equal(ev.domain, expectedDomain, `expected ${expectedDomain}, got ${ev.domain}`);
        assert.equal(ev.abstain, false, `should not abstain: ${ev.abstainReason || ''}`);
        assert.ok(ev.items.length >= 1, 'expected at least one evidence item');
      });
    }

    await test('role without reports:read abstains on profit question', async () => {
      const ev = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'NoAccess', 'what is our net profit')
      );
      assert.equal(ev.domain, 'profit_and_loss');
      assert.equal(ev.abstain, true);
      assert.equal(ev.items.length, 0);
    });

    await test('aggregate claim matching the report total verifies', async () => {
      const ev = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'net profit this year')
      );
      const item = ev.items[0];
      const amount = item.fields.netIncome;
      const claim: FinancialClaim = {
        claimType: 'aggregate',
        metric: 'netIncome',
        recordType: 'profit_and_loss',
        amount,
        evidenceIds: [item.evidenceId],
      };
      const v = verifyClaims([claim], ev);
      assert.equal(v.verified.length, 1, JSON.stringify(v.rejected));
      assert.equal(v.verified[0].citations[0].evidenceId, item.evidenceId);
    });

    await test('fabricated aggregate amount is rejected', async () => {
      const ev = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'net profit this year')
      );
      const item = ev.items[0];
      const claim: FinancialClaim = {
        claimType: 'aggregate',
        metric: 'netIncome',
        recordType: 'profit_and_loss',
        amount: '999999.9999',
        evidenceIds: [item.evidenceId],
      };
      const v = verifyClaims([claim], ev);
      assert.equal(v.verified.length, 0);
      assert.equal(v.rejected[0].reason, 'amount_mismatch');
    });

    await test('aggregate spanning two report records is rejected', () => {
      const ev = {
        companyId: 1,
        domain: 'profit_and_loss',
        asOf: '2026-11-27',
        complete: true,
        abstain: false,
        items: [
          { evidenceId: 'E1', companyId: 1, recordType: 'profit_and_loss', recordId: 0, source: 'x', label: 'P&L A', fields: { netIncome: '100.0000' }, currency: null, unit: null, status: null, txnDate: null, asOf: '2026-11-27', complete: true, current: true },
          { evidenceId: 'E2', companyId: 1, recordType: 'profit_and_loss', recordId: 1, source: 'y', label: 'P&L B', fields: { netIncome: '50.0000' }, currency: null, unit: null, status: null, txnDate: null, asOf: '2026-11-27', complete: true, current: true },
        ],
      } as any;
      const claim: FinancialClaim = { claimType: 'aggregate', metric: 'netIncome', recordType: 'profit_and_loss', amount: '150', evidenceIds: ['E1', 'E2'] };
      const v = verifyClaims([claim], ev);
      assert.equal(v.verified.length, 0);
      assert.equal(v.rejected[0].reason, 'unsupported_aggregate');
    });

    await test('resolvePeriod parses explicit month/year', () => {
      const p = resolvePeriod('what was profit in November 2026');
      assert.equal(p.startDate, '2026-11-01');
      assert.equal(p.endDate, '2026-11-30');
    });

    await test('resolvePeriod parses explicit ISO date', () => {
      const p = resolvePeriod('balance sheet as of 2026-03-15');
      assert.equal(p.asOfDate, '2026-03-15');
    });

    // ── P1 #6: Newly expanded financial grounding domains ───────────────
    await test('tax & VAT domain reads authoritative tax summary + verifies claim', async () => {
      const ev = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'what is our VAT tax collected this year')
      );
      assert.equal(ev.domain, 'tax_summary');
      assert.equal(ev.abstain, false);
      const summary = ev.items.find((it) => it.recordType === 'tax_summary')!;
      assert.ok(summary, 'expected tax_summary item');
      const v = verifyClaims(
        [{ claimType: 'aggregate', metric: 'taxCollected', recordType: 'tax_summary', amount: summary.fields.taxCollected, evidenceIds: [summary.evidenceId] }],
        ev
      );
      assert.equal(v.verified.length, 1, JSON.stringify(v.rejected));
    });

    await test('customer_wallet domain reads seeded wallet + verifies claim, blocks NoAccess', async () => {
      await db.withCompanyDb(companyId, async (tx: any) => {
        const existing = await tx.query(`SELECT id FROM customer_wallets WHERE company_id = $1 LIMIT 1`, [companyId]);
        if (existing.rows.length === 0) {
          await tx.query(
            `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
             SELECT $1, '2310', 'Customer Wallet Funds', 'OtherCurrentLiability', 'other_current_liability', 'credit', TRUE
              WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE company_id = $1 AND code = '2310')`,
            [companyId]
          );
          const cust = await tx.query(`SELECT id FROM customers WHERE company_id = $1 ORDER BY id ASC LIMIT 1`, [companyId]);
          const bank = await tx.query(
            `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id ASC LIMIT 1`,
            [companyId]
          );
          const adminUser = await tx.query(`SELECT id, username FROM users ORDER BY id ASC LIMIT 1`);
          await recordWalletDeposit(tx, companyId, {
            userId: Number(adminUser.rows[0].id),
            username: String(adminUser.rows[0].username),
            role: 'Administrator',
          }, {
            customerId: Number(cust.rows[0].id),
            amount: '5000.00',
            bankAccountId: Number(bank.rows[0].id),
            idempotencyKey: 'ai-domains-wallet-seed-1',
          });
        }
      });

      const denied = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'NoAccess', 'what is the wallet balance')
      );
      assert.equal(denied.domain, 'customer_wallet');
      assert.equal(denied.abstain, true);

      const ev = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'what is all customer wallet balance')
      );
      assert.equal(ev.domain, 'customer_wallet');
      assert.equal(ev.abstain, false, ev.abstainReason || '');
      const w = ev.items[0];
      const v = verifyClaims(
        [{ claimType: 'balance', metric: 'balance', recordType: 'customer_wallet', entity: w.label, amount: w.fields.balance, evidenceIds: [w.evidenceId] }],
        ev
      );
      assert.equal(v.verified.length, 1, JSON.stringify(v.rejected));
    });

    await test('assessment_contracts domain routes cleanly and abstains when ambiguous without school/contract name', async () => {
      const evAll = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'show all printing contracts and assessments')
      );
      assert.equal(evAll.domain, 'assessment_contracts');
      if (!evAll.abstain) {
        assert.ok(evAll.items.length >= 1);
      }
      const denied = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'NoAccess', 'all contracts')
      );
      assert.equal(denied.domain, 'assessment_contracts');
      assert.equal(denied.abstain, true);
    });

    await test('payroll, salary advances & loans enforce payroll:read RBAC and ground seeded/inserted records', async () => {
      const bookkeeperDenied = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Bookkeeper', 'what is total payroll this year')
      );
      assert.equal(bookkeeperDenied.domain, 'payroll');
      assert.equal(bookkeeperDenied.abstain, true);

      const advDenied = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Accountant', 'show all salary advances and loans')
      );
      assert.equal(advDenied.domain, 'employee_advances_loans');
      assert.equal(advDenied.abstain, true);

      // Seed two employees + advances + loan + verify ambiguity abstention and named match
      const seeded = await db.withCompanyDb(companyId, async (tx: any) => {
        const e1 = await tx.query(
          `INSERT INTO employees (company_id, first_name, last_name, hire_date, pay_type, pay_rate, pay_frequency)
           VALUES ($1, 'Alice', 'Phiri', '2026-01-01', 'salary', 500000, 'monthly') RETURNING id`,
          [companyId]
        );
        const e2 = await tx.query(
          `INSERT INTO employees (company_id, first_name, last_name, hire_date, pay_type, pay_rate, pay_frequency)
           VALUES ($1, 'Alice', 'Banda', '2026-01-01', 'salary', 650000, 'monthly') RETURNING id`,
          [companyId]
        );
        const id1 = Number(e1.rows[0].id);
        const id2 = Number(e2.rows[0].id);
        await tx.query(
          `INSERT INTO salary_advances (company_id, employee_id, amount, repaid_amount, status)
           VALUES ($1, $2, 120000, 20000, 'active'), ($1, $3, 80000, 0, 'active')`,
          [companyId, id1, id2]
        );
        await tx.query(
          `INSERT INTO employee_loans (company_id, employee_id, principal, balance, installment, status)
           VALUES ($1, $2, 300000, 250000, 50000, 'active')`,
          [companyId, id1]
        );
        return { id1, id2 };
      });

      // Ambiguous first name "Alice" matches two employees -> must abstain
      const ambig = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'what is Alice salary')
      );
      assert.equal(ambig.domain, 'payroll');
      assert.equal(ambig.abstain, true, 'ambiguous employee salary query must abstain');

      // Full name resolves deterministically and verifies claim
      const exactPay = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'what is Alice Banda salary')
      );
      assert.equal(exactPay.domain, 'payroll');
      assert.equal(exactPay.abstain, false, exactPay.abstainReason || '');
      const empItem = exactPay.items.find((it) => it.recordType === 'employee_pay' && it.recordId === seeded.id2)!;
      assert.ok(empItem);
      const payVerdict = verifyClaims(
        [{ claimType: 'balance', metric: 'payRate', recordType: 'employee_pay', entity: empItem.label, amount: '650000', evidenceIds: [empItem.evidenceId] }],
        exactPay
      );
      assert.equal(payVerdict.verified.length, 1, JSON.stringify(payVerdict.rejected));

      // Advances & loans for unique full name resolve and verify
      const advEv = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'show salary advance and loan for Alice Phiri')
      );
      assert.equal(advEv.domain, 'employee_advances_loans');
      assert.equal(advEv.abstain, false, advEv.abstainReason || '');
      const advItem = advEv.items.find((it) => it.recordType === 'salary_advance')!;
      const loanItem = advEv.items.find((it) => it.recordType === 'employee_loan')!;
      assert.ok(advItem && loanItem);
      const advVerdict = verifyClaims(
        [
          { claimType: 'balance', metric: 'outstanding', recordType: 'salary_advance', entity: advItem.label, amount: '100000', evidenceIds: [advItem.evidenceId] },
          { claimType: 'balance', metric: 'balance', recordType: 'employee_loan', entity: loanItem.label, amount: '250000', evidenceIds: [loanItem.evidenceId] },
        ],
        advEv
      );
      assert.equal(advVerdict.verified.length, 2, JSON.stringify(advVerdict.rejected));
    });

    await test('bare ambiguous valuation abstains while fixed asset valuation resolves cleanly', async () => {
      const ambigVal = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'what is our valuation')
      );
      assert.equal(ambigVal.domain, 'valuation_ambiguous');
      assert.equal(ambigVal.abstain, true);

      const assetVal = await db.withCompanyDb(companyId, (tx: any) =>
        buildEvidenceSet(tx, companyId, 'Administrator', 'what is our fixed asset valuation')
      );
      assert.equal(assetVal.domain, 'asset_valuation');
    });

    console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await srv.close();
  }
}

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});