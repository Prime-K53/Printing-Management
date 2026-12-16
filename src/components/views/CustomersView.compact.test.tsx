import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  listCustomers: vi.fn(),
  listInvoices: vi.fn(),
  listResellerPermits: vi.fn(),
  triggerShortcutNotice: vi.fn(),
  setCurrentView: vi.fn(),
  setIsNewCustomerOpen: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Printing Press', currency: 'K' },
    setCurrentView: mocks.setCurrentView,
    triggerShortcutNotice: mocks.triggerShortcutNotice,
    openDocumentPreview: vi.fn(),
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

// Tablet/small-screen width: directory renders compact entity cards (<1200px).
vi.mock('../../hooks/useResponsiveHeader', () => ({
  useResponsiveHeader: () => ({ width: 800, isMobile: false, isTablet: true, isDesktop: false }),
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
    },
  };
});

vi.mock('../../services/documentsApi', () => ({
  documentsApi: { listAttachments: vi.fn().mockResolvedValue([]), getDocumentPreview: vi.fn() },
}));
vi.mock('../../services/v2Api', () => ({
  customerBranchApi: { list: vi.fn().mockResolvedValue({ branches: [] }) },
}));
vi.mock('../../services/excelApi', () => ({ excelApi: { exportEntity: vi.fn() } }));
vi.mock('../../services/whatsappDelivery', () => ({ generatePdfFileFromPrimeDoc: vi.fn() }));
vi.mock('../customers/CustomerContactsTab', () => ({ CustomerContactsTab: () => null }));
vi.mock('../customers/CustomerBranchesTab', () => ({ CustomerBranchesTab: () => null }));
vi.mock('../notifications/CustomerCommunicationHistoryPanel', () => ({
  CustomerCommunicationHistoryPanel: () => null,
}));
vi.mock('../modals/SecureUploadModal', () => ({ SecureUploadModal: () => null }));
vi.mock('../modals/SendDocumentModal', () => ({ SendDocumentModal: () => null }));
vi.mock('../modals/ExcelImportModal', () => ({ ExcelImportModal: () => null }));

import { CustomersView } from './CustomersView';

function makeCustomer(overrides: Record<string, unknown>) {
  return {
    id: 1,
    customerCode: 'CUST-000001',
    companyName: 'Acme Secondary School',
    name: 'The Headteacher',
    email: 'bursar@lbs.edu.zm',
    phone: '+265 999 960 7377',
    billingAddress: 'Plot 1',
    shippingAddress: 'Plot 1',
    terms: 'Net 30',
    creditLimit: null,
    balance: 78,
    isTaxExempt: false,
    taxExemptionValid: false,
    taxExemptionExpiry: null,
    taxRegistrationNumber: '',
    customerStatus: 'active',
    currencyCode: 'MWK',
    openingBalanceInvoiceId: null,
    notes: '',
    balanceStr: '78.0000',
    isActive: true,
    ...overrides,
  };
}

describe('CustomersView compact entity cards (tablet/small screens)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listCustomers.mockResolvedValue([
      makeCustomer({}),
      makeCustomer({
        id: 5,
        customerCode: 'CUST-000005',
        companyName: "St Andrew's Prep",
        name: 'Secretary',
        email: '',
        phone: '',
        terms: 'Net 7',
        balance: 0,
        balanceStr: '0.0000',
        customerStatus: 'inactive',
        isActive: false,
      }),
    ]);
    mocks.listInvoices.mockResolvedValue(
      [1, 2, 3, 4].map(id => ({
        id,
        invoiceNumber: `INV-000${id}`,
        customerId: 1,
        customerName: 'Acme Secondary School',
        invoiceDate: '2026-11-01',
        dueDate: '2026-12-01',
        status: 'sent',
        isSalesReceipt: false,
        total: 78,
        amountPaid: 0,
        balanceDue: 78,
      }))
    );
    mocks.listResellerPermits.mockResolvedValue([]);
  });

  it('renders name-led compact cards with code · contact and invoice count · terms, not phone/email fields', async () => {
    render(<CustomersView />);

    const acmeTitle = await screen.findByText('Acme Secondary School');
    const card = acmeTitle.closest('article');
    expect(card).not.toBeNull();
    expect(card?.className).toContain('compact-entity-card');

    expect(within(card!).getByText('CUST-000001 · The Headteacher')).toBeTruthy();
    expect(within(card!).getByText('4 invoices')).toBeTruthy();
    expect(within(card!).getByText('Net 30')).toBeTruthy();
    expect(within(card!).getByText(/78\.00/)).toBeTruthy();

    // Phone/email are no longer printed as meta fields on the compact card.
    expect(within(card!).queryByText('+265 999 960 7377')).toBeNull();
    expect(within(card!).queryByText('bursar@lbs.edu.zm')).toBeNull();
    expect(within(card!).queryByText(/Open/)).toBeNull();

    // Active status pill is suppressed; contact channels become icon links.
    expect(within(card!).queryByText('active')).toBeNull();
    expect(within(card!).getByRole('link', { name: 'Call Acme Secondary School' }).getAttribute('href')).toBe(
      'tel:+2659999607377'
    );
    expect(within(card!).getByRole('link', { name: 'Email Acme Secondary School' }).getAttribute('href')).toBe(
      'mailto:bursar@lbs.edu.zm'
    );
  });

  it('shows the status pill only when the customer is not active, with count · terms meta', async () => {
    render(<CustomersView />);

    const title = await screen.findByText("St Andrew's Prep");
    const card = title.closest('article');
    expect(card).not.toBeNull();
    expect(within(card!).getByText('inactive')).toBeTruthy();
    expect(within(card!).getByText('CUST-000005 · Secretary')).toBeTruthy();
    expect(within(card!).getByText('0 invoices')).toBeTruthy();
    expect(within(card!).getByText('Net 7')).toBeTruthy();
    // No phone/email on file -> no contact actions.
    expect(within(card!).queryByRole('link')).toBeNull();
  });
});
