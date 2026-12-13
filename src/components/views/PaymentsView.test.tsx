import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const accountingState = {
  companyProfile: { currency: 'K' },
  triggerShortcutNotice: vi.fn(),
  setCurrentView: vi.fn(),
  openDocumentPreview: vi.fn(),
  setIsReceivePaymentOpen: vi.fn(),
};

let authPermissions: string[] = ['invoices:read'];

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => accountingState,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, role: 'Accountant' },
    authenticated: true,
    permissions: authPermissions,
    hasPermission: (perm: string) => authPermissions.includes(perm),
  }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listPayments: vi.fn(async () => [
      {
        id: 1,
        paymentNumber: 'PMT-001',
        customerId: 5,
        customerName: 'St. Mary School',
        paymentDate: '2026-06-01',
        paymentMethod: 'Bank Transfer',
        depositAccountId: 10,
        depositAccountName: 'Main Bank',
        amount: 1000,
        isVoided: false,
        allocations: [{ invoiceId: 2, invoiceNumber: 'INV-2', amount: 600 }],
        createdBy: 'kabweb',
        createdAt: '2026-06-01T00:00:00.000Z',
      },
    ]),
    getReceiptWorkspace: vi.fn(async () => null),
    voidPayment: vi.fn(async () => undefined),
  },
}));

vi.mock('../../services/documentsApi', () => ({
  documentsApi: {
    getDocumentPreview: vi.fn(async () => ({})),
  },
}));

import { PaymentsView } from './PaymentsView';

beforeEach(() => {
  vi.clearAllMocks();
  authPermissions = ['invoices:read'];
});

describe('PaymentsView', () => {
  it('renders the standalone payments workspace (not the invoices ledger)', async () => {
    render(<PaymentsView />);

    expect(screen.getByRole('heading', { name: 'Payments' })).toBeInTheDocument();
    expect(screen.queryByText('Invoices & Accounts Receivable (A/R)')).toBeNull();

    expect(await screen.findByText('PMT-001')).toBeInTheDocument();
    // No write permission → no Record Payment action
    expect(screen.queryByRole('button', { name: /Record Payment/ })).toBeNull();
  });

  it('offers Record Payment via the global receive-payment modal to writers', async () => {
    authPermissions = ['invoices:read', 'invoices:write'];
    render(<PaymentsView />);

    const recordButton = await screen.findByRole('button', { name: /Record Payment/ });
    fireEvent.click(recordButton);
    expect(accountingState.setIsReceivePaymentOpen).toHaveBeenCalledWith(true);
  });
});
