import { describe, expect, it } from 'vitest';
import type { DocumentPreviewModel } from '../types/documents';
import { mapPreviewModelToPrimeDoc } from './previewModelMapper';
import { validateDocumentData } from './documentValidation';

const makePosPreviewModel = (
  posMetaOverrides: Partial<NonNullable<DocumentPreviewModel['posMeta']>> = {}
): DocumentPreviewModel => ({
  kind: 'sales_receipt',
  id: 199,
  backendId: 199,
  title: 'POS Sales Receipt',
  documentNumber: 'POS-00099',
  status: 'completed',
  documentDate: '2026-12-08',
  currencyCode: 'MWK',
  company: { name: 'Prime Printing', currency: 'K' },
  counterparty: { roleLabel: 'Customer', name: 'Walk-In Cash Customer' },
  lines: [],
  totals: { subtotal: 250, taxRate: 16, taxAmount: 40, total: 290 },
  posMeta: {
    paymentMethod: 'Cash',
    amountTendered: 290,
    changeGiven: 0,
    discount: 0,
    items: [{ desc: 'POS Counter Sale (SR-00199)', qty: 1, price: 250, total: 250 }],
    ...posMetaOverrides,
  },
});

describe('POS receipt preview mapping', () => {
  it('defaults a missing cashier name so receipt preview validation passes', () => {
    const model = makePosPreviewModel();
    const mapped = mapPreviewModelToPrimeDoc(model);
    expect(mapped?.type).toBe('POS_RECEIPT');
    // Company snapshot rides along so the receipt header prints address/contact.
    expect((mapped?.data as any).company).toEqual(model.company);
    expect((mapped?.data as any).cashierName).toBe('System User');
    expect(validateDocumentData('POS_RECEIPT', mapped?.data)).toEqual({ valid: true });
  });

  it('treats a whitespace-only cashier name as missing', () => {
    const mapped = mapPreviewModelToPrimeDoc(makePosPreviewModel({ cashierName: '   ' }));
    expect((mapped?.data as any).cashierName).toBe('System User');
    expect(validateDocumentData('POS_RECEIPT', mapped?.data).valid).toBe(true);
  });

  it('preserves a real cashier name from the order', () => {
    const mapped = mapPreviewModelToPrimeDoc(makePosPreviewModel({ cashierName: 'amina' }));
    expect((mapped?.data as any).cashierName).toBe('amina');
    expect(validateDocumentData('POS_RECEIPT', mapped?.data)).toEqual({ valid: true });
  });

  it('validation still rejects a blank cashier name on raw receipt data', () => {
    const result = validateDocumentData('POS_RECEIPT', {
      receiptNumber: 'POS-00099',
      cashierName: '',
      paymentMethod: 'Cash',
      date: '2026-12-08',
      total: 290,
      items: [{ desc: 'Sale', qty: 1, price: 250, total: 250 }],
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Cashier name');
  });
});

const makeReceiptPreviewModel = (
  overrides: Partial<DocumentPreviewModel> = {}
): DocumentPreviewModel => ({
  kind: 'payment_receipt',
  id: 7,
  backendId: 7,
  title: 'PAYMENT RECEIPT',
  documentNumber: 'PMT-007',
  status: 'posted',
  documentDate: '2026-06-01',
  currencyCode: 'MWK',
  company: { name: 'Prime Printing', currency: 'K' },
  counterparty: { roleLabel: 'Received From', name: 'St. Mary School' },
  lines: [],
  totals: { subtotal: 1000, taxAmount: 0, total: 1000, amountPaid: 1000, balanceDue: 0 },
  ...overrides,
});

describe('payment receipt preview mapping', () => {
  it('carries applied invoice numbers through (deduped) for the Reference row', () => {
    const mapped = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({ appliedInvoices: ['INV-1', 'INV-2', 'INV-1'] })
    );
    expect(mapped?.type).toBe('RECEIPT');
    expect((mapped?.data as any).appliedInvoices).toEqual(['INV-1', 'INV-2']);
  });

  it('falls back to invoice numbers parsed from allocation line descriptions', () => {
    const mapped = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({
        lines: [
          { description: 'Payment applied to Invoice INV-9 (dated 2026-01-01)', quantity: 1, rate: 400, amount: 400 },
          { description: 'Payment applied to Invoice INV-10 (dated 2026-02-01)', quantity: 1, rate: 600, amount: 600 },
        ],
      })
    );
    expect((mapped?.data as any).appliedInvoices).toEqual(['INV-9', 'INV-10']);
  });
});
