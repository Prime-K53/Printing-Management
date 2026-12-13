/**
 * Receipt payment badge.
 *
 * The receipt renderer reads `label` for the status text and `tone` as the
 * colour passed through `monoText`, so `tone` must be a concrete colour value.
 * Statuses follow the commercial receipt contract already compared by the
 * renderer: PAID, PARTIALLY PAID, OVERPAID, plus cancelled/voided receipts.
 */

export interface ReceiptPaymentBadgeInput {
  paymentStatus?: string | null;
  status?: string | null;
  isCancelled?: boolean;
  cancelled?: boolean;
}

export interface ReceiptPaymentBadge {
  label: string;
  tone: string;
}

const TONE = {
  paid: '#10b981',
  partial: '#f59e0b',
  overpaid: '#6366f1',
  outstanding: '#ef4444',
  cancelled: '#64748b',
} as const;

export const resolveReceiptPaymentBadge = (
  input: ReceiptPaymentBadgeInput | null | undefined
): ReceiptPaymentBadge => {
  if (input?.isCancelled === true || input?.cancelled === true) {
    return { label: 'CANCELLED', tone: TONE.cancelled };
  }

  const status = String(input?.paymentStatus || input?.status || '').trim().toUpperCase();

  // Customer payment records post as POSTED; on the receipt document a
  // posted payment reads as RECEIVED (green), never the raw ledger status.
  if (status === 'POSTED' || status === 'RECEIVED') {
    return { label: 'RECEIVED', tone: TONE.paid };
  }
  if (status === 'PAID' || status === 'SETTLED') {
    return { label: 'PAID', tone: TONE.paid };
  }
  if (status === 'PARTIALLY PAID' || status === 'PARTIAL') {
    return { label: 'PARTIALLY PAID', tone: TONE.partial };
  }
  if (status === 'OVERPAID') {
    return { label: 'OVERPAID', tone: TONE.overpaid };
  }
  if (status === 'CANCELLED' || status === 'VOIDED' || status === 'VOID') {
    return { label: 'CANCELLED', tone: TONE.cancelled };
  }
  if (!status || status === 'UNPAID' || status === 'PENDING' || status === 'OPEN') {
    return { label: status || 'UNPAID', tone: TONE.outstanding };
  }

  // Unknown but present status: show it verbatim rather than inventing one.
  return { label: status, tone: TONE.outstanding };
};

export const buildReceiptAcknowledgement = (input?: {
  receiptNumber?: string;
  customerName?: string;
  amountReceived?: number;
  amount?: number;
  paymentMethod?: string;
  currency?: string;
  currencySymbol?: string;
  accountBalance?: number;
  isCancelled?: boolean;
  cancelled?: boolean;
  status?: string;
} | null): string => {
  if (!input) return '';
  const badge = resolveReceiptPaymentBadge(input);
  if (badge.label === 'CANCELLED') {
    return 'This payment receipt has been voided/cancelled and is no longer valid.';
  }
  const rawCurrency = String(input.currencySymbol || input.currency || '').trim();
  const currency = rawCurrency.toUpperCase() === 'MWK' ? 'K' : rawCurrency;
  const amount = Number(input.amountReceived ?? input.amount);
  const amountStr = Number.isFinite(amount)
    ? `${currency ? `${currency} ` : ''}${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '';
  const method = String(input.paymentMethod || '').trim();
  const parts = ['Received with thanks'];
  if (input.customerName) parts.push(`from ${String(input.customerName).trim()}`);
  if (amountStr) parts.push(`the sum of ${amountStr}`);
  if (method) parts.push(`via ${method}`);
  return `${parts.join(' ')}.`;
};