import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ExpensesView } from './ExpensesView';

const accountingMock = {
  companyProfile: { currency: 'MWK' },
  vendors: [{ id: '12', companyName: 'Escom Power Utility' }],
  setCurrentView: vi.fn(),
  setIsEnterBillOpen: vi.fn(),
  setIsOcrScannerOpen: vi.fn(),
  showTransactionSuccess: vi.fn(),
  triggerShortcutNotice: vi.fn(),
};

const listBankTransactionsMock = vi.fn();
const listBankAccountsMock = vi.fn();
const listBillsMock = vi.fn();
const listExpenseClaimsMock = vi.fn();
const recordExpenseOrCheckMock = vi.fn();
const voidBankTransactionMock = vi.fn();
const listAccountsMock = vi.fn();

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => accountingMock,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
  }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listBankTransactions: (...args: any[]) => listBankTransactionsMock(...args),
    listBankAccounts: (...args: any[]) => listBankAccountsMock(...args),
    listBills: (...args: any[]) => listBillsMock(...args),
    listExpenseClaims: (...args: any[]) => listExpenseClaimsMock(...args),
    recordExpenseOrCheck: (...args: any[]) => recordExpenseOrCheckMock(...args),
    voidBankTransaction: (...args: any[]) => voidBankTransactionMock(...args),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  ACCOUNTING_UPDATED_EVENT: 'pms:accounting-updated',
  accountingApi: {
    listAccounts: (...args: any[]) => listAccountsMock(...args),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  listBankTransactionsMock.mockResolvedValue([
    {
      id: 101,
      bankAccountId: 1,
      accountName: 'Main Operating Bank',
      date: '2026-06-15',
      type: 'Debit',
      refNumber: 'EXP-101',
      payee: 'Escom Power Utility',
      memo: 'Press electricity June',
      amount: -85000,
      status: 'posted',
      offsetAccountId: 610,
      offsetAccountName: 'Utilities Expense',
      journalTxnId: 77,
    },
    {
      id: 102,
      bankAccountId: 1,
      accountName: 'Main Operating Bank',
      date: '2026-06-14',
      type: 'Deposit',
      refNumber: 'DEP-200',
      payee: 'Client Deposit',
      memo: 'Should not appear in expenses',
      amount: 120000,
      status: 'posted',
    },
  ]);
  listBankAccountsMock.mockResolvedValue([
    {
      id: 1,
      glAccountId: 1010,
      accountCode: '1010',
      accountName: 'Main Operating Bank',
      glBalance: 1500000,
    },
  ]);
  listAccountsMock.mockResolvedValue([
    { id: 610, code: '6100', name: 'Utilities Expense', account_type: 'Expense', is_active: 1 },
    { id: 620, code: '6200', name: 'Office Supplies', account_type: 'Expense', is_active: 1 },
  ]);
  listBillsMock.mockResolvedValue([
    {
      id: 201,
      billNumber: 'BILL-201',
      vendorId: 8,
      vendorName: 'Malawi Paper Supply',
      billDate: '2026-06-10',
      dueDate: '2026-07-10',
      total: 240000,
      balanceDue: 240000,
      status: 'open',
      memo: 'A3 Bond Stock',
    },
  ]);
  listExpenseClaimsMock.mockResolvedValue([
    {
      id: 301,
      claimNumber: 'EXP-0001',
      claimDate: '2026-06-12',
      claimantName: 'Chisomo Banda',
      category: 'travel',
      expenseAccountId: 620,
      expenseAccountName: 'Office Supplies',
      bankAccountName: 'Main Operating Bank',
      amount: 15000,
      status: 'reimbursed',
      description: 'Urgent toner courier',
    },
  ]);
  recordExpenseOrCheckMock.mockResolvedValue({
    id: 105,
    refNumber: 'EXP-105',
    checkNumber: 'EXP-105',
  });
});

describe('ExpensesView', () => {
  it('renders unified direct expenses, vendor bills, and expense claims without deposits', async () => {
    render(<ExpensesView />);

    await waitFor(() => {
      expect(screen.getAllByText('Escom Power Utility').length).toBeGreaterThan(0);
    });

    expect(screen.getAllByText('Malawi Paper Supply').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Chisomo Banda').length).toBeGreaterThan(0);
    expect(screen.queryByText('Client Deposit')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Expenses' })).toBeInTheDocument();
  });

  it('submits a direct multi-line expense through recordExpenseOrCheck', async () => {
    render(<ExpensesView />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Record Expense/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Record Expense/i }));

    // Payment Method must be chosen explicitly (no auto-default account).
    fireEvent.change(screen.getByLabelText('Payment Method'), { target: { value: '1010' } });
    fireEvent.change(screen.getByPlaceholderText(/Type payee or pick supplier/i), {
      target: { value: 'City Water Board' },
    });
    fireEvent.change(screen.getByLabelText('Line amount 1'), {
      target: { value: '42500' },
    });
    fireEvent.change(screen.getByLabelText('Line memo 1'), {
      target: { value: 'June water bill' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Record & Post Expense/i }));

    await waitFor(() => {
      expect(recordExpenseOrCheckMock).toHaveBeenCalledTimes(1);
    });

    const [payload] = recordExpenseOrCheckMock.mock.calls[0];
    expect(payload).toMatchObject({
      bankGlAccountId: 1010,
      payee: 'City Water Board',
      txnType: 'Debit',
      lines: [
        {
          accountId: 610,
          amount: 42500,
          memo: 'June water bill',
        },
      ],
    });
  });

  it('links to Expense Claims tab in Finance Controls when clicking Expense Claims', async () => {
    render(<ExpensesView />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Expense Claims/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Expense Claims/i }));
    expect(accountingMock.setCurrentView).toHaveBeenCalledWith('finance-controls', {
      tab: 'expenses',
    });
  });
});
