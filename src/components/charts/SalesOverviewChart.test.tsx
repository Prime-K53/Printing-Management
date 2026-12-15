import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SalesOverviewChart } from './SalesOverviewChart';
import { biApi, type SalesTrend } from '../../services/v2Api';

vi.mock('../../services/v2Api', () => ({
  biApi: {
    salesTrends: vi.fn(),
  },
}));

const sampleTrends: SalesTrend[] = [
  { period: '2026-01-01', revenue: '1900000', cost: '0', margin: '1900000', invoiceCount: 4 },
  { period: '2026-03-01', revenue: '1100000', cost: '0', margin: '1100000', invoiceCount: 3 },
  { period: '2026-07-01', revenue: '500000', cost: '680000', margin: '-180000', invoiceCount: 2 },
  { period: '2026-09-01', revenue: '4100000', cost: '1050000', margin: '3050000', invoiceCount: 9 },
  { period: '2026-10-01', revenue: '1300000', cost: '300000', margin: '1000000', invoiceCount: 5 },
];

describe('SalesOverviewChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Pin "today" inside FY-2026 so full-year axis expectations are
    // independent of the date the suite runs on.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-13T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders clean header, Jan-Dec x-axis, and smooth Income & Expenses spline area paths', async () => {
    vi.mocked(biApi.salesTrends).mockResolvedValue({
      trends: sampleTrends,
    });

    const { container } = render(
      <SalesOverviewChart
        title="Revenue & Cost Trend (FY-2026)"
        currency="ZMW"
        startDate="2026-01-01"
        endDate="2026-12-31"
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Revenue & Cost Trend (FY-2026)')).toBeInTheDocument();
      expect(screen.getByText('Revenue & Expenditures')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Income' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Expenses' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Timeframe: Year' })).toBeInTheDocument();
    });

    expect(biApi.salesTrends).toHaveBeenCalledWith('monthly', {
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });

    // Continuous 12-month axis (Jan through Dec)
    for (const month of ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']) {
      expect(screen.getByText(month)).toBeInTheDocument();
    }

    const incomePath = container.querySelector('path[data-series="income"]');
    const expensesPath = container.querySelector('path[data-series="expenses"]');
    expect(incomePath).toBeInTheDocument();
    expect(expensesPath).toBeInTheDocument();
    expect(incomePath?.getAttribute('d')).toContain(' C ');
    expect(expensesPath?.getAttribute('d')).toContain(' C ');
    // Expenses line is solid, matching the Income line style.
    expect(expensesPath?.getAttribute('stroke-dasharray')).toBeNull();
  });

  it('toggles Income and Expenses legend series while keeping at least one visible', async () => {
    vi.mocked(biApi.salesTrends).mockResolvedValue({
      trends: sampleTrends,
    });

    const { container } = render(<SalesOverviewChart currency="USD" />);

    await waitFor(() => {
      expect(container.querySelector('path[data-series="income"]')).toBeInTheDocument();
    });

    const incomeBtn = screen.getByRole('button', { name: 'Income' });
    const expensesBtn = screen.getByRole('button', { name: 'Expenses' });

    fireEvent.click(expensesBtn);
    expect(expensesBtn).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelector('path[data-series="expenses"]')).not.toBeInTheDocument();

    // Cannot hide last remaining series
    fireEvent.click(incomeBtn);
    expect(incomeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('path[data-series="income"]')).toBeInTheDocument();
  });

  it('opens the timeframe pill dropdown to switch period and trigger report navigation', async () => {
    const onOpenReport = vi.fn();
    vi.mocked(biApi.salesTrends).mockResolvedValue({
      trends: sampleTrends,
    });

    render(<SalesOverviewChart currency="USD" onOpenReport={onOpenReport} reportLabel="Open P&L Report →" />);

    const trigger = await screen.findByRole('button', { name: 'Timeframe: Year' });
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('option', { name: 'Quarterly' }));
    await waitFor(() => {
      expect(biApi.salesTrends).toHaveBeenLastCalledWith('quarterly');
      expect(screen.getByRole('button', { name: 'Timeframe: Quarter' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Timeframe: Quarter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open P&L Report →' }));
    expect(onOpenReport).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard arrow inspection tooltip and Escape dismissal', async () => {
    vi.mocked(biApi.salesTrends).mockResolvedValue({
      trends: sampleTrends,
    });

    render(<SalesOverviewChart currency="USD" />);

    const svg = await screen.findByRole('img', { name: /Sales Overview:/i });
    fireEvent.keyDown(svg, { key: 'Home' });

    await waitFor(() => {
      expect(screen.getByRole('status', { name: /Details for Jan/i })).toBeInTheDocument();
      expect(screen.getByText('4 inv')).toBeInTheDocument();
    });

    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(screen.queryByRole('status', { name: /Details for/i })).not.toBeInTheDocument();
  });

  it('handles empty state and retries cleanly on error', async () => {
    vi.mocked(biApi.salesTrends)
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce({ trends: [] });

    render(<SalesOverviewChart currency="USD" />);

    expect(await screen.findByText('Network offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No posted invoices in this period')).toBeInTheDocument();
  });

  it('uses caller-supplied fixed GL series without fetching invoice BI trends', async () => {
    render(
      <SalesOverviewChart
        title="Revenue & Cost Trend (FY-2026)"
        subtitle="GL revenue vs COGS + operating expenses"
        currency="K"
        startDate="2026-01-01"
        endDate="2026-12-31"
        fixedTrends={[
          { period: '2026-11-01', revenue: '5400', cost: '1422600', margin: '-1417200', invoiceCount: 0 },
        ]}
      />
    );

    expect(biApi.salesTrends).not.toHaveBeenCalled();
    expect(screen.getByText(/Total income/)).toBeInTheDocument();
    expect(screen.getByText(/K5,400\.00/)).toBeInTheDocument();
    expect(screen.getByText(/K1,422,600\.00/)).toBeInTheDocument();
    // Fixed GL series has no timeframe switching.
    expect(screen.queryByRole('button', { name: /Timeframe:/ })).not.toBeInTheDocument();
    // Pinned today is 13 Dec 2026: December is plotted but flagged partial.
    expect(screen.getByText(/Latest month is in progress/)).toBeInTheDocument();
  });

  it('does not plot future months of an in-progress financial year', async () => {
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));

    render(
      <SalesOverviewChart
        title="Revenue & Cost Trend (FY-2026)"
        currency="K"
        startDate="2026-01-01"
        endDate="2026-12-31"
        fixedTrends={[
          { period: '2026-11-01', revenue: '5400', cost: '2150', margin: '3250', invoiceCount: 0 },
        ]}
      />
    );

    expect(screen.getByText('Nov')).toBeInTheDocument();
    expect(screen.queryByText('Dec')).not.toBeInTheDocument();
    expect(screen.getByText(/Latest month is in progress/)).toBeInTheDocument();
  });

  it('renders a short compact variant without subtitle, totals, or partial note', async () => {
    const { container } = render(
      <SalesOverviewChart
        title="Revenue & Cost Trend (FY-2026)"
        subtitle="GL revenue vs COGS + operating expenses"
        currency="K"
        startDate="2026-01-01"
        endDate="2026-12-31"
        compact
        fixedTrends={[
          { period: '2026-11-01', revenue: '5400', cost: '2150', margin: '3250', invoiceCount: 0 },
        ]}
      />
    );

    expect(biApi.salesTrends).not.toHaveBeenCalled();
    expect(screen.getByText('Revenue & Cost Trend (FY-2026)')).toBeInTheDocument();
    expect(screen.queryByText('GL revenue vs COGS + operating expenses')).not.toBeInTheDocument();
    expect(screen.queryByText(/Total income/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Latest month is in progress/)).not.toBeInTheDocument();
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('h-32');
    expect(container.querySelector('section')?.getAttribute('class')).toContain('compact');
  });
});
