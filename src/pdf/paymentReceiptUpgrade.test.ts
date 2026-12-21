import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToBuffer } from '@react-pdf/renderer';
import type { DocumentPreviewModel } from '../types/documents';
import { mapPreviewModelToPrimeDoc } from './previewModelMapper';
import { validateDocumentData } from './documentValidation';
import { ReceiptSchema } from './schemas';
import { PrimeDocument } from './PrimeDocument';
import { resolveReceiptPaymentBadge } from './stubs/services/receiptCalculationService';
import type { CompanyConfig } from './stubs/types';

const companyConfig: CompanyConfig = {
  companyName: 'Prime Printing',
  legalName: 'Prime Educational Press Ltd',
  address: 'Area 4, Lilongwe, Malawi',
  phone: '+265 999 000 111',
  email: 'accounts@primeprinting.mw',
  currencySymbol: 'K',
  showCompanyLogo: false,
} as CompanyConfig;

const makeModel = (overrides: Partial<DocumentPreviewModel> = {}): DocumentPreviewModel => ({
  kind: 'payment_receipt',
  id: 102,
  backendId: 102,
  title: 'PAYMENT RECEIPT',
  documentNumber: 'PMT-1002',
  status: 'posted',
  documentDate: '2026-12-20',
  terms: 'Cash',
  currencyCode: 'MWK',
  company: {
    name: 'Prime Printing',
    legalName: 'Prime Educational Press Ltd',
    address: 'Area 4, Lilongwe, Malawi',
    phone: '+265 999 000 111',
    email: 'accounts@primeprinting.mw',
    currency: 'K',
  },
  counterparty: {
    roleLabel: 'Received From',
    id: 55,
    name: 'Lilongwe Girls Secondary School',
    accountCode: 'CUST-0055',
    phone: '+265 888 123 456',
    email: 'bursar@lgss.edu.mw',
    address: 'Private Bag 12, Lilongwe',
  },
  lines: [
    {
      description: 'Payment applied to Invoice INV-1002 (dated 2026-12-18)',
      quantity: 1,
      rate: 46,
      amount: 46,
    },
  ],
  totals: {
    subtotal: 46,
    taxAmount: 0,
    total: 46,
    amountPaid: 46,
    amountApplied: 46,
    unallocatedAmount: 0,
    invoiceTotal: 46,
    balanceDue: 0,
  },
  appliedInvoices: ['INV-1002'],
  paymentMeta: {
    paymentMethod: 'Cash',
    referenceNumber: 'RCPT-CASH-1002',
    account: '1010 · Cash on Hand',
    paymentStatus: 'PAID',
    isVoided: false,
    amountReceived: 46,
    amountApplied: 46,
    unallocatedAmount: 0,
    invoiceTotal: 46,
    invoiceBalanceDue: 0,
    allocations: [
      {
        invoiceId: 1002,
        invoiceNumber: 'INV-1002',
        invoiceDate: '2026-12-18',
        invoiceStatus: 'paid',
        description: 'Payment applied to Invoice INV-1002 (dated 2026-12-18)',
        invoiceTotal: 46,
        invoiceAmountPaid: 46,
        invoiceBalanceDue: 0,
        allocatedAmount: 46,
      },
    ],
  },
  notes: 'Thank you for prompt settlement.',
  ...overrides,
});

async function renderReceiptPdf(model: DocumentPreviewModel, colorMode: 'brand' | 'mono' = 'brand') {
  const mapped = mapPreviewModelToPrimeDoc(model);
  expect(mapped?.type).toBe('RECEIPT');
  expect(validateDocumentData('RECEIPT', mapped?.data)).toEqual({ valid: true });
  const parsed = ReceiptSchema.safeParse(mapped?.data);
  expect(parsed.success).toBe(true);
  const el = React.createElement(PrimeDocument, {
    type: 'RECEIPT',
    data: mapped!.data,
    configOverride: companyConfig,
    colorMode,
  });
  const buf = await renderToBuffer(el as any);
  expect(buf.length).toBeGreaterThan(2000);
  expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  return { mapped: mapped!, buf };
}

describe('Premium Payment Receipt upgrade & K 0.00 fix', () => {
  it('maps authoritative invoiceTotal (46.00) instead of K 0.00 for a single full payment', async () => {
    const { mapped } = await renderReceiptPdf(makeModel());
    const data = mapped.data as any;
    expect(data.amountReceived).toBe(46);
    expect(data.amountApplied).toBe(46);
    expect(data.unallocatedAmount).toBe(0);
    expect(data.invoiceTotal).toBe(46);
    expect(data.balanceDue).toBe(0);
    expect(data.paymentStatus).toBe('PAID');
    expect(data.referenceNumber).toBe('RCPT-CASH-1002');
    expect(data.account).toBe('1010 · Cash on Hand');
    expect(data.allocations).toHaveLength(1);
    expect(data.allocations[0].invoiceTotal).toBe(46);
  });

  it('handles partial payment without confusing invoice total with receipt amount', async () => {
    const model = makeModel({
      totals: {
        subtotal: 400,
        taxAmount: 0,
        total: 400,
        amountPaid: 400,
        amountApplied: 400,
        unallocatedAmount: 0,
        invoiceTotal: 1000,
        balanceDue: 600,
      },
      paymentMeta: {
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'FT-2026-8812',
        account: '1020 · NBS Bank Main',
        paymentStatus: 'PARTIALLY PAID',
        isVoided: false,
        amountReceived: 400,
        amountApplied: 400,
        unallocatedAmount: 0,
        invoiceTotal: 1000,
        invoiceBalanceDue: 600,
        allocations: [
          {
            invoiceId: 2001,
            invoiceNumber: 'INV-2001',
            invoiceDate: '2026-12-01',
            invoiceStatus: 'partial',
            invoiceTotal: 1000,
            invoiceAmountPaid: 400,
            invoiceBalanceDue: 600,
            allocatedAmount: 400,
          },
        ],
      },
    });
    const { mapped } = await renderReceiptPdf(model);
    const data = mapped.data as any;
    expect(data.amountReceived).toBe(400);
    expect(data.invoiceTotal).toBe(1000);
    expect(data.balanceDue).toBe(600);
    expect(data.paymentStatus).toBe('PARTIALLY PAID');
  });

  it('supports multi-invoice allocation with exact decimal math (no float drift)', async () => {
    const model = makeModel({
      documentNumber: 'PMT-MULTI-1',
      currencyCode: 'USD',
      totals: {
        subtotal: 0.3,
        taxAmount: 0,
        total: 0.3,
        amountPaid: 0.3,
        amountApplied: 0.3,
        unallocatedAmount: 0,
        invoiceTotal: 1.3,
        balanceDue: 1.0,
      },
      appliedInvoices: ['INV-A', 'INV-B'],
      paymentMeta: {
        paymentMethod: 'Mobile Money',
        referenceNumber: 'AIRTEL-99102',
        account: '1030 · Airtel Money',
        paymentStatus: 'PARTIALLY PAID',
        isVoided: false,
        amountReceived: 0.3,
        amountApplied: 0.3,
        unallocatedAmount: 0,
        invoiceTotal: 1.3,
        invoiceBalanceDue: 1.0,
        allocations: [
          {
            invoiceId: 1,
            invoiceNumber: 'INV-A',
            invoiceDate: '2026-11-10',
            invoiceTotal: 0.1,
            invoiceAmountPaid: 0.1,
            invoiceBalanceDue: 0,
            allocatedAmount: 0.1,
          },
          {
            invoiceId: 2,
            invoiceNumber: 'INV-B',
            invoiceDate: '2026-11-25',
            invoiceTotal: 1.2,
            invoiceAmountPaid: 0.2,
            invoiceBalanceDue: 1.0,
            allocatedAmount: 0.2,
          },
        ],
      },
    });
    const { mapped } = await renderReceiptPdf(model);
    const data = mapped.data as any;
    expect(data.amountApplied).toBe(0.3);
    expect(data.unallocatedAmount).toBe(0);
    expect(data.allocations).toHaveLength(2);
  });

  it('handles unallocated advance payments without fabricating K 0.00 invoice totals', async () => {
    const model = makeModel({
      documentNumber: 'PMT-ADV-1',
      appliedInvoices: [],
      lines: [
        {
          description: 'Customer Payment (Bank Transfer) deposited to 1020 · Main Bank',
          quantity: 1,
          rate: 250000,
          amount: 250000,
        },
      ],
      totals: {
        subtotal: 250000,
        taxAmount: 0,
        total: 250000,
        amountPaid: 250000,
        amountApplied: 0,
        unallocatedAmount: 250000,
        invoiceTotal: undefined,
        balanceDue: 0,
      },
      paymentMeta: {
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'ADV-2026-01',
        account: '1020 · Main Bank',
        paymentStatus: 'UNALLOCATED',
        isVoided: false,
        amountReceived: 250000,
        amountApplied: 0,
        unallocatedAmount: 250000,
        invoiceTotal: undefined,
        invoiceBalanceDue: undefined,
        allocations: [],
      },
    });
    const { mapped } = await renderReceiptPdf(model);
    const data = mapped.data as any;
    expect(data.invoiceTotal).toBeUndefined();
    expect(data.amountApplied).toBe(0);
    expect(data.unallocatedAmount).toBe(250000);
    expect(resolveReceiptPaymentBadge({ paymentStatus: data.paymentStatus })).toEqual({
      label: 'UNALLOCATED',
      tone: '#f59e0b',
    });
  });

  it('handles overpayment with unallocated credit remainder', async () => {
    const model = makeModel({
      totals: {
        subtotal: 500,
        taxAmount: 0,
        total: 500,
        amountPaid: 400,
        amountApplied: 400,
        unallocatedAmount: 100,
        invoiceTotal: 400,
        balanceDue: 0,
      },
      paymentMeta: {
        paymentMethod: 'Cash',
        paymentStatus: 'OVERPAID',
        isVoided: false,
        amountReceived: 500,
        amountApplied: 400,
        unallocatedAmount: 100,
        invoiceTotal: 400,
        invoiceBalanceDue: 0,
        allocations: [
          {
            invoiceId: 10,
            invoiceNumber: 'INV-10',
            invoiceDate: '2026-12-10',
            invoiceTotal: 400,
            invoiceAmountPaid: 400,
            invoiceBalanceDue: 0,
            allocatedAmount: 400,
          },
        ],
      },
    });
    const { mapped } = await renderReceiptPdf(model);
    const data = mapped.data as any;
    expect(data.amountReceived).toBe(500);
    expect(data.amountApplied).toBe(400);
    expect(data.unallocatedAmount).toBe(100);
    expect(data.overpaymentAmount).toBe(100);
  });

  it('omits fabricated invoiceTotal for legacy payloads without paymentMeta', async () => {
    const model = makeModel({
      terms: 'Mobile Money · Ref: TNM-77412',
      paymentMeta: undefined,
      totals: { subtotal: 46, taxAmount: 0, total: 46, amountPaid: 46, balanceDue: 0 },
    });
    const { mapped } = await renderReceiptPdf(model);
    const data = mapped.data as any;
    expect(data.invoiceTotal).toBeUndefined();
    expect(data.amountApplied).toBe(46);
    expect(data.paymentMethod).toBe('Mobile Money');
    expect(data.referenceNumber).toBe('TNM-77412');
  });

  it('renders cleanly with long names, large amounts, ZMW currency, voided status, and monochrome print mode', async () => {
    const model = makeModel({
      documentNumber: 'PMT-VOID-999999',
      status: 'voided',
      currencyCode: 'ZMW',
      counterparty: {
        roleLabel: 'Received From',
        id: 77,
        name: 'St. Francis Xavier National Christian Demonstration Secondary School and Examination Centre',
        phone: '+260 977 123 456',
      },
      appliedInvoices: ['INV-LONG-SERIES-2026-00012345'],
      paymentMeta: {
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'SWIFT-REF-20261220-00991122',
        paymentStatus: 'VOIDED',
        isVoided: true,
        amountReceived: 12450890.75,
        amountApplied: 12450890.75,
        unallocatedAmount: 0,
        invoiceTotal: 12450890.75,
        invoiceBalanceDue: 12450890.75,
        allocations: [
          {
            invoiceId: 99,
            invoiceNumber: 'INV-LONG-SERIES-2026-00012345',
            invoiceDate: '2026-12-19',
            invoiceTotal: 12450890.75,
            invoiceAmountPaid: 0,
            invoiceBalanceDue: 12450890.75,
            allocatedAmount: 12450890.75,
          },
        ],
      },
      verificationToken: 'verif-token-abc-123',
      documentHash: 'deadbeef0123456789abcdefdeadbeef0123456789abcdefdeadbeef01234567',
      sealedAt: '2026-12-20T09:15:00Z',
    } as any);
    const { mapped } = await renderReceiptPdf(model, 'mono');
    const data = mapped.data as any;
    expect(data.status).toBe('voided');
    expect(data.paymentStatus).toBe('VOIDED');
    expect(data.verificationToken).toBe('verif-token-abc-123');
    expect(data.documentHash).toContain('deadbeef');
    expect(data.backendId).toBe(102);
  });

  it('matches the reference PDF layout with requested label, date, darker red balance, and shortened footer fixes', async () => {
    const mapped = mapPreviewModelToPrimeDoc(
      makeModel({
        documentDate: '2026-12-09',
        totals: {
          subtotal: 300000,
          taxAmount: 0,
          total: 300000,
          amountPaid: 300000,
          amountApplied: 300000,
          unallocatedAmount: 0,
          invoiceTotal: 540500,
          balanceDue: 240500,
        },
        paymentMeta: {
          paymentMethod: 'Cash',
          paymentStatus: 'PARTIALLY PAID',
          isVoided: false,
          amountReceived: 300000,
          amountApplied: 300000,
          unallocatedAmount: 0,
          invoiceTotal: 540500,
          invoiceBalanceDue: 240500,
          allocations: [
            {
              invoiceId: 128,
              invoiceNumber: 'INV-P726/128',
              invoiceTotal: 540500,
              invoiceAmountPaid: 300000,
              invoiceBalanceDue: 240500,
              allocatedAmount: 300000,
            },
          ],
        },
        verificationToken: 'verif-token-prominent',
        documentHash: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        securityQrPayload: 'https://prime.example/verify?t=verif-token-prominent',
        sealedAt: '2026-12-09T09:15:00Z',
      } as any)
    );
    const tree = JSON.stringify(
      (PrimeDocument as any)({
        type: 'RECEIPT',
        data: mapped!.data,
        configOverride: {
          ...companyConfig,
          logo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          invoiceTemplates: {
            engine: 'clean',
            showCompanyLogo: true,
            logoWidth: 160,
            companyNameFontSize: 22,
            bodyFontSize: 14,
          },
        },
      })
    );
    expect(tree).toContain('Payment Receipt');
    expect(tree).toContain('09 Dec 2026');
    expect(tree).toContain('Payment Details');
    expect(tree).not.toContain('Payment Details Table');
    expect(tree).toContain('Invoice Total');
    expect(tree).not.toContain('Line Total');
    expect(tree).toContain('Amount Paid');
    expect(tree).toContain('Amount Received');
    expect(tree).toContain('Outstanding Balance');
    expect(tree).toContain('#b91c1c');
    expect(tree).toContain('Payment Acknowledgement');
    expect(tree).not.toContain('Notes Section');
    expect(tree).toContain('Outstanding invoice balance is');
    expect(tree).not.toContain('Your account balance');
    expect(tree).toContain('Thank you for choosing');
    expect(tree).toContain('PAYMENT RECEIVED');
    // Exact configured logoWidth and companyNameFontSize
    expect(tree).toContain('"width":160');
    expect(tree).toContain('"fontSize":22');
    // Scaled body font size above old 10pt cap (10.5 * 14/12 = 12.3)
    expect(tree).toContain('"fontSize":12.3');

    const { ReceiptVerificationFooter } = await import('./VerificationFooter');
    const footerTree = JSON.stringify(
      (ReceiptVerificationFooter as any)({
        companyName: 'Prime Printing Service',
        companyPhone: '+265 992 528 222',
        documentHash: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        qrPayload: 'https://prime.example/verify?t=verif-token-prominent',
        fontScale: 1,
      })
    );
    expect(footerTree).toContain('"width":76,"height":76');
    expect(footerTree).toContain('Digitally verified');
    expect(footerTree).not.toContain('generated');
  });

  it('omits the customer email, centers company details, and shows plain invoice descriptions', async () => {
    // Use the server's receiptMeta shape (with a legacy allocation description)
    // so the renderer-level prefix stripping is exercised.
    const mapped = mapPreviewModelToPrimeDoc(
      makeModel({
        lines: [
          { description: 'Invoice INV-1002 (dated 2026-12-18)', quantity: 1, rate: 46, amount: 46 },
        ],
        receiptMeta: {
          paymentMethod: 'Cash',
          paymentReference: 'RCPT-CASH-1002',
          depositAccountName: '1010 · Cash on Hand',
          amountReceived: 46,
          amountApplied: 46,
          unallocatedAmount: 0,
          invoiceTotal: 46,
          remainingBalance: 0,
          allocations: [
            {
              invoiceNumber: 'INV-1002',
              invoiceDate: '2026-12-18',
              description: 'Payment applied to Invoice INV-1002 (dated 2026-12-18)',
              invoiceTotal: 46,
              allocatedAmount: 46,
              invoiceBalanceDue: 0,
              invoiceStatus: 'paid',
            },
          ],
        } as any,
      })
    );
    const treeEl = (PrimeDocument as any)({
      type: 'RECEIPT',
      data: mapped!.data,
      configOverride: {
        ...companyConfig,
        logo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        invoiceTemplates: {
          engine: 'clean',
          showCompanyLogo: true,
          logoWidth: 160,
          companyNameFontSize: 22,
          bodyFontSize: 14,
        },
      },
    });
    // Collect only rendered text nodes (the raw tree JSON also embeds data props).
    const texts: string[] = [];
    const centeredTexts: string[] = [];
    const walk = (node: any): void => {
      if (typeof node === 'string') { texts.push(node); return; }
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node?.props?.children !== undefined) {
        walk(node.props.children);
        if (node.props.style?.textAlign === 'center') {
          const own = (Array.isArray(node.props.children) ? node.props.children : [node.props.children])
            .filter((c: any) => typeof c === 'string')
            .join('');
          if (own) centeredTexts.push(own);
        }
      }
    };
    walk(treeEl);
    const rendered = texts.join(' ');
    // Allocation rows read "Invoice INV-1002 (dated ...)", never the old prefix.
    expect(texts).toContain('Invoice INV-1002 (dated 2026-12-18)');
    expect(rendered).not.toContain('Payment applied to');
    // Customer email (bursar@lgss.edu.mw in the fixture) is not printed,
    // while the company's own contact email still appears in the header.
    expect(rendered).not.toContain('bursar@lgss.edu.mw');
    expect(rendered).toContain('accounts@primeprinting.mw');
    // Company details (name/address/contacts) are center-aligned texts.
    expect(centeredTexts.length).toBeGreaterThan(0);
    expect(centeredTexts.join(' ')).toMatch(/Prime/);
  });

  it('applies Settings > PDF Templates logoWidth consistently across all document renderers', async () => {
    const { StatementTemplate } = await import('./StatementTemplate');
    const { StatementSummaryTemplate } = await import('./StatementSummaryTemplate');
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const customConfig: CompanyConfig = {
      ...companyConfig,
      logo: tinyPng,
      logoBase64: tinyPng,
      invoiceTemplates: {
        engine: 'clean',
        showCompanyLogo: true,
        logoWidth: 155,
        companyNameFontSize: 21,
        bodyFontSize: 13,
      },
    } as any;

    const receiptTree = JSON.stringify(
      (PrimeDocument as any)({
        type: 'RECEIPT',
        data: mapPreviewModelToPrimeDoc(makeModel())!.data,
        configOverride: customConfig,
      })
    );
    const contractTree = JSON.stringify(
      (PrimeDocument as any)({
        type: 'PRINTING_CONTRACT',
        data: {
          contractNumber: 'CTR-2026-0009',
          customerName: 'Test School',
          totalValue: 1000,
          items: [],
          clauses: [],
        },
        configOverride: customConfig,
      })
    );
    const completionTree = JSON.stringify(
      (PrimeDocument as any)({
        type: 'CONTRACT_COMPLETION_RECEIPT',
        data: {
          receiptNumber: 'CR-2026-0009-001',
          contractNumber: 'CTR-2026-0009',
          customerName: 'Test School',
          contractValue: 1000,
          currentAssessmentCharge: 500,
          item: { assessmentName: 'Term 1' },
        },
        configOverride: customConfig,
      })
    );
    const cleanInvoiceTree = JSON.stringify(
      (PrimeDocument as any)({
        type: 'INVOICE',
        data: {
          number: 'INV-2026-0009',
          customer: { businessName: 'Test School' },
          items: [{ desc: 'Printing', qty: 1, price: 100, total: 100 }],
          subtotal: 100,
          total: 100,
        },
        configOverride: customConfig,
      })
    );
    const stmtTree = JSON.stringify(
      (StatementTemplate as any)({
        data: {
          statementNumber: 'STMT-1',
          customer: { businessName: 'Test School' },
          openingBalance: 0,
          closingBalance: 0,
          entries: [],
          totalDebit: 0,
          totalCredit: 0,
        },
        configOverride: customConfig,
      })
    );
    const stmtSummaryTree = JSON.stringify(
      (StatementSummaryTemplate as any)({
        data: {
          statementNumber: 'STMT-SUM-1',
          customerName: 'Test School',
          openingBalance: 0,
          closingBalance: 0,
          transactions: [],
        },
        configOverride: customConfig,
      })
    );

    for (const [name, json] of [
      ['RECEIPT', receiptTree],
      ['PRINTING_CONTRACT', contractTree],
      ['CONTRACT_COMPLETION_RECEIPT', completionTree],
      ['INVOICE (clean)', cleanInvoiceTree],
      ['StatementTemplate', stmtTree],
      ['StatementSummaryTemplate', stmtSummaryTree],
    ] as const) {
      expect(json, `${name} should use configured logoWidth 155`).toContain('"width":155');
    }

    const noLogoConfig: CompanyConfig = {
      ...customConfig,
      logo: '',
      logoBase64: '',
      invoiceTemplates: { ...customConfig.invoiceTemplates, showCompanyLogo: false },
    } as any;
    const cleanNoLogoTree = JSON.stringify(
      (PrimeDocument as any)({
        type: 'INVOICE',
        data: {
          number: 'INV-2026-0009',
          customer: { businessName: 'Test School' },
          items: [{ desc: 'Printing', qty: 1, price: 100, total: 100 }],
          subtotal: 100,
          total: 100,
        },
        configOverride: noLogoConfig,
      })
    );
    const stmtSummaryNoLogoTree = JSON.stringify(
      (StatementSummaryTemplate as any)({
        data: {
          statementNumber: 'STMT-SUM-1',
          customerName: 'Test School',
          openingBalance: 0,
          closingBalance: 0,
          transactions: [],
        },
        configOverride: noLogoConfig,
      })
    );
    expect(cleanNoLogoTree).toContain('"fontSize":21');
    expect(stmtTree).toContain('"fontSize":21');
    expect(stmtSummaryNoLogoTree).toContain('"fontSize":21');
    expect(receiptTree).toContain('"fontSize":21');
  });
});
