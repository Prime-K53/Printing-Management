import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware, getClientIp } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { rateLimit } from '../rateLimiter.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError, type ActorContext } from '../services/accountingEngine.ts';
import {
  amendOrRenewAgreement,
  checkCustomerContractCompliance,
  createAgreementFromCustomer,
  createTemplate,
  createTemplateVersion,
  getAgreementDetail,
  getAgreementPdfBuffer,
  getPublicSigningSession,
  issueSigningLink,
  listAgreements,
  listOverrides,
  listPolicies,
  listTemplates,
  recordAdminVerification,
  recordPublicContractViewed,
  requestSigningOtp,
  revokeSigningLink,
  submitCustomerSignature,
  submitInternalPartySignature,
  terminateAgreement,
  upsertPolicy,
  verifyExecutedPdfIntegrity,
  verifyPublicContract,
  verifySigningOtp,
} from '../services/customerAgreementService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function handleError(res: Response, err: unknown) {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  if (pgCode === '23505') {
    return res.status(409).json({ error: 'A duplicate contract record already exists' });
  }
  if (pgCode === '23503' || pgCode === '23514' || pgCode === '22P02') {
    return res.status(400).json({ error: (err as any)?.message || 'Invalid contract input' });
  }
  console.error('customerAgreementRoutes error:', (err as any)?.message || String(err));
  return res.status(500).json({ error: 'Internal contract service error' });
}

function inferRequestBaseUrl(req: Request): string {
  if (process.env.APP_URL && /^https?:\/\//i.test(process.env.APP_URL)) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.get('host') || '').trim();
  return host ? `${proto}://${host}` : '';
}

export function renderPublicContractVerifyPageHandler(db: ServerDatabase) {
  return async (req: Request, res: Response) => {
    const ref = String(req.query.ref || '').trim();
    const tok = String(req.query.tok || '').trim();

    try {
      const result = await db.withSystemDb(tx => verifyPublicContract(tx, db.config, ref, tok));
      const isAuthentic = result.valid && result.verificationStatus === 'authentic_executed';
      const badgeColor = isAuthentic
        ? '#065f46'
        : result.verificationStatus === 'integrity_mismatch'
        ? '#991b1b'
        : '#92400e';
      const badgeBg = isAuthentic
        ? '#ecfdf5'
        : result.verificationStatus === 'integrity_mismatch'
        ? '#fef2f2'
        : '#fffbeb';
      const statusLabel = isAuthentic
        ? 'AUTHENTIC EXECUTED CONTRACT'
        : result.verificationStatus === 'integrity_mismatch'
        ? 'INTEGRITY CHECK FAILED — DO NOT RELY ON COPY'
        : result.verificationStatus === 'not_found'
        ? 'CONTRACT NOT FOUND OR INVALID TOKEN'
        : String(result.verificationStatus || 'UNVERIFIED').replace(/_/g, ' ').toUpperCase();

      const rows =
        'contractReference' in result
          ? [
              ['Contract Reference', result.contractReference],
              ['Document Type', result.documentType],
              ['Version', result.versionLabel],
              ['Supplier', result.companyName],
              ['Customer / School', result.customerName],
              ['Current Status', String(result.status || '').toUpperCase()],
              ['Integrity Check', String(result.integrityStatus || '').toUpperCase()],
              ['Effective Date', result.effectiveDate || '—'],
              ['Expiry Date', result.expiryDate || 'Open-ended'],
              ['Executed (UTC)', result.executedAt || 'Not executed'],
              ['Verification Ref', result.verificationRef || '—'],
            ]
          : [['Status', 'No matching executed contract could be verified with the provided QR link.']];

      const tableRowsHtml = rows
        .map(
          ([k, v]) =>
            `<tr><th style="text-align:left;padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;font-size:13px;width:38%;">${escapeHtml(
              k
            )}</th><td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:600;">${escapeHtml(
              v
            )}</td></tr>`
        )
        .join('');

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(isAuthentic ? 200 : result.verificationStatus === 'not_found' ? 404 : 200).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Prime Printing — Contract Verification</title>
</head>
<body style="margin:0;padding:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:600px;margin:24px auto;background:#fff;border:1px solid #cbd5e1;border-radius:12px;overflow:hidden;box-shadow:0 4px 16px rgba(15,23,42,.06);">
    <div style="background:#0f4c81;color:#fff;padding:20px 24px;">
      <div style="font-size:18px;font-weight:700;letter-spacing:.3px;">Prime Printing Service</div>
      <div style="font-size:12px;opacity:.85;margin-top:2px;">Official Contract Authenticity Verification</div>
    </div>
    <div style="padding:20px 24px;">
      <div style="background:${badgeBg};color:${badgeColor};border:1px solid ${badgeColor}33;border-radius:8px;padding:12px 14px;font-weight:700;font-size:13px;letter-spacing:.3px;margin-bottom:18px;">
        ${escapeHtml(statusLabel)}
      </div>
      <table style="width:100%;border-collapse:collapse;">
        ${tableRowsHtml}
      </table>
      <p style="margin-top:18px;font-size:11.5px;color:#64748b;line-height:1.5;">
        For privacy and security, phone numbers, email addresses, IP addresses, OTP records, GPS coordinates, account balances, and PDF files are never disclosed on this public verification page.
      </p>
    </div>
  </div>
</body>
</html>`);
    } catch {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(503).send('<!doctype html><html><body><h1>Verification service temporarily unavailable</h1></body></html>');
    }
  };
}

export function createPublicCustomerAgreementRoutes(db: ServerDatabase): Router {
  const router = Router();

  const publicVerifyLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: db.config.isProduction ? 60 : 2000,
  });
  const publicSignLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: db.config.isProduction ? 45 : 2000,
  });
  const otpRequestLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: db.config.isProduction ? 10 : 500,
  });

  // Minimal non-sensitive public QR verification JSON
  router.get('/public/contracts/verify', publicVerifyLimiter, async (req: Request, res: Response) => {
    try {
      const ref = String(req.query.ref || '').trim();
      const tok = String(req.query.tok || '').trim();
      const result = await db.withSystemDb(tx => verifyPublicContract(tx, db.config, ref, tok));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(result.verificationStatus === 'not_found' ? 404 : 200).json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Public signing page data (no ERP login required; token validated server-side)
  router.get('/public/contracts/sign/:token', publicSignLimiter, async (req: Request, res: Response) => {
    try {
      const data = await db.withSystemDb(tx =>
        getPublicSigningSession(tx, String(req.params.token), getClientIp(req), req.get('user-agent') || null)
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/public/contracts/sign/:token/view', publicSignLimiter, async (req: Request, res: Response) => {
    try {
      const data = await db.withSystemDb(tx =>
        recordPublicContractViewed(tx, String(req.params.token), getClientIp(req), req.get('user-agent') || null)
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/public/contracts/sign/:token/otp/request', otpRequestLimiter, async (req: Request, res: Response) => {
    try {
      const data = await db.withSystemDb(tx =>
        requestSigningOtp(tx, db.config, String(req.params.token), {
          phone: req.body?.phone,
          channel: req.body?.channel === 'whatsapp' ? 'whatsapp' : 'sms',
          ipAddress: getClientIp(req),
          userAgent: req.get('user-agent') || null,
        })
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/public/contracts/sign/:token/otp/verify', publicSignLimiter, async (req: Request, res: Response) => {
    try {
      const data = await db.withSystemDb(tx =>
        verifySigningOtp(
          tx,
          String(req.params.token),
          String(req.body?.code || ''),
          getClientIp(req),
          req.get('user-agent') || null
        )
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/public/contracts/sign/:token/submit', publicSignLimiter, async (req: Request, res: Response) => {
    try {
      const data = await db.withSystemDb(tx =>
        submitCustomerSignature(tx, db.config, String(req.params.token), {
          fullLegalName: req.body?.fullLegalName,
          positionTitle: req.body?.positionTitle,
          signatoryRole: req.body?.signatoryRole,
          roleOtherDescription: req.body?.roleOtherDescription,
          institutionName: req.body?.institutionName,
          phone: req.body?.phone,
          email: req.body?.email,
          authorityConfirmed: Boolean(req.body?.authorityConfirmed),
          termsAccepted: Boolean(req.body?.termsAccepted),
          esignConsentAccepted: Boolean(req.body?.esignConsentAccepted),
          signatureDataUrl: req.body?.signatureDataUrl,
          typedSignatureName: req.body?.typedSignatureName,
          clientDeviceTime: req.body?.clientDeviceTime,
          gpsPermissionStatus: req.body?.gpsPermissionStatus,
          gpsLatitude: req.body?.gpsLatitude,
          gpsLongitude: req.body?.gpsLongitude,
          gpsAccuracyM: req.body?.gpsAccuracyM,
          baseUrl: inferRequestBaseUrl(req),
          ipAddress: getClientIp(req),
          userAgent: req.get('user-agent') || null,
        })
      );
      return res.status(201).json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}

export function createCustomerAgreementRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission, rejectCrossCompanyParams } = createAuthMiddleware(db);

  // Templates
  router.get(
    '/customer-contracts/templates',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:read'),
    async (req: Request, res: Response) => {
      try {
        const templates = await db.withCompanyDb(req.auth!.companyId, tx =>
          listTemplates(tx, req.auth!.companyId)
        );
        return res.json({ templates });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/templates',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:templates:manage'),
    async (req: Request, res: Response) => {
      try {
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          createTemplate(tx, req.auth!.companyId, toActor(req), req.body || {})
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/templates/:templateId/versions',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:templates:manage'),
    async (req: Request, res: Response) => {
      try {
        const templateId = Number(req.params.templateId);
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          createTemplateVersion(tx, req.auth!.companyId, toActor(req), templateId, req.body || {})
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // Policies
  router.get(
    '/customer-contracts/policies',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:read'),
    async (req: Request, res: Response) => {
      try {
        const policies = await db.withCompanyDb(req.auth!.companyId, tx =>
          listPolicies(tx, req.auth!.companyId)
        );
        return res.json({ policies });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/policies',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:policies:manage'),
    async (req: Request, res: Response) => {
      try {
        const policy = await db.withCompanyDb(req.auth!.companyId, tx =>
          upsertPolicy(tx, req.auth!.companyId, toActor(req), req.body || {})
        );
        return res.status(req.body?.id ? 200 : 201).json({ policy });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // Overrides audit log
  router.get(
    '/customer-contracts/overrides',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:audit:read'),
    async (req: Request, res: Response) => {
      try {
        const overrides = await db.withCompanyDb(req.auth!.companyId, tx =>
          listOverrides(tx, req.auth!.companyId)
        );
        return res.json({ overrides });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // Compliance check endpoint (used by Quote/Sales Order/Invoice screens)
  router.get(
    '/customer-contracts/compliance/:customerId',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:read'),
    async (req: Request, res: Response) => {
      try {
        const customerId = Number(req.params.customerId);
        const actionType = (String(req.query.actionType || 'invoice') as
          | 'quote'
          | 'sales_order'
          | 'invoice'
          | 'cash_sale');
        const branchId = req.query.branchId ? Number(req.query.branchId) : null;
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          checkCustomerContractCompliance(tx, req.auth!.companyId, customerId, {
            actionType,
            branchId,
            canOverride: hasPermission(req.auth!.role, 'contracts:override_supply'),
          })
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // Agreements CRUD & Lifecycle
  router.get(
    '/customer-contracts',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:read'),
    async (req: Request, res: Response) => {
      try {
        const customerId = req.query.customerId ? Number(req.query.customerId) : null;
        const branchId = req.query.branchId ? Number(req.query.branchId) : null;
        const status = req.query.status ? String(req.query.status) : null;
        const search = req.query.search ? String(req.query.search) : null;
        const agreements = await db.withCompanyDb(req.auth!.companyId, tx =>
          listAgreements(tx, req.auth!.companyId, { customerId, branchId, status, search })
        );
        return res.json({ agreements });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:write'),
    async (req: Request, res: Response) => {
      try {
        const agreement = await db.withCompanyDb(req.auth!.companyId, tx =>
          createAgreementFromCustomer(tx, req.auth!.companyId, toActor(req), {
            customerId: Number(req.body?.customerId),
            branchId: req.body?.branchId ? Number(req.body.branchId) : null,
            templateId: req.body?.templateId ? Number(req.body.templateId) : null,
            templateVersionId: req.body?.templateVersionId ? Number(req.body.templateVersionId) : null,
            supplyArrangement: req.body?.supplyArrangement,
            effectiveDate: req.body?.effectiveDate || null,
            expiryDate: req.body?.expiryDate || null,
            estimatedValue: req.body?.estimatedValue != null ? Number(req.body.estimatedValue) : null,
            latePaymentFeePct: req.body?.latePaymentFeePct != null ? Number(req.body.latePaymentFeePct) : null,
            requireSupplierCountersign: req.body?.requireSupplierCountersign,
            requireWitness: req.body?.requireWitness,
            requireOtpVerification: req.body?.requireOtpVerification,
            requireAdminVerification: req.body?.requireAdminVerification,
            gpsPolicy: req.body?.gpsPolicy,
            publicDiscloseCustomerName: req.body?.publicDiscloseCustomerName,
            ipAddress: getClientIp(req),
            userAgent: req.get('user-agent') || null,
          })
        );
        return res.status(201).json({ agreement });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/customer-contracts/:id',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:read'),
    async (req: Request, res: Response) => {
      try {
        const agreement = await db.withCompanyDb(req.auth!.companyId, tx =>
          getAgreementDetail(tx, req.auth!.companyId, Number(req.params.id))
        );
        return res.json({ agreement });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/:id/send-link',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:write'),
    async (req: Request, res: Response) => {
      try {
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          issueSigningLink(tx, db.config, req.auth!.companyId, toActor(req), Number(req.params.id), {
            recipientPhone: req.body?.recipientPhone,
            recipientEmail: req.body?.recipientEmail,
            expiryHours: req.body?.expiryHours ? Number(req.body.expiryHours) : null,
            dispatchChannel: req.body?.dispatchChannel || 'link',
            baseUrl: inferRequestBaseUrl(req),
            ipAddress: getClientIp(req),
            userAgent: req.get('user-agent') || null,
          })
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/:id/links/:linkId/revoke',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:write'),
    async (req: Request, res: Response) => {
      try {
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          revokeSigningLink(
            tx,
            req.auth!.companyId,
            toActor(req),
            Number(req.params.id),
            Number(req.params.linkId),
            getClientIp(req),
            req.get('user-agent') || null
          )
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/:id/admin-verify',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:verify_admin'),
    async (req: Request, res: Response) => {
      try {
        const agreement = await db.withCompanyDb(req.auth!.companyId, tx =>
          recordAdminVerification(
            tx,
            db.config,
            req.auth!.companyId,
            toActor(req),
            Number(req.params.id),
            req.body?.note || null,
            inferRequestBaseUrl(req),
            getClientIp(req),
            req.get('user-agent') || null
          )
        );
        return res.json({ agreement });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/:id/countersign',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:countersign'),
    async (req: Request, res: Response) => {
      try {
        const agreement = await db.withCompanyDb(req.auth!.companyId, tx =>
          submitInternalPartySignature(
            tx,
            db.config,
            req.auth!.companyId,
            toActor(req),
            Number(req.params.id),
            'supplier',
            {
              fullLegalName: req.body?.fullLegalName,
              positionTitle: req.body?.positionTitle,
              signatureDataUrl: req.body?.signatureDataUrl,
              typedSignatureName: req.body?.typedSignatureName,
              baseUrl: inferRequestBaseUrl(req),
              ipAddress: getClientIp(req),
              userAgent: req.get('user-agent') || null,
            }
          )
        );
        return res.json({ agreement });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/:id/witness-sign',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:write'),
    async (req: Request, res: Response) => {
      try {
        const agreement = await db.withCompanyDb(req.auth!.companyId, tx =>
          submitInternalPartySignature(
            tx,
            db.config,
            req.auth!.companyId,
            toActor(req),
            Number(req.params.id),
            'witness',
            {
              fullLegalName: req.body?.fullLegalName,
              positionTitle: req.body?.positionTitle,
              signatureDataUrl: req.body?.signatureDataUrl,
              typedSignatureName: req.body?.typedSignatureName,
              baseUrl: inferRequestBaseUrl(req),
              ipAddress: getClientIp(req),
              userAgent: req.get('user-agent') || null,
            }
          )
        );
        return res.json({ agreement });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/:id/terminate',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:policies:manage'),
    async (req: Request, res: Response) => {
      try {
        const agreement = await db.withCompanyDb(req.auth!.companyId, tx =>
          terminateAgreement(
            tx,
            req.auth!.companyId,
            toActor(req),
            Number(req.params.id),
            req.body?.reason,
            getClientIp(req),
            req.get('user-agent') || null
          )
        );
        return res.json({ agreement });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-contracts/:id/amend-or-renew',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('contracts:write'),
    async (req: Request, res: Response) => {
      try {
        const agreement = await db.withCompanyDb(req.auth!.companyId, tx =>
          amendOrRenewAgreement(tx, req.auth!.companyId, toActor(req), Number(req.params.id), {
            mode: req.body?.mode === 'renew' ? 'renew' : 'amend',
            reason: String(req.body?.reason || 'Renewal/amendment'),
            effectiveDate: req.body?.effectiveDate || null,
            expiryDate: req.body?.expiryDate || null,
            latePaymentFeePct: req.body?.latePaymentFeePct != null ? Number(req.body.latePaymentFeePct) : null,
            ipAddress: getClientIp(req),
            userAgent: req.get('user-agent') || null,
          })
        );
        return res.status(201).json({ agreement });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/customer-contracts/:id/pdf',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:read'),
    async (req: Request, res: Response) => {
      try {
        const pdf = await db.withCompanyDb(req.auth!.companyId, tx =>
          getAgreementPdfBuffer(
            tx,
            db.config,
            req.auth!.companyId,
            Number(req.params.id),
            inferRequestBaseUrl(req)
          )
        );
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
        res.setHeader('X-Content-SHA256', pdf.sha256);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(pdf.buffer);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/customer-contracts/:id/verify-integrity',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('contracts:read'),
    async (req: Request, res: Response) => {
      try {
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          verifyExecutedPdfIntegrity(tx, db.config, req.auth!.companyId, Number(req.params.id))
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
