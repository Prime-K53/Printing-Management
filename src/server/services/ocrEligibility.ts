/**
 * D-08/R3 — OCR-only provider/model eligibility policy.
 *
 * OCR is permitted ONLY for exact, individually verified provider/model
 * configurations whose provider contract establishes a defensible maximum
 * image-token count for the exact request representation AND an enforceable
 * output-token ceiling. This policy is OCR-specific: it does NOT restrict the
 * global AI chat provider selector.
 *
 * Verified basis (accessed 2026-11-27):
 *   OpenAI image tokens (tile-based, detail:"high"):
 *     https://developers.openai.com/api/docs/guides/images-vision
 *     - Scale to fit 2048x2048 (no enlarge); if shortest side > 768, scale it to
 *       768 (round the other dimension down); count 512px squares; each tile
 *       costs `tileTokens`; add `baseTokens`.
 *     - gpt-4o / gpt-4.1: base 85, tile 170. gpt-4o-mini: base 2833, tile 5667.
 *   OpenAI output ceiling: `max_tokens` / `max_completion_tokens`
 *     https://developers.openai.com/api/docs/guides/token-counting
 *
 *   Anthropic image tokens:
 *     https://docs.anthropic.com/en/docs/build-with-claude/vision
 *     - Scale longest edge down to fit <= 1568px preserving aspect ratio.
 *     - Defensible image token upper bound: ceil((scaledW * scaledH) / 750).
 *   Anthropic output ceiling: `max_tokens` on /v1/messages (enforced in aiProvider.ts).
 *
 * Rejected for OCR (fail closed):
 *   - Gemini/Anthropic/OpenAI models outside the allowlist: fail closed.
 *   - OpenRouter: multi-model proxy; underlying model/image accounting unknown.
 *   - Other / unknown models or cross-provider mismatches: no verified contract.
 */

export type OcrSupportedProvider = 'openai' | 'gemini' | 'anthropic';

export interface OcrModelPolicy {
  provider: OcrSupportedProvider;
  model: string;
  baseImageTokens: number;
  tileTokens: number;
  /** Documented maximum output tokens for the model (reserved + enforced). */
  maxOutputTokens: number;
}

const OCR_ALLOWLIST: Record<string, OcrModelPolicy> = {
  'openai/gpt-4o': { provider: 'openai', model: 'gpt-4o', baseImageTokens: 85, tileTokens: 170, maxOutputTokens: 16_384 },
  'openai/gpt-4o-mini': { provider: 'openai', model: 'gpt-4o-mini', baseImageTokens: 2833, tileTokens: 5667, maxOutputTokens: 16_384 },
  'openai/gpt-4.1': { provider: 'openai', model: 'gpt-4.1', baseImageTokens: 85, tileTokens: 170, maxOutputTokens: 32_768 },
  // Gemini vision/document models. Token accounting is a conservative fixed
  // allowance (Gemini docs give only a rough formula), not a tight bound.
  // Verified live on 2026-12-25: 32x32 PNG used 1,089 image tokens vs 1,282
  // reserved (base 1,024 + 1 tile * 258).
  'gemini/gemini-3.5-flash-lite': { provider: 'gemini', model: 'gemini-3.5-flash-lite', baseImageTokens: 1_024, tileTokens: 258, maxOutputTokens: 16_384 },
  'gemini/gemini-3.5-flash': { provider: 'gemini', model: 'gemini-3.5-flash', baseImageTokens: 1_024, tileTokens: 258, maxOutputTokens: 32_768 },
  // Legacy / grandfathered Gemini entries (API returns 404 for new accounts as of 2026-12-25).
  'gemini/gemini-2.0-flash': { provider: 'gemini', model: 'gemini-2.0-flash', baseImageTokens: 1_024, tileTokens: 258, maxOutputTokens: 8_192 },
  'gemini/gemini-2.5-flash': { provider: 'gemini', model: 'gemini-2.5-flash', baseImageTokens: 1_024, tileTokens: 258, maxOutputTokens: 16_384 },
  'gemini/gemini-2.5-pro': { provider: 'gemini', model: 'gemini-2.5-pro', baseImageTokens: 1_024, tileTokens: 258, maxOutputTokens: 32_768 },
  'gemini/gemini-4-carbon': { provider: 'gemini', model: 'gemini-4-carbon', baseImageTokens: 1_024, tileTokens: 258, maxOutputTokens: 16_384 },
  // Anthropic native vision models (base64 image block + enforceable max_tokens).
  'anthropic/claude-3-5-sonnet-20241022': { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022', baseImageTokens: 0, tileTokens: 750, maxOutputTokens: 8_192 },
  'anthropic/claude-3-7-sonnet-20250219': { provider: 'anthropic', model: 'claude-3-7-sonnet-20250219', baseImageTokens: 0, tileTokens: 750, maxOutputTokens: 16_384 },
  'anthropic/claude-sonnet-4-0': { provider: 'anthropic', model: 'claude-sonnet-4-0', baseImageTokens: 0, tileTokens: 750, maxOutputTokens: 16_384 },
  'anthropic/claude-sonnet-4-5': { provider: 'anthropic', model: 'claude-sonnet-4-5', baseImageTokens: 0, tileTokens: 750, maxOutputTokens: 16_384 },
  'anthropic/claude-opus-4-0': { provider: 'anthropic', model: 'claude-opus-4-0', baseImageTokens: 0, tileTokens: 750, maxOutputTokens: 16_384 },
  'anthropic/claude-haiku-4-5': { provider: 'anthropic', model: 'claude-haiku-4-5', baseImageTokens: 0, tileTokens: 750, maxOutputTokens: 8_192 },
};

/** Case/prefix normalization: trims, lowercases, strips a leading provider prefix. */
function normalizeModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^(?:models\/|google\/|gemini\/|anthropic\/)/, '');
}

function normalizeProvider(provider: string): string {
  return provider.trim().toLowerCase();
}

/**
 * Resolve a provider/model to a verified policy. Exact match after
 * normalization; no substring inference. Text-only/unknown models return null.
 */
export function resolveOcrModel(provider: string, model: string): OcrModelPolicy | null {
  if (!provider || !model) return null;
  const p = normalizeProvider(provider);
  const m = normalizeModel(model);
  return OCR_ALLOWLIST[`${p}/${m}`] ?? null;
}

/**
 * Defensible maximum image-token count for the EXACT request representation.
 * Deterministic from decoded dimensions:
 *  - Anthropic: scale longest edge <= 1568px, tokens = ceil((w * h) / 750)
 *  - OpenAI / Gemini: scale <= 2048x2048, shortest <= 768px, 512px tile grid
 */
export function ocrImageTokens(policy: OcrModelPolicy, width: number, height: number): number {
  let w = Math.max(1, Math.floor(width));
  let h = Math.max(1, Math.floor(height));

  if (policy.provider === 'anthropic') {
    const scale = Math.min(1, 1568 / Math.max(w, h));
    if (scale < 1) {
      w = Math.max(1, Math.floor(w * scale));
      h = Math.max(1, Math.floor(h * scale));
    }
    return Math.max(1, Math.ceil((w * h) / 750));
  }

  // Scale down to fit a 2048x2048 square (never enlarge).
  const fit = Math.min(1, 2048 / w, 2048 / h);
  if (fit < 1) { w = Math.floor(w * fit); h = Math.floor(h * fit); }
  // If the shortest side exceeds 768, scale it down to 768 (round other down).
  const shortest = Math.min(w, h);
  if (shortest > 768) {
    const s = 768 / shortest;
    w = Math.floor(w * s);
    h = Math.floor(h * s);
  }
  w = Math.max(1, w); h = Math.max(1, h);
  const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
  return policy.baseImageTokens + policy.tileTokens * tiles;
}

/**
 * Conservative upper bound for PDF document OCR tokens by page count.
 * Uses a safe per-page allowance grounded in provider document token ceilings.
 */
export function ocrPdfTokens(policy: OcrModelPolicy, pageCount: number): number {
  const pages = Math.max(1, Math.min(50, Math.floor(pageCount || 1)));
  if (policy.provider === 'anthropic') return pages * 3_000;
  if (policy.provider === 'gemini') return pages * 1_536;
  return pages * 2_500;
}

export interface OcrProviderMatrixEntry {
  provider: OcrSupportedProvider;
  label: string;
  models: Array<{ model: string; maxOutputTokens: number }>;
  tokenAccountingBasis: string;
}

export interface OcrProviderCapabilities {
  supported: OcrProviderMatrixEntry[];
  unsupported: Array<{ provider: string; reason: string }>;
  safeguards: {
    allowedMimeTypes: string[];
    maxPayloadBytes: number;
    maxDimension: number;
    maxPixels: number;
  };
}

export function listSupportedOcrProviders(): OcrProviderCapabilities {
  const byProvider: Record<OcrSupportedProvider, OcrProviderMatrixEntry> = {
    openai: {
      provider: 'openai',
      label: 'OpenAI Vision',
      models: [],
      tokenAccountingBasis: '512px tile grid (detail:high) + max_tokens ceiling',
    },
    gemini: {
      provider: 'gemini',
      label: 'Google Gemini Vision',
      models: [],
      tokenAccountingBasis: 'Conservative image allowance + maxOutputTokens ceiling',
    },
    anthropic: {
      provider: 'anthropic',
      label: 'Anthropic Claude Vision',
      models: [],
      tokenAccountingBasis: '1568px long-edge scaling, ceil(w*h/750) + max_tokens ceiling',
    },
  };

  for (const policy of Object.values(OCR_ALLOWLIST)) {
    byProvider[policy.provider].models.push({
      model: policy.model,
      maxOutputTokens: policy.maxOutputTokens,
    });
  }

  return {
    supported: [byProvider.openai, byProvider.gemini, byProvider.anthropic],
    unsupported: [
      {
        provider: 'openrouter',
        reason: 'Multi-model proxy cannot guarantee deterministic image-token accounting; fails closed for OCR.',
      },
      {
        provider: 'unlisted',
        reason: 'Any text-only or unlisted model without a verified vision token bound fails closed for OCR.',
      },
    ],
    safeguards: {
      allowedMimeTypes: ['image/png', 'image/jpeg', 'application/pdf'],
      maxPayloadBytes: 10 * 1024 * 1024,
      maxDimension: 8000,
      maxPixels: 40_000_000,
    },
  };
}

// Defensible framing allowance, grounded in OpenAI's documented token-counting
// guidance (cookbook "How to count tokens with tiktoken"): for chat models each
// message adds a small fixed structural overhead (tokens_per_message = 3 for
// gpt-4 / 4 for gpt-3.5, plus a reply primer of 3) ON TOP of the message text.
// The documented structural overhead is therefore <= ~5 tokens/message. We use
// 16 (>= 3x the documented maximum) as a conservative upper bound, and we ALSO
// count each message's role string bytes below, so role tokens are covered by
// the byte bound rather than this constant. This is a documented, conservative
// allowance, not a ChatML guess.
export const OCR_MESSAGE_FRAMING_TOKENS = 16;
// Request-level overhead (reply primer + envelope). The model name and
// max_tokens are request parameters, not input tokens; 16 is a conservative guard.
export const OCR_REQUEST_OVERHEAD_TOKENS = 16;

/**
 * D-08/R4-A — provably conservative UPPER BOUND on the text input tokens for
 * the exact OCR request. NOT an estimate.
 *
 * Proof: for any UTF-8 byte stream, a BPE tokenizer produces at most one token
 * per byte (a token always consumes >= 1 input byte), so
 *     content_tokens <= utf8_byte_length(content), and likewise role_tokens <=
 *     utf8_byte_length(role). Summing content + role bytes over every message,
 *     then adding the documented conservative per-message structural allowance
 *     and request overhead, yields a deterministic upper bound valid for ASCII,
 *     Unicode, emoji, non-Latin scripts and adversarial input alike. Image data
 *     URLs are excluded here (image tokens are reserved separately).
 */
export function conservativeTextTokens(messages: Array<{ role?: string; content?: string }>): number {
  let bytes = 0;
  for (const m of messages || []) {
    const c = typeof m?.content === 'string' ? m.content : '';
    const role = typeof m?.role === 'string' ? m.role : '';
    bytes += Buffer.byteLength(c, 'utf8') + Buffer.byteLength(role, 'utf8');
  }
  const framing = (messages?.length || 0) * OCR_MESSAGE_FRAMING_TOKENS;
  return bytes + framing + OCR_REQUEST_OVERHEAD_TOKENS;
}
