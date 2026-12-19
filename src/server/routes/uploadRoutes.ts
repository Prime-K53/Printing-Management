import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router, Request, Response } from 'express';
import type { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import * as aiService from '../services/aiService.ts';
import * as transcriptionService from '../services/transcriptionService.ts';
import { storeCompanyFile } from '../services/fileVault.ts';
import {
  UPLOAD_MAX_BYTES,
  UploadFormat,
  validateUpload,
} from '../services/uploadValidation.ts';

function handleUploadError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Upload Route Error]', err);
  return res.status(500).json({ error: 'Upload failed' });
}

/**
 * Secure multi-format upload endpoints (PDF / PNG / JPEG).
 *
 * Two-phase flow so the UI gets real-time feedback BEFORE anything is stored:
 *
 *   POST /api/uploads/validate  — lightweight pre-flight. Accepts metadata plus
 *                                 a small header sample (base64) and returns a
 *                                 verdict without persisting anything.
 *
 *   POST /api/uploads           — the actual store. Receives the raw bytes and
 *                                 re-runs the SAME authoritative validation
 *                                 (magic bytes + real size) before writing to
 *                                 the company vault. Validation is never
 *                                 bypassable by talking to this endpoint
 *                                 directly.
 */
export function createUploadRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);

  // Auth + CSRF for every upload route.
  router.use(requireAuth, csrfProtection);

  // Raw binary body for the store endpoint (metadata travels in the query).
  // Mounted before the routes so it only affects this router.
  router.post(
    '/uploads',
    requirePermission('attachments:write'),
    express.raw({ type: () => true, limit: `${Math.ceil(UPLOAD_MAX_BYTES / (1024 * 1024)) + 2}mb` }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const buffer: Buffer = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(String(req.body ?? ''), 'utf8');

        const fileName = path
          .basename(String(req.query.fileName || 'document'))
          .slice(0, 200);
        const contentType = String(req.query.contentType || '').slice(0, 100);
        const entityType = String(req.query.entityType || 'company_vault').slice(0, 60);
        const entityId = Math.max(1, Math.floor(Number(req.query.entityId || 1)) || 1);
        const notes = req.query.notes ? String(req.query.notes).slice(0, 1000) : null;

        // Authoritative validation against the real bytes.
        const verdict = validateUpload({ fileName, contentType, buffer });
        if (!verdict.ok) {
          return res.status(400).json({ ...verdict, ok: false });
        }

        const format = verdict.format as UploadFormat;
        const sha = crypto.createHash('sha256').update(buffer).digest('hex');
        const storageKey = `company_${auth.companyId}_${Date.now()}_${crypto
          .randomBytes(6)
          .toString('hex')}`;
        const stored = await storeCompanyFile({
          config: db.config,
          companyId: auth.companyId,
          storageKey,
          buffer,
          contentType: contentType || 'application/octet-stream',
        });

        const record = await db.withCompanyDb(auth.companyId, async tx => {
          const fRes = await tx.query<{ id: number }>(
            `INSERT INTO stored_files (
               company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id`,
            [
              auth.companyId,
              stored.storageKind,
              fileName,
              contentType || 'application/octet-stream',
              buffer.length,
              sha,
              storageKey,
              auth.userId,
            ]
          );
          const fileId = Number(fRes.rows[0].id);

          const attRes = await tx.query<{ id: number }>(
            `INSERT INTO attachments (company_id, stored_file_id, entity_type, entity_id, notes, version_no, is_current)
             VALUES ($1, $2, $3, $4, $5, 1, TRUE) RETURNING id`,
            [auth.companyId, fileId, entityType, entityId, notes]
          );
          const attachmentId = Number(attRes.rows[0].id);

          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'ATTACHMENT_UPLOADED',
            tableName: 'attachments',
            recordId: attachmentId,
            newValues: { originalName: fileName, entityType, entityId, sizeBytes: buffer.length, format },
          });

          return { attachmentId, fileId, originalName: fileName, sha256: sha, format };
        });

        return res.status(201).json({ ok: true, attachment: record });
      } catch (err: any) {
        const pgCode = err?.code;
        if (pgCode === '23505' || pgCode === '23514' || pgCode === '23001') {
          return res.status(409).json({ error: err?.message || 'Upload conflict' });
        }
        console.error('[Upload Route Error]', err);
        return res.status(500).json({ error: 'Upload failed' });
      }
    }
  );

  // Real-time pre-flight validation. Returns 200 with an { ok } verdict so the
  // client can render inline feedback without treating a rejection as an error.
  router.post(
    '/uploads/validate',
    requirePermission('attachments:write'),
    (req: Request, res: Response) => {
      const body = req.body || {};
      const fileName = String(body.fileName || '').slice(0, 200);
      const contentType = String(body.contentType || '').slice(0, 100);
      const declaredSize = Number(body.size);
      const headerBase64 = typeof body.headerBase64 === 'string' ? body.headerBase64 : '';

      // Decode only the small header sample (magic bytes live at the start).
      let header: Buffer | null = null;
      if (headerBase64) {
        try {
          header = Buffer.from(headerBase64, 'base64');
        } catch {
          header = null;
        }
      }

      // The declared size is authoritative for the size check; the header sample
      // is used only to confirm the real format via magic bytes.
      const verdict = validateUpload({
        fileName,
        contentType,
        size: Number.isFinite(declaredSize) && declaredSize > 0 ? declaredSize : undefined,
        buffer: header && header.length > 0 ? header : null,
      });

      return res.json(verdict);
    }
  );

  // Expose the active policy so the UI can mirror the limits without hardcoding.
  router.get('/uploads/policy', requirePermission('attachments:read'), (_req: Request, res: Response) => {
    return res.json({
      maxSizeBytes: UPLOAD_MAX_BYTES,
      formats: ['pdf', 'png', 'jpeg'] as UploadFormat[],
      accept: 'application/pdf,image/png,image/jpeg,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pdf,.png,.jpg,.jpeg,.doc,.docx',
    });
  });

  // Transcribe a stored upload (PDF / PNG / JPEG) into structured text.
  // Three-phase isolation: reserve (short tx) → provider (no tx) → persist (short tx).
  router.post(
    '/uploads/:uploadId/transcribe',
    requirePermission('attachments:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const uploadId = Number(req.params.uploadId);
      if (!Number.isInteger(uploadId) || uploadId <= 0) {
        return res.status(400).json({ error: 'Invalid upload id' });
      }
      const actor = { userId: auth.userId, username: auth.username };

      try {
        const prep = await db.withCompanyDb(
          auth.companyId,
          (tx: Transaction) =>
            transcriptionService.prepareTranscription(
              tx,
              auth.companyId,
              actor,
              uploadId,
              db.config.attachmentsDir,
              db.config
            ),
          auth.userId
        );

        let raw;
        try {
          raw = await transcriptionService.runTranscriptionProvider(prep);
        } catch (err: any) {
          // Circuit-open is a definite non-billing failure → release; anything
          // else is ambiguous (may have billed) → retain as unresolved.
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
              transcriptionService.finalizeTranscription(tx, auth.companyId, actor, prep, raw),
            auth.userId
          );
          return res.json(result);
        } catch (err: any) {
          // Output invalid / persistence failed after a billed call → settle from
          // trusted usage when present, else retain as unresolved; never zero.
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
        return handleUploadError(res, err);
      }
    }
  );

  // Fetch the most recent transcription for an upload (company-isolated).
  router.get(
    '/uploads/:uploadId/transcribe',
    requirePermission('attachments:read'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const uploadId = Number(req.params.uploadId);
      if (!Number.isInteger(uploadId) || uploadId <= 0) {
        return res.status(400).json({ error: 'Invalid upload id' });
      }
      try {
        const result = await db.withCompanyDb(
          auth.companyId,
          (tx: Transaction) =>
            transcriptionService.getLatestTranscription(tx, auth.companyId, uploadId),
          auth.userId
        );
        return res.json(result);
      } catch (err) {
        return handleUploadError(res, err);
      }
    }
  );

  return router;
}