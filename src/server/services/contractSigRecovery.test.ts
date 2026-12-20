// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import QRCode from 'qrcode';
import { createServerDatabase, type ServerDatabase } from '../db.ts';
import { loadServerConfig } from '../config.ts';
import type { ActorContext } from './accountingEngine.ts';
import { hasPermission } from '../permissions.ts';
import {
  createAgreementFromCustomer,
  ensureDefaultPaymentAgreementTemplateAndPolicies,
  issueSigningLink,
  listTemplates,
  submitCustomerSignature,
  submitInternalPartySignature,
  verifyPublicContract,
  requestSigningOtp,
  verifySigningOtp,
} from './customerAgreementService.ts';
import {
  approveTemplateVersionLegalReview,
  calculateSigInterestSchedule,
  computeSimpleInterest4,
  decideContractRecoveryApproval,
  getSigDetail,
  listAutomationRuns,
  listRecoveryEvents,
  recordSigAuthorisation,
  requestOrApplyCreditReinstatement,
  requestOrApplyCreditSuspension,
  requestOrApplyInterestWaiver,
  requestOrApplyPaymentExtension,
  requestOrApplySigReceiptDateCorrection,
  requestOrDispatchDemand,
  requestOrPostInterestCharge,
  runContractRecoveryTickForCompany,
  verifySigAuthorisation,
} from './contractRecoveryService.ts';
import { parseDecimal4, formatDecimal4 } from '../../shared/decimal.ts';

let VALID_PNG_DATA_URL = '';

describe('SIG Monitoring, 10% p.a. Simple Interest & Automated Debt Recovery — PGlite integration suite', () => {
  let db: ServerDatabase;
  let companyId: number;
  let adminMaker: ActorContext;
  let adminChecker: ActorContext;
  let schoolId: number;
  let deptId: number;
  let otherSchoolId: number;
  let invoiceId: number;
  let otherInvoiceId: number;
  let executedV1AgreementId: number;
  let templateId: number;
  let v1VersionId: number;
  let v2VersionId: number;

  beforeAll(async () => {
    VALID_PNG_DATA_URL = await QRCode.toDataURL('prime-sig-recovery-test', {
      width: 140,
      margin: 1,
    });
    const config = loadServerConfig();
    db = await createServerDatabase(config, { inMemory: true, seedDemo: true });

    await db.withSystemDb(async tx => {
      const cRes = await tx.query<{ id: number }>(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`);
      companyId = Number(cRes.rows[0].id);

      const u1Res = await tx.query<{ id: number; username: string }>(
        `SELECT id, username FROM users ORDER BY id ASC LIMIT 1`
      );
      adminMaker = {
        userId: Number(u1Res.rows[0].id),
        username: u1Res.rows[0].username,
        role: 'Administrator',
      };

      // Second distinct admin user for strict maker-checker enforcement
      const u2Res = await tx.query<{ id: number; username: string }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('checker_admin', 'checker@primeprinting.mw', 'Checker Admin', 'test-hash-not-for-login', TRUE)
         RETURNING id, username`
      );
      adminChecker = {
        userId: Number(u2Res.rows[0].id),
        username: u2Res.rows[0].username,
        role: 'Administrator',
      };
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active)
         VALUES ($1, $2, 'Administrator', TRUE)
         ON CONFLICT DO NOTHING`,
        [companyId, adminChecker.userId]
      );

      // Seed controlled District & Zone for school fixtures (required by migration 0145)
      const distRes = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'KRG', 'Karonga', 'Northern') RETURNING id`,
        [companyId]
      );
      const testDistrictId = Number(distRes.rows[0].id);
      const zoneRes = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'CHL', 'Chilumba Zone') RETURNING id`,
        [companyId, testDistrictId]
      );
      const testZoneId = Number(zoneRes.rows[0].id);

      // Seed parent school, separate department billing account, and unrelated school
      const sRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, customer_type, phone, email, billing_address, account_role, district_id, zone_id, location_verified_at)
         VALUES ($1, 'Grace Banda', 'Chilumba Secondary School', 'school', '+265991000111', 'head@chilumba.mw', 'P.O. Box 1, Chilumba', 'parent_school', $2, $3, NOW())
         RETURNING id`,
        [companyId, testDistrictId, testZoneId]
      );
      schoolId = Number(sRes.rows[0].id);

      const dRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, customer_type, phone, account_role, school_parent_customer_id, department_code, district_id, zone_id, location_verified_at)
         VALUES ($1, 'Library Head', 'Chilumba Secondary — Library Dept', 'school', '+265991000222', 'department', $2, 'LIB', $3, $4, NOW())
         RETURNING id`,
        [companyId, schoolId, testDistrictId, testZoneId]
      );
      deptId = Number(dRes.rows[0].id);

      const oRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, customer_type, phone, account_role, district_id, zone_id, location_verified_at)
         VALUES ($1, 'Peter Phiri', 'Karonga CDSS', 'school', '+265991000333', 'standalone', $2, $3, NOW())
         RETURNING id`,
        [companyId, testDistrictId, testZoneId]
      );
      otherSchoolId = Number(oRes.rows[0].id);

      // Create K1,000,000.00 invoice for Chilumba Secondary School
      const invRes = await tx.query<{ id: number }>(
        `INSERT INTO invoices (
           company_id, customer_id, invoice_number, invoice_date, due_date, status,
           subtotal, tax_amount, total, amount_paid, balance_due
         ) VALUES ($1, $2, 'INV-SIG-1000', '2026-01-01', '2026-01-31', 'sent',
                   1000000.00, 0.00, 1000000.00, 0.00, 1000000.00)
         RETURNING id`,
        [companyId, schoolId]
      );
      invoiceId = Number(invRes.rows[0].id);

      // Create invoice for separate department account (must be rejected when attached to parent contract)
      const oInvRes = await tx.query<{ id: number }>(
        `INSERT INTO invoices (
           company_id, customer_id, invoice_number, invoice_date, due_date, status,
           subtotal, tax_amount, total, amount_paid, balance_due
         ) VALUES ($1, $2, 'INV-DEPT-200', '2026-01-01', '2026-01-31', 'sent',
                   200000.00, 0.00, 200000.00, 0.00, 200000.00)
         RETURNING id`,
        [companyId, deptId]
      );
      otherInvoiceId = Number(oInvRes.rows[0].id);
    });

    // Seed template versions & execute a historical v1.0 contract
    await db.withCompanyDb(companyId, async tx => {
      await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId, adminMaker.userId);
      const templates = await listTemplates(tx, companyId);
      const tpl = templates.find(t => t.code === 'PAYMENT_AGREEMENT_SIG')!;
      templateId = tpl.id;
      v1VersionId = tpl.versions.find((v: any) => v.versionLabel === 'v1.0')!.id;
      v2VersionId = tpl.versions.find((v: any) => v.versionLabel === 'v2.0')!.id;

      const agr = await createAgreementFromCustomer(tx, companyId, adminMaker, {
        customerId: schoolId,
        templateId,
        templateVersionId: v1VersionId,
        supplyArrangement: 'pay_forward_sig',
        requireOtpVerification: true,
        requireSupplierCountersign: true,
      });
      executedV1AgreementId = agr.id;

      const link = await issueSigningLink(tx, config, companyId, adminMaker, agr.id, {
        recipientPhone: '+265991000111',
        dispatchChannel: 'link',
      });
      const otp = await requestSigningOtp(tx, config, link.signingToken, {
        phone: '+265991000111',
        channel: 'sms',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      });
      expect(otp.expiresAt).toBeTruthy();
      // Mark OTP verified in DB for test execution (scrypt OTP code isn't returned in production response)
      await tx.query(
        `UPDATE customer_agreement_otps SET verified_at = NOW() WHERE company_id = $1 AND agreement_id = $2`,
        [companyId, agr.id]
      );

      await submitCustomerSignature(tx, config, link.signingToken, {
        fullLegalName: 'Grace Banda',
        positionTitle: 'Headteacher',
        signatoryRole: 'Headteacher',
        institutionName: 'Chilumba Secondary School',
        phone: '+265991000111',
        email: 'head@chilumba.mw',
        authorityConfirmed: true,
        termsAccepted: true,
        esignConsentAccepted: true,
        signatureDataUrl: VALID_PNG_DATA_URL,
        typedSignatureName: 'Grace Banda',
        gpsPermissionStatus: 'denied',
        ipAddress: '10.0.0.5',
        userAgent: 'vitest',
      });

      await submitInternalPartySignature(tx, config, companyId, adminMaker, agr.id, 'supplier', {
        fullLegalName: 'Prime Director',
        positionTitle: 'Managing Director',
        signatureDataUrl: VALID_PNG_DATA_URL,
        typedSignatureName: 'Prime Director',
      });
    });
  }, 60_000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it('computes exact BigInt simple interest: K1,000,000 × 10% × 90 / 365 = K24,657.53 (zero float error)', () => {
    const p4 = parseDecimal4('1000000.00');
    const i4 = computeSimpleInterest4(p4, '10', 90);
    expect(formatDecimal4(i4)).toBe('24657.5342');

    // SIG received 2026-01-01 -> 14-day deadline is 2026-01-15 -> interest starts 2026-01-16
    // Day 90 overdue = 2026-01-15 + 90 = 2026-04-15
    const sched = calculateSigInterestSchedule({
      originalPrincipal: '1000000.00',
      annualRatePct: '10',
      actualReceiptDate: '2026-01-01',
      paymentWindowDays: 14,
      asOfDate: '2026-04-15',
    });
    expect(sched.paymentDeadlineDate).toBe('2026-01-15');
    expect(sched.interestStartDate).toBe('2026-01-16');
    expect(sched.overdueDays).toBe(90);
    expect(sched.accruedInterest).toBe('24657.53');
    expect(sched.accruedInterest4).toBe('24657.5342');
  });

  it('charges ZERO interest before actual SIG receipt or during the 14-day window, and starts Day 15', () => {
    const noReceipt = calculateSigInterestSchedule({
      originalPrincipal: '1000000.00',
      annualRatePct: '10',
      actualReceiptDate: null,
      asOfDate: '2026-05-01',
    });
    expect(noReceipt.overdueDays).toBe(0);
    expect(noReceipt.accruedInterest).toBe('0.00');

    const day14 = calculateSigInterestSchedule({
      originalPrincipal: '1000000.00',
      annualRatePct: '10',
      actualReceiptDate: '2026-01-01',
      asOfDate: '2026-01-15',
    });
    expect(day14.overdueDays).toBe(0);
    expect(day14.accruedInterest).toBe('0.00');

    const day15 = calculateSigInterestSchedule({
      originalPrincipal: '1000000.00',
      annualRatePct: '10',
      actualReceiptDate: '2026-01-01',
      asOfDate: '2026-01-16',
    });
    expect(day15.overdueDays).toBe(1);
    expect(Number(day15.accruedInterest4)).toBeCloseTo(273.9726, 3);
  });

  it('reduces eligible principal on partial payments, does not compound, has no cap, and stops at zero', () => {
    // 30 days on 1,000,000 + 30 days on 600,000 + 0 after full payoff
    const partial = calculateSigInterestSchedule({
      originalPrincipal: '1000000.00',
      annualRatePct: '10',
      actualReceiptDate: '2026-01-01',
      asOfDate: '2026-05-01',
      payments: [
        { paymentDate: '2026-02-14', amount: '400000.00', paymentNumber: 'PAY-1' },
        { paymentDate: '2026-03-16', amount: '600000.00', paymentNumber: 'PAY-2' },
      ],
    });
    // Exact: Jan 16 -> Feb 13 = 29 days on 1,000,000 + Feb 14 -> Mar 15 = 30 days on 600,000
    // = 7945.2055 + 4931.5068 = 12876.7123 -> 12876.71
    expect(partial.eligiblePrincipal).toBe('0.0000');
    expect(partial.isInterestStopped).toBe(true);
    expect(partial.accruedInterest).toBe('12876.71');

    // Uncapped check: 1,000 days exceeds 27% of principal with no cap
    const uncapped = calculateSigInterestSchedule({
      originalPrincipal: '1000000.00',
      annualRatePct: '10',
      actualReceiptDate: '2026-01-01',
      asOfDate: '2028-10-11',
    });
    expect(Number(uncapped.accruedInterest)).toBeGreaterThan(270000);
  });

  it('preserves v1.0 (25%/mo) alongside v2.0 (10% p.a.) and allows issuing signing links without legal-review blocking', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const templates = await listTemplates(tx, companyId);
      const pay = templates.find(t => t.code === 'PAYMENT_AGREEMENT_SIG')!;
      const v1 = pay.versions.find((v: any) => v.versionLabel === 'v1.0')!;
      const v2 = pay.versions.find((v: any) => v.versionLabel === 'v2.0')!;

      expect(v1.latePaymentFeePct).toBe(25);
      expect(v1.isPublished).toBe(true);
      expect(v1.isDefaultTemplate).toBe(true);

      expect(v2.isPublished).toBe(false);
      expect(v2.isDefaultTemplate).toBe(false);
      expect(v2.legalApprovalStatus).toBe('pending_lawyer_review');
      expect(v2.interestRateAnnualPct).toBe(10);

      // Legal review gating inside issueSigningLink has been removed: issuing a signing link now succeeds
      const v2Draft = await createAgreementFromCustomer(tx, companyId, adminMaker, {
        customerId: otherSchoolId,
        templateId,
        templateVersionId: v2VersionId,
        supplyArrangement: 'pay_forward_sig',
      });
      const issued = await issueSigningLink(tx, loadServerConfig(), companyId, adminMaker, v2Draft.id, {
        recipientPhone: '+265991000333',
      });
      expect(issued.signingToken).toBeTruthy();

      // Recording lawyer approval metadata still works and updates publication state
      await approveTemplateVersionLegalReview(tx, companyId, adminMaker, templateId, v2VersionId, {
        lawyerFullName: 'Adv. Chikondi Mwale',
        approvalReference: 'MW-LEGAL-2026-019',
        publishImmediately: true,
        setAsDefault: false,
      });
      const updated = (await listTemplates(tx, companyId))
        .find(t => t.code === 'PAYMENT_AGREEMENT_SIG')!
        .versions.find((v: any) => v.versionLabel === 'v2.0')!;
      expect(updated.legalApprovalStatus).toBe('lawyer_approved');
      expect(updated.isPublished).toBe(true);
      expect(updated.legalApprovedByName).toBe('Adv. Chikondi Mwale');
    });
  });

  it('enforces cross-department account isolation when linking invoices to SIG records', async () => {
    await db.withCompanyDb(companyId, async tx => {
      await expect(
        recordSigAuthorisation(tx, companyId, adminMaker, {
          agreementId: executedV1AgreementId,
          invoiceId: otherInvoiceId, // belongs to deptId, NOT schoolId!
          sigReference: 'SIG-WRONG-DEPT',
          actualReceiptDate: '2026-01-01',
        })
      ).rejects.toThrow(/customer|account|mismatch/i);
    });
  });

  it('runs automated debt-recovery idempotently (Day 7, 12, 15, 30, 60) and NEVER auto-suspends credit', async () => {
    let sigId = 0;
    await db.withCompanyDb(companyId, async tx => {
      const sig = await recordSigAuthorisation(tx, companyId, adminMaker, {
        agreementId: executedV1AgreementId,
        invoiceId,
        sigReference: 'SIG-CHILUMBA-001',
        authorisedAmount: '1000000.00',
        issueDate: '2025-12-20',
        actualReceiptDate: '2026-01-01',
      });
      sigId = sig.id;
      await verifySigAuthorisation(tx, companyId, adminMaker, sigId, 'Verified stamped voucher');

      // Check Day 7 & Day 12 reminders during the 14-day window (2026-01-08 & 2026-01-13)
      await runContractRecoveryTickForCompany(tx, companyId, {
        asOfDate: '2026-01-08',
        runSource: 'test',
      });
      await runContractRecoveryTickForCompany(tx, companyId, {
        asOfDate: '2026-01-13',
        runSource: 'test',
      });

      // Run at Day 90 overdue (2026-04-15) — simulates recovery after downtime
      const run1 = await runContractRecoveryTickForCompany(tx, companyId, {
        asOfDate: '2026-04-15',
        runSource: 'test',
      });
      expect(run1.schedulesChecked).toBeGreaterThanOrEqual(1);

      const eventsAfter1 = await listRecoveryEvents(tx, companyId, { customerId: schoolId });
      const stages1 = eventsAfter1.map(e => e.stage).sort();
      expect(stages1).toContain('reminder_day_7');
      expect(stages1).toContain('reminder_day_12');
      expect(stages1).toContain('deadline_expired_day_15');
      expect(stages1).toContain('demand_day_30');
      expect(stages1).toContain('escalation_day_60');

      // Re-run identically — MUST produce zero duplicate events or duplicate accruals
      const run2 = await runContractRecoveryTickForCompany(tx, companyId, {
        asOfDate: '2026-04-15',
        runSource: 'test',
      });
      expect(run2.eventsPrepared).toBe(0);
      expect(run2.accrualsRecorded).toBe(0);

      const eventsAfter2 = await listRecoveryEvents(tx, companyId, { customerId: schoolId });
      expect(eventsAfter2.length).toBe(eventsAfter1.length);

      // Customer MUST still be active — Day 60 escalation MUST NOT auto-suspend credit!
      const custRes = await tx.query<{ customer_status: string }>(
        `SELECT customer_status FROM customers WHERE company_id = $1 AND id = $2`,
        [companyId, schoolId]
      );
      expect(custRes.rows[0].customer_status).toBe('active');

      // Automation runs are logged
      const runs = await listAutomationRuns(tx, companyId);
      expect(runs.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('enforces maker-checker approvals for receipt-date correction, interest posting, waiver, demand dispatch, and credit suspension', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const sigRes = await tx.query<{ id: number }>(
        `SELECT id FROM contract_sig_authorisations WHERE company_id = $1 AND sig_reference = 'SIG-CHILUMBA-001' LIMIT 1`,
        [companyId]
      );
      const sigId = Number(sigRes.rows[0].id);

      // 1. Receipt-date correction requires approval; maker CANNOT self-approve
      const corrReq = await requestOrApplySigReceiptDateCorrection(tx, companyId, adminMaker, sigId, {
        newReceiptDate: '2026-01-03',
        reason: 'Corrected against stamped voucher',
      });
      expect(corrReq.status).toBe('pending_approval');
      await expect(
        decideContractRecoveryApproval(tx, companyId, adminMaker, Number(corrReq.approvalRequest!.id), 'approve')
      ).rejects.toThrow(/different|self|own/i);

      // 2. Interest posting requires approval; separate checker approves and posts balanced GL journal
      const postReq = await requestOrPostInterestCharge(tx, companyId, adminMaker, sigId, {
        asOfDate: '2026-04-15',
        reason: 'Post 90-day 10% p.a. simple interest',
      });
      expect(postReq.status).toBe('pending_approval');
      await decideContractRecoveryApproval(
        tx,
        companyId,
        adminChecker,
        Number(postReq.approvalRequest!.id),
        'approve',
        'Verified calculation'
      );
      const posted = await requestOrPostInterestCharge(tx, companyId, adminMaker, sigId, {
        asOfDate: '2026-04-15',
        reason: 'Post 90-day 10% p.a. simple interest',
        approvalRequestId: Number(postReq.approvalRequest!.id),
      });
      expect(posted.status).toBe('posted');

      // Original invoice MUST remain unmodified at K1,000,000.00!
      const invRes = await tx.query<{ total: string; balance_due: string }>(
        `SELECT total::text, balance_due::text FROM invoices WHERE company_id = $1 AND id = $2`,
        [companyId, invoiceId]
      );
      expect(Number(invRes.rows[0].total)).toBe(1000000);
      expect(Number(invRes.rows[0].balance_due)).toBe(1000000);

      // 3. Waiver request works via maker-checker
      const waiveReq = await requestOrApplyInterestWaiver(tx, companyId, adminMaker, sigId, {
        amount: '1000.00',
        reason: 'Goodwill waiver on partial interest',
      });
      expect(waiveReq.status).toBe('pending_approval');

      // 4. Demand dispatch requires approval
      const events = await listRecoveryEvents(tx, companyId, { customerId: schoolId });
      const demand = events.find(e => e.stage === 'demand_day_30')!;
      const demandReq = await requestOrDispatchDemand(tx, companyId, adminMaker, Number(demand.id), {
        reason: 'Ready for formal demand dispatch',
      });
      expect(demandReq.status).toBe('pending_approval');

      // 5. Payment extension requires approval
      const extReq = await requestOrApplyPaymentExtension(tx, companyId, adminMaker, sigId, {
        newDeadlineDate: '2026-02-15',
        reason: 'Ministry delay notice received',
      });
      expect(extReq.status).toBe('pending_approval');

      // 6. Credit suspension requires approval and leaves existing invoices intact
      const suspReq = await requestOrApplyCreditSuspension(tx, companyId, adminMaker, sigId, {
        reason: 'Day 60 escalation approved by management',
      });
      expect(suspReq.status).toBe('pending_approval');
      await decideContractRecoveryApproval(
        tx,
        companyId,
        adminChecker,
        Number(suspReq.approvalRequest!.id),
        'approve',
        'Suspend further credit only'
      );
      const suspended = await requestOrApplyCreditSuspension(tx, companyId, adminMaker, sigId, {
        reason: 'Day 60 escalation approved by management',
        approvalRequestId: Number(suspReq.approvalRequest!.id),
      });
      expect(suspended.status).toBe('suspended');

      const custAfter = await tx.query<{ customer_status: string }>(
        `SELECT customer_status FROM customers WHERE company_id = $1 AND id = $2`,
        [companyId, schoolId]
      );
      expect(custAfter.rows[0].customer_status).toBe('blocked');

      // Reinstatement request reuses existing credit_hold_release approval type
      const reinReq = await requestOrApplyCreditReinstatement(tx, companyId, adminMaker, sigId, {
        reason: 'Payment plan agreed',
      });
      expect(reinReq.status).toBe('pending_approval');

      const detail = await getSigDetail(tx, companyId, sigId, '2026-04-15');
      expect(Number(detail.postedInterest)).toBeGreaterThan(0);
    });
  });

  it('exposes ZERO confidential data on the public QR verification endpoint', async () => {
    await db.withSystemDb(async tx => {
      const agrRes = await tx.query<{ public_verify_ref: string; public_verify_token_hash: string }>(
        `SELECT public_verify_ref, public_verify_token_hash FROM customer_agreements WHERE company_id = $1 AND id = $2`,
        [companyId, executedV1AgreementId]
      );
      const ref = agrRes.rows[0].public_verify_ref;
      // Invalid token returns minimal not_found response with zero PII
      const res = await verifyPublicContract(tx, loadServerConfig(), ref, 'bad-token');
      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain('+265991000111');
      expect(serialized).not.toContain('head@chilumba.mw');
      expect(serialized).not.toContain('10.0.0.5');
      expect(serialized).not.toContain('1000000');
      expect(serialized).not.toContain('otp');
    });
  });

  it('grants least-privilege permissions for SIG, interest posting, and legal approval', () => {
    expect(hasPermission('Administrator', 'contracts:legal:approve')).toBe(true);
    expect(hasPermission('Accountant', 'contracts:legal:approve')).toBe(false);
    expect(hasPermission('Accountant', 'contracts:interest:post')).toBe(true);
    expect(hasPermission('Bookkeeper', 'contracts:interest:post')).toBe(false);
    expect(hasPermission('Bookkeeper', 'contracts:sig:manage')).toBe(true);
    expect(hasPermission('Read-Only', 'contracts:sig:manage')).toBe(false);
  });
});
