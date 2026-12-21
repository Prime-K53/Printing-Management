import React from 'react';
import {
  Document,
  Page,
  Text,
  View,
  Image,
  StyleSheet,
  renderToBuffer,
} from '@react-pdf/renderer';
import QRCode from 'qrcode';
import type { ContractTemplateSection } from './paymentAgreementTemplate.ts';
import {
  cleanAddressField,
  formatContactLines,
  formatStructuredAddressLines,
} from '../../utils/addressFormatter.ts';

export interface AgreementPdfSignatory {
  partyType: 'customer' | 'supplier' | 'witness';
  fullLegalName: string;
  positionTitle: string;
  signatoryRole: string | null;
  roleOtherDescription: string | null;
  institutionName: string | null;
  typedSignatureName: string;
  signatureDataUrl: string;
  signedAtUtc: string;
  signedAtLocal: string;
  otpVerifiedAt: string | null;
  gpsPermissionStatus: string;
}

export interface AgreementPdfRenderData {
  contractReference: string;
  status: string;
  versionLabel: string;
  title: string;
  subtitle: string | null;
  headerTagline: string | null;
  footerContactLine: string | null;
  supplierName: string;
  supplierTradingName?: string | null;
  supplierLogoDataUrl?: string | null;
  supplierSlogan?: string | null;
  supplierAddress: string;
  supplierAddressLines?: string[];
  supplierContact: string;
  supplierContactLines?: string[];
  supplierWebsite?: string | null;
  customerName: string;
  branchName: string | null;
  customerAddress: string;
  customerAddressLines?: string[];
  customerContact: string;
  customerContactLines?: string[];
  customerDistrict?: string | null;
  customerZone?: string | null;
  customerRegion?: string | null;
  preamble: string;
  sections: ContractTemplateSection[];
  effectiveDate: string | null;
  expiryDate: string | null;
  contentSha256: string;
  executedPdfSha256?: string | null;
  latePaymentFeePct: number;
  legalReviewFlagged: boolean;
  legalApprovalStatus?: string | null;
  isLocked?: boolean;
  isIntegrityVerified?: boolean;
  adminVerifiedAt?: string | null;
  executedAtUtc: string | null;
  executedAtLocal: string | null;
  publicVerifyRef: string | null;
  publicVerifyUrl: string | null;
  requireSupplierCountersign: boolean;
  requireWitness: boolean;
  signatories: AgreementPdfSignatory[];
  fontFamily?: string | null;
  bodyFontSize?: number | null;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

const styles = StyleSheet.create({
  page: {
    paddingTop: 52,
    paddingBottom: 64,
    paddingHorizontal: 40,
    fontFamily: 'Helvetica',
    fontSize: 9.5,
    color: '#1e293b',
    lineHeight: 1.4,
    position: 'relative',
  },
  certPage: {
    paddingTop: 52,
    paddingBottom: 64,
    paddingHorizontal: 40,
    fontFamily: 'Helvetica',
    fontSize: 9,
    color: '#1e293b',
    lineHeight: 1.36,
    position: 'relative',
  },
  watermarkBox: {
    position: 'absolute',
    top: '38%',
    left: '8%',
    right: '8%',
    transform: 'rotate(-28deg)',
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.12,
  },
  watermarkText: {
    fontSize: 38,
    fontFamily: 'Helvetica-Bold',
    color: '#b91c1c',
    letterSpacing: 3,
    textAlign: 'center',
  },
  // Full letterhead — rendered ONLY in the Page 1 document flow
  headerRow: {
    marginTop: -12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderBottomWidth: 1.5,
    borderBottomColor: '#0f4c81',
    paddingBottom: 9,
    marginBottom: 11,
  },
  brandBlock: {
    width: '32%',
    paddingRight: 8,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  brandLogo: {
    maxWidth: 142,
    maxHeight: 50,
    objectFit: 'contain',
  },
  brandFallbackName: {
    fontSize: 16,
    fontFamily: 'Helvetica-Bold',
    color: '#0f4c81',
    letterSpacing: 0.3,
    lineHeight: 1.18,
  },
  taglineBlock: {
    width: '30%',
    paddingHorizontal: 6,
    textAlign: 'center',
    fontSize: 7.5,
    fontFamily: 'Helvetica-Oblique',
    color: '#334155',
    lineHeight: 1.32,
    justifyContent: 'center',
  },
  contactBlock: {
    width: '38%',
    paddingLeft: 8,
    textAlign: 'right',
    fontSize: 7.3,
    color: '#334155',
    lineHeight: 1.32,
    justifyContent: 'center',
  },
  contactCompanyName: {
    fontSize: 7.8,
    fontFamily: 'Helvetica-Bold',
    color: '#0f4c81',
    marginBottom: 1,
    textAlign: 'right',
  },
  contactLine: {
    fontSize: 7.2,
    color: '#334155',
    textAlign: 'right',
    lineHeight: 1.28,
  },
  // Compact continuation header — rendered ONLY on Pages 2+
  continuationHeader: {
    position: 'absolute',
    top: 16,
    left: 38,
    right: 38,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    borderBottomWidth: 0.6,
    borderBottomColor: '#0f4c81',
    paddingBottom: 4,
  },
  continuationTitle: {
    fontSize: 7.2,
    fontFamily: 'Helvetica-Bold',
    color: '#0f4c81',
    letterSpacing: 0.6,
  },
  continuationRef: {
    fontSize: 7,
    color: '#475569',
    textAlign: 'right',
  },
  statusBannerDraft: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 3,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginBottom: 9,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusBannerExecuted: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#6ee7b7',
    borderRadius: 3,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginBottom: 9,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusTextDraft: {
    fontSize: 7.8,
    fontFamily: 'Helvetica-Bold',
    color: '#991b1b',
  },
  statusTextExecuted: {
    fontSize: 7.8,
    fontFamily: 'Helvetica-Bold',
    color: '#065f46',
  },
  refText: {
    fontSize: 7.3,
    color: '#475569',
  },
  statusMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#f8fafc',
    borderWidth: 0.6,
    borderColor: '#cbd5e1',
    borderRadius: 2,
    paddingVertical: 3.5,
    paddingHorizontal: 8,
    marginBottom: 10,
    fontSize: 7.1,
    color: '#334155',
  },
  statusMetaLabel: {
    fontFamily: 'Helvetica-Bold',
    color: '#0f4c81',
  },
  titleBlock: {
    alignItems: 'center',
    marginBottom: 10,
  },
  docTitle: {
    fontSize: 13.5,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    letterSpacing: 0.4,
    textAlign: 'center',
  },
  docSubtitle: {
    fontSize: 8.3,
    fontFamily: 'Helvetica-Oblique',
    color: '#475569',
    marginTop: 2,
    textAlign: 'center',
  },
  preambleIntro: {
    fontSize: 9,
    color: '#1e293b',
    marginBottom: 7,
    textAlign: 'justify',
    lineHeight: 1.4,
  },
  partiesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
    alignItems: 'stretch',
  },
  partyPanel: {
    width: '48.8%',
    paddingVertical: 7,
    paddingHorizontal: 9,
    backgroundColor: '#f8fafc',
    borderWidth: 0.7,
    borderColor: '#cbd5e1',
    borderRadius: 3,
  },
  partyRoleLabel: {
    fontSize: 7.1,
    fontFamily: 'Helvetica-Bold',
    color: '#0f4c81',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    borderBottomWidth: 0.5,
    borderBottomColor: '#cbd5e1',
    paddingBottom: 2.5,
    marginBottom: 4,
  },
  partyName: {
    fontSize: 8.9,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    marginBottom: 2,
    lineHeight: 1.28,
  },
  partyDetailLine: {
    fontSize: 7.8,
    color: '#334155',
    lineHeight: 1.32,
    marginBottom: 1,
  },
  partyDetailLabel: {
    fontFamily: 'Helvetica-Bold',
    color: '#475569',
  },
  datesStrip: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
    paddingHorizontal: 9,
    marginBottom: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 0.6,
    borderColor: '#cbd5e1',
    borderRadius: 2,
    fontSize: 7.8,
    color: '#334155',
  },
  sectionBlock: {
    marginBottom: 8,
  },
  sectionHeading: {
    fontSize: 9.8,
    fontFamily: 'Helvetica-Bold',
    color: '#0f4c81',
    marginBottom: 3,
  },
  paragraph: {
    fontSize: 9.1,
    color: '#1e293b',
    marginBottom: 3,
    textAlign: 'justify',
  },
  listItem: {
    flexDirection: 'row',
    marginBottom: 2.5,
    paddingLeft: 8,
  },
  listMarker: {
    width: 14,
    fontSize: 9.1,
    fontFamily: 'Helvetica-Bold',
    color: '#334155',
  },
  listText: {
    flex: 1,
    fontSize: 9.1,
    color: '#1e293b',
    textAlign: 'justify',
  },
  legalNote: {
    marginTop: 3,
    paddingVertical: 4,
    paddingHorizontal: 7,
    backgroundColor: '#fffbeb',
    borderWidth: 0.7,
    borderColor: '#fcd34d',
    borderRadius: 2,
    fontSize: 7.4,
    color: '#92400e',
  },
  signaturesWrapper: {
    marginTop: 8,
  },
  signatureCard: {
    borderWidth: 0.8,
    borderColor: '#cbd5e1',
    borderRadius: 3,
    padding: 8,
    marginBottom: 8,
    backgroundColor: '#ffffff',
  },
  signatureHeader: {
    fontSize: 9,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    borderBottomWidth: 0.5,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 3,
    marginBottom: 5,
  },
  signatureGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sigMetaCol: {
    width: '60%',
    fontSize: 8.1,
    lineHeight: 1.42,
    paddingRight: 8,
  },
  sigImageCol: {
    width: '37%',
    borderWidth: 0.6,
    borderColor: '#e2e8f0',
    borderRadius: 2,
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 52,
    backgroundColor: '#f8fafc',
  },
  sigImage: {
    maxWidth: 135,
    maxHeight: 44,
    objectFit: 'contain',
  },
  sigPlaceholder: {
    fontSize: 7.5,
    color: '#94a3b8',
    fontFamily: 'Helvetica-Oblique',
    textAlign: 'center',
  },
  // Dedicated final verification certificate page
  certHeaderBlock: {
    borderBottomWidth: 1.2,
    borderBottomColor: '#0f766e',
    paddingBottom: 6,
    marginBottom: 10,
  },
  certTitle: {
    fontSize: 12.5,
    fontFamily: 'Helvetica-Bold',
    color: '#0f766e',
    letterSpacing: 0.4,
    marginBottom: 2,
  },
  certSubtitle: {
    fontSize: 8,
    color: '#475569',
  },
  certStatusStrip: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 9,
  },
  certStatusTile: {
    width: '32%',
    borderWidth: 0.7,
    borderColor: '#cbd5e1',
    borderRadius: 3,
    paddingVertical: 5,
    paddingHorizontal: 7,
    backgroundColor: '#f8fafc',
  },
  certTileLabel: {
    fontSize: 6.7,
    fontFamily: 'Helvetica-Bold',
    color: '#64748b',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 1.5,
  },
  certTileValue: {
    fontSize: 7.9,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
  },
  evidenceBox: {
    padding: 9,
    backgroundColor: '#f8fafc',
    borderWidth: 0.8,
    borderColor: '#cbd5e1',
    borderRadius: 3,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 9,
  },
  evidenceLeft: {
    width: '74%',
    fontSize: 7.7,
    color: '#334155',
    lineHeight: 1.46,
    paddingRight: 10,
  },
  evidenceTitle: {
    fontSize: 9,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    marginBottom: 4,
  },
  evidenceLabel: {
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
  },
  hashValue: {
    fontSize: 6.9,
    fontFamily: 'Courier',
    color: '#0f172a',
    marginTop: 2,
    marginBottom: 3,
    paddingVertical: 3,
    paddingHorizontal: 5,
    backgroundColor: '#ffffff',
    borderWidth: 0.5,
    borderColor: '#cbd5e1',
    borderRadius: 2,
  },
  qrCol: {
    width: '24%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrFrame: {
    padding: 4,
    backgroundColor: '#ffffff',
    borderWidth: 0.7,
    borderColor: '#cbd5e1',
    borderRadius: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrImage: {
    width: 88,
    height: 88,
  },
  qrCaption: {
    fontSize: 6.8,
    color: '#475569',
    textAlign: 'center',
    marginTop: 3,
  },
  certSectionBox: {
    borderWidth: 0.7,
    borderColor: '#cbd5e1',
    borderRadius: 3,
    padding: 8,
    marginBottom: 8,
    backgroundColor: '#ffffff',
  },
  certSectionTitle: {
    fontSize: 8.4,
    fontFamily: 'Helvetica-Bold',
    color: '#0f766e',
    borderBottomWidth: 0.5,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 2.5,
    marginBottom: 5,
  },
  certSigRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: 0.4,
    borderBottomColor: '#e2e8f0',
    paddingVertical: 3,
    fontSize: 7.3,
    color: '#334155',
  },
  certSigRowLast: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 3,
    fontSize: 7.3,
    color: '#334155',
  },
  instructionsText: {
    fontSize: 7.4,
    color: '#334155',
    lineHeight: 1.38,
    marginBottom: 2.5,
  },
  footer: {
    position: 'absolute',
    bottom: 22,
    left: 40,
    right: 40,
    borderTopWidth: 0.6,
    borderTopColor: '#cbd5e1',
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    fontSize: 7.5,
    color: '#64748b',
  },
  footerRef: {
    width: '74%',
    textAlign: 'left',
    color: '#64748b',
  },
  footerPage: {
    width: '26%',
    textAlign: 'right',
    fontSize: 8,
    color: '#64748b',
  },
});

function isSafePngDataUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,') || url.length < 64) {
    return false;
  }
  try {
    const b64 = url.slice('data:image/png;base64,'.length);
    const buf = Buffer.from(b64, 'base64');
    return buf.length > 24 && buf.subarray(0, 8).equals(PNG_MAGIC);
  } catch {
    return false;
  }
}

/**
 * Validates that a company logo data URL is a genuine PNG or JPEG image
 * supported by @react-pdf/renderer (SVG/HTML/corrupt payloads return null so
 * the letterhead cleanly falls back to text instead of a broken image).
 */
export function resolveSafePdfLogoDataUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  const match = /^data:(image\/(?:png|jpeg|jpg));base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match) return null;
  try {
    const mime = match[1].toLowerCase();
    const b64 = match[2].replace(/\s+/g, '');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 24) return null;
    if (mime === 'image/png' && !buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
    if ((mime === 'image/jpeg' || mime === 'image/jpg') && !buf.subarray(0, 3).equals(JPEG_MAGIC)) {
      return null;
    }
    return `data:${mime === 'image/jpg' ? 'image/jpeg' : mime};base64,${b64}`;
  } catch {
    return null;
  }
}

function bannerLabelForStatus(status: string, isLocked?: boolean): string {
  switch (status) {
    case 'executed':
      return isLocked !== false
        ? 'EXECUTED CONTRACT — LEGALLY LOCKED'
        : 'EXECUTED CONTRACT';
    case 'partially_signed':
      return 'DRAFT — PARTIALLY SIGNED (NOT YET EXECUTED)';
    case 'pending_signature':
      return 'DRAFT — AWAITING SIGNATURE (NOT EXECUTED)';
    case 'expired':
      return 'EXPIRED — NO LONGER ACTIVE FOR SUPPLY';
    case 'terminated':
      return 'TERMINATED CONTRACT';
    case 'superseded':
      return 'SUPERSEDED BY NEWER VERSION';
    default:
      return 'DRAFT — NOT EXECUTED';
  }
}

function watermarkLabelForStatus(status: string): string | null {
  switch (status) {
    case 'executed':
      return null;
    case 'expired':
      return 'EXPIRED';
    case 'terminated':
      return 'TERMINATED';
    case 'superseded':
      return 'SUPERSEDED';
    case 'partially_signed':
      return 'PARTIALLY SIGNED\nNOT EXECUTED';
    default:
      return 'DRAFT — NOT EXECUTED';
  }
}

function contractStatusLabel(status: string): string {
  switch (status) {
    case 'executed':
      return 'Executed';
    case 'partially_signed':
      return 'Partially Signed';
    case 'pending_signature':
      return 'Pending Signature';
    case 'expired':
      return 'Expired';
    case 'terminated':
      return 'Terminated';
    case 'superseded':
      return 'Superseded';
    default:
      return 'Draft';
  }
}

function lockStatusLabel(data: AgreementPdfRenderData): string {
  if (data.isLocked || data.status === 'executed') return 'Locked (Immutable)';
  return 'Unlocked (Editable Draft)';
}

function verificationStatusLabel(data: AgreementPdfRenderData): string {
  if (data.isIntegrityVerified === true) return 'Verified';
  if (data.status === 'executed') return 'Executed — Pending Hash Check';
  return 'Not Yet Verified';
}

function legalReviewLabel(data: AgreementPdfRenderData): string {
  if (data.legalReviewFlagged) return 'Flagged for Legal Review';
  if (data.legalApprovalStatus === 'lawyer_approved') return 'Legally Reviewed';
  if (data.legalApprovalStatus === 'rejected') return 'Legal Review Rejected';
  if (data.legalApprovalStatus === 'pending') return 'Pending Legal Review';
  return 'Standard Template';
}

function extractPreambleIntro(preamble: string): string {
  const raw = String(preamble || '').trim();
  if (!raw) return '';
  const firstParagraph = raw.split(/\n\s*\n/)[0]?.trim() || '';
  return firstParagraph.replace(/:$/, '.');
}

function isExternalVerificationUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function resolveContractFontFaces(rawFamily?: string | null): {
  regular: string;
  bold: string;
  italic: string;
} {
  const family = String(rawFamily || '').trim();
  if (family === 'Courier') {
    return { regular: 'Courier', bold: 'Courier-Bold', italic: 'Courier-Oblique' };
  }
  if (family === 'Times-Roman' || family === 'Times New Roman') {
    return { regular: 'Times-Roman', bold: 'Times-Bold', italic: 'Times-Italic' };
  }
  return { regular: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique' };
}

function buildScaledContractStyles(
  rawFamily?: string | null,
  rawBodyFontSize?: number | null
): typeof styles {
  const faces = resolveContractFontFaces(rawFamily);
  const clampedBody =
    rawBodyFontSize != null && Number.isFinite(Number(rawBodyFontSize))
      ? Math.min(16, Math.max(9, Number(rawBodyFontSize)))
      : 12;
  const scale = clampedBody / 12;
  if (faces.regular === 'Helvetica' && Math.abs(scale - 1) < 0.001) {
    return styles;
  }
  const mapFont = (f: string) =>
    f === 'Helvetica-Bold' ? faces.bold : f === 'Helvetica-Oblique' ? faces.italic : faces.regular;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(styles as Record<string, any>)) {
    const next = { ...v };
    if (typeof next.fontFamily === 'string' && next.fontFamily.startsWith('Helvetica')) {
      next.fontFamily = mapFont(next.fontFamily);
    }
    if (typeof next.fontSize === 'number') {
      next.fontSize = Number((next.fontSize * scale).toFixed(2));
    }
    out[k] = next;
  }
  return StyleSheet.create(out) as typeof styles;
}

export async function generateCustomerAgreementPdfBuffer(
  data: AgreementPdfRenderData
): Promise<Buffer> {
  const e = React.createElement;
  const isExecuted = data.status === 'executed';
  const watermarkText = watermarkLabelForStatus(data.status);
  const s = buildScaledContractStyles(data.fontFamily, data.bodyFontSize);
  const boldFace = resolveContractFontFaces(data.fontFamily).bold;

  const safeLogoDataUrl = resolveSafePdfLogoDataUrl(data.supplierLogoDataUrl);
  const supplierDisplayName = cleanAddressField(data.supplierName) || '';
  const supplierTrading = cleanAddressField(data.supplierTradingName) || supplierDisplayName;
  const supplierSlogan = cleanAddressField(data.supplierSlogan) || cleanAddressField(data.headerTagline);

  const supplierAddressLines =
    Array.isArray(data.supplierAddressLines) && data.supplierAddressLines.length > 0
      ? data.supplierAddressLines.map(cleanAddressField).filter((l): l is string => Boolean(l))
      : formatStructuredAddressLines({ physicalAddress: data.supplierAddress });

  const supplierContactLines =
    Array.isArray(data.supplierContactLines) && data.supplierContactLines.length > 0
      ? data.supplierContactLines.map(cleanAddressField).filter((l): l is string => Boolean(l))
      : [
          ...String(data.supplierContact || '')
            .split(/[\n|]+/)
            .map(cleanAddressField)
            .filter((l): l is string => Boolean(l)),
          ...formatContactLines({ website: data.supplierWebsite }),
        ].filter((line, idx, arr) => arr.indexOf(line) === idx);

  const customerDisplayName = cleanAddressField(data.customerName) || 'Customer / School';
  const customerBranchName = cleanAddressField(data.branchName);

  const customerAddressLines =
    Array.isArray(data.customerAddressLines) && data.customerAddressLines.length > 0
      ? data.customerAddressLines.map(cleanAddressField).filter((l): l is string => Boolean(l))
      : formatStructuredAddressLines({
          physicalAddress: data.customerAddress,
          district: data.customerDistrict,
          zone: data.customerZone,
          region: data.customerRegion,
        });

  const customerContactLines =
    Array.isArray(data.customerContactLines) && data.customerContactLines.length > 0
      ? data.customerContactLines.map(cleanAddressField).filter((l): l is string => Boolean(l))
      : String(data.customerContact || '')
          .split(/[\n|]+/)
          .map(cleanAddressField)
          .filter((l): l is string => Boolean(l));

  const verifyUrl = isExternalVerificationUrl(data.publicVerifyUrl) ? data.publicVerifyUrl : null;
  let qrDataUrl: string | null = null;
  if (verifyUrl) {
    try {
      qrDataUrl = await QRCode.toDataURL(verifyUrl, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 260,
        color: { dark: '#0f172a', light: '#ffffff' },
      });
    } catch {
      qrDataUrl = null;
    }
  }

  const byParty = new Map<string, AgreementPdfSignatory>();
  for (const s of data.signatories) {
    byParty.set(s.partyType, s);
  }

  const renderContinuationBar = (alwaysVisible: boolean) =>
    e(View, {
      style: {
        position: 'absolute',
        top: 20,
        left: 40,
        right: 40,
      },
      fixed: true,
      render: ({ pageNumber }: { pageNumber: number }) =>
        alwaysVisible || pageNumber > 1
          ? e(
              View,
              {
                style: {
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'flex-end',
                  width: '100%',
                  borderBottomWidth: 0.6,
                  borderBottomColor: '#cbd5e1',
                  paddingBottom: 4,
                },
              },
              e(
                Text,
                { style: { ...s.continuationTitle, color: '#475569' } },
                `${(data.title || 'PAYMENT AGREEMENT CONTRACT').toUpperCase()} — continued`
              ),
              e(
                Text,
                { style: s.continuationRef },
                `Ref: ${data.contractReference}${data.versionLabel ? `  |  ${data.versionLabel}` : ''}`
              )
            )
          : e(View, null),
    });

  const renderFooter = () =>
    e(
      View,
      { style: s.footer, fixed: true },
      e(
        Text,
        { style: s.footerRef },
        `Ref: ${data.contractReference}${data.versionLabel ? `  |  ${data.versionLabel}` : ''}`
      ),
      e(Text, {
        style: s.footerPage,
        render: ({ pageNumber, totalPages }: { pageNumber: number; totalPages: number }) =>
          `Page ${pageNumber} of ${totalPages}`,
      })
    );

  const renderSignatureCard = (
    partyType: 'customer' | 'supplier' | 'witness',
    heading: string,
    isRequired: boolean
  ) => {
    const sig = byParty.get(partyType);
    const roleLabel = sig?.signatoryRole
      ? sig.signatoryRole === 'Other' && sig.roleOtherDescription
        ? `Other (${sig.roleOtherDescription})`
        : sig.signatoryRole
      : null;

    return e(
      View,
      { key: partyType, style: s.signatureCard, wrap: false },
      e(
        Text,
        { style: s.signatureHeader },
        `${heading}${isRequired ? '' : ' (Optional)'}`
      ),
      e(
        View,
        { style: s.signatureGrid },
        e(
          View,
          { style: s.sigMetaCol },
          sig
            ? [
                e(Text, { key: 'name' }, `Full Legal Name: ${sig.fullLegalName}`),
                e(Text, { key: 'pos' }, `Position / Title: ${sig.positionTitle}`),
                roleLabel
                  ? e(Text, { key: 'role' }, `Signatory Authority: ${roleLabel}`)
                  : null,
                sig.institutionName
                  ? e(Text, { key: 'inst' }, `Institution: ${sig.institutionName}`)
                  : null,
                e(Text, { key: 'typed' }, `Typed Signature: ${sig.typedSignatureName}`),
                e(Text, { key: 'utc' }, `Signed (UTC): ${sig.signedAtUtc}`),
                e(Text, { key: 'loc' }, `Signed (Africa/Blantyre): ${sig.signedAtLocal}`),
                sig.otpVerifiedAt
                  ? e(Text, { key: 'otp' }, `Phone OTP Verified: ${sig.otpVerifiedAt}`)
                  : null,
                e(Text, { key: 'gps' }, `Location Evidence Status: ${sig.gpsPermissionStatus}`),
              ].filter(Boolean)
            : [
                e(Text, { key: 'pending' }, 'Status: Pending Signature'),
                e(Text, { key: 'l1' }, 'Name: _______________________________________'),
                e(Text, { key: 'l2' }, 'Position: ____________________________________'),
                e(Text, { key: 'l3' }, 'Date: ________________________________________'),
              ]
        ),
        e(
          View,
          { style: s.sigImageCol },
          sig && isSafePngDataUrl(sig.signatureDataUrl)
            ? e(Image, { src: sig.signatureDataUrl, style: s.sigImage })
            : e(
                Text,
                { style: s.sigPlaceholder },
                sig ? sig.typedSignatureName : 'Signature Pending'
              )
        )
      )
    );
  };

  const renderSection = (sec: ContractTemplateSection) => {
    const bodyParagraphs = sec.bodyParagraphs || [];
    const bullets = sec.bullets || [];
    const numberedItems = sec.numberedItems || [];
    const closingParagraphs = sec.closingParagraphs || [];

    const totalItems = bullets.length + numberedItems.length;
    const approxChars =
      sec.heading.length +
      bodyParagraphs.join(' ').length +
      bullets.join(' ').length +
      numberedItems.join(' ').length +
      closingParagraphs.join(' ').length;

    // Keep short, cohesive sections intact; allow long legal clauses to flow naturally
    const keepWholeSection = totalItems <= 6 && approxChars <= 1050 && bodyParagraphs.length <= 2;

    if (keepWholeSection) {
      return e(
        View,
        { key: `sec-${sec.number}`, style: s.sectionBlock, wrap: false },
        e(Text, { style: s.sectionHeading }, sec.heading),
        ...bodyParagraphs.map((p, idx) =>
          e(Text, { key: `p-${idx}`, style: s.paragraph }, p)
        ),
        ...bullets.map((b, idx) =>
          e(
            View,
            { key: `b-${idx}`, style: s.listItem, wrap: false },
            e(Text, { style: s.listMarker }, '\u2022'),
            e(Text, { style: s.listText }, b)
          )
        ),
        ...numberedItems.map((n, idx) =>
          e(
            View,
            { key: `n-${idx}`, style: s.listItem, wrap: false },
            e(Text, { style: s.listMarker }, `${idx + 1}.`),
            e(Text, { style: s.listText }, n)
          )
        ),
        ...closingParagraphs.map((c, idx) =>
          e(Text, { key: `c-${idx}`, style: s.paragraph }, c)
        ),
        sec.legalReviewFlag && data.legalReviewFlagged
          ? e(
              Text,
              { key: 'lr', style: s.legalNote },
              `Legal Review Notice: Section 4.4 late payment fee is currently set to ${data.latePaymentFeePct}% per month as reproduced from the source form and is flagged for legal review.`
            )
          : null
      );
    }

    // For longer sections: keep the heading strictly anchored with its intro paragraph
    // (or first list item when no intro paragraph exists), then let remaining items flow.
    const hasIntroParagraph = bodyParagraphs.length > 0;
    const leadNode = hasIntroParagraph
      ? e(Text, { key: 'lead-p0', style: s.paragraph }, bodyParagraphs[0])
      : bullets.length > 0
      ? e(
          View,
          { key: 'lead-b0', style: s.listItem, wrap: false },
          e(Text, { style: s.listMarker }, '\u2022'),
          e(Text, { style: s.listText }, bullets[0])
        )
      : numberedItems.length > 0
      ? e(
          View,
          { key: 'lead-n0', style: s.listItem, wrap: false },
          e(Text, { style: s.listMarker }, '1.'),
          e(Text, { style: s.listText }, numberedItems[0])
        )
      : null;

    const restParagraphs = hasIntroParagraph ? bodyParagraphs.slice(1) : [];
    const restBullets = hasIntroParagraph ? bullets : bullets.slice(1);
    const restNumberedStart = hasIntroParagraph || bullets.length > 0 ? 0 : 1;
    const restNumbered = numberedItems.slice(restNumberedStart);

    return e(
      View,
      { key: `sec-${sec.number}`, style: s.sectionBlock, wrap: true },
      e(
        View,
        { wrap: false },
        e(Text, { style: s.sectionHeading, minPresenceAhead: 40 }, sec.heading),
        leadNode
      ),
      ...restParagraphs.map((p, idx) =>
        e(Text, { key: `p-${idx + 1}`, style: s.paragraph }, p)
      ),
      ...restBullets.map((b, idx) =>
        e(
          View,
          { key: `b-${idx}`, style: s.listItem, wrap: false },
          e(Text, { style: s.listMarker }, '\u2022'),
          e(Text, { style: s.listText }, b)
        )
      ),
      ...restNumbered.map((n, idx) =>
        e(
          View,
          { key: `n-${idx}`, style: s.listItem, wrap: false },
          e(Text, { style: s.listMarker }, `${restNumberedStart + idx + 1}.`),
          e(Text, { style: s.listText }, n)
        )
      ),
      ...closingParagraphs.map((c, idx) =>
        e(Text, { key: `c-${idx}`, style: s.paragraph }, c)
      ),
      sec.legalReviewFlag && data.legalReviewFlagged
        ? e(
            Text,
            { key: 'lr', style: s.legalNote, wrap: false },
            `Legal Review Notice: Section 4.4 late payment fee is currently set to ${data.latePaymentFeePct}% per month as reproduced from the source form and is flagged for legal review.`
          )
        : null
    );
  };

  const sectionElements = data.sections
    .filter(sec => sec.number !== 16)
    .map(renderSection);

  const preambleIntro = extractPreambleIntro(data.preamble);
  const showTradingNameInSupplierPanel =
    Boolean(supplierTrading) &&
    supplierTrading.toLowerCase() !== supplierDisplayName.toLowerCase();
  const supplierHeadingLabel = supplierTrading || supplierDisplayName || 'Service Provider';

  const docElement = e(
    Document,
    {
      title: `${data.contractReference} - ${data.title}`,
      author: supplierDisplayName || supplierTrading || 'Contract Management System',
      subject: `Customer Contract (${data.status})`,
    },
    // --- Main Contract Pages ---
    e(
      Page,
      { size: 'A4', style: s.page, wrap: true },
      watermarkText
        ? e(
            View,
            { style: s.watermarkBox, fixed: true },
            e(Text, { style: s.watermarkText }, watermarkText)
          )
        : null,
      // Continuation header rendered ONLY on Pages 2+
      renderContinuationBar(false),
      // Full company letterhead rendered ONLY on Page 1 (normal flow, NOT fixed)
      e(
        View,
        { style: s.headerRow },
        e(
          View,
          { style: s.brandBlock },
          safeLogoDataUrl
            ? e(Image, { src: safeLogoDataUrl, style: s.brandLogo })
            : supplierTrading
            ? e(Text, { style: s.brandFallbackName }, supplierTrading)
            : null
        ),
        supplierSlogan
          ? e(View, { style: s.taglineBlock }, e(Text, null, supplierSlogan))
          : e(View, { style: { width: '10%' } }),
        e(
          View,
          { style: s.contactBlock },
          supplierDisplayName
            ? e(Text, { style: s.contactCompanyName }, supplierDisplayName)
            : null,
          ...supplierAddressLines.map((line, idx) =>
            e(Text, { key: `sa-${idx}`, style: s.contactLine }, line)
          ),
          ...supplierContactLines.map((line, idx) =>
            e(Text, { key: `sc-${idx}`, style: s.contactLine }, line)
          )
        )
      ),
      e(
        View,
        { style: isExecuted ? s.statusBannerExecuted : s.statusBannerDraft, wrap: false },
        e(
          Text,
          { style: isExecuted ? s.statusTextExecuted : s.statusTextDraft },
          bannerLabelForStatus(data.status, data.isLocked)
        ),
        e(
          Text,
          { style: s.refText },
          `Ref: ${data.contractReference}  |  ${data.versionLabel}`
        )
      ),
      e(
        View,
        { style: s.statusMetaRow, wrap: false },
        e(
          Text,
          null,
          e(Text, { style: s.statusMetaLabel }, 'Status: '),
          contractStatusLabel(data.status)
        ),
        e(
          Text,
          null,
          e(Text, { style: s.statusMetaLabel }, 'Lock: '),
          lockStatusLabel(data)
        ),
        e(
          Text,
          null,
          e(Text, { style: s.statusMetaLabel }, 'Verification: '),
          verificationStatusLabel(data)
        ),
        e(
          Text,
          null,
          e(Text, { style: s.statusMetaLabel }, 'Legal: '),
          legalReviewLabel(data)
        )
      ),
      e(
        View,
        { style: s.titleBlock, wrap: false },
        e(Text, { style: s.docTitle }, data.title),
        data.subtitle ? e(Text, { style: s.docSubtitle }, data.subtitle) : null
      ),
      preambleIntro ? e(Text, { style: s.preambleIntro }, preambleIntro) : null,
      // Bordered Supplier & Customer/School information panels
      e(
        View,
        { style: s.partiesRow, wrap: false },
        e(
          View,
          { style: s.partyPanel },
          e(Text, { style: s.partyRoleLabel }, 'Supplier / Service Provider'),
          supplierDisplayName
            ? e(Text, { style: s.partyName }, supplierDisplayName)
            : null,
          showTradingNameInSupplierPanel
            ? e(
                Text,
                { style: s.partyDetailLine },
                e(Text, { style: s.partyDetailLabel }, 'Trading As: '),
                supplierTrading
              )
            : null,
          ...supplierAddressLines.map((line, idx) =>
            e(Text, { key: `sup-addr-${idx}`, style: s.partyDetailLine }, line)
          ),
          ...supplierContactLines.map((line, idx) =>
            e(Text, { key: `sup-ct-${idx}`, style: s.partyDetailLine }, line)
          )
        ),
        e(
          View,
          { style: s.partyPanel },
          e(Text, { style: s.partyRoleLabel }, 'Customer / School'),
          e(Text, { style: s.partyName }, customerDisplayName),
          customerBranchName
            ? e(
                Text,
                { style: s.partyDetailLine },
                e(Text, { style: s.partyDetailLabel }, 'Branch: '),
                customerBranchName
              )
            : null,
          ...customerAddressLines.map((line, idx) =>
            e(Text, { key: `cust-addr-${idx}`, style: s.partyDetailLine }, line)
          ),
          ...customerContactLines.map((line, idx) =>
            e(Text, { key: `cust-ct-${idx}`, style: s.partyDetailLine }, line)
          )
        )
      ),
      data.effectiveDate || data.expiryDate
        ? e(
            View,
            { style: s.datesStrip, wrap: false },
            data.effectiveDate
              ? e(
                  Text,
                  null,
                  e(Text, { style: s.partyDetailLabel }, 'Effective Date: '),
                  data.effectiveDate
                )
              : e(Text, null, ''),
            data.expiryDate
              ? e(
                  Text,
                  null,
                  e(Text, { style: s.partyDetailLabel }, 'Expiry Date: '),
                  data.expiryDate
                )
              : e(Text, null, 'Term: Until settled in full')
          )
        : null,
      ...sectionElements,
      // Keep Signatures heading + intro + all 3 signature cards together whenever they fit
      e(
        View,
        { style: s.signaturesWrapper, wrap: false },
        e(Text, { style: s.sectionHeading }, 'Signatures'),
        e(
          Text,
          { style: s.paragraph },
          'Electronic signatures, timestamps, and document integrity evidence captured below form part of this binding agreement.'
        ),
        renderSignatureCard(
          'supplier',
          `For ${supplierHeadingLabel} (Service Provider)`,
          data.requireSupplierCountersign
        ),
        renderSignatureCard(
          'customer',
          `For the School / Client (${customerDisplayName})`,
          true
        ),
        renderSignatureCard('witness', 'Witness', data.requireWitness)
      ),
      renderFooter()
    ),
    // --- Dedicated Final Page: Digital Execution & Verification Certificate ---
    e(
      Page,
      { size: 'A4', style: s.certPage },
      watermarkText
        ? e(
            View,
            { style: s.watermarkBox, fixed: true },
            e(Text, { style: s.watermarkText }, watermarkText)
          )
        : null,
      renderContinuationBar(true),
      e(
        View,
        { style: s.certHeaderBlock },
        e(
          Text,
          { style: s.certTitle },
          isExecuted
            ? 'Digital Execution & Verification Certificate'
            : 'Document Integrity Fingerprint (Draft — Not Executed)'
        ),
        e(
          Text,
          { style: s.certSubtitle },
          `${data.title || 'Payment Agreement Contract'}  •  Contract Reference: ${data.contractReference} (${data.versionLabel})`
        )
      ),
      e(
        View,
        { style: s.certStatusStrip },
        e(
          View,
          { style: s.certStatusTile },
          e(Text, { style: s.certTileLabel }, 'Contract Status'),
          e(Text, { style: s.certTileValue }, contractStatusLabel(data.status))
        ),
        e(
          View,
          { style: s.certStatusTile },
          e(Text, { style: s.certTileLabel }, 'Integrity & Verification'),
          e(Text, { style: s.certTileValue }, verificationStatusLabel(data))
        ),
        e(
          View,
          { style: s.certStatusTile },
          e(Text, { style: s.certTileLabel }, 'Lock & Legal Review'),
          e(
            Text,
            { style: s.certTileValue },
            `${data.isLocked || isExecuted ? 'Locked' : 'Unlocked'} • ${legalReviewLabel(data)}`
          )
        )
      ),
      e(
        View,
        { style: s.evidenceBox, wrap: false },
        e(
          View,
          { style: s.evidenceLeft },
          e(
            Text,
            { style: s.evidenceTitle },
            'Cryptographic Integrity & Public Verification Record'
          ),
          e(
            Text,
            null,
            e(Text, { style: s.evidenceLabel }, 'Contract Reference: '),
            `${data.contractReference} (${data.versionLabel})`
          ),
          data.publicVerifyRef
            ? e(
                Text,
                null,
                e(Text, { style: s.evidenceLabel }, 'Verification Reference: '),
                data.publicVerifyRef
              )
            : null,
          data.executedAtUtc
            ? e(
                Text,
                null,
                e(Text, { style: s.evidenceLabel }, 'Executed (UTC): '),
                data.executedAtUtc
              )
            : e(Text, null, 'Execution Timestamp: Pending full execution'),
          data.executedAtLocal
            ? e(
                Text,
                null,
                e(Text, { style: s.evidenceLabel }, 'Executed (Africa/Blantyre): '),
                data.executedAtLocal
              )
            : null,
          data.adminVerifiedAt
            ? e(
                Text,
                null,
                e(Text, { style: s.evidenceLabel }, 'Admin Verified At: '),
                data.adminVerifiedAt
              )
            : null,
          e(Text, { style: s.evidenceLabel }, 'Document Content SHA-256 Hash:'),
          e(Text, { style: s.hashValue }, data.contentSha256),
          data.executedPdfSha256
            ? e(Text, { style: s.evidenceLabel }, 'Sealed Executed PDF SHA-256 Hash:')
            : null,
          data.executedPdfSha256
            ? e(Text, { style: s.hashValue }, data.executedPdfSha256)
            : null,
          verifyUrl
            ? e(
                Text,
                null,
                e(Text, { style: s.evidenceLabel }, 'Verification URL: '),
                verifyUrl
              )
            : e(
                Text,
                null,
                isExecuted
                  ? 'Configure APP_URL to embed an external public verification link.'
                  : 'Public QR verification is activated upon final contract execution.'
              )
        ),
        e(
          View,
          { style: s.qrCol },
          e(
            View,
            { style: s.qrFrame },
            qrDataUrl
              ? e(Image, { src: qrDataUrl, style: s.qrImage })
              : e(
                  View,
                  {
                    style: {
                      width: 88,
                      height: 88,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: '#f8fafc',
                    },
                  },
                  e(
                    Text,
                    { style: { fontSize: 7, color: '#64748b', textAlign: 'center', padding: 6 } },
                    isExecuted ? 'QR Pending Public URL' : 'Issued Upon Execution'
                  )
                )
          ),
          e(
            Text,
            { style: s.qrCaption },
            qrDataUrl ? 'Scan to verify stored hash & execution records' : 'Not yet active'
          )
        )
      ),
      e(
        View,
        { style: s.certSectionBox, wrap: false },
        e(Text, { style: s.certSectionTitle }, 'Execution Parties & Signatory Summary'),
        ...(['supplier', 'customer', 'witness'] as const).map((party, idx, arr) => {
          const sig = byParty.get(party);
          const partyTitle =
            party === 'supplier'
              ? `Supplier (${supplierHeadingLabel})`
              : party === 'customer'
              ? `School / Client (${customerDisplayName})`
              : 'Witness';
          return e(
            View,
            {
              key: `sum-${party}`,
              style: idx === arr.length - 1 ? s.certSigRowLast : s.certSigRow,
            },
            e(Text, { style: { width: '34%', fontFamily: boldFace } }, partyTitle),
            e(
              Text,
              { style: { width: '28%' } },
              sig ? `${sig.fullLegalName} (${sig.positionTitle})` : 'Pending Signature'
            ),
            e(
              Text,
              { style: { width: '24%' } },
              sig ? sig.signedAtUtc : '—'
            ),
            e(
              Text,
              { style: { width: '14%', textAlign: 'right' } },
              sig ? (sig.otpVerifiedAt ? 'OTP Verified' : 'Signed') : 'Awaiting'
            )
          );
        })
      ),
      e(
        View,
        { style: s.certSectionBox, wrap: false },
        e(Text, { style: s.certSectionTitle }, 'Verification Instructions & Document Integrity Notice'),
        e(
          Text,
          { style: s.instructionsText },
          '1. Scan the QR code above or open the Verification URL in a web browser to check this contract against the issuing system.'
        ),
        e(
          Text,
          { style: s.instructionsText },
          '2. Authenticity is confirmed ONLY when the server recomputes and matches the stored SHA-256 content hash, verifies the sealed PDF bytes (if executed), and confirms that all required execution signatory records are present. Generating a QR code alone does not mark a contract as verified.'
        ),
        e(
          Text,
          { style: s.instructionsText },
          '3. Executed contracts are legally locked and preserved as immutable snapshots. Subsequent edits to company profile or customer records never alter an executed document. Any post-execution revision requires a formal amendment or renewal version.'
        ),
        e(
          Text,
          { style: s.instructionsText },
          '4. For privacy and security, sensitive personal contact details, OTP logs, IP addresses, and GPS coordinates are not publicly exposed via the verification endpoint.'
        )
      ),
      renderFooter()
    )
  );

  const buffer = await renderToBuffer(docElement as any);
  return Buffer.from(buffer);
}
