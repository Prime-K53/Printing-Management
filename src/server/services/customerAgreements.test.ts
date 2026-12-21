// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import QRCode from 'qrcode';
import { createServerDatabase, type ServerDatabase } from '../db.ts';
import { loadServerConfig } from '../config.ts';
import type { ActorContext } from './accountingEngine.ts';
import { hasPermission } from '../permissions.ts';
import {
  amendOrRenewAgreement,
  checkCustomerContractCompliance,
  createAgreementFromCustomer,
  ensureDefaultPaymentAgreementTemplateAndPolicies,
  getAgreementDetail,
  getAgreementPdfBuffer,
  getPublicSigningSession,
  issueSigningLink,
  listAgreements,
  listOverrides,
  listPolicies,
  listTemplates,
  recordAdminVerification,
  requestSigningOtp,
  revokeSigningLink,
  submitCustomerSignature,
  submitInternalPartySignature,
  terminateAgreement,
  verifyExecutedPdfIntegrity,
  verifyPublicContract,
  verifySigningOtp,
} from './customerAgreementService.ts';

let VALID_PNG_DATA_URL = '';

describe('Customer Contract Management & Secure Digital Signing — PGlite integration suite', () => {
  let db: ServerDatabase;
  let companyId: number;
  let adminActor: ActorContext;
  let bookkeeperActor: ActorContext;
  let schoolId: number;
  let deptId: number;
  let cashCustomerId: number;
  let branchAId: number;
  let branchBId: number;

  beforeAll(async () => {
    VALID_PNG_DATA_URL = await QRCode.toDataURL('prime-printing-test-signature', {
      width: 140,
      margin: 1,
    });
    const config = loadServerConfig();
    db = await createServerDatabase(config, { inMemory: true, seedDemo: true });

    await db.withSystemDb(async tx => {
      const cRes = await tx.query<{ id: number }>(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`);
      companyId = Number(cRes.rows[0].id);

      const uRes = await tx.query<{ id: number; username: string }>(
        `SELECT id, username FROM users ORDER BY id ASC LIMIT 1`
      );
      adminActor = {
        userId: Number(uRes.rows[0].id),
        username: uRes.rows[0].username,
        role: 'Administrator',
      };
      bookkeeperActor = {
        userId: Number(uRes.rows[0].id),
        username: uRes.rows[0].username,
        role: 'Bookkeeper',
      };

      const distRes = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'DDZ', 'Dedza', 'Central') RETURNING id`,
        [companyId]
      );
      const testDistrictId = Number(distRes.rows[0].id);
      const zoneRes = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'MTK', 'Mtakataka Zone') RETURNING id`,
        [companyId, testDistrictId]
      );
      const testZoneId = Number(zoneRes.rows[0].id);

      const sRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, customer_type, phone, email, billing_address, account_role, district_id, zone_id, location_verified_at)
         VALUES ($1, 'Grace Banda', 'Mtakataka Secondary School', 'school', '+265991234567', 'head@mtakataka.mw', 'P.O. Box 12, Mtakataka', 'parent_school', $2, $3, NOW())
         RETURNING id`,
        [companyId, testDistrictId, testZoneId]
      );
      schoolId = Number(sRes.rows[0].id);

      const dRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, customer_type, phone, account_role, school_parent_customer_id, department_code, district_id, zone_id, location_verified_at)
         VALUES ($1, 'Science Head', 'Mtakataka Secondary — Science Dept', 'school', '+265991111222', 'department', $2, 'SCI', $3, $4, NOW())
         RETURNING id`,
        [companyId, schoolId, testDistrictId, testZoneId]
      );
      deptId = Number(dRes.rows[0].id);

      const cashRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, customer_type, phone, account_role)
         VALUES ($1, 'Walk-in Buyer', 'Cash Walk-in Buyer', 'individual', '+265888000111', 'standalone')
         RETURNING id`,
        [companyId]
      );
      cashCustomerId = Number(cashRes.rows[0].id);

      const bARes = await tx.query<{ id: number }>(
        `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
         VALUES ($1, $2, 'Main Campus', 'MAIN') RETURNING id`,
        [companyId, schoolId]
      );
      branchAId = Number(bARes.rows[0].id);

      const bBRes = await tx.query<{ id: number }>(
        `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
         VALUES ($1, $2, 'Girls Wing', 'GIRL') RETURNING id`,
        [companyId, schoolId]
      );
      branchBId = Number(bBRes.rows[0].id);
    });
  }, 60_000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it('seeds default Payment Agreement template (16 sections) and policies idempotently with Section 4.4 legal flag', async () => {
    await db.withCompanyDb(companyId, async tx => {
      await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId, adminActor.userId);
      await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId, adminActor.userId);

      const templates = await listTemplates(tx, companyId);
      expect(templates.length).toBeGreaterThanOrEqual(1);
      const pay = templates.find(t => t.code === 'PAYMENT_AGREEMENT_SIG');
      expect(pay).toBeDefined();
      const v1 = pay!.versions.find((v: any) => v.versionLabel === 'v1.0');
      expect(v1).toBeUndefined();
      const v2 = pay!.versions.find((v: any) => v.versionLabel === 'v2.0');
      expect(v2).toBeDefined();
      expect(v2!.isPublished).toBe(true);
      expect(v2!.isDefaultTemplate).toBe(true);
      expect(v2!.legalApprovalStatus).toBe('lawyer_approved');
      expect(v2!.latePaymentLegalReviewFlag).toBe(false);
      expect(v2!.interestRateAnnualPct).toBe(20);

      const policies = await listPolicies(tx, companyId);
      expect(policies.some(p => p.customerType === 'school' && p.supplyArrangement === 'pay_forward_sig' && !p.requiresExecutedContract)).toBe(true);
      expect(policies.some(p => p.customerType === 'school' && p.supplyArrangement === 'deferred_credit' && p.requiresExecutedContract)).toBe(true);
      expect(policies.some(p => p.supplyArrangement === 'cash' && !p.requiresExecutedContract)).toBe(true);
    });
  });

  it('enforces granular contract permissions across roles', () => {
    expect(hasPermission('Administrator', 'contracts:policies:manage')).toBe(true);
    expect(hasPermission('Administrator', 'contracts:override_supply')).toBe(true);
    expect(hasPermission('Accountant', 'contracts:countersign')).toBe(true);
    expect(hasPermission('Bookkeeper', 'contracts:write')).toBe(true);
    expect(hasPermission('Bookkeeper', 'contracts:override_supply')).toBe(false);
    expect(hasPermission('Read-Only', 'contracts:write')).toBe(false);
    expect(hasPermission('Read-Only', 'contracts:read')).toBe(true);
  });

  it('allows uncontracted school Pay Forward (SIG) supply and cash sales while blocking uncontracted deferred credit supply', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const schoolSigAllowed = await checkCustomerContractCompliance(tx, companyId, schoolId, {
        actionType: 'invoice',
        supplyArrangement: 'pay_forward_sig',
      });
      expect(schoolSigAllowed.allowed).toBe(true);
      expect(schoolSigAllowed.complianceStatus).toBe('not_required');

      const schoolDeferredBlocked = await checkCustomerContractCompliance(tx, companyId, schoolId, {
        actionType: 'invoice',
        supplyArrangement: 'deferred_credit',
      });
      expect(schoolDeferredBlocked.allowed).toBe(false);
      expect(schoolDeferredBlocked.complianceStatus).toBe('missing_contract');

      const cashAllowed = await checkCustomerContractCompliance(tx, companyId, cashCustomerId, {
        actionType: 'cash_sale',
      });
      expect(cashAllowed.allowed).toBe(true);
      expect(cashAllowed.complianceStatus).toBe('not_required');

      // Ordinary cash sale even for a school must NOT be blocked
      const schoolCashAllowed = await checkCustomerContractCompliance(tx, companyId, schoolId, {
        actionType: 'cash_sale',
      });
      expect(schoolCashAllowed.allowed).toBe(true);
    });
  });

  it('creates draft agreement, generates valid Draft PDF, manages signing links, OTP, full multi-party execution, Executed PDF, QR verification & tamper detection', async () => {
    let agreementId = 0;
    let rawToken = '';
    let sentOtp = '';
    let verifyRef = '';
    let rawVerifyToken = '';

    await db.withCompanyDb(companyId, async tx => {
      const draft = await createAgreementFromCustomer(tx, companyId, adminActor, {
        customerId: schoolId,
        branchId: branchAId,
        supplyArrangement: 'pay_forward_sig',
        requireSupplierCountersign: true,
        requireWitness: true,
        requireOtpVerification: true,
        requireAdminVerification: true,
      });
      agreementId = draft.id;
      expect(draft.status).toBe('draft');
      expect(draft.sections.length).toBe(16);
      expect(draft.preamble).toContain('Mtakataka Secondary School');
      expect(draft.contentSha256).toHaveLength(64);

      // Draft PDF is a real binary PDF
      const draftPdf = await getAgreementPdfBuffer(tx, db.config, companyId, agreementId);
      expect(draftPdf.isExecuted).toBe(false);
      expect(draftPdf.buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');

      // Issue link #1 then revoke it
      const link1 = await issueSigningLink(tx, db.config, companyId, adminActor, agreementId, {
        dispatchChannel: 'link',
      });
      await revokeSigningLink(tx, companyId, adminActor, agreementId, link1.linkId);
      await expect(getPublicSigningSession(tx, link1.signingToken)).rejects.toThrow(/revoked/i);

      // Issue active link #2 (raw token NOT stored in DB)
      const link2 = await issueSigningLink(tx, db.config, companyId, adminActor, agreementId, {
        recipientPhone: '+265991234567',
        dispatchChannel: 'link',
      });
      rawToken = link2.signingToken;
      const dbHashRes = await tx.query<{ token_hash: string }>(
        `SELECT token_hash FROM customer_agreement_signing_links WHERE id = $1`,
        [link2.linkId]
      );
      expect(dbHashRes.rows[0].token_hash).not.toBe(rawToken);
      expect(dbHashRes.rows[0].token_hash).toHaveLength(64);

      // Open public signing session
      const session = await getPublicSigningSession(tx, rawToken, '196.1.2.3', 'Mozilla/5.0 Android Chrome/125.0');
      expect(session.contractReference).toBe(draft.contractReference);
      expect(session.otpVerified).toBe(false);

      // Reject customer signing before OTP verification
      await expect(
        submitCustomerSignature(tx, db.config, rawToken, {
          fullLegalName: 'Grace Banda',
          positionTitle: 'Headteacher',
          signatoryRole: 'Headteacher',
          authorityConfirmed: true,
          termsAccepted: true,
          esignConsentAccepted: true,
          signatureDataUrl: VALID_PNG_DATA_URL,
          typedSignatureName: 'Grace Banda',
        })
      ).rejects.toThrow(/OTP/i);

      // Request OTP via mock dispatcher (never logged)
      const otpRes = await requestSigningOtp(
        tx,
        db.config,
        rawToken,
        { phone: '+265991234567', channel: 'sms' },
        async payload => {
          sentOtp = payload.code;
          return { ok: true, status: 'sent' };
        }
      );
      expect(otpRes.sent).toBe(true);
      expect(sentOtp).toMatch(/^\d{6}$/);

      // Reject invalid OTP
      await expect(verifySigningOtp(tx, rawToken, '000000')).rejects.toThrow(/Invalid/i);

      // Verify valid OTP
      const verRes = await verifySigningOtp(tx, rawToken, sentOtp);
      expect(verRes.verified).toBe(true);

      // Reject missing consent checkbox
      await expect(
        submitCustomerSignature(tx, db.config, rawToken, {
          fullLegalName: 'Grace Banda',
          positionTitle: 'Headteacher',
          signatoryRole: 'Headteacher',
          authorityConfirmed: true,
          termsAccepted: false,
          esignConsentAccepted: true,
          signatureDataUrl: VALID_PNG_DATA_URL,
          typedSignatureName: 'Grace Banda',
        })
      ).rejects.toThrow(/accept/i);

      // Reject 'Other' role without description
      await expect(
        submitCustomerSignature(tx, db.config, rawToken, {
          fullLegalName: 'Grace Banda',
          positionTitle: 'Bursar',
          signatoryRole: 'Other',
          authorityConfirmed: true,
          termsAccepted: true,
          esignConsentAccepted: true,
          signatureDataUrl: VALID_PNG_DATA_URL,
          typedSignatureName: 'Grace Banda',
        })
      ).rejects.toThrow(/specify your role/i);

      // Reject bad signature payload
      await expect(
        submitCustomerSignature(tx, db.config, rawToken, {
          fullLegalName: 'Grace Banda',
          positionTitle: 'Headteacher',
          signatoryRole: 'Headteacher',
          authorityConfirmed: true,
          termsAccepted: true,
          esignConsentAccepted: true,
          signatureDataUrl: 'data:image/png;base64,notvalid',
          typedSignatureName: 'Grace Banda',
        })
      ).rejects.toThrow(/signature/i);

      // Valid customer signature with inaccurate GPS (>150m marked honestly)
      const custSigned = await submitCustomerSignature(tx, db.config, rawToken, {
        fullLegalName: 'Grace Banda',
        positionTitle: 'Headteacher',
        signatoryRole: 'Headteacher',
        authorityConfirmed: true,
        termsAccepted: true,
        esignConsentAccepted: true,
        signatureDataUrl: VALID_PNG_DATA_URL,
        typedSignatureName: 'Grace Banda',
        gpsPermissionStatus: 'granted',
        gpsLatitude: -14.23,
        gpsLongitude: 34.51,
        gpsAccuracyM: 420,
        ipAddress: '196.1.2.3',
        userAgent: 'Mozilla/5.0 Android Chrome/125.0',
      });
      expect(custSigned.ok).toBe(true);
      expect(custSigned.executed).toBe(false);
      expect(custSigned.status).toBe('partially_signed');
      expect(custSigned.signedAtLocal).toContain('Africa/Blantyre');

      // Duplicate signing via consumed link rejected
      await expect(getPublicSigningSession(tx, rawToken)).rejects.toThrow(/already been used/i);

      // Supplier countersignature
      const afterSupplier = await submitInternalPartySignature(
        tx,
        db.config,
        companyId,
        adminActor,
        agreementId,
        'supplier',
        {
          fullLegalName: 'Rhonald Chiwatu',
          positionTitle: 'Managing Director',
          signatureDataUrl: VALID_PNG_DATA_URL,
          typedSignatureName: 'Rhonald Chiwatu',
        }
      );
      expect(afterSupplier.status).toBe('partially_signed'); // still awaiting witness + admin verify

      // Witness signature
      const afterWitness = await submitInternalPartySignature(
        tx,
        db.config,
        companyId,
        adminActor,
        agreementId,
        'witness',
        {
          fullLegalName: 'James Phiri',
          positionTitle: 'Deputy Headteacher',
          signatureDataUrl: VALID_PNG_DATA_URL,
          typedSignatureName: 'James Phiri',
        }
      );
      expect(afterWitness.status).toBe('partially_signed'); // still awaiting admin verify

      // Admin verification triggers final execution + Executed PDF generation
      const executedDetail = await recordAdminVerification(
        tx,
        db.config,
        companyId,
        adminActor,
        agreementId,
        'Verified headteacher appointment letter'
      );
      expect(executedDetail.status).toBe('executed');
      expect(executedDetail.isLocked).toBe(true);
      expect(executedDetail.executedPdfSha256).toHaveLength(64);
      expect(executedDetail.executedAttachmentId).toBeGreaterThan(0);
      expect(executedDetail.publicVerifyUrl).toContain('/verify/contract?');
      verifyRef = executedDetail.contractReference;
      const urlObj = new URL(executedDetail.publicVerifyUrl!, 'http://localhost');
      rawVerifyToken = urlObj.searchParams.get('tok')!;

      // Honest GPS status check (420m > 150m → inaccurate)
      const custSigRow = executedDetail.signatories.find(s => s.partyType === 'customer');
      expect(custSigRow?.gpsPermissionStatus).toBe('inaccurate');

      // Executed PDF exists and passes integrity check
      const execPdf = await getAgreementPdfBuffer(tx, db.config, companyId, agreementId);
      expect(execPdf.isExecuted).toBe(true);
      expect(execPdf.buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');

      const integrity = await verifyExecutedPdfIntegrity(tx, db.config, companyId, agreementId);
      expect(integrity.integrityStatus).toBe('verified');
      expect(integrity.contentIntact).toBe(true);
      expect(integrity.pdfIntact).toBe(true);

      // Public verification returns ONLY minimal non-sensitive fields
      const pub = await verifyPublicContract(tx, db.config, verifyRef, rawVerifyToken);
      expect(pub.valid).toBe(true);
      expect(pub.verificationStatus).toBe('authentic_executed');
      expect((pub as any).phone).toBeUndefined();
      expect((pub as any).email).toBeUndefined();
      expect((pub as any).gpsLatitude).toBeUndefined();
      expect((pub as any).ipAddress).toBeUndefined();
      expect((pub as any).executedPdfUrl).toBeUndefined();

      // Supply compliance: pay_forward_sig is unrestricted; deferred_credit requires executed contract per customer account
      const schoolSigAllowed = await checkCustomerContractCompliance(tx, companyId, schoolId, {
        actionType: 'invoice',
        branchId: branchAId,
      });
      expect(schoolSigAllowed.allowed).toBe(true);

      const schoolCompliant = await checkCustomerContractCompliance(tx, companyId, schoolId, {
        actionType: 'invoice',
        supplyArrangement: 'deferred_credit',
        branchId: branchAId,
      });
      expect(schoolCompliant.allowed).toBe(true);
      expect(schoolCompliant.complianceStatus).toBe('compliant_executed');

      const deptStillBlocked = await checkCustomerContractCompliance(tx, companyId, deptId, {
        actionType: 'invoice',
        supplyArrangement: 'deferred_credit',
      });
      expect(deptStillBlocked.allowed).toBe(false);
      expect(deptStillBlocked.complianceStatus).toBe('missing_contract');

      // Branch-aware listing isolation
      const branchAList = await listAgreements(tx, companyId, { allowedBranchIds: [branchAId] });
      const branchBList = await listAgreements(tx, companyId, { allowedBranchIds: [branchBId] });
      expect(branchAList.some(a => a.id === agreementId)).toBe(true);
      expect(branchBList.some(a => a.id === agreementId)).toBe(false);

      // Authorized override succeeds & records audit row
      const overridden = await checkCustomerContractCompliance(tx, companyId, deptId, {
        actionType: 'invoice',
        supplyArrangement: 'deferred_credit',
        overrideReason: 'Emergency mock exam papers approved by Director',
        actor: adminActor,
        canOverride: true,
      });
      expect(overridden.allowed).toBe(true);
      expect(overridden.complianceStatus).toBe('overridden');
      const ovList = await listOverrides(tx, companyId);
      expect(ovList.length).toBeGreaterThanOrEqual(1);

      // Renewal creates new draft & marks old superseded
      const renewed = await amendOrRenewAgreement(tx, companyId, adminActor, agreementId, {
        mode: 'renew',
        reason: 'New academic year renewal',
      });
      expect(renewed.id).not.toBe(agreementId);
      expect(renewed.status).toBe('draft');
      const oldAfter = await getAgreementDetail(tx, companyId, agreementId);
      expect(oldAfter.status).toBe('superseded');

      // Termination requires mandatory reason
      await expect(terminateAgreement(tx, companyId, adminActor, renewed.id, '')).rejects.toThrow(/reason/i);
      const terminated = await terminateAgreement(tx, companyId, adminActor, renewed.id, 'School moved supplier');
      expect(terminated.status).toBe('terminated');

      // Tamper detection catches modified content hash
      await tx.query(
        `UPDATE customer_agreement_versions SET rendered_preamble = rendered_preamble || ' TAMPERED'
          WHERE company_id = $1 AND agreement_id = $2`,
        [companyId, agreementId]
      );
      const tampered = await verifyExecutedPdfIntegrity(tx, db.config, companyId, agreementId);
      expect(tampered.integrityStatus).toBe('tampered_or_mismatch');
      expect(tampered.contentIntact).toBe(false);
    });
  }, 60_000);

  it('enforces OTP rate limit of 5 requests per hour per signing link', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const draft = await createAgreementFromCustomer(tx, companyId, bookkeeperActor, {
        customerId: schoolId,
        supplyArrangement: 'pay_forward_sig',
      });
      const link = await issueSigningLink(tx, db.config, companyId, bookkeeperActor, draft.id, {
        recipientPhone: '+265991234567',
      });
      const noop = async () => ({ ok: true, status: 'sent' });
      for (let i = 0; i < 5; i++) {
        await requestSigningOtp(tx, db.config, link.signingToken, { channel: 'sms' }, noop);
      }
      await expect(
        requestSigningOtp(tx, db.config, link.signingToken, { channel: 'sms' }, noop)
      ).rejects.toThrow(/rate|limit/i);
    });
  });
});
