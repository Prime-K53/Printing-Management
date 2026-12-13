import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkspaceHubView } from './WorkspaceHubView';

const accountingState = {
  setCurrentView: vi.fn(),
  invoices: [
    { status: 'overdue', dueDate: '2025-01-01', balanceDue: 400 },
    { status: 'sent', dueDate: '2099-01-01', balanceDue: 250 },
  ],
  bills: [{ status: 'open' }],
  inventoryItems: [{ type: 'raw_material', onHand: 2, reorderPoint: 10 }],
  quickPrintJobs: [],
  examPapers: [],
  printingContracts: [],
};

let authPermissions: string[] = [];

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => accountingState,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ permissions: authPermissions }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  authPermissions = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, json: async () => ({}) }))
  );
});

describe('WorkspaceHubView', () => {
  it('renders hub breadcrumb, header summary from real counts, and centered module tiles', () => {
    const { container } = render(<WorkspaceHubView hubId="hub-customers-sales" />);

    const header = container.querySelector('.hub-header');
    const launcherStage = container.querySelector('.hub-launcher-stage');
    expect(header).not.toBeNull();
    expect(launcherStage).not.toBeNull();
    expect(header?.contains(screen.getByRole('heading', { name: 'Sales Command' }))).toBe(true);
    expect(header?.contains(screen.getByText(/Create quotes, track orders, and manage customer invoicing/))).toBe(true);

    expect(screen.getByRole('button', { name: 'Home' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Sales Command' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Hub activity summary')).toHaveTextContent(
      'Invoices & A/R: 1 overdue'
    );

    // Clicking Home navigates to dashboard
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('dashboard');

    // Clicking a module tile opens its existing module route
    fireEvent.click(screen.getByRole('button', { name: /^Quotations/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('quotes', undefined);

    // Clicking the actionable overdue badge opens Invoices filtered to open
    fireEvent.click(
      screen.getByRole('button', { name: 'View 1 overdue invoices in Invoices & A/R' })
    );
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('invoices', {
      tab: 'invoices',
      filter: 'open',
    });

    // Payments is a standalone tile/view (not invoices?tab=payments)
    fireEvent.click(screen.getByRole('button', { name: /^Payments/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('payments', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Credit Memos/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('credit-memos', undefined);
  });

  it('renders Customers hub with Customer Center, Vendor Center, and Customer Statements', () => {
    render(<WorkspaceHubView hubId="hub-customers" />);

    expect(screen.getByRole('heading', { name: 'Customers Command' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Customer Center/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('customers', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Vendor Center/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('vendors', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Customer Statements/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('customer-statement', undefined);
  });

  it('renders Operations tiles that open standalone module views', () => {
    authPermissions = ['smart_ops:read'];
    render(<WorkspaceHubView hubId="hub-operations" />);

    expect(screen.getByRole('heading', { name: 'Operations Command' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Smart Operations/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Marketing Messages/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('marketing-messages', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Cashier Shift/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('cashier-shift', undefined);
  });

  it('routes standalone purchasing tiles and Expenses cleanly', () => {
    render(<WorkspaceHubView hubId="hub-purchasing-suppliers" />);

    fireEvent.click(screen.getByRole('button', { name: /^Purchase Orders/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('purchase-orders', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Auto-Replenish/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('auto-replenish', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Requisitions/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('requisitions', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Goods Receipts/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('goods-receipts', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Bill Payments/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('bill-payments', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Vendor Credits/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('vendor-credits', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Expenses\b/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('expenses', undefined);

    fireEvent.click(screen.getByRole('button', { name: /^Expense Claims\b/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('finance-controls', {
      tab: 'expenses',
    });
  });

  it('hides unauthorized tiles and renders restricted state when user has no hub access', () => {
    authPermissions = ['invoices:read'];
    const { rerender } = render(<WorkspaceHubView hubId="hub-customers-sales" />);

    expect(screen.getByRole('button', { name: /^Invoices & A\/R/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sales Orders/ })).toBeNull();

    rerender(<WorkspaceHubView hubId="hub-administration" />);
    expect(
      screen.getByRole('heading', { name: /Access restricted for Administration/ })
    ).toBeInTheDocument();
  });
});
