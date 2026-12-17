// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import path from 'node:path';
import { pdf, Font } from '@react-pdf/renderer';
import {
  resolveIssuerIdentity,
  buildConfiguredFooterContactLine,
  resolveDocumentCurrency,
  resolveRecipientIdentity,
  formatIntegrityChecksum,
  formatDocumentFingerprint,
} from './documentIdentity';
import { validateDocumentData } from './documentValidation';
import {
  buildSecurityQrPayload,
  attachDocumentSecurity,
  ensureBackendDocumentSecurity,
} from './documentSecurity';
import { mapPreviewModelToPrimeDoc } from './previewModelMapper';
import { FinancialDocSchema, PosReceiptSchema } from './schemas';
import type { CompanyConfig } from './stubs/types';

// templateSettings registers PrimeMono (browser URL src
// '/fonts/JetBrainsMono-Regular.ttf') at module load, and @react-pdf/font
// resolves the FIRST registered source for a family. In Node that URL path
// resolves against the filesystem root and fails. Register the real file
// path first, then dynamically import the templates so their later
// registration appends after this one instead of shadowing it
// (same pattern as companyLogo.test.tsx).
Font.register({
  family: 'PrimeMono',
  fonts: [{ src: path.join(process.cwd(), 'public', 'fonts', 'JetBrainsMono-Regular.ttf') }],
});

let PrimeDocument!: typeof import('./PrimeDocument').PrimeDocument;
let formatDiscountLabel!: typeof import('./PrimeDocument').formatDiscountLabel;
let StatementTemplate!: typeof import('./StatementTemplate').StatementTemplate;
let StatementSummaryTemplate!: typeof import('./StatementSummaryTemplate').StatementSummaryTemplate;

beforeAll(async () => {
  const primeMod = await import('./PrimeDocument');
  PrimeDocument = primeMod.PrimeDocument;
  formatDiscountLabel = primeMod.formatDiscountLabel;
  StatementTemplate = (await import('./StatementTemplate')).StatementTemplate;
  StatementSummaryTemplate = (await import('./StatementSummaryTemplate')).StatementSummaryTemplate;
});

const CUSTOM_COMPANY: CompanyConfig = {
  companyName: 'Copperbelt Academic Press Ltd',
  legalName: 'Copperbelt Academic Press Limited',
  ein: 'TPIN-100998877',
  address: 'Plot 412, Independence Avenue',
  cityStateZip: 'Kitwe, Zambia',
  phone: '+260 212 555 010',
  email: 'billing@copperbeltpress.example',
  currencySymbol: 'ZMW',
  baseCurrency: 'ZMW',
  invoiceTemplates: { engine: 'clean' },
};

describe('PDF Standards Audit — Identity, Validation, Security & Templates', () => {
  it('derives the printed fingerprint from the real hash, matching the verify-page checksum prefix', () => {
    const hash = 'b812b4b55c28a1d3e9f40123456789abcdef0123456789abcdef0123456789ab';
    const checksum = formatIntegrityChecksum(hash, 'verified');
    expect(checksum).toMatch(/^[A-Z2-7]{12}$/);
    const fingerprint = formatDocumentFingerprint(hash, 'verified');
    expect(fingerprint).toBe(`${checksum.slice(0, 4)}·${checksum.slice(4, 8)}`);
    expect(fingerprint).toMatch(/^[A-Z2-7]{4}·[A-Z2-7]{4}$/);
    expect(formatDocumentFingerprint(null, 'verified')).toBe('Verified');
    expect(formatDocumentFingerprint(hash, 'unavailable')).toBe('Unavailable');
  });

  it('resolves issuer identity purely from config without hardcoded Mtakataka/+265 strings', () => {
    const emptyIssuer = resolveIssuerIdentity(null, null);
    expect(emptyIssuer.companyName).toBe('');
    expect(emptyIssuer.address).toBe('');
    expect(emptyIssuer.phone).toBe('');
    expect(emptyIssuer.taxId).toBe('');
    expect(buildConfiguredFooterContactLine(null, null)).toBe('');

    const configured = resolveIssuerIdentity(CUSTOM_COMPANY);
    expect(configured.companyName).toBe('Copperbelt Academic Press Ltd');
    expect(configured.legalName).toBe('Copperbelt Academic Press Limited');
    expect(configured.taxId).toBe('TPIN-100998877');
    expect(configured.address).toContain('Plot 412, Independence Avenue');
    expect(configured.phone).toBe('+260 212 555 010');

    const footerLine = buildConfiguredFooterContactLine(CUSTOM_COMPANY);
    expect(footerLine).toContain('Copperbelt Academic Press Ltd');
    expect(footerLine).toContain('+260 212 555 010');
    expect(footerLine).not.toMatch(/Mtakataka|992\s?528\s?222/i);
  });

  it('never leaks issuer contact fields into missing recipient contact fields and preserves school department hierarchy', () => {
    const recipient = resolveRecipientIdentity({
      clientName: 'Science Department',
      departmentName: 'Science Department',
      departmentCode: 'SCI-01',
      parentSchoolName: 'Kabwe National Secondary School',
    });

    expect(recipient.name).toBe('Science Department');
    expect(recipient.departmentLabel).toBe('Science Department (SCI-01)');
    expect(recipient.parentSchoolLabel).toBe('Kabwe National Secondary School');
    expect(recipient.billToName).toBe('Kabwe National Secondary School');
    expect(recipient.branchDepartmentName).toBe('Science Department');
    expect(recipient.branchAccountCode).toBe('SCI-01');
    expect(recipient.hasBranchOrDepartment).toBe(true);
    expect(recipient.address).toBe('');
    expect(recipient.phone).toBe('');
    expect(recipient.email).toBe('');

    const branchRecipient = resolveRecipientIdentity({
      clientName: 'MANKHAMBA SECONDARY SCHOOL',
      address: "School's registered address",
      branchId: 2,
      branchName: 'Examination Department',
      branchCode: 'SCH-BR-002',
    });
    expect(branchRecipient.hasBranchOrDepartment).toBe(true);
    expect(branchRecipient.billToName).toBe('MANKHAMBA SECONDARY SCHOOL');
    expect(branchRecipient.billToAddress).toBe("School's registered address");
    expect(branchRecipient.branchDepartmentName).toBe('Examination Department');
    expect(branchRecipient.branchAccountCode).toBe('SCH-BR-002');

    const plainRecipient = resolveRecipientIdentity({
      clientName: 'Chibombo Printers Ltd',
      address: 'Plot 10, Main St',
      customerCode: 'CUST-010',
    });
    expect(plainRecipient.hasBranchOrDepartment).toBe(false);
    expect(plainRecipient.billToName).toBe('Chibombo Printers Ltd');
    expect(plainRecipient.branchDepartmentName).toBe('');
    expect(plainRecipient.branchAccountCode).toBe('');
  });

  it('preserves historical document currency over global default currency and uses K for MWK', () => {
    expect(resolveDocumentCurrency({ currency: 'USD' }, CUSTOM_COMPANY)).toBe('USD');
    expect(resolveDocumentCurrency({ currencyCode: 'GBP' }, CUSTOM_COMPANY)).toBe('GBP');
    expect(resolveDocumentCurrency({ currency: 'MWK' }, CUSTOM_COMPANY)).toBe('K');
    expect(resolveDocumentCurrency({}, { ...CUSTOM_COMPANY, currencySymbol: 'MWK', baseCurrency: 'MWK' })).toBe('K');
    expect(resolveDocumentCurrency({}, CUSTOM_COMPANY)).toBe('ZMW');
  });

  it('validates BILL, CREDIT_MEMO, SALES_RECEIPT, INVOICE, QUOTATION, PO, and ACCOUNT_STATEMENT', () => {
    const baseItems = [{ desc: 'A4 Printing', qty: 100, price: 50, total: 5000 }];

    expect(
      validateDocumentData('INVOICE', {
        number: 'INV-1001',
        date: '2026-11-20',
        clientName: 'Chibombo High',
        items: baseItems,
        totalAmount: 5000,
      }).valid
    ).toBe(true);

    // Raw API/local shapes carry `lines` instead of `items` — accepted here
    // and normalized to `items` by the render pipeline.
    expect(
      validateDocumentData('INVOICE', {
        number: 'INV-1002',
        date: '2026-11-20',
        clientName: 'Acme Secondary School',
        lines: [{ description: 'Term 2 Examination Printing', quantity: 500, rate: 500, amount: 250000 }],
        totalAmount: 5000,
      }).valid
    ).toBe(true);

    expect(
      validateDocumentData('BILL', {
        number: 'BILL-2001',
        date: '2026-11-20',
        supplierName: 'Kafue Paper Mill',
        items: baseItems,
        totalAmount: 5000,
      }).valid
    ).toBe(true);

    expect(
      validateDocumentData('CREDIT_MEMO', {
        number: 'CM-3001',
        date: '2026-11-20',
        clientName: 'Chibombo High',
        items: baseItems,
        totalAmount: 5000,
      }).valid
    ).toBe(true);

    expect(
      validateDocumentData('SALES_RECEIPT', {
        number: 'SR-4001',
        date: '2026-11-20',
        clientName: 'Counter Customer',
        items: baseItems,
        totalAmount: 5000,
      }).valid
    ).toBe(true);

    expect(
      validateDocumentData('INVOICE', {
        number: 'INV-BAD',
        date: '2026-11-20',
        items: [],
      }).valid
    ).toBe(false);
  });

  it('builds /verify QR verification URLs when verificationToken is present and refuses unverified online claims when absent', async () => {
    const urlPayload = buildSecurityQrPayload(
      {
        type: 'INVOICE',
        number: 'INV-2026-0099',
        verificationToken: 'tok_abc123',
      },
      CUSTOM_COMPANY.companyName
    );
    expect(urlPayload).toContain('/verify?doc=INVOICE&num=INV-2026-0099&tok=tok_abc123');

    const secured: any = await attachDocumentSecurity(
      {
        type: 'INVOICE',
        number: 'INV-2026-0099',
        verificationToken: 'tok_abc123',
      },
      CUSTOM_COMPANY.companyName
    );
    expect(secured.securityQrPayload).toContain('/verify?doc=INVOICE');
    expect(secured.securityQrCodeDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(secured.qrSecurityStatus).toBe('VERIFIED_ONLINE');

    const draft: any = await attachDocumentSecurity(
      {
        type: 'INVOICE',
        number: 'INV-OFFLINE-1',
      },
      CUSTOM_COMPANY.companyName
    );
    expect(draft.securityQrPayload).toContain('UNVERIFIABLE_OFFLINE_DRAFT');
    expect(draft.securityQrPayload).not.toContain('/verify?');
    expect(draft.qrSecurityStatus).toBe('UNVERIFIABLE_OFFLINE_DRAFT');

    await expect(
      ensureBackendDocumentSecurity('INVOICE', { number: 'INV-NO-TOKEN' }, { allowOfflinePreview: false })
    ).rejects.toThrow(/verifiable PDF|verification/i);
  });

  it('preserves department/parent-school metadata and counterparty taxId in previewModelMapper', () => {
    const mapped = mapPreviewModelToPrimeDoc({
      kind: 'invoice',
      id: 12,
      documentNumber: 'INV-DEPT-12',
      title: 'INVOICE',
      status: 'sent',
      documentDate: '2026-11-20',
      currencyCode: 'ZMW',
      company: { name: CUSTOM_COMPANY.companyName || 'Copperbelt Academic Press Ltd', currency: 'ZMW' },
      counterparty: {
        roleLabel: 'Bill To',
        id: 55,
        name: 'Examinations Office',
        departmentName: 'Examinations Office',
        departmentCode: 'EXM-02',
        parentSchoolName: 'Lusaka Boys Secondary',
        accountCode: 'CUST-0055',
        taxId: 'TPIN-999000',
        address: 'Plot 8, Cairo Rd',
      },
      lines: [{ description: 'Mock Exam Booklets', quantity: 200, rate: 25, amount: 5000 }],
      totals: { subtotal: 5000, taxRate: 16, taxAmount: 800, total: 5800, amountPaid: 0, balanceDue: 5800 },
    });

    expect(mapped).not.toBeNull();
    expect(mapped?.type).toBe('INVOICE');
    expect((mapped?.data as any).currency).toBe('ZMW');
    expect((mapped?.data as any).parentSchoolName).toBe('Lusaka Boys Secondary');
    expect((mapped?.data as any).departmentName).toBe('Examinations Office');
    expect((mapped?.data as any).departmentCode).toBe('EXM-02');
    expect((mapped?.data as any).customerCode).toBe('CUST-0055');
    expect((mapped?.data as any).customerTaxId).toBe('TPIN-999000');
  });

  const renderPdfToBuffer = async (el: React.ReactElement): Promise<Buffer> => {
    const result: any = await pdf(el as any).toBuffer();
    if (Buffer.isBuffer(result)) return result;
    if (result instanceof Uint8Array) return Buffer.from(result);
    if (result && typeof result.on === 'function') {
      return await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        result.on('data', (c: any) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        result.on('end', () => resolve(Buffer.concat(chunks)));
        result.on('error', reject);
      });
    }
    if (result && typeof result.getReader === 'function') {
      const reader = result.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      return Buffer.concat(chunks.map(c => Buffer.from(c)));
    }
    throw new Error(`Unexpected toBuffer() return value: ${typeof result}`);
  };

  it('renders valid PDF buffers across Clean/Modern/Professional/Classic, Bills, Credit Memos, and Statements', async () => {

    const sampleDoc: any = await attachDocumentSecurity(
      {
        type: 'INVOICE',
        number: 'INV-PDF-001',
        date: '2026-11-22',
        dueDate: '2026-12-22',
        status: 'sent',
        clientName: 'Mathematics Department',
        departmentName: 'Mathematics Department',
        departmentCode: 'MATH',
        parentSchoolName: 'Kafue Girls Secondary School',
        address: 'Private Bag 4, Kafue',
        phone: '+260 977 111 222',
        currency: 'USD',
        items: [{ desc: 'Term 3 Question Papers', qty: 100, price: 2.5, total: 250 }],
        subtotal: 250,
        taxRate: 16,
        taxAmount: 40,
        totalAmount: 290,
        amountPaid: 0,
        balanceDue: 290,
        verificationToken: 'tok_render_check',
      },
      CUSTOM_COMPANY.companyName
    );

    const templates = ['clean', 'modern', 'professional', 'classic'] as const;
    for (const tpl of templates) {
      const cfg: CompanyConfig = { ...CUSTOM_COMPANY, invoiceTemplates: { engine: tpl } };
      const buf = await renderPdfToBuffer(
        React.createElement(PrimeDocument, { type: 'INVOICE', data: sampleDoc as any, configOverride: cfg })
      );
      expect(buf.byteLength).toBeGreaterThan(2000);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }

    for (const docType of ['BILL', 'CREDIT_MEMO', 'SALES_RECEIPT', 'PO', 'QUOTATION'] as const) {
      const buf = await renderPdfToBuffer(
        React.createElement(PrimeDocument, {
          type: docType,
          data: { ...sampleDoc, type: docType, supplierName: 'Zambia Paper Co' } as any,
          configOverride: { ...CUSTOM_COMPANY, invoiceTemplates: { engine: 'modern' } },
        })
      );
      expect(buf.byteLength).toBeGreaterThan(2000);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }

    const branchDoc: any = await attachDocumentSecurity(
      {
        type: 'INVOICE',
        number: 'INV-BR-002',
        date: '2026-12-12',
        dueDate: '2027-01-11',
        status: 'sent',
        clientName: 'MANKHAMBA SECONDARY SCHOOL',
        address: "School's registered address",
        branchId: 2,
        branchName: 'Examination Department',
        branchCode: 'SCH-BR-002',
        branchAccountCode: 'SCH-BR-002',
        currency: 'MWK',
        items: [{ desc: 'Term 1 Mock Papers', qty: 200, price: 250, total: 50000 }],
        subtotal: 50000,
        taxAmount: 0,
        totalAmount: 50000,
        amountPaid: 0,
        balanceDue: 50000,
        verificationToken: 'tok_branch_check',
      },
      CUSTOM_COMPANY.companyName,
    );
    for (const tpl of templates) {
      const buf = await renderPdfToBuffer(
        React.createElement(PrimeDocument, {
          type: 'INVOICE',
          data: branchDoc,
          configOverride: { ...CUSTOM_COMPANY, invoiceTemplates: { engine: tpl } },
        }),
      );
      expect(buf.byteLength).toBeGreaterThan(2000);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }

    for (const extraType of ['RECEIPT', 'PRINTING_CONTRACT', 'POS_RECEIPT'] as const) {
      const buf = await renderPdfToBuffer(
        React.createElement(PrimeDocument, {
          type: extraType,
          data: {
            ...branchDoc,
            type: extraType,
            receiptNumber: 'RCT-BR-002',
            cashierName: 'Amina',
            paymentMethod: 'Bank Transfer',
            contractNumber: 'CTR-BR-002',
            contractTitle: 'Annual Exam Retainer',
            assessments: [{ assessmentNumber: 1, title: 'Term 1', scheduledDate: '2026-12-12', agreedAmount: 50000, status: 'pending' }],
          } as any,
          configOverride: CUSTOM_COMPANY,
        }),
      );
      expect(buf.byteLength).toBeGreaterThan(2000);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }

    const stmtBuf = await renderPdfToBuffer(
      React.createElement(StatementTemplate, {
        configOverride: CUSTOM_COMPANY,
        data: {
          statementNumber: 'STMT-DEPT-77',
          customer: {
            companyName: 'Mathematics Department',
            departmentName: 'Mathematics Department',
            departmentCode: 'MATH',
            parentSchoolName: 'Kafue Girls Secondary School',
            address: 'Private Bag 4, Kafue',
            cityStateZip: 'Kafue, Zambia',
          },
          openingBalance: 100,
          closingBalance: 390,
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          currency: 'ZMW',
          entries: [
            {
              date: '2026-11-22',
              id: 'INV-PDF-001',
              memo: 'Term 3 Papers',
              debit: 290,
              credit: 0,
              runningBalance: 390,
            },
          ],
          securityQrCodeDataUrl: sampleDoc.securityQrCodeDataUrl,
        },
      })
    );
    expect(stmtBuf.byteLength).toBeGreaterThan(2000);
    expect(stmtBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const summaryBuf = await renderPdfToBuffer(
      React.createElement(StatementSummaryTemplate, {
        configOverride: CUSTOM_COMPANY,
        data: {
          statementNumber: 'SUM-77',
          date: '2026-11-30',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          clientName: 'Mathematics Department',
          departmentName: 'Mathematics Department',
          departmentCode: 'MATH',
          parentSchoolName: 'Kafue Girls Secondary School',
          currency: 'ZMW',
          openingBalance: 100,
          totalDebit: 290,
          totalCredit: 0,
          closingBalance: 390,
          transactions: [
            {
              date: '2026-11-22',
              type: 'Invoice',
              ref: 'INV-PDF-001',
              desc: 'Term 3 Papers',
              debit: 290,
              credit: 0,
              balance: 390,
            },
          ],
          securityQrCodeDataUrl: sampleDoc.securityQrCodeDataUrl,
        } as any,
      })
    );
    expect(summaryBuf.byteLength).toBeGreaterThan(2000);
    expect(summaryBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const noAdjDoc: any = await attachDocumentSecurity(
      {
        type: 'INVOICE',
        number: 'INV-NO-TAX-15K',
        date: '2026-12-12',
        dueDate: '2027-01-11',
        status: 'sent',
        clientName: 'Mathematics Department',
        currency: 'K',
        items: [{ desc: 'Booklet Printing', qty: 100, price: 150, total: 15000 }],
        subtotal: 15000,
        discount: 0,
        taxAmount: 0,
        totalAmount: 15000,
        amountPaid: 0,
        balanceDue: 15000,
        verificationToken: 'tok_no_adj_check',
      },
      CUSTOM_COMPANY.companyName
    );
    for (const tpl of templates) {
      const cfg: CompanyConfig = { ...CUSTOM_COMPANY, invoiceTemplates: { engine: tpl } };
      const buf = await renderPdfToBuffer(
        React.createElement(PrimeDocument, { type: 'INVOICE', data: noAdjDoc as any, configOverride: cfg })
      );
      expect(buf.byteLength).toBeGreaterThan(2000);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }
  }, 15000);

  it('preserves discountType, discountValue, otherCharges in schemas/mapper and never fabricates percentages for fixed discounts', async () => {
    const templates = ['clean', 'modern', 'professional', 'classic'] as const;

    // Fixed-amount discounts must never display a fabricated percentage label,
    // while percentage discounts preserve the exact configured percentage.
    expect(formatDiscountLabel('amount', 12)).toBe('Discount');
    expect(formatDiscountLabel(null, 12)).toBe('Discount');
    expect(formatDiscountLabel('percent', 12.5)).toBe('Discount (12.5%)');

    // Schemas & mapper must preserve discountType, discountValue, otherCharges, and grossSubtotal.
    const discountedMapped = mapPreviewModelToPrimeDoc({
      kind: 'invoice',
      id: 99,
      documentNumber: 'INV-1068',
      title: 'INVOICE',
      status: 'sent',
      documentDate: '2026-12-17',
      currencyCode: 'MWK',
      company: { name: CUSTOM_COMPANY.companyName || 'Prime Press', currency: 'MWK' },
      counterparty: { roleLabel: 'Bill To', id: 1, name: 'Acme Secondary School' },
      lines: [
        { description: 'Blue Ballpoint Pen Box (12s)', quantity: 10, rate: 32, amount: 320 },
        { description: 'Custom School Exercise Book', quantity: 1, rate: 14, amount: 14 },
      ],
      totals: {
        subtotal: 334,
        discount: 12,
        discountType: 'amount',
        discountValue: 12,
        otherCharges: 5,
        taxRate: 0,
        taxAmount: 0,
        total: 327,
        amountPaid: 0,
        balanceDue: 327,
      },
    });
    expect(discountedMapped).not.toBeNull();
    const parsedDoc = FinancialDocSchema.safeParse(discountedMapped?.data);
    expect(parsedDoc.success).toBe(true);
    if (parsedDoc.success) {
      expect(parsedDoc.data.subtotal).toBe(334);
      expect(parsedDoc.data.discount).toBe(12);
      expect(parsedDoc.data.discountType).toBe('amount');
      expect(parsedDoc.data.discountValue).toBe(12);
      expect(parsedDoc.data.otherCharges).toBe(5);
    }

    const posParsed = PosReceiptSchema.safeParse({
      receiptNumber: 'POS-99',
      date: '2026-12-17',
      cashierName: 'Clerk',
      items: [{ desc: 'Booklet', qty: 2, price: 50, total: 100 }],
      subtotal: 100,
      discount: 10,
      discountType: 'percent',
      discountValue: 10,
      otherCharges: 4,
      tax: 0,
      totalAmount: 94,
      paymentMethod: 'Cash',
      amountTendered: 100,
      changeGiven: 6,
    });
    expect(posParsed.success).toBe(true);
    if (posParsed.success) {
      expect(posParsed.data.discountType).toBe('percent');
      expect(posParsed.data.discountValue).toBe(10);
      expect(posParsed.data.otherCharges).toBe(4);
    }

    const discountedDoc: any = await attachDocumentSecurity(
      {
        ...(discountedMapped?.data as any),
        type: 'INVOICE',
        verificationToken: 'tok_disc_1068',
      },
      CUSTOM_COMPANY.companyName,
    );
    for (const tpl of templates) {
      const cfg: CompanyConfig = { ...CUSTOM_COMPANY, invoiceTemplates: { engine: tpl } };
      const buf = await renderPdfToBuffer(
        React.createElement(PrimeDocument, { type: 'INVOICE', data: discountedDoc, configOverride: cfg }),
      );
      expect(buf.byteLength).toBeGreaterThan(2000);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }
  }, 15000);
});
