import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const accountingMocks = vi.hoisted(() => ({
  triggerShortcutNotice: vi.fn(),
  openDocumentPreview: vi.fn(),
  setIsStatementOpen: vi.fn(),
  setCurrentView: vi.fn(),
  setNewInvoiceMode: vi.fn(),
  setActiveFinancialYearId: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'MWK' },
    tableDensity: 'comfortable',
    openDocumentPreview: accountingMocks.openDocumentPreview,
    triggerShortcutNotice: accountingMocks.triggerShortcutNotice,
    setIsStatementOpen: accountingMocks.setIsStatementOpen,
    setCurrentView: accountingMocks.setCurrentView,
    setNewInvoiceMode: accountingMocks.setNewInvoiceMode,
    activeFinancialYear: {
      id: 1,
      code: 'FY-2026',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    },
    setActiveFinancialYearId: accountingMocks.setActiveFinancialYearId,
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime ERP' },
    hasPermission: () => true,
    authenticated: true,
    permissions: ['invoices:read', 'invoices:write'],
  }),
}));

vi.mock('../../hooks/useFxRates', () => ({
  useFxRates: () => ({ options: [], baseCurrency: 'MWK', rateFor: () => 1 }),
}));

// This suite exercises the desktop invoices table + toolbar card; jsdom defaults
// to 1024px (compact-card branch, where there is no 'DOC #' header), so pin desktop.
vi.mock('../../hooks/useResponsiveHeader', () => ({
  useResponsiveHeader: () => ({
    width: 1280,
    height: 900,
    tier: 'medium',
    band: 'desktop',
    deviceClass: 'desktop',
    isLandscape: true,
    isPhone: false,
    isTablet: false,
    isDesktop: true,
    isNarrow: false,
  }),
}));

import { InvoicesView } from './InvoicesView';
import { commercialApi } from '../../services/commercialApi';
import { accountingApi } from '../../services/accountingApi';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(commercialApi, 'listInvoices').mockResolvedValue([] as any);
  vi.spyOn(commercialApi, 'listInvoicesPaginated').mockResolvedValue({
    invoices: [],
    pagination: { total: 0, limit: 200, offset: 0, page: 1, totalPages: 1, hasMore: false },
  } as any);
  vi.spyOn(commercialApi, 'listPayments').mockResolvedValue([] as any);
  vi.spyOn(commercialApi, 'listCreditMemos').mockResolvedValue([] as any);
  vi.spyOn(commercialApi, 'listRecurringInvoices').mockResolvedValue([] as any);
  vi.spyOn(commercialApi, 'getCommunications').mockResolvedValue({
    remindersSent: [],
    emailLog: [],
    reminderRules: [],
  } as any);
  vi.spyOn(commercialApi, 'listCustomers').mockResolvedValue([] as any);
  vi.spyOn(commercialApi, 'listInventory').mockResolvedValue([] as any);
  vi.spyOn(commercialApi, 'getArAging').mockResolvedValue(null as any);
  vi.spyOn(accountingApi, 'listAccounts').mockResolvedValue([] as any);
  (globalThis as any).URL.createObjectURL = vi.fn(() => 'blob:x');
  (globalThis as any).URL.revokeObjectURL = vi.fn();
});

describe('InvoicesView toolbar', () => {
  it('keeps search, status pills and period on a single non-wrapping row inside the table card', async () => {
    render(<InvoicesView />);

    // The toolbar lives in the table card, which mounts once loading finishes.
    const search = await screen.findByPlaceholderText(/Search #, customer, memo/);
    const toolbar = search.parentElement?.parentElement;
    expect(toolbar?.className).toContain('register-toolbar');
    expect(toolbar?.className).toContain('register-toolbar-nowrap');
    expect(toolbar?.className).not.toContain('flex-wrap');
    expect(toolbar).toContainElement(search);

    // The whole controls row is part of the same card as the table itself.
    const card = search.closest('.surface');
    expect(card).not.toBeNull();
    expect(card).toContainElement(screen.getByText('DOC #'));

    // Search keeps a fixed usable width (never below the min width, never full-row).
    expect(search.parentElement?.className).toContain('w-64');
    expect(search.parentElement?.className).toContain('min-w-44');
    expect(search.parentElement?.className).not.toContain('w-full');

    const pillsRow = screen.getByRole('button', { name: /^Sales Receipts$/i }).parentElement;
    expect(pillsRow?.className).toContain('flex-nowrap');
    expect(pillsRow?.className).not.toContain('flex-wrap');
    expect(pillsRow?.className).not.toContain('w-full');
    expect(toolbar).toContainElement(pillsRow!);

    for (const label of [/^all$/i, /^open$/i, /^paid$/i, /^Sales Receipts$/i, /^voided$/i]) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    const receipts = screen.getByRole('button', { name: /^Sales Receipts$/i });
    expect(receipts.className).toContain('shrink-0');
    expect(receipts.className).toContain('whitespace-nowrap');

    // Period + Show all years sit in the same row as the pills.
    expect(pillsRow).toContainElement(screen.getByRole('button', { name: /Show all years/i }));
    expect(screen.getByText(/Period:/)).toBeInTheDocument();
    expect(screen.getByText('FY-2026')).toBeInTheDocument();
  });
});

describe('InvoicesView locked credit memos table', () => {
  it('filters by search text and reorders by sort selection', async () => {
    (commercialApi.listCreditMemos as any).mockResolvedValue([
      { id: 1, creditNumber: 'CM-001', customerName: 'Alpha School', creditDate: '2026-06-01', total: 2000, remainingCredit: 2000, status: 'open', customerId: 1 },
      { id: 2, creditNumber: 'CM-002', customerName: 'Beta School', creditDate: '2026-01-01', total: 500, remainingCredit: 500, status: 'open', customerId: 2 },
    ]);
    const { container } = render(<InvoicesView lockedTab="creditMemos" />);
    const rowIds = () =>
      Array.from(container.querySelectorAll('[data-record-id]')).map((r) => r.getAttribute('data-record-id'));

    expect(await screen.findByText('CM-001')).toBeInTheDocument();
    expect(rowIds()).toEqual(['cm-1', 'cm-2']);

    fireEvent.change(screen.getByLabelText('Search credit memos'), { target: { value: 'beta' } });
    // Search state changes can trigger a ledger reload cycle in this harness; wait for the table.
    expect(await screen.findByText('CM-002')).toBeInTheDocument();
    expect(screen.queryByText('CM-001')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search credit memos'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Sort credit memos'), { target: { value: 'total_asc' } });
    expect(await screen.findByText('CM-001')).toBeInTheDocument();
    expect(rowIds()).toEqual(['cm-2', 'cm-1']);
  });
});
