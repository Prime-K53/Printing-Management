import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router, Request, Response } from 'express';
import type { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { assertStorageQuota, createEntitlementMiddleware } from '../services/entitlements.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import * as aiService from '../services/aiService.ts';
import * as transcriptionService from '../services/transcriptionService.ts';
import { storeCompanyFile } from '../services/fileVault.ts';
import { assertAttachmentBranchAccess } from '../services/documentsService.ts';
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
  const { requireEntitlement } = createEntitlementMiddleware(db);

  // Auth + CSRF for every upload route.
  router.use(requireAuth, csrfProtection);
  router.use('/uploads/:uploadId/transcribe', requireEntitlement('ai.ocr_redesign'));

  // Raw binary body for the store endpoint (metadata travels in the query).
  // Mounted before the routes so it only affects this router.
  router.post(
    '/uploads',
    requirePermission('attachments:write'),
    express.raw({ type: () => true, limit: `${Math.ceil(UPLOAD_MAX_BYTES / (1024 * 1024)) + 2}mb` }),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      let reservedKeyId: number | null = null;
      let storedObjectKey: string | null = null;
      const rawIdemHeader = req.get('idempotency-key') ?? req.get('Idempotency-Key') ?? '';
      const idempotencyKey = rawIdemHeader.trim();
      const hasIdempotencyKey = idempotencyKey.length > 0;

      if (hasIdempotencyKey && (idempotencyKey.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey))) {
        return res.status(400).json({
          error: 'Invalid Idempotency-Key header format.',
          code: 'INVALID_IDEMPOTENCY_KEY',
        });
      }

      const idempotencyRoute = `POST /api/uploads:u${auth.userId}`;
      const IDEMPOTENCY_TTL_DAYS = 7;

      const releaseReservation = async () => {
        if (!reservedKeyId) return;
        const idToDelete = reservedKeyId;
        reservedKeyId = null;
        await db
          .withCompanyDb(
            auth.companyId,
            tx =>
              tx.query(
                `DELETE FROM request_keys
                  WHERE company_id = $1 AND id = $2 AND status_code = 0`,
                [auth.companyId, idToDelete]
              ),
            auth.userId
          )
          .catch(() => undefined);
      };

      try {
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

        // Enforce branch inheritance when attaching to a branch-specific parent record.
        if (Array.isArray(auth.allowedBranchIds)) {
          await db.withCompanyDb(auth.companyId, tx =>
            assertAttachmentBranchAccess(
              tx,
              auth.companyId,
              entityType,
              entityId,
              auth.allowedBranchIds
            )
          );
        }

        const format = verdict.format as UploadFormat;
        const sha = crypto.createHash('sha256').update(buffer).digest('hex');
        const payloadHash = crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              sha,
              fileName,
              contentType,
              entityType,
              entityId,
              notes: notes ?? '',
              userId: auth.userId,
            })
          )
          .digest('hex');

        // 1. Reserve idempotency key atomically BEFORE writing to Supabase Storage so
        //    simultaneous retries never upload duplicate blobs or insert duplicate rows.
        if (hasIdempotencyKey) {
          const checkOrReserve = async (): Promise<
            | { mode: 'reserved'; id: number }
            | { mode: 'replayed'; statusCode: number; body: Record<string, unknown> }
            | { mode: 'mismatch' }
            | { mode: 'in_progress' }
          > => {
            return db.withCompanyDb(
              auth.companyId,
              async tx => {
                // Opportunistic retention cleanup within active tenant scope.
                await tx.query(
                  `DELETE FROM request_keys
                    WHERE company_id = $1 AND expires_at < NOW()`,
                  [auth.companyId]
                );

                // Also remove expired collision specifically for this key if present.
                await tx.query(
                  `DELETE FROM request_keys
                    WHERE company_id = $1 AND route = $2 AND idempotency_key = $3
                      AND expires_at < NOW()`,
                  [auth.companyId, idempotencyRoute, idempotencyKey]
                );

                const ins = await tx.query<{ id: number }>(
                  `INSERT INTO request_keys (
                     company_id, route, idempotency_key, payload_hash,
                     status_code, response_json, actor_user_id, expires_at
                   )
                   VALUES ($1, $2, $3, $4, 0, NULL, $5, NOW() + ($6 || ' days')::interval)
                   ON CONFLICT (company_id, route, idempotency_key) DO NOTHING
                   RETURNING id`,
                  [
                    auth.companyId,
                    idempotencyRoute,
                    idempotencyKey,
                    payloadHash,
                    auth.userId,
                    String(IDEMPOTENCY_TTL_DAYS),
                  ]
                );
                if (ins.rows.length > 0) {
                  return { mode: 'reserved', id: Number(ins.rows[0].id) };
                }

                const existing = await tx.query<{
                  id: number;
                  payload_hash: string;
                  status_code: number;
                  response_json: Record<string, unknown> | null;
                  actor_user_id: number | null;
                  created_at: string;
                }>(
                  `SELECT id, payload_hash, status_code, response_json, actor_user_id, created_at
                     FROM request_keys
                    WHERE company_id = $1 AND route = $2 AND idempotency_key = $3
                    LIMIT 1`,
                  [auth.companyId, idempotencyRoute, idempotencyKey]
                );

                if (existing.rows.length === 0) {
                  return { mode: 'in_progress' };
                }

                const row = existing.rows[0];
                if (row.payload_hash !== payloadHash) {
                  return { mode: 'mismatch' };
                }
                if (Number(row.status_code) >= 200 && Number(row.status_code) < 300 && row.response_json) {
                  return {
                    mode: 'replayed',
                    statusCode: 200,
                    body: { ...row.response_json, replayed: true },
                  };
                }

                // Stale abandoned reservation (> 60s old with status_code = 0): reclaim safely.
                const ageMs = Date.now() - new Date(row.created_at).getTime();
                if (Number(row.status_code) === 0 && ageMs > 60_000) {
                  const del = await tx.query(
                    `DELETE FROM request_keys
                      WHERE company_id = $1 AND id = $2 AND status_code = 0`,
                    [auth.companyId, row.id]
                  );
                  if ((del.rowCount ?? 0) > 0) {
                    const retryIns = await tx.query<{ id: number }>(
                      `INSERT INTO request_keys (
                         company_id, route, idempotency_key, payload_hash,
                         status_code, response_json, actor_user_id, expires_at
                       )
                       VALUES ($1, $2, $3, $4, 0, NULL, $5, NOW() + ($6 || ' days')::interval)
                       ON CONFLICT (company_id, route, idempotency_key) DO NOTHING
                       RETURNING id`,
                      [
                        auth.companyId,
                        idempotencyRoute,
                        idempotencyKey,
                        payloadHash,
                        auth.userId,
                        String(IDEMPOTENCY_TTL_DAYS),
                      ]
                    );
                    if (retryIns.rows.length > 0) {
                      return { mode: 'reserved', id: Number(retryIns.rows[0].id) };
                    }
                  }
                }

                return { mode: 'in_progress' };
              },
              auth.userId
            );
          };

          let outcome = await checkOrReserve();
          if (outcome.mode === 'in_progress') {
            // Brief wait so simultaneous identical retries smoothly converge to the winner's result.
            for (let attempt = 0; attempt < 20 && outcome.mode === 'in_progress'; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 160));
              outcome = await checkOrReserve();
            }
          }

          if (outcome.mode === 'mismatch') {
            return res.status(409).json({
              error: 'Idempotency-Key was already used for a different upload payload.',
              code: 'IDEMPOTENCY_KEY_REUSED',
            });
          }
          if (outcome.mode === 'replayed') {
            return res.status(outcome.statusCode).json(outcome.body);
          }
          if (outcome.mode === 'in_progress') {
            res.setHeader('Retry-After', '2');
            return res.status(409).json({
              error: 'An identical upload is currently in progress. Please retry in a moment.',
              code: 'IDEMPOTENCY_IN_PROGRESS',
            });
          }
          reservedKeyId = outcome.id;
        }

        // 2. Store binary in private company vault / Supabase Storage.
        const storageKey = hasIdempotencyKey
          ? `company_${auth.companyId}_u${auth.userId}_${crypto
              .createHash('sha256')
              .update(idempotencyKey)
              .digest('hex')
              .slice(0, 24)}`
          : `company_${auth.companyId}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
        storedObjectKey = storageKey;

        const runUploadStoreAndCommit = async () => {
          const stored = await storeCompanyFile({
            config: db.config,
            companyId: auth.companyId,
            storageKey,
            buffer,
            contentType: contentType || 'application/octet-stream',
            upsert: hasIdempotencyKey,
          });

          try {
            // 3. Persist file metadata, attachment record, audit entry, and completed idempotency record atomically.
            return await db.withCompanyDb(
              auth.companyId,
              async tx => {
                await assertStorageQuota(tx, auth.companyId, buffer.length);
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
                  newValues: {
                    originalName: fileName,
                    entityType,
                    entityId,
                    sizeBytes: buffer.length,
                    format,
                    ...(hasIdempotencyKey ? { idempotencyKey } : {}),
                  },
                });

                const body = {
                  ok: true,
                  attachment: { attachmentId, fileId, originalName: fileName, sha256: sha, format },
                };

                if (reservedKeyId) {
                  const upd = await tx.query(
                    `UPDATE request_keys
                        SET status_code = 201,
                            response_json = $1::jsonb,
                            expires_at = NOW() + ($2 || ' days')::interval
                      WHERE company_id = $3 AND id = $4 AND status_code = 0`,
                    [JSON.stringify(body), String(IDEMPOTENCY_TTL_DAYS), auth.companyId, reservedKeyId]
                  );
                  if ((upd.rowCount ?? 0) === 0) {
                    throw Object.assign(new Error('Idempotency reservation was reclaimed before commit; please retry.'), {
                      code: '23505',
                    });
                  }
                }

                return body;
              },
              auth.userId
            );
          } catch (dbErr) {
            if (stored.storageKind === 'local' && !hasIdempotencyKey) {
              const { deleteCompanyFile } = await import('../services/fileVault.ts');
              await deleteCompanyFile({
                config: db.config,
                attachmentsDir: db.config.attachmentsDir,
                companyId: auth.companyId,
                storageKey,
                storageKind: 'local',
              }).catch(() => undefined);
            }
            throw dbErr;
          }
        };

        const responseBody = db.runWithAttachmentBarrier
          ? await db.runWithAttachmentBarrier(runUploadStoreAndCommit)
          : await runUploadStoreAndCommit();

        reservedKeyId = null;
        return res.status(201).json(responseBody);
      } catch (err: any) {
        await releaseReservation();
        // Best-effort log only; do not leave stale pending reservations blocking retries.
        const pgCode = err?.code;
        if (pgCode === '23505' || pgCode === '23514' || pgCode === '23001') {
          return res.status(409).json({ error: err?.message || 'Upload conflict' });
        }
        console.error('[Upload Route Error]', { storedObjectKey, message: err?.message || err });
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