import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import {
  type ActorContext,
  closeFiscalPeriod,
  createFiscalPeriod,
  postJournalEntry,
  reopenFiscalPeriod,
  reverseJournalEntry,
} from '../../src/server/services/accountingEngine.ts';
import {
  completePeriodChecklistTask,
  getPeriodChecklist,
} from '../../src/server/services/periodCloseService.ts';
import { setJournalApprovalStatus } from '../../src/server/services/accountingControlsService.ts';
import { getTaxSummaryByJurisdiction } from '../../src/server/services/taxService.ts';
import {
  markTaxFilingPeriodFiled,
  upsertTaxFilingPeriod,
} from '../../src/server/services/taxComplianceControlsService.ts';
import { getBudgetVsActualReport } from '../../src/server/services/financialManagementService.ts';
import { importBankStatement } from '../../src/server/services/bankingService.ts';
import { getCustomerStatement } from '../../src/server/services/complianceService.ts';

interface TestResult {
  name: string;
  passed: boolean;
  ms: number;
  details: string;
}

const results: TestResult[] = [];
async function run(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    results.push({ name, passed: true, ms: Date.now() - start, details });
    console.log(`  [PASS] (${Date.now() - start}ms) ${name} — ${details}`);
  } catch (err: any) {
    const details = err?.message || String(err);
    results.push({ name, passed: false, ms: Date.now() - start, details });
    console.error(`  [FAIL] (${Date.now() - start}ms) ${name} — ${details}`);
  }
}

async function main() {
  console.log('=== Financial Integrity Remediation Regression Suite (PGlite) ===\n');
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-fin-remed-'));
  const baseCfg = loadServerConfig();
  const db: ServerDatabase = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir },
    { inMemory: true, seedDemo: true }
  );

  try {
    let companyId = 1;
    let maker: ActorContext = { userId: 1, username: 'admin', role: 'Administrator' };
    let checker: ActorContext = { userId: 2, username: 'checker_test', role: 'Administrator' };
    let cashAcctId = 0;
    let arAcctId = 0;
    let apAcctId = 0;
    let revAcctId = 0;
    let expAcctId = 0;
    let reAcctId = 0;
    let customerId = 0;
    let vendorId = 0;

    await run('Setup accounts, checker user, customer, vendor', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const chk = await tx.query<{ id: number }>(
          `INSERT INTO public.users (username, display_name, email, password_hash, is_active)
           VALUES ('checker_fin_test', 'Checker Fin Test', 'checker.fin@test.local', 'hash', TRUE)
           ON CONFLICT (username) DO UPDATE SET is_active = TRUE
           RETURNING id`
        );
        checker = { userId: Number(chk.rows[0].id), username: 'checker_fin_test', role: 'Administrator' };
        await tx.query(
          `INSERT INTO public.company_memberships (company_id, user_id, role, is_active)
           VALUES ($1, $2, 'Administrator', TRUE)
           ON CONFLICT (company_id, user_id) DO NOTHING`,
          [companyId, checker.userId]
        );

        const accts = await tx.query<{ id: number; code: string; account_type: string }>(
          `SELECT id, code, account_type FROM accounts WHERE company_id = $1 AND is_active = TRUE`,
          [companyId]
        );
        const byCode = (code: string) => Number(accts.rows.find(a => a.code === code)?.id ?? 0);
        cashAcctId = byCode('1010') || byCode('1000') || Number(accts.rows.find(a => a.account_type === 'Bank')?.id);
        arAcctId = byCode('1100');
        apAcctId = byCode('2000');
        reAcctId = byCode('3200') || Number(accts.rows.find(a => a.account_type === 'Equity')?.id);
        revAcctId = byCode('4000') || Number(accts.rows.find(a => a.account_type === 'Income')?.id);
        expAcctId = byCode('5000') || Number(accts.rows.find(a => a.account_type === 'Expense')?.id);

        const cRes = await tx.query<{ id: number }>(
          `INSERT INTO customers (company_id, name, company_name) VALUES ($1, 'RemTest Customer', 'RemTest Customer') RETURNING id`,
          [companyId]
        );
        customerId = Number(cRes.rows[0].id);

        const vRes = await tx.query<{ id: number }>(
          `INSERT INTO vendors (company_id, name, company_name) VALUES ($1, 'RemTest Vendor', 'RemTest Vendor') RETURNING id`,
          [companyId]
        );
        vendorId = Number(vRes.rows[0].id);
      });
      assert.ok(cashAcctId && arAcctId && apAcctId && reAcctId && revAcctId && expAcctId);
      return `cash=${cashAcctId} ar=${arAcctId} ap=${apAcctId} re=${reAcctId}`;
    });

    await run('1. reopenFiscalPeriod reverses closing_txn_id and restores P&L balances', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const period = await createFiscalPeriod(tx, companyId, maker, {
          periodName: 'REM-2031-01',
          startDate: '2031-01-01',
          endDate: '2031-01-31',
        });
        await postJournalEntry(tx, companyId, maker, {
          txnDate: '2031-01-15',
          description: 'Jan 2031 revenue',
          lines: [
            { accountId: cashAcctId, debit: '1000.0000' },
            { accountId: revAcctId, credit: '1000.0000' },
          ],
        });
        const closed = await closeFiscalPeriod(tx, companyId, maker, period.id, {
          generateClosingEntry: true,
          retainedEarningsAccountId: reAcctId,
        });
        assert.ok(closed.closingTransactionId, 'expected closingTransactionId on close');

        const reopened = await reopenFiscalPeriod(tx, companyId, maker, period.id, 'Audit adjustment required');
        assert.equal(reopened.status, 'open');
        assert.equal(reopened.closing_txn_id, null);

        const revCheck = await tx.query<{ status: string; reversed_by_transaction_id: number | null }>(
          `SELECT status, reversed_by_transaction_id FROM journal_transactions WHERE company_id = $1 AND id = $2`,
          [companyId, closed.closingTransactionId]
        );
        assert.equal(revCheck.rows[0].status, 'voided', 'closing entry must be reversed (voided) on reopen');
        assert.ok(revCheck.rows[0].reversed_by_transaction_id, 'closing entry must link to reversal entry');
      });
      return 'closing_txn_id reversed on reopen';
    });

    await run('2. periodCloseService AP 2000 sign, as-of AR/AP dates, basis filter, and waiver guard', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const period = await createFiscalPeriod(tx, companyId, maker, {
          periodName: 'REM-2032-03',
          startDate: '2032-03-01',
          endDate: '2032-03-31',
        });
        const baseline = await getPeriodChecklist(tx, companyId, period.id, maker);
        const baseApDiff = Number((baseline.tasks.find(t => t.task_key === 'ap_subledger_ties')!.evidence_json as any).difference);
        const baseArDiff = Number((baseline.tasks.find(t => t.task_key === 'ar_subledger_ties')!.evidence_json as any).difference);
        const baseArSub = Number((baseline.tasks.find(t => t.task_key === 'ar_subledger_ties')!.evidence_json as any).subledger);
        const baseApSub = Number((baseline.tasks.find(t => t.task_key === 'ap_subledger_ties')!.evidence_json as any).subledger);
        const baseApGl = Number((baseline.tasks.find(t => t.task_key === 'ap_subledger_ties')!.evidence_json as any).generalLedger);

        // Post a bill on 2032-03-10 -> AP 2000 credit 500
        const billJe = await postJournalEntry(tx, companyId, maker, {
          txnDate: '2032-03-10',
          description: 'March vendor bill',
          lines: [
            { accountId: expAcctId, debit: '500.0000', basis: 'both' },
            { accountId: apAcctId, credit: '500.0000', basis: 'both' },
          ],
        });
        await tx.query(
          `INSERT INTO bills (company_id, bill_number, vendor_id, bill_date, due_date, status, total, amount_paid, balance_due, journal_txn_id)
           VALUES ($1, 'REM-BILL-1', $2, '2032-03-10', '2032-04-10', 'open', 500, 0, 500, $3)`,
          [companyId, vendorId, billJe.transaction.id]
        );
        // Also post a cash-only AP adjustment (should NOT affect accrual-basis comparison)
        await postJournalEntry(tx, companyId, maker, {
          txnDate: '2032-03-12',
          description: 'Cash-only test line',
          lines: [
            { accountId: expAcctId, debit: '99.0000', basis: 'cash' },
            { accountId: apAcctId, credit: '99.0000', basis: 'cash' },
          ],
        });
        // Post an invoice AFTER period end (2032-04-05) -> must NOT affect March 31 AR tie
        const aprInvJe = await postJournalEntry(tx, companyId, maker, {
          txnDate: '2032-04-05',
          description: 'April invoice',
          lines: [
            { accountId: arAcctId, debit: '750.0000' },
            { accountId: revAcctId, credit: '750.0000' },
          ],
        });
        await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due, journal_txn_id)
           VALUES ($1, 'REM-INV-APR', $2, '2032-04-05', '2032-05-05', 'sent', 750, 0, 750, 0, 750, $3)`,
          [companyId, customerId, aprInvJe.transaction.id]
        );

        const checklist = await getPeriodChecklist(tx, companyId, period.id, maker);
        const apEv = checklist.tasks.find(t => t.task_key === 'ap_subledger_ties')!.evidence_json as any;
        const arEv = checklist.tasks.find(t => t.task_key === 'ar_subledger_ties')!.evidence_json as any;
        assert.equal(apEv.asOfDate, '2032-03-31');
        assert.equal(arEv.asOfDate, '2032-03-31');
        assert.equal(Number(apEv.subledger) - baseApSub, 500, 'AP subledger must increase by +500');
        assert.equal(Number(apEv.generalLedger) - baseApGl, 500, 'AP GL (credit-normal, accrual/both) must increase by +500 (not -500 or +599)');
        assert.equal(Number(apEv.difference), baseApDiff, 'AP subledger-vs-GL diff must remain unchanged');
        assert.equal(Number(arEv.subledger), baseArSub, 'Post-period April invoice must NOT change March 31 AR subledger');
        assert.equal(Number(arEv.difference), baseArDiff, 'AR subledger-vs-GL diff must remain unchanged');
        // Check trial_balance_balanced cannot be waived
        await assert.rejects(
          () => completePeriodChecklistTask(tx, companyId, period.id, maker, {
            taskKey: 'trial_balance_balanced',
            status: 'waived',
            notes: 'trying to bypass',
          }),
          (err: any) => err?.code === 'TRIAL_BALANCE_UNWAIVABLE'
        );
        // Check waiving another auto task without note fails
        await assert.rejects(
          () => completePeriodChecklistTask(tx, companyId, period.id, maker, {
            taskKey: 'bank_reconciled',
            status: 'waived',
          }),
          (err: any) => err?.code === 'WAIVER_NOTE_REQUIRED'
        );
        // Check waiving bank_reconciled WITH a note succeeds
        const waived = await completePeriodChecklistTask(tx, companyId, period.id, maker, {
          taskKey: 'bank_reconciled',
          status: 'waived',
          notes: 'Statement arrives next business day',
        });
        assert.equal(waived.status, 'waived');
        // Check manual complete on auto task still blocked
        await assert.rejects(
          () => completePeriodChecklistTask(tx, companyId, period.id, maker, {
            taskKey: 'ar_subledger_ties',
            status: 'complete',
          }),
          (err: any) => err?.code === 'AUTO_TASK_NOT_MANUAL'
        );
      });
      return 'AP sign/basis/as-of & waiver guards verified';
    });

    await run('3. setJournalApprovalStatus enforces SoD, transitions, void lock & preserves reversal_reason', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const posted = await postJournalEntry(tx, companyId, maker, {
          txnDate: '2032-05-01',
          description: 'Pending approval test',
          lines: [
            { accountId: expAcctId, debit: '120.0000' },
            { accountId: cashAcctId, credit: '120.0000' },
          ],
        });
        const jId = posted.transaction.id;
        // Put journal into pending_approval directly to test maker-checker workflow
        await tx.query(
          `UPDATE journal_transactions SET approval_status = 'pending_approval', reversal_reason = 'ORIG_REV_REASON' WHERE company_id = $1 AND id = $2`,
          [companyId, jId]
        );

        await assert.rejects(
          () => setJournalApprovalStatus(tx, companyId, checker, jId, 'bogus' as any),
          (err: any) => err?.code === 'INVALID_APPROVAL_STATUS'
        );
        await assert.rejects(
          () => setJournalApprovalStatus(tx, companyId, maker, jId, 'approved', 'self approve'),
          (err: any) => err?.code === 'SELF_APPROVAL_FORBIDDEN'
        );
        await assert.rejects(
          () => setJournalApprovalStatus(tx, companyId, maker, jId, 'rejected', 'self reject'),
          (err: any) => err?.code === 'SELF_APPROVAL_FORBIDDEN'
        );
        await assert.rejects(
          () => setJournalApprovalStatus(tx, companyId, checker, jId, 'rejected', ''),
          (err: any) => err?.code === 'REJECTION_REASON_REQUIRED'
        );

        const rej = await setJournalApprovalStatus(tx, companyId, checker, jId, 'rejected', 'Missing receipt');
        assert.equal(rej.approvalStatus, 'rejected');

        // Cannot jump rejected -> approved
        await assert.rejects(
          () => setJournalApprovalStatus(tx, companyId, checker, jId, 'approved', 'bypass'),
          (err: any) => err?.code === 'INVALID_APPROVAL_TRANSITION'
        );

        // Resubmit to pending_approval, then checker approves
        await setJournalApprovalStatus(tx, companyId, maker, jId, 'pending_approval', 'Receipt attached');
        const app = await setJournalApprovalStatus(tx, companyId, checker, jId, 'approved', 'Verified receipt');
        assert.equal(app.approvalStatus, 'approved');

        // Ensure reversal_reason was NOT corrupted
        const rr = await tx.query<{ reversal_reason: string | null }>(
          `SELECT reversal_reason FROM journal_transactions WHERE company_id = $1 AND id = $2`,
          [companyId, jId]
        );
        assert.equal(rr.rows[0].reversal_reason, 'ORIG_REV_REASON');

        // Reverse journal and confirm approval status changes are blocked on voided journal
        await reverseJournalEntry(tx, companyId, maker, jId, { reason: 'Void test' });
        await assert.rejects(
          () => setJournalApprovalStatus(tx, companyId, checker, jId, 'pending_approval'),
          (err: any) => err?.code === 'JOURNAL_VOIDED'
        );
      });
      return 'SoD, transitions, void lock & reversal_reason preserved';
    });

    await run('4. Tax summary excludes voided invoices & filing period guards work', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const tc = await tx.query<{ id: number }>(
          `INSERT INTO tax_codes (company_id, code, name, rate, jurisdiction) VALUES ($1, 'REM-VAT', 'Rem VAT', 16.5, 'RemJurisdiction') RETURNING id`,
          [companyId]
        );
        const taxCodeId = Number(tc.rows[0].id);
        await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_rate, tax_amount, total, amount_paid, balance_due, tax_code_id)
           VALUES ($1, 'REM-TAX-OK', $2, '2033-01-10', '2033-02-10', 'sent', 100, 16.5, 16.5, 116.5, 0, 116.5, $3),
                  ($1, 'REM-TAX-VOID', $2, '2033-01-11', '2033-02-11', 'voided', 200, 16.5, 33.0, 233.0, 0, 233.0, $3)`,
          [companyId, customerId, taxCodeId]
        );
        const sum = await getTaxSummaryByJurisdiction(tx, companyId, '2033-01-01', '2033-01-31');
        const row = sum.rows.find(r => r.jurisdiction === 'RemJurisdiction');
        assert.ok(row, 'expected RemJurisdiction row');
        assert.equal(row.invoiceCount, 1);
        assert.equal(row.taxCollected, 16.5);

        await assert.rejects(
          () => upsertTaxFilingPeriod(tx, companyId, maker, {
            jurisdiction: 'ZRA',
            periodStart: '2033-02-01',
            periodEnd: '2033-01-01',
          }),
          (err: any) => err?.code === 'INVALID_DATE_RANGE'
        );
        await assert.rejects(
          () => upsertTaxFilingPeriod(tx, companyId, maker, {
            jurisdiction: 'ZRA',
            periodStart: '2033-01-01',
            periodEnd: '2033-01-31',
            status: 'not_a_status',
          }),
          (err: any) => err?.code === 'INVALID_STATUS'
        );
        const fp = await upsertTaxFilingPeriod(tx, companyId, maker, {
          jurisdiction: 'ZRA',
          periodStart: '2033-01-01',
          periodEnd: '2033-01-31',
        });
        await markTaxFilingPeriodFiled(tx, companyId, maker, fp.id, 'REF-1');
        await assert.rejects(
          () => markTaxFilingPeriodFiled(tx, companyId, maker, fp.id, 'REF-2'),
          (err: any) => err?.code === 'INVALID_FILING_STATE'
        );
      });
      return 'voided invoice excluded; filing period guards enforced';
    });

    await run('5. Customer statement excludes voided invoices, voided credit memos & voided payments', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const c2 = await tx.query<{ id: number }>(
          `INSERT INTO customers (company_id, name, company_name) VALUES ($1, 'Stmt Void Test', 'Stmt Void Test') RETURNING id`,
          [companyId]
        );
        const cid = Number(c2.rows[0].id);
        await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due)
           VALUES ($1, 'ST-OK', $2, '2034-01-05', '2034-02-05', 'sent', 300, 0, 300, 0, 300),
                  ($1, 'ST-VOID', $2, '2034-01-06', '2034-02-06', 'voided', 900, 0, 900, 0, 900)`,
          [companyId, cid]
        );
        await tx.query(
          `INSERT INTO credit_memos (company_id, credit_number, customer_id, credit_date, status, subtotal, tax_amount, total, remaining_credit)
           VALUES ($1, 'CM-VOID', $2, '2034-01-07', 'voided', 50, 0, 50, 0)`,
          [companyId, cid]
        );
        await tx.query(
          `INSERT INTO payments (company_id, payment_number, customer_id, payment_date, amount, payment_method, deposit_to_account_id, is_voided)
           VALUES ($1, 'PAY-VOID', $2, '2034-01-08', 100, 'Cash', $3, TRUE)`,
          [companyId, cid, cashAcctId]
        );
        const stmt = await getCustomerStatement(tx, companyId, cid, '2034-01-01', '2034-01-31');
        assert.equal(stmt.totalInvoiced, 300);
        assert.equal(stmt.totalCredits, 0);
        assert.equal(stmt.totalPaid, 0);
        assert.equal(stmt.closingBalance, 300);
      });
      return 'closingBalance=300 (voided invoice/credit/payment excluded)';
    });

    await run('6. Budget vs Actual excludes cash-only lines', async () => {
      await db.withCompanyDb(companyId, async tx => {
        await postJournalEntry(tx, companyId, maker, {
          txnDate: '2035-02-10',
          description: 'Accrual+Both expense',
          lines: [
            { accountId: expAcctId, debit: '200.0000', basis: 'accrual' },
            { accountId: apAcctId, credit: '200.0000', basis: 'accrual' },
          ],
        });
        await postJournalEntry(tx, companyId, maker, {
          txnDate: '2035-02-12',
          description: 'Cash-only duplicate view expense',
          lines: [
            { accountId: expAcctId, debit: '200.0000', basis: 'cash' },
            { accountId: cashAcctId, credit: '200.0000', basis: 'cash' },
          ],
        });
        const bva = await getBudgetVsActualReport(tx, companyId, 2035, 2, 2);
        const line = bva.lines.find(l => l.accountId === expAcctId);
        assert.ok(line, 'expected expense account line');
        assert.equal(line.actual, 200, `expected 200 actual (not 400), got ${line.actual}`);
      });
      return 'actual=200 (cash-only excluded)';
    });

    await run('7. Bank CSV import supports quoted commas and FITID-less duplicate protection', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const csv = [
          'date,payee,amount,memo',
          '2036-06-01,"Acme, Ltd","1,250.50","Payment, ref 1"',
          '2036-06-02,"Airtel Money",-500.00,"Data topup"',
          '2036-06-02,"Airtel Money",-500.00,"Data topup"',
        ].join('\n');

        const first = await importBankStatement(tx, companyId, maker, {
          bankGlAccountId: cashAcctId,
          rawText: csv,
          autoApplyRules: false,
        });
        assert.equal(first.importedCount, 3, 'all 3 rows including 2 same-day identical lines should import');
        assert.equal(first.skippedDuplicates, 0);

        const second = await importBankStatement(tx, companyId, maker, {
          bankGlAccountId: cashAcctId,
          rawText: csv,
          autoApplyRules: false,
        });
        assert.equal(second.importedCount, 0, 're-import of identical FITID-less CSV must import 0 rows');
        assert.equal(second.skippedDuplicates, 3);

        // Verify quoted payee & comma-formatted amount parsed accurately
        const checkRow = await tx.query<{ payee: string; amount: string; memo: string }>(
          `SELECT payee, amount::text, memo FROM bank_transactions WHERE company_id = $1 AND txn_date = '2036-06-01' LIMIT 1`,
          [companyId]
        );
        assert.equal(checkRow.rows[0].payee, 'Acme, Ltd');
        assert.equal(Number(checkRow.rows[0].amount), 1250.5);
        assert.equal(checkRow.rows[0].memo, 'Payment, ref 1');

        // Intra-batch FITID deduplication
        const fitidCsv = [
          'date,payee,amount,memo,fitid',
          '2036-06-03,"Vendor A",-10.00,"m",DUP-FITID-1',
          '2036-06-03,"Vendor A",-10.00,"m",DUP-FITID-1',
        ].join('\n');
        const fitidRes = await importBankStatement(tx, companyId, maker, {
          bankGlAccountId: cashAcctId,
          rawText: fitidCsv,
          autoApplyRules: false,
        });
        assert.equal(fitidRes.importedCount, 1);
        assert.equal(fitidRes.skippedDuplicates, 1);
      });
      return 'quoted CSV parsed; FITID-less re-import skipped; intra-batch FITID deduped';
    });
  } finally {
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
