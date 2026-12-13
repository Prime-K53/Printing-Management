import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { DashboardView } from './DashboardView';

const setCurrentViewMock = vi.fn();
const getAnalyticsOverviewMock = vi.fn();
const listBankTransactionsMock = vi.fn();
const dashboardAlertsMock = vi.fn();
const salesTrendsMock = vi.fn();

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
    activeCompany: { id: 1 },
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
  setViewportWidth(1024);
  getAnalyticsOverviewMock.mockResolvedValue(anomalyOverview);
  listBankTransactionsMock.mockResolvedValue([]);
  dashboardAlertsMock.mockResolvedValue({ alerts: [] });
  salesTrendsMock.mockResolvedValue({ trends: [] });
});

describe('DashboardView (desktop)', () => {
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
    expect(screen.getByText('Operating Exp.')).toBeInTheDocument();
    expect(container.textContent).toContain('K1.4M');

    // Removed mobile sections: contract pipeline minis, cost analytics
    // drawer, and the Receivables/Payables panel must not render on phones
    expect(screen.queryByText('Contract pipeline')).not.toBeInTheDocument();
    expect(screen.queryByText('Detailed reports')).not.toBeInTheDocument();
    expect(screen.queryByText('In production')).not.toBeInTheDocument();
    expect(screen.queryByText('Cost & Expense Analytics')).not.toBeInTheDocument();
    expect(screen.queryByText(/Receivables \(A\/R\) vs Payables/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Full Aging Report/)).not.toBeInTheDocument();

    // Desktop hero/pipeline strip must not duplicate on phones
    expect(screen.queryByText('Printing Pipeline')).not.toBeInTheDocument();
    // Desktop action row is CSS-hidden below 600px (still in jsdom DOM).
    expect(screen.getByRole('button', { name: /Create Invoice/ }).parentElement?.className).toContain('hidden');
    expect(salesTrendsMock).not.toHaveBeenCalled();
  });
});
