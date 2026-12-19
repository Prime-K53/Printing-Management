import QRCode from 'qrcode';
import { documentQrApi } from '../services/v2Api';
import { scopedTenantStorageKey } from '../services/http';
import { resolveDocumentRegistryEntry } from '../shared/documentRegistry';

export type QrSecurityStatus = 'VERIFIED_ONLINE' | 'UNVERIFIABLE_OFFLINE_DRAFT';

const getCompanyNameFromStorage = (): string => {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return '';

  const keys = [
    scopedTenantStorageKey('nexus_company_config'),
    scopedTenantStorageKey('company_config'),
    'nexus_company_config',
    'company_config',
  ];
  for (const key of keys) {
    const saved = localStorage.getItem(key);
    if (!saved) continue;
    try {
      const parsed = JSON.parse(saved);
      const name = String(parsed?.companyName || '').trim();
      if (name) return name;
    } catch {
      // ignore corrupted cache entry
    }
  }
  return '';
};

const formatSecurityTimestamp = (value?: string) => {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
};

const resolveDocumentNumber = (data: any): string =>
  String(
    data?.number
    || data?.documentNumber
    || data?.invoiceNumber
    || data?.billNumber
    || data?.creditNumber
    || data?.orderNumber
    || data?.order_number
    || data?.salesOrderNumber
    || data?.jobNumber
    || data?.jobOrderNumber
    || data?.receiptNumber
    || data?.quotationNumber
    || data?.quotationId
    || data?.dnNumber
    || data?.deliveryNoteNumber
    || data?.delivery_number
    || data?.paymentNumber
    || data?.paymentId
    || data?.contractNumber
    || data?.statementNumber
    || data?.exchangeNumber
    || data?.reportName
    || data?.title
    || ''
  ).trim();

const resolveCreatedBy = (data: any): string =>
  String(
    data?.createdByName
    || data?.createdBy
    || data?.created_by
    || data?.cashierName
    || data?.cashier_name
    || data?.operatorName
    || data?.operator_name
    || ''
  ).trim();

const resolveCreatedAt = (data: any): string =>
  String(
    data?.createdAtIso
    || data?.createdAt
    || data?.created_at
    || data?.issueDate
    || data?.date
    || ''
  ).trim();

const resolvePositiveNumericId = (data: any): number | null => {
  for (const candidate of [data?.backendId, data?.documentId, data?.id]) {
    const n = Number(candidate);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
};

export const buildSecurityQrPayload = (data: any, companyName?: string) => {
  const docType = String(data?.documentType || data?.type || 'DOCUMENT').trim();
  const docNumber = resolveDocumentNumber(data);
  const verificationToken = String(data?.verificationToken || '').trim();
  const explicitVerifyUrl = String(data?.verificationUrl || '').trim();
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin.replace(/\/+$/, '')
      : '';

  if (verificationToken) {
    if (explicitVerifyUrl) return explicitVerifyUrl;
    const query = `doc=${encodeURIComponent(docType)}&num=${encodeURIComponent(docNumber)}&tok=${encodeURIComponent(verificationToken)}`;
    return origin ? `${origin}/verify?${query}` : `/verify?${query}`;
  }

  const resolvedCompanyName = String(companyName || data?.company?.name || '').trim() || getCompanyNameFromStorage();
  const createdOn = formatSecurityTimestamp(resolveCreatedAt(data));
  const createdBy = resolveCreatedBy(data);
  const parts = [
    'UNVERIFIABLE_OFFLINE_DRAFT',
    resolvedCompanyName,
    docType,
    docNumber,
    createdOn ? `drafted ${createdOn}` : '',
    createdBy ? `by ${createdBy}` : '',
  ].filter(Boolean);

  return parts.join(' | ');
};

async function generateQrDataUrl(payload: string): Promise<string> {
  const errorCorrectionLevel = payload.length > 100 ? 'L' : 'M';
  const dataUrl = await QRCode.toDataURL(payload, {
    errorCorrectionLevel,
    // 384px high-contrast PNG with 2-module quiet zone (paired with white
    // container padding in PDF) keeps individual modules larger and crisp
    // so cameras scan reliably even when printed compactly.
    margin: 2,
    width: 384,
    color: { dark: '#000000', light: '#ffffff' },
  });
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('QR raster generation returned an invalid PNG payload.');
  }
  return dataUrl;
}

export const attachDocumentSecurity = async <T extends Record<string, any>>(
  data: T,
  companyName?: string
): Promise<T> => {
  const verificationToken = String(data?.verificationToken || '').trim();
  const payload = buildSecurityQrPayload(data, companyName);
  const securityQrCodeDataUrl = await generateQrDataUrl(payload);
  const qrSecurityStatus: QrSecurityStatus = verificationToken
    ? 'VERIFIED_ONLINE'
    : 'UNVERIFIABLE_OFFLINE_DRAFT';

  return {
    ...data,
    securityQrPayload: payload,
    securityQrCodeDataUrl,
    qrSecurityStatus,
  };
};

export interface EnsureSecurityOptions {
  companyName?: string;
  /**
   * Explicitly permit offline/unregistered draft rendering (e.g. unit fixtures
   * or explicit offline draft mode). When false (default for issuance/print/
   * download), QR minting failure aborts PDF generation instead of silently
   * producing an unverifiable document.
   */
  allowOfflinePreview?: boolean;
  snapshot?: boolean;
}

export const ensureBackendDocumentSecurity = async <T extends Record<string, any>>(
  type: string,
  data: T,
  options?: EnsureSecurityOptions
): Promise<T> => {
  const base = (data && typeof data === 'object' ? (data.type ? data : { ...data, type }) : { type }) as Record<string, any>;
  const existingToken = String(base.verificationToken || '').trim();
  const existingQr = String(base.securityQrCodeDataUrl || '').trim();
  const existingPayload = String(base.securityQrPayload || base.verificationUrl || '').trim();

  if (existingToken) {
    if (existingQr.startsWith('data:image/png;base64,') && existingPayload) {
      return {
        ...base,
        securityQrPayload: existingPayload,
        securityQrCodeDataUrl: existingQr,
        qrSecurityStatus: 'VERIFIED_ONLINE',
      } as unknown as T;
    }
    return (await attachDocumentSecurity(base, options?.companyName)) as T;
  }

  const rawKind = String(base.documentKind || base.kind || type || '').trim();
  const entry = resolveDocumentRegistryEntry(rawKind);
  const canonicalKind = entry?.kind || rawKind.toLowerCase();
  const docNumber = resolveDocumentNumber(base);
  const numericId = resolvePositiveNumericId(base);
  const issueDate = resolveCreatedAt(base).slice(0, 10) || undefined;
  const versionNum = Number(base.version || base.documentVersion || 1);
  const version = Number.isInteger(versionNum) && versionNum > 0 ? versionNum : 1;

  const canContactBackend = typeof window !== 'undefined' && typeof fetch === 'function';

  if (canContactBackend && canonicalKind && (numericId !== null || Boolean(docNumber))) {
    try {
      const isSnapshot = Boolean(options?.snapshot) || numericId === null;
      const ensured = await documentQrApi.ensure({
        documentKind: canonicalKind,
        documentId: numericId,
        documentNumber: docNumber || undefined,
        docType: String(base.documentType || base.type || type || canonicalKind),
        issueDate,
        version,
        snapshot: isSnapshot,
        metadata: {
          counterparty: base.clientName || base.customerName || base.supplierName || undefined,
          currency: base.currencyCode || base.currency || undefined,
        },
      });

      const verifyUrl =
        ensured.verifyUrl ||
        buildSecurityQrPayload(
          {
            ...base,
            documentType: String(base.documentType || base.type || type),
            number: docNumber || ensured.documentNumber,
            verificationToken: ensured.token,
          },
          options?.companyName
        );
      const qrDataUrl =
        ensured.qrDataUrl && ensured.qrDataUrl.startsWith('data:image/png;base64,')
          ? ensured.qrDataUrl
          : await generateQrDataUrl(verifyUrl);

      return {
        ...base,
        documentKind: ensured.documentKind || canonicalKind,
        verificationToken: ensured.token,
        verificationUrl: verifyUrl,
        securityQrPayload: verifyUrl,
        securityQrCodeDataUrl: qrDataUrl,
        documentHash: ensured.contentHash || undefined,
        sealedAt: ensured.sealedAt || ensured.createdAt || base.sealedAt || base.createdAtIso || base.createdAt || undefined,
        qrSecurityStatus: 'VERIFIED_ONLINE',
      } as unknown as T;
    } catch (err: any) {
      if (!options?.allowOfflinePreview) {
        const reason = err?.message || 'Verification service temporarily unavailable';
        throw new Error(
          `Document QR verification preparation failed: ${reason}. PDF generation was blocked so no unverified document is issued and no duplicate record or accounting entry is created.`
        );
      }
      const draft = await attachDocumentSecurity(base, options?.companyName);
      return {
        ...draft,
        verificationWarning: err?.message || 'Verification service unavailable — marked as unverifiable draft',
      } as unknown as T;
    }
  }

  if (options?.allowOfflinePreview) {
    return (await attachDocumentSecurity(base, options?.companyName)) as T;
  }

  throw new Error(
    `Cannot generate verifiable PDF for ${type || 'document'}: persistent QR verification identity is unavailable.`
  );
};
