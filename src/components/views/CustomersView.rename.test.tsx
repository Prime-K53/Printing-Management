import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => {
  const customerRecord = {
    id: 42,
    customerCode: 'CUST-0042',
    companyName: 'Customer A',
    name: 'Customer A',
    customerType: 'business',
    email: 'a@example.com',
    phone: '0999000111',
    billingAddress: 'Plot 1',
    shippingAddress: 'Plot 1',
    terms: 'Net 30',
    creditLimit: 5000,
    balance: 250,
    unappliedCredits: 0,
    isTaxExempt: false,
    taxExemptionValid: false,
    resellerPermitNumber: null,
    resellerPermitExpiry: null,
    customerStatus: 'active',
    currencyCode: 'MWK',
    notes: '',
    isActive: true,
    isWalkIn: false,
    taxRegistrationNumber: null,
    taxJurisdiction: null,
    exemptionCertificateNumber: null,
    exemptionCertificateExpiryDate: null,
    withholdingTaxClassification: null,
  };

  return {
    customerRecord,
    listCustomers: vi.fn(),
    listInvoices: vi.fn(),
    listResellerPermits: vi.fn(),
    getCustomerCreditProfile: vi.fn(),
    listUnappliedPayments: vi.fn(),
    listCustomerStatements: vi.fn(),
    updateCustomer: vi.fn(),
    triggerShortcutNotice: vi.fn(),
    openDocumentPreview: vi.fn(),
    setCurrentView: vi.fn(),
    setIsNewCustomerOpen: vi.fn(),
  };
});

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Printing Press', currency: 'K' },
    setCurrentView: mocks.setCurrentView,
    triggerShortcutNotice: mocks.triggerShortcutNotice,
    openDocumentPreview: mocks.openDocumentPreview,
    setIsNewCustomerOpen: mocks.setIsNewCustomerOpen,
    activeFinancialYear: null,
    setActiveFinancialYearId: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime Printing Press', slug: 'prime', role: 'Administrator' },
    hasPermission: () => true,
    authenticated: true,
    permissions: ['customers:read', 'customers:write', 'invoices:read', 'attachments:read'],
  }),
}));

vi.mock('../../hooks/useResponsiveHeader', () => ({
  useResponsiveHeader: () => ({ width: 1280, isMobile: false, isTablet: false, isDesktop: true }),
}));

vi.mock('../../services/commercialApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/commercialApi')>();
  return {
    ...actual,
    commercialApi: {
      ...actual.commercialApi,
      listCustomers: (...args: any[]) => mocks.listCustomers(...args),
      listInvoices: (...args: any[]) => mocks.listInvoices(...args),
      listResellerPermits: (...args: any[]) => mocks.listResellerPermits(...args),
      getCustomerCreditProfile: (...args: any[]) => mocks.getCustomerCreditProfile(...args),
      listUnappliedPayments: (...args: any[]) => mocks.listUnappliedPayments(...args),
      listCustomerStatements: (...args: any[]) => mocks.listCustomerStatements(...args),
      updateCustomer: (...args: any[]) => mocks.updateCustomer(...args),
    },
  };
});

vi.mock('../../services/documentsApi', () => ({
  documentsApi: {
    listAttachments: vi.fn().mockResolvedValue([]),
    getDocumentPreview: vi.fn(),
  },
}));

vi.mock('../../services/v2Api', () => ({
  customerBranchApi: {
    list: vi.fn().mockResolvedValue({ branches: [] }),
  },
}));

vi.mock('../../services/excelApi', () => ({
  excelApi: { exportEntity: vi.fn() },
}));

vi.mock('../../services/whatsappDelivery', () => ({
  generatePdfFileFromPrimeDoc: vi.fn(),
}));

vi.mock('../customers/CustomerContactsTab', () => ({
  CustomerContactsTab: () => null,
}));
vi.mock('../customers/CustomerBranchesTab', () => ({
  CustomerBranchesTab: () => null,
}));
vi.mock('../notifications/CustomerCommunicationHistoryPanel', () => ({
  CustomerCommunicationHistoryPanel: () => null,
}));
vi.mock('../modals/SecureUploadModal', () => ({
  SecureUploadModal: () => null,
}));
vi.mock('../modals/SendDocumentModal', () => ({
  SendDocumentModal: () => null,
}));
vi.mock('../modals/ExcelImportModal', () => ({
  ExcelImportModal: () => null,
}));

import { CustomersView } from './CustomersView';

describe('CustomersView customer rename flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const state = {
      customer: { ...mocks.customerRecord },
    };
    mocks.listCustomers.mockImplementation(async () => [{ ...state.customer }]);
    mocks.listInvoices.mockImplementation(async () => [
      {
        id: 101,
        invoiceNumber: 'INV-0101',
        customerId: 42,
        customerName: state.customer.companyName,
        invoiceDate: '2026-11-01',
        dueDate: '2026-12-01',
        status: 'sent',
        isSalesReceipt: false,
        total: 250,
        amountPaid: 0,
        balanceDue: 250,
        grossProfit: 100,
      },
    ]);
    mocks.listResellerPermits.mockResolvedValue([]);
    mocks.getCustomerCreditProfile.mockResolvedValue(null);
    mocks.listUnappliedPayments.mockResolvedValue([]);
    mocks.listCustomerStatements.mockResolvedValue([]);
    mocks.updateCustomer.mockImplementation(async (_id: number, updates: any) => {
      state.customer = {
        ...state.customer,
        companyName: updates.companyName ?? state.customer.companyName,
        name: updates.name ?? state.customer.name,
      };
      return { ...state.customer };
    });
  });

  it('exposes Customer / Company Name in edit form and updates both companyName and name without creating two customers', async () => {
    render(<CustomersView />);

    // Open Customer A detail view from the directory
    const customerCells = await screen.findAllByText('Customer A');
    fireEvent.click(customerCells[0]);

    // Open inline edit drawer
    const editBtn = await screen.findByRole('button', { name: /edit/i });
    fireEvent.click(editBtn);

    const companyInput = await screen.findByLabelText(/Customer \/ Company Name/i);
    expect((companyInput as HTMLInputElement).value).toBe('Customer A');

    fireEvent.change(companyInput, { target: { value: 'Customer B' } });

    const contactInput = screen.getByLabelText(/Primary Contact Name/i) as HTMLInputElement;
    expect(contactInput.value).toBe('Customer B');

    const saveBtn = screen.getByRole('button', { name: /^save$/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mocks.updateCustomer).toHaveBeenCalledWith(
        42,
        expect.objectContaining({
          companyName: 'Customer B',
          name: 'Customer B',
        })
      );
    });

    await waitFor(() => {
      expect(screen.getAllByText('Customer B').length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('Customer A')).toBeNull();
  });

  it('renders customer hover preview card fixed at the mouse cursor via document.body portal', async () => {
    render(<CustomersView />);

    const customerCells = await screen.findAllByText('Customer A');
    const row = customerCells[0].closest('tr');
    expect(row).not.toBeNull();

    fireEvent.mouseEnter(row!, { clientX: 280, clientY: 180 });
    fireEvent.mouseMove(row!, { clientX: 340, clientY: 220 });

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.parentElement).toBe(document.body);
    expect(tooltip.className).not.toContain('surface');
    expect(tooltip.style.position).toBe('fixed');
    expect(tooltip.style.left).toBe('354px');
    expect(tooltip.style.top).toBe('234px');

    fireEvent.mouseLeave(row!);
    await waitFor(() => {
      expect(screen.queryByRole('tooltip')).toBeNull();
    });
  });

  it('navigates to customer-statement module with the customer pre-loaded when clicking Customer Statement', async () => {
    render(<CustomersView />);

    const customerCells = await screen.findAllByText('Customer A');
    fireEvent.click(customerCells[0]);

    const stmtBtn = await screen.findByRole('button', { name: /Customer Statement/i });
    fireEvent.click(stmtBtn);

    expect(mocks.setCurrentView).toHaveBeenCalledWith('customer-statement');
    const { consumePendingCustomerStatementTarget } = await import('../../services/recordNavigation');
    expect(consumePendingCustomerStatementTarget()).toEqual(
      expect.objectContaining({
        customerId: 42,
        statementType: 'individual',
        branchId: null,
      })
    );
  });
});
