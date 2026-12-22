import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ActorContext, AccountingError } from '../../src/server/services/accountingEngine.ts';
import {
  allocateCustomerAdvanceToContract,
  createCustomerAdvanceReceipt,
  decideAdvanceRefund,
  disburseAdvanceRefund,
  getContractAdvanceFundingSummary,
  getCustomerAdvancesReconciliation,
  getEligibleAdvancesForContract,
  requestAdvanceRefund,
  reverseCustomerAdvanceReceipt,
} from '../../src/server/services/customerAdvanceService.ts';
import {
  activatePrintingContract,
  cancelPrintingContract,
  createPrintingContract,
  fundContractFromWallet,
  getContractReconciliation,
  recordContractAcceptance,
  topUpContract,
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
