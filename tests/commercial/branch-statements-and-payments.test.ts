import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import {
  applyUnappliedPaymentToInvoice,
  createCreditMemo,
  createCustomer,
  createInvoiceOrSalesReceipt,
  generateCustomerStatement,
  listCreditMemos,
  listCustomerStatements,
  listPayments,
  listUnappliedPayments,
  recordCustomerPayment,
  voidCustomerPayment,
} from '../../src/server/services/salesService.ts';
import { createBranch } from '../../src/server/services/customerService.ts';
import { StatementSchema } from '../../src/pdf/schemas.ts';

let passed = 0;
let failed = 0;

async function runCase(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name} — ${err?.stack || err?.message || err}`);
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-branch-stmt-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir },
    { inMemory: true, seedDemo: true }
  );

  let companyId = 0;
  let userId = 0;
  let username = 'admin';
  let bankAcctId = 0;
  let incomeAcctId = 0;

  await db.withSystemDb(async tx => {
    const u = await tx.query<{ id: number; username: string; company_id: number }>(
      `SELECT u.id, u.username, m.company_id
         FROM users u
         JOIN company_memberships m ON m.user_id = u.id
        WHERE u.is_active = TRUE
        ORDER BY u.id ASC LIMIT 1`
    );
    assert.ok(u.rows.length > 0, 'seed user exists');
    userId = Number(u.rows[0].id);
    username = String(u.rows[0].username);
    companyId = Number(u.rows[0].company_id);
  });

  const actor = { userId, username, role: 'Administrator' as const };

  await db.withCompanyDb(companyId, async tx => {
    const ba = await tx.query<{ id: number }>(
      `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id LIMIT 1`,
      [companyId]
    );
    assert.ok(ba.rows.length > 0, 'bank account exists');
    bankAcctId = Number(ba.rows[0].id);

    const inc = await tx.query<{ id: number }>(
      `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id LIMIT 1`,
      [companyId]
    );
    assert.ok(inc.rows.length > 0, 'income account exists');
    incomeAcctId = Number(inc.rows[0].id);
  }, userId);

  const createServiceInv = async (
    customerId: number,
    branchId: number | null,
    invoiceDate: string,
    amount: number,
    desc: string
  ) =>
    db.withCompanyDb(
      companyId,
      async tx => {
        const res = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
          customerId,
          branchId,
          invoiceDate,
          dueDate: invoiceDate,
          taxRate: 0,
          notes: desc,
          lines: [
            {
              description: desc,
              quantity: 1,
              rate: amount,
              incomeAccountId: incomeAcctId,
            },
          ],
        });
        return res.invoice;
      },
      userId
    );

  // =========================================================================
  // Setup Institution ("ABC School") with Head Office + Branch A + Branch B + Branch C
  // =========================================================================
  let schoolId = 0;
  let branchAId = 0;
  let branchBId = 0;
  let branchCId = 0;

  let invHoOctId = 0;
  let invHoNovId = 0;
  let invANovId = 0;
  let invBNov1Id = 0;
  let invBNov2Id = 0;
  let invCNovId = 0;

  await db.withCompanyDb(
    companyId,
    async tx => {
      const cust = await createCustomer(tx, companyId, actor, {
        companyName: 'ABC School Institution',
        name: 'ABC Bursar',
        email: 'bursar@abcschool.test',
        phone: '+265999111222',
        creditLimit: null,
      });
      schoolId = Number(cust.id);

      const brA = await createBranch(tx, companyId, schoolId, {
        branchName: 'Branch A — Lilongwe',
        branchCode: 'BR-A',
        address: 'Area 10, Lilongwe',
      });
      const brB = await createBranch(tx, companyId, schoolId, {
        branchName: 'Branch B — Blantyre',
        branchCode: 'BR-B',
        address: 'Ginnery Corner, Blantyre',
      });
      const brC = await createBranch(tx, companyId, schoolId, {
        branchName: 'Branch C — Mzuzu',
        branchCode: 'BR-C',
        address: 'Katoto, Mzuzu',
      });
      branchAId = Number(brA.id);
      branchBId = Number(brB.id);
      branchCId = Number(brC.id);
    },
    userId
  );

  // Seed historical & current-period invoices across Head Office and branches
  // Oct 2026 (opening balance contributors for Nov 2026 statements):
  //   HO: 100,000 | Branch A: 50,000 | Branch B: 0 | Branch C: 25,000
  const invHoOct = await createServiceInv(schoolId, null, '2026-10-15', 100000, 'HO October Prospectus');
  invHoOctId = Number(invHoOct.id);
  await createServiceInv(schoolId, branchAId, '2026-10-18', 50000, 'Branch A October Exam Papers');
  await createServiceInv(schoolId, branchCId, '2026-10-20', 25000, 'Branch C October Registers');

  // Nov 2026 transactions:
  const invHoNov = await createServiceInv(schoolId, null, '2026-11-05', 200000, 'HO November Diaries');
  invHoNovId = Number(invHoNov.id);
  const invANov = await createServiceInv(schoolId, branchAId, '2026-11-08', 120000, 'Branch A November Books');
  invANovId = Number(invANov.id);
  const invBNov1 = await createServiceInv(schoolId, branchBId, '2026-11-10', 150000, 'Branch B November Posters');
  invBNov1Id = Number(invBNov1.id);
  const invBNov2 = await createServiceInv(schoolId, branchBId, '2026-11-12', 80000, 'Branch B November Stickers');
  invBNov2Id = Number(invBNov2.id);
  const invCNov = await createServiceInv(schoolId, branchCId, '2026-11-14', 60000, 'Branch C November Receipts');
  invCNovId = Number(invCNov.id);

  // Credit memo on Branch A only (20,000)
  await db.withCompanyDb(
    companyId,
    async tx => {
      await createCreditMemo(tx, companyId, actor, {
        customerId: schoolId,
        branchId: branchAId,
        creditDate: '2026-11-15',
        taxRate: 0,
        memo: 'Branch A damaged covers credit',
        lines: [{ description: 'Damaged books credit', quantity: 1, rate: 20000, incomeAccountId: incomeAcctId }],
      });
    },
    userId
  );

  // Direct Head Office same-account payment of 100,000 against Oct HO invoice
  await db.withCompanyDb(
    companyId,
    async tx => {
      await recordCustomerPayment(tx, companyId, actor, {
        customerId: schoolId,
        payerBranchId: null,
        paymentDate: '2026-11-06',
        amount: 100000,
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankAcctId,
        referenceNumber: 'HO-PAY-01',
        allocations: [{ invoiceId: invHoOctId, amount: 100000 }],
      });
    },
    userId
  );

  // =========================================================================
  // SCENARIOS 1-5: Independent Head Office & Branch Statements
  // =========================================================================

  await runCase('1. Head Office default statement isolates HO only (does not combine branches)', async () => {
    const hoStmt: any = await db.withCompanyDb(
      companyId,
      tx =>
        generateCustomerStatement(tx, companyId, actor, {
          customerId: schoolId,
          periodStart: '2026-11-01',
          periodEnd: '2026-11-30',
        }),
      userId
    );
    assert.equal(hoStmt.statementType, 'individual');
    assert.equal(hoStmt.scope, 'head_office');
    assert.equal(hoStmt.branchId, null);
    assert.equal(hoStmt.openingBalance, 100000);
    assert.equal(hoStmt.totalInvoiced, 200000);
    assert.equal(hoStmt.totalPaid, 100000);
    assert.equal(hoStmt.totalCredits, 0);
    assert.equal(hoStmt.closingBalance, 200000);
    assert.ok(hoStmt.lines.every((l: any) => l.branchId === null));
    assert.ok(!hoStmt.lines.some((l: any) => l.number === invANov.invoiceNumber || l.number === invBNov1.invoiceNumber));
  });

  await runCase('2. Branch A statement isolates Branch A invoices & credit memo only', async () => {
    const brAStmt: any = await db.withCompanyDb(
      companyId,
      tx =>
        generateCustomerStatement(tx, companyId, actor, {
          customerId: schoolId,
          periodStart: '2026-11-01',
          periodEnd: '2026-11-30',
          statementType: 'individual',
          scope: 'branch',
          branchId: branchAId,
        }),
      userId
    );
    assert.equal(brAStmt.statementType, 'individual');
    assert.equal(brAStmt.scope, 'branch');
    assert.equal(brAStmt.branchId, branchAId);
    assert.equal(brAStmt.openingBalance, 50000);
    assert.equal(brAStmt.totalInvoiced, 120000);
    assert.equal(brAStmt.totalCredits, 20000);
    assert.equal(brAStmt.closingBalance, 150000);
    assert.ok(brAStmt.lines.every((l: any) => l.branchId === branchAId));
  });

  await runCase('3. Branch B statement never leaks Head Office, Branch A, or Branch C records', async () => {
    const brBStmt: any = await db.withCompanyDb(
      companyId,
      tx =>
        generateCustomerStatement(tx, companyId, actor, {
          customerId: schoolId,
          periodStart: '2026-11-01',
          periodEnd: '2026-11-30',
          branchId: branchBId,
        }),
      userId
    );
    assert.equal(brBStmt.openingBalance, 0);
    assert.equal(brBStmt.totalInvoiced, 230000);
    assert.equal(brBStmt.closingBalance, 230000);
    assert.equal(brBStmt.lines.length, 2);
    assert.ok(brBStmt.lines.every((l: any) => l.branchId === branchBId));
  });

  await runCase('4. Branch statement rejects missing branchId when scope="branch"', async () => {
    await assert.rejects(
      () =>
        db.withCompanyDb(
          companyId,
          tx =>
            generateCustomerStatement(tx, companyId, actor, {
              customerId: schoolId,
              periodStart: '2026-11-01',
              periodEnd: '2026-11-30',
              scope: 'branch',
              branchId: null,
            }),
          userId
        ),
      (err: any) => err?.code === 'BRANCH_REQUIRED'
    );
  });

  await runCase('5. Credit memos listing exposes branch attribution cleanly', async () => {
    const memos = await db.withCompanyDb(companyId, tx => listCreditMemos(tx, companyId, schoolId), userId);
    assert.equal(memos.length, 1);
    assert.equal(memos[0].branchId, branchAId);
    assert.equal(memos[0].branchName, 'Branch A — Lilongwe');
  });

  // =========================================================================
  // SCENARIOS 6-11: Consolidated Institution Statement
  // =========================================================================

  await runCase('6-11. Consolidated statement combines HO + 3 branches dynamically with subtotals & HO separation', async () => {
    const cons: any = await db.withCompanyDb(
      companyId,
      tx =>
        generateCustomerStatement(tx, companyId, actor, {
          customerId: schoolId,
          periodStart: '2026-11-01',
          periodEnd: '2026-11-30',
          statementType: 'consolidated',
          saveSnapshot: true,
        }),
      userId
    );
    assert.equal(cons.statementType, 'consolidated');
    assert.equal(cons.scope, 'consolidated');
    // 4 accounts: Head Office + Branch A + Branch B + Branch C (not hardcoded)
    assert.equal(cons.accounts.length, 4);

    // Verify chronological order and every line has an account attribution
    for (let i = 1; i < cons.lines.length; i++) {
      assert.ok(cons.lines[i - 1].date <= cons.lines[i].date, 'lines are chronologically sorted');
    }
    assert.ok(cons.lines.every((l: any) => Boolean(l.accountLabel)));

    // Sum of individual accounts === Consolidated balances
    const sumOpening = cons.accounts.reduce((s: number, a: any) => s + a.openingBalance, 0);
    const sumClosing = cons.accounts.reduce((s: number, a: any) => s + a.closingBalance, 0);
    assert.equal(sumOpening, cons.openingBalance);
    assert.equal(sumClosing, cons.closingBalance);
    assert.equal(cons.openingBalance, 175000); // 100k HO + 50k A + 0 B + 25k C
    assert.equal(cons.closingBalance, 665000); // 200k HO + 150k A + 230k B + 85k C

    // Head Office individual balance (200,000) is strictly distinct from Consolidated balance (665,000)
    assert.equal(cons.headOfficeBalance, 200000);
    assert.notEqual(cons.headOfficeBalance, cons.institutionBalance);

    // Period filtering respected: October-only consolidated excludes Nov activity
    const octCons: any = await db.withCompanyDb(
      companyId,
      tx =>
        generateCustomerStatement(tx, companyId, actor, {
          customerId: schoolId,
          periodStart: '2026-10-01',
          periodEnd: '2026-10-31',
          statementType: 'consolidated',
        }),
      userId
    );
    assert.equal(octCons.openingBalance, 0);
    assert.equal(octCons.closingBalance, 175000);

    // Archived statement history logs scope cleanly
    const hist = await db.withCompanyDb(companyId, tx => listCustomerStatements(tx, companyId, schoolId), userId);
    assert.ok(hist.some((h: any) => h.statementScope === 'consolidated' && h.statementId === cons.statementId));
  });

  // =========================================================================
  // SCENARIOS 12-18: Cross-Branch Payment Allocations & Accounting Integrity
  // =========================================================================

  await runCase('12. Unconfirmed cross-branch payment (HO paying Branch B) is rejected with 409', async () => {
    await assert.rejects(
      () =>
        db.withCompanyDb(
          companyId,
          tx =>
            recordCustomerPayment(tx, companyId, actor, {
              customerId: schoolId,
              payerBranchId: null, // Head Office
              paymentDate: '2026-11-16',
              amount: 150000,
              paymentMethod: 'Bank Transfer',
              depositToAccountId: bankAcctId,
              allocations: [{ invoiceId: invBNov1Id, amount: 150000 }],
              confirmCrossBranchAllocation: false,
            }),
          userId
        ),
      (err: any) => err?.statusCode === 409 && err?.code === 'CROSS_BRANCH_CONFIRMATION_REQUIRED'
    );
  });

  await runCase('13. Confirmed cross-branch payment (HO pays Branch B 150,000) reduces Branch B only with single GL/bank txn', async () => {
    let glBefore = 0;
    let bankBefore = 0;
    await db.withCompanyDb(
      companyId,
      async tx => {
        glBefore = Number((await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM journal_transactions WHERE company_id = $1`, [companyId])).rows[0].c);
        bankBefore = Number((await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM bank_transactions WHERE company_id = $1`, [companyId])).rows[0].c);
      },
      userId
    );

    const payRes = await db.withCompanyDb(
      companyId,
      tx =>
        recordCustomerPayment(tx, companyId, actor, {
          customerId: schoolId,
          payerBranchId: null, // Head Office
          paymentDate: '2026-11-16',
          amount: 150000,
          paymentMethod: 'Bank Transfer',
          depositToAccountId: bankAcctId,
          referenceNumber: 'HO-SETTLES-BRB',
          allocations: [{ invoiceId: invBNov1Id, amount: 150000 }],
          confirmCrossBranchAllocation: true,
        }),
      userId
    );

    await db.withCompanyDb(
      companyId,
      async tx => {
        const glAfter = Number((await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM journal_transactions WHERE company_id = $1`, [companyId])).rows[0].c);
        const bankAfter = Number((await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM bank_transactions WHERE company_id = $1`, [companyId])).rows[0].c);
        assert.equal(glAfter - glBefore, 1, 'exactly ONE GL journal entry created');
        assert.equal(bankAfter - bankBefore, 1, 'exactly ONE bank transaction created');
      },
      userId
    );

    // Check Branch B reduced by 150,000 (230k -> 80k), Head Office still 200,000!
    const hoStmt: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30' }),
      userId
    );
    const brBStmt: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', branchId: branchBId }),
      userId
    );
    assert.equal(hoStmt.closingBalance, 200000, 'Head Office receivable was NOT reduced');
    assert.equal(brBStmt.closingBalance, 80000, 'Branch B receivable was reduced to 80,000');
    const settledLine = brBStmt.lines.find((l: any) => l.number === payRes.payment.paymentNumber);
    assert.ok(settledLine?.isCrossBranch, 'line flagged as cross-branch');
    assert.equal(settledLine?.payerBranchLabel, 'Head Office');
    assert.equal(settledLine?.targetBranchLabel, 'Branch B — Blantyre');
    assert.equal(settledLine?.confirmedByUsername, username);
  });

  await runCase('14. Branch A pays Head Office invoice with confirmation reduces Head Office only', async () => {
    await db.withCompanyDb(
      companyId,
      tx =>
        recordCustomerPayment(tx, companyId, actor, {
          customerId: schoolId,
          payerBranchId: branchAId,
          paymentDate: '2026-11-17',
          amount: 50000,
          paymentMethod: 'Cash',
          depositToAccountId: bankAcctId,
          referenceNumber: 'BRA-PAYS-HO',
          allocations: [{ invoiceId: invHoNovId, amount: 50000 }],
          confirmCrossBranchAllocation: true,
        }),
      userId
    );
    const hoStmt: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30' }),
      userId
    );
    const brAStmt: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', branchId: branchAId }),
      userId
    );
    assert.equal(hoStmt.closingBalance, 150000);
    assert.equal(brAStmt.closingBalance, 150000);
  });

  await runCase('15. Branch A pays Branch B invoice with confirmation reduces Branch B only', async () => {
    await db.withCompanyDb(
      companyId,
      tx =>
        recordCustomerPayment(tx, companyId, actor, {
          customerId: schoolId,
          payerBranchId: branchAId,
          paymentDate: '2026-11-18',
          amount: 30000,
          paymentMethod: 'Mobile Money',
          depositToAccountId: bankAcctId,
          allocations: [{ invoiceId: invBNov2Id, amount: 30000 }],
          confirmCrossBranchAllocation: true,
        }),
      userId
    );
    const brBStmt: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', branchId: branchBId }),
      userId
    );
    assert.equal(brBStmt.closingBalance, 50000);
  });

  await runCase('16. Split payment by Head Office across Branch A + Branch B + Branch C settles each accurately', async () => {
    // Remaining before split: A=150k, B=50k, C=85k
    const splitRes = await db.withCompanyDb(
      companyId,
      tx =>
        recordCustomerPayment(tx, companyId, actor, {
          customerId: schoolId,
          payerBranchId: null,
          paymentDate: '2026-11-19',
          amount: 140000,
          paymentMethod: 'Bank Transfer',
          depositToAccountId: bankAcctId,
          referenceNumber: 'HO-SPLIT-3BR',
          allocations: [
            { invoiceId: invANovId, amount: 70000 },
            { invoiceId: invBNov2Id, amount: 40000 },
            { invoiceId: invCNovId, amount: 30000 },
          ],
          confirmCrossBranchAllocation: true,
        }),
      userId
    );

    const payments = await db.withCompanyDb(companyId, tx => listPayments(tx, companyId, schoolId), userId);
    const splitPmt = payments.find((p: any) => p.id === splitRes.payment.id);
    assert.ok(splitPmt);
    assert.equal(splitPmt.branchId, null);
    assert.equal(splitPmt.crossBranchConfirmed, true);
    assert.equal(splitPmt.allocations.length, 3);
    assert.deepEqual(
      splitPmt.allocations.map((a: any) => a.targetBranchId).sort((x: number, y: number) => x - y),
      [branchAId, branchBId, branchCId].sort((x, y) => x - y)
    );

    const cons: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', statementType: 'consolidated' }),
      userId
    );
    const findBal = (bid: number | null) => cons.accounts.find((a: any) => a.branchId === bid).closingBalance;
    assert.equal(findBal(null), 150000);
    assert.equal(findBal(branchAId), 80000);
    assert.equal(findBal(branchBId), 10000);
    assert.equal(findBal(branchCId), 55000);
    assert.equal(cons.closingBalance, 295000);
  });

  await runCase('17. Unapplied Head Office receipt requires confirmation to allocate to Branch C & posts zero duplicate bank/GL', async () => {
    const unappliedPay = await db.withCompanyDb(
      companyId,
      tx =>
        recordCustomerPayment(tx, companyId, actor, {
          customerId: schoolId,
          payerBranchId: null,
          paymentDate: '2026-11-20',
          amount: 25000,
          paymentMethod: 'Bank Transfer',
          depositToAccountId: bankAcctId,
          allocations: [],
        }),
      userId
    );
    const unappliedList = await db.withCompanyDb(companyId, tx => listUnappliedPayments(tx, companyId, schoolId), userId);
    const found = unappliedList.find((u: any) => u.paymentId === unappliedPay.payment.id);
    assert.ok(found && found.unapplied === 25000 && found.effectiveBranchId === null);

    // Unconfirmed cross-branch allocation throws 409
    await assert.rejects(
      () =>
        db.withCompanyDb(
          companyId,
          tx =>
            applyUnappliedPaymentToInvoice(tx, companyId, actor, unappliedPay.payment.id, {
              invoiceId: invCNovId,
              amount: 25000,
            }),
          userId
        ),
      (err: any) => err?.statusCode === 409 && err?.code === 'CROSS_BRANCH_CONFIRMATION_REQUIRED'
    );

    let glBefore = 0;
    await db.withCompanyDb(
      companyId,
      async tx => {
        glBefore = Number((await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM journal_transactions WHERE company_id = $1`, [companyId])).rows[0].c);
      },
      userId
    );

    const applied = await db.withCompanyDb(
      companyId,
      tx =>
        applyUnappliedPaymentToInvoice(tx, companyId, actor, unappliedPay.payment.id, {
          invoiceId: invCNovId,
          amount: 25000,
          confirmCrossBranchAllocation: true,
        }),
      userId
    );
    assert.equal(applied.isCrossBranch, true);
    assert.equal(applied.targetBranchId, branchCId);

    await db.withCompanyDb(
      companyId,
      async tx => {
        const glAfter = Number((await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM journal_transactions WHERE company_id = $1`, [companyId])).rows[0].c);
        assert.equal(glAfter, glBefore, 'applying unapplied credit creates no duplicate GL transaction');
      },
      userId
    );

    const brCStmt: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', branchId: branchCId }),
      userId
    );
    assert.equal(brCStmt.closingBalance, 30000);
  });

  await runCase('18. Voiding a cross-branch payment restores target branch receivable cleanly', async () => {
    const tempPay = await db.withCompanyDb(
      companyId,
      tx =>
        recordCustomerPayment(tx, companyId, actor, {
          customerId: schoolId,
          payerBranchId: null,
          paymentDate: '2026-11-21',
          amount: 10000,
          paymentMethod: 'Cash',
          depositToAccountId: bankAcctId,
          allocations: [{ invoiceId: invBNov2Id, amount: 10000 }],
          confirmCrossBranchAllocation: true,
        }),
      userId
    );
    let brBAfterPay: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', branchId: branchBId }),
      userId
    );
    assert.equal(brBAfterPay.closingBalance, 0);

    await db.withCompanyDb(
      companyId,
      tx => voidCustomerPayment(tx, companyId, actor, tempPay.payment.id, 'Bounced payment'),
      userId
    );
    brBAfterPay = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', branchId: branchBId }),
      userId
    );
    assert.equal(brBAfterPay.closingBalance, 10000);
  });

  // =========================================================================
  // SCENARIOS 19-21: Regressions & PDF Schema Validation
  // =========================================================================

  await runCase('19. Standalone customer without branches works normally with scope="individual"', async () => {
    let soloId = 0;
    await db.withCompanyDb(
      companyId,
      async tx => {
        const c = await createCustomer(tx, companyId, actor, { name: 'Solo Bakery Owner', companyName: 'Solo Bakery Ltd', creditLimit: null });
        soloId = Number(c.id);
      },
      userId
    );
    const inv = await createServiceInv(soloId, null, '2026-11-10', 45000, 'Flyers');
    await db.withCompanyDb(
      companyId,
      tx =>
        recordCustomerPayment(tx, companyId, actor, {
          customerId: soloId,
          paymentDate: '2026-11-11',
          amount: 15000,
          paymentMethod: 'Cash',
          depositToAccountId: bankAcctId,
          allocations: [{ invoiceId: inv.id, amount: 15000 }],
        }),
      userId
    );
    const stmt: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: soloId, periodStart: '2026-11-01', periodEnd: '2026-11-30' }),
      userId
    );
    assert.equal(stmt.scope, 'individual');
    assert.equal(stmt.hasBranches, false);
    assert.equal(stmt.closingBalance, 30000);
  });

  await runCase('20. Single-branch institution isolates Head Office vs single branch cleanly', async () => {
    let orgId = 0;
    let onlyBrId = 0;
    await db.withCompanyDb(
      companyId,
      async tx => {
        const c = await createCustomer(tx, companyId, actor, { name: 'One Branch Contact', companyName: 'One Branch Org', creditLimit: null });
        orgId = Number(c.id);
        const br = await createBranch(tx, companyId, orgId, { branchName: 'North Campus', branchCode: 'NC-1' });
        onlyBrId = Number(br.id);
      },
      userId
    );
    await createServiceInv(orgId, null, '2026-11-02', 40000, 'HQ invoice');
    await createServiceInv(orgId, onlyBrId, '2026-11-03', 60000, 'North Campus invoice');

    const ho: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: orgId, periodStart: '2026-11-01', periodEnd: '2026-11-30' }),
      userId
    );
    const br: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: orgId, periodStart: '2026-11-01', periodEnd: '2026-11-30', branchId: onlyBrId }),
      userId
    );
    const cons: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: orgId, periodStart: '2026-11-01', periodEnd: '2026-11-30', statementType: 'consolidated' }),
      userId
    );
    assert.equal(ho.closingBalance, 40000);
    assert.equal(br.closingBalance, 60000);
    assert.equal(cons.accounts.length, 2);
    assert.equal(cons.closingBalance, 100000);
  });

  await runCase('21. StatementSchema validates HO, Branch, and Consolidated PDF payloads without stripping scope fields', async () => {
    const cons: any = await db.withCompanyDb(
      companyId,
      tx => generateCustomerStatement(tx, companyId, actor, { customerId: schoolId, periodStart: '2026-11-01', periodEnd: '2026-11-30', statementType: 'consolidated' }),
      userId
    );
    const parsed = StatementSchema.parse({
      type: 'ACCOUNT_STATEMENT',
      number: 'STMT-CONS-01',
      statementNumber: 'STMT-CONS-01',
      date: cons.periodEnd,
      customerName: cons.customerName,
      startDate: cons.periodStart,
      endDate: cons.periodEnd,
      currency: 'MWK',
      openingBalance: cons.openingBalance,
      statementType: cons.statementType,
      statementScope: cons.scope,
      accountLabel: cons.accountLabel,
      headOfficeBalance: cons.headOfficeBalance,
      accounts: cons.accounts,
      totalInvoiced: cons.totalInvoiced,
      totalReceived: cons.totalPaid + cons.totalCredits,
      finalBalance: cons.closingBalance,
      transactions: cons.lines.map((l: any) => ({
        date: l.date,
        reference: l.number,
        description: l.type,
        debit: l.charge,
        credit: l.credit,
        runningBalance: l.runningBalance,
        accountKey: l.accountKey,
        accountLabel: l.accountLabel,
        branchId: l.branchId,
        branchName: l.branchName,
        branchCode: l.branchCode,
        payerBranchLabel: l.payerBranchLabel,
        targetBranchLabel: l.targetBranchLabel,
        isCrossBranch: l.isCrossBranch,
        confirmedByUsername: l.confirmedByUsername,
      })),
    });
    assert.equal(parsed.statementType, 'consolidated');
    assert.equal(parsed.accounts?.length, 4);
    assert.equal(parsed.headOfficeBalance, 150000);
    assert.ok(parsed.transactions.some(t => t.isCrossBranch && t.payerBranchLabel && t.targetBranchLabel));
  });

  console.log(`\nBranch statements & cross-branch payments: ${passed} passed, ${failed} failed`);
  await db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
