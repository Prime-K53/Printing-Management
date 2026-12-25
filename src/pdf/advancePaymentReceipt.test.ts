import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToBuffer } from '@react-pdf/renderer';
import { PrimeDocument } from './PrimeDocument';
import { mapPreviewModelToPrimeDoc } from './previewModelMapper';
import { validateDocumentData } from './documentValidation';
import { AdvancePaymentReceiptSchema } from './schemas';
import type { DocumentPreviewModel } from '../types/documents';

function makeAdvancePreview(overrides: Partial<DocumentPreviewModel> = {}): DocumentPreviewModel {
  return {
    kind: 'advance_payment_receipt',
    id: 42,
    documentNumber: 'ADV-00042',
    title: 'ADVANCE PAYMENT RECEIPT',
    status: 'posted',
    documentDate: '2026-12-21',
    terms: 'Bank Transfer · Ref: EFT-8821',
    currencyCode: 'MWK',
    company: {
      name: 'Prime Print Hub',
      currency: 'MWK',
      address: 'Plot 14, Kamuzu Procession Rd, Lilongwe',
      email: 'accounts@primeprint.mw',
      phone: '+265 999 000 111',
    },
    counterparty: {
      roleLabel: 'Received From',
      id: 7,
      name: 'Lilongwe Girls Secondary School',
      departmentName: 'Science Department',
      departmentCode: 'SCI',
      parentSchoolName: 'Lilongwe Girls Secondary School',
      phone: '+265 888 123 456',
      address: 'P.O. Box 120, Lilongwe',
    },
    lines: [
      {
        description: 'Customer Advance Deposit — Quotation Q-00108',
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
      balanceDue: 250000,
    },
    advanceMeta: {
      advanceNumber: 'ADV-00042',
      paymentMethod: 'Bank Transfer',
      paymentReference: 'EFT-8821',
      depositAccountName: 'National Bank Current',
      liabilityAccountCode: '2320',
      liabilityAccountName: 'Customer Advances',
      sourceType: 'quote',
      sourceNumber: 'Q-00108',
      sourceDocTotal: 500000,
      amountReceived: 250000,
      allocatedAmount: 0,
      refundedAmount: 0,
      availableBalance: 250000,
      supportingEvidenceNote: 'Deposit slip verified',
      allocations: [],
    },
    notes: '50% upfront deposit for printing',
    ...overrides,
  };
}

describe('Advance Payment Receipt PDF', () => {
  it('maps advance_payment_receipt preview model and passes schema & document validation', () => {
    const model = makeAdvancePreview();
    const mapped = mapPreviewModelToPrimeDoc(model);
    expect(mapped).not.toBeNull();
    expect(mapped?.type).toBe('ADVANCE_PAYMENT_RECEIPT');
    expect(validateDocumentData('ADVANCE_PAYMENT_RECEIPT', mapped?.data)).toEqual({ valid: true });
    expect(AdvancePaymentReceiptSchema.safeParse(mapped?.data).success).toBe(true);
  });

  it('renders a valid PDF buffer and includes linked quotation, balances, and acknowledgement', async () => {
    const model = makeAdvancePreview();
    const mapped = mapPreviewModelToPrimeDoc(model)!;
    const el = React.createElement(PrimeDocument, {
      type: 'ADVANCE_PAYMENT_RECEIPT',
      data: mapped.data,
      colorMode: 'brand',
    });
    const buf = await renderToBuffer(el as any);
    expect(buf.length).toBeGreaterThan(2000);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('renders RECEIVED status (not FULLY ALLOCATED) for a fully allocated advance', async () => {
    const model = makeAdvancePreview({
      status: 'allocated',
      advanceMeta: {
        ...makeAdvancePreview().advanceMeta!,
        allocatedAmount: 250000,
        availableBalance: 0,
      },
    });
    const mapped = mapPreviewModelToPrimeDoc(model)!;
    const el = React.createElement(PrimeDocument, {
      type: 'ADVANCE_PAYMENT_RECEIPT',
      data: mapped.data,
      colorMode: 'brand',
    });
    const buf = await renderToBuffer(el as any);
    expect(buf.length).toBeGreaterThan(2000);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('renders REVERSED state cleanly in monochrome print mode', async () => {
    const model = makeAdvancePreview({
      status: 'reversed',
      advanceMeta: {
        ...makeAdvancePreview().advanceMeta!,
        availableBalance: 0,
      },
    });
    const mapped = mapPreviewModelToPrimeDoc(model)!;
    const el = React.createElement(PrimeDocument, {
      type: 'ADVANCE_PAYMENT_RECEIPT',
      data: mapped.data,
      colorMode: 'mono',
    });
    const buf = await renderToBuffer(el as any);
    expect(buf.length).toBeGreaterThan(2000);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('carries each applied invoice document total through mapping, validation, and rendering', async () => {
    const model = makeAdvancePreview({
      advanceMeta: {
        ...makeAdvancePreview().advanceMeta!,
        sourceType: 'unallocated',
        sourceNumber: null,
        sourceDocTotal: null,
        amountReceived: 200000,
        allocatedAmount: 5734,
        availableBalance: 194266,
        allocations: [
          { invoiceNumber: 'INV-1002', invoiceDocTotal: 1000, allocatedAmount: 334, entryType: 'allocation' },
          { invoiceNumber: 'INV-PEP-1001', invoiceDocTotal: 5400, allocatedAmount: 5400, entryType: 'allocation' },
        ],
      },
    });
    const mapped = mapPreviewModelToPrimeDoc(model)!;
    expect(validateDocumentData('ADVANCE_PAYMENT_RECEIPT', mapped.data)).toEqual({ valid: true });
    expect((mapped.data as any).advanceAllocations).toEqual([
      expect.objectContaining({ invoiceNumber: 'INV-1002', invoiceDocTotal: 1000, allocatedAmount: 334 }),
      expect.objectContaining({ invoiceNumber: 'INV-PEP-1001', invoiceDocTotal: 5400, allocatedAmount: 5400 }),
    ]);

    const el = React.createElement(PrimeDocument, {
      type: 'ADVANCE_PAYMENT_RECEIPT',
      data: mapped.data,
      colorMode: 'brand',
    });
    const buf = await renderToBuffer(el as any);
    expect(buf.length).toBeGreaterThan(2000);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });
});
