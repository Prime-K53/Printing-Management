// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import path from 'node:path';
import zlib from 'node:zlib';
import { pdf, Font } from '@react-pdf/renderer';
import QRCode from 'qrcode';
import { mapPreviewModelToPrimeDoc } from './previewModelMapper';
import { mapContractToPreviewModel } from '../types/documents';
import type { PrintingContract, Customer, CompanyProfile } from '../types/accounting';
import { computeCompletionReceiptCanonicalHash } from '../shared/completionReceiptHash';
import type { CompanyConfig } from './stubs/types';

Font.register({
  family: 'PrimeMono',
  fonts: [{ src: path.join(process.cwd(), 'public', 'fonts', 'JetBrainsMono-Regular.ttf') }],
});

let PrimeDocument!: typeof import('./PrimeDocument').PrimeDocument;

beforeAll(async () => {
  PrimeDocument = (await import('./PrimeDocument')).PrimeDocument;
});

const SAMPLE_SIG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const COMPANY_CONFIG: CompanyConfig = {
  companyName: 'Prime Printing Press Ltd',
  legalName: 'Prime Printing Press Limited',
  ein: 'TPIN-99100234',
  address: 'Area 3, Kamuzu Procession Road',
  cityStateZip: 'Lilongwe, Malawi',
  phone: '+265 992 528 222',
  email: 'accounts@primepress.example',
  currencySymbol: 'K',
  baseCurrency: 'MWK',
  timezone: 'Africa/Blantyre',
  invoiceTemplates: { engine: 'clean', bodyFontSize: 12 },
} as any;

const COMPANY_PROFILE: CompanyProfile = {
  name: 'Prime Printing Press Ltd',
  address: 'Area 3, Kamuzu Procession Road, Lilongwe',
  phone: '+265 992 528 222',
  email: 'accounts@primepress.example',
  taxId: 'TPIN-99100234',
  currency: 'MWK',
  timezone: 'Africa/Blantyre',
} as any;

const CUSTOMER: Customer = {
  id: '12',
  name: 'Acme Airspace Cooperation',
  companyName: 'Acme Airspace Cooperation',
  email: 'bursar@acme.example',
  phone: '+265999000111',
  billingAddress: 'PO Box 104, Lilongwe',
  terms: 'Net 30',
  balance: 0,
};

function extractPdfDetails(pdfBytes: Buffer): {
  header: string;
  pageCount: number;
  mediaBoxes: Array<[number, number, number, number]>;
  decodedText: string;
  fontSizes: number[];
} {
  const raw = pdfBytes.toString('latin1');
  const header = raw.slice(0, 8);
  const mediaBoxes: Array<[number, number, number, number]> = [];
  const mbRe = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g;
  let m: RegExpExecArray | null;
  while ((m = mbRe.exec(raw)) !== null) {
    mediaBoxes.push([Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]);
  }

  let decodedStreams = '';
  let idx = 0;
  while (true) {
    const start = raw.indexOf('stream', idx);
    if (start === -1) break;
    let bodyStart = start + 6;
    if (raw[bodyStart] === '\r' && raw[bodyStart + 1] === '\n') bodyStart += 2;
    else if (raw[bodyStart] === '\n' || raw[bodyStart] === '\r') bodyStart += 1;
    const end = raw.indexOf('endstream', bodyStart);
    if (end === -1) break;
    let bodyEnd = end;
    if (raw[bodyEnd - 1] === '\n') bodyEnd -= 1;
    if (raw[bodyEnd - 1] === '\r') bodyEnd -= 1;
    const slice = pdfBytes.subarray(bodyStart, bodyEnd);
    try {
      decodedStreams += zlib.inflateSync(slice).toString('latin1') + '\n';
    } catch {
      decodedStreams += slice.toString('latin1') + '\n';
    }
    idx = end + 9;
  }

  const fontSizes: number[] = [];
  const tfRe = /\/F\d+\s+([\d.]+)\s+Tf/g;
  while ((m = tfRe.exec(decodedStreams)) !== null) {
    fontSizes.push(Number(m[1]));
  }

  // Extract PDF hex/literal strings from decoded content streams.
  // @react-pdf encodes subset TTF text as hex <0041...> or literal (...), and standard Type1/Helvetica as (...) Tj / TJ
  const parts: string[] = [];
  const litRe = /\(([^)\\]*(?:\\.[^)\\]*)*)\)\s*Tj|\[(.*?)\]\s*TJ/gs;
  while ((m = litRe.exec(decodedStreams)) !== null) {
    const chunk = m[1] || m[2] || '';
    parts.push(chunk.replace(/\\([()\\])/g, '$1'));
  }

  return {
    header,
    pageCount: Math.max(mediaBoxes.length, 1),
    mediaBoxes,
    decodedText: decodedStreams + '\n' + parts.join(' '),
    fontSizes,
  };
}

describe('Printing Contract & Assessment Completion Receipt PDF Rendering', () => {
  it('renders active signed PRINTING_CONTRACT PDF with signatures, real dates, zero Contract notes, and Invoice-matched font scaling', async () => {
    const activeContract: PrintingContract = {
      id: 'CTR-2026-0003',
      backendId: 3,
      contractNumber: 'CTR-2026-0003',
      schoolCustomerId: '12',
      title: 'Annual Examination Printing Contract',
      academicYear: '2026',
      startDate: '2026-12-20',
      endDate: '2027-06-30',
      totalPrepaidAmount: 190000,
      remainingBalance: 190000,
      totalAssessments: 2,
      completedAssessments: 0,
      status: 'active',
      depositBankAccountId: '1',
      expectedCandidates: 38,
      pricingModel: 'per_candidate',
      chargePerCandidate: 5000,
      printSpec: { sides: 'Duplex', pagesPerCopy: 24 },
      delivery: { method: 'School pickup' },
      notes: 'Internal note that must not print under Agreed Specification',
      customerSignedAt: '2026-12-20',
      fullySigned: true,
      signatures: {
        company: {
          name: 'John Banda',
          role: 'Managing Director',
          method: 'drawn',
          signatureDataUrl: SAMPLE_SIG,
          signedAt: '2026-12-20',
        },
        customer: {
          name: 'Acme Airspace Rep',
          role: 'Principal',
          method: 'typed',
          signatureText: 'Acme Principal — Signed',
          signedAt: '2026-12-20',
        },
      },
      assessments: [
        {
          id: 101,
          assessmentNumber: 1,
          label: 'Term 1 Assessment',
          scheduledDate: '2026-12-28',
          agreedAmount: 95000,
          estimatedSheets: 456,
          estimatedImpressions: 912,
          paperCost: 20000,
          tonerCost: 15000,
          totalCost: 35000,
          profit: 60000,
          status: 'pending',
        },
        {
          id: 102,
          assessmentNumber: 2,
          label: 'Term 2 Assessment',
          scheduledDate: '2027-05-15',
          agreedAmount: 95000,
          estimatedSheets: 456,
          estimatedImpressions: 912,
          paperCost: 20000,
          tonerCost: 15000,
          totalCost: 35000,
          profit: 60000,
          status: 'pending',
        },
      ],
    };

    const preview = mapContractToPreviewModel({
      contract: activeContract,
      customer: CUSTOMER,
      companyProfile: COMPANY_PROFILE,
    });
    const mapped = mapPreviewModelToPrimeDoc(preview)!;
    expect(mapped).not.toBeNull();
    expect(mapped.type).toBe('PRINTING_CONTRACT');
    expect((mapped.data as any).fullySigned).toBe(true);
    expect((mapped.data as any).periodStart).toBe('2026-12-20');
    expect((mapped.data as any).periodEnd).toBe('2027-06-30');

    const qrDataUrl = await QRCode.toDataURL('https://prime.example/verify?t=tok_contract_3', {
      margin: 4,
      width: 120,
    });

    const el = React.createElement(PrimeDocument, {
      type: 'PRINTING_CONTRACT',
      data: {
        ...(mapped.data as any),
        verificationToken: 'tok_contract_3',
        securityQrPayload: 'https://prime.example/verify?t=tok_contract_3',
        securityQrCodeDataUrl: qrDataUrl,
        contentHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
        qrSecurityStatus: 'VERIFIED_ONLINE',
      },
      configOverride: COMPANY_CONFIG,
    });

    const buf = Buffer.from(await (await pdf(el as any).toBlob()).arrayBuffer());
    const parsed = extractPdfDetails(buf);
    expect(parsed.header).toBe('%PDF-1.3');
    expect(parsed.mediaBoxes[0][2]).toBeCloseTo(595.28, 1);
    expect(parsed.mediaBoxes[0][3]).toBeCloseTo(841.89, 1);

    // Font sizes should include Invoice-matched 10pt/11pt body/table sizes (never tiny 7.5-8.5pt body text)
    expect(parsed.fontSizes).toContain(10);
    expect(parsed.fontSizes).toContain(11);

    // Walk React PDF tree for rendered text assertions (font subsetting uses glyph IDs in content streams)
    const texts: string[] = [];
    const walk = (node: any) => {
      if (!node || typeof node !== 'object') return;
      if (typeof node.props?.children === 'string' || typeof node.props?.children === 'number') {
        texts.push(String(node.props.children));
      } else if (Array.isArray(node.props?.children)) {
        for (const c of node.props.children) {
          if (typeof c === 'string' || typeof c === 'number') texts.push(String(c));
          else walk(c);
        }
      } else if (node.props?.children) {
        walk(node.props.children);
      }
    };
    const renderedTree = (PrimeDocument as any)({
      type: 'PRINTING_CONTRACT',
      data: {
        ...(mapped.data as any),
        verificationToken: 'tok_contract_3',
        securityQrPayload: 'https://prime.example/verify?t=tok_contract_3',
        securityQrCodeDataUrl: qrDataUrl,
        contentHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
        qrSecurityStatus: 'VERIFIED_ONLINE',
      },
      configOverride: COMPANY_CONFIG,
    });
    walk(renderedTree);
    const fullText = texts.join(' | ');

    expect(fullText).toContain('Fully signed');
    expect(fullText).toContain('Active');
    expect(fullText).toContain('Acme Principal — Signed');
    expect(fullText).toContain('Dec 20, 2026');
    expect(fullText).toContain('Jun 30, 2027');
    expect(fullText).not.toContain('Awaiting signatures');
    expect(fullText).not.toContain('PENDING SIGNATURE');
    expect(fullText).not.toContain('Not signed');
    expect(fullText).not.toContain('Contract notes');
    expect(fullText).not.toContain('Not stated');
    expect(fullText).not.toContain('Open-ended');
  });

  it('renders A4 CONTRACT_COMPLETION_RECEIPT PDF with reconciled sections, distinct dates/statuses, no raw abbreviations, and verifiable SHA-256 integrity footer', async () => {
    const hash = computeCompletionReceiptCanonicalHash({
      milestoneId: 77,
      receiptNumber: 'CR-2026-0002-001',
      contractNumber: 'CTR-2026-0002',
      academicYear: '2026',
      schoolCustomerId: 12,
      assessmentNumber: 1,
      assessmentLabel: 'Term 1 Assessment',
      status: 'completed',
      completedDate: '2026-06-18',
      financialTransactionDate: '2026-06-18',
      learnersCount: 38,
      actualPagesPerLearner: 4,
      actualSheetsPerLearner: 2,
      wasteSheets4: '4.0000',
      wastePages4: '8.0000',
      contractValue4: '190000.0000',
      previousConsumption4: '0.0000',
      currentAssessmentCharge4: '95000.0000',
      cumulativeConsumption4: '95000.0000',
      remainingContractBalance4: '95000.0000',
      ledgerEntryRef: 'JE-2026-0041',
      walletTxnRef: '',
    });

    const qrDataUrl = await QRCode.toDataURL('https://prime.example/verify?t=tok_cr_77', {
      margin: 4,
      width: 120,
    });

    const receiptData: Record<string, any> = {
      milestoneId: 77,
      documentId: 77,
      backendId: 77,
      documentKind: 'contract_completion_receipt',
      receiptNumber: 'CR-2026-0002-001',
      contractNumber: 'CTR-2026-0002',
      contractTitle: 'Annual Printing Retainer',
      date: '2026-06-19',
      scheduledDate: '2026-06-15',
      actualCompletionDate: '2026-06-18',
      financialTransactionDate: '2026-06-18',
      receiptIssuanceDate: '2026-06-19',
      sealedAt: '2026-06-18T22:30:00.000Z',
      timezone: 'Africa/Blantyre',
      version: 1,
      status: 'completed',
      receiptStatus: 'issued',
      assessmentStatus: 'completed',
      contractStatus: 'active',
      customerName: 'Acme Airspace Cooperation',
      customerAddress: 'PO Box 104, Lilongwe',
      customerPhone: '+265999000111',
      academicYear: '2026',
      learnersCount: 38,
      actualPagesPerLearner: 4,
      actualSheetsPerLearner: 2,
      wasteSheets: 4,
      wastePages: 8,
      pricingBasis: 'Per learner (38 learners)',
      item: {
        assessmentName: 'Term 1 Assessment',
        description: '38 learners · 4 pages per copy · 2 sheets per copy · Duplex · Wastage: 4 sheets (8 pages)',
        consumedAt: '2026-06-18',
        unitPrice: 95000,
        learnersCount: 38,
        pagesPerLearner: 4,
        sheetsPerLearner: 2,
        wasteSheets: 4,
        wastePages: 8,
      },
      sequence: 1,
      totalAssessments: 2,
      completedToDate: 1,
      remainingAssessments: 1,
      contractValue: 190000,
      previousConsumption: 0,
      currentAssessmentCharge: 95000,
      amountDebited: 95000,
      cumulativeConsumption: 95000,
      totalConsumedToDate: 95000,
      remainingContractBalance: 95000,
      remainingReservedFunds: 95000,
      unallocatedFunds: 0,
      walletBalanceAvailable: false,
      walletBalanceAfter: null,
      actualWalletDebit: 0,
      fundingSource: 'Prepaid Contract Retainer',
      walletTransactionId: '',
      ledgerEntryId: 'JE-2026-0041',
      notes: 'Printed and handed over to Academic Office.',
      contentHash: hash,
      documentHash: hash,
      verificationToken: 'tok_cr_77',
      securityQrPayload: 'https://prime.example/verify?t=tok_cr_77',
      securityQrCodeDataUrl: qrDataUrl,
      qrSecurityStatus: 'VERIFIED_ONLINE',
    };

    const el = React.createElement(PrimeDocument, {
      type: 'CONTRACT_COMPLETION_RECEIPT',
      data: receiptData as any,
      configOverride: COMPANY_CONFIG,
    });

    const buf = Buffer.from(await (await pdf(el as any).toBlob()).arrayBuffer());
    const parsed = extractPdfDetails(buf);
    expect(parsed.header).toBe('%PDF-1.3');
    expect(parsed.mediaBoxes[0][2]).toBeCloseTo(595.28, 1);
    expect(parsed.mediaBoxes[0][3]).toBeCloseTo(841.89, 1);
    expect(parsed.pageCount).toBe(1);

    const texts: string[] = [];
    const walk = (node: any) => {
      if (!node || typeof node !== 'object') return;
      if (typeof node.props?.children === 'string' || typeof node.props?.children === 'number') {
        texts.push(String(node.props.children));
      } else if (Array.isArray(node.props?.children)) {
        for (const c of node.props.children) {
          if (typeof c === 'string' || typeof c === 'number') texts.push(String(c));
          else walk(c);
        }
      } else if (node.props?.children) {
        walk(node.props.children);
      }
    };
    const tree = (PrimeDocument as any)({
      type: 'CONTRACT_COMPLETION_RECEIPT',
      data: receiptData as any,
      configOverride: COMPANY_CONFIG,
    });
    walk(tree);
    const fullText = texts.join(' | ');

    expect(fullText).toContain('Prime Printing Press Ltd');
    expect(fullText).toContain('CR-2026-0002-001');
    expect(fullText).toContain('Jun 15, 2026');
    expect(fullText).toContain('Jun 18, 2026');
    expect(fullText).toContain('Jun 19, 2026');
    expect(fullText).toContain('Jun 19, 2026 00:30 GMT+2');
    expect(fullText).toContain('JE-2026-0041');
    expect(fullText).toContain('Not available');
    expect(fullText).toContain('Direct contract retainer');
    expect(fullText).toContain('38 learners · 4 pages per copy · 2 sheets per copy · Duplex · Wastage: 4 sheets (8 pages)');
    expect(fullText).not.toMatch(/pp\/lrnr|sh\/lrnr/i);
    expect(fullText).toContain(hash);

    // Unsealed offline draft check: must NOT pass verification security status as VERIFIED_ONLINE
    const unsealedTree = (PrimeDocument as any)({
      type: 'CONTRACT_COMPLETION_RECEIPT',
      data: {
        ...receiptData,
        verificationToken: '',
        securityQrPayload: '',
        securityQrCodeDataUrl: '',
        qrSecurityStatus: undefined,
      } as any,
      configOverride: COMPANY_CONFIG,
    });
    const unsealedJson = JSON.stringify(unsealedTree);
    expect(unsealedJson).toContain('UNVERIFIABLE_OFFLINE_DRAFT');
    expect(unsealedJson).not.toContain('VERIFIED_ONLINE');
  });

  it('prevents clause number orphaning and continuation-header overlap on multi-page PRINTING_CONTRACT PDF', async () => {
    const qrDataUrl = await QRCode.toDataURL('https://prime.example/verify?t=tok_multi');
    const multiLines = Array.from({ length: 5 }, (_, idx) => ({
      id: idx + 1,
      assessmentNumber: idx + 1,
      label: `Mock Examination Batch ${idx + 1} (Science & Humanities)`,
      scheduledDate: `2026-${String(Math.min(12, idx + 1)).padStart(2, '0')}-15`,
      pagesPerLearner: 8,
      sheetsPerLearner: 4,
      estimatedSheets: 400,
      estimatedImpressions: 800,
      paperCost: 4000,
      tonerCost: 2000,
      agreedAmount: 36000,
      totalCost: 6000,
      profit: 30000,
      status: 'pending' as const,
    }));
    const contract: PrintingContract = {
      id: 'CTR-2026-0090',
      backendId: 90,
      contractNumber: 'CTR-2026-0090',
      schoolCustomerId: '12',
      title: 'Annual Examination Contract',
      academicYear: '2026',
      startDate: '2026-01-15',
      endDate: '2026-12-15',
      totalPrepaidAmount: 180000,
      remainingBalance: 180000,
      totalAssessments: 5,
      completedAssessments: 0,
      depositBankAccountId: '100',
      liabilityAccountId: 200,
      status: 'active',
      notes: 'Additional special schedule clause: all examination parcels shall be sorted, sealed, and labelled by form, stream, and sitting prior to collection or dispatch. '.repeat(6),
      assessments: multiLines,
      signatures: {
        company: { name: 'R. Chiwatu', role: 'Authorised signatory', method: 'drawn', signatureDataUrl: SAMPLE_SIG, signedAt: '2026-03-01T11:00:00.000Z' },
        customer: { name: 'Lusaka Bursar', role: 'Authorised signatory', method: 'typed', signatureText: 'Lusaka Bursar', signedAt: '2026-03-02T09:00:00.000Z' },
      },
      fullySigned: true,
    };

    const previewModel = mapContractToPreviewModel({
      contract,
      customer: CUSTOMER,
      companyProfile: COMPANY_PROFILE,
    });
    const mapped = mapPreviewModelToPrimeDoc(previewModel)!;
    const enrichedData = {
      ...(mapped.data as Record<string, any>),
      verificationToken: 'tok_multi',
      securityQrPayload: 'https://prime.example/verify?t=tok_multi',
      securityQrCodeDataUrl: qrDataUrl,
    };

    const el = React.createElement(PrimeDocument, {
      type: 'PRINTING_CONTRACT',
      data: enrichedData as any,
      configOverride: COMPANY_CONFIG,
    });
    const buf = Buffer.from(await (await pdf(el as any).toBlob()).arrayBuffer());
    const raw = buf.toString('latin1');

    // Collect each page's decompressed content stream
    const streamBodies: string[] = [];
    let sIdx = 0;
    while (true) {
      const start = raw.indexOf('stream', sIdx);
      if (start === -1) break;
      let bodyStart = start + 6;
      if (raw[bodyStart] === '\r' && raw[bodyStart + 1] === '\n') bodyStart += 2;
      else if (raw[bodyStart] === '\n' || raw[bodyStart] === '\r') bodyStart += 1;
      const end = raw.indexOf('endstream', bodyStart);
      if (end === -1) break;
      let bodyEnd = end;
      if (raw[bodyEnd - 1] === '\n') bodyEnd -= 1;
      if (raw[bodyEnd - 1] === '\r') bodyEnd -= 1;
      try {
        streamBodies.push(zlib.inflateSync(buf.subarray(bodyStart, bodyEnd)).toString('latin1'));
      } catch {
        streamBodies.push(buf.subarray(bodyStart, bodyEnd).toString('latin1'));
      }
      sIdx = end + 9;
    }

    expect(streamBodies.length).toBeGreaterThanOrEqual(2);
    // Page 2 stream must keep paddingTop >= 44pt below top of A4 (841.89 - 44 = 797.89),
    // strictly below the continuation header (~841.89 - 24 = 817.89)
    const page2Stream = streamBodies[1];
    const tmYs: number[] = [];
    const tmRe = /1 0 0 1 [\d.]+ ([\d.]+) Tm/g;
    let tm: RegExpExecArray | null;
    while ((tm = tmRe.exec(page2Stream)) !== null) {
      tmYs.push(Number(tm[1]));
    }
    expect(tmYs.length).toBeGreaterThan(2);
    // Top continuation header sits near ~809..818pt; first body line below it must sit at y <= 798pt (gap >= 10pt)
    const topContinuationY = Math.max(...tmYs);
    const bodyYsOnPage2 = tmYs.filter(y => y < topContinuationY - 2 && y > 60);
    expect(topContinuationY).toBeGreaterThan(805);
    expect(Math.max(...bodyYsOnPage2)).toBeLessThanOrEqual(798);
    expect(topContinuationY - Math.max(...bodyYsOnPage2)).toBeGreaterThanOrEqual(10);

    // Every clause View in PRINTING_CONTRACT has wrap={false}
    const treeJson = JSON.stringify(
      (PrimeDocument as any)({
        type: 'PRINTING_CONTRACT',
        data: enrichedData as any,
        configOverride: COMPANY_CONFIG,
      })
    );
    expect(treeJson).toContain('"wrap":false');
  });

  it('prevents logo overlap and Section B/C column overlap in CONTRACT_COMPLETION_RECEIPT PDF', async () => {
    const qrDataUrl = await QRCode.toDataURL('https://prime.example/verify?t=tok_cr_99');
    // 1x1 PNG (rendered square at logoWidth unless constrained in-flow with maxHeight)
    const squareLogoConfig: CompanyConfig = {
      ...COMPANY_CONFIG,
      address: '',
      cityStateZip: '',
      phone: '',
      email: '',
      logo: SAMPLE_SIG,
      logoBase64: SAMPLE_SIG,
      invoiceTemplates: { engine: 'clean', bodyFontSize: 12, logoWidth: 110 },
    } as any;

    const hash = computeCompletionReceiptCanonicalHash({
      milestoneId: 88,
      receiptNumber: 'CR-2026-0001-001',
      contractNumber: 'CTR-2026-0001',
      academicYear: '2026',
      schoolCustomerId: 12,
      assessmentNumber: 1,
      assessmentLabel: 'Term 1 Mock',
      status: 'completed',
      completedDate: '2026-12-18',
      financialTransactionDate: '2026-12-18',
      learnersCount: 38,
      actualPagesPerLearner: 9000,
      actualSheetsPerLearner: 4500,
      wasteSheets4: '2.0000',
      wastePages4: '4.0000',
      contractValue4: '3000.0000',
      previousConsumption4: '0.0000',
      currentAssessmentCharge4: '1000.0000',
      cumulativeConsumption4: '1000.0000',
      remainingContractBalance4: '2000.0000',
      ledgerEntryRef: 'JE-00008',
      walletTxnRef: 'WLT2026-0002',
    });

    const receiptData = {
      id: '88',
      receiptNumber: 'CR-2026-0001-001',
      contractNumber: 'CTR-2026-0001',
      contractTitle: 'Annual Exam Printing',
      academicYear: '2026',
      customerName: 'Lusaka Boys Secondary School',
      date: '2026-12-18',
      scheduledDate: '2026-03-15',
      actualCompletionDate: '2026-12-18',
      financialTransactionDate: '2026-12-18',
      receiptIssuanceDate: '2026-12-18',
      sealedAt: '2026-12-18T11:20:00.000Z',
      receiptStatus: 'issued',
      assessmentStatus: 'completed',
      contractStatus: 'active',
      status: 'completed',
      item: {
        assessmentName: 'Term 1 Mock',
        description: '9000 pages per copy · 4500 sheets per copy · Wastage: 2 sheets (4 pages)',
        unitPrice: 1000,
      },
      sequence: 1,
      totalAssessments: 3,
      completedToDate: 1,
      remainingAssessments: 2,
      contractValue: 3000,
      previousConsumption: 0,
      currentAssessmentCharge: 1000,
      amountDebited: 1000,
      cumulativeConsumption: 1000,
      totalConsumedToDate: 1000,
      remainingContractBalance: 2000,
      remainingReservedFunds: 2000,
      unallocatedFunds: 0,
      walletBalanceAvailable: true,
      walletBalanceAfter: 0,
      actualWalletDebit: 0,
      fundingSource: 'Customer Wallet Allocation -> Prepaid Contract Retainer',
      walletTransactionId: 'WLT2026-0002',
      ledgerEntryId: 'JE-00008',
      contentHash: hash,
      documentHash: hash,
      verificationToken: 'tok_cr_99',
      securityQrPayload: 'https://prime.example/verify?t=tok_cr_99',
      securityQrCodeDataUrl: qrDataUrl,
      qrSecurityStatus: 'VERIFIED_ONLINE',
    };

    const el = React.createElement(PrimeDocument, {
      type: 'CONTRACT_COMPLETION_RECEIPT',
      data: receiptData as any,
      configOverride: squareLogoConfig,
    });
    const buf = Buffer.from(await (await pdf(el as any).toBlob()).arrayBuffer());
    const parsed = extractPdfDetails(buf);
    expect(parsed.pageCount).toBe(1);

    // Inspect image placement (`cm`) and text positions (`Tm`) in page 1 stream:
    // 1) Image bottom y (`ty`) must stay ABOVE status pills & CUSTOMER box (`y` in PDF coordinates is bottom-up).
    // Note: in PDF graphics state, `sx 0 0 sy tx ty cm` draws image from y=ty to y=ty+sy (after CTM flip/scale).
    // And in Funding Source / Contract Value row, no negative x-overrun occurs past mid-page (~297pt).
    const raw = buf.toString('latin1');
    const firstStreamStart = raw.indexOf('stream') + 6;
    const bodyStart = raw[firstStreamStart] === '\r' && raw[firstStreamStart + 1] === '\n' ? firstStreamStart + 2 : firstStreamStart + 1;
    const bodyEnd = raw.indexOf('endstream', bodyStart) - (raw[raw.indexOf('endstream', bodyStart) - 1] === '\n' ? 1 : 0);
    const stream = zlib.inflateSync(buf.subarray(bodyStart, bodyEnd)).toString('latin1');

    // Every Tm x-coordinate on Page 1 stays within printable left/right page margins [35 .. 560]
    const tmRe = /1 0 0 1 ([\d.-]+) ([\d.-]+) Tm/g;
    let m: RegExpExecArray | null;
    while ((m = tmRe.exec(stream)) !== null) {
      const x = Number(m[1]);
      expect(x).toBeGreaterThanOrEqual(35);
      expect(x).toBeLessThanOrEqual(560);
    }

    // Logo `Image` uses in-flow View (no position: absolute) and bounded maxHeight
    const treeJson = JSON.stringify(
      (PrimeDocument as any)({
        type: 'CONTRACT_COMPLETION_RECEIPT',
        data: receiptData as any,
        configOverride: squareLogoConfig,
      })
    );
    expect(treeJson).toContain('"maxHeight":42');
    expect(treeJson).toContain('"width":"43%"');
    expect(treeJson).toContain('"width":"57%"');
  });
});
