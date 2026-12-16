import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ExaminationView } from './ExaminationView';

const addExamPapersBatchMock = vi.fn().mockResolvedValue([]);

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Printing Press', currency: 'ZMW' },
    customers: [{ id: 'cust-1', companyName: 'St. Mary Academy' }],
    inventoryItems: [
      { id: '10', sku: 'PP-EXBOOK-A4', name: 'Exercise Book', type: 'printed_product', price: 14, cost: 6.4, onHand: 0 },
      { id: '11', sku: 'PS-DUPLEX-EXAM', name: 'Exam Printing Service', type: 'printing_service', price: 2.5, cost: 0.5, onHand: 0 },
      { id: '12', sku: 'PPR-A4', name: 'A4 Bond Paper', type: 'raw_material', price: 0, cost: 0.29, onHand: 5000, purchaseUnit: 'Ream', usageUnit: 'Sheet' },
      { id: '13', sku: 'TNR-BLK', name: 'Black Toner', type: 'raw_material', price: 0, cost: 0.032, onHand: 100, purchaseUnit: 'Cartridge', usageUnit: 'Impression' },
    ],
    examPapers: [
      {
        id: 'ep-1',
        backendId: 101,
        jobNumber: 'EXM-101',
        schoolCustomerId: 'cust-1',
        schoolName: 'St. Mary Academy',
        assessmentName: 'Term 2 Mock',
        className: 'Grade 12',
        subjectName: 'Mathematics',
        learnersCount: 120,
        pricePerLearner: 15,
        pages: 8,
        sheetsUsed: 480,
        impressionsUsed: 960,
        status: 'queued',
        productionDate: '2026-07-01',
        bindingType: 'Stapled',
        paperCost: 24,
        tonerCost: 9.6,
        materialCost: 33.6,
        totalRevenue: 1800,
      },
    ],
    printingContracts: [],
    addExamPapersBatch: addExamPapersBatchMock,
    updateExamPaper: vi.fn(),
    editExamPaper: vi.fn(),
    updateExamPaperStatus: vi.fn(),
    deliverExamPaper: vi.fn(),
    deleteExamPaper: vi.fn(),
    cancelExamPaper: vi.fn(),
    reprintExamPaper: vi.fn(),
    getExamPaperEvents: vi.fn().mockResolvedValue([]),
    getExamReconciliation: vi.fn().mockResolvedValue({ checks: [] }),
    createConsolidatedSchoolInvoice: vi.fn(),
    linkExamPapersInvoice: vi.fn(),
    getRawUsageUnitCost: () => 0.05,
    getInvoiceById: vi.fn(),
    openDocumentPreview: vi.fn(),
    setCurrentView: vi.fn(),
    triggerShortcutNotice: vi.fn(),
    showTransactionSuccess: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime Printing Press', slug: 'prime', role: 'Administrator' },
    hasPermission: () => true,
    authenticated: true,
    permissions: ['exams:view_confidential', 'exams:create'],
  }),
}));

// This suite exercises the desktop Batch Planner <table>; jsdom defaults to
// 1024px (compact-card branch), so pin the desktop width.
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

vi.mock('../../services/printingApi', () => ({
  printingApi: {
    getExamBatchGroup: vi.fn().mockResolvedValue(null),
    listExamBatches: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../../hooks/useExamGroupSelection', () => ({
  useExamGroupSelection: () => ({
    examBatches: [],
    selectedBatchId: null,
    setSelectedBatchId: vi.fn(),
    resolvedGroup: null,
    groupStatus: 'empty',
    groupError: null,
    refreshGroup: vi.fn(),
  }),
}));

vi.mock('../common/CustomerBranchSelect', () => ({
  CustomerBranchSelect: () => null,
  useCustomerBranches: () => ({ branches: [], loading: false }),
  withBranchNote: (n: string) => n,
}));

describe('ExaminationView consolidated batch workflow & Batch Planner inputs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('integrates batch workflow, search/school filters, and status tabs inside the single Examination Batches surface', () => {
    const { container } = render(<ExaminationView />);

    const surfaceCards = container.querySelectorAll('section.surface');
    // MetricTiles render as Rounding Analytics cards (no .surface); only the
    // consolidated Examination Batches surface card remains a <section class="surface">.
    expect(surfaceCards.length).toBe(1);

    const mainSurface = screen.getByText('Examination Batches').closest('section.surface');
    expect(mainSurface).not.toBeNull();
    expect(mainSurface!.textContent).toContain('Examination Batches');
    expect(mainSurface!.textContent).toContain('Batch workflow');
    expect(mainSurface!.contains(screen.getByLabelText('Select examination batch'))).toBe(true);
    expect(mainSurface!.contains(screen.getByPlaceholderText('Search school, class, subject, job...'))).toBe(true);
    expect(mainSurface!.contains(screen.getByRole('button', { name: /Generate Production & Invoice/i }))).toBe(true);
    expect(mainSurface!.contains(screen.getByRole('button', { name: 'All' }))).toBe(true);
    expect(mainSurface!.contains(screen.getByRole('button', { name: 'QC Hold' }))).toBe(true);
  });

  it('gives the Batch Planner table fixed column proportions and app-input sizing on all number inputs', () => {
    render(<ExaminationView />);

    fireEvent.click(screen.getByRole('button', { name: /Schedule Exams/i }));

    const classInput = screen.getByLabelText('Class row 1');
    const learnersInput = screen.getByLabelText('Number of learners row 1');
    const rateInput = screen.getByLabelText('Rate per learner row 1');
    const sheetsInput = screen.getByLabelText('Sheets per learner row 1');
    const pagesInput = screen.getByLabelText('Printed pages per learner row 1');
    const prodDateInput = screen.getByLabelText(/Production date/i);

    const plannerTable = classInput.closest('table');
    expect(plannerTable?.className).toContain('table-fixed');

    expect(classInput.className).toContain('app-input');
    expect(classInput.className).toContain('min-w-0');

    for (const numInput of [learnersInput, rateInput, sheetsInput, pagesInput]) {
      expect(numInput.className).toContain('app-input');
      expect(numInput.className).toContain('app-input-mono');
      expect(numInput.className).toContain('min-w-0');
    }

    expect(prodDateInput.className).toContain('app-input');
    expect(prodDateInput.className).toContain('app-input-mono');
  });

  it('excludes printed_product from Billing service item and submits active printing_service with distinct paper and toner', async () => {
    render(<ExaminationView />);

    fireEvent.click(screen.getByRole('button', { name: /Schedule Exams/i }));

    const serviceSelect = screen.getByLabelText(/Billing service item/i) as HTMLSelectElement;
    const optionValues = Array.from(serviceSelect.options).map(o => o.value);
    expect(optionValues).not.toContain('10');
    expect(optionValues).toContain('11');
    expect(serviceSelect.value).toBe('11');

    fireEvent.click(screen.getByRole('button', { name: /Queue 2 Class Exam Jobs/i }));

    await waitFor(() => expect(addExamPapersBatchMock).toHaveBeenCalledTimes(1));
    const [submittedPapers] = addExamPapersBatchMock.mock.calls[0];
    expect(submittedPapers).toHaveLength(2);
    expect(submittedPapers[0].printingItemId).toBe('11');
    expect(submittedPapers[0].rawPaperItemId).toBe('12');
    expect(submittedPapers[0].rawTonerItemId).toBe('13');
  });
});
