import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import {
  activatePrintingContract,
  completeContractAssessment,
  createPrintingContract,
  fundContractFromWallet,
  getContractCompletionReceiptPayload,
  getPrintingContract,
  listPrintingContracts,
  recordContractSignature,
} from '../../src/server/services/printingRecordsService.ts';
import { recordWalletDeposit } from '../../src/server/services/customerWalletService.ts';
import { createCustomerAdvanceReceipt } from '../../src/server/services/customerAdvanceService.ts';
import { getDocumentPreviewPayload } from '../../src/server/services/documentsService.ts';
import { AccountingError, type ActorContext } from '../../src/server/services/accountingEngine.ts';
import { computeCompletionReceiptCanonicalHash } from '../../src/shared/completionReceiptHash.ts';

class CookieClient {
  private cookie = '';
  constructor(private baseUrl: string) {}

  async request(method: string, pathname: string, body?: unknown) {
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) {
      const pair = sc.split(';')[0];
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, text, json };
  }
}

test('Contract & Assessment Completion Receipt: end-to-end financial reconciliation, timezone, no-wallet null handling, QR verification, and signed contract PDF payload', async () => {
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-cr-test-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir } as any,
    { inMemory: true, seedDemo: true }
  );
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const admin = new CookieClient(baseUrl);

  try {
    const login = await admin.request('POST', '/api/auth/login', {
      identifier: 'admin',
      password: 'PrintingAdmin#2026',
    });
    assert.equal(login.status, 200);
    const statusRes = await admin.request('GET', '/api/auth/status');
    const companyId = Number(statusRes.json.activeCompany.id);
    const actor: ActorContext = {
      userId: Number(statusRes.json.user.id),
      username: String(statusRes.json.user.username),
      role: 'Administrator',
    };

    // Ensure 2310 Customer Wallet Funds + Africa/Blantyre timezone
    let walletCustomerId = 0;
    let noWalletCustomerId = 0;
    let bankAccountId = 0;
    let advanceId = 0;

    await db.withCompanyDb(companyId, async tx => {
      await tx.query(`UPDATE companies SET timezone = 'Africa/Blantyre' WHERE id = $1`, [companyId]);
      await tx.query(
        `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
         SELECT $1, '2310', 'Customer Wallet Funds', 'OtherCurrentLiability', 'other_current_liability', 'credit', TRUE
          WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE company_id = $1 AND code = '2310')`,
        [companyId]
      );
      const bankRes = await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id LIMIT 1`,
        [companyId]
      );
      bankAccountId = Number(bankRes.rows[0].id);

      const distRes = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'LLW-CR', 'Lilongwe CR', 'Central') RETURNING id`,
        [companyId]
      );
      const districtId = Number(distRes.rows[0].id);
      const zoneRes = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'LLW-CR-Z1', 'Lilongwe CR Zone') RETURNING id`,
        [companyId, districtId]
      );
      const zoneId = Number(zoneRes.rows[0].id);

      const c1 = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_code, customer_type, name, company_name, billing_address, phone, district_id, zone_id)
         VALUES ($1, 'SCH-CR-01', 'school', 'Acme Airspace Cooperation', 'Acme Airspace Cooperation', 'Plot 14, Lilongwe', '+265999111222', $2, $3)
         RETURNING id`,
        [companyId, districtId, zoneId]
      );
      walletCustomerId = Number(c1.rows[0].id);

      const c2 = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_code, customer_type, name, company_name, billing_address, phone, district_id, zone_id)
         VALUES ($1, 'SCH-CR-02', 'school', 'No Wallet Academy', 'No Wallet Academy', 'Area 47, Lilongwe', '+265888333444', $2, $3)
         RETURNING id`,
        [companyId, districtId, zoneId]
      );
      noWalletCustomerId = Number(c2.rows[0].id);

      await recordWalletDeposit(tx, companyId, actor, {
        customerId: walletCustomerId,
        amount: '300000.00',
        bankAccountId,
        idempotencyKey: 'cr-test-deposit-1',
      });

      const adv = await createCustomerAdvanceReceipt(tx, companyId, actor, {
        customerId: walletCustomerId,
        sourceType: 'unallocated',
        paymentDate: '2026-04-05',
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankAccountId,
        amount: '300000.0000',
        memo: 'Contract completion receipt test advance',
      });
      advanceId = Number(adv.advance.id);
    });

    // ── Scenario A: Wallet-funded contract with 2 assessments, signed with typed signature, precision check ──
    const contractA = await db.withCompanyDb(companyId, tx =>
      createPrintingContract(tx, companyId, actor, {
        schoolCustomerId: walletCustomerId,
        title: 'Annual Examination Printing 2026',
        academicYear: '2026',
        startDate: '2026-04-05',
        endDate: '2026-12-31',
        totalPrepaidAmount: '190000.00',
        totalAssessments: 2,
        pricingModel: 'per_candidate',
        chargePerCandidate: '2500.00',
        expectedCandidates: 38,
        depositBankAccountId: bankAccountId,
        assessments: [
          {
            assessmentNumber: 1,
            label: 'Mid-Term Examination',
            scheduledDate: '2026-06-15',
            agreedAmount: '95000.00',
            learnersCount: 38,
            pagesPerLearner: 4,
            sheetsPerLearner: 2,
          },
          {
            assessmentNumber: 2,
            label: 'End of Term Examination',
            scheduledDate: '2026-11-20',
            agreedAmount: '95000.00',
            learnersCount: 38,
            pagesPerLearner: 4,
            sheetsPerLearner: 2,
          },
        ],
      })
    );
    const contractAId = Number(contractA.contractId);

    await db.withCompanyDb(companyId, tx =>
      fundContractFromWallet(tx, companyId, actor, contractAId, {
        advanceId,
        idempotencyKey: 'cr-fund-a',
      })
    );

    // Company signs (typed/settings fallback) & customer signs (typed) -> auto-activates
    await db.withCompanyDb(companyId, tx =>
      recordContractSignature(tx, companyId, actor, contractAId, {
        signerRole: 'company',
        signerName: 'K. Phiri',
        method: 'typed',
        signatureData: 'K. Phiri — Managing Director',
      })
    );
    await db.withCompanyDb(companyId, tx =>
      recordContractSignature(tx, companyId, actor, contractAId, {
        signerRole: 'customer',
        signerName: 'Dr. M. Banda',
        method: 'typed',
        signatureData: 'Dr. M. Banda — Principal',
      })
    );

    // Check list & get hydration preserve signatures & fullySigned & contract preview carries dates + signatures
    const listed = await db.withCompanyDb(companyId, tx => listPrintingContracts(tx, companyId));
    const listedA = listed.find((c: any) => Number(c.backendId ?? c.id) === contractAId);
    assert.ok(listedA);
    assert.equal(listedA.status, 'active');
    assert.equal(listedA.fullySigned, true);
    assert.equal(listedA.signatures?.company?.name, 'K. Phiri');
    assert.equal(listedA.signatures?.customer?.name, 'Dr. M. Banda');

    const loadedA = await db.withCompanyDb(companyId, tx => getPrintingContract(tx, companyId, contractAId));
    assert.equal(loadedA.fullySigned, true);
    assert.equal(loadedA.signatures?.company?.signatureText, 'K. Phiri — Managing Director');
    assert.equal(loadedA.signatures?.customer?.signatureText, 'Dr. M. Banda — Principal');

    const previewA = await db.withCompanyDb(companyId, tx =>
      getDocumentPreviewPayload(tx, companyId, 'printing_contract', contractAId)
    );
    assert.equal(previewA.contractMeta?.fullySigned, true);
    assert.equal(previewA.contractMeta?.startDate, '2026-04-05');
    assert.equal(previewA.contractMeta?.endDate, '2026-12-31');
    assert.equal(previewA.contractMeta?.signatures?.customer?.signatureText, 'Dr. M. Banda — Principal');

    // Complete 1st assessment
    await db.withCompanyDb(companyId, tx =>
      completeContractAssessment(tx, companyId, actor, contractAId, 1, {
        actualPagesPerLearner: 4,
        actualSheetsPerLearner: 2,
        wastageSheets: 4,
        wastagePrintedPages: 8,
        copies: 38,
        examBatchNote: 'Printed cleanly and delivered to academic office.',
      })
    );

    // Duplicate completion must fail with 409 ASSESSMENT_COMPLETED
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          completeContractAssessment(tx, companyId, actor, contractAId, 1, {})
        ),
      (err: any) => err instanceof AccountingError && err.statusCode === 409
    );

    // Pin receipt_issued_at to 22:30 UTC on 2026-06-18 -> in Africa/Blantyre (+02:00) it is 2026-06-19 00:30!
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE contract_assessment_milestones
            SET receipt_issued_at = '2026-06-18T22:30:00.000Z'::timestamptz
          WHERE company_id = $1 AND contract_id = $2 AND assessment_number = 1`,
        [companyId, contractAId]
      );
    });

    // Fetch authoritative receipt #1 via HTTP API
    const r1Res = await admin.request('GET', `/api/printing/contracts/${contractAId}/assessments/1/receipt`);
    assert.equal(r1Res.status, 200);
    const receipt1 = r1Res.json.receipt;
    assert.equal(receipt1.receiptNumber, `${contractA.contractNumber.replace(/^CTR-/i, 'CR-')}-001`);
    // Assert distinct dates: scheduled ('2026-06-15') vs server completion date vs timezone-shifted receiptIssuanceDate ('2026-06-19')
    assert.equal(receipt1.scheduledDate, '2026-06-15');
    assert.match(receipt1.actualCompletionDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.notEqual(receipt1.actualCompletionDate, receipt1.scheduledDate);
    assert.equal(receipt1.financialTransactionDate, receipt1.actualCompletionDate);
    assert.equal(receipt1.timezone, 'Africa/Blantyre');
    // 22:30 UTC becomes 2026-06-19 in Africa/Blantyre (+02:00)!
    assert.equal(receipt1.receiptIssuanceDate, '2026-06-19');
    assert.equal(receipt1.receiptStatus, 'issued');
    assert.equal(receipt1.assessmentStatus, 'completed');
    assert.equal(receipt1.contractStatus, 'active');

    // Mathematical reconciliation
    assert.equal(receipt1.contractValue, 190000);
    assert.equal(receipt1.previousConsumption, 0);
    assert.equal(receipt1.currentAssessmentCharge, 95000);
    assert.equal(receipt1.cumulativeConsumption, 95000);
    assert.equal(receipt1.remainingContractBalance, 95000);
    assert.equal(receipt1.remainingReservedFunds, 95000);
    assert.equal(receipt1.unallocatedFunds, 0);
    assert.equal(receipt1.balanceReconciled, true);

    // Advance & ledger linkage (contract funded from Customer Advance GL 2320 -> 2300, legacy wallet untouched)
    assert.equal(receipt1.actualWalletDebit, 0);
    assert.equal(receipt1.fundingSource, 'Prepaid Contract Retainer');
    assert.ok(String(receipt1.ledgerEntryId).length > 0, 'Expected real journal entry ref');
    assert.equal(receipt1.walletBalanceAvailable, true);
    assert.equal(receipt1.walletBalanceAfter, 300000);

    // Plain-English production description
    assert.match(receipt1.item.description, /38 learners/);
    assert.match(receipt1.item.description, /4 pages per copy/);
    assert.match(receipt1.item.description, /2 sheets per copy/);
    assert.match(receipt1.item.description, /Wastage: 4 sheets \(8 pages\)/);
    assert.doesNotMatch(receipt1.item.description, /pp\/lrnr|sh\/lrnr/i);

    // Complete 2nd assessment and ensure Receipt #2 AND historical Receipt #1 point-in-time balance remain exact
    await db.withCompanyDb(companyId, tx =>
      completeContractAssessment(tx, companyId, actor, contractAId, 2, {
        actualPagesPerLearner: 4,
        actualSheetsPerLearner: 2,
        wastageSheets: 2,
        wastagePrintedPages: 4,
        copies: 38,
      })
    );

    const r2Res = await admin.request('GET', `/api/printing/contracts/${contractAId}/assessments/2/receipt`);
    assert.equal(r2Res.status, 200);
    const receipt2 = r2Res.json.receipt;
    assert.equal(receipt2.receiptNumber, `${contractA.contractNumber.replace(/^CTR-/i, 'CR-')}-002`);
    assert.notEqual(receipt2.receiptNumber, receipt1.receiptNumber);
    assert.equal(receipt2.previousConsumption, 95000);
    assert.equal(receipt2.currentAssessmentCharge, 95000);
    assert.equal(receipt2.cumulativeConsumption, 190000);
    assert.equal(receipt2.remainingContractBalance, 0);
    assert.equal(receipt2.remainingReservedFunds, 0);
    assert.equal(receipt2.balanceReconciled, true);

    // Regenerate historical Receipt #1 after Receipt #2 completed
    const r1AgainRes = await admin.request('GET', `/api/printing/contracts/${contractAId}/assessments/1/receipt`);
    assert.equal(r1AgainRes.status, 200);
    const r1Again = r1AgainRes.json.receipt;
    assert.equal(r1Again.previousConsumption, 0);
    assert.equal(r1Again.cumulativeConsumption, 95000);
    assert.equal(r1Again.remainingContractBalance, 95000);
    assert.equal(r1Again.remainingReservedFunds, 95000);
    assert.equal(r1Again.contentHash, receipt1.contentHash, 'Historical receipt hash must remain deterministic');

    // Issue QR token via shared universal QR endpoint (both with milestoneId AND via snapshot CR-...-001 lookup)
    const qrEnsure = await admin.request('POST', '/api/documents/qr/ensure', {
      documentKind: 'contract_completion_receipt',
      documentId: receipt1.milestoneId,
      documentNumber: receipt1.receiptNumber,
      docType: 'CONTRACT_COMPLETION_RECEIPT',
      version: 1,
    });
    assert.ok(qrEnsure.status === 200 || qrEnsure.status === 201, `Unexpected qr/ensure status ${qrEnsure.status}`);
    assert.equal(qrEnsure.json.contentHash, receipt1.contentHash);

    const verifyRes = await fetch(`${baseUrl}/api/qr-verify/${encodeURIComponent(qrEnsure.json.token)}`);
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.valid, true);
    assert.equal(verifyJson.verificationState, 'authentic');
    assert.equal(verifyJson.integrityStatus, 'verified');
    assert.equal(verifyJson.documentNumber, receipt1.receiptNumber);

    // Also test lookup by receipt number without backendId (snapshot mode resolves authoritative milestone row)
    const qrByNum = await admin.request('POST', '/api/documents/qr/ensure', {
      documentKind: 'contract_completion_receipt',
      documentNumber: receipt1.receiptNumber,
      docType: 'CONTRACT_COMPLETION_RECEIPT',
      snapshot: true,
      version: 1,
    });
    assert.equal(qrByNum.status, 200);
    assert.equal(qrByNum.json.contentHash, receipt1.contentHash);
    assert.equal(qrByNum.json.token, qrEnsure.json.token);

    // Unified document preview service for contract_completion_receipt returns authoritative payload & hash
    const docPreview = await db.withCompanyDb(companyId, tx =>
      getDocumentPreviewPayload(tx, companyId, 'contract_completion_receipt', receipt1.milestoneId)
    );
    assert.equal((docPreview as any).documentNumber, receipt1.receiptNumber);
    assert.equal((docPreview as any).receiptPayload?.receiptNumber, receipt1.receiptNumber);
    assert.equal((docPreview as any).contentHash, receipt1.contentHash);

    // ── Scenario B: Customer with NO wallet (direct contract retainer) must return null balance (never 0) ──
    const contractB = await db.withCompanyDb(companyId, tx =>
      createPrintingContract(tx, companyId, actor, {
        schoolCustomerId: noWalletCustomerId,
        title: 'Direct Retainer Precision Contract',
        academicYear: '2026',
        startDate: '2026-02-01',
        endDate: '2026-10-31',
        totalPrepaidAmount: '100.00',
        totalAssessments: 3,
        depositBankAccountId: bankAccountId,
        assessments: [
          { assessmentNumber: 1, label: 'Assessment 1', scheduledDate: '2026-03-01', agreedAmount: '33.33' },
          { assessmentNumber: 2, label: 'Assessment 2', scheduledDate: '2026-06-01', agreedAmount: '33.33' },
          { assessmentNumber: 3, label: 'Assessment 3', scheduledDate: '2026-09-01', agreedAmount: '33.34' },
        ],
      })
    );
    const contractBId = Number(contractB.contractId);
    await db.withCompanyDb(companyId, tx =>
      recordContractSignature(tx, companyId, actor, contractBId, {
        signerRole: 'company',
        signerName: 'K. Phiri',
        method: 'typed',
        signatureData: 'K. Phiri',
      })
    );
    await db.withCompanyDb(companyId, async tx => {
      await recordContractSignature(tx, companyId, actor, contractBId, {
        signerRole: 'customer',
        signerName: 'Bursar',
        method: 'typed',
        signatureData: 'Bursar — Accepted',
      });
      await tx.query(
        `UPDATE printing_contracts
            SET status = 'active',
                activated_at = NOW(),
                activated_by = $3
          WHERE company_id = $1 AND id = $2`,
        [companyId, contractBId, actor.userId]
      );
    });
    await db.withCompanyDb(companyId, tx =>
      completeContractAssessment(tx, companyId, actor, contractBId, 1, {})
    );
    await db.withCompanyDb(companyId, tx =>
      completeContractAssessment(tx, companyId, actor, contractBId, 2, {})
    );

    const noWalletReceipt = await db.withCompanyDb(companyId, tx =>
      getContractCompletionReceiptPayload(tx, companyId, { contractId: contractBId, assessmentNumber: 2 })
    );
    assert.equal(noWalletReceipt.walletBalanceAvailable, false);
    assert.equal(noWalletReceipt.walletBalanceAfter, null);
    assert.equal(noWalletReceipt.walletTransactionId, '');
    assert.equal(noWalletReceipt.previousConsumption, 33.33);
    assert.equal(noWalletReceipt.currentAssessmentCharge, 33.33);
    assert.equal(noWalletReceipt.cumulativeConsumption, 66.66);
    assert.equal(noWalletReceipt.remainingContractBalance, 33.34);
    assert.equal(noWalletReceipt.remainingReservedFunds, 33.34);
    assert.equal(noWalletReceipt.unallocatedFunds, 0);
    assert.equal(noWalletReceipt.balanceReconciled, true);
    assert.equal(
      noWalletReceipt.contentHash,
      computeCompletionReceiptCanonicalHash({
        milestoneId: noWalletReceipt.milestoneId,
        receiptNumber: noWalletReceipt.receiptNumber,
        contractNumber: noWalletReceipt.contractNumber,
        academicYear: noWalletReceipt.academicYear,
        schoolCustomerId: noWalletReceipt.schoolCustomerId,
        assessmentNumber: noWalletReceipt.sequence,
        assessmentLabel: noWalletReceipt.item.assessmentName,
        status: noWalletReceipt.status,
        completedDate: noWalletReceipt.actualCompletionDate,
        financialTransactionDate: noWalletReceipt.financialTransactionDate,
        learnersCount: noWalletReceipt.learnersCount,
        actualPagesPerLearner: noWalletReceipt.actualPagesPerLearner,
        actualSheetsPerLearner: noWalletReceipt.actualSheetsPerLearner,
        wasteSheets4: '0.0000',
        wastePages4: '0.0000',
        contractValue4: '100.0000',
        previousConsumption4: '33.3300',
        currentAssessmentCharge4: '33.3300',
        cumulativeConsumption4: '66.6600',
        remainingContractBalance4: '33.3400',
        ledgerEntryRef: noWalletReceipt.ledgerEntryId,
        walletTxnRef: noWalletReceipt.walletTransactionId,
      })
    );
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }
});
