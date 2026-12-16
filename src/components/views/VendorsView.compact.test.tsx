import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  listVendors: vi.fn(),
  listBills: vi.fn(),
  triggerShortcutNotice: vi.fn(),
  setCurrentView: vi.fn(),
  setIsNewVendorOpen: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Printing Press', currency: 'K' },
    setCurrentView: mocks.setCurrentView,
    triggerShortcutNotice: mocks.triggerShortcutNotice,
    setIsNewVendorOpen: mocks.setIsNewVendorOpen,
    openPrimePreview: vi.fn(),
    openDocumentPreview: vi.fn(),
    activeFinancialYear: null,
    setActiveFinancialYearId: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime Printing Press', slug: 'prime', role: 'Administrator' },
    hasPermission: () => true,
    authenticated: true,
    permissions: ['vendors:read', 'vendors:write', 'bills:read', 'attachments:read'],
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
      listVendors: (...args: any[]) => mocks.listVendors(...args),
      listBills: (...args: any[]) => mocks.listBills(...args),
    },
  };
});

vi.mock('../../services/documentsApi', () => ({
  documentsApi: { listAttachments: vi.fn().mockResolvedValue([]), getDocumentPreview: vi.fn() },
}));
vi.mock('../../services/excelApi', () => ({ excelApi: { exportEntity: vi.fn() } }));
vi.mock('../../services/whatsappDelivery', () => ({ generatePdfFileFromPrimeDoc: vi.fn() }));
vi.mock('../modals/SecureUploadModal', () => ({ SecureUploadModal: () => null }));
vi.mock('../modals/SendDocumentModal', () => ({ SendDocumentModal: () => null }));
vi.mock('../modals/ExcelImportModal', () => ({ ExcelImportModal: () => null }));

import { VendorsView } from './VendorsView';

function makeVendor(overrides: Record<string, unknown>) {
  return {
    id: 1,
    vendorCode: 'VND-000001',
    companyName: 'Acme Supplies',
    name: 'Accounts Office',
    email: 'ap@acme.example',
    phone: '+265 111 222 333',
    address: 'Plot 2',
    taxId: 'TPIN-1',
    is1099Eligible: false,
    defaultExpenseAccountId: null,
    paymentTermId: null,
    terms: 'Net 30',
    balance: 120,
    status: 'active',
    currencyCode: 'MWK',
    openingBalanceBillId: null,
    notes: '',
    vendorCategory: 'goods',
    isPreferred: true,
    bankName: '',
    bankAccountName: '',
    bankAccountNumber: '',
    bankBranch: '',
    isActive: true,
    ...overrides,
  };
}

describe('VendorsView compact entity cards (tablet/small screens)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listVendors.mockResolvedValue([
      makeVendor({}),
      makeVendor({
        id: 2,
        vendorCode: 'VND-000002',
        companyName: 'Inactive Traders',
        name: 'Inactive Traders',
        email: '',
        phone: '',
        terms: 'Net 7',
        balance: 0,
        status: 'inactive',
        vendorCategory: 'services',
        isPreferred: false,
        isActive: false,
      }),
    ]);
    mocks.listBills.mockResolvedValue(
      [1, 2].map(id => ({
        id,
        billNumber: `BILL-000${id}`,
        billDate: '2026-11-01',
        dueDate: '2026-12-01',
        status: 'open',
        total: 120,
        amountPaid: 0,
        balanceDue: 120,
        vendorId: 1,
      }))
    );
  });

  it('renders name-led compact cards with code · contact and bill count · terms, not phone/email fields', async () => {
    render(<VendorsView />);

    const title = await screen.findByText('Acme Supplies');
    const card = title.closest('article');
    expect(card).not.toBeNull();
    expect(card?.className).toContain('compact-entity-card');

    expect(within(card!).getByText('VND-000001 · Accounts Office')).toBeTruthy();
    expect(within(card!).getByText('2 bills')).toBeTruthy();
    expect(within(card!).getByText('Net 30')).toBeTruthy();
    expect(within(card!).getByText(/120\.00/)).toBeTruthy();

    // Preferred-supplier star is retained beside the name.
    expect(within(card!).getByRole('img', { name: 'Preferred supplier' })).toBeTruthy();

    // Phone/email are no longer printed as meta fields; active pill suppressed.
    expect(within(card!).queryByText('+265 111 222 333')).toBeNull();
    expect(within(card!).queryByText('ap@acme.example')).toBeNull();
    expect(within(card!).queryByText('Active')).toBeNull();
    expect(within(card!).queryByText(/Open/)).toBeNull();

    expect(within(card!).getByRole('link', { name: 'Call Acme Supplies' }).getAttribute('href')).toBe(
      'tel:+265111222333'
    );
    expect(within(card!).getByRole('link', { name: 'Email Acme Supplies' }).getAttribute('href')).toBe(
      'mailto:ap@acme.example'
    );
  });

  it('shows the status pill only when the supplier is not active and falls back to category subtitle', async () => {
    render(<VendorsView />);

    const title = await screen.findByText('Inactive Traders');
    const card = title.closest('article');
    expect(card).not.toBeNull();
    expect(within(card!).getByText('Inactive')).toBeTruthy();
    expect(within(card!).getByText('VND-000002 · Services')).toBeTruthy();
    expect(within(card!).getByText('0 bills')).toBeTruthy();
    expect(within(card!).getByText('Net 7')).toBeTruthy();
    expect(within(card!).queryByRole('link')).toBeNull();
    expect(within(card!).queryByRole('img', { name: 'Preferred supplier' })).toBeNull();
  });
});
