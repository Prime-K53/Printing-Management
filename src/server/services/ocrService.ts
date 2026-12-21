import type { Transaction } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { AccountingError } from './accountingEngine.ts';
import { decryptSecret } from './secretCrypto.ts';
import { chatCompletion, type AiProvider, type AiProviderConfig, type AiChatResponse } from './aiProvider.ts';
import { parseOcrExtraction, type OcrExtraction, type OcrKind } from './ocrSchema.ts';
import { reserveAttempt, settleAttempt } from './aiService.ts';
import { resolveOcrModel, ocrImageTokens, ocrPdfTokens, conservativeTextTokens } from './ocrEligibility.ts';
import { decodeOcrImage, decodeOcrPdf } from './ocrImage.ts';
import { writeAuditLog } from '../audit.ts';
import { getConfiguredOcrThreshold } from './settingsService.ts';

const OCR_PROMPT_VERSION = 'v2';

/** Fallback confidence below this blocks auto-fill and forces manual review. */
export const OCR_CONFIDENCE_THRESHOLD = 0.6;

function buildOcrSystemPrompt(kind: string): string {
  const counterparty =
    kind === 'supplier_bill'
      ? 'the SUPPLIER/vendor issuing the bill'
      : kind === 'receipt'
        ? 'the customer who paid (payment receipt)'
        : 'the customer the quote/invoice is addressed to';
  return `You are an expert accounting document digitizer. Extract a ${kind} from the image.
Return ONLY a JSON object with this exact shape:
{
  "kind": "${kind}",
  "counterpartyName": string (${counterparty}),
  "counterpartyPhone": string|null,
  "counterpartyEmail": string|null,
  "date": "YYYY-MM-DD",
  "currency": string (ISO 4217, e.g. MWK, USD),
  "taxRate": number|null (percentage 0-100),
  "paymentMethod": string|null,
  "reference": string|null,
  "discount": number|null,
  "lines": [ { "description": string, "quantity": number, "rate": number, "amount": number, "confidence": number } ],
  "subtotal": number,
  "tax": number|null,
  "total": number,
  "confidence": number (0-1 overall)
}
Rules: never invent data; use null when a field is absent; keep line order; confidence reflects OCR clarity. The server recomputes totals, so line amounts must equal quantity * rate.`;
}

// D-08/R3: the old fixed 2048-token image allowance is NO LONGER a safety
// guarantee. OCR now reserves a defensible, provider/model-specific maximum
// (see ocrEligibility.ts) computed from the decoded image dimensions and the
// documented OpenAI tile formula, plus the enforced output ceiling. The export
// is retained only for backward compatibility with older tests.
/** @deprecated Not used as a safety bound. See ocrEligibility.ocrImageTokens. */
export const OCR_IMAGE_TOKEN_RESERVE = 2048;

const SYSTEM_PROMPT = `You are an expert accounting document digitizer. Extract a quotation or invoice from the image.
Return ONLY a JSON object with this exact shape:
{
  "kind": "quote" | "invoice",
  "counterpartyName": string,
  "counterpartyPhone": string|null,
  "counterpartyEmail": string|null,
  "date": "YYYY-MM-DD",
  "currency": string (ISO 4217, e.g. MWK, USD),
  "taxRate": number|null (percentage 0-100),
  "lines": [ { "description": string, "quantity": number, "rate": number, "amount": number, "confidence": number } ],
  "subtotal": number,
  "tax": number|null,
  "total": number,
  "confidence": number (0-1 overall)
}
Rules: never invent data; use null when a field is absent; amount = quantity * rate; keep line order; confidence reflects OCR clarity.`;

function resolveConfig(row: any): AiProviderConfig {
  const provider = String(row?.provider || '') as AiProvider;
  const modelName = String(row?.model_name || '');
  const apiKey = decryptSecret(String(row?.api_key_encrypted || ''));
  if (!provider || !modelName || !apiKey) {
    throw new AccountingError(400, 'AI is not configured. Set a provider, model and API key in AI settings.', 'AI_NOT_CONFIGURED');
  }
  return { provider, modelName, apiKey };
}

/** Recompute totals from lines so the model's arithmetic is never trusted. */
function reconcileTotals(ext: OcrExtraction): OcrExtraction {
  // Always derive line amounts from quantity * rate; never trust a model amount.
  const subtotal = ext.lines.reduce((s, l) => s + Number(l.quantity) * Number(l.rate), 0);
  const rate = Number(ext.taxRate) || 0;
  const tax = rate > 0 ? Math.round(subtotal * rate) / 100 : Number(ext.tax) || 0;
  const discount = Number(ext.discount) || 0;
  const total = subtotal + tax - discount;
  return { ...ext, subtotal, tax, total };
}

export interface OcrExtractResult {
  id: string;
  imageHash: string;
  extraction: OcrExtraction;
  model: string;
  duplicate: boolean;
  /** True when confidence is below the gate — the draft must be reviewed. */
  needsReview: boolean;
  /** True when a prior non-identical document with the same business identity exists. */
  businessDuplicate: boolean;
  /** Estimated page count for PDF documents (1 for images). */
  pageCount?: number;
}

type OcrProviderMessages = Array<{ role: 'user' | 'assistant' | 'system'; content: string; images?: string[]; files?: string[] }>;

/**
 * Phase 1 (D-08): short company-scoped transaction. Validates the request,
 * computes the document hash, performs the existing deduplication check, resolves
 * the provider config, and RESERVES D-05 budget + a durable attempt BEFORE any
 * external call. No provider/network call happens here.
 *
 * Returns either a duplicate hit (existing extraction, no reservation) or a
 * prepared request (with a reserved attempt) ready for Phase 2.
 */
export interface PreparedOcr {
  duplicate: false;
  requestId: string;
  attemptId: number;
  providerConfig: AiProviderConfig;
  messages: OcrProviderMessages;
  imageHash: string;
  kind: OcrKind;
  mime: string;
  pageCount: number;
  /** Reserved + enforced maximum output tokens for the provider call. */
  maxOutputTokens: number;
}

export interface PreparedOcrDuplicate {
  duplicate: true;
  result: OcrExtractResult;
}

export async function prepareOcrExtraction(
  tx: Transaction,
  companyId: number,
  _actor: { userId: number; username: string },
  input: { kind: OcrKind; imageBase64: string; mime?: string }
): Promise<PreparedOcr | PreparedOcrDuplicate> {
  const isPdf = /^data:application\/pdf;base64,/s.test(input.imageBase64) || input.mime === 'application/pdf';
  const decodedPdf = isPdf ? decodeOcrPdf(input.imageBase64) : null;
  const decodedImg = !isPdf ? decodeOcrImage(input.imageBase64) : null;
  const dataUrl = decodedPdf ? decodedPdf.dataUrl : decodedImg!.dataUrl;
  const mime = decodedPdf ? 'application/pdf' : (decodedImg!.format === 'jpeg' ? 'image/jpeg' : 'image/png');
  const pageCount = decodedPdf ? decodedPdf.pageCount : 1;
  const imageHash = await sha256(dataUrl);

  // Existing deduplication: a previously stored extraction for the same document is
  // returned as-is. No provider call and no new reservation for a duplicate.
  const existing = await tx.query<{ id: string; extraction_jsonb: any; model: string; page_count: number | null }>(
    `SELECT id::text AS id, extraction_jsonb, model, page_count FROM ocr_extractions
      WHERE company_id = $1 AND image_sha256 = $2 LIMIT 1`,
    [companyId, imageHash]
  );
  if (existing.rows.length > 0) {
    const threshold = await getConfiguredOcrThreshold(tx, companyId);
    return {
      duplicate: true,
      result: {
        id: existing.rows[0].id,
        imageHash,
        extraction: existing.rows[0].extraction_jsonb as OcrExtraction,
        model: existing.rows[0].model || '',
        duplicate: true,
        needsReview: Number(existing.rows[0].extraction_jsonb?.confidence ?? 0) < threshold,
        businessDuplicate: false,
        pageCount: existing.rows[0].page_count ?? 1,
      },
    };
  }

  const cfgRes = await tx.query<any>(
    `SELECT provider, model_name, api_key_encrypted FROM ai_config
      WHERE company_id = $1 AND enabled = TRUE ORDER BY id DESC LIMIT 1`,
    [companyId]
  );
  if (cfgRes.rows.length === 0) {
    throw new AccountingError(400, 'AI is not configured or disabled. Enable it in AI settings.', 'AI_NOT_CONFIGURED');
  }
  const config = resolveConfig(cfgRes.rows[0]);

  // OCR-specific, model-exact eligibility. Fail closed for unsupported combos.
  const policy = resolveOcrModel(config.provider, config.modelName);
  if (!policy || policy.provider !== config.provider) {
    throw new AccountingError(400, 'OCR is not supported for the configured provider/model.', 'OCR_PROVIDER_UNSUPPORTED');
  }

  const messages: OcrProviderMessages = [
    { role: 'system', content: buildOcrSystemPrompt(input.kind) },
    decodedPdf
      ? {
          role: 'user',
          content: `Extract this ${input.kind} from the attached PDF (${pageCount} page(s)). Return only the JSON.`,
          files: [dataUrl],
        }
      : {
          role: 'user',
          content: `Extract this ${input.kind}. Return only the JSON.`,
          images: [dataUrl],
        },
  ];

  // Defensible maximum document/image tokens for the exact representation.
  const textTokens = conservativeTextTokens(messages);
  const maxMediaTokens = decodedPdf
    ? ocrPdfTokens(policy, pageCount)
    : ocrImageTokens(policy, decodedImg!.width, decodedImg!.height);
  const maxOutputTokens = policy.maxOutputTokens;
  const totalReservation = textTokens + maxMediaTokens + maxOutputTokens;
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
    duplicate: false,
    requestId,
    attemptId: reservation.attemptId,
    providerConfig: config,
    messages,
    imageHash,
    kind: input.kind,
    mime,
    pageCount,
    maxOutputTokens,
  };
}

/**
 * Phase 2 (D-08): provider execution OUTSIDE all database transactions. The
 * provider function is injectable (defaults to the real chatCompletion) so tests
 * can supply a stub without any network access. Callers MUST NOT hold an open
 * company transaction while this runs.
 */
export async function runOcrProvider(
  prep: PreparedOcr,
  providerFn: (config: AiProviderConfig, messages: OcrProviderMessages, opts?: { maxOutputTokens?: number }) => Promise<AiChatResponse> = chatCompletion
): Promise<AiChatResponse> {
  return providerFn(prep.providerConfig, prep.messages, { maxOutputTokens: prep.maxOutputTokens });
}

/**
 * Phase 3 (D-08): new short company-scoped transaction. Validates provider
 * output with the existing schema, reconciles totals, SETTLES the D-05 attempt
 * from trusted provider usage, persists the extraction and audit. No financial
 * records are created here — posting remains a separate, explicitly authorized
 * human action.
 */
export async function finalizeOcrExtraction(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string },
  prep: PreparedOcr,
  raw: AiChatResponse
): Promise<OcrExtractResult> {
  const extraction = reconcileTotals(parseOcrExtraction(raw.content));

  // Confidence gate: low-confidence extractions never auto-fill; they are stored
  // as needs_review and must be confirmed by a human.
  const confidenceThreshold = await getConfiguredOcrThreshold(tx, companyId);
  const needsReview = Number(extraction.confidence ?? 0) < confidenceThreshold;
  const status = needsReview ? 'needs_review' : 'extracted';

  // Business-document dedup (distinct from image-hash dedup): flag a prior
  // non-identical document with the same kind + counterparty + date + total.
  const bizDup = await tx.query<{ id: string }>(
    `SELECT id::text AS id FROM ocr_extractions
      WHERE company_id = $1 AND kind = $2
        AND lower(extraction_jsonb->>'counterpartyName') = lower($3)
        AND extraction_jsonb->>'date' = $4
        AND (extraction_jsonb->>'total')::numeric = $5
      LIMIT 1`,
    [companyId, prep.kind, extraction.counterpartyName, extraction.date, String(extraction.total)]
  );
  const businessDuplicate = bizDup.rows.length > 0;

  // Settle the reserved attempt from trusted provider usage (or the conservative
  // reservation when usage is absent — never zero, never client-supplied).
  await settleAttempt(tx, companyId, prep.attemptId, raw.usage, raw.requestId);

  const ins = await tx.query<{ id: string }>(
    `INSERT INTO ocr_extractions
       (company_id, kind, image_sha256, mime, page_count, raw_text, extraction_jsonb, confidence, model, prompt_version, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7::JSONB, $8, $9, $10, $11, $12)
     RETURNING id::text AS id`,
    [
      companyId,
      prep.kind,
      prep.imageHash,
      prep.mime,
      prep.pageCount || 1,
      extraction.rawText || null,
      JSON.stringify(extraction),
      extraction.confidence ?? 0,
      raw.model,
      OCR_PROMPT_VERSION,
      status,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ocr.extract',
    tableName: 'ocr_extractions',
    recordId: 0,
    newValues: { id: ins.rows[0].id, kind: prep.kind, mime: prep.mime, pageCount: prep.pageCount || 1, confidence: extraction.confidence, model: raw.model, status, businessDuplicate },
  });

  return { id: ins.rows[0].id, imageHash: prep.imageHash, extraction, model: raw.model, duplicate: false, needsReview, businessDuplicate, pageCount: prep.pageCount || 1 };
}

export async function getExtraction(tx: Transaction, companyId: number, id: string) {
  const res = await tx.query<any>(
    `SELECT id::text AS id, kind, mime, page_count, matched_vendor_id, prepared_action_id, extraction_jsonb, confidence, model, status, created_at::text AS created_at
       FROM ocr_extractions WHERE company_id = $1 AND id = $2::uuid LIMIT 1`,
    [companyId, id]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Extraction not found', 'OCR_NOT_FOUND');
  return res.rows[0];
}

/**
 * Confirm an OCR extraction for review/draft workflow without silently posting
 * to the ledger. For supplier_bill/receipt extractions, records confirmed status,
 * matches any existing vendor by name, checks for duplicate bills, and creates a
 * pending review record so accounting controls stay intact.
 */
export async function confirmOcrForReview(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string },
  id: string,
  overrides: { counterpartyName?: string; date?: string; total?: number; vendorId?: number | null } = {}
): Promise<{
  id: string;
  status: string;
  matchedVendorId: number | null;
  matchedVendorName: string | null;
  duplicateBillNumber: string | null;
  autoCreateDraftEnabled: boolean;
}> {
  const rowRes = await tx.query<any>(
    `SELECT id::text AS id, kind, extraction_jsonb, status
       FROM ocr_extractions WHERE company_id = $1 AND id = $2::uuid FOR UPDATE`,
    [companyId, id]
  );
  if (rowRes.rows.length === 0) throw new AccountingError(404, 'Extraction not found', 'OCR_NOT_FOUND');
  const row = rowRes.rows[0];
  const ext = (row.extraction_jsonb || {}) as OcrExtraction;
  const vendorName = String(overrides.counterpartyName || ext.counterpartyName || '').trim();
  const billDate = String(overrides.date || ext.date || '').trim();
  const total = Number(overrides.total ?? ext.total ?? 0);

  let matchedVendorId: number | null = overrides.vendorId ? Number(overrides.vendorId) : null;
  let matchedVendorName: string | null = null;
  if (matchedVendorId) {
    const vRes = await tx.query<{ id: number; company_name: string }>(
      `SELECT id, company_name FROM vendors WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, matchedVendorId]
    );
    if (vRes.rows[0]) {
      matchedVendorName = vRes.rows[0].company_name;
    } else {
      matchedVendorId = null;
    }
  } else if (vendorName) {
    const exactRes = await tx.query<{ id: number; company_name: string }>(
      `SELECT id, company_name FROM vendors
        WHERE company_id = $1 AND lower(company_name) = lower($2) LIMIT 1`,
      [companyId, vendorName]
    );
    if (exactRes.rows[0]) {
      matchedVendorId = Number(exactRes.rows[0].id);
      matchedVendorName = exactRes.rows[0].company_name;
    } else {
      // Fuzzy supplier match on normalized substring prefix/token overlap
      const cleanPattern = vendorName.replace(/[%_\\]/g, '').trim();
      if (cleanPattern.length >= 3) {
        const fuzzyRes = await tx.query<{ id: number; company_name: string }>(
          `SELECT id, company_name FROM vendors
            WHERE company_id = $1 AND (lower(company_name) LIKE '%' || lower($2) || '%' OR lower($2) LIKE '%' || lower(company_name) || '%')
            ORDER BY LENGTH(company_name) ASC LIMIT 1`,
          [companyId, cleanPattern]
        );
        if (fuzzyRes.rows[0]) {
          matchedVendorId = Number(fuzzyRes.rows[0].id);
          matchedVendorName = fuzzyRes.rows[0].company_name;
        }
      }
    }
  }

  let duplicateBillNumber: string | null = null;
  if (matchedVendorId && billDate && total > 0) {
    const dupRes = await tx.query<{ bill_number: string }>(
      `SELECT bill_number FROM bills
        WHERE company_id = $1 AND vendor_id = $2 AND bill_date = $3::date AND total = $4
        LIMIT 1`,
      [companyId, matchedVendorId, billDate, total]
    );
    duplicateBillNumber = dupRes.rows[0]?.bill_number ?? null;
  }

  const { getConfiguredAiSettings } = await import('./settingsService.ts');
  const aiSettings = await getConfiguredAiSettings(tx, companyId);

  await tx.query(
    `UPDATE ocr_extractions
        SET status = 'confirmed',
            confirmed_doc_type = $3,
            matched_vendor_id = COALESCE($4, matched_vendor_id)
      WHERE company_id = $1 AND id = $2::uuid`,
    [companyId, id, String(row.kind), matchedVendorId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ocr.confirmed_for_review',
    tableName: 'ocr_extractions',
    recordId: 0,
    newValues: { id, kind: row.kind, matchedVendorId, duplicateBillNumber, autoCreateDraftEnabled: aiSettings.ocrAutoCreateDraft },
  });

  return {
    id,
    status: 'confirmed',
    matchedVendorId,
    matchedVendorName,
    duplicateBillNumber,
    autoCreateDraftEnabled: aiSettings.ocrAutoCreateDraft,
  };
}

/**
 * Prepare a maker-checker pending `create_bill_draft` action from an OCR
 * extraction. NEVER posts directly to the General Ledger or creates a bill
 * until a separate approval & execution step runs.
 */
export async function prepareBillDraftFromOcr(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string },
  id: string,
  overrides: { vendorId?: number | null; counterpartyName?: string; billNumber?: string; date?: string; total?: number } = {}
): Promise<{
  id: string;
  actionId: number;
  status: string;
  matchedVendorId: number | null;
  matchedVendorName: string | null;
  duplicateBillNumber: string | null;
}> {
  const rowRes = await tx.query<any>(
    `SELECT id::text AS id, kind, extraction_jsonb, matched_vendor_id, prepared_action_id
       FROM ocr_extractions WHERE company_id = $1 AND id = $2::uuid FOR UPDATE`,
    [companyId, id]
  );
  if (rowRes.rows.length === 0) throw new AccountingError(404, 'Extraction not found', 'OCR_NOT_FOUND');
  const row = rowRes.rows[0];
  const ext = (row.extraction_jsonb || {}) as OcrExtraction;

  // Idempotent return if already prepared
  if (row.prepared_action_id) {
    return {
      id,
      actionId: Number(row.prepared_action_id),
      status: 'pending',
      matchedVendorId: row.matched_vendor_id ? Number(row.matched_vendor_id) : null,
      matchedVendorName: ext.counterpartyName || null,
      duplicateBillNumber: null,
    };
  }

  const confirmed = await confirmOcrForReview(tx, companyId, actor, id, {
    counterpartyName: overrides.counterpartyName,
    date: overrides.date,
    total: overrides.total,
    vendorId: overrides.vendorId ?? (row.matched_vendor_id ? Number(row.matched_vendor_id) : null),
  });

  if (!confirmed.matchedVendorId) {
    throw new AccountingError(400, 'Select a matching supplier before preparing an AP draft', 'OCR_VENDOR_REQUIRED');
  }
  if (confirmed.duplicateBillNumber) {
    throw new AccountingError(
      409,
      `Possible duplicate bill detected (${confirmed.duplicateBillNumber}) for this supplier, date, and amount`,
      'OCR_DUPLICATE_BILL'
    );
  }

  const rawLines = Array.isArray(ext.lines) && ext.lines.length > 0
    ? ext.lines.map((l) => ({
        description: String(l.description || 'Scanned line item'),
        quantity: Number(l.quantity) || 1,
        rate: Number(l.rate) || 0,
      }))
    : [{ description: ext.reference || `OCR ${row.kind}`, quantity: 1, rate: Number(overrides.total ?? ext.total ?? 0) }];

  const { proposeAction } = await import('./aiService.ts');
  const action = await proposeAction(
    tx,
    companyId,
    actor.userId,
    null,
    'create_bill_draft',
    `OCR AP Bill Draft — ${confirmed.matchedVendorName || ext.counterpartyName} (${ext.currency || ''} ${Number(overrides.total ?? ext.total ?? 0).toFixed(2)})`.trim(),
    {
      vendorId: confirmed.matchedVendorId,
      billNumber: overrides.billNumber || ext.reference || undefined,
      billDate: overrides.date || ext.date || new Date().toISOString().slice(0, 10),
      currencyCode: ext.currency || undefined,
      memo: `Prepared from OCR extraction ${id}`,
      ocrExtractionId: id,
      lines: rawLines,
    },
    { isAiGenerated: true }
  );

  await tx.query(
    `UPDATE ocr_extractions SET prepared_action_id = $3, matched_vendor_id = $4 WHERE company_id = $1 AND id = $2::uuid`,
    [companyId, id, action.id, confirmed.matchedVendorId]
  );

  return {
    id,
    actionId: action.id,
    status: action.status,
    matchedVendorId: confirmed.matchedVendorId,
    matchedVendorName: confirmed.matchedVendorName,
    duplicateBillNumber: null,
  };
}

/**
 * Retention: delete extractions older than the given number of days that were
 * never confirmed (status 'extracted' or 'discarded'). Confirmed extractions are
 * kept as audit evidence of what was scanned.
 */
export async function purgeExpiredOcr(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string },
  olderThanDays = 90
): Promise<{ purged: number }> {
  const res = await tx.query<{ id: string }>(
    `DELETE FROM ocr_extractions
      WHERE company_id = $1
        AND status IN ('extracted', 'discarded')
        AND created_at < NOW() - ($2 || ' days')::INTERVAL
      RETURNING id::text AS id`,
    [companyId, String(Math.max(1, Math.floor(olderThanDays)))]
  );
  const purged = res.rows.length;
  if (purged > 0) {
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'ocr.retention_purged',
      tableName: 'ocr_extractions',
      recordId: 0,
      newValues: { purged, olderThanDays },
    });
  }
  return { purged };
}

async function sha256(input: string): Promise<string> {
  const crypto = await import('node:crypto');
  return crypto.createHash('sha256').update(input).digest('hex');
}