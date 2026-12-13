// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { pdf, Font } from '@react-pdf/renderer';
import type { CompanyConfig } from './stubs/types';
import type { DocType } from './stubs/stores/documentStore';

// templateSettings registers PrimeMono (browser URL src
// '/fonts/JetBrainsMono-Regular.ttf') at module load, and @react-pdf/font
// resolves the FIRST registered source for a family. In Node that URL path
// resolves against the filesystem root and fails. Register the real file
// path first, then dynamically import the templates so their later
// registration appends after this one instead of shadowing it.
Font.register({
  family: 'PrimeMono',
  fonts: [{ src: path.join(process.cwd(), 'public', 'fonts', 'JetBrainsMono-Regular.ttf') }],
});

let PrimeDocument!: typeof import('./PrimeDocument').PrimeDocument;
let StatementTemplate!: typeof import('./StatementTemplate').StatementTemplate;
let StatementSummaryTemplate!: typeof import('./StatementSummaryTemplate').StatementSummaryTemplate;

beforeAll(async () => {
  PrimeDocument = (await import('./PrimeDocument')).PrimeDocument;
  StatementTemplate = (await import('./StatementTemplate')).StatementTemplate;
  StatementSummaryTemplate = (await import('./StatementSummaryTemplate')).StatementSummaryTemplate;
});

// The uploaded company logo (Settings -> Appearance -> branding.logo_base64)
// must reach every document template. A real PNG (the app icon) is used as
// the logo so embedding is unambiguous: a rendered PDF carrying the image is
// kilobytes larger than the same PDF rendered without it.
const LOGO_DATA_URL = `data:image/png;base64,${fs
  .readFileSync(path.join(process.cwd(), 'public', 'icons', 'icon-512.png'))
  .toString('base64')}`;

const configWithLogo = (extra: Partial<CompanyConfig> = {}): CompanyConfig => ({
  companyName: 'Copperbelt Academic Press Ltd',
  legalName: 'Copperbelt Academic Press Limited',
  ein: 'TPIN-100998877',
  address: 'Plot 412, Independence Avenue',
  cityStateZip: 'Kitwe, Zambia',
  phone: '+260 212 555 010',
  email: 'billing@copperbeltpress.example',
  currencySymbol: 'ZMW',
  baseCurrency: 'ZMW',
  logo: LOGO_DATA_URL,
  logoBase64: LOGO_DATA_URL,
  invoiceTemplates: { engine: 'clean', showCompanyLogo: true },
  ...extra,
});

// Superset payload: PrimeDocument reads fields defensively per branch, so one
// rich object exercises every template family (financial, receipt, POS,
// contract schedule/receipt, generic).
const line = {
  desc: 'Term 3 Question Papers',
  description: 'Term 3 Question Papers',
  name: 'Term 3 Question Papers',
  qty: 100,
  quantity: 100,
  price: 2.5,
  unitPrice: 2.5,
  rate: 2.5,
  total: 250,
  amount: 250,
};

const sampleDoc: Record<string, unknown> = {
  number: 'DOC-001',
  invoiceNumber: 'INV-001',
  receiptNumber: 'RCPT-001',
  contractNumber: 'CON-001',
  statementNumber: 'STMT-001',
  date: '2026-11-22',
  dueDate: '2026-12-22',
  status: 'sent',
  clientName: 'Mathematics Department',
  customerName: 'Kafue Girls Secondary School',
  supplierName: 'Zambia Paper Co',
  departmentName: 'Mathematics Department',
  departmentCode: 'MATH',
  parentSchoolName: 'Kafue Girls Secondary School',
  address: 'Private Bag 4, Kafue',
  phone: '+260 977 111 222',
  email: 'school@example.com',
  currency: 'ZMW',
  items: [line],
  lines: [line],
  scheduleItems: [line],
  scheduleLines: [line],
  products: [line],
  entries: [
    {
      date: '2026-11-22',
      id: 'INV-001',
      memo: 'Term 3 Papers',
      debit: 290,
      credit: 0,
      runningBalance: 390,
    },
  ],
  subtotal: 250,
  taxRate: 16,
  taxAmount: 40,
  totalAmount: 290,
  amountPaid: 0,
  balanceDue: 290,
  invoiceTotal: 290,
  amountApplied: 290,
  amountReceived: 290,
  amountDue: 0,
  openingBalance: 100,
  closingBalance: 390,
  totalDebit: 290,
  totalCredit: 0,
  startDate: '2026-11-01',
  endDate: '2026-11-30',
  billingPeriodStart: '2026-11-01',
  billingPeriodEnd: '2026-11-30',
  frequency: 'monthly',
  paymentMethod: 'Cash',
  paymentDate: '2026-11-22',
  tendered: 300,
  changeDue: 10,
  cashierName: 'Test Cashier',
  taxYear: '2026',
  // Contract completion receipt reads cr.item.* plus scalar ledger fields.
  item: {
    assessmentName: 'Term 3 Assessment',
    description: 'Term 3 Question Papers',
    name: 'Term 3 Question Papers',
    sequence: 1,
    quantity: 1,
    qty: 1,
    unitPrice: 290,
    price: 290,
    total: 290,
    amount: 290,
  },
  academicYear: '2026',
  amountDebited: 290,
  completedToDate: 290,
  contractValue: 290,
  ledgerEntryId: 'JE-001',
  notes: 'Completed',
  remainingAssessments: 0,
  remainingReservedFunds: 0,
  schoolName: 'Kafue Girls Secondary School',
  sequence: 1,
  totalAssessments: 1,
  totalConsumedToDate: 290,
  unallocatedFunds: 0,
  version: 1,
  walletBalanceAfter: 0,
  walletTransactionId: 'WAL-001',
  // Account statement summary reads data.transactions[].
  transactions: [
    {
      date: '2026-11-22',
      type: 'Invoice',
      ref: 'INV-001',
      desc: 'Term 3 Papers',
      debit: 290,
      credit: 0,
      balance: 390,
    },
  ],
  customer: {
    companyName: 'Mathematics Department',
    departmentName: 'Mathematics Department',
    departmentCode: 'MATH',
    parentSchoolName: 'Kafue Girls Secondary School',
    address: 'Private Bag 4, Kafue',
    cityStateZip: 'Kafue, Zambia',
  },
};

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
  throw new Error('Unexpected pdf() result shape');
};

const renderPrime = (type: DocType, config: CompanyConfig) =>
  renderPdfToBuffer(
    React.createElement(PrimeDocument, {
      type,
      data: { ...sampleDoc, type } as any,
      configOverride: config,
    })
  );

// A 512px PNG embedded as an image XObject inflates the PDF by far more than
// this; a template that ignores the logo produces a near-identical file.
const LOGO_DELTA_MIN = 2000;

const ALL_DOC_TYPES: DocType[] = [
  'INVOICE',
  'QUOTATION',
  'ORDER',
  'SALES_ORDER',
  'PO',
  'BILL',
  'CREDIT_MEMO',
  'SALES_RECEIPT',
  'SUBSCRIPTION',
  'EXAMINATION_INVOICE',
  'DELIVERY_NOTE',
  'RECEIPT',
  'SUPPLIER_PAYMENT',
  'SALES_EXCHANGE',
  'ACCOUNT_STATEMENT',
  'ACCOUNT_STATEMENT_SUMMARY',
  'PRINTING_CONTRACT',
  'CONTRACT_SCHEDULE',
  'CONTRACT_COMPLETION_RECEIPT',
  'FISCAL_REPORT',
  // POS_RECEIPT intentionally omits the logo (see omission test below).
  'WORK_ORDER',
];

describe('Uploaded company logo reaches every document', () => {
  for (const type of ALL_DOC_TYPES) {
    it(
      `${type} embeds the settings logo`,
      async () => {
        const [withLogo, withoutLogo] = await Promise.all([
          renderPrime(type, configWithLogo()),
          renderPrime(type, configWithLogo({ logo: '', logoBase64: '' })),
        ]);
        expect(withoutLogo.subarray(0, 5).toString('ascii')).toBe('%PDF-');
        expect(withLogo.length).toBeGreaterThan(withoutLogo.length + LOGO_DELTA_MIN);
      },
      180_000
    );
  }

  for (const engine of ['clean', 'modern', 'professional', 'classic'] as const) {
    it(
      `INVOICE (${engine} engine) embeds the settings logo`,
      async () => {
        const cfg = configWithLogo({ invoiceTemplates: { engine, showCompanyLogo: true } });
        const noLogo = configWithLogo({
          logo: '',
          logoBase64: '',
          invoiceTemplates: { engine, showCompanyLogo: true },
        });
        const [withLogo, withoutLogo] = await Promise.all([
          renderPrime('INVOICE', cfg),
          renderPrime('INVOICE', noLogo),
        ]);
        expect(withLogo.length).toBeGreaterThan(withoutLogo.length + LOGO_DELTA_MIN);
      },
      180_000
    );
  }

  it(
    'POS_RECEIPT omits the logo (name/address/contact header instead)',
    async () => {
      const [withLogo, withoutLogo] = await Promise.all([
        renderPrime('POS_RECEIPT', configWithLogo()),
        renderPrime('POS_RECEIPT', configWithLogo({ logo: '', logoBase64: '' })),
      ]);
      expect(withoutLogo.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(withLogo.length).toBeLessThan(withoutLogo.length + LOGO_DELTA_MIN);
    },
    180_000
  );

  it(
    'RECEIPT company name font size matches the document title (long name + logo)',
    async () => {
      const buf = await renderPrime('RECEIPT', configWithLogo());
      // Inflate every FlateDecode stream and collect `Tf` font-size operators.
      let content = '';
      let idx = 0;
      while (true) {
        const start = buf.indexOf('stream', idx);
        if (start < 0) break;
        let dataStart = start + 'stream'.length;
        if (buf[dataStart] === 13) dataStart++;
        if (buf[dataStart] === 10) dataStart++;
        const end = buf.indexOf('endstream', dataStart);
        if (end < 0) break;
        try {
          content += inflateSync(buf.subarray(dataStart, end)).toString('latin1') + '\n';
        } catch {
          // Font/image streams either fail or inflate to noise — harmless here.
        }
        idx = end + 'endstream'.length;
      }
      const sizes = Array.from(content.matchAll(/\/\S+ ([\d.]+) Tf/g)).map((m) => parseFloat(m[1]));
      // Title is 20pt at the default scale; the company name must render at
      // 20pt too — i.e. at least two distinct 20pt text runs in the header.
      // (Before the fix, the long logo-guttered name shrank to ~15pt, leaving
      // the title as the only 20pt run.)
      expect(sizes.filter((s) => s === 20).length).toBeGreaterThanOrEqual(2);
    },
    180_000
  );

  it(
    'INVOICE without "Show Company Logo" omits the logo',
    async () => {
      const [withLogo, hidden] = await Promise.all([
        renderPrime('INVOICE', configWithLogo()),
        renderPrime(
          'INVOICE',
          configWithLogo({ invoiceTemplates: { engine: 'clean', showCompanyLogo: false } })
        ),
      ]);
      expect(withLogo.length).toBeGreaterThan(hidden.length + LOGO_DELTA_MIN);
    },
    180_000
  );

  const statementData: any = {
    statementNumber: 'STMT-001',
    customer: sampleDoc.customer,
    openingBalance: 100,
    closingBalance: 390,
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    currency: 'ZMW',
    entries: sampleDoc.entries,
  };

  it(
    'StatementTemplate embeds the settings logo (and honours the toggle)',
    async () => {
      const render = (config: CompanyConfig) =>
        renderPdfToBuffer(
          React.createElement(StatementTemplate, { data: statementData, configOverride: config })
        );
      const [withLogo, withoutLogo, hidden] = await Promise.all([
        render(configWithLogo()),
        render(configWithLogo({ logo: '', logoBase64: '' })),
        render(configWithLogo({ invoiceTemplates: { engine: 'clean', showCompanyLogo: false } })),
      ]);
      expect(withLogo.length).toBeGreaterThan(withoutLogo.length + LOGO_DELTA_MIN);
      expect(withLogo.length).toBeGreaterThan(hidden.length + LOGO_DELTA_MIN);
    },
    180_000
  );

  it(
    'StatementSummaryTemplate embeds the settings logo (and honours the toggle)',
    async () => {
      const render = (config: CompanyConfig) =>
        renderPdfToBuffer(
          React.createElement(StatementSummaryTemplate, {
            data: { ...sampleDoc } as any,
            configOverride: config,
          })
        );
      const [withLogo, withoutLogo, hidden] = await Promise.all([
        render(configWithLogo()),
        render(configWithLogo({ logo: '', logoBase64: '' })),
        render(configWithLogo({ invoiceTemplates: { engine: 'clean', showCompanyLogo: false } })),
      ]);
      expect(withLogo.length).toBeGreaterThan(withoutLogo.length + LOGO_DELTA_MIN);
      expect(withLogo.length).toBeGreaterThan(hidden.length + LOGO_DELTA_MIN);
    },
    180_000
  );
});
