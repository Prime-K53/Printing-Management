import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createCookieClient } from '../helpers/testServer.ts';
import { ActorContext, AccountingError } from '../../src/server/services/accountingEngine.ts';
import {
  allocateCustomerAdvance,
  createCustomerAdvanceReceipt,
  decideAdvanceRefund,
  decideAdvanceTransfer,
  disburseAdvanceRefund,
  getAllocationSuggestionsForInvoice,
  getCustomerAdvanceDetails,
  getCustomerAdvancesOverview,
  getCustomerAdvancesReconciliation,
  requestAdvanceRefund,
  requestAdvanceTransfer,
  resolveCustomerAdvancesLiabilityAccount,
  reverseCustomerAdvanceReceipt,
} from '../../src/server/services/customerAdvanceService.ts';
import {
  applyDepositToInvoice,
  createInvoiceOrSalesReceipt,
  listUnappliedPayments,
  recordCustomerPayment,
  voidInvoice,
} from '../../src/server/services/salesService.ts';
import { recordWalletDeposit, reconcileWallet } from '../../src/server/services/customerWalletService.ts';
import { parseDecimal4, formatDecimal4 } from '../../src/shared/decimal.ts';

async function loginAs(baseUrl: string, identifier: string, password = 'PrintingAdmin#2026') {
  const client = createCookieClient(baseUrl);
  const res = await client.request('POST', '/api/auth/login', { body: { identifier, password } });
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${res.status} ${res.text}`);
  const csrfRes = await client.request('GET', '/api/auth/csrf-token');
  const csrfToken: string = csrfRes.json?.csrfToken || '';
  return { client, csrfToken };
}

test('Customer Advances full lifecycle, controls, triggers, API permissions, and regressions (36 scenarios)', async () => {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const db = srv.db;

    // Resolve seeded company, users, and accounts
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
    const bookkeeperRow = boot.find((u: any) => u.username === 'bookkeeper');
    const accountantRow = boot.find((u: any) => u.username === 'accountant');
    assert.ok(adminRow && bookkeeperRow && accountantRow, 'Seed users exist');

    const companyId = Number(adminRow.company_id);
    const adminActor: ActorContext = { userId: Number(adminRow.id), username: 'admin', role: 'Administrator' };
    const bookkeeperActor: ActorContext = { userId: Number(bookkeeperRow.id), username: 'bookkeeper', role: 'Bookkeeper' };
    const accountantActor: ActorContext = { userId: Number(accountantRow.id), username: 'accountant', role: 'Accountant' };

    // Fixture setup: school parent, two department accounts (Examinations & Administration),
    // another school (School B), two customer branches, two financial accounts (Bank & Cash),
    // quotes (accepted, draft, declined, expired, cancelled), confirmed/draft sales orders,
    // plus wallet account 2310 and revenue item.
    const fx = await db.withCompanyDb(companyId, async tx => {
      // Ensure 2310 Wallet account exists (distinct from 2300 Customer Advances)
      const wAcct = await tx.query(`SELECT id FROM accounts WHERE company_id = $1 AND code = '2310'`, [companyId]);
      if (wAcct.rows.length === 0) {
        await tx.query(
          `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
           VALUES ($1, '2310', 'Customer Wallet Funds', 'OtherCurrentLiability', 'other_current_liability', 'credit', TRUE)`,
          [companyId]
        );
      }

      // Bank account & Cash account
      const banks = await tx.query<{ id: number; name: string }>(
        `SELECT id, name FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id ASC`,
        [companyId]
      );
      assert.ok(banks.rows.length >= 1, 'Seed bank account exists');
      const bankAccountId = Number(banks.rows[0].id);

      let cashAccountId: number;
      if (banks.rows.length >= 2) {
        cashAccountId = Number(banks.rows[1].id);
      } else {
        const cashIns = await tx.query<{ id: number }>(
          `INSERT INTO accounts (company_id, code, name, account_type, detail_type, bank_kind, normal_balance, is_active)
           VALUES ($1, '1020', 'Petty Cash Drawer', 'Bank', 'cash_on_hand', 'cash', 'debit', TRUE)
           RETURNING id`,
          [companyId]
        );
        cashAccountId = Number(cashIns.rows[0].id);
      }

      // Ensure revenue/income item for invoices
      const incRes = await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id ASC LIMIT 1`,
        [companyId]
      );
      const incomeAccountId = Number(incRes.rows[0].id);

      // School A (parent), Examinations dept, Administration dept, School B
      const schoolA = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customers (company_id, name, company_name, account_role, is_active)
             VALUES ($1, 'Kamuzu Academy', 'Kamuzu Academy', 'parent_school', TRUE) RETURNING id`,
            [companyId]
          )
        ).rows[0].id
      );
      const examDept = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customers (company_id, name, company_name, account_role, school_parent_customer_id, department_code, is_active)
             VALUES ($1, 'Kamuzu Academy - Examinations', 'Kamuzu Academy - Examinations', 'department', $2, 'EXAM', TRUE) RETURNING id`,
            [companyId, schoolA]
          )
        ).rows[0].id
      );
      const adminDept = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customers (company_id, name, company_name, account_role, school_parent_customer_id, department_code, is_active)
             VALUES ($1, 'Kamuzu Academy - Administration', 'Kamuzu Academy - Administration', 'department', $2, 'ADMIN', TRUE) RETURNING id`,
            [companyId, schoolA]
          )
        ).rows[0].id
      );
      const schoolB = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customers (company_id, name, company_name, account_role, is_active)
             VALUES ($1, 'Mzuzu Secondary', 'Mzuzu Secondary', 'standalone', TRUE) RETURNING id`,
            [companyId]
          )
        ).rows[0].id
      );

      // Branches for examDept & schoolB
      const examBranch1 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
             VALUES ($1, $2, 'Lilongwe Campus', 'LLW') RETURNING id`,
            [companyId, examDept]
          )
        ).rows[0].id
      );
      const examBranch2 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
             VALUES ($1, $2, 'Blantyre Campus', 'BTZ') RETURNING id`,
            [companyId, examDept]
          )
        ).rows[0].id
      );
      const schoolBBranch = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
             VALUES ($1, $2, 'Mzuzu Main', 'MZU') RETURNING id`,
            [companyId, schoolB]
          )
        ).rows[0].id
      );

      // Quotes for Exam dept & Admin dept & School B
      const qExamAccepted1 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-TEST-001', $2, $3, 'Term 1 Exam Papers', 'accepted', 2000000.0000) RETURNING id`,
            [companyId, examDept, examBranch1]
          )
        ).rows[0].id
      );
      const qExamAccepted2 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-TEST-002', $2, $3, 'Mock Exam Booklets', 'accepted', 1000000.0000) RETURNING id`,
            [companyId, examDept, examBranch1]
          )
        ).rows[0].id
      );
      const qExamDraft = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-TEST-DRAFT', $2, $3, 'Draft Quote', 'draft', 500000.0000) RETURNING id`,
            [companyId, examDept, examBranch1]
          )
        ).rows[0].id
      );
      const qExamDeclined = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-TEST-DECL', $2, $3, 'Declined Quote', 'declined', 500000.0000) RETURNING id`,
            [companyId, examDept, examBranch1]
          )
        ).rows[0].id
      );
      const qAdminAccepted = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total)
             VALUES ($1, 'QT-ADMIN-001', $2, 'Admin Stationery', 'accepted', 800000.0000) RETURNING id`,
            [companyId, adminDept]
          )
        ).rows[0].id
      );
      const qSchoolBAccepted = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-SCHB-001', $2, $3, 'School B Order', 'accepted', 900000.0000) RETURNING id`,
            [companyId, schoolB, schoolBBranch]
          )
        ).rows[0].id
      );

      // Sales Orders
      const soExamConfirmed = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO sales_orders (company_id, sales_order_number, customer_id, branch_id, order_date, status, subtotal, total)
             VALUES ($1, 'SO-TEST-001', $2, $3, CURRENT_DATE, 'confirmed', 1000000.0000, 1000000.0000) RETURNING id`,
            [companyId, examDept, examBranch1]
          )
        ).rows[0].id
      );
      const soExamConfirmed2 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO sales_orders (company_id, sales_order_number, customer_id, branch_id, order_date, status, subtotal, total)
             VALUES ($1, 'SO-TEST-002', $2, $3, CURRENT_DATE, 'confirmed', 600000.0000, 600000.0000) RETURNING id`,
            [companyId, examDept, examBranch1]
          )
        ).rows[0].id
      );
      const soExamDraft = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO sales_orders (company_id, sales_order_number, customer_id, branch_id, order_date, status, subtotal, total)
             VALUES ($1, 'SO-TEST-DRAFT', $2, $3, CURRENT_DATE, 'draft', 400000.0000, 400000.0000) RETURNING id`,
            [companyId, examDept, examBranch1]
          )
        ).rows[0].id
      );

      return {
        bankAccountId,
        cashAccountId,
        incomeAccountId,
        schoolA,
        examDept,
        adminDept,
        schoolB,
        examBranch1,
        examBranch2,
        schoolBBranch,
        qExamAccepted1,
        qExamAccepted2,
        qExamDraft,
        qExamDeclined,
        qAdminAccepted,
        qSchoolBAccepted,
        soExamConfirmed,
        soExamConfirmed2,
        soExamDraft,
      };
    });

    const today = new Date().toISOString().slice(0, 10);

    // ── Check liability account never resolves Corporate Press Card (2050) or Wallet (2310)
    const liabilityAcct = await db.withCompanyDb(companyId, tx =>
      resolveCustomerAdvancesLiabilityAccount(tx, companyId, adminActor)
    );
    assert.notEqual(liabilityAcct.code, '2050', 'Must NEVER resolve 2050 Corporate Press Card');
    assert.notEqual(liabilityAcct.code, '2300', 'Must NEVER resolve 2300 Unearned Contract Retainers');
    assert.notEqual(liabilityAcct.code, '2310', 'Must NEVER resolve 2310 Wallet Funds');
    assert.equal(liabilityAcct.code, '2320', 'Resolves dedicated 2320 Customer Advances Liability');

    // ── Test 1 & 6: Record advance against accepted quotation & verify Dr Bank / Cr 2320 journal
    const advQuote = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
        customerId: fx.examDept,
        receivingBranchId: fx.examBranch1,
        sourceType: 'quote',
        sourceId: fx.qExamAccepted1,
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'REF-QT-500K',
        depositToAccountId: fx.bankAccountId,
        amount: '500000.00',
        supportingEvidenceNote: 'Verified bank deposit slip',
        idempotencyKey: 'idem-adv-quote-1',
      })
    );
    assert.equal(advQuote.advance.amount, 500000);
    assert.equal(advQuote.advance.status, 'posted');
    assert.equal(advQuote.advance.sourceNumber, 'QT-TEST-001');

    // Verify idempotent replay returns same receipt without duplicate posting
    const advQuoteReplay = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
        customerId: fx.examDept,
        receivingBranchId: fx.examBranch1,
        sourceType: 'quote',
        sourceId: fx.qExamAccepted1,
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'REF-QT-500K',
        depositToAccountId: fx.bankAccountId,
        amount: '500000.00',
        supportingEvidenceNote: 'Verified bank deposit slip',
        idempotencyKey: 'idem-adv-quote-1',
      })
    );
    assert.equal(advQuoteReplay.advance.id, advQuote.advance.id);

    // Verify Test 6 GL journal (Dr Bank 500,000 / Cr 2320 500,000)
    const jeLines = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ account_id: number; code: string; debit: string; credit: string }>(
        `SELECT jl.account_id, a.code, jl.debit::text, jl.credit::text
           FROM journal_lines jl
           JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
          WHERE jl.company_id = $1 AND jl.transaction_id = $2
          ORDER BY jl.line_order`,
        [companyId, advQuote.journalTxnId]
      );
      return r.rows;
    });
    assert.equal(jeLines.length, 2);
    assert.equal(Number(jeLines[0].account_id), fx.bankAccountId);
    assert.equal(parseDecimal4(jeLines[0].debit), parseDecimal4('500000.00'));
    assert.equal(Number(jeLines[1].account_id), liabilityAcct.id);
    assert.equal(parseDecimal4(jeLines[1].credit), parseDecimal4('500000.00'));

    // ── Test 2: Record advance against confirmed sales order (K1,000,000 for multi-invoice test)
    const advSo = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
        customerId: fx.examDept,
        receivingBranchId: fx.examBranch1,
        sourceType: 'sales_order',
        sourceId: fx.soExamConfirmed,
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'REF-SO-1M',
        depositToAccountId: fx.bankAccountId,
        amount: '1000000.00',
      })
    );
    assert.equal(advSo.advance.amount, 1000000);
    assert.equal(advSo.advance.sourceNumber, 'SO-TEST-001');

    // ── Test 3: Record unallocated advance
    const advUnalloc = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
        customerId: fx.examDept,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        referenceNumber: 'REF-UNALLOC-200K',
        depositToAccountId: fx.cashAccountId,
        amount: '200000.00',
      })
    );
    assert.equal(advUnalloc.advance.sourceType, 'unallocated');
    assert.equal(advUnalloc.advance.availableBalance, 200000);

    // ── Test 4: Reject advance against ineligible quotations & sales orders
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
            customerId: fx.examDept,
            sourceType: 'quote',
            sourceId: fx.qExamDraft,
            paymentDate: today,
            paymentMethod: 'Bank Transfer',
            referenceNumber: 'REF-BAD-DRAFT',
            depositToAccountId: fx.bankAccountId,
            amount: '50000.00',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'INELIGIBLE_SOURCE_STATUS'
    );
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
            customerId: fx.examDept,
            sourceType: 'quote',
            sourceId: fx.qExamDeclined,
            paymentDate: today,
            paymentMethod: 'Bank Transfer',
            referenceNumber: 'REF-BAD-DECL',
            depositToAccountId: fx.bankAccountId,
            amount: '50000.00',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'INELIGIBLE_SOURCE_STATUS'
    );
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
            customerId: fx.examDept,
            sourceType: 'sales_order',
            sourceId: fx.soExamDraft,
            paymentDate: today,
            paymentMethod: 'Bank Transfer',
            referenceNumber: 'REF-BAD-SO',
            depositToAccountId: fx.bankAccountId,
            amount: '50000.00',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'INELIGIBLE_SOURCE_STATUS'
    );

    // ── Test 5: Reject duplicate receipt references (case-insensitive)
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
            customerId: fx.examDept,
            sourceType: 'unallocated',
            paymentDate: today,
            paymentMethod: 'Bank Transfer',
            referenceNumber: 'ref-qt-500k',
            depositToAccountId: fx.bankAccountId,
            amount: '10000.00',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'DUPLICATE_REFERENCE'
    );

    // ── Test 27: Excess advance > quote value retained as unallocated liability
    const advExcess = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
        customerId: fx.examDept,
        receivingBranchId: fx.examBranch1,
        sourceType: 'quote',
        sourceId: fx.qExamAccepted2, // K1,000,000 quote
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'REF-EXCESS-1.5M',
        depositToAccountId: fx.bankAccountId,
        amount: '1500000.00', // K500,000 excess!
      })
    );
    assert.equal(advExcess.excessAmount, 500000);
    assert.equal(advExcess.advance.availableBalance, 1500000);

    // ── Test 28: Branch ownership mismatch rejected
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
            customerId: fx.examDept,
            receivingBranchId: fx.schoolBBranch, // belongs to School B!
            sourceType: 'unallocated',
            paymentDate: today,
            paymentMethod: 'Cash',
            referenceNumber: 'REF-BAD-BRANCH',
            depositToAccountId: fx.cashAccountId,
            amount: '10000.00',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'BRANCH_OWNERSHIP_MISMATCH'
    );
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
            customerId: fx.examDept,
            receivingBranchId: fx.examBranch2, // disagrees with qExamAccepted1's examBranch1
            sourceType: 'quote',
            sourceId: fx.qExamAccepted1,
            paymentDate: today,
            paymentMethod: 'Bank Transfer',
            referenceNumber: 'REF-MISMATCH-DOC-BRANCH',
            depositToAccountId: fx.bankAccountId,
            amount: '10000.00',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'BRANCH_OWNERSHIP_MISMATCH'
    );

    // Helper to create invoice cleanly via existing salesService
    const makeInvoice = async (amount: string, branchId: number | null = fx.examBranch1, custId = fx.examDept) => {
      const res = await db.withCompanyDb(companyId, tx =>
        createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
          customerId: custId,
          branchId: branchId ?? undefined,
          invoiceDate: today,
          lines: [
            {
              description: 'Printing Services',
              quantity: 1,
              rate: amount,
              incomeAccountId: fx.incomeAccountId,
              taxable: false,
            },
          ],
        })
      );
      return res.invoice;
    };

    // ── Tests 7, 8, 9, 10, 11, 12: Single, multi-invoice, partial, full allocations + over-allocation rejections
    const inv1 = await makeInvoice('400000.00');
    const inv2 = await makeInvoice('350000.00');
    const inv3 = await makeInvoice('250000.00');
    const invBig = await makeInvoice('2000000.00');

    // Suggestions should find advSo / advQuote / advExcess / advUnalloc
    const suggestions = await db.withCompanyDb(companyId, tx =>
      getAllocationSuggestionsForInvoice(tx, companyId, Number(inv1.id))
    );
    assert.ok(suggestions.suggestions.length >= 1, 'Automatic suggestions returned');

    // Test 8 & 10: Allocate K1,000,000 advSo across 3 invoices (full allocation of advSo)
    const multiAlloc = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, accountantActor, {
        advanceId: advSo.advance.id,
        allocations: [
          { invoiceId: Number(inv1.id), amount: '400000.00' },
          { invoiceId: Number(inv2.id), amount: '350000.00' },
          { invoiceId: Number(inv3.id), amount: '250000.00' },
        ],
        idempotencyKey: 'idem-multi-alloc-1',
      })
    );
    assert.equal(multiAlloc.allocatedTotal, 1000000);
    assert.equal(multiAlloc.remainingAdvanceBalance, 0);
    assert.equal(multiAlloc.advanceStatus, 'allocated');

    // Test 11: Reject allocation exceeding available advance balance
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          allocateCustomerAdvance(tx, companyId, accountantActor, {
            advanceId: advSo.advance.id,
            allocations: [{ invoiceId: Number(invBig.id), amount: '1.00' }],
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'ALLOCATION_EXCEEDS_ADVANCE'
    );

    // Test 12: Reject allocation exceeding invoice outstanding balance
    const invSmall = await makeInvoice('100000.00');
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          allocateCustomerAdvance(tx, companyId, accountantActor, {
            advanceId: advQuote.advance.id,
            allocations: [{ invoiceId: Number(invSmall.id), amount: '150000.00' }],
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'ALLOCATION_EXCEEDS_INVOICE'
    );

    // Test 9: Partial allocation (K100,000 of K500,000 advQuote onto invBig)
    const partAlloc = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, accountantActor, {
        advanceId: advQuote.advance.id,
        allocations: [{ invoiceId: Number(invBig.id), amount: '100000.00' }],
      })
    );
    assert.equal(partAlloc.remainingAdvanceBalance, 400000);
    assert.equal(partAlloc.advanceStatus, 'partially_allocated');

    // Verify Dr 2320 / Cr AR (1100) journal on allocation
    const allocJeLines = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ code: string; debit: string; credit: string }>(
        `SELECT a.code, jl.debit::text, jl.credit::text
           FROM journal_lines jl
           JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
          WHERE jl.company_id = $1 AND jl.transaction_id = $2
          ORDER BY jl.line_order`,
        [companyId, partAlloc.allocations[0].journalTxnId]
      );
      return r.rows;
    });
    assert.equal(allocJeLines[0].code, '2320');
    assert.equal(parseDecimal4(allocJeLines[0].debit), parseDecimal4('100000.00'));
    assert.equal(parseDecimal4(allocJeLines[1].credit), parseDecimal4('100000.00'));

    // ── Tests 13, 14, 15, 16, 17, 18, 19, 29: Transfers & departmental restrictions
    // Test 18: Partial transfer within same department (Examinations -> Examinations)
    const bankCountBeforeXfer = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM bank_transactions WHERE company_id = $1`, [companyId]);
      return Number(r.rows[0].cnt);
    });
    const xferReq = await db.withCompanyDb(companyId, tx =>
      requestAdvanceTransfer(tx, companyId, bookkeeperActor, {
        advanceId: advQuote.advance.id,
        sourceDocType: 'quote',
        sourceDocId: fx.qExamAccepted1,
        destDocType: 'sales_order',
        destDocId: fx.soExamConfirmed2,
        amount: '250000.00',
        reason: 'Reallocate deposit to confirmed SO-TEST-002',
      })
    );
    assert.equal(xferReq.status, 'pending_approval');

    // Test 17: Reject self-approval (requester cannot approve own transfer!)
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          decideAdvanceTransfer(tx, companyId, bookkeeperActor, xferReq.id, 'approve', 'self')
        ),
      (err: any) => err instanceof AccountingError && err.code === 'SELF_APPROVAL_PROHIBITED'
    );

    // Approve by independent Accountant
    const xferApproved = await db.withCompanyDb(companyId, tx =>
      decideAdvanceTransfer(tx, companyId, accountantActor, xferReq.id, 'approve', 'Verified same department')
    );
    assert.equal(xferApproved.status, 'approved');
    assert.ok(xferApproved.postingRef?.startsWith('RECL-'));

    // Verify bucket balances after partial transfer (500k - 100k alloc - 250k xfer = 150k remaining on quote; 250k on SO)
    const advQuoteDetail = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvanceDetails(tx, companyId, advQuote.advance.id)
    );
    const srcBucket = advQuoteDetail.buckets.find(b => b.docType === 'quote' && b.docId === fx.qExamAccepted1);
    const dstBucket = advQuoteDetail.buckets.find(b => b.docType === 'sales_order' && b.docId === fx.soExamConfirmed2);
    assert.equal(srcBucket?.available, 150000);
    assert.equal(dstBucket?.available, 250000);

    // Zero new bank movement on transfer
    const bankCountAfterXfer = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM bank_transactions WHERE company_id = $1`, [companyId]);
      return Number(r.rows[0].cnt);
    });
    assert.equal(bankCountAfterXfer, bankCountBeforeXfer, 'Transfer creates zero bank movements');

    // Test 19: Full transfer of remaining unallocated balance on advUnalloc
    const fullXferReq = await db.withCompanyDb(companyId, tx =>
      requestAdvanceTransfer(tx, companyId, bookkeeperActor, {
        advanceId: advUnalloc.advance.id,
        sourceDocType: 'unallocated',
        destDocType: 'quote',
        destDocId: fx.qExamAccepted2,
        amount: '200000.00',
        reason: 'Full assignment of unallocated advance to QT-TEST-002',
      })
    );
    const fullXferApproved = await db.withCompanyDb(companyId, tx =>
      decideAdvanceTransfer(tx, companyId, accountantActor, fullXferReq.id, 'approve', 'OK')
    );
    assert.equal(fullXferApproved.status, 'approved');
    const unallocDetail = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvanceDetails(tx, companyId, advUnalloc.advance.id)
    );
    const unallocSrc = unallocDetail.buckets.find(b => b.docType === 'unallocated');
    const unallocDst = unallocDetail.buckets.find(b => b.docType === 'quote' && b.docId === fx.qExamAccepted2);
    assert.equal(unallocSrc?.available, 0);
    assert.equal(unallocDst?.available, 200000);

    // Test 14: Reject cross-department transfer (Examinations -> Administration)
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          requestAdvanceTransfer(tx, companyId, adminActor, {
            advanceId: advQuote.advance.id,
            sourceDocType: 'quote',
            sourceDocId: fx.qExamAccepted1,
            destDocType: 'quote',
            destDocId: fx.qAdminAccepted,
            amount: '50000.00',
            reason: 'Cross dept attempt',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED'
    );

    // Test 15: Reject cross-customer transfer (School A dept -> School B)
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          requestAdvanceTransfer(tx, companyId, adminActor, {
            advanceId: advQuote.advance.id,
            sourceDocType: 'quote',
            sourceDocId: fx.qExamAccepted1,
            destDocType: 'quote',
            destDocId: fx.qSchoolBAccepted,
            amount: '50000.00',
            reason: 'Cross school attempt',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED'
    );

    // Test 29: Direct SQL DB trigger also rejects cross-department transfer even bypassing service!
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          tx.query(
            `INSERT INTO customer_advance_transfers (
               company_id, transfer_number, advance_id, customer_id, department_customer_id,
               source_doc_type, source_doc_id, dest_doc_type, dest_doc_id,
               amount, reason, requested_by_user_id
             ) VALUES ($1, 'ATRF-SQL-BLOCK', $2, $3, $3, 'quote', $4, 'quote', $5, 1000.0000, 'bypass attempt', $6)`,
            [companyId, advQuote.advance.id, fx.examDept, fx.qExamAccepted1, fx.qAdminAccepted, adminActor.userId]
          )
        ),
      /CROSS_DEPARTMENT_TRANSFER_PROHIBITED/
    );

    // ── Test 20: Cancelled/expired quotation leaves advance as untouched liability
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(`UPDATE quotes SET status = 'expired' WHERE company_id = $1 AND id = $2`, [
        companyId,
        fx.qExamAccepted2,
      ]);
    });
    const excessAfterQuoteExpired = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvanceDetails(tx, companyId, advExcess.advance.id)
    );
    assert.equal(excessAfterQuoteExpired.advance.status, 'posted');
    assert.equal(excessAfterQuoteExpired.advance.availableBalance, 1500000);
    assert.equal(excessAfterQuoteExpired.advance.refundedAmount, 0);

    // ── Tests 21 & 22: Invoice cancellation auto-reverses advance allocation AND preserves separate invoice payment
    const invCombo = await makeInvoice('500000.00');
    await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, accountantActor, {
        advanceId: advExcess.advance.id,
        allocations: [{ invoiceId: Number(invCombo.id), amount: '300000.00' }],
      })
    );
    const sepPmt = await db.withCompanyDb(companyId, tx =>
      recordCustomerPayment(tx, companyId, accountantActor, {
        customerId: fx.examDept,
        branchId: fx.examBranch1,
        paymentDate: today,
        amount: '100000.00',
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'PMT-SEP-100K',
        depositToAccountId: fx.bankAccountId,
        allocations: [{ invoiceId: Number(invCombo.id), amount: '100000.00' }],
      })
    );

    const voidRes = await db.withCompanyDb(companyId, tx =>
      voidInvoice(tx, companyId, adminActor, Number(invCombo.id), 'Customer cancelled order before dispatch')
    );
    assert.equal(voidRes.invoice.status, 'voided');

    // Advance allocation row preserved + separate reversal row added; advance balance restored to 1,500,000!
    const excessAfterVoid = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvanceDetails(tx, companyId, advExcess.advance.id)
    );
    assert.equal(excessAfterVoid.advance.availableBalance, 1500000, 'K300,000 restored to advance');
    assert.equal(excessAfterVoid.allocations.filter(a => a.entryType === 'allocation').length, 1);
    assert.equal(excessAfterVoid.allocations.filter(a => a.entryType === 'reversal').length, 1);

    // Separate K100,000 payment receipt preserved as unapplied payment liability (NOT merged, NOT refunded!)
    const unapplied = await db.withCompanyDb(companyId, tx =>
      listUnappliedPayments(tx, companyId, fx.examDept)
    );
    const restoredPmt = unapplied.find((p: any) => Number(p.paymentId) === Number(sepPmt.payment.id));
    assert.ok(restoredPmt, 'Separate payment restored to unapplied payment list');
    assert.equal(Number(restoredPmt.unapplied), 100000);

    // ── Tests 23, 24, 25, 26: Refund request, SoD approval, multi-method disbursements, cap check
    // Request refund 1 (K300,000 - Bank Transfer)
    const rfd1 = await db.withCompanyDb(companyId, tx =>
      requestAdvanceRefund(tx, companyId, bookkeeperActor, {
        advanceId: advExcess.advance.id,
        amount: '300000.00',
        reason: 'Customer requested partial refund of excess deposit',
        paymentMethod: 'Bank Transfer',
      })
    );
    assert.equal(rfd1.status, 'pending_approval');

    // Test 24: Reject self-approved refund
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          decideAdvanceRefund(tx, companyId, bookkeeperActor, rfd1.id, 'approve', 'self')
        ),
      (err: any) => err instanceof AccountingError && err.code === 'SELF_APPROVAL_PROHIBITED'
    );

    // Approve refund 1 (approval != disbursement!)
    const rfd1App = await db.withCompanyDb(companyId, tx =>
      decideAdvanceRefund(tx, companyId, accountantActor, rfd1.id, 'approve', 'Approved for EFT')
    );
    assert.equal(rfd1App.status, 'approved');
    assert.equal(rfd1App.journalTxnId, null, 'Approval alone does NOT post disbursement GL');

    // Disburse refund 1 via Bank Transfer
    const rfd1Disb = await db.withCompanyDb(companyId, tx =>
      disburseAdvanceRefund(tx, companyId, accountantActor, rfd1.id, {
        payoutAccountId: fx.bankAccountId,
        paymentMethod: 'Bank Transfer',
        disbursementDate: today,
        referenceNumber: 'EFT-RFD-001',
      })
    );
    assert.equal(rfd1Disb.status, 'disbursed');
    assert.ok(rfd1Disb.journalTxnId && rfd1Disb.bankTxnId);

    // Verify outgoing bank txn is negative
    const rfd1BankAmt = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ amount: string }>(`SELECT amount::text FROM bank_transactions WHERE company_id = $1 AND id = $2`, [
        companyId,
        rfd1Disb.bankTxnId,
      ]);
      return parseDecimal4(r.rows[0].amount);
    });
    assert.equal(rfd1BankAmt, parseDecimal4('-300000.00'));

    // Test 25: Second refund disbursed via Cash
    const rfd2 = await db.withCompanyDb(companyId, tx =>
      requestAdvanceRefund(tx, companyId, bookkeeperActor, {
        advanceId: advExcess.advance.id,
        amount: '50000.00',
        reason: 'Small cash balance refund',
        paymentMethod: 'Cash',
      })
    );
    await db.withCompanyDb(companyId, tx =>
      decideAdvanceRefund(tx, companyId, accountantActor, rfd2.id, 'approve', 'OK cash')
    );
    const rfd2Disb = await db.withCompanyDb(companyId, tx =>
      disburseAdvanceRefund(tx, companyId, adminActor, rfd2.id, {
        payoutAccountId: fx.cashAccountId,
        paymentMethod: 'Cash',
        disbursementDate: today,
        referenceNumber: 'CASH-RFD-002',
      })
    );
    assert.equal(rfd2Disb.status, 'disbursed');
    assert.equal(rfd2Disb.paymentMethod, 'Cash');

    // Test 26: Reject refund exceeding refundable balance
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          requestAdvanceRefund(tx, companyId, bookkeeperActor, {
            advanceId: advExcess.advance.id,
            amount: '1500000.00', // only 1,150,000 remaining
            reason: 'Too large',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'REFUND_EXCEEDS_REFUNDABLE'
    );

    // ── Test 30: Concurrent allocation race protection
    const invRace1 = await makeInvoice('100000.00');
    const invRace2 = await makeInvoice('100000.00');
    const advRace = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
        customerId: fx.examDept,
        receivingBranchId: fx.examBranch1,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'REF-RACE-100K',
        depositToAccountId: fx.bankAccountId,
        amount: '100000.00',
      })
    );
    const raceResults = await Promise.allSettled([
      db.withCompanyDb(companyId, tx =>
        allocateCustomerAdvance(tx, companyId, accountantActor, {
          advanceId: advRace.advance.id,
          allocations: [{ invoiceId: Number(invRace1.id), amount: '100000.00' }],
        })
      ),
      db.withCompanyDb(companyId, tx =>
        allocateCustomerAdvance(tx, companyId, accountantActor, {
          advanceId: advRace.advance.id,
          allocations: [{ invoiceId: Number(invRace2.id), amount: '100000.00' }],
        })
      ),
    ]);
    const succeeded = raceResults.filter(r => r.status === 'fulfilled');
    const rejected = raceResults.filter(r => r.status === 'rejected');
    assert.equal(succeeded.length, 1, 'Exactly one concurrent allocation succeeds');
    assert.equal(rejected.length, 1, 'Second concurrent allocation is blocked');

    // ── Test 31: Reconciliation parity (subledger vs GL 2320)
    const recon = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvancesReconciliation(tx, companyId, accountantActor)
    );
    assert.equal(recon.liabilityAccount.code, '2320');
    assert.equal(recon.generalLedger.unreclassifiedLegacyBalance4, '0.0000');
    assert.equal(recon.isReconciled, true, `Expected zero variance, got ${recon.variance4}`);
    assert.equal(recon.allocationParityOk, true);
    assert.equal(recon.variance4, '0.0000');

    // Overview derives real KPIs
    const ov = await db.withCompanyDb(companyId, tx => getCustomerAdvancesOverview(tx, companyId));
    assert.ok(ov.totalAdvancesReceived > 0 && ov.activeReceiptCount >= 5);

    // ── Test 32: Audit history & immutability triggers
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          tx.query(`DELETE FROM customer_advances WHERE company_id = $1 AND id = $2`, [companyId, advQuote.advance.id])
        ),
      /CUSTOMER_ADVANCE_IMMUTABLE/
    );
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          tx.query(`UPDATE customer_advances SET amount = 1.0000 WHERE company_id = $1 AND id = $2`, [
            companyId,
            advQuote.advance.id,
          ])
        ),
      /CUSTOMER_ADVANCE_IMMUTABLE/
    );
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          tx.query(
            `DELETE FROM customer_advance_allocations
              WHERE id = (SELECT id FROM customer_advance_allocations WHERE company_id = $1 LIMIT 1)`,
            [companyId]
          )
        ),
      /APPEND_ONLY_RECORD/
    );

    // Controlled receipt reversal works for an unallocated posted receipt
    const advRevTest = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, bookkeeperActor, {
        customerId: fx.examDept,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'REF-TO-REVERSE',
        depositToAccountId: fx.bankAccountId,
        amount: '75000.00',
      })
    );
    const revOut = await db.withCompanyDb(companyId, tx =>
      reverseCustomerAdvanceReceipt(tx, companyId, adminActor, advRevTest.advance.id, 'Duplicate entry correction')
    );
    assert.equal(revOut.advance.status, 'reversed');
    assert.ok(revOut.reversalJournalId);

    // Reconciliation remains balanced after receipt reversal
    const reconAfterRev = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvancesReconciliation(tx, companyId, accountantActor)
    );
    assert.equal(reconAfterRev.isReconciled, true);
    assert.equal(reconAfterRev.variance4, '0.0000');

    // ── Test 16 & 33: Direct HTTP API permission enforcement
    // Unauthenticated request -> 401
    const unauth = createCookieClient(srv.baseUrl);
    const unauthRes = await unauth.request('GET', '/api/customer-advances');
    assert.equal(unauthRes.status, 401);

    // ProductionManager has NO customer_advances permissions -> 403
    const prodSession = await loginAs(srv.baseUrl, 'production');
    const prodGet = await prodSession.client.request('GET', '/api/customer-advances');
    assert.equal(prodGet.status, 403);

    // Bookkeeper can view & request transfer, but CANNOT approve transfers, approve refunds, disburse refunds, or reconcile -> 403
    const bkSession = await loginAs(srv.baseUrl, 'bookkeeper');
    const bkGet = await bkSession.client.request('GET', '/api/customer-advances');
    assert.equal(bkGet.status, 200);
    const bkApproveXfer = await bkSession.client.request('POST', `/api/customer-advances/transfers/${xferReq.id}/approve`, {
      headers: { 'x-csrf-token': bkSession.csrfToken },
      body: { note: 'unauthorized attempt' },
    });
    assert.equal(bkApproveXfer.status, 403);
    const bkApproveRfd = await bkSession.client.request('POST', `/api/customer-advances/refunds/${rfd1.id}/approve`, {
      headers: { 'x-csrf-token': bkSession.csrfToken },
      body: { note: 'unauthorized attempt' },
    });
    assert.equal(bkApproveRfd.status, 403);
    const bkRecon = await bkSession.client.request('GET', '/api/customer-advances/reconciliation');
    assert.equal(bkRecon.status, 403);

    // Accountant CAN reconcile via API -> 200
    const accSession = await loginAs(srv.baseUrl, 'accountant');
    const accRecon = await accSession.client.request('GET', '/api/customer-advances/reconciliation');
    assert.equal(accRecon.status, 200);
    assert.equal(accRecon.json.isReconciled, true);

    // ── Test 34: Existing wallet functionality unaffected & distinct (2310)
    const walletDep = await db.withCompanyDb(companyId, tx =>
      recordWalletDeposit(tx, companyId, adminActor, {
        customerId: fx.examDept,
        amount: '50000.00',
        txnDate: today,
        bankAccountId: fx.bankAccountId,
        referenceNumber: 'WAL-TEST-001',
        idempotencyKey: 'idem-wal-test-001',
      })
    );
    assert.ok(walletDep, 'Wallet deposit succeeded');
    const walletRec = await db.withCompanyDb(companyId, tx =>
      reconcileWallet(tx, companyId)
    );
    assert.ok(walletRec.length > 0 && walletRec.every(w => w.variance === 0), 'Wallet subledger reconciled with zero variance');

    // ── Test 35: Regression — applyDepositToInvoice stays on 2300 Unearned Contract Retainers
    //    and never touches 2050 Corporate Press Card, 2310 Wallet Funds, or 2320 Customer Advances
    await db.withCompanyDb(companyId, async tx => {
      const r2300 = await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND code = '2300' LIMIT 1`,
        [companyId]
      );
      assert.equal(r2300.rows.length, 1, '2300 Unearned Contract Retainers must remain intact');
      const { postJournalEntry } = await import('../../src/server/services/accountingEngine.ts');
      await postJournalEntry(tx, companyId, adminActor, {
        txnDate: today,
        description: 'Retainer deposit funding GL 2300',
        reference: 'RET-FUND-2300',
        sourceType: 'deposit',
        lines: [
          { accountId: fx.bankAccountId, debit: '25000.0000', credit: '0.0000' },
          { accountId: Number(r2300.rows[0].id), debit: '0.0000', credit: '25000.0000' },
        ],
      });
    });
    const invDepTest = await makeInvoice('120000.00');
    const depApplyRes = await db.withCompanyDb(companyId, tx =>
      applyDepositToInvoice(tx, companyId, adminActor, {
        invoiceId: Number(invDepTest.id),
        amount: '20000.00',
        sourceType: 'deposit',
      })
    );
    assert.ok(depApplyRes.journalTxnId);
    const depJeAccounts = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ code: string }>(
        `SELECT a.code
           FROM journal_lines jl
           JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
          WHERE jl.company_id = $1 AND jl.transaction_id = $2`,
        [companyId, depApplyRes.journalTxnId]
      );
      return r.rows.map(x => x.code);
    });
    assert.ok(!depJeAccounts.includes('2050'), 'applyDepositToInvoice must NOT touch 2050 Corporate Press Card');
    assert.ok(!depJeAccounts.includes('2310'), 'applyDepositToInvoice must NOT touch 2310 Wallet Funds');
    assert.ok(!depJeAccounts.includes('2320'), 'applyDepositToInvoice must NOT touch 2320 Customer Advances');
    assert.ok(depJeAccounts.includes('2300'), 'applyDepositToInvoice uses 2300 Unearned Contract Retainers');

    // ── Test 36: Existing invoice payment workflow unaffected
    const invStd = await makeInvoice('80000.00');
    const pmtStd = await db.withCompanyDb(companyId, tx =>
      recordCustomerPayment(tx, companyId, accountantActor, {
        customerId: fx.examDept,
        branchId: fx.examBranch1,
        paymentDate: today,
        amount: '80000.00',
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'PMT-STD-80K',
        depositToAccountId: fx.bankAccountId,
        allocations: [{ invoiceId: Number(invStd.id), amount: '80000.00' }],
      })
    );
    assert.equal(formatDecimal4(parseDecimal4(pmtStd.payment.amount)), '80000.0000');

    console.log('✓ All 36 Customer Advances lifecycle, security, trigger, API, and regression checks passed!');
  } finally {
    await srv.close();
  }
});
