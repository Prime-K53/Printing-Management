import { describe, expect, it } from 'vitest';
import { resolveReceiptPaymentBadge } from './receiptCalculationService';

describe('resolveReceiptPaymentBadge', () => {
  it('shows a posted customer payment as RECEIVED in green', () => {
    expect(resolveReceiptPaymentBadge({ status: 'posted' })).toEqual({
      label: 'RECEIVED',
      tone: '#10b981',
    });
    expect(resolveReceiptPaymentBadge({ paymentStatus: 'POSTED' }).label).toBe('RECEIVED');
    expect(resolveReceiptPaymentBadge({ status: 'RECEIVED' }).label).toBe('RECEIVED');
  });

  it('keeps PAID/PARTIALLY PAID settlement labels unchanged', () => {
    expect(resolveReceiptPaymentBadge({ status: 'PAID' }).label).toBe('PAID');
    expect(resolveReceiptPaymentBadge({ paymentStatus: 'PARTIALLY PAID' }).label).toBe('PARTIALLY PAID');
  });

  it('keeps cancelled/voided receipts cancelled', () => {
    expect(resolveReceiptPaymentBadge({ status: 'voided' }).label).toBe('CANCELLED');
    expect(resolveReceiptPaymentBadge({ isCancelled: true }).label).toBe('CANCELLED');
  });
});
