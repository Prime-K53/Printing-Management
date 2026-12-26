import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerDatabase } from '../../src/server/db.ts';
import { AccountingError, ActorContext } from '../../src/server/services/accountingEngine.ts';
import {
  activatePrintingContract,
  createPrintingContract,
  fundContractFromWallet,
  getPrintingContract,
  recordContractSignature,
} from '../../src/server/services/printingRecordsService.ts';
import { recordWalletDeposit } from '../../src/server/services/customerWalletService.ts';
import { createCustomerAdvanceReceipt } from '../../src/server/services/customerAdvanceService.ts';
import { getDocumentPreviewPayload } from '../../src/server/services/documentsService.ts';

const cfg = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  supabaseServiceRoleKey: '',
  jwtSecret: 'test-secret',
  isProduction: false,
  nodeEnv: 'test',
};

const DRAWN_SIG =
  'data:image/png;base64,' +
  Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(90), 'hex').toString(
    'base64'
  );

test('Contract: customer signature auto-approves (and activates when funded) and flows to the PDF signature block', async () => {
  const db = await createServerDatabase(cfg as any, { inMemory: true, seedDemo: true });
  try {
    const users = await db.withSystemDb(async (tx: any) => {
      const r = await tx.query(
        `SELECT u.id, u.username, m.company_id
           FROM users u
           JOIN company_memberships m ON m.user_id = u.id
          WHERE u.is_active = TRUE
          ORDER BY u.id ASC`
      );
      return r.rows;
    });
    const admin = users.find((u: any) => String(u.username).toLowerCase() === 'admin') || users[0];
    const companyId = Number(admin.company_id);
    const actor: ActorContext = {
      userId: Number(admin.id),
      username: String(admin.username),
      role: 'Administrator',
    };

    await db.withCompanyDb(companyId, async tx => {
      const existing = await tx.query(`SELECT id FROM accounts WHERE company_id = $1 AND code = '2310'`, [companyId]);
      if (existing.rows.length === 0) {
        await tx.query(
          `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
           VALUES ($1, '2310', 'Customer Wallet Funds', 'OtherCurrentLiability', 'other_current_liability', 'credit', TRUE)`,
          [companyId]
        );
      }
    });

    const customerId = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ id: number }>(
        `SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`,
        [companyId]
      );
      return Number(r.rows[0].id);
    });
    const bankAccountId = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id LIMIT 1`,
        [companyId]
      );
      return Number(r.rows[0].id);
    });

    await db.withCompanyDb(companyId, tx =>
      recordWalletDeposit(tx, companyId, actor, {
        customerId,
        amount: '1000',
        bankAccountId,
        idempotencyKey: 'sig-approval-deposit-1',
      })
    );
    const adv1 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, actor, {
        customerId,
        sourceType: 'unallocated',
        paymentDate: new Date().toISOString().slice(0, 10),
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankAccountId,
        amount: '1000.0000',
        memo: 'Signature approval test advance 1',
      })
    );

    const created = await db.withCompanyDb(companyId, tx =>
      createPrintingContract(tx, companyId, actor, {
        schoolCustomerId: customerId,
        title: 'Signature Approval Contract',
        academicYear: '2026',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        totalPrepaidAmount: '500',
        totalAssessments: 2,
        depositBankAccountId: bankAccountId,
        assessments: [
          { assessmentNumber: 1, label: 'Term 1', scheduledDate: '2026-03-01', agreedAmount: '250' },
          { assessmentNumber: 2, label: 'Term 2', scheduledDate: '2026-09-01', agreedAmount: '250' },
        ],
      })
    );
    assert.equal(created.status, 'draft');
    const contractId = Number(created.contractId);

    // Activation blocked before any signature/acceptance.
    await assert.rejects(
      () => db.withCompanyDb(companyId, tx => activatePrintingContract(tx, companyId, actor, contractId)),
      (err: any) => err instanceof AccountingError && err.code === 'CUSTOMER_ACCEPTANCE_REQUIRED'
    );

    // Customer cannot sign before the company.
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          recordContractSignature(tx, companyId, actor, contractId, {
            signerRole: 'customer',
            signerName: 'Head Teacher',
            method: 'drawn',
            signatureData: DRAWN_SIG,
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'COMPANY_SIGNATURE_REQUIRED'
    );

    // Fund first, then company signs, then customer signs -> auto-approved + activated.
    await db.withCompanyDb(companyId, tx =>
      fundContractFromWallet(tx, companyId, actor, contractId, {
        advanceId: Number(adv1.advance.id),
        idempotencyKey: 'sig-approval-fund-1',
      })
    );

    const companySig = await db.withCompanyDb(companyId, tx =>
      recordContractSignature(tx, companyId, actor, contractId, {
        signerRole: 'company',
        signerName: 'Press Manager',
        method: 'drawn',
        signatureData: DRAWN_SIG,
      })
    );
    assert.equal(companySig.autoApproved, false);

    const customerSig = await db.withCompanyDb(companyId, tx =>
      recordContractSignature(tx, companyId, actor, contractId, {
        signerRole: 'customer',
        signerName: 'Head Teacher',
        method: 'drawn',
        signatureData: DRAWN_SIG,
        documentVersion: '1.0',
      })
    );
    assert.equal(customerSig.autoApproved, true, 'Customer signature must auto-approve');
    assert.equal(customerSig.activated, true, `Funded contract must auto-activate on signing (blocker=${customerSig.activationBlocker})`);
    assert.equal(customerSig.activationBlocker, null);

    const after = await db.withCompanyDb(companyId, tx => getPrintingContract(tx, companyId, contractId));
    assert.equal(after.status, 'active', `Expected active after signing, got ${after.status}`);
    assert.ok(after.customerSignedAt, 'Contract must expose customerSignedAt');

    // No maker-checker approval request was ever created for activation.
    const approvalRows = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query(
        `SELECT COUNT(*)::int AS c FROM approval_requests
          WHERE company_id = $1 AND action_type = 'contract_activation' AND entity_id = $2`,
        [companyId, contractId]
      );
      return Number((r.rows as any[])[0].c);
    });
    assert.equal(approvalRows, 0, 'Signature flow must not create approval requests');

    // PDF preview data carries both signature blocks (client signature applied).
    const preview = await db.withCompanyDb(companyId, tx =>
      getDocumentPreviewPayload(tx, companyId, 'printing_contract' as any, contractId, {})
    );
    const sigs = ((preview as any) as any).contractMeta?.signatures;
    assert.ok(sigs?.customer, 'Preview must include customer signature block');
    assert.equal(sigs.customer.name, 'Head Teacher');
    assert.ok(
      String(sigs.customer.signatureDataUrl || '').startsWith('data:image'),
      'Customer signature image must flow into the PDF block'
    );
    assert.ok(sigs.company, 'Preview must include company signature block');
    assert.equal(sigs.company.name, 'Press Manager');

    console.log('  [PASS] signature-as-approval: auto-approve, auto-activate, PDF signature blocks');
  } finally {
    await db.close?.();
  }
});

test('Contract: sign-then-fund auto-activates on funding and company signing uses settings signature', async () => {
  const db = await createServerDatabase(cfg as any, { inMemory: true, seedDemo: true });
  try {
    const users = await db.withSystemDb(async (tx: any) => {
      const r = await tx.query(
        `SELECT u.id, u.username, m.company_id
           FROM users u
           JOIN company_memberships m ON m.user_id = u.id
          WHERE u.is_active = TRUE
          ORDER BY u.id ASC`
      );
      return r.rows;
    });
    const admin = users.find((u: any) => String(u.username).toLowerCase() === 'admin') || users[0];
    const companyId = Number(admin.company_id);
    const actor: ActorContext = {
      userId: Number(admin.id),
      username: String(admin.username),
      role: 'Administrator',
    };

    await db.withCompanyDb(companyId, async tx => {
      const existing = await tx.query(`SELECT id FROM accounts WHERE company_id = $1 AND code = '2310'`, [companyId]);
      if (existing.rows.length === 0) {
        await tx.query(
          `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
           VALUES ($1, '2310', 'Customer Wallet Funds', 'OtherCurrentLiability', 'other_current_liability', 'credit', TRUE)`,
          [companyId]
        );
      }
      await tx.query(
        `INSERT INTO company_settings (company_id, setting_key, setting_value)
         VALUES ($1, 'branding.signature_base64', $2)
         ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()`,
        [companyId, DRAWN_SIG]
      );
    });

    const customerId = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ id: number }>(
        `SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`,
        [companyId]
      );
      return Number(r.rows[0].id);
    });
    const bankAccountId = await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id LIMIT 1`,
        [companyId]
      );
      return Number(r.rows[0].id);
    });

    await db.withCompanyDb(companyId, tx =>
      recordWalletDeposit(tx, companyId, actor, {
        customerId,
        amount: '1000',
        bankAccountId,
        idempotencyKey: 'sig-then-fund-deposit-1',
      })
    );
    const adv2 = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, actor, {
        customerId,
        sourceType: 'unallocated',
        paymentDate: new Date().toISOString().slice(0, 10),
        paymentMethod: 'Bank Transfer',
        depositToAccountId: bankAccountId,
        amount: '1000.0000',
        memo: 'Signature approval test advance 2',
      })
    );

    const created = await db.withCompanyDb(companyId, tx =>
      createPrintingContract(tx, companyId, actor, {
        schoolCustomerId: customerId,
        title: 'Sign Before Fund Contract',
        academicYear: '2026',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        totalPrepaidAmount: '500',
        totalAssessments: 2,
        depositBankAccountId: bankAccountId,
        assessments: [
          { assessmentNumber: 1, label: 'Term 1', scheduledDate: '2026-03-01', agreedAmount: '250' },
          { assessmentNumber: 2, label: 'Term 2', scheduledDate: '2026-09-01', agreedAmount: '250' },
        ],
      })
    );
    const contractId = Number(created.contractId);

    // Company signs without passing signatureData -> automatically pulls branding.signature_base64 from settings.
    await db.withCompanyDb(companyId, tx =>
      recordContractSignature(tx, companyId, actor, contractId, {
        signerRole: 'company',
        useSettingsSignature: true,
      })
    );

    // Customer signs before funding -> auto-approved, pending funding.
    const custSig = await db.withCompanyDb(companyId, tx =>
      recordContractSignature(tx, companyId, actor, contractId, {
        signerRole: 'customer',
        signerName: 'Principal',
        method: 'typed',
        signatureData: 'Principal',
      })
    );
    assert.equal(custSig.autoApproved, true);
    assert.equal(custSig.activated, false);
    assert.equal(custSig.activationBlocker, 'CONTRACT_NOT_FUNDED');

    // Now fund the contract -> should auto-activate immediately because customer already signed.
    const funding = await db.withCompanyDb(companyId, tx =>
      fundContractFromWallet(tx, companyId, actor, contractId, {
        advanceId: Number(adv2.advance.id),
        idempotencyKey: 'sig-then-fund-1',
      })
    );
    assert.equal(funding.activated, true, `Funding after customer signature must auto-activate (blocker=${funding.activationBlocker})`);

    const after = await db.withCompanyDb(companyId, tx => getPrintingContract(tx, companyId, contractId));
    assert.equal(after.status, 'active');

    const preview = await db.withCompanyDb(companyId, tx =>
      getDocumentPreviewPayload(tx, companyId, 'printing_contract' as any, contractId, {})
    );
    const sigs = (preview as any).contractMeta?.signatures;
    assert.equal(sigs?.company?.signatureDataUrl, DRAWN_SIG, 'Settings signature must flow into the company signature block');

    console.log('  [PASS] sign-then-fund auto-activates and company signing uses settings signature');
  } finally {
    await db.close?.();
  }
});
