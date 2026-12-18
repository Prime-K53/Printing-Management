import React from 'react';
import { pdf } from '@react-pdf/renderer';
import type { DocType } from './stubs/stores/documentStore';
import { PrimeDocument } from './PrimeDocument';
import type { PrimeColorMode } from './pdfPrintMode';
import type { PrimeDocData } from './schemas';
import type { CompanyConfig } from './stubs/types';
import { getStoredCompanyConfig, initializePrimePdfFonts } from './templateSettings';
import { platform } from './stubs/services/platform';
import { isPdfDebugLoggingEnabled } from './stubs/utils/debugFlags';
import { validateDocumentData } from './documentValidation';
import { ensureBackendDocumentSecurity } from './documentSecurity';
import { stripTransportReserveFields } from '../shared/transportReserveSanitizer';

export const DEFAULT_PDF_TIMEOUT_MS = 45000;
const MIN_VALID_SIZE = 10240;
const MAX_ITEM_WARN = 500;
const PDF_HEADER = '%PDF-';
const pdfDebugLoggingEnabled = isPdfDebugLoggingEnabled();

const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

const pdfLog = (event: string, meta?: Record<string, unknown>) => {
  if (!pdfDebugLoggingEnabled) return;
  const entry = { ts: Date.now(), event, ...meta };
  if (platform.isDesktop) {
    platform.api.log({ message: `[PDF Gen] ${event}`, ...meta });
  }
  console.log('[PDF Gen]', JSON.stringify(entry));
};

const withTimeout = async <T,>(op: Promise<T>, ms: number, label: string): Promise<T> => {
  let id = 0;
  const timeout = new Promise<T>((_, rej) => {
    id = window.setTimeout(() => rej(new Error(`${label} timed out (${ms}ms)`)), ms);
  });
  try {
    return await Promise.race([op, timeout]);
  } finally {
    window.clearTimeout(id);
  }
};

const validateBlob = (blob: Blob, type: DocType): void => {
  const { size } = blob;
  if (size <= 0) throw new Error(`Generated PDF is empty (0 bytes) for ${type}`);
  if (blob.type && blob.type !== 'application/pdf') {
    throw new Error(`Unexpected MIME type "${blob.type}" for ${type}`);
  }
  if (size < MIN_VALID_SIZE && type !== 'FISCAL_REPORT') {
    pdfLog('small-pdf-warning', { type, size, minExpected: MIN_VALID_SIZE });
  }
};

const verifyHeader = async (blob: Blob): Promise<void> => {
  const headerBytes = await blob.slice(0, PDF_HEADER.length).arrayBuffer();
  const header = new TextDecoder().decode(headerBytes);
  if (!header.startsWith(PDF_HEADER)) {
    throw new Error(`Invalid PDF header "${header}". Expected "${PDF_HEADER}"`);
  }
};

// PrimeDocument renders `items` (desc/qty/price/total). Raw API/local
// shapes carry `lines` (description/quantity/rate/amount) instead — map
// them across so previews built from those shapes render their rows
// instead of failing validation or printing blank.
const withPrimeItems = (data: Record<string, any>): Record<string, any> => {
  if (Array.isArray(data?.items) || !Array.isArray(data?.lines)) return data;
  const items = data.lines.map((l: any) => ({
    ...l,
    desc: l?.desc ?? l?.description ?? l?.name ?? '',
    qty: l?.qty ?? l?.quantity ?? 0,
    price: l?.price ?? l?.rate ?? 0,
    total: l?.total ?? l?.amount ?? 0,
  }));
  return { ...data, items };
};

export const prepareDocumentForPdf = async (
  type: DocType,
  data: PrimeDocData,
  config?: CompanyConfig | null,
  options?: { validate?: boolean; allowOfflinePreview?: boolean; snapshot?: boolean },
): Promise<PrimeDocData> => {
  const effectiveConfig = config ?? getStoredCompanyConfig();
  const sanitizedInput = stripTransportReserveFields(data);
  if (options?.validate) {
    const check = validateDocumentData(type, sanitizedInput as Record<string, any>);
    if (!check.valid) {
      throw new Error(check.error || `Document validation failed for ${type}`);
    }
  }

  const raw = withPrimeItems((sanitizedInput || {}) as Record<string, any>);
  if (
    typeof raw.securityQrCodeDataUrl === 'string' &&
    raw.securityQrCodeDataUrl.startsWith('data:image/png;base64,') &&
    (raw.verificationToken || options?.allowOfflinePreview)
  ) {
    return stripTransportReserveFields(raw) as PrimeDocData;
  }

  const payload = raw?.type ? raw : { ...raw, type };
  const secured = await ensureBackendDocumentSecurity(type, payload, {
    companyName: effectiveConfig?.companyName,
    allowOfflinePreview: options?.allowOfflinePreview ?? false,
    snapshot: options?.snapshot,
  });

  if (
    typeof (secured as any)?.securityQrCodeDataUrl !== 'string' ||
    !(secured as any).securityQrCodeDataUrl.startsWith('data:image/png;base64,')
  ) {
    throw new Error(`Mandatory verification QR code could not be prepared for ${type}.`);
  }

  return stripTransportReserveFields(secured) as PrimeDocData;
};

export const generatePrimeDocumentBlob = async (
  type: DocType,
  data: PrimeDocData,
  config?: CompanyConfig | null,
  timeoutMs = DEFAULT_PDF_TIMEOUT_MS,
  // 'brand' keeps full colors (preview/download); 'mono' renders B/W for the
  // printer — text black, fills grayscale (backgrounds stay visible), logo
  // converted to grayscale (QR untouched).
  colorMode: PrimeColorMode = 'brand',
  options?: { allowOfflinePreview?: boolean; snapshot?: boolean },
): Promise<Blob> => {
  const d = data as { items?: unknown[] };
  const itemCount = Array.isArray(d.items) ? d.items.length : 0;
  pdfLog('start', { type, itemCount, timeoutMs, colorMode });

  await initializePrimePdfFonts();

  if (itemCount > MAX_ITEM_WARN) {
    pdfLog('large-document', { type, itemCount });
    await yieldToUi();
  }

  let effectiveConfig = config ?? getStoredCompanyConfig();
  if (effectiveConfig) {
    try {
      const { hydrateCompanyPdfAssets, withGrayscaleLogoForPrint } = await import('./companyAssetUtils');
      const hydrated = await hydrateCompanyPdfAssets(effectiveConfig);
      effectiveConfig = colorMode === 'mono' ? await withGrayscaleLogoForPrint(hydrated) : hydrated;
    } catch {
      // Best-effort asset hydration / grayscale conversion
    }
  }

  const securedData = await prepareDocumentForPdf(type, data, effectiveConfig, {
    validate: false,
    allowOfflinePreview: options?.allowOfflinePreview ?? false,
    snapshot: options?.snapshot,
  });
  const doc = <PrimeDocument type={type} data={securedData} configOverride={effectiveConfig} colorMode={colorMode} />;

  await yieldToUi();

  const start = performance.now();
  let blob: Blob;

  try {
    blob = await withTimeout(
      pdf(doc).toBlob(),
      timeoutMs,
      `PDF generation (${type})`,
    );
  } catch (err: any) {
    pdfLog('generation-failed', { type, error: err.message, itemCount });
    throw err;
  }

  const duration = Math.round(performance.now() - start);
  pdfLog('blob-received', { type, size: blob.size, durationMs: duration });

  try {
    await verifyHeader(blob);
    validateBlob(blob, type);
    pdfLog('validation-passed', { type, size: blob.size, durationMs: duration });
  } catch (err: any) {
    pdfLog('validation-failed', { type, error: err.message, durationMs: duration });
    throw err;
  }

  return blob;
};

export const downloadPrimeDocument = async (
  type: DocType,
  data: PrimeDocData,
  config?: any,
  fileName?: string,
): Promise<void> => {
  const effectiveConfig = config ?? getStoredCompanyConfig();
  const validatedData = await prepareDocumentForPdf(type, data, effectiveConfig, {
    validate: true,
    allowOfflinePreview: false,
  });
  const blob = await generatePrimeDocumentBlob(type, validatedData, effectiveConfig);
  const name = fileName || `${type}_${(validatedData as any).number || (validatedData as any).receiptNumber || 'document'}.pdf`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
