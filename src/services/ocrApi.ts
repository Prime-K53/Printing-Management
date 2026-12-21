import { requestJson } from './http';

export type OcrKind = 'quote' | 'invoice' | 'receipt' | 'supplier_bill';

export interface OcrLine {
  description: string;
  quantity: number;
  rate: number;
  amount: number;
  confidence?: number;
}

export interface OcrExtraction {
  kind: OcrKind;
  counterpartyName: string;
  counterpartyPhone?: string | null;
  counterpartyEmail?: string | null;
  date: string;
  currency: string;
  taxRate?: number | null;
  paymentMethod?: string | null;
  reference?: string | null;
  discount?: number | null;
  lines: OcrLine[];
  subtotal: number;
  tax?: number | null;
  total: number;
  confidence: number;
  rawText?: string | null;
}

export interface OcrExtractResult {
  id: string;
  imageHash: string;
  extraction: OcrExtraction;
  model: string;
  duplicate: boolean;
  /** Confidence below the gate — the draft must be reviewed before use. */
  needsReview: boolean;
  /** A prior non-identical document with the same business identity exists. */
  businessDuplicate: boolean;
  /** Estimated page count for PDF uploads (1 for images). */
  pageCount?: number;
}

export interface OcrCapabilitiesResponse {
  capabilities: {
    supported: Array<{
      provider: 'openai' | 'gemini' | 'anthropic';
      label: string;
      models: Array<{ model: string; maxOutputTokens: number }>;
      tokenAccountingBasis: string;
    }>;
    unsupported: Array<{ provider: string; reason: string }>;
    safeguards: {
      allowedMimeTypes: string[];
      maxPayloadBytes: number;
      maxDimension: number;
      maxPixels: number;
    };
  };
  confidenceThreshold: number;
  currentConfig: {
    configured: boolean;
    enabled: boolean;
    provider: string | null;
    modelName: string | null;
    ocrEligible: boolean;
    maxOutputTokens: number | null;
    reason: string | null;
  };
}

export const ocrApi = {
  async capabilities(): Promise<OcrCapabilitiesResponse> {
    return requestJson<OcrCapabilitiesResponse>('/api/ai/ocr/capabilities');
  },
  async extract(kind: OcrKind, imageBase64: string, mime?: string): Promise<OcrExtractResult> {
    return requestJson<OcrExtractResult>('/api/ai/ocr/extract', {
      method: 'POST',
      body: JSON.stringify({ kind, imageBase64, mime }),
    });
  },
  async get(id: string): Promise<{ id: string; kind: string; mime?: string; page_count?: number; matched_vendor_id?: number | null; prepared_action_id?: number | null; extraction_jsonb: OcrExtraction; confidence: number; model: string; status: string }> {
    return requestJson(`/api/ai/ocr/${id}`);
  },
  async prepareBillDraft(
    id: string,
    payload: { vendorId?: number | null; counterpartyName?: string; billNumber?: string; date?: string; total?: number }
  ): Promise<{ id: string; actionId: number; status: string; matchedVendorId: number | null; matchedVendorName: string | null; duplicateBillNumber: string | null }> {
    return requestJson(`/api/ai/ocr/${encodeURIComponent(id)}/prepare-bill-draft`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};