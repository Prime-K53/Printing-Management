import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Transaction } from '@electric-sql/pglite';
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
import { conservativeTextTokens, resolveOcrModel } from './ocrEligibility.ts';
import { decodeOcrImage } from './ocrImage.ts';
import { detectFormat, type UploadFormat } from './uploadValidation.ts';
import {
  buildExamSpec,
  ExamSpec,
  normalizeEditedSpec,
  ReferenceStyleHints,
  REDESIGN_PROMPT_VERSION,
} from './redesignSchema.ts';
import { renderExamHtml } from './redesignRender.ts';
import { writeAuditLog } from '../audit.ts';
import { loadCompanyFileBuffer } from './fileVault.ts';
import { loadServerConfig } from '../config.ts';

/**
 * Standalone exam/document layout & redesign service.
 *
 * Takes a persisted transcription (plus an optional layout preset or reference
 * style instructions) and produces a structured, consistent exam paper
 * specification with a safe rendered HTML output, persisted per company.
 *
 * Three-phase isolation (mirrors OCR/transcription):
 *   Phase 1 (short tx): load transcription, reserve budget/attempt.
 *   Phase 2 (NO tx):    invoke the provider (injectable for tests).
 *   Phase 3 (short tx): validate + enrich spec, settle, persist + audit.
 */

const REDESIGN_MAX_OUTPUT_TOKENS = 16_384;

export interface RedesignOptions {
  preset?: string;
  styleInstructions?: string;
  referenceText?: string;
  /** Stored upload (company vault) whose layout cues should be mirrored. */
  referenceUploadId?: number;
}

export interface PreparedRedesign {
  requestId: string;
  attemptId: number;
  providerConfig: AiProviderConfig;
  messages: AiChatMessage[];
  transcriptionId: number;
  needsReview: boolean;
  preset: string;
  styleInstructions: string | null;
  referenceHints: ReferenceStyleHints | null;
  maxOutputTokens: number;
}

export interface RedesignOutcome {
  id: string;
  transcriptionId: number;
  title: string;
  totalMarks: number;
  status: string;
  model: string;
  createdAt: string;
  spec: ExamSpec;
  renderedHtml: string;
  warnings: string[];
}

interface TranscriptionRow {
  id: string;
  raw_text: string;
  blocks_jsonb: any;
  confidence: string | number;
  status: string;
}

function buildSystemPrompt(): string {
  return `You are an expert exam paper designer. Convert the source transcription into a clean, consistent exam paper.
Return ONLY a JSON object with this exact shape:
{
  "title": string,
  "subject": string|null,
  "grade": string|null,
  "durationMinutes": number|null,
  "header": { "institution": string|null, "examName": string|null, "term": string|null, "year": string|null, "candidateName": boolean, "candidateNumber": boolean },
  "instructions": [ string ],
  "sections": [ {
    "title": string,
    "instructions": string|null,
    "questions": [ { "text": string, "marks": number, "type": "short"|"long"|"essay"|"numeric"|"true_false"|"fill_blank", "answerLines": number|null, "answerSpaceMm": number|null } ]
  } ],
  "typography": { "fontFamily": string, "fontSizePt": number, "lineHeight": number, "headingSizePt": number, "questionSpacingPt": number, "sectionSpacingPt": number },
  "pageBreaks": { "beforeSections": boolean, "questionsPerPage": number },
  "warnings": [ string ]
}
Rules:
- Preserve every question from the source; never invent or drop content.
- Group questions into logical sections and assign sensible marks.
- Keep typography/spacing consistent across the whole paper.
- Return only the JSON, no prose, no markdown fences.`;
}

function resolveConfig(row: any): AiProviderConfig {
  const provider = String(row?.provider || '') as AiProvider;
  const modelName = String(row?.model_name || '');
  const apiKey = decryptSecret(String(row?.api_key_encrypted || ''));
  if (!provider || !modelName || !apiKey) {
    throw new AccountingError(
      400,
      'AI is not configured. Set a provider, model, and API key in AI settings.',
      'AI_NOT_CONFIGURED'
    );
  }
  return { provider, modelName, apiKey };
}

async function loadTranscription(
  tx: Transaction,
  companyId: number,
  transcriptionId: number
): Promise<TranscriptionRow> {
  if (!Number.isInteger(transcriptionId) || transcriptionId <= 0) {
    throw new AccountingError(400, 'Invalid transcription id', 'TRANSCRIPTION_ID_INVALID');
  }
  const res = await tx.query<TranscriptionRow>(
    `SELECT id::text AS id, raw_text, blocks_jsonb, confidence, status
       FROM transcriptions
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, transcriptionId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Transcription not found', 'TRANSCRIPTION_NOT_FOUND');
  }
  return res.rows[0];
}

function buildMessages(
  transcription: TranscriptionRow,
  options: RedesignOptions,
  preset: string,
  reference?: { dataUrl: string; format: UploadFormat; uploadId: number }
): AiChatMessage[] {
  const blocks = Array.isArray(transcription.blocks_jsonb) ? transcription.blocks_jsonb : [];
  const blockText = blocks
    .map((b: any) => `[${b?.section || 'Section'}] ${b?.text || ''}`)
    .join('\n');
  const userContent = [
    'Redesign this exam paper from the source transcription.',
    '',
    'Source transcription:',
    transcription.raw_text,
    '',
    blockText ? `Detected blocks:\n${blockText}` : '',
    '',
    `Layout preset: ${preset}`,
    `Style instructions: ${options.styleInstructions?.trim() || '(none)'}`,
    `Reference document/style: ${options.referenceText?.trim() || '(none)'}`,
    reference
      ? `Reference upload #${reference.uploadId}: mirror its page layout, spacing and typography where consistent.`
      : '',
    '',
    'Return only the JSON.',
  ]
    .filter(Boolean)
    .join('\n');

  const userMessage: AiChatMessage = { role: 'user', content: userContent };
  if (reference) {
    if (reference.format === 'pdf') userMessage.files = [reference.dataUrl];
    else userMessage.images = [reference.dataUrl];
  }

  return [
    { role: 'system', content: buildSystemPrompt() },
    userMessage,
  ];
}

interface ReferenceUpload {
  format: UploadFormat;
  dataUrl: string;
}

/** Load a reference stored upload (company-scoped) and encode it for the model. */
async function loadReferenceUpload(
  tx: Transaction,
  companyId: number,
  uploadId: number,
  attachmentsDir: string
): Promise<ReferenceUpload> {
  if (!Number.isInteger(uploadId) || uploadId <= 0) {
    throw new AccountingError(400, 'Invalid reference upload id', 'REFERENCE_UPLOAD_ID_INVALID');
  }
  const res = await tx.query<{ storage_key: string; storage_kind?: string | null }>(
    `SELECT storage_key, storage_kind FROM stored_files WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, uploadId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Reference upload not found', 'UPLOAD_NOT_FOUND');
  }
  const serverCfg = { ...loadServerConfig(), attachmentsDir };
  const buffer = await loadCompanyFileBuffer({
    config: serverCfg,
    companyId,
    storageKey: res.rows[0].storage_key,
    storageKind: res.rows[0].storage_kind ?? null,
  });
  if (!buffer) {
    throw new AccountingError(404, 'Reference upload payload is missing', 'UPLOAD_FILE_MISSING');
  }
  const detected = detectFormat(buffer);
  if (!detected) {
    throw new AccountingError(
      400,
      'Reference upload must be a PDF, PNG, JPEG, DOC or DOCX file.',
      'REFERENCE_FORMAT_UNSUPPORTED'
    );
  }
  const mime = detected === 'pdf'
    ? 'application/pdf'
    : detected === 'jpeg'
      ? 'image/jpeg'
      : detected === 'doc'
        ? 'application/msword'
        : detected === 'docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'image/png';
  return { format: detected, dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
}

/** Derive deterministic layout cues from the reference upload. */
function computeReferenceHints(uploadId: number, ref: ReferenceUpload): ReferenceStyleHints {
  let width: number | null = null;
  let height: number | null = null;
  if (ref.format !== 'pdf') {
    try {
      const decoded = decodeOcrImage(ref.dataUrl);
      width = decoded.width;
      height = decoded.height;
    } catch {
      width = null;
      height = null;
    }
  }
  let orientation: ReferenceStyleHints['orientation'] = 'unknown';
  let aspectRatio: number | null = null;
  if (width && height) {
    aspectRatio = Math.round((width / height) * 1000) / 1000;
    orientation = width > height ? 'landscape' : width < height ? 'portrait' : 'square';
  }
  return {
    sourceUploadId: uploadId,
    format: ref.format,
    width,
    height,
    orientation,
    aspectRatio,
    // Landscape references read better without forced section page breaks.
    suggestedPageBreaks: { beforeSections: orientation !== 'landscape' },
    suggestedTypography: {},
  };
}

/** Phase 1 — load the transcription and reserve budget. No network call. */
export async function prepareRedesign(
  tx: Transaction,
  companyId: number,
  _actor: { userId: number; username: string },
  transcriptionId: number,
  attachmentsDir: string,
  options: RedesignOptions = {}
): Promise<PreparedRedesign> {
  const transcription = await loadTranscription(tx, companyId, transcriptionId);
  const needsReview =
    transcription.status === 'needs_review' || Number(transcription.confidence) < 0.6;
  const preset = options.preset?.trim() || 'standard';

  // Optional reference upload: load (company-scoped) and derive layout cues.
  let referenceHints: ReferenceStyleHints | null = null;
  let reference: { dataUrl: string; format: UploadFormat; uploadId: number } | undefined;
  if (options.referenceUploadId != null) {
    const ref = await loadReferenceUpload(tx, companyId, options.referenceUploadId, attachmentsDir);
    referenceHints = computeReferenceHints(options.referenceUploadId, ref);
    reference = { dataUrl: ref.dataUrl, format: ref.format, uploadId: options.referenceUploadId };
  }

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

  // Redesign reuses the OCR vision/text-model allowlist (fail closed).
  const policy = resolveOcrModel(config.provider, config.modelName);
  if (!policy || policy.provider !== config.provider) {
    throw new AccountingError(
      400,
      'Redesign is not supported for the configured provider/model.',
      'REDESIGN_PROVIDER_UNSUPPORTED'
    );
  }

  const messages = buildMessages(transcription, options, preset, reference);
  const textTokens = conservativeTextTokens(messages);
  const maxOutputTokens = Math.min(REDESIGN_MAX_OUTPUT_TOKENS, policy.maxOutputTokens);
  const totalReservation = textTokens + maxOutputTokens;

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
    transcriptionId,
    needsReview,
    preset,
    styleInstructions: options.styleInstructions?.trim() || null,
    referenceHints,
    maxOutputTokens,
  };
}

/** Phase 2 — provider execution OUTSIDE any DB transaction. Injectable. */
export async function runRedesignProvider(
  prep: PreparedRedesign,
  providerFn: (
    config: AiProviderConfig,
    messages: AiChatMessage[],
    opts?: { maxOutputTokens?: number }
  ) => Promise<AiChatResponse> = chatCompletion
): Promise<AiChatResponse> {
  return providerFn(prep.providerConfig, prep.messages, { maxOutputTokens: prep.maxOutputTokens });
}

/** Phase 3 — validate/enrich the spec, settle, persist and audit. */
export async function finalizeRedesign(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string },
  prep: PreparedRedesign,
  raw: AiChatResponse
): Promise<RedesignOutcome> {
  const spec = buildExamSpec(raw.content, {
    preset: prep.preset,
    model: raw.model,
    sourceTranscriptionId: prep.transcriptionId,
    needsReview: prep.needsReview,
    promptVersion: REDESIGN_PROMPT_VERSION,
    referenceHints: prep.referenceHints,
  });
  const renderedHtml = renderExamHtml(spec);
  const status = prep.needsReview ? 'needs_review' : 'redesigned';

  await settleAttempt(tx, companyId, prep.attemptId, raw.usage, raw.requestId);

  const ins = await tx.query<{ id: string; created_at: string }>(
    `INSERT INTO exam_redesigns
       (company_id, transcription_id, preset, style_instructions, title, total_marks,
        spec_jsonb, rendered_html, warnings_jsonb, status, model, prompt_version, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7::JSONB,$8,$9::JSONB,$10,$11,$12,$13)
     RETURNING id::text AS id, created_at::text AS created_at`,
    [
      companyId,
      prep.transcriptionId,
      prep.preset,
      prep.styleInstructions,
      spec.title,
      spec.totalMarks,
      JSON.stringify(spec),
      renderedHtml,
      JSON.stringify(spec.warnings),
      status,
      raw.model,
      REDESIGN_PROMPT_VERSION,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'redesign.created',
    tableName: 'exam_redesigns',
    recordId: Number(ins.rows[0].id),
    newValues: {
      transcriptionId: prep.transcriptionId,
      preset: prep.preset,
      title: spec.title,
      totalMarks: spec.totalMarks,
      sections: spec.sections.length,
      status,
      model: raw.model,
      referenceUploadId: prep.referenceHints?.sourceUploadId ?? null,
    },
  });

  return {
    id: ins.rows[0].id,
    transcriptionId: prep.transcriptionId,
    title: spec.title,
    totalMarks: spec.totalMarks,
    status,
    model: raw.model,
    createdAt: ins.rows[0].created_at,
    spec,
    renderedHtml,
    warnings: spec.warnings,
  };
}

/** Fetch a redesign by id (company-isolated). */
export async function getRedesign(
  tx: Transaction,
  companyId: number,
  redesignId: number
): Promise<RedesignOutcome> {
  if (!Number.isInteger(redesignId) || redesignId <= 0) {
    throw new AccountingError(400, 'Invalid redesign id', 'REDESIGN_ID_INVALID');
  }
  const res = await tx.query<any>(
    `SELECT id::text AS id, transcription_id, title, total_marks, spec_jsonb,
            rendered_html, warnings_jsonb, status, model, created_at::text AS created_at
       FROM exam_redesigns
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, redesignId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Redesign not found', 'REDESIGN_NOT_FOUND');
  }
  const r = res.rows[0];
  const spec = r.spec_jsonb as ExamSpec;
  return {
    id: r.id,
    transcriptionId: Number(r.transcription_id),
    title: r.title,
    totalMarks: Number(r.total_marks),
    status: r.status,
    model: r.model || '',
    createdAt: r.created_at,
    spec,
    renderedHtml: r.rendered_html,
    warnings: r.warnings_jsonb ?? [],
  };
}

/** Persist an edited spec (validated + recomputed) for a redesign. */
export async function updateRedesign(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string },
  redesignId: number,
  input: unknown
): Promise<RedesignOutcome> {
  const existing = await getRedesign(tx, companyId, redesignId);
  const spec = normalizeEditedSpec(input, existing.spec);
  const renderedHtml = renderExamHtml(spec);
  const status = spec.metadata.needsReview ? 'needs_review' : 'redesigned';

  const upd = await tx.query<{ id: string; created_at: string }>(
    `UPDATE exam_redesigns
        SET title = $1, total_marks = $2, spec_jsonb = $3::JSONB, rendered_html = $4,
            warnings_jsonb = $5::JSONB, status = $6
      WHERE company_id = $7 AND id = $8
      RETURNING id::text AS id, created_at::text AS created_at`,
    [
      spec.title,
      spec.totalMarks,
      JSON.stringify(spec),
      renderedHtml,
      JSON.stringify(spec.warnings),
      status,
      companyId,
      redesignId,
    ]
  );
  if (upd.rows.length === 0) {
    throw new AccountingError(404, 'Redesign not found', 'REDESIGN_NOT_FOUND');
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'redesign.updated',
    tableName: 'exam_redesigns',
    recordId: Number(upd.rows[0].id),
    newValues: {
      title: spec.title,
      totalMarks: spec.totalMarks,
      sections: spec.sections.length,
      status,
    },
  });

  return {
    id: existing.id,
    transcriptionId: existing.transcriptionId,
    title: spec.title,
    totalMarks: spec.totalMarks,
    status,
    model: existing.model,
    createdAt: existing.createdAt,
    spec,
    renderedHtml,
    warnings: spec.warnings,
  };
}

/** Resolve the spec for export, applying an optional edited spec without persisting. */
export async function getRedesignForExport(
  tx: Transaction,
  companyId: number,
  redesignId: number,
  input?: unknown
): Promise<RedesignOutcome> {
  const existing = await getRedesign(tx, companyId, redesignId);
  if (input === undefined || input === null) return existing;
  const spec = normalizeEditedSpec(input, existing.spec);
  return {
    ...existing,
    title: spec.title,
    totalMarks: spec.totalMarks,
    status: spec.metadata.needsReview ? 'needs_review' : 'redesigned',
    spec,
    renderedHtml: renderExamHtml(spec),
    warnings: spec.warnings,
  };
}