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
  PAYMENT_AGREEMENT_FOOTER_CONTACT,
  PAYMENT_AGREEMENT_HEADER_TAGLINE,
} from './paymentAgreementTemplate.ts';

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
  supplierAddress: string;
  supplierContact: string;
  customerName: string;
  branchName: string | null;
  customerAddress: string;
  customerContact: string;
  preamble: string;
  sections: ContractTemplateSection[];
  effectiveDate: string | null;
  expiryDate: string | null;
  contentSha256: string;
  latePaymentFeePct: number;
  legalReviewFlagged: boolean;
  executedAtUtc: string | null;
  executedAtLocal: string | null;
  publicVerifyRef: string | null;
  publicVerifyUrl: string | null;
  requireSupplierCountersign: boolean;
  requireWitness: boolean;
  signatories: AgreementPdfSignatory[];
}

const styles = StyleSheet.create({
  page: {
    paddingTop: 34,
    paddingBottom: 52,
    paddingHorizontal: 38,
    fontFamily: 'Helvetica',
    fontSize: 9.5,
    color: '#1e293b',
    lineHeight: 1.42,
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
    opacity: 0.13,
  },
  watermarkText: {
    fontSize: 38,
    fontFamily: 'Helvetica-Bold',
    color: '#b91c1c',
    letterSpacing: 3,
    textAlign: 'center',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    borderBottomWidth: 1.5,
    borderBottomColor: '#0f4c81',
    paddingBottom: 9,
    marginBottom: 12,
  },
  brandBlock: {
    width: '32%',
  },
  brandName: {
    fontSize: 20,
    fontFamily: 'Helvetica-Bold',
    color: '#0f4c81',
    letterSpacing: 0.5,
  },
  brandSub: {
    fontSize: 7,
    fontFamily: 'Helvetica-Bold',
    color: '#475569',
    letterSpacing: 1.8,
    marginTop: 1,
  },
  taglineBlock: {
    width: '36%',
    textAlign: 'center',
    paddingTop: 4,
    fontSize: 7.5,
    color: '#334155',
    lineHeight: 1.3,
  },
  contactBlock: {
    width: '32%',
    textAlign: 'right',
    fontSize: 7.5,
    color: '#334155',
    lineHeight: 1.3,
  },
  statusBannerDraft: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 3,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginBottom: 10,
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
    marginBottom: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusTextDraft: {
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: '#991b1b',
  },
  statusTextExecuted: {
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: '#065f46',
  },
  refText: {
    fontSize: 7.5,
    color: '#475569',
  },
  titleBlock: {
    alignItems: 'center',
    marginBottom: 12,
  },
  docTitle: {
    fontSize: 13.5,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    letterSpacing: 0.4,
    textAlign: 'center',
  },
  docSubtitle: {
    fontSize: 8.5,
    fontFamily: 'Helvetica-Oblique',
    color: '#475569',
    marginTop: 2,
    textAlign: 'center',
  },
  preamble: {
    fontSize: 9.2,
    color: '#1e293b',
    marginBottom: 10,
    padding: 9,
    backgroundColor: '#f8fafc',
    borderWidth: 0.7,
    borderColor: '#cbd5e1',
    borderRadius: 3,
    lineHeight: 1.45,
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
  signatureCard: {
    borderWidth: 0.8,
    borderColor: '#cbd5e1',
    borderRadius: 3,
    padding: 8,
    marginBottom: 8,
    backgroundColor: '#ffffff',
  },
  signatureHeader: {
    fontSize: 9.2,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    borderBottomWidth: 0.5,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 3,
    marginBottom: 6,
  },
  signatureGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  sigMetaCol: {
    width: '60%',
    fontSize: 8.2,
    lineHeight: 1.45,
  },
  sigImageCol: {
    width: '36%',
    borderWidth: 0.6,
    borderColor: '#e2e8f0',
    borderRadius: 2,
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 54,
    backgroundColor: '#f8fafc',
  },
  sigImage: {
    width: 135,
    height: 44,
    objectFit: 'contain',
  },
  sigPlaceholder: {
    fontSize: 7.5,
    color: '#94a3b8',
    fontFamily: 'Helvetica-Oblique',
  },
  sigLine: {
    borderBottomWidth: 0.6,
    borderBottomColor: '#64748b',
    marginTop: 12,
    marginBottom: 2,
    width: '90%',
  },
  evidenceBox: {
    marginTop: 10,
    padding: 9,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#94a3b8',
    borderRadius: 3,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  evidenceLeft: {
    width: '74%',
    fontSize: 7.4,
    color: '#334155',
    lineHeight: 1.42,
  },
  evidenceTitle: {
    fontSize: 8.5,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    marginBottom: 3,
  },
  qrImage: {
    width: 78,
    height: 78,
  },
  footer: {
    position: 'absolute',
    bottom: 18,
    left: 38,
    right: 38,
    borderTopWidth: 1,
    borderTopColor: '#0f4c81',
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    fontSize: 7.2,
    color: '#475569',
  },
  footerContact: {
    width: '82%',
    textAlign: 'left',
  },
  footerPage: {
    width: '18%',
    textAlign: 'right',
    fontFamily: 'Helvetica-Bold',
    color: '#334155',
  },
});

function isSafePngDataUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && url.startsWith('data:image/png;base64,') && url.length > 64;
}

function bannerLabelForStatus(status: string): string {
  switch (status) {
    case 'executed':
      return 'EXECUTED CONTRACT — LEGALLY LOCKED';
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

export async function generateCustomerAgreementPdfBuffer(
  data: AgreementPdfRenderData
): Promise<Buffer> {
  const e = React.createElement;
  const isExecuted = data.status === 'executed';
  const watermarkText = watermarkLabelForStatus(data.status);

  let qrDataUrl: string | null = null;
  if (data.publicVerifyUrl) {
    try {
      qrDataUrl = await QRCode.toDataURL(data.publicVerifyUrl, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 220,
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
      { key: partyType, style: styles.signatureCard, wrap: false },
      e(
        Text,
        { style: styles.signatureHeader },
        `${heading}${isRequired ? '' : ' (Optional)'}`
      ),
      e(
        View,
        { style: styles.signatureGrid },
        e(
          View,
          { style: styles.sigMetaCol },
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
          { style: styles.sigImageCol },
          sig && isSafePngDataUrl(sig.signatureDataUrl)
            ? e(Image, { src: sig.signatureDataUrl, style: styles.sigImage })
            : e(Text, { style: styles.sigPlaceholder }, sig ? sig.typedSignatureName : 'Signature Pending')
        )
      )
    );
  };

  const sectionElements = data.sections
    .filter(sec => sec.number !== 16)
    .map(sec =>
      e(
        View,
        { key: `sec-${sec.number}`, style: styles.sectionBlock, wrap: sec.number !== 4 },
        e(Text, { style: styles.sectionHeading }, sec.heading),
        ...(sec.bodyParagraphs || []).map((p, idx) =>
          e(Text, { key: `p-${idx}`, style: styles.paragraph }, p)
        ),
        ...(sec.bullets || []).map((b, idx) =>
          e(
            View,
            { key: `b-${idx}`, style: styles.listItem },
            e(Text, { style: styles.listMarker }, '\u2022'),
            e(Text, { style: styles.listText }, b)
          )
        ),
        ...(sec.numberedItems || []).map((n, idx) =>
          e(
            View,
            { key: `n-${idx}`, style: styles.listItem },
            e(Text, { style: styles.listMarker }, `${idx + 1}.`),
            e(Text, { style: styles.listText }, n)
          )
        ),
        ...(sec.closingParagraphs || []).map((c, idx) =>
          e(Text, { key: `c-${idx}`, style: styles.paragraph }, c)
        ),
        sec.legalReviewFlag && data.legalReviewFlagged
          ? e(
              Text,
              { key: 'lr', style: styles.legalNote },
              `Legal Review Notice: Section 4.4 late payment fee is currently set to ${data.latePaymentFeePct}% per month as reproduced from the source form and is flagged for legal review.`
            )
          : null
      )
    );

  const footerText = data.footerContactLine || PAYMENT_AGREEMENT_FOOTER_CONTACT;
  const taglineText = data.headerTagline || PAYMENT_AGREEMENT_HEADER_TAGLINE;

  const docElement = e(
    Document,
    {
      title: `${data.contractReference} - ${data.title}`,
      author: data.supplierName,
      subject: `Customer Contract (${data.status})`,
    },
    e(
      Page,
      { size: 'A4', style: styles.page, wrap: true },
      watermarkText
        ? e(
            View,
            { style: styles.watermarkBox, fixed: true },
            e(Text, { style: styles.watermarkText }, watermarkText)
          )
        : null,
      e(
        View,
        { style: styles.headerRow, fixed: true },
        e(
          View,
          { style: styles.brandBlock },
          e(Text, { style: styles.brandName }, data.supplierName.toUpperCase().includes('PRIME') ? 'Prime' : data.supplierName),
          e(Text, { style: styles.brandSub }, 'PRINTING  \u2022  SERVICE')
        ),
        e(View, { style: styles.taglineBlock }, e(Text, null, taglineText)),
        e(
          View,
          { style: styles.contactBlock },
          e(Text, null, data.supplierAddress),
          e(Text, null, data.supplierContact)
        )
      ),
      e(
        View,
        { style: isExecuted ? styles.statusBannerExecuted : styles.statusBannerDraft },
        e(
          Text,
          { style: isExecuted ? styles.statusTextExecuted : styles.statusTextDraft },
          bannerLabelForStatus(data.status)
        ),
        e(
          Text,
          { style: styles.refText },
          `Ref: ${data.contractReference}  |  ${data.versionLabel}`
        )
      ),
      e(
        View,
        { style: styles.titleBlock },
        e(Text, { style: styles.docTitle }, data.title),
        data.subtitle ? e(Text, { style: styles.docSubtitle }, data.subtitle) : null
      ),
      e(
        Text,
        { style: styles.preamble },
        `${data.preamble}${data.branchName ? `\nBranch: ${data.branchName}` : ''}${
          data.effectiveDate ? `\nEffective Date: ${data.effectiveDate}` : ''
        }${data.expiryDate ? `   |   Expiry Date: ${data.expiryDate}` : ''}`
      ),
      ...sectionElements,
      e(
        View,
        { style: styles.sectionBlock },
        e(Text, { style: styles.sectionHeading }, 'Signatures'),
        e(
          Text,
          { style: styles.paragraph },
          'Electronic signatures, timestamps, and document integrity evidence captured below form part of this binding agreement.'
        ),
        renderSignatureCard(
          'supplier',
          'For Prime Printing (Service Provider)',
          data.requireSupplierCountersign
        ),
        renderSignatureCard(
          'customer',
          `For the School / Client (${data.customerName})`,
          true
        ),
        renderSignatureCard('witness', 'Witness', data.requireWitness)
      ),
      e(
        View,
        { style: styles.evidenceBox, wrap: false },
        e(
          View,
          { style: styles.evidenceLeft },
          e(
            Text,
            { style: styles.evidenceTitle },
            isExecuted
              ? 'Digital Execution & Verification Evidence'
              : 'Document Integrity Fingerprint (Draft)'
          ),
          e(Text, null, `Contract Reference: ${data.contractReference} (${data.versionLabel})`),
          data.publicVerifyRef
            ? e(Text, null, `Verification Reference: ${data.publicVerifyRef}`)
            : null,
          data.executedAtUtc
            ? e(Text, null, `Executed (UTC): ${data.executedAtUtc}`)
            : null,
          data.executedAtLocal
            ? e(Text, null, `Executed (Africa/Blantyre): ${data.executedAtLocal}`)
            : null,
          e(Text, null, `Content SHA-256: ${data.contentSha256}`),
          data.publicVerifyUrl
            ? e(Text, null, `Verify authenticity: ${data.publicVerifyUrl}`)
            : e(Text, null, 'Public QR verification is activated upon final execution.')
        ),
        qrDataUrl
          ? e(Image, { src: qrDataUrl, style: styles.qrImage })
          : e(
              Text,
              { style: { fontSize: 7, color: '#64748b', width: 78, textAlign: 'center' } },
              isExecuted ? 'QR Unavailable' : 'Issued Upon Execution'
            )
      ),
      e(
        View,
        { style: styles.footer, fixed: true },
        e(Text, { style: styles.footerContact }, footerText),
        e(Text, {
          style: styles.footerPage,
          render: ({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`,
        })
      )
    )
  );

  const buffer = await renderToBuffer(docElement as any);
  return Buffer.from(buffer);
}
