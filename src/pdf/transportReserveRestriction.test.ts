// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import path from 'node:path';
import { pdf, Font } from '@react-pdf/renderer';
import { mapPreviewModelToPrimeDoc } from './previewModelMapper';
import { attachDocumentSecurity } from './documentSecurity';
import {
  stripTransportReserveFields,
  isTransportReserveFieldKey,
  calculateEstimatedTransportReserve,
} from '../shared/transportReserveSanitizer';
import type { CompanyConfig } from './stubs/types';
import type { DocumentPreviewModel, DocumentPreviewKind } from '../types/documents';

// Register local TTF for PrimeMono before dynamically importing PDF templates
Font.register({
  family: 'PrimeMono',
  fonts: [{ src: path.join(process.cwd(), 'public', 'fonts', 'JetBrainsMono-Regular.ttf') }],
});

let PrimeDocument!: typeof import('./PrimeDocument').PrimeDocument;
let StatementTemplate!: typeof import('./StatementTemplate').StatementTemplate;
let StatementSummaryTemplate!: typeof import('./StatementSummaryTemplate').StatementSummaryTemplate;
let prepareDocumentForPdf!: typeof import('./generatePrimeDocumentBlob').prepareDocumentForPdf;
let TransportReserveReportDoc!: typeof import('./transportReservePdf').TransportReserveReportDoc;

beforeAll(async () => {
  PrimeDocument = (await import('./PrimeDocument')).PrimeDocument;
  StatementTemplate = (await import('./StatementTemplate')).StatementTemplate;
  StatementSummaryTemplate = (await import('./StatementSummaryTemplate')).StatementSummaryTemplate;
  prepareDocumentForPdf = (await import('./generatePrimeDocumentBlob')).prepareDocumentForPdf;
  TransportReserveReportDoc = (await import('./transportReservePdf')).TransportReserveReportDoc;
});

const COMPANY_CFG: CompanyConfig = {
  companyName: 'Prime Printing Press Ltd',
  legalName: 'Prime Printing Press Limited',
  ein: 'TPIN-100998877',
  address: 'Plot 412, Independence Avenue',
  cityStateZip: 'Lilongwe, Malawi',
  phone: '+265 999 000 111',
  email: 'billing@primepress.example',
  currencySymbol: 'K',
  baseCurrency: 'MWK',
  invoiceTemplates: { engine: 'clean' },
};

const POISON_SENTINELS = [
  'transport reserve',
  'reserve contribution',
  'estimated contribution',
  'accumulated contribution',
  '7.25',
  '987.65',
  'trf-00999',
];

const buildPoisonFields = () => ({
  transportReserve: {
    ratePercent: 7.25,
    reservePercentage: 7.25,
    estimatedAmount: 987.65,
    description: 'Transport Reserve 7.25% Internal Allocation',
    txnReference: 'TRF-00999',
  },
  transportReserveEstimate: {
    reservePercentage: 7.25,
    estimatedContribution: 987.65,
    ratePercent: 7.25,
    label: 'Transport Reserve Estimated Contribution',
  },
  transportReserveSummary: {
    netAccumulatedContributions: 987.65,
    grossContributions: 987.65,
  },
  transportReserveContribution: 987.65,
  reservePercentage: 7.25,
  reserveContribution: 987.65,
  reserveAmount: 987.65,
  ratePercent: 7.25,
  estimatedContribution: 987.65,
});

function expandReactTree(node: unknown, depth = 0): unknown {
  if (depth > 40 || node == null || typeof node === 'boolean') return null;
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map((n) => expandReactTree(n, depth + 1));
  if (React.isValidElement(node)) {
    const props = (node.props || {}) as Record<string, any>;
    if (typeof node.type === 'function') {
      try {
        const comp = node.type as (p: any) => any;
        const rendered =
          comp.prototype && typeof comp.prototype.render === 'function'
            ? new (comp as any)(props).render()
            : comp(props);
        return expandReactTree(rendered, depth + 1);
      } catch {
        return expandReactTree(props.children, depth + 1);
      }
    }
    return {
      props: Object.fromEntries(
        Object.entries(props).filter(([k]) => k !== 'children')
      ),
      children: expandReactTree(props.children, depth + 1),
    };
  }
  return null;
}

function collectStringsFromTree(node: unknown, out: string[] = []): string[] {
  if (node == null) return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectStringsFromTree(item, out);
    return out;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (typeof v === 'string') out.push(v);
      else if (k === 'children' || k === 'props') collectStringsFromTree(v, out);
    }
  }
  return out;
}

function assertNoTransportReserveKeys(obj: unknown, pathPrefix = 'root'): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoTransportReserveKeys(item, `${pathPrefix}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    expect(isTransportReserveFieldKey(k), `Unexpected reserve key "${k}" at ${pathPrefix}.${k}`).toBe(false);
    assertNoTransportReserveKeys(v, `${pathPrefix}.${k}`);
  }
}

function assertTreeContainsNoReserveContent(el: React.ReactElement, label: string): void {
  const expanded = expandReactTree(el);
  const text = collectStringsFromTree(expanded).join(' ').toLowerCase();
  for (const sentinel of POISON_SENTINELS) {
    expect(
      text.includes(sentinel),
      `${label} leaked forbidden Transport Reserve token "${sentinel}"`
    ).toBe(false);
  }
}

async function renderPdfToBuffer(el: React.ReactElement): Promise<Buffer> {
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
    return Buffer.concat(chunks.map((c) => Buffer.from(c)));
  }
  throw new Error(`Unexpected toBuffer() return value: ${typeof result}`);
}

describe('Strict Transport Reserve PDF & Customer Document Restriction', () => {
  it('calculates HALF_EVEN estimated reserve contributions deterministically', () => {
    expect(calculateEstimatedTransportReserve(10000, 3)).toBe(300);
    expect(calculateEstimatedTransportReserve(100000, 7.25)).toBe(7250);
    expect(calculateEstimatedTransportReserve(0, 5)).toBe(0);
    expect(calculateEstimatedTransportReserve(5000, 0)).toBe(0);
  });

  it('recursively strips all Transport Reserve keys without mutating source objects', () => {
    const original: any = {
      id: 1,
      number: 'QT-100',
      subtotal: 13622.76,
      ...buildPoisonFields(),
      lines: [
        {
          description: 'Brochure Printing',
          quantity: 100,
          rate: 136.2276,
          amount: 13622.76,
          ...buildPoisonFields(),
        },
      ],
      nested: {
        transportReserveLedger: [{ txnReference: 'TRF-00999', amount: 987.65 }],
        safeValue: 'keep-me',
      },
    };

    const stripped = stripTransportReserveFields(original);
    assertNoTransportReserveKeys(stripped);
    expect(stripped.id).toBe(1);
    expect(stripped.subtotal).toBe(13622.76);
    expect(stripped.nested.safeValue).toBe('keep-me');
    // Non-mutating check
    expect(original.transportReserveEstimate).toBeDefined();
    expect(original.lines[0].reservePercentage).toBe(7.25);
  });

  it('strips poisoned reserve data across mapPreviewModelToPrimeDoc & prepareDocumentForPdf for all customer-facing kinds', async () => {
    const kinds: DocumentPreviewKind[] = [
      'quote',
      'estimate',
      'invoice',
      'exam_batch',
      'payment_receipt',
      'sales_receipt',
      'credit_memo',
      'delivery_note',
      'sales_order',
      'contract',
    ];

    for (const kind of kinds) {
      const poisonModel: DocumentPreviewModel & Record<string, any> = {
        kind,
        id: 501,
        backendId: 501,
        documentNumber: `DOC-${kind.toUpperCase()}-501`,
        title: kind.replace(/_/g, ' ').toUpperCase(),
        status: 'sent',
        documentDate: '2026-12-10',
        dueDate: '2027-01-10',
        currencyCode: 'MWK',
        company: { name: COMPANY_CFG.companyName!, currency: 'K' },
        counterparty: {
          roleLabel: kind === 'delivery_note' ? 'Deliver To' : 'Bill To',
          id: 9,
          name: 'Lilongwe Commercial Buyers',
          address: 'Plot 7, Capital City',
        },
        lines: [
          {
            description: 'Offset Printed Folders',
            quantity: 100,
            rate: 136.2276,
            amount: 13622.76,
            ...buildPoisonFields(),
          } as any,
        ],
        totals: {
          subtotal: 13622.76,
          taxRate: 16.5,
          taxAmount: 2247.76,
          total: 15870.52,
          amountPaid: kind === 'payment_receipt' || kind === 'sales_receipt' ? 15870.52 : 0,
          balanceDue: kind === 'payment_receipt' || kind === 'sales_receipt' ? 0 : 15870.52,
          ...buildPoisonFields(),
        } as any,
        ...(kind === 'delivery_note'
          ? {
              deliveryMeta: {
                driverName: 'Chanda Mwila',
                vehicleReg: 'MH 4021',
                recipientName: 'Procurement Office',
                invoiceNumber: 'INV-501',
              },
            }
          : {}),
        ...(kind === 'contract'
          ? {
              contractMeta: {
                contractTitle: 'Annual Printing Contract',
                academicYear: '2026',
                totalPrepaidAmount: 15870.52,
                remainingBalance: 15870.52,
                completedAssessments: 0,
                totalAssessments: 1,
                assessments: [
                  {
                    assessmentNumber: 1,
                    label: 'Term 1',
                    scheduledDate: '2026-12-10',
                    agreedAmount: 15870.52,
                    estimatedSheets: 100,
                    estimatedImpressions: 200,
                    totalCost: 8000,
                    profit: 7870.52,
                    status: 'pending',
                  },
                ],
              },
            }
          : {}),
        ...buildPoisonFields(),
      };

      const mapped = mapPreviewModelToPrimeDoc(poisonModel);
      expect(mapped, `Failed to map ${kind}`).not.toBeNull();
      assertNoTransportReserveKeys(mapped!.data, `mapped:${kind}`);

      const securedInput = await attachDocumentSecurity(
        {
          ...(mapped!.data as any),
          type: mapped!.type,
          verificationToken: `tok_${kind}_501`,
          ...buildPoisonFields(),
        },
        COMPANY_CFG.companyName
      );
      const prepared = await prepareDocumentForPdf(mapped!.type, securedInput, COMPANY_CFG, {
        allowOfflinePreview: true,
      });
      assertNoTransportReserveKeys(prepared, `prepared:${kind}`);
    }
  });

  it('renders customer-facing PDFs (Quotes, Invoices, Receipts, Delivery Notes, Statements) with zero Transport Reserve labels, percentages, or amounts', async () => {
    const basePoisonDoc: any = await attachDocumentSecurity(
      {
        number: 'CUST-DOC-777',
        date: '2026-12-12',
        dueDate: '2027-01-12',
        status: 'sent',
        clientName: 'St. John Secondary School',
        customerName: 'St. John Secondary School',
        address: 'P.O. Box 114, Lilongwe',
        currency: 'K',
        items: [
          {
            desc: 'Examination Answer Booklets',
            qty: 100,
            price: 136.2276,
            total: 13622.76,
            ...buildPoisonFields(),
          },
        ],
        subtotal: 13622.76,
        taxRate: 16.5,
        taxAmount: 2247.76,
        totalAmount: 15870.52,
        total: 15870.52,
        amountPaid: 5000,
        balanceDue: 10870.52,
        paymentMethod: 'Bank Transfer',
        receiptNumber: 'RCPT-777',
        cashierName: 'Amina',
        deliveryNoteNumber: 'DN-777',
        driverName: 'Chanda Mwila',
        vehicleNo: 'MH 4021',
        verificationToken: 'tok_customer_restriction_777',
        ...buildPoisonFields(),
      },
      COMPANY_CFG.companyName
    );

    const docTypes = [
      'QUOTATION',
      'INVOICE',
      'RECEIPT',
      'SALES_RECEIPT',
      'POS_RECEIPT',
      'DELIVERY_NOTE',
      'CREDIT_MEMO',
      'ACCOUNT_STATEMENT',
    ] as const;

    for (const docType of docTypes) {
      const el = React.createElement(PrimeDocument, {
        type: docType,
        data: {
          ...basePoisonDoc,
          type: docType,
          ...(docType === 'ACCOUNT_STATEMENT'
            ? {
                statementNumber: 'STMT-777',
                openingBalance: 1000,
                totalDebit: 15870.52,
                totalCredit: 5000,
                closingBalance: 11870.52,
                transactions: [
                  {
                    date: '2026-12-12',
                    reference: 'INV-777',
                    description: 'Examination Answer Booklets',
                    debit: 15870.52,
                    credit: 0,
                    balance: 16870.52,
                    ...buildPoisonFields(),
                  },
                ],
              }
            : {}),
        } as any,
        configOverride: COMPANY_CFG,
      });

      assertTreeContainsNoReserveContent(el, `PrimeDocument(${docType})`);
      const buf = await renderPdfToBuffer(el);
      expect(buf.byteLength).toBeGreaterThan(2000);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }

    // Also verify all 4 invoice layout engines (clean, modern, professional, classic)
    for (const engine of ['clean', 'modern', 'professional', 'classic'] as const) {
      const el = React.createElement(PrimeDocument, {
        type: 'INVOICE',
        data: { ...basePoisonDoc, type: 'INVOICE' },
        configOverride: { ...COMPANY_CFG, invoiceTemplates: { engine } },
      });
      assertTreeContainsNoReserveContent(el, `PrimeDocument(INVOICE/${engine})`);
    }

    // StatementTemplate with poisoned payload
    const stmtEl = React.createElement(StatementTemplate, {
      configOverride: COMPANY_CFG,
      data: {
        statementNumber: 'STMT-TPL-777',
        customer: {
          companyName: 'St. John Secondary School',
          address: 'P.O. Box 114',
          cityStateZip: 'Lilongwe',
          ...buildPoisonFields(),
        } as any,
        openingBalance: 0,
        closingBalance: 15870.52,
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        currency: 'K',
        entries: [
          {
            date: '2026-12-12',
            id: 'INV-777',
            memo: 'Examination Booklets',
            debit: 15870.52,
            credit: 0,
            runningBalance: 15870.52,
            ...buildPoisonFields(),
          } as any,
        ],
        securityQrCodeDataUrl: basePoisonDoc.securityQrCodeDataUrl,
        ...buildPoisonFields(),
      } as any,
    });
    assertTreeContainsNoReserveContent(stmtEl, 'StatementTemplate');
    const stmtBuf = await renderPdfToBuffer(stmtEl);
    expect(stmtBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // StatementSummaryTemplate with poisoned payload
    const sumEl = React.createElement(StatementSummaryTemplate, {
      configOverride: COMPANY_CFG,
      data: {
        statementNumber: 'SUM-TPL-777',
        date: '2026-12-31',
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        clientName: 'St. John Secondary School',
        currency: 'K',
        openingBalance: 0,
        totalDebit: 15870.52,
        totalCredit: 0,
        closingBalance: 15870.52,
        transactions: [
          {
            date: '2026-12-12',
            type: 'Invoice',
            ref: 'INV-777',
            desc: 'Examination Booklets',
            debit: 15870.52,
            credit: 0,
            balance: 15870.52,
            ...buildPoisonFields(),
          },
        ],
        securityQrCodeDataUrl: basePoisonDoc.securityQrCodeDataUrl,
        ...buildPoisonFields(),
      } as any,
    });
    assertTreeContainsNoReserveContent(sumEl, 'StatementSummaryTemplate');
    const sumBuf = await renderPdfToBuffer(sumEl);
    expect(sumBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  }, 20000);

  it('permits internal TransportReserveReportDoc finance PDF generation', async () => {
    const internalEl = React.createElement(TransportReserveReportDoc, {
      reportType: 'sales-contributions',
      companyName: COMPANY_CFG.companyName!,
      currency: 'MWK',
      startDate: '2026-11-01',
      endDate: '2026-12-31',
      reportData: {
        totals: {
          totalContributions: 30000,
          totalReversals: 2500,
          netContributions: 27500,
        },
        rows: [
          {
            id: 1,
            txnReference: 'TRF-000001',
            txnDate: '2026-11-12',
            txnType: 'sales_contribution',
            invoiceNumber: 'INV-1001',
            customerName: 'Lilongwe Commercial Buyers',
            invoiceSubtotalExclTax: 1000000,
            ratePercent: 3,
            signedAmount: 30000,
          },
        ],
      },
    });

    const expanded = expandReactTree(internalEl);
    const text = collectStringsFromTree(expanded).join(' ');
    expect(text).toContain('Sales Invoice Contributions Report');
    expect(text).toContain('TRF-000001');
    expect(text).toContain('3%');

    const buf = await renderPdfToBuffer(internalEl);
    expect(buf.byteLength).toBeGreaterThan(1500);
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  }, 15000);
});
