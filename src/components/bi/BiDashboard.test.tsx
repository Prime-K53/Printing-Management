import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BiDashboard } from './BiDashboard';
import { biApi } from '../../services/v2Api';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'K' },
    triggerShortcutNotice: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Test Co', role: 'Administrator' },
  }),
}));

vi.mock('../../services/v2Api', () => ({
  biApi: {
    kpiScorecard: vi.fn(),
    arAgeing: vi.fn(),
    salesSplit: vi.fn(),
    stockValuation: vi.fn(),
    jobEfficiency: vi.fn(),
    payrollCost: vi.fn(),
    kpiTargets: vi.fn(),
    salesTrends: vi.fn(),
    salesTrendsGrouped: vi.fn(),
    upsertKpiTarget: vi.fn(),
    drilldownRevenue: vi.fn(),
    cashFlowForecast: vi.fn(),
    productionDemandForecast: vi.fn(),
    customerTrends: vi.fn(),
    supplierPerformance: vi.fn(),
    machineEfficiency: vi.fn(),
    pricingScenario: vi.fn(),
  },
}));

describe('BiDashboard Forecasting & Planning Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(biApi.kpiScorecard).mockResolvedValue({
      kpis: {
        totalInvoices: 4,
        totalRevenue: '12000.00',
        totalCost: '5000.00',
        grossProfit: '7000.00',
        grossMargin: '58.33',
        revenueTarget: null,
        revenueVariance: null,
        totalCustomers: 3,
        totalInventoryItems: 5,
        outstandingReceivables: '2400.00',
      },
    });
    vi.mocked(biApi.arAgeing).mockResolvedValue({ buckets: [] });
    vi.mocked(biApi.salesSplit).mockResolvedValue({ settled: '9600', outstanding: '2400', total: '12000' });
    vi.mocked(biApi.stockValuation).mockResolvedValue({ items: [] });
    vi.mocked(biApi.jobEfficiency).mockResolvedValue({ jobs: [] });
    vi.mocked(biApi.payrollCost).mockResolvedValue({
      totalGross: '0',
      totalPAYE: '0',
      totalPensionEmployee: '0',
      totalPensionEmployer: '0',
      totalOtherDeductions: '0',
      totalNet: '0',
      headcount: 0,
    });
    vi.mocked(biApi.kpiTargets).mockResolvedValue({ targets: [] });
    vi.mocked(biApi.salesTrends).mockResolvedValue({ trends: [] });
    vi.mocked(biApi.cashFlowForecast).mockResolvedValue({
      asOfDate: '2026-12-11',
      horizonDays: 90,
      openingCash: '50000.00',
      bankAccounts: [{ accountId: 1, code: '1010', name: 'Operating Checking', balance: '50000.00' }],
      totalExpectedInflowsGross: '12000.00',
      totalExpectedInflowsWeighted: '10800.00',
      totalExpectedOutflows: '4500.00',
      projectedNetCashFlow: '6300.00',
      projectedEndingCash: '56300.00',
      lowestProjectedCash: '50000.00',
      lowestProjectedDate: '2026-12-11',
      cashShortfallRisk: false,
      historical90dInflowRunRatePerWeek: '1200.00',
      historical90dOutflowRunRatePerWeek: '500.00',
      estimatedMonthlyPayroll: '0.00',
      buckets: [],
      weeklyProjection: [
        {
          weekIndex: 1,
          weekStart: '2026-12-11',
          weekEnd: '2026-12-17',
          expectedInflowsGross: '5000.00',
          expectedInflowsWeighted: '4500.00',
          expectedOutflows: '1500.00',
          netFlowWeighted: '3000.00',
          projectedCashGross: '53500.00',
          projectedCashWeighted: '53000.00',
        },
      ],
      upcomingItems: [],
    });
    vi.mocked(biApi.pricingScenario).mockResolvedValue({
      lookbackDays: 365,
      minimumMarginFloorPct: '15.0',
      defaultMarkupPct: '35.0',
      inputs: {
        priceChangePct: 0,
        volumeChangePct: 0,
        paperCostChangePct: 0,
        tonerCostChangePct: 0,
        labourOverheadChangePct: 0,
        wasteReductionPct: 0,
        targetGrossMarginPct: 40,
        jobTypeFilter: 'all',
      },
      baseline: {
        revenue: '12000.00',
        paperCost: '3000.00',
        tonerCost: '800.00',
        wasteCost: '200.00',
        labourAndMachineCost: '1000.00',
        otherCogs: '0.00',
        totalCogs: '5000.00',
        grossProfit: '7000.00',
        grossMarginPct: '58.3',
        operatingExpenses: '2000.00',
        netOperatingProfit: '5000.00',
        netMarginPct: '41.7',
        breakEvenRevenue: '3428.57',
        jobCount: 4,
      },
      projected: {
        revenue: '12000.00',
        paperCost: '3000.00',
        tonerCost: '800.00',
        wasteCost: '200.00',
        labourAndMachineCost: '1000.00',
        otherCogs: '0.00',
        totalCogs: '5000.00',
        grossProfit: '7000.00',
        grossMarginPct: '58.3',
        operatingExpenses: '2000.00',
        netOperatingProfit: '5000.00',
        netMarginPct: '41.7',
        breakEvenRevenue: '3428.57',
        jobCount: 4,
      },
      deltas: {
        revenueDelta: '0.00',
        grossProfitDelta: '0.00',
        grossMarginPtsDelta: '0.0',
        netProfitDelta: '0.00',
      },
      requiredPriceChangeForTargetMarginPct: '-30.6',
      sensitivityMatrix: [],
      byJobType: [],
    });
  });

  it('renders executive overview and switches into forecasting & simulator tabs', async () => {
    render(<BiDashboard />);

    await waitFor(() => {
      expect(screen.getByText('Business Intelligence & Forecasting')).toBeInTheDocument();
    });

    expect(screen.getByRole('tab', { name: /Cash-Flow Forecast/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Production Demand/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Customer Trends/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Supplier Scoring/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Machine Efficiency/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Pricing Simulator/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Cash-Flow Forecast/i }));
    await waitFor(() => {
      expect(biApi.cashFlowForecast).toHaveBeenCalledWith(90);
      expect(screen.getByText('Weekly Cash-Flow Projection')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Pricing Simulator/i }));
    await waitFor(() => {
      expect(screen.getByText('Pricing & Profitability Scenario Simulator')).toBeInTheDocument();
    });
  });
});
