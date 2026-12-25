import { Router, Request, Response } from 'express';
import type { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import * as aiService from '../services/aiService.ts';
import * as redesignService from '../services/redesignService.ts';
import { renderExamHtml } from '../services/redesignRender.ts';
import { renderExamDocx, renderExamPdf } from '../services/redesignExport.ts';
import * as documentQrService from '../services/documentQrService.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof documentQrService.VerificationUnavailableError) {
    return res.status(503).json({ error: err.message, code: err.code });
  }
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Redesign Route Error]', err);
  return res.status(500).json({ error: 'Redesign failed' });
}

/**
 * Exam/document layout & redesign endpoints.
 *
 *   POST /api/transcriptions/:transcriptionId/redesign  (exams:create)
 *   GET  /api/redesigns/:redesignId                    (exams:view)
 *
 * Company isolation is enforced by RLS + withCompanyDb; auth + CSRF are applied
 * to every route.
 */
export function createRedesignRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use(requireAuth, csrfProtection);
  router.use('/redesigns', requireEntitlement('ai.ocr_redesign'));
  router.use('/transcriptions/:transcriptionId/redesign', requireEntitlement('ai.ocr_redesign'));

  router.post(
    '/transcriptions/:transcriptionId/redesign',
    requirePermission('exams:create'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const transcriptionId = Number(req.params.transcriptionId);
      if (!Number.isInteger(transcriptionId) || transcriptionId <= 0) {
        return res.status(400).json({ error: 'Invalid transcription id' });
      }
      const body = req.body || {};
      const options = {
        preset: typeof body.preset === 'string' ? body.preset : undefined,
        styleInstructions:
          typeof body.styleInstructions === 'string' ? body.styleInstructions : undefined,
        referenceText: typeof body.referenceText === 'string' ? body.referenceText : undefined,
        referenceUploadId:
          body.referenceUploadId != null ? Number(body.referenceUploadId) : undefined,
      };
      const actor = { userId: auth.userId, username: auth.username };

      try {
        const prep = await db.withCompanyDb(
          auth.companyId,
          (tx: Transaction) =>
            redesignService.prepareRedesign(
              tx,
              auth.companyId,
              actor,
              transcriptionId,
              db.config.attachmentsDir,
              options
            ),
          auth.userId
        );

        let raw;
        try {
          raw = await redesignService.runRedesignProvider(prep);
        } catch (err: any) {
          const ambiguous = err?.code !== 'AI_PROVIDER_CIRCUIT_OPEN';
          await db.withCompanyDb(
            auth.companyId,
            (tx: Transaction) =>
              aiService.recordProviderFailure(
                tx,
                auth.companyId,
                prep.attemptId,
                ambiguous,
                String(err?.message || 'provider error')
              ),
            auth.userId
          );
          throw err;
        }

        try {
          const result = await db.withCompanyDb(
            auth.companyId,
            (tx: Transaction) =>
              redesignService.finalizeRedesign(tx, auth.companyId, actor, prep, raw),
            auth.userId
          );
          return res.json(result);
        } catch (err: any) {
          await db.withCompanyDb(
            auth.companyId,
            (tx: Transaction) =>
              aiService.recordProviderFailure(
                tx,
                auth.companyId,
                prep.attemptId,
                true,
                String(err?.message || 'finalize error'),
                raw?.usage
              ),
            auth.userId
          );
          throw err;
        }
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  const parseFormat = (value: unknown): string | null => {
    const f = String(value || 'html').toLowerCase();
    return ['html', 'json', 'pdf', 'docx'].includes(f) ? f : null;
  };

  const sendExport = async (
    req: Request,
    res: Response,
    outcome: redesignService.RedesignOutcome,
    format: string,
    redesignId: number
  ): Promise<Response> => {
    const auth = req.auth!;
    res.setHeader('Cache-Control', 'no-store');
    if (format === 'json') {
      return res.json(outcome);
    }
    if (format === 'pdf') {
      const baseUrl = `${req.protocol}://${req.get('host') || ''}`;
      const docNumber = `EXM-RD-${redesignId}`;
      const qr = await db.withCompanyDb(
        auth.companyId,
        (tx: Transaction) =>
          documentQrService.ensureQrToken(tx, auth.companyId, 'redesign_exam', redesignId, {
            docType: 'REDESIGN_EXAM',
            documentNumber: docNumber,
            version: 1,
            baseUrl,
          }),
        auth.userId
      );
      if (!qr?.verifyUrl) {
        throw new documentQrService.VerificationUnavailableError(
          'Unable to issue verification QR code for examination PDF export'
        );
      }
      const pdf = renderExamPdf(outcome.spec, {
        verificationUrl: qr.verifyUrl,
        documentNumber: qr.documentNumber || docNumber,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="redesign-${redesignId}.pdf"`);
      return res.send(pdf);
    }
    if (format === 'docx') {
      const docx = await renderExamDocx(outcome.spec);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      res.setHeader('Content-Disposition', `attachment; filename="redesign-${redesignId}.docx"`);
      return res.send(docx);
    }
    const html = renderExamHtml(outcome.spec);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="redesign-${redesignId}.html"`);
    return res.send(html);
  };

  // GET export of the persisted spec. ?format=html|json|pdf|docx
  router.get(
    '/redesigns/:redesignId/export',
    requirePermission('exams:view'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const redesignId = Number(req.params.redesignId);
      if (!Number.isInteger(redesignId) || redesignId <= 0) {
        return res.status(400).json({ error: 'Invalid redesign id' });
      }
      const format = parseFormat(req.query.format);
      if (!format) {
        return res.status(400).json({ error: 'Unsupported format. Use html, json, pdf or docx.' });
      }
      try {
        const outcome = await db.withCompanyDb(
          auth.companyId,
          (tx: Transaction) => redesignService.getRedesign(tx, auth.companyId, redesignId),
          auth.userId
        );
        return await sendExport(req, res, outcome, format, redesignId);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // POST export with an optional edited spec (stateless — does not persist).
  router.post(
    '/redesigns/:redesignId/export',
    requirePermission('exams:view'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const redesignId = Number(req.params.redesignId);
      if (!Number.isInteger(redesignId) || redesignId <= 0) {
        return res.status(400).json({ error: 'Invalid redesign id' });
      }
      const body = req.body || {};
      const format = parseFormat(req.query.format ?? body.format);
      if (!format) {
        return res.status(400).json({ error: 'Unsupported format. Use html, json, pdf or docx.' });
      }
      try {
        const outcome = await db.withCompanyDb(
          auth.companyId,
          (tx: Transaction) =>
            redesignService.getRedesignForExport(tx, auth.companyId, redesignId, body.spec),
          auth.userId
        );
        return await sendExport(req, res, outcome, format, redesignId);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // PATCH: persist an edited spec (validated + recomputed server-side).
  router.patch(
    '/redesigns/:redesignId',
    requirePermission('exams:create'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const redesignId = Number(req.params.redesignId);
      if (!Number.isInteger(redesignId) || redesignId <= 0) {
        return res.status(400).json({ error: 'Invalid redesign id' });
      }
      const body = req.body || {};
      const actor = { userId: auth.userId, username: auth.username };
      try {
        const result = await db.withCompanyDb(
          auth.companyId,
          (tx: Transaction) =>
            redesignService.updateRedesign(tx, auth.companyId, actor, redesignId, body.spec),
          auth.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/redesigns/:redesignId',
    requirePermission('exams:view'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const redesignId = Number(req.params.redesignId);
      if (!Number.isInteger(redesignId) || redesignId <= 0) {
        return res.status(400).json({ error: 'Invalid redesign id' });
      }
      try {
        const result = await db.withCompanyDb(
          auth.companyId,
          (tx: Transaction) => redesignService.getRedesign(tx, auth.companyId, redesignId),
          auth.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}