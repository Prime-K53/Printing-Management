import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProductionPlanningOverview } from '../production/planningTypes';

const {
  listJobsMock,
  getJobProfitabilityMock,
  getOverviewMock,
  runAutoScheduleMock,
  upsertShiftsMock,
  scheduleJobMock,
} = vi.hoisted(() => ({
  listJobsMock: vi.fn(),
  getJobProfitabilityMock: vi.fn(),
  getOverviewMock: vi.fn(),
  runAutoScheduleMock: vi.fn(),
  upsertShiftsMock: vi.fn(),
  scheduleJobMock: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'ZMW' },
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Test Co', role: 'Administrator' },
  }),
}));

vi.mock('../../services/printingApi', () => ({
  printingApi: {
    listJobs: listJobsMock,
    getJobProfitability: getJobProfitabilityMock,
    cancelJob: vi.fn(),
    invoiceJob: vi.fn(),
    reprintJob: vi.fn(),
    approveBudget: vi.fn(),
    reserveJobMaterials: vi.fn(),
    issueJobMaterials: vi.fn(),
    consumeJobMaterials: vi.fn(),
    returnJobMaterials: vi.fn(),
    recordJobOperation: vi.fn(),
    recordJobFinishing: vi.fn(),
    recordJobQc: vi.fn(),
    createMachine: vi.fn(),
  },
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    getProductionPlanningOverview: getOverviewMock,
    runProductionAutoSchedule: runAutoScheduleMock,
    upsertMachineShifts: upsertShiftsMock,
    addMachineCalendarException: vi.fn(),
    deleteMachineCalendarException: vi.fn(),
    logMachineDowntime: vi.fn(),
    scheduleProductionJob: scheduleJobMock,
    deleteProductionScheduleSlot: vi.fn(),
    updateJobPlanningMetadata: vi.fn(),
    assignJobMachine: vi.fn(),
    moveJobStage: vi.fn(),
  },
}));

// This suite exercises the desktop board + finite-schedule tables; jsdom defaults
// to 1024px (card branch below 1200px), so pin the desktop width.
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

import { ProductionScheduleView } from './ProductionScheduleView';
import { openJobRecord } from '../../services/recordNavigation';

const MOCK_OVERVIEW: ProductionPlanningOverview = {
  horizonDays: 7,
  anchorAt: '2026-06-01T08:00:00.000Z',
  summary: {
    activeJobs: 2,
    scheduledJobs: 1,
    unscheduledJobs: 1,
    activeMachines: 1,
    totalMachines: 1,
    fleetAvailableHours: 40,
    fleetScheduledHours: 6,
    fleetBacklogHours: 4,
    avgUtilisationPct: 15,
    conflictCount: 1,
    criticalConflictCount: 1,
    bottleneckMachineCount: 1,
    delayedJobCount: 1,
    atRiskJobCount: 0,
  },
  machines: [
    {
      machineId: 10,
      machineCode: 'PRESS-01',
      name: 'Heidelberg Speedmaster',
      machineType: 'offset_press',
      status: 'active',
      supportsDuplex: true,
      maxPaperSize: 'A2',
      speedPpm: 120,
      effectiveSpeedPpm: 120,
      speedSource: 'configured',
      usingDefaultShifts: false,
      shiftGrossHours: 40,
      blockedDowntimeHours: 2,
      netAvailableHours: 38,
      scheduledHours: 6,
      backlogUnscheduledHours: 4,
      totalRequiredHours: 10,
      remainingFreeHours: 32,
      utilisationPct: 92,
      slotCount: 1,
      unscheduledJobCount: 1,
      conflictCount: 1,
      isBottleneck: true,
      bottleneckSeverity: 'warning',
      bottleneckReasons: ['Utilisation at 92% across 7-day horizon'],
      recommendation: 'Consider scheduling overtime shift.',
      dailyCapacity: [
        {
          date: '2026-06-01',
          dayOfWeek: 1,
          shiftMinutes: 480,
          blockedMinutes: 0,
          availableMinutes: 480,
          scheduledMinutes: 360,
          availableHours: 8,
          scheduledHours: 6,
          utilisationPct: 75,
        },
      ],
    },
  ],
  shiftCalendars: {
    10: [0, 1, 2, 3, 4, 5, 6].map(dow => ({
      machineId: 10,
      dayOfWeek: dow,
      shiftName: 'Standard Day Shift',
      isWorkingDay: dow >= 1 && dow <= 5,
      startMinute: 480,
      endMinute: 960,
      efficiencyPct: 100,
      isDefault: false,
    })),
  },
  exceptions: [
    {
      id: 1,
      machineId: 10,
      machineCode: 'PRESS-01',
      machineName: 'Heidelberg Speedmaster',
      exceptionType: 'maintenance',
      title: 'Roller Cleaning',
      startAt: '2026-06-02T09:00:00.000Z',
      endAt: '2026-06-02T11:00:00.000Z',
      notes: '',
    },
  ],
  downtimeEvents: [],
  slots: [
    {
      id: 501,
      jobId: 1,
      jobNumber: 'JOB-101',
      jobTitle: 'Grade 12 Exam Pack',
      customerName: 'Lusaka High',
      jobType: 'exam_paper',
      jobStatus: 'queued',
      priorityLevel: 'urgent',
      dueDate: '2026-06-01',
      machineId: 10,
      machineCode: 'PRESS-01',
      machineName: 'Heidelberg Speedmaster',
      scheduledStart: '2026-06-01T08:00:00.000Z',
      scheduledEnd: '2026-06-01T14:00:00.000Z',
      setupMinutes: 30,
      runMinutes: 330,
      totalMinutes: 360,
      estimatedImpressions: 39600,
      isLocked: false,
      scheduleSource: 'auto',
      status: 'scheduled',
      notes: '',
    },
  ],
  unscheduledJobs: [
    {
      jobId: 2,
      jobNumber: 'JOB-102',
      title: 'Term Booklet Run',
      customerName: 'Kabwe Academy',
      jobType: 'booklet',
      jobStatus: 'approved',
      priorityLevel: 'normal',
      pages: 24,
      copies: 500,
      printSide: 'duplex',
      impressions: 12000,
      setupMinutes: 15,
      estimatedRunMinutes: 100,
      estimatedTotalMinutes: 115,
      assignedMachineId: null,
      assignedMachineCode: null,
      assignedMachineName: null,
      slotId: null,
      isScheduled: false,
      isLocked: false,
      dueDate: '2026-06-01',
      dueDateSource: 'job',
      estimatedStartAt: '2026-06-02T08:00:00.000Z',
      estimatedCompletionAt: '2026-06-02T09:55:00.000Z',
      varianceHours: 16,
      delayDays: 1,
      delayRisk: 'late',
      hasConflict: false,
      compatibilityWarning: null,
    },
  ],
  jobForecasts: [
    {
      jobId: 1,
      jobNumber: 'JOB-101',
      title: 'Grade 12 Exam Pack',
      customerName: 'Lusaka High',
      jobType: 'exam_paper',
      jobStatus: 'queued',
      priorityLevel: 'urgent',
      pages: 40,
      copies: 990,
      printSide: 'duplex',
      impressions: 39600,
      setupMinutes: 30,
      estimatedRunMinutes: 330,
      estimatedTotalMinutes: 360,
      assignedMachineId: 10,
      assignedMachineCode: 'PRESS-01',
      assignedMachineName: 'Heidelberg Speedmaster',
      slotId: 501,
      isScheduled: true,
      isLocked: false,
      dueDate: '2026-06-01',
      dueDateSource: 'job',
      estimatedStartAt: '2026-06-01T08:00:00.000Z',
      estimatedCompletionAt: '2026-06-01T14:00:00.000Z',
      varianceHours: -4,
      delayDays: 0,
      delayRisk: 'on_track',
      hasConflict: true,
      compatibilityWarning: null,
    },
    {
      jobId: 2,
      jobNumber: 'JOB-102',
      title: 'Term Booklet Run',
      customerName: 'Kabwe Academy',
      jobType: 'booklet',
      jobStatus: 'approved',
      priorityLevel: 'normal',
      pages: 24,
      copies: 500,
      printSide: 'duplex',
      impressions: 12000,
      setupMinutes: 15,
      estimatedRunMinutes: 100,
      estimatedTotalMinutes: 115,
      assignedMachineId: null,
      assignedMachineCode: null,
      assignedMachineName: null,
      slotId: null,
      isScheduled: false,
      isLocked: false,
      dueDate: '2026-06-01',
      dueDateSource: 'job',
      estimatedStartAt: '2026-06-02T08:00:00.000Z',
      estimatedCompletionAt: '2026-06-02T09:55:00.000Z',
      varianceHours: 16,
      delayDays: 1,
      delayRisk: 'late',
      hasConflict: false,
      compatibilityWarning: null,
    },
  ],
  conflicts: [
    {
      id: 'c-1',
      conflictType: 'downtime_overlap',
      severity: 'critical',
      machineId: 10,
      machineCode: 'PRESS-01',
      machineName: 'Heidelberg Speedmaster',
      slotIds: [501],
      jobIds: [1],
      jobNumbers: ['JOB-101'],
      overlapMinutes: 60,
      windowStart: '2026-06-01T12:00:00.000Z',
      windowEnd: '2026-06-01T13:00:00.000Z',
      message: 'Job JOB-101 overlaps planned maintenance',
    },
  ],
  bottlenecks: [],
};

describe('ProductionScheduleView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listJobsMock.mockResolvedValue([
      {
        id: 1,
        jobNumber: 'JOB-101',
        jobType: 'exam_paper',
        title: 'Grade 12 Exam Pack',
        customerName: 'Lusaka High',
        pages: 40,
        copies: 990,
        sheetsUsed: 19800,
        impressionsUsed: 39600,
        paperCost: 120,
        tonerCost: 40,
        extraCost: 10,
        totalCost: 170,
        manualSellingPrice: 400,
        status: 'queued',
        jobDate: '2026-06-01',
        dueDate: '2026-06-01',
        priorityLevel: 'urgent',
        setupMinutes: 30,
      },
      {
        id: 2,
        jobNumber: 'JOB-102',
        jobType: 'booklet',
        title: 'Term Booklet Run',
        customerName: 'Kabwe Academy',
        pages: 24,
        copies: 500,
        sheetsUsed: 6000,
        impressionsUsed: 12000,
        paperCost: 80,
        tonerCost: 25,
        extraCost: 5,
        totalCost: 110,
        manualSellingPrice: 260,
        status: 'approved',
        jobDate: '2026-06-01',
        dueDate: '2026-06-01',
        priorityLevel: 'normal',
        setupMinutes: 15,
      },
    ]);
    getOverviewMock.mockResolvedValue(MOCK_OVERVIEW);
    runAutoScheduleMock.mockResolvedValue({
      scheduledCount: 1,
      lockedCount: 0,
      unscheduledJobIds: [],
      placements: [],
    });
    upsertShiftsMock.mockResolvedValue({ machineId: 10, shifts: [] });
    scheduleJobMock.mockResolvedValue({ slot: { id: 502 }, conflicts: [] });
  });

  it('renders KPI tiles, finite timeline slots, conflicts, and auto-schedules jobs', async () => {
    render(<ProductionScheduleView />);

    await waitFor(() => {
      expect(screen.getByText('Production Planning & Schedule')).toBeInTheDocument();
      expect(screen.getByText('Heidelberg Speedmaster')).toBeInTheDocument();
    });

    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText(/Job JOB-101 overlaps planned maintenance/)).toBeInTheDocument();
    expect(screen.getByText('Term Booklet Run')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Auto-Schedule Finite Capacity/i }));
    await waitFor(() => {
      expect(runAutoScheduleMock).toHaveBeenCalledWith({
        horizonDays: 14,
        respectLocked: true,
        dryRun: false,
      });
    });
  });

  it('navigates between Capacity & Delays, Shifts & Calendars, and Stage Board tabs', async () => {
    render(<ProductionScheduleView />);
    await waitFor(() => expect(screen.getByText('Heidelberg Speedmaster')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /Capacity & Delays/i }));
    expect(screen.getByText('Machine Capacity & Bottleneck Analysis')).toBeInTheDocument();
    expect(screen.getByText('Production Delay & Estimated Completion Forecast')).toBeInTheDocument();
    expect(screen.getByText('Tight Capacity')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Shifts & Calendars/i }));
    expect(screen.getByText('Machine Working Shift Calendar')).toBeInTheDocument();
    expect(screen.getByText('Roller Cleaning')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Save Shift Calendar/i }));
    await waitFor(() => {
      expect(upsertShiftsMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('tab', { name: /Stage Board & Ops/i }));
    expect(screen.getByText('Machine Ops')).toBeInTheDocument();
    expect(screen.getByText('Grade 12 Exam Pack')).toBeInTheDocument();
  });

  it('opens ScheduleJobModal from unscheduled row and submits slot placement', async () => {
    render(<ProductionScheduleView />);
    await waitFor(() => expect(screen.getByText('Term Booklet Run')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/i }));
    await waitFor(() => {
      expect(screen.getByText('Schedule Production Job')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Assign Schedule Slot/i }));
    await waitFor(() => {
      expect(scheduleJobMock).toHaveBeenCalledTimes(1);
    });
  });

  it('opens a job via record navigation and renders the full profitability breakdown', async () => {
    getJobProfitabilityMock.mockResolvedValue({
      jobId: 1,
      jobNumber: 'JOB-101',
      title: 'Grade 12 Exam Pack',
      status: 'queued',
      quotedRevenue: 3500,
      invoicedRevenue: 3500,
      approvedBudget: { material: 300, labour: 200, machine: 50, total: 550 },
      actualCosts: {
        material: 420,
        wasteMemoIncludedInMaterial: 40,
        labour: 150,
        machine: 30,
        baseJobTotal: 600,
        reprintTotal: 25,
        combinedTotal: 625,
      },
      budgetVariance: 75,
      actualProfit: 2875,
      profitMarginPct: 82.142857,
      reprints: [{ id: 9, jobNumber: 'JOB-109', reprintReason: 'Misprint', totalCost: 25 }],
    });

    openJobRecord({ recordId: 1 });
    render(<ProductionScheduleView />);

    await waitFor(() => {
      expect(screen.getByText('Actual costs')).toBeInTheDocument();
    });
    expect(getJobProfitabilityMock).toHaveBeenCalledWith(1);
    // Nested breakdowns that the old scalar-only renderer hid
    expect(screen.getByText('Approved budget')).toBeInTheDocument();
    expect(screen.getByText('JOB-109')).toBeInTheDocument();
    expect(screen.getByText(/Misprint/)).toBeInTheDocument();
    // Breakdown renders in a portalled ModalShell (document.body), not the host container
    expect(document.body.textContent).toContain('K420.00');
    // Margin is a percentage, not currency
    expect(screen.getByText('82.1%')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('K82.14');
    // Dedicated operation capture (incl. spoilage sheets) is present
    expect(screen.getByText('Record Production Operation')).toBeInTheDocument();
    expect(screen.getByLabelText(/Spoilage sheets/i)).toBeInTheDocument();
  });
});
