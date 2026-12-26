import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { Transaction } from '@electric-sql/pglite';
import * as documentQrService from '../services/documentQrService.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import { rateLimit } from '../rateLimiter.ts';
import {
  buildPublicVerificationProjection,
  resolveDocumentRegistryEntry,
} from '../../shared/documentRegistry.ts';
import { renderPublicVerifyHtml } from './publicVerifyCertificateTemplate.ts';

function handleError(
  res: Response,
  err: unknown,
  opts?: { html?: boolean; verifyEndpoint?: boolean; doc?: string; num?: string }
): Response {
  if (err instanceof documentQrService.VerificationUnavailableError) {
    const unavailableProjection = {
      ...buildPublicVerificationProjection({
        valid: false,
        verificationState: 'verification_unavailable',
        status: 'verification_unavailable',
        integrityStatus: 'unavailable',
      }),
      error: err.message,
      code: err.code,
    };
    if (opts?.html) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res
        .status(503)
        .send(renderPublicVerifyHtml(unavailableProjection, 'Document Verification', { doc: opts.doc, num: opts.num }));
    }
    return res.status(503).json(unavailableProjection);
  }
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Document QR Route Error]', err);
  if (opts?.html || opts?.verifyEndpoint) {
    const unavailableProjection = {
      ...buildPublicVerificationProjection({
        valid: false,
        verificationState: 'verification_unavailable',
        status: 'verification_unavailable',
        integrityStatus: 'unavailable',
      }),
      error: 'Document verification service is temporarily unavailable',
      code: 'VERIFICATION_UNAVAILABLE',
    };
    if (opts?.html) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res
        .status(503)
        .send(renderPublicVerifyHtml(unavailableProjection, 'Document Verification', { doc: opts.doc, num: opts.num }));
    }
    return res.status(503).json(unavailableProjection);
  }
  return res.status(500).json({ error: 'Internal server error' });
}

export function renderPublicVerifyPageHandler(db: ServerDatabase) {
  return async (req: Request, res: Response) => {
    const doc = req.query.doc ? String(req.query.doc).trim() : undefined;
    const num = req.query.num ? String(req.query.num).trim() : undefined;
    try {
      const token = String(req.params.token || req.query.tok || '').trim();
      if (!token) {
        const html = renderPublicVerifyHtml(
          buildPublicVerificationProjection({
            valid: false,
            verificationState: 'invalid',
            status: 'missing_token',
            integrityStatus: 'not_applicable',
          }),
          'Document Verification',
          { doc, num }
        );
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(400).send(html);
      }

      const result = await db.withSystemDb((tx: Transaction) =>
        documentQrService.verifyQrToken(tx, token)
      );
      const companyName = result.companyName || 'Prime PRINTING';
      const html = renderPublicVerifyHtml(result, companyName, { doc, num });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(html);
    } catch (err) {
      return handleError(res, err, { html: true, doc, num });
    }
  };
}

export function createDocumentQrRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  const publicVerifyHandler = renderPublicVerifyPageHandler(db);
  const publicLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: db.config.isProduction ? 90 : 2000,
  });

  // POST /documents/qr/ensure — Universal shared QR preparation endpoint for all registered PDF document types
  router.post(
    '/documents/qr/ensure',
    requireAuth,
    requireEntitlement('documents.qr'),
    csrfProtection,
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const body = req.body || {};
        const rawKind = String(body.documentKind || body.docType || '').trim();
        const entry = resolveDocumentRegistryEntry(rawKind);
        if (!entry) {
          return res.status(400).json({ error: `Unsupported document kind '${rawKind}'` });
        }

        const { hasPermission } = await import('../permissions.ts');
        const allowed =
          hasPermission(auth.role, 'documents:qr:manage') ||
          hasPermission(auth.role, 'attachments:read') ||
          (entry.category === 'purchasing' && hasPermission(auth.role, 'bills:read')) ||
          (entry.category === 'payroll' && hasPermission(auth.role, 'payroll:read')) ||
          (entry.category === 'examinations' && hasPermission(auth.role, 'exams:view'));
        if (!allowed) {
          return res.status(403).json({ error: 'Insufficient permission to prepare verification QR' });
        }

        const docNum = body.documentNumber != null ? String(body.documentNumber).trim() : '';
        let documentId = Number(body.documentId || 0);
        let isSnapshot = Boolean(body.snapshot) || !Number.isInteger(documentId) || documentId <= 0;
        if (isSnapshot) {
          if (!docNum) {
            return res.status(400).json({
              error: 'documentNumber is required when issuing a QR token for a snapshot document',
            });
          }
          documentId = documentQrService.computeSnapshotKeyId(entry.kind, docNum);
          // Snapshot previews (caller knows the document number but sent no
          // backend id) must still resolve the stored record when one exists,
          // so the token carries the authoritative content hash that drives
          // the printed fingerprint and verify-page integrity check. Table /
          // column identifiers come from the static registry, never the body.
          if (entry.authoritativeTable && entry.numberColumn) {
            try {
              const idColumn = entry.idColumn || 'id';
              const found = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
                if (entry.lookupStrategy === 'db_table') {
                  return tx.query<{ id: number }>(
                    `SELECT "${idColumn}" AS id FROM "${entry.authoritativeTable}" WHERE company_id = $1 AND "${entry.numberColumn}" = $2 LIMIT 1`,
                    [auth.companyId, docNum],
                  );
                }
                if (entry.kind === 'contract_completion_receipt') {
                  const byNum = await tx.query<{ id: number }>(
                    `SELECT id FROM contract_assessment_milestones WHERE company_id = $1 AND completion_receipt_number = $2 LIMIT 1`,
                    [auth.companyId, docNum],
                  );
                  if (byNum.rows.length > 0) return byNum;
                  const match = /^CR-(?:CTR-)?(.+?)-(\d+)$/i.exec(docNum);
                  if (match) {
                    const numTail = match[1];
                    const seq = Number(match[2]);
                    return tx.query<{ id: number }>(
                      `SELECT m.id
                         FROM contract_assessment_milestones m
                         JOIN printing_contracts pc ON pc.company_id = m.company_id AND pc.id = m.contract_id
                        WHERE m.company_id = $1
                          AND m.assessment_number = $2
                          AND (pc.contract_number = $3 OR pc.contract_number = ('CTR-' || $3))
                        LIMIT 1`,
                      [auth.companyId, seq, numTail],
                    );
                  }
                }
                return { rows: [] as Array<{ id: number }> };
              });
              const realId = Number(found.rows[0]?.id);
              if (Number.isInteger(realId) && realId > 0) {
                documentId = realId;
                isSnapshot = false;
              }
            } catch {
              // Fall back to the snapshot identity (e.g. unsynced draft).
            }
          }
        }

        const baseUrl = String(body.baseUrl || `${req.protocol}://${req.get('host') || ''}` || '').replace(
          /\/+$/,
          ''
        );

        const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          documentQrService.ensureQrToken(tx, auth.companyId, entry.kind, documentId, {
            version: body.version,
            contentHash: body.contentHash,
            baseUrl,
            docType: body.docType,
            documentNumber: docNum || undefined,
            issueDate: body.issueDate ? String(body.issueDate) : undefined,
            snapshot: isSnapshot,
            metadata:
              body.metadata && typeof body.metadata === 'object' ? body.metadata : undefined,
          })
        );
        return res.status(result.reused ? 200 : 201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // POST /documents/:kind/:id/qr — generate / reuse persistent QR code
  router.post(
    '/documents/:kind/:id/qr',
    requireAuth,
    requireEntitlement('documents.qr'),
    requirePermission('documents:qr:manage'),
    csrfProtection,
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const documentKind = req.params.kind;
        const entry = resolveDocumentRegistryEntry(documentKind);
        if (!entry) {
          return res.status(400).json({ error: `Unsupported document kind '${documentKind}'` });
        }
        const documentId = parsePositiveIntParam(req.params.id, 'document id');
        const baseUrl = String(
          req.body?.baseUrl || `${req.protocol}://${req.get('host') || ''}` || ''
        ).replace(/\/+$/, '');
        const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          documentQrService.ensureQrToken(tx, auth.companyId, documentKind, documentId, {
            version: req.body?.version,
            contentHash: req.body?.contentHash,
            baseUrl,
            docType: req.body?.docType,
            documentNumber: req.body?.documentNumber,
            issueDate: req.body?.issueDate,
          })
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // GET /qr-verify/:token — verify document authenticity (public, rate-limited, safe fields only)
  router.get('/qr-verify/:token', publicLimiter, async (req: Request, res: Response) => {
    try {
      const token = req.params.token;
      const result = await db.withSystemDb((tx: Transaction) =>
        documentQrService.verifyQrToken(tx, token)
      );
      return res.json(buildPublicVerificationProjection(result));
    } catch (err) {
      return handleError(res, err, { verifyEndpoint: true });
    }
  });

  // GET /qr-verify/:token/page — branded public verification page (safe fields only)
  router.get('/qr-verify/:token/page', publicLimiter, publicVerifyHandler);

  // POST /documents/:kind/:id/qr/revoke — revoke QR code
  router.post(
    '/documents/:kind/:id/qr/revoke',
    requireAuth,
    requireEntitlement('documents.qr'),
    requirePermission('documents:qr:manage'),
    csrfProtection,
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const documentKind = req.params.kind;
        const documentId = parsePositiveIntParam(req.params.id, 'document id');
        await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          documentQrService.revokeQrToken(tx, auth.companyId, documentKind, documentId)
        );
        return res.json({ revoked: true });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}