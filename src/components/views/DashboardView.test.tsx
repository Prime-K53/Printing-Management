import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { DashboardView } from './DashboardView';
import { WORKSPACE_READY_EVENT } from '../../services/workspaceEvents';

const setCurrentViewMock = vi.fn();
const getAnalyticsOverviewMock = vi.fn();
const listBankTransactionsMock = vi.fn();
const dashboardAlertsMock = vi.fn();
const salesTrendsMock = vi.fn();

// Mutable company id so switch/race tests can change tenant context on rerender.
const mockCompanyState = vi.hoisted(() => ({ id: 1 }));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'ZMW' },
    setCurrentView: setCurrentViewMock,
    setIsNewInvoiceOpen: vi.fn(),
    setIsEnterBillOpen: vi.fn(),
    activeFinancialYear: {
      id: 7,
      code: 'FY-2026',
      label: 'Year 7',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      isCurrent: true,
    },
    activeFinancialYearId: 7,
    financialYears: [],
    setActiveFinancialYearId: vi.fn(),
    openSettingsDestination: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 9, username: 'mutinta', displayName: 'Mutinta Banda' },
    activeCompany: { id: mockCompanyState.id },
    hasPermission: () => true,
  }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    getAnalyticsOverview: (...args: unknown[]) => getAnalyticsOverviewMock(...args),
    listBankTransactions: (...args: unknown[]) => listBankTransactionsMock(...args),
  },
}));

vi.mock('../../services/financeControlsApi', () => ({
  financeControlsApi: {
    dashboardAlerts: (...args: unknown[]) => dashboardAlertsMock(...args),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  ACCOUNTING_UPDATED_EVENT: 'pms:accounting-updated',
}));

vi.mock('../../services/v2Api', () => ({
  biApi: {
    salesTrends: (...args: unknown[]) => salesTrendsMock(...args),
  },
}));

const anomalyOverview = {
  kpis: {
    ytdRevenue: 5400,
    ytdCogs: 2150,
    ytdExpenses: 1420450,
    ytdNetIncome: -1417200,
    netProfitMarginPct: -26244.44,
    totalBankCash: 86150,
    creditCardDebt: 0,
    netLiquidCash: 86150,
    totalArOutstanding: 5400,
    totalApOutstanding: 625000,
    unpaidInvoicesTotal: 9850,
    unpaidInvoicesCount: 6,
    overdueInvoicesCount: 2,
    overdueInvoicesTotal: 3200,
  },
  cashAccounts: [
    { accountId: 1, code: '1010', name: 'Operating Bank', accountType: 'Bank', balance: 50000 },
    { accountId: 2, code: '1020', name: 'Petty Cash Bank', accountType: 'Bank', balance: 36150 },
  ],
  topDebtors: [],
  topCreditors: [],
  monthlyTrend: [{ month: '2026-11', revenue: 5400, expenses: 1422600 }],
  pipeline: { quoted: 3, inProduction: 2, delivered: 7 },
};

function setViewportWidth(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCompanyState.id = 1;
  setViewportWidth(1280);
  // mockReset (not just clear) so per-test mockImplementation overrides from
  // race/feed tests cannot leak into later tests.
  getAnalyticsOverviewMock.mockReset();
  listBankTransactionsMock.mockReset();
  dashboardAlertsMock.mockReset();
  salesTrendsMock.mockReset();
  getAnalyticsOverviewMock.mockResolvedValue(anomalyOverview);
  listBankTransactionsMock.mockResolvedValue([]);
  dashboardAlertsMock.mockResolvedValue({ alerts: [] });
  salesTrendsMock.mockResolvedValue({ trends: [] });
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const companyBOverview = {
  ...anomalyOverview,
  kpis: { ...anomalyOverview.kpis, ytdRevenue: 888000 },
  monthlyTrend: [{ month: '2026-11', revenue: 888000, expenses: 1000 }],
};

describe('DashboardView (desktop)', () => {
  it('signals workspace-ready exactly once when the initial dashboard load settles', async () => {
    const onWorkspaceReady = vi.fn();
    window.addEventListener(WORKSPACE_READY_EVENT, onWorkspaceReady);
    try {
      render(<DashboardView />);
      expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
      await waitFor(() => {
        expect(onWorkspaceReady).toHaveBeenCalledTimes(1);
      });
    } finally {
      window.removeEventListener(WORKSPACE_READY_EVENT, onWorkspaceReady);
    }
  });

  it('does not render a View Detailed Reports button', async () => {
    render(<DashboardView />);
    expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
    expect(screen.queryByText(/View Detailed Reports/)).not.toBeInTheDocument();
  });

  it('greets the signed-in user by name, not a hardcoded name', async () => {
    render(<DashboardView />);
    expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
    expect(screen.queryByText(/Chanda/)).not.toBeInTheDocument();
  });

  it('flags expense/AP scale anomalies and shows margin as n/m instead of a meaningless percentage', async () => {
    const { container } = render(<DashboardView />);

    await waitFor(() => {
      expect(screen.getByText(/Figures need review/)).toBeInTheDocument();
    });
    expect(container.textContent).toContain('263× revenue');
    expect(screen.getByText(/margin n\/m/)).toBeInTheDocument();
    expect(container.textContent).not.toContain('-26244');
  });

  it('renders the printing pipeline returned by the overview', async () => {
    const { container } = render(<DashboardView />);

    await waitFor(() => {
      expect(screen.getByText('Printing Pipeline')).toBeInTheDocument();
    });
    const section = container.querySelector('[aria-label="Printing contract pipeline"]');
    expect(section?.textContent).toContain('Open Quotes / Contracts');
    expect(section?.textContent).toContain('In Production');
    expect(section?.textContent).toContain('Delivered (Period)');
    // Desktop stages use the same compact MetricTile KPI design as mobile
    expect(section?.querySelectorAll('.kpi-progress-fill')).toHaveLength(3);
  });

  it('navigates from each pipeline stage to its workspace', async () => {
    render(<DashboardView />);
    expect(await screen.findByText('Open Quotes / Contracts')).toBeInTheDocument();

    screen.getByText('In Production').closest('button')?.click();
    expect(setCurrentViewMock).toHaveBeenCalledWith('production-schedule');

    screen.getByText('Delivered (Period)').closest('button')?.click();
    expect(setCurrentViewMock).toHaveBeenCalledWith('contracts');

    screen.getByText('Open Quotes / Contracts').closest('button')?.click();
    expect(setCurrentViewMock).toHaveBeenCalledWith('contracts');
  });

  it('plots the GL monthly trend instead of fetching invoice sales trends', async () => {
    render(<DashboardView />);

    await waitFor(() => {
      expect(screen.getByText('Revenue & Cost Trend (FY-2026)')).toBeInTheDocument();
    });
    // Chart totals reconcile with the KPI cards from the same payload.
    await waitFor(() => {
      expect(screen.getByText(/Total income/)).toBeInTheDocument();
    });
    expect(salesTrendsMock).not.toHaveBeenCalled();
  });

  it('shows Unpaid Invoices KPI from authoritative overview data on desktop without Cost of Goods KPI', async () => {
    const { container } = render(<DashboardView />);

    expect(await screen.findByText('Unpaid Invoices')).toBeInTheDocument();
    expect(screen.getByText('6 open · 2 overdue')).toBeInTheDocument();
    expect(screen.getByText('Overdue Balance')).toBeInTheDocument();
    expect(container.textContent).toContain('K9.8k');
    expect(container.textContent).toContain('K3.2k');
    // All four desktop KPI values use compact money (with full values in titles).
    expect(container.textContent).toContain('K5.4k'); // Total Revenue
    expect(container.textContent).toContain('K3.3k'); // Gross Profit footer
    expect(container.textContent).toContain('-K1.4M'); // Net Operating Income
    expect(container.textContent).toContain('K86.2k'); // Liquid Business Funds

    // KPI grid should no longer show Cost of Goods Sold card.
    expect(screen.queryByText('BOM & material cost')).not.toBeInTheDocument();
    expect(screen.queryByText('Cost of Goods Sold')).not.toBeInTheDocument();

    screen.getByText('Unpaid Invoices').closest('.kpi-card')?.dispatchEvent(
      new MouseEvent('click', { bubbles: true })
    );
    expect(setCurrentViewMock).toHaveBeenCalledWith('invoices');
  });

  it('shows the last unpaid invoice customer and amount in the KPI footer when available', async () => {
    getAnalyticsOverviewMock.mockResolvedValue({
      ...anomalyOverview,
      latestUnpaidInvoice: {
        invoiceNumber: 'INV-1042',
        customerName: 'Sable Textiles',
        balanceDue: 2500,
        invoiceDate: '2026-11-20',
        dueDate: '2026-12-20',
        status: 'sent',
      },
    });
    const { container } = render(<DashboardView />);

    const customerEl = await screen.findByText('Sable Textiles');
    expect(customerEl).toBeInTheDocument();
    expect(customerEl).toHaveAttribute('title', expect.stringContaining('Last unpaid: INV-1042'));
    expect(container.textContent).not.toContain('Last unpaid ·');
    expect(container.textContent).toContain('K2.5k');
    // The aggregate overdue label/value is replaced by the concrete invoice.
    expect(screen.queryByText('Overdue Balance')).not.toBeInTheDocument();
  });

  it('renders the compact mobile design below 600px', async () => {
    setViewportWidth(390);
    dashboardAlertsMock.mockResolvedValue({
      alerts: [{ key: 'overdue-invoices', title: '4 overdue invoices', detail: 'Oldest due 12 days ago', severity: 'warning' }],
    });

    const { container } = render(<DashboardView />);

    // Phone greeting + ledger pill (no desktop action row / subtitle)
    expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
    expect(screen.getByText('Ledger balanced')).toBeInTheDocument();
    expect(screen.queryByText(/Live operational exceptions/)).not.toBeInTheDocument();

    // Hero is now the simple (compact) Revenue & Cost Trend chart
    expect(screen.getByText('Revenue & Cost Trend (FY-2026)')).toBeInTheDocument();
    expect(screen.queryByText(/Total income/)).not.toBeInTheDocument();
    expect(screen.queryByText(/net operating income/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Posted')).not.toBeInTheDocument();

    // Alert banner from the alert feed
    expect(screen.getAllByText(/4 overdue invoices/).length).toBeGreaterThan(0);

    // Compact 2x2 KPI cards with compact money
    expect(screen.getByText('Gross Profit')).toBeInTheDocument();
    expect(screen.getByText('Unpaid Invoices')).toBeInTheDocument();
    expect(screen.queryByText('Cost of Goods')).not.toBeInTheDocument();
    expect(screen.getByText('6 open · 2 overdue')).toBeInTheDocument();
    expect(container.textContent).toContain('K9.8k');
    expect(screen.getByText('Operating Exp.')).toBeInTheDocument();
    expect(container.textContent).toContain('K1.4M');

    // Removed mobile sections: cost analytics drawer and the
    // Receivables/Payables panel must not render on phones
    expect(screen.queryByText('Contract pipeline')).not.toBeInTheDocument();
    expect(screen.queryByText('Detailed reports')).not.toBeInTheDocument();
    expect(screen.queryByText('Cost & Expense Analytics')).not.toBeInTheDocument();
    expect(screen.queryByText(/Receivables \(A\/R\) vs Payables/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Full Aging Report/)).not.toBeInTheDocument();

    // Printing Pipeline renders on phones as MetricTile KPI cards matching
    // the money KPI design (tone bar, icon tile, progress row)
    expect(screen.getByText('Printing Pipeline')).toBeInTheDocument();
    const pipelineSection = container.querySelector('[aria-label="Printing contract pipeline"]');
    expect(pipelineSection?.textContent).toContain('Open Quotes / Contracts');
    expect(pipelineSection?.textContent).toContain('In Production');
    expect(pipelineSection?.textContent).toContain('Delivered (Period)');
    expect(pipelineSection?.querySelectorAll('.kpi-progress-fill')).toHaveLength(3);
    screen.getByText('In Production').closest('button')?.click();
    expect(setCurrentViewMock).toHaveBeenCalledWith('production-schedule');
    // Desktop/tablet action row is CSS-hidden below 600px (still in jsdom DOM).
    expect(screen.getByRole('button', { name: /Create Invoice/ }).parentElement?.className).toContain('min-[600px]:flex');
    expect(salesTrendsMock).not.toHaveBeenCalled();
  });

  it.each([768, 1024])(
    'renders the full ERP dashboard and full Revenue & Cost Trend chart on tablet viewports (%ipx)',
    async width => {
      setViewportWidth(width);
      dashboardAlertsMock.mockResolvedValue({
        alerts: [{ key: 'overdue-invoices', title: '4 overdue invoices', detail: 'Oldest due 12 days ago', severity: 'warning' }],
      });

      const { container } = render(<DashboardView />);

      expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
      expect(screen.getByText(/Live operational exceptions/)).toBeInTheDocument();
      expect(screen.queryByText('Ledger balanced')).not.toBeInTheDocument();

      // Full Revenue & Cost Trend chart with totals row (not the compact phone variant)
      expect(screen.getByText('Revenue & Cost Trend (FY-2026)')).toBeInTheDocument();
      expect(screen.getByText(/Total income/)).toBeInTheDocument();
      expect(screen.getByText(/Total expenses/)).toBeInTheDocument();
      expect(screen.getByText('GL revenue vs COGS + operating expenses')).toBeInTheDocument();
      expect(screen.getByText('Invoices, Sales Orders & Quotations')).toBeInTheDocument();
      expect(screen.getByText('Top Products')).toBeInTheDocument();

      // Full KPI grid + pipeline + A/R vs A/P panel
      expect(screen.getByText('Total Revenue')).toBeInTheDocument();
      expect(screen.getByText('Unpaid Invoices')).toBeInTheDocument();
      expect(screen.getByText('Net Operating Income')).toBeInTheDocument();
      expect(screen.getByText('Liquid Business Funds')).toBeInTheDocument();
      expect(container.textContent).toContain('K9.8k');

      expect(screen.getByText('Printing Pipeline')).toBeInTheDocument();
      expect(screen.getByText('Delivered (Period)')).toBeInTheDocument();
      expect(screen.getByText(/Receivables \(A\/R\) vs Payables/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Create Invoice/ }).parentElement?.className).toContain('min-[600px]:flex');
      expect(salesTrendsMock).not.toHaveBeenCalled();
    }
  );

  it('requests a bounded FY-scoped recent bank feed and renders newest first', async () => {
    // Server contract: newest-first rows (running balances precomputed server-side).
    const recentDesc = [8, 7, 6, 5, 4, 3].map(id => ({
      id,
      accountId: 1,
      date: `2026-0${id}-15`,
      payee: `Feed Payee ${id}`,
      type: 'Deposit',
      refNumber: `REF-${id}`,
      amount: id * 100,
      cleared: true,
      status: 'posted',
    }));
    listBankTransactionsMock.mockResolvedValue(recentDesc);

    const { container } = render(<DashboardView />);
    expect(await screen.findByText('Feed Payee 8')).toBeInTheDocument();

    expect(listBankTransactionsMock).toHaveBeenCalledWith({
      status: 'posted',
      limit: 6,
      fromDate: '2026-01-01',
      toDate: '2026-12-31',
    });

    const text = container.textContent ?? '';
    const newestIdx = text.indexOf('Feed Payee 8');
    const oldestIdx = text.indexOf('Feed Payee 3');
    expect(newestIdx).toBeGreaterThanOrEqual(0);
    expect(oldestIdx).toBeGreaterThan(newestIdx);
  });

  it('ignores a late response for the previous company after a company switch', async () => {
    const companyA = deferred<typeof anomalyOverview>();
    const companyB = deferred<typeof companyBOverview>();
    getAnalyticsOverviewMock.mockImplementation(() =>
      mockCompanyState.id === 1 ? companyA.promise : companyB.promise
    );

    const { rerender, container } = render(<DashboardView />);

    // Switch company while company A's load is still in flight, then let B land.
    mockCompanyState.id = 2;
    rerender(<DashboardView />);
    companyB.resolve(companyBOverview);
    expect(await screen.findByText(/K888k/)).toBeInTheDocument();

    // A's slow response arrives afterwards and must not overwrite B's figures.
    companyA.resolve(anomalyOverview);
    await waitFor(() => {
      expect(container.textContent).not.toContain('K5.4k');
    });
    expect(container.textContent).toContain('K888k');
  });

  it('clears the previous company figures while the new company load is pending', async () => {
    const companyA = deferred<typeof anomalyOverview>();
    const companyB = deferred<typeof companyBOverview>();
    getAnalyticsOverviewMock.mockImplementation(() =>
      mockCompanyState.id === 1 ? companyA.promise : companyB.promise
    );

    const { rerender, container } = render(<DashboardView />);
    companyA.resolve(anomalyOverview);
    expect(await screen.findByText(/K5\.4k/)).toBeInTheDocument();

    mockCompanyState.id = 2;
    rerender(<DashboardView />);

    await waitFor(() => {
      expect(container.textContent).not.toContain('K5.4k');
    });
    // B has not resolved yet: no figures from either company are shown.
    expect(container.textContent).not.toContain('K888k');
  });

  it('exposes exact KPI values in desktop card accessible names', async () => {
    render(<DashboardView />);
    expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();

    // Compact visible values (K5.4k) must not hide the exact amounts from AT.
    expect(screen.getByRole('button', { name: /Total Revenue: K5,400\.00/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Unpaid Invoices: K9,850\.00/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Liquid Business Funds: K86,150\.00/ })).toBeInTheDocument();
  });

  it('renders Top Products ranked by quantity and Invoices, Sales Orders & Quotations tabs', async () => {
    getAnalyticsOverviewMock.mockResolvedValue({
      ...anomalyOverview,
      kpis: { ...anomalyOverview.kpis, creditCardDebt: 999999 },
      topProducts: [
        { key: 'item:1', name: 'Exam Booklets A4', sku: 'EX-A4', quantity: 250, amount: 5000 },
        { key: 'item:2', name: 'Flyers A5 Gloss', sku: 'FL-A5', quantity: 100, amount: 1200 },
      ],
      recentDocuments: {
        invoices: [
          { id: 10, number: 'INV-1001', customerName: 'Acme School', date: '2026-11-20', status: 'sent', total: 2500 },
        ],
        salesOrders: [
          { id: 20, number: 'SO-2001', customerName: 'Beta Press', date: '2026-11-19', status: 'confirmed', total: 4200 },
        ],
        quotes: [
          { id: 30, number: 'QT-3001', customerName: 'Gamma Academy', date: '2026-11-18', status: 'draft', total: 1800 },
        ],
      },
    });

    render(<DashboardView />);
    expect(await screen.findByText('Top Products')).toBeInTheDocument();
    expect(screen.getByText('Exam Booklets A4')).toBeInTheDocument();
    expect(screen.getByText('250 qty')).toBeInTheDocument();
    expect(screen.getByText('Flyers A5 Gloss')).toBeInTheDocument();

    expect(screen.getByText('Invoices, Sales Orders & Quotations')).toBeInTheDocument();
    expect(screen.getByText('INV-1001')).toBeInTheDocument();

    screen.getByRole('button', { name: /Sales Orders/ }).click();
    expect(await screen.findByText('SO-2001')).toBeInTheDocument();

    screen.getByRole('button', { name: /Quotations/ }).click();
    expect(await screen.findByText('QT-3001')).toBeInTheDocument();

    // Debt stock is still disclosed in the Liquid Funds KPI footer.
    expect(screen.getByText(/Less: Card \/ Short-Term Debt/)).toBeInTheDocument();
  });

  it('shows a loading skeleton instead of K0 on phone KPI cards while data is pending', async () => {
    setViewportWidth(390);
    const pending = deferred<typeof anomalyOverview>();
    getAnalyticsOverviewMock.mockImplementation(() => pending.promise);

    const { container } = render(<DashboardView />);
    expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();

    expect(container.querySelectorAll('.skeleton').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Revenue: loading/ })).toBeInTheDocument();
    expect(container.textContent).not.toContain('K0');

    pending.resolve(anomalyOverview);
  });

  it('uses honest hint copy when there is no revenue (phone)', async () => {
    setViewportWidth(390);
    getAnalyticsOverviewMock.mockResolvedValue({
      ...anomalyOverview,
      kpis: {
        ...anomalyOverview.kpis,
        ytdRevenue: 0,
        ytdCogs: 0,
        ytdExpenses: 5000,
        ytdNetIncome: -5000,
      },
      monthlyTrend: [],
    });

    render(<DashboardView />);
    expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByText('No revenue recorded').length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('of revenue')).not.toBeInTheDocument();
    expect(screen.queryByText('0.0% of revenue')).not.toBeInTheDocument();
  });
});
