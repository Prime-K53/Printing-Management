import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AdvanceDetailResponse, AdvanceRecord } from '../../services/customerAdvancesApi';
import { AdvanceDetailsWorkspace } from './AdvanceDetailsWorkspace';

/**
 * Advance Payment Workspace tests.
 *
 * The workspace mirrors the Quotation workspace design: a document-header
 * surface plus stacked panels (no tab bar), so every section — balance
 * buckets with the exact-money breakdown, allocations, journals, activity,
 * customer/receipt/linked-document sidebar panels — is visible at once.
 * Covers: stacked-panel rendering, breakdown figures, bucket/customer
 * navigation, allocation reversal actions, reversed-status gating of the
 * Send action, and the audit-permission gate on the Activity panel.
 */

const mocks = vi.hoisted(() => ({
  setCurrentView: vi.fn(),
  triggerShortcutNotice: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    setCurrentView: mocks.setCurrentView,
    triggerShortcutNotice: mocks.triggerShortcutNotice,
  }),
}));

vi.mock('../../services/documentsApi', () => ({
  documentsApi: { getDocumentPreview: vi.fn() },
}));

function makeAdvance(overrides: Partial<AdvanceRecord> = {}): AdvanceRecord {
  return {
    id: 42,
    advanceNumber: 'ADV-1002',
    customerId: 9,
    customerName: 'Lusaka Boys Secondary School',
    customerAccountRole: 'standalone',
    departmentCode: null,
    departmentCustomerId: 9,
    parentSchoolCustomerId: null,
    parentSchoolName: null,
    receivingBranchId: null,
    receivingBranchName: null,
    receivingBranchCode: null,
    sourceType: 'quote',
    sourceId: 301,
    sourceNumber: 'EST-PEP-301',
    paymentDate: '2026-12-22',
    paymentMethod: 'Cash',
    referenceNumber: null,
    depositToAccountId: 11,
    depositToAccountName: 'Main Cash',
    liabilityAccountId: 22,
    originalLiabilityAccountId: 22,
    reclassifiedToAccountId: null,
    reclassificationJournalTxnId: null,
    liabilityAccountCode: '2320',
    liabilityAccountName: 'Customer Advances Liability',
    currencyCode: 'MWK',
    exchangeRate: '1',
    amount: 3600,
    amount4: '3600.0000',
    allocatedAmount: 0,
    allocatedAmount4: '0.0000',
    refundedAmount: 0,
    refundedAmount4: '0.0000',
    availableBalance: 3600,
    availableBalance4: '3600.0000',
    reservedRefundAmount: 0,
    refundableBalance: 3600,
    status: 'posted',
    supportingEvidenceNote: null,
    supportingEvidenceUrl: null,
    externalPaymentReference: null,
    description: null,
    relatedQuoteId: null,
    relatedQuoteNumber: null,
    relatedSalesOrderId: null,
    relatedSalesOrderNumber: null,
    relatedContractId: null,
    relatedContractNumber: null,
    relatedPrintingJobId: null,
    relatedPrintingJobNumber: null,
    relatedInvoiceId: null,
    relatedInvoiceNumber: null,
    memo: null,
    journalTxnId: 501,
    bankTxnId: null,
    createdByUserId: 1,
    createdByUsername: 'admin',
    reversedAt: null,
    reversedByUsername: null,
    reversalReason: null,
    reversalJournalTxnId: null,
    createdAt: '2026-12-22T17:27:00Z',
    updatedAt: '2026-12-22T17:27:00Z',
    ...overrides,
  };
}

function makeDetail(overrides: Partial<AdvanceDetailResponse> = {}): AdvanceDetailResponse {
  return {
    advance: makeAdvance(),
    buckets: [
      {
        docType: 'quote',
        docId: 301,
        docNumber: 'EST-PEP-301',
        received: 3600,
        allocated: 0,
        transferredOut: 0,
        transferredIn: 0,
        pendingTransferOut: 0,
        available: 3600,
      },
    ],
    allocations: [],
    transfers: [],
    refunds: [],
    journalEntries: [],
    auditEvents: [],
    attachments: [],
    ...overrides,
  };
}

function renderWorkspace(
  ui: Partial<React.ComponentProps<typeof AdvanceDetailsWorkspace>> = {},
  detail: AdvanceDetailResponse | null = makeDetail(),
) {
  return render(
    <AdvanceDetailsWorkspace
      detail={detail}
      recordHint={null}
      loading={false}
      onBack={vi.fn()}
      onRefresh={vi.fn()}
      onPrint={vi.fn()}
      onSend={vi.fn()}
      {...ui}
    />,
  );
}

describe('AdvanceDetailsWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the quotation-style stacked panels all at once (no tabs)', () => {
    renderWorkspace();

    expect(screen.getByTestId('advance-details-workspace')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'ADV-1002' })).toBeInTheDocument();
    expect(screen.getByText('Posted')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /customer advances/i })).toBeInTheDocument();

    // Left column ledgers
    expect(screen.getByText('Balance buckets')).toBeInTheDocument();
    expect(screen.getByText('Allocations & reversals')).toBeInTheDocument();
    expect(screen.getByText('Accounting entries')).toBeInTheDocument();
    expect(screen.getByText('Activity')).toBeInTheDocument();

    // Right column panels
    expect(screen.getByText('Customer')).toBeInTheDocument();
    expect(screen.getByText('Open Customer Centre')).toBeInTheDocument();
    expect(screen.getByText('Receipt & accounting details')).toBeInTheDocument();
    expect(screen.getByText('Linked documents')).toBeInTheDocument();
    expect(screen.getByText('Transfers & refunds')).toBeInTheDocument();
    expect(screen.getByText('Supporting evidence')).toBeInTheDocument();

    // Header lifecycle actions
    expect(screen.getByRole('button', { name: /^refresh$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^print$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^download$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send receipt/i })).toBeInTheDocument();
  });

  it('shows the exact-money balance breakdown and navigates from the bucket', () => {
    renderWorkspace();

    expect(screen.getByText('Original advance')).toBeInTheDocument();
    expect(screen.getByText('Allocated to invoices')).toBeInTheDocument();
    expect(screen.getByText('Available balance')).toBeInTheDocument();
    expect(screen.getAllByText(/K3,600\.00/).length).toBeGreaterThan(0);

    // Bucket document number is a navigable link to the quotation.
    fireEvent.click(screen.getAllByText('EST-PEP-301')[0]);
    expect(mocks.setCurrentView).toHaveBeenCalledWith('quotes');
  });

  it('wires allocation reverse / reallocate actions when permitted', () => {
    const onReverseAllocation = vi.fn();
    const onReallocate = vi.fn();
    const detail = makeDetail({
      allocations: [
        {
          id: 7,
          advanceId: 42,
          customerId: 9,
          destinationType: 'invoice',
          invoiceId: 88,
          invoiceNumber: 'INV-2026-001',
          invoiceStatus: 'sent',
          invoiceBalanceDue: 0,
          entryType: 'allocation',
          reversesAllocationId: null,
          isReversed: false,
          amount: 1000,
          sourceDocType: 'quote',
          sourceDocId: 301,
          journalTxnId: 601,
          journalEntryNumber: 'JE-601',
          reason: null,
          createdByUsername: 'admin',
          createdAt: '2026-12-22T18:00:00Z',
        },
      ],
      advance: makeAdvance({ allocatedAmount: 1000, availableBalance: 2600, status: 'partially_allocated' }),
    });

    renderWorkspace({ canReverseAllocation: true, onReverseAllocation, onReallocate }, detail);

    fireEvent.click(screen.getByRole('button', { name: /reallocate/i }));
    expect(onReallocate).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));

    fireEvent.click(screen.getByRole('button', { name: /^reverse$/i }));
    expect(onReverseAllocation).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  });

  it('hides Send Receipt for a reversed advance and the Activity panel without audit permission', () => {
    const detail = makeDetail({
      advance: makeAdvance({
        status: 'reversed',
        reversedAt: '2026-12-23T09:00:00Z',
        reversedByUsername: 'admin',
        reversalReason: 'Duplicate receipt',
      }),
    });

    renderWorkspace({ canViewAudit: false }, detail);

    expect(screen.queryByRole('button', { name: /send receipt/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Activity')).not.toBeInTheDocument();
    expect(screen.getByText('Reversal reason')).toBeInTheDocument();
    expect(screen.getByText('Duplicate receipt')).toBeInTheDocument();
  });

  it('renders the not-found state with a back action', () => {
    const onBack = vi.fn();
    renderWorkspace({ onBack }, null);

    expect(screen.getByText('Advance receipt not found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /customer advances/i }));
    expect(onBack).toHaveBeenCalled();
  });
});
