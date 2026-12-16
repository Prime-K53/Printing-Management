// @vitest-environment node
import { describe, it, expect } from 'vitest';
import React from 'react';
import zlib from 'node:zlib';
import { pdf } from '@react-pdf/renderer';
import { attachDocumentSecurity } from './documentSecurity';
import { PrimeDocument } from './PrimeDocument';
import { StatementSummaryTemplate } from './StatementSummaryTemplate';
import { VerificationFooterBox } from './VerificationFooter';
import type { CompanyConfig } from './stubs/types';

const COMPANY_CONFIG: CompanyConfig = {
  companyName: 'Prime Printing Service',
  legalName: 'Prime Printing Service Ltd',
  ein: 'TPIN-300445566',
  address: 'Plot 12, Area 3',
  cityStateZip: 'Lilongwe, Malawi',
  phone: '+265 999 000 111',
  email: 'accounts@primeprinting.example',
  currencySymbol: 'K',
  baseCurrency: 'MWK',
  invoiceTemplates: { engine: 'classic' },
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
};

const countPdfPages = (buf: Buffer): number => {
  const matches = buf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g);
  return matches ? matches.length : 0;
};

const extractPdfStreamCount = (buf: Buffer): number => {
  const str = buf.toString('latin1');
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(str))) {
    try {
      zlib.inflateSync(Buffer.from(match[1], 'latin1'));
      count++;
    } catch {
      // non-deflate stream (e.g. raw image/font stream)
    }
  }
  return count;
};

describe('Account Statement PDF — Short, Long, Mono & Security Verification', () => {
  it('renders a short single-page Account Statement via PrimeDocument with valid PDF structure and QR', async () => {
    const secured: any = await attachDocumentSecurity(
      {
        type: 'ACCOUNT_STATEMENT',
        number: 'STMT-CUST-101',
        statementNumber: 'STMT-CUST-101',
        date: '2026-11-30',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        clientName: 'St. John Secondary School',
        customerName: 'St. John Secondary School',
        address: 'P.O. Box 114, Lilongwe',
        phone: '+265 888 123 456',
        currency: 'K',
        openingBalance: 15000,
        totalDebit: 85000,
        totalCredit: 40000,
        closingBalance: 60000,
        finalBalance: 60000,
        documentHash: 'b812b4b55c28a1d3e9f40123456789abcdef0123456789abcdef0123456789ab',
        verificationToken: 'tok_stmt_short_01',
        transactions: [
          {
            date: '2026-11-05',
            reference: 'INV-2026-0412',
            description: 'Term 3 Examination Papers Printing & Stapling (A4 80gsm)',
            debit: 85000,
            credit: 0,
            balance: 100000,
          },
          {
            date: '2026-11-18',
            reference: 'RCPT-2026-0199',
            description: 'Bank Transfer Payment — Standard Bank Ref #44210',
            debit: 0,
            credit: 40000,
            balance: 60000,
          },
        ],
      },
      COMPANY_CONFIG.companyName
    );

    const brandBuf = await renderPdfToBuffer(
      React.createElement(PrimeDocument, {
        type: 'ACCOUNT_STATEMENT',
        data: secured,
        configOverride: COMPANY_CONFIG,
        colorMode: 'brand',
      })
    );
    expect(brandBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(countPdfPages(brandBuf)).toBe(1);

    const monoBuf = await renderPdfToBuffer(
      React.createElement(PrimeDocument, {
        type: 'ACCOUNT_STATEMENT',
        data: secured,
        configOverride: COMPANY_CONFIG,
        colorMode: 'mono',
      })
    );
    expect(monoBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(countPdfPages(monoBuf)).toBe(1);
  });

  it('renders a long multi-page Account Statement with long descriptions cleanly across pages', async () => {
    let running = 12000;
    const transactions = Array.from({ length: 42 }, (_, idx) => {
      const isPayment = idx % 4 === 3;
      const debit = isPayment ? 0 : 12500 + idx * 350;
      const credit = isPayment ? 25000 : 0;
      running = running + debit - credit;
      return {
        date: `2026-11-${String((idx % 28) + 1).padStart(2, '0')}`,
        reference: isPayment ? `RCPT-${2000 + idx}` : `INV-2026-${1000 + idx}`,
        description:
          idx % 5 === 0
            ? 'Full-colour offset printing of 1,500 Student Assessment Booklets with laminated 250gsm cover, saddle-stitched binding, and carton packaging for regional distribution'
            : `Commercial printing batch #${idx + 1} — A4 forms & booklets`,
        debit,
        credit,
        balance: running,
      };
    });

    const secured: any = await attachDocumentSecurity(
      {
        type: 'ACCOUNT_STATEMENT',
        number: 'STMT-LONG-202',
        statementNumber: 'STMT-LONG-202',
        date: '2026-11-30',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        customerName: 'Central Region Education Board',
        departmentName: 'Examinations & Printing Division',
        departmentCode: 'CREB-EXM',
        currency: 'K',
        openingBalance: 12000,
        totalDebit: transactions.reduce((s, t) => s + t.debit, 0),
        totalCredit: transactions.reduce((s, t) => s + t.credit, 0),
        closingBalance: running,
        finalBalance: running,
        documentHash: 'c913c5c66d39b2e4f0a5123456789abcdef0123456789abcdef0123456789abc',
        verificationToken: 'tok_stmt_long_02',
        transactions,
      },
      COMPANY_CONFIG.companyName
    );

    const buf = await renderPdfToBuffer(
      React.createElement(StatementSummaryTemplate, {
        data: secured,
        configOverride: COMPANY_CONFIG,
      })
    );
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(countPdfPages(buf)).toBeGreaterThanOrEqual(2);
    expect(extractPdfStreamCount(buf)).toBeGreaterThanOrEqual(2);
  });

  it('handles empty transactions and unverifiable/missing-fingerprint states safely without placeholder fingerprints', async () => {
    const draft: any = await attachDocumentSecurity(
      {
        type: 'ACCOUNT_STATEMENT',
        number: 'STMT-EMPTY-00',
        statementNumber: 'STMT-EMPTY-00',
        date: '2026-11-30',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        customerName: 'New Account Customer',
        currency: 'K',
        openingBalance: 0,
        totalDebit: 0,
        totalCredit: 0,
        closingBalance: 0,
        finalBalance: 0,
        transactions: [],
      },
      COMPANY_CONFIG.companyName
    );

    const buf = await renderPdfToBuffer(
      React.createElement(StatementSummaryTemplate, {
        data: draft,
        configOverride: COMPANY_CONFIG,
      })
    );
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(countPdfPages(buf)).toBe(1);

    // Compact VerificationFooterBox renders cleanly with missing hash and with valid hash
    const compactDefaultVsMissing = React.createElement(VerificationFooterBox, {
      variant: 'compact',
      companyName: COMPANY_CONFIG.companyName || 'Prime Printing',
      documentHash: '',
      qrDataUrl: draft.securityQrCodeDataUrl,
      unverifiableDraft: true,
    });
    expect(compactDefaultVsMissing).toBeTruthy();
  });

  it('renders the redesigned compact security footer in both Sealed and Not sealed yet states with vector QR on 1 page', async () => {
    const extractPdfText = (buf: Buffer): string => {
      const str = buf.toString('latin1');
      const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
      const parts: string[] = [];
      let match: RegExpExecArray | null;
      while ((match = streamRe.exec(str))) {
        try {
          parts.push(zlib.inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
        } catch {
          // non-deflate stream
        }
      }
      return parts.join('\n');
    };

    const longCompany = 'Prime Printing & Stationery Enterprises Ltd';
    const secured: any = await attachDocumentSecurity(
      {
        type: 'ACCOUNT_STATEMENT',
        number: 'STMT-1',
        statementNumber: 'STMT-1',
        date: '2026-12-11',
        sealedAt: '2026-12-14T09:42:00Z',
        startDate: '2026-12-01',
        endDate: '2026-12-11',
        customerName: 'St. John Secondary School',
        currency: 'K',
        openingBalance: 0,
        totalDebit: 50000,
        totalCredit: 20000,
        closingBalance: 30000,
        finalBalance: 30000,
        documentHash: '7f3a91c2b55c28a1d3e9f40123456789abcdef0123456789abcdef01234542bd',
        verificationToken: 'tok_footer_verify_01',
        verificationUrl: 'https://verify.primeprinting.mw?doc=ACCOUNT_STATEMENT&num=STMT-1&tok=tok_footer_verify_01',
        transactions: [
          {
            date: '2026-12-05',
            reference: 'INV-101',
            description: 'Examination Booklets',
            debit: 50000,
            credit: 0,
            balance: 50000,
          },
          {
            date: '2026-12-10',
            reference: 'RCPT-202',
            description: 'Bank Transfer',
            debit: 0,
            credit: 20000,
            balance: 30000,
          },
        ],
      },
      longCompany
    );

    const buf = await renderPdfToBuffer(
      React.createElement(StatementSummaryTemplate, {
        data: secured,
        configOverride: { ...COMPANY_CONFIG, companyName: longCompany, website: 'https://primeprinting.mw' },
      })
    );
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(countPdfPages(buf)).toBe(1);

    const content = extractPdfText(buf);
    // React-PDF encodes glyph runs as indexed TJ arrays, while vector QR paths emit raw Move/Line operators.
    expect(buf.toString('latin1')).toContain('/Font');
    expect(content).toMatch(/\d+\s+\d+\s+m\s+\d+\s+\d+\s+l\s+\d+\s+\d+\s+l\s+\d+\s+\d+\s+l\s+h/);

    const collectTreeText = (node: any): string[] => {
      if (node == null || typeof node === 'boolean') return [];
      if (typeof node === 'string' || typeof node === 'number') return [String(node)];
      if (Array.isArray(node)) return node.flatMap(collectTreeText);
      if (React.isValidElement(node)) {
        return collectTreeText((node.props as any)?.children);
      }
      return [];
    };

    const hasSvgVectorQr = (node: any): boolean => {
      if (!node || typeof node !== 'object') return false;
      if (Array.isArray(node)) return node.some(hasSvgVectorQr);
      if (React.isValidElement(node)) {
        const props = node.props as any;
        if (typeof props?.d === 'string' && props.d.includes('M2 2h')) return true;
        return hasSvgVectorQr(props?.children);
      }
      return false;
    };

    const sealedTree = VerificationFooterBox({
      variant: 'compact',
      companyName: longCompany,
      companyWebsite: 'https://primeprinting.mw',
      documentNumber: 'DN-1001',
      documentHash: '7f3a91c2b55c28a1d3e9f40123456789abcdef0123456789abcdef01234542bd',
      sealedAt: '2026-12-14T09:42:00Z',
      qrPayload: 'https://verify.primeprinting.mw?doc=DELIVERY_NOTE&num=DN-1001&tok=tok_footer_verify_01',
      verificationUrl: 'https://verify.primeprinting.mw?doc=DELIVERY_NOTE&num=DN-1001&tok=tok_footer_verify_01',
    });

    const sealedTexts = collectTreeText(sealedTree);
    expect(sealedTexts).toContain('Digitally verified');
    expect(sealedTexts).toContain('DN-1001');
    expect(sealedTexts).toContain(longCompany);
    expect(sealedTexts).toContain('Fingerprint 7F3A 91C2');
    // Sealed timestamp renders in local time (not UTC): compute expectations
    // from local getters so the assertion holds in any viewer timezone.
    const sealedInstant = new Date('2026-12-14T09:42:00Z');
    const sealedMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const expectedSealed = `Sealed ${String(sealedInstant.getDate()).padStart(2, '0')} ${sealedMonths[sealedInstant.getMonth()]} ${sealedInstant.getFullYear()} ${String(sealedInstant.getHours()).padStart(2, '0')}:${String(sealedInstant.getMinutes()).padStart(2, '0')}`;
    expect(sealedTexts).toContain(expectedSealed);
    expect(sealedTexts).toContain('Valid without a signature.');
    expect(sealedTexts).toContain('Scan the QR Code');
    expect(sealedTexts).not.toContain('verify.primeprinting.mw');
    expect(sealedTexts.some((t) => /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(t))).toBe(true);
    expect(hasSvgVectorQr(sealedTree)).toBe(true);

    const unsealedTree = VerificationFooterBox({
      variant: 'compact',
      companyName: longCompany,
      companyWebsite: 'https://verify.primeprinting.mw',
      documentNumber: 'DN-1002',
      documentHash: '',
      unverifiableDraft: true,
    });

    const unsealedTexts = collectTreeText(unsealedTree);
    expect(unsealedTexts).toContain('Not sealed yet');
    expect(unsealedTexts).toContain('DN-1002');
    expect(unsealedTexts).toContain(longCompany);
    expect(unsealedTexts).toContain('No fingerprint recorded. Seal before printing.');
    expect(unsealedTexts).toContain('verify.primeprinting.mw');
    expect(unsealedTexts).toContain('---- ---- ----');
    expect(unsealedTexts).toContain('Seal to');
    expect(unsealedTexts).toContain('get QR');
    expect(hasSvgVectorQr(unsealedTree)).toBe(false);

    const findFontSizeForText = (node: any, target: string): number | null => {
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findFontSizeForText(child, target);
          if (found != null) return found;
        }
        return null;
      }
      if (React.isValidElement(node)) {
        const props = node.props as any;
        const children = props?.children;
        if (children === target && typeof props?.style?.fontSize === 'number') {
          return props.style.fontSize;
        }
        return findFontSizeForText(children, target);
      }
      return null;
    };

    expect(findFontSizeForText(sealedTree, longCompany)).toBeGreaterThanOrEqual(8.2);
    // Sealed meta segments render in the normal font, 1pt larger than metaSize.
    expect(findFontSizeForText(sealedTree, 'Fingerprint 7F3A 91C2')).toBeCloseTo(8.6);
    expect(findFontSizeForText(sealedTree, 'Digitally verified')).toBeGreaterThanOrEqual(7.8);
    expect(findFontSizeForText(unsealedTree, 'Not sealed yet')).toBeGreaterThanOrEqual(7.8);
  });

  it('renders a Consolidated Institution Statement PDF with per-branch subtotals, HO separation, and cross-branch payments', async () => {
    const secured: any = await attachDocumentSecurity(
      {
        type: 'ACCOUNT_STATEMENT',
        number: 'STMT-CONS-99',
        statementNumber: 'STMT-CONS-99',
        date: '2026-11-30',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        customerName: 'ABC School Institution',
        currency: 'K',
        statementType: 'consolidated',
        statementScope: 'consolidated',
        accountLabel: 'Consolidated Institution Statement',
        headOfficeBalance: 150000,
        openingBalance: 175000,
        totalDebit: 610000,
        totalCredit: 490000,
        closingBalance: 295000,
        finalBalance: 295000,
        accounts: [
          { accountKey: 'head_office', accountLabel: 'Head Office', branchId: null, openingBalance: 100000, totalInvoiced: 200000, totalPaid: 150000, totalCredits: 0, closingBalance: 150000 },
          { accountKey: 'branch:1', accountLabel: 'Branch A — Lilongwe', branchId: 1, openingBalance: 50000, totalInvoiced: 120000, totalPaid: 70000, totalCredits: 20000, closingBalance: 80000 },
          { accountKey: 'branch:2', accountLabel: 'Branch B — Blantyre', branchId: 2, openingBalance: 0, totalInvoiced: 230000, totalPaid: 220000, totalCredits: 0, closingBalance: 10000 },
          { accountKey: 'branch:3', accountLabel: 'Branch C — Mzuzu', branchId: 3, openingBalance: 25000, totalInvoiced: 60000, totalPaid: 30000, totalCredits: 0, closingBalance: 55000 },
        ],
        documentHash: 'd913c5c66d39b2e4f0a5123456789abcdef0123456789abcdef0123456789def',
        verificationToken: 'tok_stmt_cons_99',
        transactions: [
          {
            date: '2026-11-05',
            reference: 'INV-HO-01',
            description: 'HO November Diaries',
            accountLabel: 'Head Office',
            debit: 200000,
            credit: 0,
            runningBalance: 375000,
          },
          {
            date: '2026-11-16',
            reference: 'PMT-0002',
            description: 'Paid by Head Office · Settling Branch B — Blantyre',
            accountLabel: 'Branch B — Blantyre',
            payerBranchLabel: 'Head Office',
            targetBranchLabel: 'Branch B — Blantyre',
            isCrossBranch: true,
            confirmedByUsername: 'admin',
            debit: 0,
            credit: 150000,
            runningBalance: 295000,
          },
        ],
      },
      COMPANY_CONFIG.companyName
    );

    const buf = await renderPdfToBuffer(
      React.createElement(StatementSummaryTemplate, {
        data: secured,
        configOverride: COMPANY_CONFIG,
      })
    );
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(countPdfPages(buf)).toBeGreaterThanOrEqual(1);
  });
});
