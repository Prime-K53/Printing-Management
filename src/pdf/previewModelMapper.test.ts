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

describe('backend identity passthrough (verification fingerprint)', () => {
  it('carries backendId/documentId into the PDF data so QR preparation resolves the stored record hash', () => {
    const mapped = mapPreviewModelToPrimeDoc(makeReceiptPreviewModel());
    expect((mapped?.data as any).backendId).toBe(7);
    expect((mapped?.data as any).documentId).toBe(7);
  });

  it('omits backend identity for local-only models without a backend id', () => {
    const mapped = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({ backendId: undefined, id: 'local-1' }),
    );
    expect((mapped?.data as any).backendId).toBeUndefined();
    expect((mapped?.data as any).documentId).toBeUndefined();
  });
});

describe('payment receipt preview mapping', () => {
  it('carries applied invoice numbers through (deduped) for the Reference row', () => {
    const mapped = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({ appliedInvoices: ['INV-1', 'INV-2', 'INV-1'] })
    );
    expect(mapped?.type).toBe('RECEIPT');
    expect((mapped?.data as any).appliedInvoices).toEqual(['INV-1', 'INV-2']);
  });

  it('maps delivery notes to DELIVERY_NOTE with driver, vehicle, signature and GPS POD data', () => {
    const model: DocumentPreviewModel = {
      kind: 'delivery_note',
      id: 42,
      backendId: 42,
      title: 'DELIVERY NOTE / POD',
      documentNumber: 'DN-0042',
      status: 'delivered',
      documentDate: '2026-12-10',
      currencyCode: 'ZMW',
      company: { name: 'Prime Educational Press', currency: 'ZMW' },
      counterparty: { roleLabel: 'Deliver To', name: 'Lusaka Boys Secondary School' },
      lines: [{ description: 'Exercise Books', quantity: 60, rate: 0, amount: 0 }],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      deliveryMeta: {
        driverName: 'Chanda Mwila',
        vehicleReg: 'BAF 1234',
        recipientName: 'Mr. Banda',
        invoiceNumber: 'INV-100',
        proof: {
          recipientName: 'Mr. Banda',
          signatureDataUrl: 'data:image/png;base64,abc',
          remarks: 'Received in good condition',
          gpsLatitude: -15.3875,
          gpsLongitude: 28.3228,
        },
      },
    };
    const mapped = mapPreviewModelToPrimeDoc(model);
    expect(mapped?.type).toBe('DELIVERY_NOTE');
    expect((mapped?.data as any).deliveryNoteNumber).toBe('DN-0042');
    expect((mapped?.data as any).driverName).toBe('Chanda Mwila');
    expect((mapped?.data as any).vehicleNo).toBe('BAF 1234');
    expect((mapped?.data as any).signatureDataUrl).toContain('data:image/png;base64,');
    expect((mapped?.data as any).pod.locationStamp).toEqual({ lat: -15.3875, lng: 28.3228 });
    expect(validateDocumentData('DELIVERY_NOTE', mapped?.data)).toEqual({ valid: true });
  });

  it.each([
    ['goods_receipt', 'GOODS_RECEIPT', 'Supplier', 'GRN-1'],
    ['purchase_requisition', 'PURCHASE_REQUISITION', 'Demand Source', 'PR-1'],
    ['vendor_credit', 'VENDOR_CREDIT', 'Vendor / Supplier', 'VC-1'],
    ['expense_claim', 'EXPENSE_CLAIM', 'Claimant', 'EXP-1'],
    ['journal_entry', 'JOURNAL_ENTRY', 'Source', 'JE-1'],
  ] as const)(
    'maps %s to %s so its preview uses the paginated PDF viewer',
    (kind, docType, roleLabel, number) => {
      const model: DocumentPreviewModel = {
        kind,
        id: 5,
        backendId: 5,
        title: number,
        documentNumber: number,
        status: 'posted',
        documentDate: '2026-12-01',
        currencyCode: 'ZMW',
        company: { name: 'Prime Printing', currency: 'ZMW' },
        counterparty: { roleLabel, name: 'Counterparty' },
        lines: [{ description: 'Line', quantity: 2, rate: 50, amount: 100 }],
        totals: { subtotal: 100, taxAmount: 0, total: 100 },
        journalEntryNumber: kind === 'journal_entry' ? number : undefined,
      };
      const mapped = mapPreviewModelToPrimeDoc(model);
      expect(mapped?.type).toBe(docType);
      expect((mapped?.data as any).number).toBe(number);
      expect((mapped?.data as any).documentTitle).toBe(number);
      expect((mapped?.data as any).backendId).toBe(5);
      expect(validateDocumentData(docType, mapped?.data).valid).toBe(true);
    },
  );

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

  it('forwards structured receiptMeta (single full, partial, multi-invoice, unallocated) and verification fields without fabricating K0.00 totals', () => {
    const full = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({
        verificationToken: 'tok-abc',
        documentHash: 'hash-123',
        sealedAt: '2026-06-01T10:00:00Z',
        receiptMeta: {
          paymentMethod: 'Bank Transfer',
          paymentReference: 'TXN-9988',
          depositAccountName: 'Main Bank Account',
          amountReceived: 46,
          amountApplied: 46,
          unallocatedAmount: 0,
          invoiceTotal: 46,
          remainingBalance: 0,
          allocations: [
            {
              invoiceNumber: 'INV-1002',
              invoiceDate: '2026-06-01',
              invoiceTotal: 46,
              allocatedAmount: 46,
              invoiceBalanceDue: 0,
              invoiceStatus: 'paid',
            },
          ],
        },
      }),
    );
    const fullData = full?.data as any;
    expect(fullData.amountReceived).toBe(46);
    expect(fullData.amountApplied).toBe(46);
    expect(fullData.invoiceTotal).toBe(46);
    expect(fullData.balanceDue).toBe(0);
    expect(fullData.account).toBe('Main Bank Account');
    expect(fullData.paymentReference).toBe('TXN-9988');
    expect(fullData.allocations).toHaveLength(1);
    expect(fullData.allocations[0].invoiceTotal).toBe(46);
    expect(fullData.verificationToken).toBe('tok-abc');
    expect(fullData.documentHash).toBe('hash-123');
    expect(fullData.sealedAt).toBe('2026-06-01T10:00:00Z');
    expect(validateDocumentData('RECEIPT', fullData)).toEqual({ valid: true });

    const partial = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({
        totals: { subtotal: 500, taxAmount: 0, total: 500, amountPaid: 500, balanceDue: 750 },
        receiptMeta: {
          paymentMethod: 'Mobile Money',
          amountReceived: 500,
          amountApplied: 500,
          unallocatedAmount: 0,
          invoiceTotal: 1250,
          remainingBalance: 750,
          allocations: [
            {
              invoiceNumber: 'INV-201',
              invoiceDate: '2026-06-02',
              invoiceTotal: 1250,
              allocatedAmount: 500,
              invoiceBalanceDue: 750,
              invoiceStatus: 'partially_paid',
            },
          ],
        },
      }),
    );
    const partialData = partial?.data as any;
    expect(partialData.balanceDue).toBe(750);
    expect(partialData.invoiceTotal).toBe(1250);
    expect(partialData.paymentStatus).toBe('PARTIALLY PAID');

    const multi = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({
        receiptMeta: {
          paymentMethod: 'Cash',
          amountReceived: 1500,
          amountApplied: 1200,
          unallocatedAmount: 300,
          invoiceTotal: 1800,
          remainingBalance: 600,
          allocations: [
            { invoiceNumber: 'INV-1', invoiceTotal: 800, allocatedAmount: 800, invoiceBalanceDue: 0 },
            { invoiceNumber: 'INV-2', invoiceTotal: 1000, allocatedAmount: 400, invoiceBalanceDue: 600 },
          ],
        },
      }),
    );
    const multiData = multi?.data as any;
    expect(multiData.allocations).toHaveLength(2);
    expect(multiData.unallocatedAmount).toBe(300);
    expect(multiData.paymentStatus).toBe('OVERPAID');

    const unallocated = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({
        receiptMeta: {
          paymentMethod: 'Bank Transfer',
          amountReceived: 250,
          amountApplied: 0,
          unallocatedAmount: 250,
          allocations: [],
        },
      }),
    );
    const unallocData = unallocated?.data as any;
    expect(unallocData.amountReceived).toBe(250);
    expect(unallocData.amountApplied).toBe(0);
    expect(unallocData.unallocatedAmount).toBe(250);
    expect(unallocData.invoiceTotal).toBeUndefined();
  });
});

describe('branch and department identity passthrough', () => {
  it('preserves branchId, branchName, branchCode, branchAccountCode, parentAddress, and parentPhone across INVOICE, RECEIPT, and POS_RECEIPT', () => {
    const invoiceModel: DocumentPreviewModel = {
      kind: 'invoice',
      id: 88,
      backendId: 88,
      title: 'INVOICE',
      documentNumber: 'INV-BR-088',
      status: 'open',
      documentDate: '2026-12-10',
      currencyCode: 'MWK',
      company: { name: 'Prime Printing', currency: 'K' },
      counterparty: {
        roleLabel: 'Bill To',
        id: 12,
        name: 'MANKHAMBA SECONDARY SCHOOL',
        address: "School's registered address",
        phone: '+265 999 100 200',
        parentAddress: "School's registered address",
        parentPhone: '+265 999 100 200',
        branchId: 2,
        branchName: 'Examination Department',
        branchCode: 'SCH-BR-002',
        branchAddress: 'Exam Wing Block B',
        branchPhone: '+265 999 100 202',
        branchAccountCode: 'SCH-BR-002',
        accountCode: 'CUST-0012',
      },
      lines: [{ description: 'Mock Exam Printing', quantity: 100, rate: 500, amount: 50000 }],
      totals: { subtotal: 50000, taxRate: 0, taxAmount: 0, total: 50000, amountPaid: 0, balanceDue: 50000 },
    };

    const mappedInv = mapPreviewModelToPrimeDoc(invoiceModel);
    expect(mappedInv?.type).toBe('INVOICE');
    expect((mappedInv?.data as any).branchId).toBe(2);
    expect((mappedInv?.data as any).branchName).toBe('Examination Department');
    expect((mappedInv?.data as any).branchCode).toBe('SCH-BR-002');
    expect((mappedInv?.data as any).branchAddress).toBe('Exam Wing Block B');
    expect((mappedInv?.data as any).branchPhone).toBe('+265 999 100 202');
    expect((mappedInv?.data as any).branchAccountCode).toBe('SCH-BR-002');
    expect((mappedInv?.data as any).parentAddress).toBe("School's registered address");
    expect((mappedInv?.data as any).parentPhone).toBe('+265 999 100 200');
    expect(validateDocumentData('INVOICE', mappedInv?.data)).toEqual({ valid: true });

    const mappedReceipt = mapPreviewModelToPrimeDoc(
      makeReceiptPreviewModel({
        counterparty: {
          roleLabel: 'Received From',
          id: 14,
          name: 'Science Department',
          accountRole: 'department',
          departmentName: 'Science Department',
          departmentCode: 'SCI-01',
          parentSchoolName: 'Kabwe National Secondary School',
          parentAddress: 'Plot 9, Education Rd',
          branchAccountCode: 'SCI-01',
        },
      }),
    );
    expect(mappedReceipt?.type).toBe('RECEIPT');
    expect((mappedReceipt?.data as any).parentSchoolName).toBe('Kabwe National Secondary School');
    expect((mappedReceipt?.data as any).parentAddress).toBe('Plot 9, Education Rd');
    expect((mappedReceipt?.data as any).branchAccountCode).toBe('SCI-01');
    expect(validateDocumentData('RECEIPT', mappedReceipt?.data)).toEqual({ valid: true });

    const posModel = makePosPreviewModel();
    posModel.counterparty = {
      roleLabel: 'Customer',
      id: 12,
      name: 'MANKHAMBA SECONDARY SCHOOL',
      branchId: 2,
      branchName: 'Examination Department',
      branchCode: 'SCH-BR-002',
      branchAccountCode: 'SCH-BR-002',
    };
    const mappedPos = mapPreviewModelToPrimeDoc(posModel);
    expect(mappedPos?.type).toBe('POS_RECEIPT');
    expect((mappedPos?.data as any).branchName).toBe('Examination Department');
    expect((mappedPos?.data as any).branchAccountCode).toBe('SCH-BR-002');
    expect(validateDocumentData('POS_RECEIPT', mappedPos?.data)).toEqual({ valid: true });
  });
});

describe('discount and other charges passthrough', () => {
  it('forwards discount, discountType, discountValue, and otherCharges onto INVOICE and QUOTATION print data', () => {
    const invModel: DocumentPreviewModel = {
      kind: 'invoice',
      id: 91,
      backendId: 91,
      title: 'INVOICE',
      documentNumber: 'INV-DISC-91',
      status: 'open',
      documentDate: '2026-12-16',
      currencyCode: 'MWK',
      company: { name: 'Prime Printing', currency: 'K' },
      counterparty: { roleLabel: 'Bill To', id: 1, name: 'Referred Co' },
      lines: [{ description: 'Flyers', quantity: 2, rate: 100, amount: 200 }],
      totals: {
        subtotal: 200,
        discount: 10,
        discountType: 'percent',
        discountValue: 5,
        otherCharges: 25,
        referralDiscountAmount: 10,
        taxRate: 16,
        taxAmount: 34.4,
        total: 249.4,
        amountPaid: 0,
        balanceDue: 249.4,
      },
    };
    const mapped = mapPreviewModelToPrimeDoc(invModel);
    expect(mapped?.type).toBe('INVOICE');
    expect((mapped?.data as any).subtotal).toBe(200);
    expect((mapped?.data as any).discount).toBe(10);
    expect((mapped?.data as any).discountType).toBe('percent');
    expect((mapped?.data as any).discountValue).toBe(5);
    expect((mapped?.data as any).otherCharges).toBe(25);
    expect((mapped?.data as any).total).toBe(249.4);
    expect(validateDocumentData('INVOICE', mapped?.data)).toEqual({ valid: true });
  });
});

