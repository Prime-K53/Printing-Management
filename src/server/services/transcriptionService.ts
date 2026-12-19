import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import type { ServerConfig } from '../config.ts';
import { loadCompanyFileBuffer } from './fileVault.ts';
import { AccountingError } from './accountingEngine.ts';
import { decryptSecret } from './secretCrypto.ts';
import {
  chatCompletion,
  type AiChatMessage,
  type AiChatResponse,
  type AiProvider,
  type AiProviderConfig,
} from './aiProvider.ts';
import { reserveAttempt, settleAttempt } from './aiService.ts';
import {
  conservativeTextTokens,
  ocrImageTokens,
  resolveOcrModel,
} from './ocrEligibility.ts';
import { decodeOcrImage } from './ocrImage.ts';
import { detectFormat, type UploadFormat } from './uploadValidation.ts';
import {
  parseTranscription,
  TranscriptionResult,
  TranscriptionFormat,
  TRANSCRIPTION_PROMPT_VERSION,
} from './transcriptionSchema.ts';
import { writeAuditLog } from '../audit.ts';

/**
 * Standalone transcription service.
 *
 * Extracts text from a stored upload (PDF / PNG / JPEG) — including handwritten
 * notes/questions — using the configured vision/document model, and persists a
 * structured, company-isolated result linked to the source upload.
 *
 * Follows the same three-phase isolation as OCR (D-08):
 *   Phase 1 (short tx):  load + validate the stored file, reserve budget/attempt.
 *   Phase 2 (NO tx):     invoke the external provider (injectable for tests).
 *   Phase 3 (short tx):  validate output, settle the attempt, persist + audit.
 */

const TRANSCRIPTION_MAX_OUTPUT_TOKENS = 16_384;
/** Conservative image-token allowance for a PDF (page count is model-side). */
const PDF_IMAGE_TOKEN_ALLOWANCE = 16;

export interface PreparedTranscription {
  requestId: string;
  attemptId: number;
  providerConfig: AiProviderConfig;
  messages: AiChatMessage[];
  uploadId: number;
  storedFileId: number;
  format: TranscriptionFormat;
  mime: string;
  sha256: string;
  maxOutputTokens: number;
}

export interface TranscriptionOutcome {
  id: string;
  uploadId: number;
  format: TranscriptionFormat;
  result: TranscriptionResult;
  model: string;
  status: string;
  createdAt: string;
}

interface StoredFileRow {
  id: number;
  original_name: string;
  content_type: string;
  storage_key: string;
  sha256_hex: string;
}

function buildSystemPrompt(): string {
  return `You are an expert document transcription engine. Transcribe ALL text in the document, including handwritten notes, questions and annotations.
Return ONLY a JSON object with this exact shape:
{
  "rawText": string (the full transcription, preserving line breaks and reading order),
  "blocks": [ { "section": string, "text": string, "confidence": number (0-1), "page": number|null } ],
  "confidence": number (0-1 overall),
  "warnings": [ string ],
  "metadata": { "language": string|null, "pageCount": number|null }
}
Rules:
- Never invent or guess text. Mark unreadable/illegible parts as "[illegible]" and add a warning.
- "blocks" are logical sections (e.g. "Question 1", "Answer", "Notes"); keep their order.
- confidence reflects how clear the source text is (0-1).
- Return only the JSON, no prose, no markdown fences.`;
}

function resolveConfig(row: any): AiProviderConfig {
  const provider = String(row?.provider || '') as AiProvider;
  const modelName = String(row?.model_name || '');
  const apiKey = decryptSecret(String(row?.api_key_encrypted || ''));
  if (!provider || !modelName || !apiKey) {
    throw new AccountingError(
      400,
      'AI is not configured. Set a provider, model and API key in AI settings.',
      'AI_NOT_CONFIGURED'
    );
  }
  return { provider, modelName, apiKey };
}

function toFormat(detected: UploadFormat): TranscriptionFormat {
  return detected === 'doc' || detected === 'docx' ? 'pdf' : (detected as TranscriptionFormat);
}

async function loadStoredFile(
  tx: Transaction,
  companyId: number,
  uploadId: number,
  attachmentsDir: string,
  storageConfig?: ServerConfig
): Promise<{ row: StoredFileRow & { storage_kind?: string }; buffer: Buffer }> {
  const res = await tx.query<StoredFileRow & { storage_kind?: string }>(
    `SELECT id, original_name, content_type, storage_key, storage_kind, sha256_hex
       FROM stored_files
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, uploadId]
  );
  if (res.rows.length === 0) {
    // Do not disclose existence under another company.
    throw new AccountingError(404, 'Upload not found', 'UPLOAD_NOT_FOUND');
  }
  const row = res.rows[0];
  const buffer = await loadCompanyFileBuffer({
    config: storageConfig || ({ attachmentsDir } as ServerConfig),
    companyId,
    storageKey: row.storage_key,
    storageKind: row.storage_kind,
  });
  if (!buffer) {
    throw new AccountingError(404, 'Upload payload is missing from the vault', 'UPLOAD_FILE_MISSING');
  }
  return { row, buffer };
}

/**
 * Phase 1 — validate the stored upload and reserve budget. No network call.
 */
export async function prepareTranscription(
  tx: Transaction,
  companyId: number,
  _actor: { userId: number; username: string },
  uploadId: number,
  attachmentsDir: string,
  storageConfig?: ServerConfig
): Promise<PreparedTranscription> {
  if (!Number.isInteger(uploadId) || uploadId <= 0) {
    throw new AccountingError(400, 'Invalid upload id', 'UPLOAD_ID_INVALID');
  }

  const { row, buffer } = await loadStoredFile(tx, companyId, uploadId, attachmentsDir, storageConfig);

  const detected = detectFormat(buffer);
  if (!detected) {
    throw new AccountingError(
      400,
      'Unsupported or corrupt file. Only PDF, PNG, JPEG, DOC and DOCX are accepted.',
      'TRANSCRIPTION_FORMAT_UNSUPPORTED'
    );
  }
  const format = toFormat(detected);
  const mime = format === 'pdf'
    ? 'application/pdf'
    : format === 'jpeg'
      ? 'image/jpeg'
      : 'image/png';
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  const sha256 = row.sha256_hex;

  const cfgRes = await tx.query<any>(
    `SELECT provider, model_name, api_key_encrypted FROM ai_config
      WHERE company_id = $1 AND enabled = TRUE ORDER BY id DESC LIMIT 1`,
    [companyId]
  );
  if (cfgRes.rows.length === 0) {
    throw new AccountingError(
      400,
      'AI is not configured or disabled. Enable it in AI settings.',
      'AI_NOT_CONFIGURED'
    );
  }
  const config = resolveConfig(cfgRes.rows[0]);

  // Transcription reuses the OCR vision-model allowlist (fail closed).
  const policy = resolveOcrModel(config.provider, config.modelName);
  if (!policy || policy.provider !== config.provider) {
    throw new AccountingError(
      400,
      'Transcription is not supported for the configured provider/model.',
      'TRANSCRIPTION_PROVIDER_UNSUPPORTED'
    );
  }

  const messages: AiChatMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    {
      role: 'user',
      content: 'Transcribe this document. Return only the JSON.',
      ...(format === 'pdf' ? { files: [dataUrl] } : { images: [dataUrl] }),
    },
  ];

  const textTokens = conservativeTextTokens(messages);
  let imageTokens: number;
  if (format === 'pdf') {
    imageTokens = policy.baseImageTokens + policy.tileTokens * PDF_IMAGE_TOKEN_ALLOWANCE;
  } else {
    try {
      const decoded = decodeOcrImage(dataUrl);
      imageTokens = ocrImageTokens(policy, decoded.width, decoded.height);
    } catch {
      imageTokens = policy.baseImageTokens + policy.tileTokens * PDF_IMAGE_TOKEN_ALLOWANCE;
    }
  }
  const maxOutputTokens = Math.min(TRANSCRIPTION_MAX_OUTPUT_TOKENS, policy.maxOutputTokens);
  const totalReservation = textTokens + imageTokens + maxOutputTokens;

  const requestId = randomUUID();
  const reservation = await reserveAttempt(
    tx,
    companyId,
    requestId,
    1,
    config.provider,
    config.modelName,
    messages,
    maxOutputTokens,
    { tokenOverride: totalReservation }
  );

  return {
    requestId,
    attemptId: reservation.attemptId,
    providerConfig: config,
    messages,
    uploadId,
    storedFileId: Number(row.id),
    format,
    mime,
    sha256,
    maxOutputTokens,
  };
}

/**
 * Phase 2 — provider execution OUTSIDE any DB transaction. Injectable for tests.
 */
export async function runTranscriptionProvider(
  prep: PreparedTranscription,
  providerFn: (
    config: AiProviderConfig,
    messages: AiChatMessage[],
    opts?: { maxOutputTokens?: number }
  ) => Promise<AiChatResponse> = chatCompletion
): Promise<AiChatResponse> {
  return providerFn(prep.providerConfig, prep.messages, { maxOutputTokens: prep.maxOutputTokens });
}

/**
 * Phase 3 — validate output, settle the attempt, persist and audit.
 */
export async function finalizeTranscription(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string },
  prep: PreparedTranscription,
  raw: AiChatResponse
): Promise<TranscriptionOutcome> {
  const result = parseTranscription(raw.content, {
    detectedFormat: prep.format,
    model: raw.model,
    promptVersion: TRANSCRIPTION_PROMPT_VERSION,
  });

  await settleAttempt(tx, companyId, prep.attemptId, raw.usage, raw.requestId);

  const status = result.confidence < 0.6 ? 'needs_review' : 'transcribed';

  const ins = await tx.query<{ id: string; created_at: string }>(
    `INSERT INTO transcriptions
       (company_id, upload_id, stored_file_id, format, raw_text, blocks_jsonb,
        warnings_jsonb, metadata_jsonb, confidence, status, model, prompt_version, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::JSONB, $7::JSONB, $8::JSONB, $9, $10, $11, $12, $13)
     RETURNING id::text AS id, created_at::text AS created_at`,
    [
      companyId,
      prep.uploadId,
      prep.storedFileId,
      prep.format,
      result.rawText,
      JSON.stringify(result.blocks),
      JSON.stringify(result.warnings),
      JSON.stringify(result.metadata),
      result.confidence,
      status,
      raw.model,
      TRANSCRIPTION_PROMPT_VERSION,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'transcription.created',
    tableName: 'transcriptions',
    recordId: Number(ins.rows[0].id),
    newValues: {
      uploadId: prep.uploadId,
      format: prep.format,
      confidence: result.confidence,
      status,
      model: raw.model,
      blocks: result.blocks.length,
      warnings: result.warnings.length,
    },
  });

  return {
    id: ins.rows[0].id,
    uploadId: prep.uploadId,
    format: prep.format,
    result,
    model: raw.model,
    status,
    createdAt: ins.rows[0].created_at,
  };
}

/** Fetch the most recent transcription for an upload (company-isolated). */
export async function getLatestTranscription(
  tx: Transaction,
  companyId: number,
  uploadId: number
): Promise<TranscriptionOutcome> {
  const res = await tx.query<any>(
    `SELECT id::text AS id, upload_id, format, raw_text, blocks_jsonb, warnings_jsonb,
            metadata_jsonb, confidence, status, model, created_at::text AS created_at
       FROM transcriptions
      WHERE company_id = $1 AND upload_id = $2
      ORDER BY created_at DESC
      LIMIT 1`,
    [companyId, uploadId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Transcription not found', 'TRANSCRIPTION_NOT_FOUND');
  }
  const r = res.rows[0];
  const result: TranscriptionResult = {
    rawText: r.raw_text,
    blocks: r.blocks_jsonb ?? [],
    confidence: Number(r.confidence),
    warnings: r.warnings_jsonb ?? [],
    metadata: r.metadata_jsonb ?? {},
  };
  return {
    id: r.id,
    uploadId: Number(r.upload_id),
    format: r.format as TranscriptionFormat,
    result,
    model: r.model || '',
    status: r.status,
    createdAt: r.created_at,
  };
}