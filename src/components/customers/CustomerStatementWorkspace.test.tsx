import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  listCustomers: vi.fn(),
  getCustomerStatement: vi.fn(),
  listCustomerStatements: vi.fn(),
  listBranches: vi.fn(),
  openPrimePreview: vi.fn(),
  setCurrentView: vi.fn(),
  triggerShortcutNotice: vi.fn(),
  navigateByRecordReference: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    customers: [
      {
        id: '10',
        customerCode: 'CUST-0010',
        companyName: 'Lilongwe Girls Secondary',
        name: 'Bursar',
        email: 'bursar@lgs.mw',
        phone: '+265999111222',
        billingAddress: 'Area 3, Lilongwe',
        terms: 'Net 30',
        balance: 1500,
      },
    ],
    invoices: [],
    companyProfile: {
      name: 'Prime Printing Press',
      legalName: 'Prime Printing Press Ltd',
      address: 'Plot 12',
      cityStateZip: 'Lilongwe',
      phone: '+265888000111',
      ein: 'TPIN-12345',
      currency: 'K',
    },
    openPrimePreview: mocks.openPrimePreview,
    setCurrentView: mocks.setCurrentView,
    triggerShortcutNotice: mocks.triggerShortcutNotice,
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
  }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listCustomers: (...args: any[]) => mocks.listCustomers(...args),
    getCustomerStatement: (...args: any[]) => mocks.getCustomerStatement(...args),
    listCustomerStatements: (...args: any[]) => mocks.listCustomerStatements(...args),
  },
}));

vi.mock('../../services/v2Api', () => ({
  customerBranchApi: {
    list: (...args: any[]) => mocks.listBranches(...args),
  },
}));

vi.mock('../../services/recordNavigation', () => ({
  navigateByRecordReference: (...args: any[]) => mocks.navigateByRecordReference(...args),
}));

vi.mock('../../services/whatsappDelivery', () => ({
  generatePdfFileFromPrimeDoc: vi.fn(),
}));

vi.mock('../modals/SendDocumentModal', () => ({
  SendDocumentModal: () => null,
}));

import { CustomerStatementWorkspace } from './CustomerStatementWorkspace';

describe('CustomerStatementWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listCustomers.mockResolvedValue([
      {
        id: 10,
        customerCode: 'CUST-0010',
        companyName: 'Lilongwe Girls Secondary',
        name: 'Bursar',
        email: 'bursar@lgs.mw',
        phone: '+265999111222',
        billingAddress: 'Area 3, Lilongwe',
        terms: 'Net 30',
        balance: 1500,
        currencyCode: 'MWK',
      },
    ]);
    mocks.listBranches.mockResolvedValue({
      branches: [
        { id: 7, branchName: 'Science Dept', branchCode: 'SCI', address: '', phone: '', isBillingDefault: false, isActive: true },
      ],
    });
    mocks.listCustomerStatements.mockResolvedValue([
      {
        statementId: 99,
        statementScope: 'head_office',
        branchId: null,
        branchName: 'Head Office',
        statementDate: '2026-12-01',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        closingBalance: 1200,
        emailedAt: null,
      },
    ]);
    mocks.getCustomerStatement.mockResolvedValue({
      customerId: 10,
      customerName: 'Lilongwe Girls Secondary',
      customerCode: 'CUST-0010',
      currencyCode: 'MWK',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-15',
      statementType: 'individual',
      scope: 'head_office',
      hasBranches: true,
      accountLabel: 'Head Office',
      openingBalance: 500,
      closingBalance: 1500,
      totalInvoiced: 1200,
      totalPaid: 200,
      totalCredits: 0,
      aging: { current: 1000, days1To30: 500, days31To60: 0, days61To90: 0, daysOver90: 0 },
      lines: [
        {
          date: '2026-12-05',
          type: 'invoice',
          number: 'INV-0205',
          recordId: 205,
          recordType: 'invoice',
          description: 'Exam papers print run',
          charge: 1200,
          credit: 0,
          runningBalance: 1700,
        },
      ],
    });
  });

  it('renders live statement lines, branch controls, history, and handles archive/print/link actions', async () => {
    const onNavigateRecord = vi.fn();
    render(<CustomerStatementWorkspace layout="page" showHistory onNavigateRecord={onNavigateRecord} />);

    // Live transaction line rendered with clickable record number
    const invLink = await screen.findByRole('button', { name: /INV-0205/i });
    expect(invLink).toBeInTheDocument();
    expect(screen.getByText('Consolidated Institution Statement')).toBeInTheDocument();
    expect(screen.getByText('Statement History')).toBeInTheDocument();

    // Clicking record link navigates and notifies parent
    fireEvent.click(invLink);
    expect(onNavigateRecord).toHaveBeenCalledTimes(1);
    expect(mocks.navigateByRecordReference).toHaveBeenCalledWith(
      expect.objectContaining({ number: 'INV-0205', recordId: 205 })
    );

    // Clicking Print Statement opens Prime preview with ACCOUNT_STATEMENT payload
    fireEvent.click(screen.getByRole('button', { name: /Print Statement/i }));
    expect(mocks.openPrimePreview).toHaveBeenCalledWith(
      'ACCOUNT_STATEMENT',
      expect.objectContaining({
        statementNumber: 'STMT-CUST-0010',
        openingBalance: 500,
        closingBalance: 1500,
      }),
      expect.stringContaining('Lilongwe Girls Secondary')
    );

    // Clicking Archive Snapshot saves snapshot and reloads history
    fireEvent.click(screen.getByRole('button', { name: /Archive Snapshot/i }));
    await waitFor(() => {
      expect(mocks.getCustomerStatement).toHaveBeenCalledWith(
        10,
        expect.objectContaining({ saveSnapshot: true })
      );
    });
    expect(mocks.triggerShortcutNotice).toHaveBeenCalledWith(
      'Statement snapshot archived to history.',
      'success'
    );
  });
});
