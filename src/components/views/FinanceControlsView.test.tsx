import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { setCurrentViewMock, getReportMock } = vi.hoisted(() => ({
  setCurrentViewMock: vi.fn(),
  getReportMock: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'ZMW' },
    openSettingsDestination: vi.fn(),
    setCurrentView: setCurrentViewMock,
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'admin', displayName: 'Admin User' },
    hasPermission: () => true,
  }),
}));

vi.mock('../../services/financeControlsApi', () => ({
  financeControlsApi: {
    listPolicies: vi.fn().mockResolvedValue([]),
    listApprovals: vi.fn().mockResolvedValue([]),
    listPeriods: vi.fn().mockResolvedValue([]),
    getChecklist: vi.fn().mockResolvedValue({ tasks: [] }),
    dashboardAlerts: vi.fn().mockResolvedValue({ alerts: [], counts: {} }),
    listSchedules: vi.fn().mockResolvedValue({ schedules: [], availableReports: [] }),
    getReport: (...args: unknown[]) => getReportMock(...args),
    getOperationalControlSummary: vi.fn().mockResolvedValue(null),
    approve: vi.fn(),
    reject: vi.fn(),
    cancelApproval: vi.fn(),
    createSchedule: vi.fn(),
    updateSchedule: vi.fn(),
    deleteSchedule: vi.fn(),
    runSchedule: vi.fn(),
    runDueSchedules: vi.fn().mockResolvedValue({ results: [] }),
  },
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listExpenseClaims: vi.fn().mockResolvedValue([]),
    listBankAccounts: vi.fn().mockResolvedValue([]),
    listAccountingControlEvents: vi.fn().mockResolvedValue([]),
    getExpenseClaimWorkspace: vi.fn().mockResolvedValue({}),
    listStockCountLocations: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  accountingApi: {
    listAccounts: vi.fn().mockResolvedValue([]),
  },
}));

import { FinanceControlsView } from './FinanceControlsView';

const profitabilityReport = {
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  rows: [
    {
      jobId: 7,
      jobNumber: 'JOB-7',
      customerName: 'Acme',
      status: 'completed',
      jobDate: '2026-11-01',
      invoicedRevenue: '3500.0000',
      actualCost: '625.0000',
      realizedProfit: '2875.0000',
      realizedMarginPct: '82.14',
      budgetVariance: '75.0000',
      quotedPrice: '3500.0000',
      actualMaterialCost: '420.0000',
      actualLabourCost: '150.0000',
      actualMachineCost: '30.0000',
      actualWasteCost: '40.0000',
      invoiceNumber: 'INV-99',
      orderedQty: '100.0000',
      invoicedQty: '100.0000',
      deliveredQty: '100.0000',
    },
  ],
  totals: {
    jobCount: 1,
    actualCost: '625.0000',
    invoicedRevenue: '3500.0000',
    realizedProfit: '2875.0000',
    realizedMarginPct: '82.14',
  },
};

const wipReport = {
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  rows: [
    {
      jobId: 7,
      jobNumber: 'JOB-7',
      customerName: 'Acme',
      status: 'in_production',
      jobDate: '2026-10-01',
      ageDays: 45,
      wipBalance: '1000.0000',
      wipAccumulated: '1600.0000',
      wipRelieved: '600.0000',
      title: 'Booklets',
    },
  ],
  buckets: { '0-7': '0.0000', '8-30': '0.0000', '31-60': '1000.0000', '60+': '0.0000' },
  totalWip: '1000.0000',
};

beforeEach(() => {
  vi.clearAllMocks();
  getReportMock.mockImplementation(async (key: string) => {
    if (key === 'wipAging') return wipReport;
    return profitabilityReport;
  });
});

describe('FinanceControlsView operational reports', () => {
  it('auto-loads on tab open, formats money/% columns, and drills down to the job', async () => {
    render(<FinanceControlsView />);

    fireEvent.click(screen.getByRole('tab', { name: /Operational Reports/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Printing Job Profitability' }));

    await waitFor(() => {
      expect(getReportMock).toHaveBeenCalledWith('jobProfitability', {
        startDate: undefined,
        endDate: undefined,
      });
    });

    // Formatted money + percent values from backend fields beyond column 10
    expect((await screen.findAllByText('82.1%')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('K3,500.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('K2,875.00').length).toBeGreaterThan(0);
    expect(screen.getByText(/1 row/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export CSV/i })).toBeInTheDocument();

    // Job number drill-down navigates to Production Schedule with job target
    fireEvent.click(screen.getByRole('button', { name: 'JOB-7' }));
    expect(setCurrentViewMock).toHaveBeenCalledWith('production-schedule');
  });

  it('renders WIP aging buckets and ageDays', async () => {
    render(<FinanceControlsView />);

    fireEvent.click(screen.getByRole('tab', { name: /Operational Reports/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Printing Job Profitability' }));
    await screen.findAllByText('82.1%');

    fireEvent.click(screen.getByRole('button', { name: 'WIP Aging' }));

    await waitFor(() => {
      expect(screen.getByText('31-60 days')).toBeInTheDocument();
    });
    expect(screen.getByText('Total WIP')).toBeInTheDocument();
    expect(screen.getByText('45')).toBeInTheDocument();
  });
});
