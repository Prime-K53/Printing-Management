import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ActorContext, AccountingError } from '../../src/server/services/accountingEngine.ts';
import {
  allocateCustomerAdvance,
  allocateCustomerAdvanceToContract,
  createCustomerAdvanceReceipt,
  decideAdvanceRefund,
  disburseAdvanceRefund,
  getContractAdvanceFundingSummary,
  getCustomerAdvancesReconciliation,
  getEligibleAdvancesForContract,
  requestAdvanceRefund,
  requestAdvanceTransfer,
  reverseAdvanceAllocationsForInvoiceVoid,
  reverseCustomerAdvanceReceipt,
} from '../../src/server/services/customerAdvanceService.ts';
import {
  activatePrintingContract,
  cancelPrintingContract,
  completeContractAssessment,
  createPrintingContract,
  fundContractFromWallet,
  getContractReconciliation,
  linkContractDepositInvoice,
  linkMilestoneInvoice,
  recordContractAcceptance,
  recordContractSignature,
  topUpContract,
  updateContractAssessment,
  voidPrintingContract,
} from '../../src/server/services/printingRecordsService.ts';

async function setupMigratedDb() {
  const db = new PGlite();
  const migDir = path.resolve(process.cwd(), 'db/migrations');
  const upFiles = fs
    .readdirSync(migDir)
    .filter(f => f.endsWith('.up.sql'))
    .sort();
  for (const file of upFiles) {
    const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
    await db.exec(sql);
  }
  await db.exec(`SET app.bypass_rls = 'on';`);

  const compId = Number(
    (
      await db.query<{ id: number }>(
        `INSERT INTO companies (slug, name, legal_name, currency_symbol, base_currency, is_active)
         VALUES ('adv-ctr-test', 'Prime Printing Integration Test', 'Prime Printing Integration Test Ltd', 'MK', 'MWK', TRUE)
         RETURNING id`
      )
    ).rows[0].id
  );

  const makerId = Number(
    (
      await db.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, display_name, is_active)
         VALUES ('maker_admin', 'maker@test.local', 'hash', 'Maker Admin', TRUE)
         RETURNING id`
      )
    ).rows[0].id
  );
  const checkerId = Number(
    (
      await db.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, display_name, is_active)
         VALUES ('checker_admin', 'checker@test.local', 'hash', 'Checker Admin', TRUE)
         RETURNING id`
      )
    ).rows[0].id
  );
  await db.query(
    `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
     VALUES ($1, $2, 'Administrator', TRUE, TRUE), ($1, $3, 'Administrator', TRUE, TRUE)`,
    [compId, makerId, checkerId]
  );

  const insertAcct = async (
    code: string,
    name: string,
    type: string,
    detail: string,
    normal: 'debit' | 'credit',
    bankKind: string | null = null
  ) =>
    Number(
      (
        await db.query<{ id: number }>(
          `INSERT INTO accounts (company_id, code, name, account_type, detail_type, bank_kind, normal_balance, is_system, is_active, balance)
           VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, TRUE, 0.0000)
           RETURNING id`,
          [compId, code, name, type, detail, bankKind, normal]
        )
      ).rows[0].id
    );

  const bankId = await insertAcct('1010', 'Operating Checking', 'Bank', 'bank', 'debit', 'bank');
  await insertAcct('1100', 'Accounts Receivable', 'AccountsReceivable', 'accounts_receivable', 'debit');
  await insertAcct('2300', 'Unearned Contract Retainers', 'OtherCurrentLiability', 'other_current_liability', 'credit');
  await insertAcct('2310', 'Customer Wallet Funds', 'OtherCurrentLiability', 'other_current_liability', 'credit');
  await insertAcct('2320', 'Customer Advances Liability', 'OtherCurrentLiability', 'other_current_liability', 'credit');
  await insertAcct('4000', 'Printing Revenue', 'Income', 'income', 'credit');
  await insertAcct('4900', 'Other Income / Forfeiture', 'Income', 'other_income', 'credit');

  const schoolAId = Number(
    (
      await db.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, account_role, is_active)
         VALUES ($1, 'School Alpha', 'School Alpha', 'standalone', TRUE)
         RETURNING id`,
        [compId]
      )
    ).rows[0].id
  );
  const schoolBId = Number(
    (
      await db.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, account_role, is_active)
         VALUES ($1, 'School Beta', 'School Beta', 'standalone', TRUE)
         RETURNING id`,
        [compId]
      )
    ).rows[0].id
  );

  const maker: ActorContext = {
    userId: makerId,
    username: 'maker_admin',
    role: 'Administrator',
  };
  const checker: ActorContext = {
    userId: checkerId,
    username: 'checker_admin',
    role: 'Administrator',
  };

  return { db, compId, bankId, schoolAId, schoolBId, maker, checker };
}

test('Customer Advances <-> Printing Contracts full lifecycle, guards, maker-checker refund, and GL reconciliation', async () => {
  const { db, compId, bankId, schoolAId, schoolBId, maker, checker } = await setupMigratedDb();
  const today = new Date().toISOString().slice(0, 10);

  try {
    await db.transaction(async tx => {
      // 1. Receive verified Customer Advance for School Alpha (150,000) -> GL 2320
      const adv = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolAId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'RCPT-INT-001',
        depositToAccountId: bankId,
        amount: '150000.0000',
        memo: 'Annual exam retainer advance',
      });
      assert.equal(adv.advance.amount, 150000);

      // 2. Receive another advance for School Beta (must NOT fund School Alpha contract)
      const advBeta = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolBId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        depositToAccountId: bankId,
        amount: '50000.0000',
      });

      // 3. Create draft Printing Contract for School Alpha (100,000, 2 milestones)
      const ctr = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        title: '2026 Exam Printing Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 100000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'Mid Term', scheduledDate: today, agreedAmount: 40000 },
          { assessmentNumber: 2, label: 'End Term', scheduledDate: '2027-11-01', agreedAmount: 60000 },
        ],
      });
      assert.equal(ctr.fundingSource, 'customer_advance');
      assert.equal(ctr.status, 'draft');

      // Guard: funding without advanceId must fail on customer_advance contracts
      await assert.rejects(
        () => fundContractFromWallet(tx as any, compId, maker, ctr.contractId, { idempotencyKey: 'no-adv-key' }),
        (err: any) => err instanceof AccountingError && err.code === 'ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING'
      );

      // Guard: wrong customer advance must fail
      await assert.rejects(
        () =>
          fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
            advanceId: advBeta.advance.id,
            amount: '10000.0000',
            idempotencyKey: 'wrong-cust-key',
          }),
        (err: any) => err instanceof AccountingError
      );

      // Guard: over-allocating beyond contract shortfall must fail
      await assert.rejects(
        () =>
          fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
            advanceId: adv.advance.id,
            amount: '120000.0000',
            idempotencyKey: 'over-alloc-key',
          }),
        (err: any) => err instanceof AccountingError
      );

      // 4. Partial funding (40,000) with idempotency replay
      const f1 = await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv.advance.id,
        amount: '40000.0000',
        idempotencyKey: 'fund-part-1',
      });
      assert.equal(Number(f1.amount), 40000);
      assert.equal(Number(f1.remainingContractShortfall), 60000);
      assert.equal(f1.idempotentReplay, false);

      const f1Replay = await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv.advance.id,
        amount: '40000.0000',
        idempotencyKey: 'fund-part-1',
      });
      assert.equal(f1Replay.idempotentReplay, true);
      assert.equal(f1Replay.allocationId, f1.allocationId);

      // 5. Complete remaining funding (60,000)
      const f2 = await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv.advance.id,
        amount: '60000.0000',
        idempotencyKey: 'fund-part-2',
      });
      assert.equal(Number(f2.remainingContractShortfall), 0);

      // 6. Verify customer acceptance, activation approval & activate
      await recordContractAcceptance(tx as any, compId, maker, ctr.contractId, {
        method: 'drawn',
        signerName: 'Principal Alpha',
        documentVersion: '1.0',
      });
      await tx.query(
        `INSERT INTO approval_requests (
           company_id, action_type, entity_type, entity_id, amount, requested_by,
           decided_by, decided_at, status, payload_json, business_date, payload_hash
         ) VALUES (
           $1, 'contract_activation', 'printing_contract', $2, 100000, $3,
           $4, NOW(), 'approved', '{}'::jsonb, $5::DATE, 'test-hash'
         )`,
        [compId, ctr.contractId, maker.userId, checker.userId, today]
      );
      const activated = await activatePrintingContract(tx as any, compId, maker, ctr.contractId);
      assert.equal(activated.status, 'active');

      // 7. Top up from remaining Customer Advance (20,000) — schedule untouched
      const topUp = await topUpContract(tx as any, compId, maker, ctr.contractId, {
        amount: '20000.0000',
        advanceId: adv.advance.id,
        notes: 'Extra print buffer',
        idempotencyKey: 'topup-ctr-1',
      });
      assert.equal(Number(topUp.amount), 20000);

      const summaryAfterTopUp = await getContractAdvanceFundingSummary(tx as any, compId, ctr.contractId);
      assert.equal(summaryAfterTopUp.netAllocated, 120000);
      assert.equal(summaryAfterTopUp.topUpAmount, 20000);
      assert.equal(summaryAfterTopUp.remainingUnearnedLiability, 120000);

      // 8. Cancel contract with refund release + pending_approval refund request
      const cancelled = await cancelPrintingContract(tx as any, compId, maker, ctr.contractId, {
        reason: 'School rescheduled exams',
        settlementMode: 'refund',
        createRefundRequest: true,
      });
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.releasedToAdvanceAmount, 120000);
      assert.ok(Array.isArray(cancelled.createdRefundRequests) && cancelled.createdRefundRequests.length > 0);

      // Verify maker cannot approve own refund request (SoD)
      const refundReqId = cancelled.createdRefundRequests[0].id;
      await assert.rejects(
        () => decideAdvanceRefund(tx as any, compId, maker, refundReqId, 'approve', 'self approve'),
        (err: any) => err instanceof AccountingError
      );

      // Checker approves & disburses
      await decideAdvanceRefund(tx as any, compId, checker, refundReqId, 'approve', 'Approved by checker');
      await disburseAdvanceRefund(tx as any, compId, checker, refundReqId, {
        payoutAccountId: bankId,
        paymentMethod: 'Bank Transfer',
        disbursementDate: today,
        referenceNumber: 'PAYOUT-REF-1',
      });

      // 9. Void flow on a second funded contract releases without bank reversal or forfeiture
      const ctr2 = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolBId,
        title: 'Duplicate Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 25000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'T1', scheduledDate: today, agreedAmount: 10000 },
          { assessmentNumber: 2, label: 'T2', scheduledDate: '2027-10-01', agreedAmount: 15000 },
        ],
      });
      await allocateCustomerAdvanceToContract(tx as any, compId, maker, {
        advanceId: advBeta.advance.id,
        printingContractId: ctr2.contractId,
        amount: '25000.0000',
        purpose: 'contract_funding',
        idempotencyKey: 'ctr2-fund',
      });
      const voided = await voidPrintingContract(tx as any, compId, maker, ctr2.contractId, {
        reason: 'Raised in error',
      });
      assert.equal(voided.status, 'voided');
      assert.equal(voided.releasedToAdvanceAmount, 25000);
      assert.equal(voided.forfeitedAmount, 0);

      // Verify School Beta advance has full 50,000 available again
      const eligBeta = await getEligibleAdvancesForContract(tx as any, compId, ctr2.contractId);
      assert.equal(eligBeta[0].refundableBalance, 50000);

      // Guard: reversed advance cannot fund a contract
      const advRev = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolBId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        depositToAccountId: bankId,
        amount: '5000.0000',
      });
      await reverseCustomerAdvanceReceipt(tx as any, compId, maker, advRev.advance.id, 'Entered in error');
      await assert.rejects(
        () =>
          allocateCustomerAdvanceToContract(tx as any, compId, maker, {
            advanceId: advRev.advance.id,
            printingContractId: ctr2.contractId,
            amount: '1000.0000',
            idempotencyKey: 'fund-with-rev',
          }),
        (err: any) => err instanceof AccountingError
      );

      // Guard: pending refund reserves balance so it cannot be allocated to a contract
      const ctr3 = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolBId,
        title: 'Reservation Test Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 40000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'T1', scheduledDate: today, agreedAmount: 20000 },
          { assessmentNumber: 2, label: 'T2', scheduledDate: '2027-10-01', agreedAmount: 20000 },
        ],
      });
      await requestAdvanceRefund(tx as any, compId, maker, {
        advanceId: advBeta.advance.id,
        amount: '30000.0000',
        reason: 'Pending customer refund request',
      });
      await assert.rejects(
        () =>
          allocateCustomerAdvanceToContract(tx as any, compId, maker, {
            advanceId: advBeta.advance.id,
            printingContractId: ctr3.contractId,
            amount: '25000.0000',
            idempotencyKey: 'exceeds-after-reserve',
          }),
        (err: any) => err instanceof AccountingError
      );

      // 10. Verify full reconciliation parity across BOTH modules (GL 2320 + GL 2300)
      const advRecon = await getCustomerAdvancesReconciliation(tx as any, compId, maker);
      assert.equal(advRecon.isReconciled, true, `Advance GL variance: ${advRecon.variance4}`);
      assert.equal(advRecon.allocationParityOk, true, 'Allocation ledger parity failed');
      assert.equal(advRecon.contractLiabilityParityOk, true, 'Contract liability parity failed');
      assert.equal(advRecon.glParityOk, true, 'Combined GL parity failed');

      const ctrRecon = await getContractReconciliation(tx as any, compId);
      assert.equal(ctrRecon.fundingSummary.isReconciled, true, 'Contract reconciliation not reconciled');
      assert.equal(ctrRecon.fundingSummary.legacyWalletContracts, 0);
    });
  } finally {
    await db.close();
  }
});

async function assertAllJournalsBalanced(db: PGlite, companyId: number) {
  const unbalanced = await db.query<{
    transaction_id: number;
    debit_sum: string;
    credit_sum: string;
  }>(
    `SELECT jl.transaction_id,
            SUM(jl.debit)::NUMERIC(19,4)::text AS debit_sum,
            SUM(jl.credit)::NUMERIC(19,4)::text AS credit_sum
       FROM journal_lines jl
       JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
      WHERE jl.company_id = $1 AND jt.is_posted = TRUE
      GROUP BY jl.transaction_id
     HAVING SUM(jl.debit) <> SUM(jl.credit)`,
    [companyId]
  );
  assert.equal(unbalanced.rows.length, 0, `Unbalanced journal entries found: ${JSON.stringify(unbalanced.rows)}`);
}

async function getGlBalanceByCode(db: PGlite, companyId: number, code: string): Promise<string> {
  const r = await db.query<{ bal: string }>(
    `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS bal
       FROM journal_lines jl
       JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts ac ON ac.company_id = jl.company_id AND ac.id = jl.account_id
      WHERE jl.company_id = $1 AND ac.code = $2 AND jt.is_posted = TRUE`,
    [companyId, code]
  );
  return r.rows[0]?.bal || '0.0000';
}

test('Issue 1: Invoice & revenue recognition integrity (no double revenue, no direct advance on contract invoices, strict invoice linking)', async () => {
  const { db, compId, bankId, schoolAId, schoolBId, maker, checker } = await setupMigratedDb();
  const today = new Date().toISOString().slice(0, 10);

  try {
    await db.transaction(async tx => {
      const adv = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolAId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankId,
        amount: '100000.0000',
      });
      const ctr = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        title: 'Invoice Integrity Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 100000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'M1', scheduledDate: today, agreedAmount: 40000 },
          { assessmentNumber: 2, label: 'M2', scheduledDate: '2027-11-01', agreedAmount: 60000 },
        ],
      });
      await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv.advance.id,
        amount: '100000.0000',
        idempotencyKey: 'iss1-fund',
      });
      await recordContractAcceptance(tx as any, compId, maker, ctr.contractId, {
        method: 'drawn',
        signerName: 'Principal A',
        documentVersion: '1.0',
      });
      await tx.query(
        `INSERT INTO approval_requests (
           company_id, action_type, entity_type, entity_id, amount, requested_by,
           decided_by, decided_at, status, payload_json, business_date, payload_hash
         ) VALUES ($1, 'contract_activation', 'printing_contract', $2, 100000, $3, $4, NOW(), 'approved', '{}'::jsonb, $5::DATE, 'h1')`,
        [compId, ctr.contractId, maker.userId, checker.userId, today]
      );
      await activatePrintingContract(tx as any, compId, maker, ctr.contractId);

      // Seed real invoices for School A (deposit, milestone, voided) and School B (wrong customer)
      const insInv = async (num: string, custId: number, total: string, status = 'sent', isReceipt = false) =>
        Number(
          (
            await tx.query<{ id: number }>(
              `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, is_sales_receipt, subtotal, tax_amount, total, amount_paid, balance_due)
               VALUES ($1, $2, $3, $4::DATE, $4::DATE, $5, $6, $7::NUMERIC, 0, $7::NUMERIC, 0, $7::NUMERIC)
               RETURNING id`,
              [compId, num, custId, today, status, isReceipt, total]
            )
          ).rows[0].id
        );

      const depInvId = await insInv('INV-DEP-1', schoolAId, '100000.0000');
      const msInvId = await insInv('INV-MS-1', schoolAId, '40000.0000');
      const voidInvId = await insInv('INV-VOID-1', schoolAId, '10000.0000', 'voided');
      const otherCustInvId = await insInv('INV-BETA-1', schoolBId, '40000.0000');
      const freeInvId = await insInv('INV-FREE-1', schoolAId, '5000.0000');

      // Wrong customer / voided invoice links rejected
      await assert.rejects(
        () => linkContractDepositInvoice(tx as any, compId, maker, ctr.contractId, { invoiceId: otherCustInvId }),
        (err: any) => err instanceof AccountingError && err.code === 'INVOICE_CUSTOMER_MISMATCH'
      );
      await assert.rejects(
        () => linkContractDepositInvoice(tx as any, compId, maker, ctr.contractId, { invoiceId: voidInvId }),
        (err: any) => err instanceof AccountingError && err.code === 'INVOICE_VOIDED'
      );

      // Valid links succeed, duplicate link rejected
      await linkContractDepositInvoice(tx as any, compId, maker, ctr.contractId, { invoiceId: depInvId });
      await linkMilestoneInvoice(tx as any, compId, maker, ctr.contractId, 1, { invoiceId: msInvId });
      await assert.rejects(
        () => linkMilestoneInvoice(tx as any, compId, maker, ctr.contractId, 2, { invoiceId: msInvId }),
        (err: any) => err instanceof AccountingError && err.code === 'INVOICE_ALREADY_LINKED_TO_CONTRACT'
      );

      // Cannot allocate Customer Advance directly to contract-linked deposit or milestone invoices
      const extraAdv = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolAId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        depositToAccountId: bankId,
        amount: '20000.0000',
      });
      await assert.rejects(
        () =>
          allocateCustomerAdvance(tx as any, compId, maker, {
            advanceId: extraAdv.advance.id,
            allocations: [{ invoiceId: depInvId, amount: '5000.0000' }],
          }),
        (err: any) => err instanceof AccountingError && err.code === 'CONTRACT_LINKED_INVOICE_USE_CONTRACT_FUNDING'
      );
      await assert.rejects(
        () =>
          allocateCustomerAdvance(tx as any, compId, maker, {
            advanceId: extraAdv.advance.id,
            allocations: [{ invoiceId: msInvId, amount: '5000.0000' }],
          }),
        (err: any) => err instanceof AccountingError && err.code === 'CONTRACT_LINKED_INVOICE_USE_CONTRACT_FUNDING'
      );

      // Completing milestone 1 recognizes 40,000 ONCE and does NOT auto-mark linked invoice paid
      const afterM1 = await completeContractAssessment(tx as any, compId, maker, ctr.contractId, 1, {
        linkedInvoiceId: msInvId,
      });
      assert.equal(afterM1.remainingBalance, 60000);

      const msInvCheck = await tx.query<{ status: string; balance_due: string }>(
        `SELECT status, balance_due::text FROM invoices WHERE company_id = $1 AND id = $2`,
        [compId, msInvId]
      );
      assert.equal(msInvCheck.rows[0].status, 'sent');
      assert.equal(msInvCheck.rows[0].balance_due, '40000.0000');

      // Repeating milestone 1 completion is blocked (no double revenue recognition)
      await assert.rejects(
        () => completeContractAssessment(tx as any, compId, maker, ctr.contractId, 1),
        (err: any) => err instanceof AccountingError && err.code === 'ASSESSMENT_COMPLETED'
      );

      // Allocating & reversing an unrelated invoice leaves contract allocations untouched
      await allocateCustomerAdvance(tx as any, compId, maker, {
        advanceId: extraAdv.advance.id,
        allocations: [{ invoiceId: freeInvId, amount: '5000.0000' }],
      });
      await reverseAdvanceAllocationsForInvoiceVoid(tx as any, compId, maker, freeInvId, 'Unrelated invoice void');

      const gl4000 = await getGlBalanceByCode(tx as any, compId, '4000');
      assert.equal(gl4000, '40000.0000');
      const gl2300 = await getGlBalanceByCode(tx as any, compId, '2300');
      assert.equal(gl2300, '60000.0000');
      const gl2320 = await getGlBalanceByCode(tx as any, compId, '2320');
      assert.equal(gl2320, '20000.0000');

      const advRecon = await getCustomerAdvancesReconciliation(tx as any, compId, maker);
      assert.equal(advRecon.isReconciled, true);
      assert.equal(advRecon.contractLiabilityParityOk, true);
      const ctrRecon = await getContractReconciliation(tx as any, compId);
      assert.equal(ctrRecon.fundingSummary.isReconciled, true);
      assert.equal(ctrRecon.fundingSummary.gl2300Variance, 0);
    });
    await assertAllJournalsBalanced(db, compId);
  } finally {
    await db.close();
  }
});

test('Issue 2: Auto-activation idempotent replay, overfunding guard, unallocated_amount sync, and legacy_wallet preservation', async () => {
  const { db, compId, bankId, schoolAId, maker, checker } = await setupMigratedDb();
  const today = new Date().toISOString().slice(0, 10);

  try {
    await db.transaction(async tx => {
      // Create two advances to test multiple receipts + auto-activation replay
      const adv1 = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolAId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankId,
        amount: '40000.0000',
      });
      const adv2 = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolAId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        depositToAccountId: bankId,
        amount: '80000.0000',
      });

      const ctr = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        title: 'Multi-Advance Auto-Activate',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 100000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'M1', scheduledDate: today, agreedAmount: 40000 },
          { assessmentNumber: 2, label: 'M2', scheduledDate: '2027-11-01', agreedAmount: 60000 },
        ],
      });

      // Sign before full funding so the final funding call auto-activates the contract
      await recordContractSignature(tx as any, compId, maker, ctr.contractId, {
        signerRole: 'company',
        signerName: 'Director Prime',
        method: 'drawn',
        signatureData: 'co-sig-data',
        documentVersion: '1.0',
      });
      await recordContractSignature(tx as any, compId, maker, ctr.contractId, {
        signerRole: 'customer',
        signerName: 'Principal A',
        method: 'drawn',
        signatureData: 'sig-data',
        documentVersion: '1.0',
      });

      // Partial funding keeps contract draft, and reconciliation still passes with ZERO variance
      const p1 = await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv1.advance.id,
        amount: '40000.0000',
        idempotencyKey: 'multi-1',
      });
      assert.equal(p1.activated, false);
      const draftRecon = await getCustomerAdvancesReconciliation(tx as any, compId, maker);
      assert.equal(draftRecon.contractLiabilityParityOk, true, 'Partially funded draft contract must reconcile');
      const draftCtrRecon = await getContractReconciliation(tx as any, compId);
      assert.equal(draftCtrRecon.fundingSummary.isReconciled, true);

      // Final funding triggers auto-activation
      const p2 = await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv2.advance.id,
        amount: '60000.0000',
        idempotencyKey: 'multi-2',
      });
      assert.equal(p2.activated, true);

      // Idempotent replay of the auto-activating call MUST succeed instead of throwing CONTRACT_NOT_DRAFT
      const p2Replay = await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv2.advance.id,
        amount: '60000.0000',
        idempotencyKey: 'multi-2',
      });
      assert.equal(p2Replay.idempotentReplay, true);
      assert.equal(p2Replay.allocationId, p2.allocationId);
      assert.equal(p2Replay.activated, true);

      // Updating assessment schedule keeps unallocated_amount exact
      await tx.query(
        `INSERT INTO approval_requests (
           company_id, action_type, entity_type, entity_id, amount, requested_by,
           decided_by, decided_at, status, payload_json, business_date, payload_hash
         ) VALUES ($1, 'contract_assessment_change', 'printing_contract', $2, 0, $3, $4, NOW(), 'approved', '{}'::jsonb, $5::DATE, 'h2')`,
        [compId, ctr.contractId, maker.userId, checker.userId, today]
      );
      const updated = await updateContractAssessment(tx as any, compId, maker, ctr.contractId, 2, {
        assessmentNumber: 2,
        agreedAmount: 50000,
      });
      assert.equal(updated.unallocatedAmount, 10000);

      // Legacy wallet contract preserved intact and rejects Customer Advance funding
      const legacy = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        title: 'Legacy Wallet Contract',
        academicYear: '2025',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 15000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'L1', scheduledDate: today, agreedAmount: 7500 },
          { assessmentNumber: 2, label: 'L2', scheduledDate: '2027-10-01', agreedAmount: 7500 },
        ],
      });
      await tx.query(
        `UPDATE printing_contracts SET funding_source = 'legacy_wallet' WHERE company_id = $1 AND id = $2`,
        [compId, legacy.contractId]
      );
      await assert.rejects(
        () =>
          allocateCustomerAdvanceToContract(tx as any, compId, maker, {
            advanceId: adv2.advance.id,
            contractId: legacy.contractId,
            amount: '5000.0000',
            idempotencyKey: 'legacy-adv-block',
          }),
        (err: any) => err instanceof AccountingError
      );

      // Reclassified advance posts to reclassified_to_account_id (GL 2320)
      const oldAcctId = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_system, is_active, balance)
             VALUES ($1, '2399', 'Legacy Old Liability', 'OtherCurrentLiability', 'other_current_liability', 'credit', FALSE, TRUE, 0.0000)
             RETURNING id`,
            [compId]
          )
        ).rows[0].id
      );
      const gl2320Id = Number(
        (await tx.query<{ id: number }>(`SELECT id FROM accounts WHERE company_id = $1 AND code = '2320'`, [compId]))
          .rows[0].id
      );
      await tx.query(`ALTER TABLE customer_advances DISABLE TRIGGER trg_customer_advances_guard`);
      await tx.query(
        `UPDATE customer_advances SET liability_account_id = $3, reclassified_to_account_id = $4 WHERE company_id = $1 AND id = $2`,
        [compId, adv2.advance.id, oldAcctId, gl2320Id]
      );
      await tx.query(`ALTER TABLE customer_advances ENABLE TRIGGER trg_customer_advances_guard`);
      const reclassCtr = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        title: 'Reclassified Advance Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 20000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'R1', scheduledDate: today, agreedAmount: 10000 },
          { assessmentNumber: 2, label: 'R2', scheduledDate: '2027-10-01', agreedAmount: 10000 },
        ],
      });
      await allocateCustomerAdvanceToContract(tx as any, compId, maker, {
        advanceId: adv2.advance.id,
        contractId: reclassCtr.contractId,
        amount: '20000.0000',
        idempotencyKey: 'reclass-alloc',
      });
      const oldAcctBal = await getGlBalanceByCode(tx as any, compId, '2399');
      assert.equal(oldAcctBal, '0.0000', 'Must debit reclassified GL 2320, not stale liability_account_id');
    });
    await assertAllJournalsBalanced(db, compId);
  } finally {
    await db.close();
  }
});

test('Issue 3: Partial consumption release, double-cancel guard, refund reservation lifecycle, and forfeiture to 4900', async () => {
  const { db, compId, bankId, schoolAId, maker, checker } = await setupMigratedDb();
  const today = new Date().toISOString().slice(0, 10);

  try {
    await db.transaction(async tx => {
      const adv = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolAId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankId,
        amount: '150000.0000',
      });
      const ctr = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        title: 'Partial Consumption Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 100000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'Term 1', scheduledDate: today, agreedAmount: 40000 },
          { assessmentNumber: 2, label: 'Term 2', scheduledDate: '2027-11-01', agreedAmount: 60000 },
        ],
      });
      await fundContractFromWallet(tx as any, compId, maker, ctr.contractId, {
        advanceId: adv.advance.id,
        amount: '100000.0000',
        idempotencyKey: 'iss3-fund',
      });
      await recordContractSignature(tx as any, compId, maker, ctr.contractId, {
        signerRole: 'company',
        signerName: 'Director Prime',
        method: 'drawn',
        signatureData: 'co-sig',
        documentVersion: '1.0',
      });
      await recordContractSignature(tx as any, compId, maker, ctr.contractId, {
        signerRole: 'customer',
        signerName: 'Principal A',
        method: 'drawn',
        signatureData: 'sig',
        documentVersion: '1.0',
      });
      await activatePrintingContract(tx as any, compId, maker, ctr.contractId);

      // Consume 40,000 via milestone 1 -> revenue 40,000 recognized, 60,000 remains
      await completeContractAssessment(tx as any, compId, maker, ctr.contractId, 1);

      // Cancel remaining 60,000 with refund release + refund request
      const cancelled = await cancelPrintingContract(tx as any, compId, maker, ctr.contractId, {
        reason: 'Term 2 cancelled',
        settlementMode: 'refund',
        createRefundRequest: true,
      });
      assert.equal(cancelled.releasedToAdvanceAmount, 60000);
      assert.equal(cancelled.remainingBalance, 0);
      assert.equal(cancelled.createdRefundRequests.length, 1);
      const rfdId = cancelled.createdRefundRequests[0].id;

      // Double cancel rejected
      await assert.rejects(
        () =>
          cancelPrintingContract(tx as any, compId, maker, ctr.contractId, {
            reason: 'Retry cancel',
            settlementMode: 'refund',
          }),
        (err: any) => err instanceof AccountingError && err.code === 'CONTRACT_ALREADY_CANCELLED'
      );

      // Duplicate refund request with same idempotencyKey replays without creating duplicate row
      const rfd1 = await requestAdvanceRefund(tx as any, compId, maker, {
        advanceId: adv.advance.id,
        amount: '10000.0000',
        reason: 'Partial refund',
        idempotencyKey: 'rfd-idem-1',
      });
      const rfd1Replay = await requestAdvanceRefund(tx as any, compId, maker, {
        advanceId: adv.advance.id,
        amount: '10000.0000',
        reason: 'Partial refund',
        idempotencyKey: 'rfd-idem-1',
      });
      assert.equal(rfd1Replay.idempotentReplay, true);
      assert.equal(rfd1Replay.id, rfd1.id);

      // Rejecting refund releases reservation back to available balance
      await decideAdvanceRefund(tx as any, compId, checker, rfd1.id, 'reject', 'Rejected');

      // Approve the 60,000 refund (remains reserved until disbursed!)
      await decideAdvanceRefund(tx as any, compId, checker, rfdId, 'approve', 'Approved');
      // Only 50,000 remains unreserved (150k - 40k consumed - 60k approved-undisbursed)
      const ctrSmall = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        title: 'Forfeiture Test Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 50000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'F1', scheduledDate: today, agreedAmount: 25000 },
          { assessmentNumber: 2, label: 'F2', scheduledDate: '2027-10-01', agreedAmount: 25000 },
        ],
      });
      // Attempting 50,001 or exceeding unreserved fails
      await assert.rejects(
        () =>
          allocateCustomerAdvanceToContract(tx as any, compId, maker, {
            advanceId: adv.advance.id,
            contractId: ctrSmall.contractId,
            amount: '55000.0000',
            idempotencyKey: 'over-unreserved',
          }),
        (err: any) => err instanceof AccountingError
      );
      await fundContractFromWallet(tx as any, compId, maker, ctrSmall.contractId, {
        advanceId: adv.advance.id,
        amount: '50000.0000',
        idempotencyKey: 'iss3-fund-forfeit',
      });
      await recordContractSignature(tx as any, compId, maker, ctrSmall.contractId, {
        signerRole: 'company',
        signerName: 'Director Prime',
        method: 'drawn',
        signatureData: 'co-sig',
        documentVersion: '1.0',
      });
      await recordContractSignature(tx as any, compId, maker, ctrSmall.contractId, {
        signerRole: 'customer',
        signerName: 'Principal A',
        method: 'drawn',
        signatureData: 'sig',
        documentVersion: '1.0',
      });
      await activatePrintingContract(tx as any, compId, maker, ctrSmall.contractId);

      // Explicit forfeiture posts to GL 4900 and preserves GL 4000 milestone revenue
      await cancelPrintingContract(tx as any, compId, maker, ctrSmall.contractId, {
        reason: 'Contract breach forfeiture',
        settlementMode: 'forfeit',
      });

      const gl4000 = await getGlBalanceByCode(tx as any, compId, '4000');
      const gl4900 = await getGlBalanceByCode(tx as any, compId, '4900');
      const gl2300 = await getGlBalanceByCode(tx as any, compId, '2300');
      const gl2310 = await getGlBalanceByCode(tx as any, compId, '2310');
      const gl2320 = await getGlBalanceByCode(tx as any, compId, '2320');
      assert.equal(gl4000, '40000.0000');
      assert.equal(gl4900, '50000.0000');
      assert.equal(gl2300, '0.0000');
      assert.equal(gl2310, '0.0000');
      assert.equal(gl2320, '60000.0000');

      const advRecon = await getCustomerAdvancesReconciliation(tx as any, compId, maker);
      assert.equal(advRecon.isReconciled, true);
      assert.equal(advRecon.contractLiabilityParityOk, true);
      const ctrRecon = await getContractReconciliation(tx as any, compId);
      assert.equal(ctrRecon.fundingSummary.isReconciled, true);
      assert.equal(ctrRecon.fundingSummary.totalForfeited, 50000);
      assert.equal(ctrRecon.fundingSummary.totalReleasedToAdvance, 60000);
      console.log(
        '[RECON_EVIDENCE]',
        JSON.stringify({
          gl2300,
          gl2310,
          gl2320,
          gl4000,
          gl4900,
          advVariance4: advRecon.variance4,
          contractLiabilityVariance4: advRecon.subledger.contractLiabilityVariance4,
          ctrGl2300Variance: ctrRecon.fundingSummary.gl2300Variance,
        })
      );
    });
    await assertAllJournalsBalanced(db, compId);
  } finally {
    await db.close();
  }
});

test('Issue 5: Branch, customer, and department ownership enforcement at service AND DB trigger levels', async () => {
  const { db, compId, bankId, schoolAId, schoolBId, maker } = await setupMigratedDb();
  const today = new Date().toISOString().slice(0, 10);

  try {
    await db.transaction(async tx => {
      const branchA1 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name) VALUES ($1, $2, 'Campus 1') RETURNING id`,
            [compId, schoolAId]
          )
        ).rows[0].id
      );
      const branchA2 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name) VALUES ($1, $2, 'Campus 2') RETURNING id`,
            [compId, schoolAId]
          )
        ).rows[0].id
      );
      const branchB1 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name) VALUES ($1, $2, 'Beta Campus') RETURNING id`,
            [compId, schoolBId]
          )
        ).rows[0].id
      );
      await tx.query(
        `UPDATE customers SET account_role = 'parent_school' WHERE company_id = $1 AND id = $2`,
        [compId, schoolAId]
      );
      const deptA = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customers (company_id, name, company_name, account_role, school_parent_customer_id, department_code, is_active)
             VALUES ($1, 'School Alpha - Science Dept', 'School Alpha Science Dept', 'department', $2, 'SCI', TRUE) RETURNING id`,
            [compId, schoolAId]
          )
        ).rows[0].id
      );

      // Branch belonging to another customer rejected on contract creation
      await assert.rejects(
        () =>
          createPrintingContract(tx as any, compId, maker, {
            schoolCustomerId: schoolAId,
            branchId: branchB1,
            title: 'Wrong Customer Branch',
            academicYear: '2026',
            startDate: today,
            endDate: '2027-12-31',
            totalPrepaidAmount: 10000,
            totalAssessments: 2,
            depositBankAccountId: bankId,
            assessments: [
              { assessmentNumber: 1, label: 'M1', scheduledDate: today, agreedAmount: 5000 },
              { assessmentNumber: 2, label: 'M2', scheduledDate: '2027-10-01', agreedAmount: 5000 },
            ],
          }),
        (err: any) => err instanceof AccountingError && err.code === 'BRANCH_CUSTOMER_MISMATCH'
      );

      const ctrA1 = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        branchId: branchA1,
        title: 'Campus 1 Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 20000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'M1', scheduledDate: today, agreedAmount: 10000 },
          { assessmentNumber: 2, label: 'M2', scheduledDate: '2027-10-01', agreedAmount: 10000 },
        ],
      });
      const ctrA2 = await createPrintingContract(tx as any, compId, maker, {
        schoolCustomerId: schoolAId,
        branchId: branchA2,
        title: 'Campus 2 Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 20000,
        totalAssessments: 2,
        depositBankAccountId: bankId,
        assessments: [
          { assessmentNumber: 1, label: 'M1', scheduledDate: today, agreedAmount: 10000 },
          { assessmentNumber: 2, label: 'M2', scheduledDate: '2027-10-01', agreedAmount: 10000 },
        ],
      });

      // Advance scoped to Science Dept (no parent-owned branchId)
      const advA1Dept = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: deptA,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankId,
        amount: '30000.0000',
      });
      const advA1 = await createCustomerAdvanceReceipt(tx as any, compId, maker, {
        customerId: schoolAId,
        receivingBranchId: branchA1,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        depositToAccountId: bankId,
        amount: '30000.0000',
      });

      // Head Office Admin CANNOT silently fund Campus 2 contract from Campus 1 advance
      await assert.rejects(
        () =>
          allocateCustomerAdvanceToContract(tx as any, compId, maker, {
            advanceId: advA1.advance.id,
            contractId: ctrA2.contractId,
            amount: '5000.0000',
            idempotencyKey: 'cross-branch-ho',
          }),
        (err: any) => err instanceof AccountingError && err.code === 'BRANCH_OWNERSHIP_MISMATCH'
      );

      // Department-restricted advance cannot silently fund unrelated contract
      await assert.rejects(
        () =>
          allocateCustomerAdvanceToContract(tx as any, compId, maker, {
            advanceId: advA1Dept.advance.id,
            contractId: ctrA1.contractId,
            amount: '5000.0000',
            idempotencyKey: 'cross-dept-ho',
          }),
        (err: any) => err instanceof AccountingError
      );

      // Branch-restricted user blocked from Campus 2 contract and company-wide reconciliation
      const restrictedScope = { allowedBranchIds: [branchA1] };
      await assert.rejects(
        () => getContractReconciliation(tx as any, compId, restrictedScope),
        (err: any) => err instanceof AccountingError && err.code === 'BRANCH_RESTRICTED_SCOPE'
      );
      await assert.rejects(
        () =>
          voidPrintingContract(
            tx as any,
            compId,
            maker,
            ctrA2.contractId,
            { reason: 'Cross branch attempt' },
            restrictedScope
          ),
        (err: any) => err instanceof AccountingError
      );

      // Valid Campus 1 allocation succeeds
      await fundContractFromWallet(
        tx as any,
        compId,
        maker,
        ctrA1.contractId,
        {
          advanceId: advA1.advance.id,
          amount: '20000.0000',
          idempotencyKey: 'valid-a1-fund',
        },
        restrictedScope
      );

      // DB-level trigger blocks direct SQL cross-branch insert even bypassing services
      await tx.query('SAVEPOINT sp_db_trigger');
      await assert.rejects(
        () =>
          tx.query(
            `INSERT INTO customer_advance_allocations (
               company_id, advance_id, customer_id, entry_type, destination_type, printing_contract_id,
               amount, allocation_purpose, created_by_user_id
             ) VALUES ($1, $2, $3, 'allocation', 'printing_contract', $4, 1000.0000, 'contract_funding', $5)`,
            [compId, advA1.advance.id, schoolAId, ctrA2.contractId, maker.userId]
          ),
        /BRANCH_OWNERSHIP_MISMATCH/i
      );
      await tx.query('ROLLBACK TO SAVEPOINT sp_db_trigger');

      // Transfer across mismatched branch rejected (quote/sales_order transfer)
      const soA2 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO sales_orders (
               company_id, sales_order_number, customer_id, branch_id, order_date, status,
               subtotal, tax_rate, tax_amount, total, created_by
             ) VALUES ($1, 'SO-A2-XBR', $2, $3, $4::DATE, 'confirmed', 10000, 0, 0, 10000, $5)
             RETURNING id`,
            [compId, schoolAId, branchA2, today, maker.userId]
          )
        ).rows[0].id
      );
      await assert.rejects(
        () =>
          requestAdvanceTransfer(tx as any, compId, maker, {
            advanceId: advA1.advance.id,
            destDocType: 'sales_order',
            destDocId: soA2,
            amount: '5000.0000',
            reason: 'Cross branch transfer',
          }),
        (err: any) => err instanceof AccountingError && err.code === 'BRANCH_OWNERSHIP_MISMATCH'
      );
    });
  } finally {
    await db.close();
  }
});

test('Issue 4: Migration 0157 up/down safety guards, RLS, constraints, and clean rollback in isolated PGlite DB', async () => {
  const migDir = path.resolve(process.cwd(), 'db/migrations');
  const upFiles = fs
    .readdirSync(migDir)
    .filter(f => f.endsWith('.up.sql'))
    .sort();
  const down0157 = fs.readFileSync(path.join(migDir, '0157_customer_advances_printing_contracts.down.sql'), 'utf8');
  const up0157 = fs.readFileSync(path.join(migDir, '0157_customer_advances_printing_contracts.up.sql'), 'utf8');

  // A. Fresh disposable DB with NO 0157 data: down.sql succeeds and re-applying up.sql succeeds cleanly
  const cleanDb = new PGlite();
  try {
    for (const f of upFiles) {
      await cleanDb.exec(fs.readFileSync(path.join(migDir, f), 'utf8'));
    }
    const rlsRes = await cleanDb.query<{ tablename: string; rowsecurity: boolean }>(
      `SELECT c.relname AS tablename, c.relrowsecurity AS rowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('printing_contracts', 'customer_advances', 'customer_advance_allocations')
          AND c.relforcerowsecurity = TRUE`
    );
    assert.equal(rlsRes.rows.length, 3, 'All 3 tables must have FORCE ROW LEVEL SECURITY');

    const trigRes = await cleanDb.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
        WHERE tgname IN ('trg_cust_adv_alloc_immutable', 'trg_cust_adv_alloc_ownership_guard')
          AND NOT tgisinternal`
    );
    assert.equal(trigRes.rows.length, 2, 'Both immutability and ownership guard triggers must exist');

    await cleanDb.exec(down0157);
    await cleanDb.exec(up0157);
  } finally {
    await cleanDb.close();
  }

  // B. Disposable DB WITH contract advance allocation: down.sql MUST refuse rollback
  const populated = await setupMigratedDb();
  try {
    const today = new Date().toISOString().slice(0, 10);
    await populated.db.transaction(async tx => {
      const adv = await createCustomerAdvanceReceipt(tx as any, populated.compId, populated.maker, {
        customerId: populated.schoolAId,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Cash',
        depositToAccountId: populated.bankId,
        amount: '10000.0000',
      });
      const ctr = await createPrintingContract(tx as any, populated.compId, populated.maker, {
        schoolCustomerId: populated.schoolAId,
        title: 'Rollback Guard Contract',
        academicYear: '2026',
        startDate: today,
        endDate: '2027-12-31',
        totalPrepaidAmount: 10000,
        totalAssessments: 2,
        depositBankAccountId: populated.bankId,
        assessments: [
          { assessmentNumber: 1, label: 'M1', scheduledDate: today, agreedAmount: 5000 },
          { assessmentNumber: 2, label: 'M2', scheduledDate: '2027-10-01', agreedAmount: 5000 },
        ],
      });
      await allocateCustomerAdvanceToContract(tx as any, populated.compId, populated.maker, {
        advanceId: adv.advance.id,
        contractId: ctr.contractId,
        amount: '10000.0000',
        idempotencyKey: 'rollback-guard',
      });
    });
    await assert.rejects(
      () => populated.db.exec(down0157),
      /Cannot roll back 0157/i
    );
  } finally {
    await populated.db.close();
  }
});

