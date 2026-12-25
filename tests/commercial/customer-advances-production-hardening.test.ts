import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createCookieClient } from '../helpers/testServer.ts';
import { AccountingError, ActorContext } from '../../src/server/services/accountingEngine.ts';
import {
  allocateCustomerAdvance,
  allocateCustomerAdvanceToContract,
  createCustomerAdvanceReceipt,
  decideAdvanceRefund,
  decideAdvanceTransfer,
  disburseAdvanceRefund,
  getCustomerAdvanceReport,
  getCustomerAdvancesReconciliation,
  listAdvanceAuditEvents,
  reallocateCustomerAdvance,
  requestAdvanceRefund,
  requestAdvanceTransfer,
  reverseAdvanceAllocation,
  reverseCustomerAdvanceReceipt,
  type AdvanceReportType,
} from '../../src/server/services/customerAdvanceService.ts';
import { createInvoiceOrSalesReceipt } from '../../src/server/services/salesService.ts';
import { createPrintingContract, voidPrintingContract } from '../../src/server/services/printingRecordsService.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../../src/shared/decimal.ts';
import { buildSafeCsv } from '../../src/utils/csv.ts';

async function loginAs(baseUrl: string, identifier: string, password = 'PrintingAdmin#2026') {
  const client = createCookieClient(baseUrl);
  const res = await client.request('POST', '/api/auth/login', { body: { identifier, password } });
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${res.status} ${res.text}`);
  const csrfRes = await client.request('GET', '/api/auth/csrf-token');
  return { client, csrfToken: String(csrfRes.json?.csrfToken || '') };
}

async function getGlBalance4(db: any, companyId: number, code: string): Promise<bigint> {
  return db.withCompanyDb(companyId, async (tx: any) => {
    const r = await tx.query(
      `SELECT COALESCE(SUM(
                CASE WHEN a.normal_balance = 'credit' THEN jl.credit - jl.debit ELSE jl.debit - jl.credit END
              ), 0)::NUMERIC(19,4)::text AS bal
         FROM journal_lines jl
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND a.code = $2 AND jt.is_posted = TRUE`,
      [companyId, code]
    );
    return parseDecimal4(r.rows[0]?.bal || '0');
  });
}

async function getAdvanceIncomeGl4(db: any, companyId: number): Promise<bigint> {
  return db.withCompanyDb(companyId, async (tx: any) => {
    const r = await tx.query(
      `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS bal
         FROM journal_lines jl
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND jt.source_type = 'customer_advance' AND a.account_type = 'Income'`,
      [companyId]
    );
    return parseDecimal4(r.rows[0]?.bal || '0');
  });
}

test('Hardening 1: End-to-end GL 2320 reconciliation, revenue non-duplication, rapid same-ms allocations, and full lifecycle', async () => {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const db = srv.db;
    const today = new Date().toISOString().slice(0, 10);

    const boot = await db.withSystemDb(async (tx: any) => {
      return (
        await tx.query(
          `SELECT u.id, u.username, m.company_id, m.role
             FROM users u
             JOIN company_memberships m ON m.user_id = u.id
            WHERE u.is_active = TRUE`
        )
      ).rows;
    });
    const adminRow = boot.find((u: any) => u.username === 'admin');
    const accountantRow = boot.find((u: any) => u.username === 'accountant');
    const bookkeeperRow = boot.find((u: any) => u.username === 'bookkeeper');
    const companyId = Number(adminRow.company_id);

    const adminActor: ActorContext = { userId: Number(adminRow.id), username: 'admin', role: 'Administrator' };
    const accountantActor: ActorContext = { userId: Number(accountantRow.id), username: 'accountant', role: 'Accountant' };
    const bookkeeperActor: ActorContext = { userId: Number(bookkeeperRow.id), username: 'bookkeeper', role: 'Bookkeeper' };

    const fx = await db.withCompanyDb(companyId, async (tx) => {
      const bank = (await tx.query<{ id: number; code: string }>(
        `SELECT id, code FROM accounts WHERE company_id = $1 AND code = '1010' LIMIT 1`,
        [companyId]
      )).rows[0];
      const income = (await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id ASC LIMIT 1`,
        [companyId]
      )).rows[0];
      const cust = Number((await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, is_active)
         VALUES ($1, 'GL Recon Test School', 'GL Recon Test School', TRUE) RETURNING id`,
        [companyId]
      )).rows[0].id);
      const q1 = Number((await tx.query<{ id: number }>(
        `INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total)
         VALUES ($1, 'QT-RECON-1', $2, 'Recon Source Quote', 'accepted', 50000.0000) RETURNING id`,
        [companyId, cust]
      )).rows[0].id);
      const q2 = Number((await tx.query<{ id: number }>(
        `INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total)
         VALUES ($1, 'QT-RECON-2', $2, 'Recon Dest Quote', 'accepted', 50000.0000) RETURNING id`,
        [companyId, cust]
      )).rows[0].id);
      const inv1 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: cust,
        invoiceDate: today,
        lines: [{ description: 'Inv 1', quantity: 1, rate: '60000.00', incomeAccountId: Number(income.id), taxable: false }],
      });
      const inv2 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: cust,
        invoiceDate: today,
        lines: [{ description: 'Inv 2', quantity: 1, rate: '40000.00', incomeAccountId: Number(income.id), taxable: false }],
      });
      const contractDraft = await createPrintingContract(tx as any, companyId, adminActor, {
        schoolCustomerId: cust,
        title: 'Recon Contract',
        academicYear: '2026',
        startDate: today,
        endDate: today,
        totalPrepaidAmount: '30000.0000',
        totalAssessments: 2,
        depositBankAccountId: Number(bank.id),
        assessments: [
          { assessmentNumber: 1, label: 'Term 1', scheduledDate: today, agreedAmount: '15000.0000' },
          { assessmentNumber: 2, label: 'Term 2', scheduledDate: today, agreedAmount: '15000.0000' },
        ],
      });
      return {
        bankId: Number(bank.id),
        incomeId: Number(income.id),
        cust,
        q1,
        q2,
        inv1Id: Number(inv1.invoice.id),
        inv2Id: Number(inv2.invoice.id),
        contractId: contractDraft.contractId,
      };
    });

    // Opening balances
    const open2320 = await getGlBalance4(db, companyId, '2320');
    const openBank = await getGlBalance4(db, companyId, '1010');
    const openAr = await getGlBalance4(db, companyId, '1100');
    const openIncome = await getGlBalance4(db, companyId, '4000');
    assert.equal(await getAdvanceIncomeGl4(db, companyId), 0n);

    // 1. Standalone receipts (including sub-cent 4-decimal precision values)
    const r1 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.cust,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'RECON-REC-1',
        depositToAccountId: fx.bankId,
        amount: '100000.1234',
      })
    );
    const r2 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.cust,
        sourceType: 'quote',
        sourceId: fx.q1,
        paymentDate: today,
        paymentMethod: 'Mobile Money',
        referenceNumber: 'RECON-REC-2',
        depositToAccountId: fx.bankId,
        amount: '50000.0000',
      })
    );
    const r3 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.cust,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        referenceNumber: 'RECON-REC-3',
        depositToAccountId: fx.bankId,
        amount: '20000.0000',
      })
    );

    const totalReceipts = 1000001234n + 500000000n + 200000000n;
    assert.equal(await getGlBalance4(db, companyId, '2320'), open2320 + totalReceipts);
    assert.equal(await getGlBalance4(db, companyId, '1010'), openBank + totalReceipts);
    assert.equal(await getGlBalance4(db, companyId, '4000'), openIncome, 'Receipts must NOT recognize revenue');
    assert.equal(await getAdvanceIncomeGl4(db, companyId), 0n);

    // 2. Rapid back-to-back partial allocations on SAME advance & SAME invoice WITHOUT idempotencyKey
    //    (verifies our fix removing Date.now() JE idempotency key collision!)
    const p1 = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: r1.advance.id,
        allocations: [{ invoiceId: fx.inv1Id, amount: '10000.0000' }],
        reason: 'Rapid partial 1',
      })
    );
    const p2 = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: r1.advance.id,
        allocations: [{ invoiceId: fx.inv1Id, amount: '10000.0000' }],
        reason: 'Rapid partial 2',
      })
    );
    assert.notEqual(
      p1.allocations[0].journalTxnId,
      p2.allocations[0].journalTxnId,
      'Rapid same-ms allocations MUST produce distinct journal entries'
    );

    // 3. Another partial allocation + full allocation on inv1
    const p3 = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: r1.advance.id,
        allocations: [{ invoiceId: fx.inv1Id, amount: '15000.1234' }],
        reason: 'Partial 3 sub-cent',
      })
    );
    assert.equal(await getGlBalance4(db, companyId, '4000'), openIncome, 'Allocations must NOT duplicate revenue');

    // 4. Reverse p1 (10,000)
    await db.withCompanyDb(companyId, tx =>
      reverseAdvanceAllocation(tx, companyId, adminActor, {
        allocationId: p1.allocations[0].id,
        reason: 'Undo rapid partial 1',
      })
    );

    // 5. Atomic reallocation: reverse p2 (10,000 on inv1) -> allocate 12,000 on inv2
    await db.withCompanyDb(companyId, tx =>
      reallocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: r1.advance.id,
        reverseAllocationId: p2.allocations[0].id,
        allocations: [{ invoiceId: fx.inv2Id, amount: '12000.0000' }],
        reason: 'Move credit to inv2',
      })
    );

    // Net invoice allocations on r1: p3 (15000.1234) + 12000.0000 = 27000.1234
    const netInvAlloc = 150001234n + 120000000n;
    assert.equal(await getGlBalance4(db, companyId, '1100'), openAr - netInvAlloc);
    assert.ok(p3.allocations[0].id > 0);

    // 6. Contract funding (2320 -> 2300: 30,000) and full release via voidPrintingContract (2300 -> 2320: 30,000)
    await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvanceToContract(tx, companyId, adminActor, {
        advanceId: r1.advance.id,
        contractId: fx.contractId,
        amount: '30000.0000',
        purpose: 'funding',
        reason: 'Fund contract from advance',
      })
    );
    await db.withCompanyDb(companyId, tx =>
      voidPrintingContract(tx as any, companyId, adminActor, fx.contractId, {
        reason: 'Release contract retainer back to GL 2320',
      })
    );
    const netContractAlloc = 0n;

    // 7. Transfer inside GL 2320 (r2 quote1 -> quote2: 15,000) — net 2320 unchanged
    const xfer = await db.withCompanyDb(companyId, tx =>
      requestAdvanceTransfer(tx, companyId, bookkeeperActor, {
        advanceId: r2.advance.id,
        sourceDocType: 'quote',
        sourceDocId: fx.q1,
        destDocType: 'quote',
        destDocId: fx.q2,
        amount: '15000.0000',
        reason: 'Same-customer quote transfer',
      })
    );
    await db.withCompanyDb(companyId, tx =>
      decideAdvanceTransfer(tx, companyId, accountantActor, xfer.id, 'approve', 'Approved transfer')
    );

    // 8. Refund (r2: 10,000) — request (bookkeeper), approve & disburse (accountant)
    const rfd = await db.withCompanyDb(companyId, tx =>
      requestAdvanceRefund(tx, companyId, bookkeeperActor, {
        advanceId: r2.advance.id,
        amount: '10000.0000',
        reason: 'Overpayment refund',
      })
    );
    await db.withCompanyDb(companyId, tx =>
      decideAdvanceRefund(tx, companyId, accountantActor, rfd.id, 'approve', 'Approved refund')
    );
    await db.withCompanyDb(companyId, tx =>
      disburseAdvanceRefund(tx, companyId, accountantActor, rfd.id, {
        payoutAccountId: fx.bankId,
        paymentMethod: 'Bank Transfer',
        disbursementDate: today,
        referenceNumber: 'RECON-RFD-001',
      })
    );
    const disbursedRefund = 100000000n;

    // 9. Reverse standalone receipt r3 (20,000)
    await db.withCompanyDb(companyId, tx =>
      reverseCustomerAdvanceReceipt(tx, companyId, adminActor, r3.advance.id, 'Duplicate receipt entry')
    );
    const reversedReceipt = 200000000n;

    // 10. Closing GL 2320 reconciliation proof (exact 4-decimal math)
    const expectedClose2320 = open2320 + totalReceipts - reversedReceipt - netInvAlloc - netContractAlloc - disbursedRefund;
    const actualClose2320 = await getGlBalance4(db, companyId, '2320');
    assert.equal(actualClose2320, expectedClose2320, 'GL 2320 closing balance must match exact lifecycle math');
    assert.equal(
      await getGlBalance4(db, companyId, '1010'),
      openBank + totalReceipts - reversedReceipt - disbursedRefund,
      'Bank 1010 must reflect receipts minus reversed receipt minus disbursed refund'
    );
    assert.equal(await getAdvanceIncomeGl4(db, companyId), 0n, 'Customer advances must never post to Income');

    const recon = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvancesReconciliation(tx, companyId, adminActor)
    );
    assert.equal(recon.liabilityAccount.code, '2320');
    assert.equal(recon.isReconciled, true, `Must reconcile (variance=${recon.variance4})`);
    assert.equal(recon.variance4, '0.0000');
    assert.equal(recon.glParityOk, true);
    assert.equal(recon.allocationParityOk, true);
    assert.equal(recon.contractLiabilityParityOk, true);
    assert.equal(recon.generalLedger.unreclassifiedLegacyBalance4, '0.0000');
  } finally {
    await srv.close();
  }
});

test('Hardening 2: Concurrency stress, deadlock-free lock ordering, idempotency replay & atomic rollback', async () => {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const db = srv.db;
    const today = new Date().toISOString().slice(0, 10);

    const boot = await db.withSystemDb(async (tx: any) => (
      await tx.query(
        `SELECT u.id, u.username, m.company_id FROM users u JOIN company_memberships m ON m.user_id = u.id WHERE u.is_active = TRUE`
      )
    ).rows);
    const adminRow = boot.find((u: any) => u.username === 'admin');
    const accountantRow = boot.find((u: any) => u.username === 'accountant');
    const bookkeeperRow = boot.find((u: any) => u.username === 'bookkeeper');
    const companyId = Number(adminRow.company_id);
    const adminActor: ActorContext = { userId: Number(adminRow.id), username: 'admin', role: 'Administrator' };
    const accountantActor: ActorContext = { userId: Number(accountantRow.id), username: 'accountant', role: 'Accountant' };
    const bookkeeperActor: ActorContext = { userId: Number(bookkeeperRow.id), username: 'bookkeeper', role: 'Bookkeeper' };

    const fx = await db.withCompanyDb(companyId, async tx => {
      const bankId = Number((await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND code = '1010' LIMIT 1`, [companyId]
      )).rows[0].id);
      const incId = Number((await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id ASC LIMIT 1`, [companyId]
      )).rows[0].id);
      const custA = Number((await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, is_active) VALUES ($1, 'Stress Client A', 'Stress Client A', TRUE) RETURNING id`, [companyId]
      )).rows[0].id);
      const custB = Number((await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, is_active) VALUES ($1, 'Stress Client B', 'Stress Client B', TRUE) RETURNING id`, [companyId]
      )).rows[0].id);
      const makeInv = (custId: number, amt: string, desc: string) =>
        createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
          customerId: custId, invoiceDate: today,
          lines: [{ description: desc, quantity: 1, rate: amt, incomeAccountId: incId, taxable: false }],
        });
      const inv1 = await makeInv(custA, '100000.00', 'Stress Inv 1');
      const inv2 = await makeInv(custA, '100000.00', 'Stress Inv 2');
      const inv3 = await makeInv(custA, '100000.00', 'Stress Inv 3');
      const invB = await makeInv(custB, '50000.00', 'Stress Inv B');
      return {
        bankId, custA, custB,
        inv1Id: Number(inv1.invoice.id),
        inv2Id: Number(inv2.invoice.id),
        inv3Id: Number(inv3.invoice.id),
        invBId: Number(invB.invoice.id),
      };
    });

    // 1. Receipt idempotency: same key -> replay (1 row, 1 JE, 1 bank txn); different payload -> 409
    const recKey = 'hardening-rec-idem-001';
    const rec1 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custA, sourceType: 'unallocated', paymentDate: today,
        paymentMethod: 'Bank Transfer', referenceNumber: 'STRESS-REC-1',
        depositToAccountId: fx.bankId, amount: '100000.00', idempotencyKey: recKey,
      })
    );
    const rec1Retry = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custA, sourceType: 'unallocated', paymentDate: today,
        paymentMethod: 'Bank Transfer', referenceNumber: 'STRESS-REC-1',
        depositToAccountId: fx.bankId, amount: '100000.00', idempotencyKey: recKey,
      })
    );
    assert.equal(rec1Retry.idempotentReplay, true);
    assert.equal(rec1Retry.advance.id, rec1.advance.id);

    await assert.rejects(
      () => db.withCompanyDb(companyId, tx =>
        createCustomerAdvanceReceipt(tx, companyId, adminActor, {
          customerId: fx.custA, sourceType: 'unallocated', paymentDate: today,
          paymentMethod: 'Bank Transfer', referenceNumber: 'STRESS-REC-1',
          depositToAccountId: fx.bankId, amount: '99999.00', idempotencyKey: recKey,
        })
      ),
      (err: any) => err instanceof AccountingError && err.code === 'IDEMPOTENCY_CONFLICT'
    );

    // 2. Simultaneous allocations against the SAME advance (100k available, 5 x 40k -> strictly 2 succeed, 3 reject!)
    const concurrentAllocs = await Promise.allSettled(
      [1, 2, 3, 4, 5].map(idx =>
        db.withCompanyDb(companyId, tx =>
          allocateCustomerAdvance(tx, companyId, adminActor, {
            advanceId: rec1.advance.id,
            allocations: [{ invoiceId: fx.inv1Id, amount: '40000.00' }],
            reason: `Concurrent stress attempt ${idx}`,
          })
        )
      )
    );
    const fulfilled = concurrentAllocs.filter(r => r.status === 'fulfilled');
    const rejected = concurrentAllocs.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(fulfilled.length, 2, 'Strictly 2 of 5 concurrent 40k allocations on 100k advance must succeed');
    assert.equal(rejected.length, 3, 'Strictly 3 of 5 must be rejected to prevent over-allocation');
    assert.ok(rejected.every(r => r.reason instanceof AccountingError && r.reason.code === 'ALLOCATION_EXCEEDS_ADVANCE'));

    const postStressAdv = await db.withCompanyDb(companyId, async tx =>
      (await tx.query<any>(`SELECT allocated_amount::text, refunded_amount::text, amount::text FROM customer_advances WHERE id = $1`, [rec1.advance.id])).rows[0]
    );
    assert.equal(postStressAdv.allocated_amount, '80000.0000');
    assert.ok(parseDecimal4(postStressAdv.amount) - parseDecimal4(postStressAdv.allocated_amount) - parseDecimal4(postStressAdv.refunded_amount) >= 0n);

    // 3. Opposite-order multi-invoice allocations (deadlock-free sorted pre-locking)
    const rec2 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custA, sourceType: 'unallocated', paymentDate: today,
        paymentMethod: 'Bank Transfer', referenceNumber: 'STRESS-REC-2',
        depositToAccountId: fx.bankId, amount: '60000.00',
      })
    );
    const rec3 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custA, sourceType: 'unallocated', paymentDate: today,
        paymentMethod: 'Bank Transfer', referenceNumber: 'STRESS-REC-3',
        depositToAccountId: fx.bankId, amount: '60000.00',
      })
    );
    const oppRes = await Promise.allSettled([
      db.withCompanyDb(companyId, tx =>
        allocateCustomerAdvance(tx, companyId, adminActor, {
          advanceId: rec2.advance.id,
          allocations: [{ invoiceId: fx.inv3Id, amount: '10000.00' }, { invoiceId: fx.inv2Id, amount: '10000.00' }],
        })
      ),
      db.withCompanyDb(companyId, tx =>
        allocateCustomerAdvance(tx, companyId, adminActor, {
          advanceId: rec3.advance.id,
          allocations: [{ invoiceId: fx.inv2Id, amount: '10000.00' }, { invoiceId: fx.inv3Id, amount: '10000.00' }],
        })
      ),
    ]);
    assert.equal(oppRes.filter(r => r.status === 'fulfilled').length, 2, 'Opposite-order multi-invoice allocations must both succeed without deadlock');

    // 4. Allocation retry idempotency
    const allocIdemKey = 'hardening-alloc-idem-001';
    const al1 = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: rec2.advance.id,
        allocations: [{ invoiceId: fx.inv2Id, amount: '5000.00' }],
        idempotencyKey: allocIdemKey,
      })
    );
    const al1Retry = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: rec2.advance.id,
        allocations: [{ invoiceId: fx.inv2Id, amount: '5000.00' }],
        idempotencyKey: allocIdemKey,
      })
    );
    assert.equal(al1Retry.idempotentReplay, true);
    assert.equal(al1Retry.allocations[0].id, al1.allocations[0].id);

    // 5. Reallocation retry idempotency (MUST NOT duplicate 'reallocation' audit event!)
    const reallocKey = 'hardening-realloc-idem-001';
    await db.withCompanyDb(companyId, tx =>
      reallocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: rec2.advance.id,
        reverseAllocationId: al1.allocations[0].id,
        allocations: [{ invoiceId: fx.inv3Id, amount: '5000.00' }],
        reason: 'Idempotent realloc test',
        idempotencyKey: reallocKey,
      })
    );
    const reallocRetry = await db.withCompanyDb(companyId, tx =>
      reallocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: rec2.advance.id,
        reverseAllocationId: al1.allocations[0].id,
        allocations: [{ invoiceId: fx.inv3Id, amount: '5000.00' }],
        reason: 'Idempotent realloc test',
        idempotencyKey: reallocKey,
      })
    );
    assert.equal((reallocRetry as any).idempotentReplay, true);
    const reallocEvents = await db.withCompanyDb(companyId, tx => listAdvanceAuditEvents(tx, companyId, rec2.advance.id));
    assert.equal(
      reallocEvents.filter(e => e.eventType === 'reallocation').length,
      1,
      'Replayed reallocation MUST NOT create a duplicate reallocation audit event'
    );

    // 6. Atomic rollback: reallocation where target invoice belongs to another customer MUST roll back reversal too!
    const targetToKeep = (fulfilled[0] as PromiseFulfilledResult<any>).value.allocations[0].id;
    const beforeRollbackAllocCount = await db.withCompanyDb(companyId, async tx =>
      Number((await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM customer_advance_allocations WHERE company_id = $1 AND advance_id = $2`, [companyId, rec1.advance.id])).rows[0].c)
    );
    await assert.rejects(
      () => db.withCompanyDb(companyId, tx =>
        reallocateCustomerAdvance(tx, companyId, adminActor, {
          advanceId: rec1.advance.id,
          reverseAllocationId: targetToKeep,
          allocations: [{ invoiceId: fx.invBId, amount: '40000.00' }],
          reason: 'Should roll back completely',
        })
      ),
      /customer|ownership|mismatch/i
    );
    const afterRollbackAllocCount = await db.withCompanyDb(companyId, async tx =>
      Number((await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM customer_advance_allocations WHERE company_id = $1 AND advance_id = $2`, [companyId, rec1.advance.id])).rows[0].c)
    );
    assert.equal(afterRollbackAllocCount, beforeRollbackAllocCount, 'Failed reallocation must atomically roll back the reversal');

    // 7. Refund request idempotency + concurrent disbursement protection
    const rfdKey = 'hardening-rfd-idem-001';
    const rfd1 = await db.withCompanyDb(companyId, tx =>
      requestAdvanceRefund(tx, companyId, bookkeeperActor, {
        advanceId: rec1.advance.id, amount: '15000.00', reason: 'Idempotent refund request', idempotencyKey: rfdKey,
      })
    );
    const rfd1Retry = await db.withCompanyDb(companyId, tx =>
      requestAdvanceRefund(tx, companyId, bookkeeperActor, {
        advanceId: rec1.advance.id, amount: '15000.00', reason: 'Idempotent refund request', idempotencyKey: rfdKey,
      })
    );
    assert.equal((rfd1Retry as any).idempotentReplay, true);
    assert.equal(rfd1Retry.id, rfd1.id);

    await db.withCompanyDb(companyId, tx =>
      decideAdvanceRefund(tx, companyId, accountantActor, rfd1.id, 'approve', 'Approved')
    );
    const concDisb = await Promise.allSettled([
      db.withCompanyDb(companyId, tx =>
        disburseAdvanceRefund(tx, companyId, accountantActor, rfd1.id, {
          payoutAccountId: fx.bankId, paymentMethod: 'Bank Transfer', disbursementDate: today, referenceNumber: 'STRESS-DISB-1',
        })
      ),
      db.withCompanyDb(companyId, tx =>
        disburseAdvanceRefund(tx, companyId, adminActor, rfd1.id, {
          payoutAccountId: fx.bankId, paymentMethod: 'Bank Transfer', disbursementDate: today, referenceNumber: 'STRESS-DISB-2',
        })
      ),
    ]);
    assert.equal(concDisb.filter(r => r.status === 'fulfilled').length, 1);

    // Final GL 2320 reconciliation
    const recon = await db.withCompanyDb(companyId, tx => getCustomerAdvancesReconciliation(tx, companyId, adminActor));
    assert.equal(recon.isReconciled, true);
    assert.equal(recon.variance4, '0.0000');
  } finally {
    await srv.close();
  }
});

test('Hardening 3: Immutability triggers, SoD, rejection audit trail, all 10 reports precision/filters/CSV, and RBAC', async () => {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const db = srv.db;
    const boot = await db.withSystemDb(async (tx: any) => (
      await tx.query(
        `SELECT u.id, u.username, m.company_id FROM users u JOIN company_memberships m ON m.user_id = u.id WHERE u.is_active = TRUE`
      )
    ).rows);
    const adminRow = boot.find((u: any) => u.username === 'admin');
    const accountantRow = boot.find((u: any) => u.username === 'accountant');
    const bookkeeperRow = boot.find((u: any) => u.username === 'bookkeeper');
    const companyId = Number(adminRow.company_id);
    const adminActor: ActorContext = { userId: Number(adminRow.id), username: 'admin', role: 'Administrator' };
    const accountantActor: ActorContext = { userId: Number(accountantRow.id), username: 'accountant', role: 'Accountant' };
    const bookkeeperActor: ActorContext = { userId: Number(bookkeeperRow.id), username: 'bookkeeper', role: 'Bookkeeper' };

    const fx = await db.withCompanyDb(companyId, async tx => {
      const bankId = Number((await tx.query<{ id: number }>(`SELECT id FROM accounts WHERE company_id = $1 AND code = '1010' LIMIT 1`, [companyId])).rows[0].id);
      const incId = Number((await tx.query<{ id: number }>(`SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id ASC LIMIT 1`, [companyId])).rows[0].id);
      const cust1 = Number((await tx.query<{ id: number }>(`INSERT INTO customers (company_id, name, company_name, is_active) VALUES ($1, 'Report Precision Co', 'Report Precision Co', TRUE) RETURNING id`, [companyId])).rows[0].id);
      const cust2 = Number((await tx.query<{ id: number }>(`INSERT INTO customers (company_id, name, company_name, is_active) VALUES ($1, 'Report Filter Other', 'Report Filter Other', TRUE) RETURNING id`, [companyId])).rows[0].id);
      const q1 = Number((await tx.query<{ id: number }>(`INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total) VALUES ($1, 'QT-RPT-1', $2, 'Q1', 'accepted', 100) RETURNING id`, [companyId, cust1])).rows[0].id);
      const q2 = Number((await tx.query<{ id: number }>(`INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total) VALUES ($1, 'QT-RPT-2', $2, 'Q2', 'accepted', 100) RETURNING id`, [companyId, cust1])).rows[0].id);
      const inv1 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: cust1, invoiceDate: '2026-06-15',
        lines: [{ description: 'Subcent Inv 1', quantity: 1, rate: '100.00', incomeAccountId: incId, taxable: false }],
      });
      const inv2 = await createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: cust1, invoiceDate: '2026-06-15',
        lines: [{ description: 'Subcent Inv 2', quantity: 1, rate: '100.00', incomeAccountId: incId, taxable: false }],
      });
      return { bankId, cust1, cust2, q1, q2, inv1Id: Number(inv1.invoice.id), inv2Id: Number(inv2.invoice.id) };
    });

    // Sub-cent 4-decimal advances across different dates (for ageing & date boundaries)
    const oldAdv = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.cust1, sourceType: 'quote', sourceId: fx.q1, paymentDate: '2026-01-10',
        paymentMethod: 'Cash', referenceNumber: 'RPT-OLD-1', depositToAccountId: fx.bankId, amount: '100.1234',
      })
    );
    const midAdv = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.cust1, sourceType: 'unallocated', paymentDate: '2026-06-10',
        paymentMethod: 'Bank Transfer', referenceNumber: 'RPT-MID-2', depositToAccountId: fx.bankId, amount: '20.1234',
      })
    );
    const fullAdv = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.cust2, sourceType: 'unallocated', paymentDate: '2026-06-12',
        paymentMethod: 'Mobile Money', referenceNumber: 'RPT-FULL-3', depositToAccountId: fx.bankId, amount: '50.0000',
      })
    );
    const cust2Inv = await db.withCompanyDb(companyId, async tx => {
      const incId = Number((await tx.query<{ id: number }>(`SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id ASC LIMIT 1`, [companyId])).rows[0].id);
      return createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: fx.cust2, invoiceDate: '2026-06-12',
        lines: [{ description: 'Cust2 Full', quantity: 1, rate: '50.00', incomeAccountId: incId, taxable: false }],
      });
    });

    // Sub-cent allocations: 10.1234 on inv1 + 10.1234 on inv2 = 20.2468 (rounds to 20.25, NOT 20.24!)
    const alSub1 = await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: oldAdv.advance.id,
        allocations: [{ invoiceId: fx.inv1Id, amount: '10.1234' }, { invoiceId: fx.inv2Id, amount: '10.1234' }],
      })
    );
    await db.withCompanyDb(companyId, tx =>
      allocateCustomerAdvance(tx, companyId, adminActor, {
        advanceId: fullAdv.advance.id,
        allocations: [{ invoiceId: Number(cust2Inv.invoice.id), amount: '50.0000' }],
      })
    );

    // Reject a transfer & refund (verify SoD + rejection audit events)
    const xfer = await db.withCompanyDb(companyId, tx =>
      requestAdvanceTransfer(tx, companyId, bookkeeperActor, {
        advanceId: oldAdv.advance.id, sourceDocType: 'quote', sourceDocId: fx.q1,
        destDocType: 'quote', destDocId: fx.q2, amount: '10.0000', reason: 'Test transfer reject',
      })
    );
    await assert.rejects(
      () => db.withCompanyDb(companyId, tx => decideAdvanceTransfer(tx, companyId, bookkeeperActor, xfer.id, 'approve', 'self')),
      (err: any) => err instanceof AccountingError && err.code === 'SELF_APPROVAL_PROHIBITED'
    );
    await db.withCompanyDb(companyId, tx => decideAdvanceTransfer(tx, companyId, accountantActor, xfer.id, 'reject', 'Denied'));

    const rfd = await db.withCompanyDb(companyId, tx =>
      requestAdvanceRefund(tx, companyId, bookkeeperActor, {
        advanceId: oldAdv.advance.id, amount: '10.0000', reason: 'Test refund reject',
      })
    );
    await assert.rejects(
      () => db.withCompanyDb(companyId, tx => decideAdvanceRefund(tx, companyId, bookkeeperActor, rfd.id, 'approve', 'self')),
      (err: any) => err instanceof AccountingError && err.code === 'SELF_APPROVAL_PROHIBITED'
    );
    await db.withCompanyDb(companyId, tx => decideAdvanceRefund(tx, companyId, accountantActor, rfd.id, 'reject', 'Denied'));

    // DB-level immutability trigger assertions
    const auditEvents = await db.withCompanyDb(companyId, tx => listAdvanceAuditEvents(tx, companyId, oldAdv.advance.id));
    const eventTypes = auditEvents.map(e => e.eventType);
    assert.ok(eventTypes.includes('receipt_posted'));
    assert.ok(eventTypes.includes('partial_allocation'));
    assert.ok(eventTypes.includes('transfer_requested'));
    assert.ok(eventTypes.includes('transfer_rejected'));
    assert.ok(eventTypes.includes('refund_requested'));
    assert.ok(eventTypes.includes('refund_rejected'));

    await assert.rejects(() => db.withCompanyDb(companyId, tx => tx.query(`UPDATE customer_advance_audit_events SET reason = 'hack' WHERE id = $1`, [auditEvents[0].id])), /APPEND_ONLY_RECORD/);
    await assert.rejects(() => db.withCompanyDb(companyId, tx => tx.query(`DELETE FROM customer_advance_audit_events WHERE id = $1`, [auditEvents[0].id])), /APPEND_ONLY_RECORD/);
    await assert.rejects(() => db.withCompanyDb(companyId, tx => tx.query(`UPDATE customer_advances SET amount = 1 WHERE id = $1`, [oldAdv.advance.id])), /CUSTOMER_ADVANCE_IMMUTABLE/);
    await assert.rejects(() => db.withCompanyDb(companyId, tx => tx.query(`DELETE FROM customer_advances WHERE id = $1`, [oldAdv.advance.id])), /CUSTOMER_ADVANCE_IMMUTABLE/);
    await assert.rejects(() => db.withCompanyDb(companyId, tx => tx.query(`UPDATE customer_advance_allocations SET amount = 1 WHERE id = $1`, [alSub1.allocations[0].id])), /APPEND_ONLY_RECORD/);
    await assert.rejects(() => db.withCompanyDb(companyId, tx => tx.query(`DELETE FROM customer_advance_allocations WHERE id = $1`, [alSub1.allocations[0].id])), /APPEND_ONLY_RECORD/);
    await assert.rejects(() => db.withCompanyDb(companyId, tx => tx.query(`DELETE FROM customer_advance_refunds WHERE id = $1`, [rfd.id])), /REFUND_IMMUTABLE/);

    // Verify all 10 reports against raw DB totals + sub-cent precision + filters
    await db.withCompanyDb(companyId, async tx => {
      const repInv: any = await getCustomerAdvanceReport(tx, companyId, adminActor, 'invoice_reconciliation', { customerId: fx.cust1 });
      assert.equal(repInv.summary.netAllocatedToInvoices, 20.25, '10.1234 + 10.1234 must sum in exact bigint to 20.2468 -> 20.25, NOT 20.24');

      const repHist: any = await getCustomerAdvanceReport(tx, companyId, adminActor, 'allocation_history', { customerId: fx.cust1 });
      assert.equal(repHist.summary.grossAllocated, 20.25, 'allocation_history must preserve 4-decimal precision');

      const repAge: any = await getCustomerAdvanceReport(tx, companyId, adminActor, 'ageing', { customerId: fx.cust1, endDate: '2026-06-30' });
      assert.equal(repAge.summary.bucket0To30, 20.12, 'midAdv (2026-06-10) in 0-30 bucket');
      assert.equal(repAge.summary.bucket91Plus, 79.88, 'oldAdv (2026-01-10, rem 79.8766) in 91+ bucket');
      assert.equal(repAge.summary.totalAvailable, 100, '79.8766 + 20.1234 = 100.0000 exact');

      const repDate = await getCustomerAdvanceReport(tx, companyId, adminActor, 'register', { startDate: '2026-06-01', endDate: '2026-06-11' });
      assert.deepEqual(repDate.rows.map((r: any) => r.id), [midAdv.advance.id], 'Inclusive date bounds filter strictly');

      const repMethod = await getCustomerAdvanceReport(tx, companyId, adminActor, 'register', { customerId: fx.cust1, paymentMethod: 'Cash' });
      assert.deepEqual(repMethod.rows.map((r: any) => r.id), [oldAdv.advance.id]);

      const repFull = await getCustomerAdvanceReport(tx, companyId, adminActor, 'fully_allocated', { customerId: fx.cust2 });
      assert.deepEqual(repFull.rows.map((r: any) => r.id), [fullAdv.advance.id]);

      const repPart = await getCustomerAdvanceReport(tx, companyId, adminActor, 'partially_allocated', { customerId: fx.cust1 });
      assert.deepEqual(repPart.rows.map((r: any) => r.id), [oldAdv.advance.id]);

      const repAvail = await getCustomerAdvanceReport(tx, companyId, adminActor, 'available', { customerId: fx.cust1 });
      assert.equal(repAvail.rows.length, 2);

      const repCust: any = await getCustomerAdvanceReport(tx, companyId, adminActor, 'customer_balances');
      const c1Row: any = repCust.rows.find((r: any) => r.customerId === fx.cust1);
      assert.ok(c1Row);
      assert.equal(c1Row.availableBalance, 100);
      assert.equal(c1Row.totalReceived, 120.25);

      const repLiab = await getCustomerAdvanceReport(tx, companyId, adminActor, 'liability_summary');
      const recon = await getCustomerAdvancesReconciliation(tx, companyId, adminActor);
      assert.equal(repLiab.summary.totalAvailable, recon.subledger.netSubledgerLiability);

      const repRfd = await getCustomerAdvanceReport(tx, companyId, adminActor, 'refunds', { customerId: fx.cust1, status: 'rejected' });
      assert.equal(repRfd.rows.length, 1);

      // Verify CSV generation safety (formula neutralization)
      const csv = buildSafeCsv(['Advance', 'Customer', 'Amount'], [[oldAdv.advance.advanceNumber, '=CMD|"/C calc"!A0', oldAdv.advance.amount]]);
      assert.ok(csv.includes(`"'=CMD|""/C calc""!A0"`), 'CSV must neutralize formula injection');
      assert.ok(csv.includes(`"100.12"`));

      // Verify all 10 report types return reconciled status
      const allReports: AdvanceReportType[] = [
        'register', 'available', 'partially_allocated', 'fully_allocated',
        'allocation_history', 'refunds', 'liability_summary', 'ageing',
        'customer_balances', 'invoice_reconciliation',
      ];
      for (const rt of allReports) {
        const rep = await getCustomerAdvanceReport(tx, companyId, adminActor, rt);
        assert.equal(rep.reconciliation?.isReconciled, true, `Report ${rt} must reconcile to GL 2320`);
      }
      assert.equal(formatDecimal4(parseDecimal4('10.1234') + parseDecimal4('10.1234')), '20.2468');
      assert.equal(toMoneyNumber(202468n), 20.25);
    });

    // HTTP permission checks on reports
    const prod = await loginAs(srv.baseUrl, 'production');
    assert.equal((await prod.client.request('GET', '/api/customer-advances/reports/register')).status, 403);
    const acc = await loginAs(srv.baseUrl, 'accountant');
    assert.equal((await acc.client.request('GET', '/api/customer-advances/reports/ageing')).status, 200);
  } finally {
    await srv.close();
  }
});
