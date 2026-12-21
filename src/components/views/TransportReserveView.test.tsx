import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { mockHasPermission, mockGetDashboard, mockListCategories, mockGetSettings, mockGetLinkOptions, mockListExpenses, mockListLedger, mockGetReconciliation } =
  vi.hoisted(() => ({
    mockHasPermission: vi.fn(),
    mockGetDashboard: vi.fn(),
    mockListCategories: vi.fn(),
    mockGetSettings: vi.fn(),
    mockGetLinkOptions: vi.fn(),
    mockListExpenses: vi.fn(),
    mockListLedger: vi.fn(),
    mockGetReconciliation: vi.fn(),
  }));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Educational Press', currency: 'MWK' },
    triggerShortcutNotice: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'admin', displayName: 'Admin User' },
    hasPermission: (perm: string) => mockHasPermission(perm),
  }),
}));

vi.mock('../../services/transportReserveApi', () => ({
  transportReserveApi: {
    getDashboard: () => mockGetDashboard(),
    listCategories: () => mockListCategories(),
    getSettings: () => mockGetSettings(),
    getLinkOptions: () => mockGetLinkOptions(),
    listExpenses: () => mockListExpenses(),
    listLedger: () => mockListLedger(),
    getReconciliation: () => mockGetReconciliation(),
    getReport: vi.fn().mockResolvedValue({ rows: [] }),
    exportReportExcel: vi.fn(),
  },
}));

vi.mock('../../pdf/transportReservePdf', () => ({
  exportTransportReserveReportPdf: vi.fn(),
}));

import { TransportReserveView } from './TransportReserveView';

const sampleDashboard = {
  currency: 'MWK',
  settings: {
    companyId: 1,
    reservePercentage: 3,
    effectiveDate: '2026-11-01',
    isShortfallActive: true,
    lastShortfallNotifiedAt: '2026-11-20T10:00:00Z',
    lastShortfallBalance: -5000,
    updatedBy: 1,
    updatedByUsername: 'admin',
    updatedAt: '2026-11-01T08:00:00Z',
  },
  summary: {
    totalContributions: 30000,
    totalReversals: 0,
    netContributions: 30000,
    totalManualAdditions: 0,
    totalManualCreditAdjustments: 0,
    totalManualDebitAdjustments: 0,
    netManualAdjustments: 0,
    totalApprovedExpenses: 35000,
    availableBalance: -5000,
    isShortfall: true,
    shortfallAmount: 5000,
    pendingApprovalCount: 1,
    pendingApprovalAmount: 2500,
    approvedExpenseCount: 1,
    rejectedExpenseCount: 0,
  },
  monthlyTrend: [
    { month: '2026-11', contributions: 30000, reversals: 0, netContributions: 30000, manualAdditions: 0, expenses: 35000, netChange: -5000 },
  ],
  categoryBreakdown: [
    { categoryId: 1, categoryName: 'Fuel', count: 1, totalAmount: 35000 },
  ],
  pendingExpenses: [
    {
      id: 11,
      expenseNumber: 'TR-EXP-000002',
      expenseDate: '2026-11-21',
      categoryId: 1,
      categoryName: 'Fuel',
      amount: 2500,
      description: 'Fuel for school delivery',
      vendorId: null,
      vendorName: null,
      transporterName: 'Total Station',
      purchaseOrderId: null,
      poNumber: null,
      billId: null,
      billNumber: null,
      salesOrderId: null,
      salesOrderNumber: null,
      deliveryNoteId: null,
      deliveryNumber: null,
      referenceNumber: 'INV-F1',
      status: 'pending' as const,
      createdBy: 2,
      createdByUsername: 'bookkeeper',
      submittedAt: '2026-11-21T09:00:00Z',
      approvedBy: null,
      approvedByUsername: null,
      approvedAt: null,
      approvedWithShortfall: false,
      rejectedBy: null,
      rejectedByUsername: null,
      rejectedAt: null,
      rejectionReason: null,
      notes: null,
      attachmentCount: 0,
      createdAt: '2026-11-21T09:00:00Z',
      updatedAt: '2026-11-21T09:00:00Z',
    },
  ],
  recentTransactions: [
    {
      id: 1,
      txnReference: 'TRF-000001',
      txnDate: '2026-11-12',
      txnType: 'sales_contribution' as const,
      direction: 'credit' as const,
      amount: 30000,
      signedAmount: 30000,
      runningBalance: 30000,
      description: 'Transport reserve (3%) from Sales Invoice INV-1001',
      ratePercent: 3,
      invoiceSubtotalExclTax: 1000000,
      invoiceId: 10,
      invoiceNumber: 'INV-1001',
      customerName: 'Lilongwe Buyers',
      creditMemoId: null,
      creditNumber: null,
      transportExpenseId: null,
      expenseNumber: null,
      reversedLedgerId: null,
      sourceType: 'invoice',
      sourceId: 10,
      sourceReference: 'INV-1001',
      reason: null,
      createdBy: 1,
      createdByUsername: 'admin',
      createdAt: '2026-11-12T08:00:00Z',
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockHasPermission.mockReturnValue(true);
  mockGetDashboard.mockResolvedValue(sampleDashboard);
  mockListCategories.mockResolvedValue({
    categories: [
      { id: 1, name: 'Fuel', description: 'Fuel purchases', isDefault: true, isActive: true, sortOrder: 10, usageCount: 1, createdAt: '', updatedAt: '' },
    ],
  });
  mockGetSettings.mockResolvedValue({
    settings: sampleDashboard.settings,
    history: [
      { id: 1, previousPercentage: 0, newPercentage: 3, effectiveDate: '2026-11-01', notes: 'Initial rate', changedBy: 1, changedByUsername: 'admin', createdAt: '2026-11-01T08:00:00Z' },
    ],
  });
  mockGetLinkOptions.mockResolvedValue({ vendors: [], purchaseOrders: [], bills: [], salesOrders: [], deliveryNotes: [] });
  mockListExpenses.mockResolvedValue({
    expenses: sampleDashboard.pendingExpenses,
    pagination: { total: 1, limit: 25, offset: 0, hasMore: false },
    totals: { pendingAmount: 2500, approvedAmount: 35000, rejectedAmount: 0 },
  });
  mockListLedger.mockResolvedValue({
    entries: sampleDashboard.recentTransactions,
    pagination: { total: 1, limit: 25, offset: 0, hasMore: false },
    summary: sampleDashboard.summary,
  });
  mockGetReconciliation.mockResolvedValue({
    currency: 'MWK',
    settings: sampleDashboard.settings,
    ledgerIntegrity: {
      authoritativeBalance: -5000,
      latestRunningBalance: -5000,
      componentCalculatedBalance: -5000,
      variance: 0,
      isBalanced: true,
    },
    expenseReconciliation: {
      approvedExpensesTotal: 35000,
      ledgerExpensesTotal: 35000,
      approvedMissingLedgerCount: 0,
      variance: 0,
      isBalanced: true,
    },
    salesSummary: {
      eligibleInvoiceCount: 1,
      eligibleSubtotalExclTaxBase: 1000000,
      contributedInvoiceCount: 1,
      postedGrossContributions: 30000,
      postedReversals: 0,
      netSalesContributions: 30000,
      discrepancyCount: 0,
    },
    rows: [
      {
        invoiceId: 10,
        invoiceNumber: 'INV-1001',
        invoiceDate: '2026-11-12',
        customerId: 5,
        customerName: 'Lilongwe Buyers',
        invoiceStatus: 'sent',
        subtotalExclTaxBase: 1000000,
        contributionTxnRef: 'TRF-000001',
        ratePercent: 3,
        expectedContribution: 30000,
        postedContribution: 30000,
        reversedAmount: 0,
        netContribution: 30000,
        status: 'matched',
        discrepancies: [],
      },
    ],
    pagination: { total: 1, limit: 50, offset: 0, hasMore: false },
  });
});

describe('TransportReserveView', () => {
  it('renders shortfall alert banner, KPI summary tiles, pending queue, and admin actions', async () => {
    render(<TransportReserveView />);

    await waitFor(() => {
      expect(screen.getByText('Transport Reserve & Allocation')).toBeInTheDocument();
    });

    // Tab bar clears the header above and KPI row below by the page gap (16px);
    // ContentReveal wrapper blocks PageShell gap
    expect(screen.getByRole('tablist')).toHaveClass('mt-4', 'mb-4');
    expect(screen.getByText(/Transport Reserve Shortfall Detected/i)).toBeInTheDocument();
    expect(screen.getByText('TR-EXP-000002')).toBeInTheDocument();
    expect(screen.getByText('TRF-000001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Manual Fund Entry/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approve/i })).toBeInTheDocument();
  });

  it('hides admin-only actions for Accountant/Bookkeeper while allowing expense recording', async () => {
    mockHasPermission.mockImplementation((perm: string) =>
      perm === 'transport_reserve:read' || perm === 'transport_reserve:write'
    );

    render(<TransportReserveView />);

    await waitFor(() => {
      expect(screen.getByText('Transport Reserve & Allocation')).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /Record Transport Expense/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manual Fund Entry/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Approve$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Reserve Settings/i })).not.toBeInTheDocument();
  });

  it('renders the internal Reconciliation tab with ledger integrity, expense parity, and invoice rows', async () => {
    render(<TransportReserveView />);

    await waitFor(() => {
      expect(screen.getByText('Transport Reserve & Allocation')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Reconciliation/i }));
    await waitFor(() => {
      expect(screen.getByText(/Sales Invoice & Reserve Reconciliation/i)).toBeInTheDocument();
    });
    expect(screen.getByText('INV-1001')).toBeInTheDocument();
    expect(screen.getByText('Lilongwe Buyers')).toBeInTheDocument();
  });
});
