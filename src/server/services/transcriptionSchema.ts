import { z } from 'zod';
import { AccountingError } from './accountingEngine.ts';

/**
 * Structured transcription output returned by the vision/document model.
 *
 * The model is instructed to return ONLY the raw JSON (rawText, blocks,
 * confidence, warnings, and optional language/pageCount). The server:
 *  - validates it with `RawTranscriptionSchema`,
 *  - recomputes the overall confidence from block confidences (never trusts a
 *    model-supplied overall figure),
 *  - injects trusted metadata (detected format, model, prompt version),
 *  - rejects empty extractions with a typed error.
 */

export const TRANSCRIPTION_PROMPT_VERSION = 'v1';

export type TranscriptionFormat = 'pdf' | 'png' | 'jpeg';

export const TranscriptionBlockSchema = z.object({
  section: z.string().min(1),
  text: z.string(),
  confidence: z.number().min(0).max(1),
  page: z.number().int().positive().optional().nullable(),
});
export type TranscriptionBlock = z.infer<typeof TranscriptionBlockSchema>;

/** Metadata the MODEL may supply (everything else is server-injected). */
export const ModelMetadataSchema = z.object({
  language: z.string().optional().nullable(),
  pageCount: z.number().int().positive().optional().nullable(),
});

/** Full, trusted metadata persisted with the result. */
export const TranscriptionMetadataSchema = ModelMetadataSchema.extend({
  detectedFormat: z.enum(['pdf', 'png', 'jpeg']),
  model: z.string(),
  promptVersion: z.string(),
});
export type TranscriptionMetadata = z.infer<typeof TranscriptionMetadataSchema>;

/** Raw model output (before server enrichment). */
export const RawTranscriptionSchema = z.object({
  rawText: z.string(),
  blocks: z.array(TranscriptionBlockSchema),
  confidence: z.number().min(0).max(1),
  warnings: z.array(z.string()),
  metadata: ModelMetadataSchema.optional().default({}),
});

/** Final structured result (after server enrichment). */
export const TranscriptionResultSchema = z.object({
  rawText: z.string(),
  blocks: z.array(TranscriptionBlockSchema),
  confidence: z.number().min(0).max(1),
  warnings: z.array(z.string()),
  metadata: TranscriptionMetadataSchema,
});
export type TranscriptionResult = z.infer<typeof TranscriptionResultSchema>;

export interface TranscriptionContext {
  detectedFormat: TranscriptionFormat;
  model: string;
  promptVersion?: string;
}

/** Strip optional ```json fences and parse the model output. */
export function parseTranscription(
  rawContent: string,
  ctx: TranscriptionContext
): TranscriptionResult {
  let json: unknown;
  try {
    const cleaned = String(rawContent || '')
      .replace(/```json/gi, '')
      .replace(/```/g, '')
      .trim();
    json = JSON.parse(cleaned);
  } catch {
    throw new AccountingError(
      422,
      'The model returned an unreadable transcription. Please try again.',
      'TRANSCRIPTION_INVALID'
    );
  }

  const parsed = RawTranscriptionSchema.safeParse(json);
  if (!parsed.success) {
    throw new AccountingError(
      422,
      `The transcription was incomplete: ${parsed.error.issues[0]?.message || 'invalid'}`,
      'TRANSCRIPTION_INVALID'
    );
  }

  const value = parsed.data;
  if (!value.rawText || value.rawText.trim().length === 0) {
    throw new AccountingError(
      422,
      'No text could be extracted from this document. It may be blank or unreadable.',
      'TRANSCRIPTION_EMPTY'
    );
  }

  // Recompute overall confidence from block confidences (never trust the model's
  // overall figure). Fall back to the model value only when no blocks exist.
  const blockConfidences = value.blocks
    .map(b => Number(b.confidence))
    .filter(n => Number.isFinite(n));
  const overall = blockConfidences.length
    ? blockConfidences.reduce((a, b) => a + b, 0) / blockConfidences.length
    : Number(value.confidence) || 0;
  const confidence = Math.max(0, Math.min(1, overall));

  const warnings = [...value.warnings];
  if (confidence < 0.6 && !warnings.some(w => /confidence/i.test(w))) {
    warnings.push(`Low confidence (${Math.round(confidence * 100)}%) — please review the text.`);
  }

  return {
    rawText: value.rawText,
    blocks: value.blocks,
    confidence,
    warnings,
    metadata: {
      language: value.metadata.language ?? null,
      pageCount: value.metadata.pageCount ?? null,
      detectedFormat: ctx.detectedFormat,
      model: ctx.model,
      promptVersion: ctx.promptVersion || TRANSCRIPTION_PROMPT_VERSION,
    },
  };
}