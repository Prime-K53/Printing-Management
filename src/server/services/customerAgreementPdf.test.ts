// @vitest-environment node
import { describe, it, expect } from 'vitest';
import QRCode from 'qrcode';
import {
  cleanAddressField,
  formatContactInline,
  formatContactLines,
  formatPartyPreambleLines,
  formatStructuredAddress,
  formatStructuredAddressLines,
} from '../../utils/addressFormatter.ts';
import {
  generateCustomerAgreementPdfBuffer,
  resolveSafePdfLogoDataUrl,
  type AgreementPdfRenderData,
} from './customerAgreementPdfService.ts';
import {
  PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_ADDRESS,
  PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_CONTACT,
  PAYMENT_AGREEMENT_FOOTER_CONTACT,
  PAYMENT_AGREEMENT_HEADER_TAGLINE,
  PAYMENT_AGREEMENT_V2_SECTIONS,
  renderAgreementDocument,
} from './paymentAgreementTemplate.ts';
import { sanitizePublicBaseUrl } from './customerAgreementService.ts';

function extractPdfText(buf: Buffer): string {
  // Lightweight check for page count and PDF structure markers
  return buf.toString('latin1');
}

function countPdfPages(buf: Buffer): number {
  const raw = buf.toString('latin1');
  const matches = raw.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}

describe('Reusable address formatting utility', () => {
  it('omits null, undefined, empty, and placeholder values', () => {
    expect(cleanAddressField(null)).toBeNull();
    expect(cleanAddressField(undefined)).toBeNull();
    expect(cleanAddressField('   ')).toBeNull();
    expect(cleanAddressField('undefined')).toBeNull();
    expect(cleanAddressField('null')).toBeNull();
    expect(cleanAddressField('Address to be confirmed')).toBeNull();
    expect(cleanAddressField('Contact to be confirmed')).toBeNull();
    expect(cleanAddressField('N/A')).toBeNull();
  });

  it('formats complete address without duplicates', () => {
    const lines = formatStructuredAddressLines({
      physicalAddress: 'Plot 42, Independence Drive\nArea 3',
      postalAddress: 'P.O. Box 1200, Lilongwe',
      cityStateZip: 'Lilongwe 3',
      district: 'Lilongwe',
      country: 'Malawi',
    });
    expect(lines).toContain('Plot 42, Independence Drive');
    expect(lines).toContain('Area 3');
    expect(lines).toContain('P.O. Box 1200, Lilongwe');
    expect(lines).toContain('Malawi');
    expect(lines.every(l => l.trim().length > 0)).toBe(true);
  });

  it('handles school with only physical address and no postal address', () => {
    const lines = formatStructuredAddressLines({
      physicalAddress: 'Along Kasungu Road, Opposite Market',
      postalAddress: null,
      district: 'Kasungu',
    });
    expect(lines).toEqual(['Along Kasungu Road, Opposite Market', 'Kasungu District']);
    expect(lines.join('\n')).not.toMatch(/P\.O\. Box|undefined|null/i);
  });

  it('formats long international addresses cleanly', () => {
    const formatted = formatStructuredAddress({
      physicalAddress:
        'Campus Annex Building 4, Wing B, Ground Floor Administrative Registry Office, Great East Road Highway Extension',
      postalAddress: 'Private Bag 9012, Main Sorting Centre',
      city: 'Lusaka',
      region: 'Lusaka Province',
      country: 'Zambia',
    });
    expect(formatted).toContain('Campus Annex Building 4');
    expect(formatted).toContain('Private Bag 9012');
    expect(formatted).toContain('Zambia');
  });

  it('formats contact fields omitting missing optional values', () => {
    expect(formatContactLines({ phone: '+265991000111', email: null, website: '' })).toEqual([
      'Tel: +265991000111',
    ]);
    expect(formatContactInline({ phone: '', email: 'office@school.edu.mw' })).toBe(
      'office@school.edu.mw'
    );
  });

  it('omits empty Address/Contact labels in party preamble blocks', () => {
    const block = formatPartyPreambleLines({
      name: 'Test School',
      roleLabel: 'School',
      address: {},
      contact: {},
    });
    expect(block).toBe('Test School (Hereinafter referred to as "School")');
    expect(block).not.toContain('Address:');
    expect(block).not.toContain('Contact:');
  });
});

describe('Hardcoded template defaults removed', () => {
  it('clears legacy hardcoded Prime Printing / Rhonald Chiwatu / Mtakataka defaults', () => {
    expect(PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_ADDRESS).toBe('');
    expect(PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_CONTACT).toBe('');
    expect(PAYMENT_AGREEMENT_FOOTER_CONTACT).toBe('');
    expect(PAYMENT_AGREEMENT_HEADER_TAGLINE).toBe('');
    const sec16 = PAYMENT_AGREEMENT_V2_SECTIONS.find(s => s.number === 16);
    expect(sec16?.bodyParagraphs[0]).toContain('{{supplier_name}}');
    expect(sec16?.bodyParagraphs[0]).not.toContain('Prime Printing Service');
  });

  it('rejects localhost and placeholder URLs in sanitizePublicBaseUrl', () => {
    const prevApp = process.env.APP_URL;
    const prevPub = process.env.PUBLIC_APP_URL;
    try {
      delete process.env.PUBLIC_APP_URL;
      process.env.APP_URL = 'MY_APP_URL';
      expect(sanitizePublicBaseUrl('http://localhost:3000')).toBe('');
      expect(sanitizePublicBaseUrl('https://erp.example.org/')).toBe('https://erp.example.org');
      process.env.APP_URL = 'https://prod.example.org/';
      expect(sanitizePublicBaseUrl('http://localhost:3000')).toBe('https://prod.example.org');
    } finally {
      if (prevApp !== undefined) process.env.APP_URL = prevApp;
      else delete process.env.APP_URL;
      if (prevPub !== undefined) process.env.PUBLIC_APP_URL = prevPub;
      else delete process.env.PUBLIC_APP_URL;
    }
  });
});

describe('Logo validation', () => {
  it('rejects SVG, empty, and corrupt payloads so letterhead falls back cleanly to text', async () => {
    expect(resolveSafePdfLogoDataUrl(null)).toBeNull();
    expect(resolveSafePdfLogoDataUrl('')).toBeNull();
    expect(resolveSafePdfLogoDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull();
    expect(resolveSafePdfLogoDataUrl('data:image/png;base64,not-a-real-png')).toBeNull();

    const validPng = await QRCode.toDataURL('logo-test', { width: 120, margin: 1 });
    expect(resolveSafePdfLogoDataUrl(validPng)).toBe(validPng);
  });
});

describe('Contract PDF layout & acceptance scenarios', () => {
  const baseRender = (overrides: Partial<AgreementPdfRenderData> = {}): AgreementPdfRenderData => {
    const rendered = renderAgreementDocument(PAYMENT_AGREEMENT_V2_SECTIONS, {
      issueDateIso: '2026-11-15',
      supplierName: 'Acme Educational Press Ltd',
      supplierAddress: 'Plot 10, Industrial Area, Lilongwe',
      supplierContact: 'Tel: +265 1 234 567 | info@acmepress.example',
      customerName: 'Greenfield Secondary School',
      customerAddress: 'Along Lake Road, Salima',
      customerContact: 'Tel: +265 999 111 222',
      latePaymentFeePct: 0,
      annualInterestRatePct: 20,
      deliveryWorkingDays: 14,
      paymentDueDays: 14,
      defectReplacementDays: 7,
      terminationNoticeDays: 30,
    });

    return {
      contractReference: 'CNT-2026-000101',
      status: 'draft',
      versionLabel: 'v2.0',
      title: 'PAYMENT AGREEMENT CONTRACT',
      subtitle: '(Use this form if you are not able to pay your full amount of an item after its delivery.)',
      headerTagline: null,
      footerContactLine: null,
      supplierName: 'Acme Educational Press Ltd',
      supplierTradingName: 'Acme Press',
      supplierSlogan: 'Quality educational printing',
      supplierLogoDataUrl: null,
      supplierAddress: 'Plot 10, Industrial Area\nLilongwe\nMalawi',
      supplierAddressLines: ['Plot 10, Industrial Area', 'P.O. Box 55', 'Lilongwe, Malawi'],
      supplierContact: 'Tel: +265 1 234 567\ninfo@acmepress.example',
      supplierContactLines: ['Tel: +265 1 234 567', 'info@acmepress.example', 'www.acmepress.example'],
      supplierWebsite: 'https://www.acmepress.example',
      customerName: 'Greenfield Secondary School',
      branchName: null,
      customerAddress: 'Along Lake Road\nSalima District',
      customerAddressLines: ['Along Lake Road', 'Salima District'],
      customerContact: 'Tel: +265 999 111 222',
      customerContactLines: ['Tel: +265 999 111 222'],
      preamble: rendered.preamble,
      sections: rendered.renderedSections,
      effectiveDate: '2026-11-15',
      expiryDate: '2027-11-14',
      contentSha256: 'a'.repeat(64),
      latePaymentFeePct: 0,
      legalReviewFlagged: false,
      legalApprovalStatus: 'lawyer_approved',
      isLocked: false,
      isIntegrityVerified: false,
      executedAtUtc: null,
      executedAtLocal: null,
      publicVerifyRef: null,
      publicVerifyUrl: null,
      requireSupplierCountersign: true,
      requireWitness: true,
      signatories: [],
      ...overrides,
    };
  };

  it('generates valid multi-page PDF with text fallback when no logo is configured', async () => {
    const buf = await generateCustomerAgreementPdfBuffer(baseRender());
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(countPdfPages(buf)).toBeGreaterThanOrEqual(3);
  });

  it('generates valid PDF with uploaded PNG logo, complete address, all 3 signatures, and dedicated final verification page', async () => {
    const sampleImg = await QRCode.toDataURL('sig-and-logo', { width: 160, margin: 1 });
    const data = baseRender({
      status: 'executed',
      isLocked: true,
      isIntegrityVerified: true,
      supplierLogoDataUrl: sampleImg,
      branchName: 'Main Campus',
      customerAddressLines: [
        'Plot 88, Kamuzu Procession Road, opposite Civic Centre, Administrative Wing B',
        'P.O. Box 440, Lilongwe',
        'Lilongwe District, Central Region',
      ],
      customerContactLines: ['Tel: +265 999 111 222', 'headteacher@greenfield.edu.mw'],
      executedAtUtc: '2026-11-15T10:30:00.000Z',
      executedAtLocal: '15/11/2026, 12:30:00 CAT (Africa/Blantyre)',
      executedPdfSha256: 'b'.repeat(64),
      publicVerifyRef: 'VR-CNT-2026-000101',
      publicVerifyUrl: 'https://erp.example.org/verify/contract?ref=CNT-2026-000101&tok=abc123',
      signatories: [
        {
          partyType: 'supplier',
          fullLegalName: 'Jane Supplier',
          positionTitle: 'Director',
          signatoryRole: 'Director',
          roleOtherDescription: null,
          institutionName: 'Acme Educational Press Ltd',
          typedSignatureName: 'Jane Supplier',
          signatureDataUrl: sampleImg,
          signedAtUtc: '2026-11-15T10:10:00.000Z',
          signedAtLocal: '15/11/2026, 12:10:00 CAT (Africa/Blantyre)',
          otpVerifiedAt: null,
          gpsPermissionStatus: 'not_requested',
        },
        {
          partyType: 'customer',
          fullLegalName: 'John Head',
          positionTitle: 'Headteacher',
          signatoryRole: 'Headteacher',
          roleOtherDescription: null,
          institutionName: 'Greenfield Secondary School',
          typedSignatureName: 'John Head',
          signatureDataUrl: sampleImg,
          signedAtUtc: '2026-11-15T10:20:00.000Z',
          signedAtLocal: '15/11/2026, 12:20:00 CAT (Africa/Blantyre)',
          otpVerifiedAt: '2026-11-15T10:19:00.000Z',
          gpsPermissionStatus: 'granted',
        },
        {
          partyType: 'witness',
          fullLegalName: 'Mary Witness',
          positionTitle: 'Deputy Headteacher',
          signatoryRole: 'Deputy Headteacher',
          roleOtherDescription: null,
          institutionName: 'Greenfield Secondary School',
          typedSignatureName: 'Mary Witness',
          signatureDataUrl: sampleImg,
          signedAtUtc: '2026-11-15T10:25:00.000Z',
          signedAtLocal: '15/11/2026, 12:25:00 CAT (Africa/Blantyre)',
          otpVerifiedAt: null,
          gpsPermissionStatus: 'not_requested',
        },
      ],
    });
    const buf = await generateCustomerAgreementPdfBuffer(data);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(countPdfPages(buf)).toBeGreaterThanOrEqual(3);
  });

  it('handles school with missing optional contact info and physical address only', async () => {
    const data = baseRender({
      customerAddressLines: ['Village Road, Near Primary Borehole'],
      customerAddress: 'Village Road, Near Primary Borehole',
      customerContactLines: [],
      customerContact: '',
      supplierSlogan: null,
      supplierWebsite: null,
    });
    const buf = await generateCustomerAgreementPdfBuffer(data);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    const raw = extractPdfText(buf);
    expect(raw).not.toContain('undefined');
  });

  it('flows naturally across additional pages for very long contractual clauses', async () => {
    const baseSections = baseRender().sections;
    const longClause =
      'Notwithstanding anything else contained in this Contract, the parties acknowledge that all obligations relating to delivery scheduling, grant verification, interim settlement milestones, defect inspection windows, replacement logistics, and institutional record keeping shall remain strictly enforceable across academic terms and administrative leadership transitions. '.repeat(
        10
      );
    const expandedSections = [
      ...baseSections,
      {
        number: 17,
        heading: 'Section 17. Extended Special Conditions',
        bodyParagraphs: [longClause, longClause],
        numberedItems: Array.from({ length: 12 }, (_, i) => `Extended clause item ${i + 1}: ${longClause.slice(0, 260)}`),
      },
    ];
    const normalPages = countPdfPages(await generateCustomerAgreementPdfBuffer(baseRender()));
    const longBuf = await generateCustomerAgreementPdfBuffer(baseRender({ sections: expandedSections }));
    const longPages = countPdfPages(longBuf);
    expect(longBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(longPages).toBeGreaterThan(normalPages);
  });
});
