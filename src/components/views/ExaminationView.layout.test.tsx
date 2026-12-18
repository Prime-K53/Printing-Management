import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ExaminationView } from './ExaminationView';

const addExamPapersBatchMock = vi.fn().mockResolvedValue([
  {
    id: 'ep-new-1',
    backendId: 201,
    batchId: 11,
    jobNumber: 'EXM-201',
    schoolCustomerId: 'cust-1',
    assessmentName: 'Term 2 Mock',
    className: 'Form 1',
    subjectName: 'All Subjects (Class Pack)',
    learnersCount: 180,
    pricePerLearner: 1000,
    pages: 22,
    sheetsPerLearner: 12,
    copies: 180,
    sheetsUsed: 2184,
    impressionsUsed: 4004,
    paperCost: 1000,
    tonerCost: 553.99,
    materialCost: 1553.99,
    status: 'queued',
    productionDate: '2026-07-01',
  },
  {
    id: 'ep-new-2',
    backendId: 202,
    batchId: 12,
    jobNumber: 'EXM-202',
    schoolCustomerId: 'cust-1',
    assessmentName: 'Term 2 Mock',
    className: 'Form 2',
    subjectName: 'All Subjects (Class Pack)',
    learnersCount: 340,
    pricePerLearner: 1000,
    pages: 26,
    sheetsPerLearner: 14,
    copies: 340,
    sheetsUsed: 4788,
    impressionsUsed: 8892,
    paperCost: 0,
    tonerCost: 0,
    materialCost: 0,
    status: 'queued',
    productionDate: '2026-07-01',
  },
]);
const completeExamClassProductionMock = vi.fn().mockResolvedValue({});
const showTransactionSuccessMock = vi.fn();

let mockExamPapers: any[] = [];

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Printing Press', currency: 'ZMW', salesTaxRate: 0.16 },
    customers: [{ id: 'cust-1', companyName: 'St. Mary Academy' }],
    inventoryItems: [
      { id: '10', sku: 'PP-EXBOOK-A4', name: 'Exercise Book', type: 'printed_product', price: 14, cost: 6.4, onHand: 0 },
      { id: '11', sku: 'PS-DUPLEX-EXAM', name: 'Exam Printing Service', type: 'printing_service', price: 2.5, cost: 0.5, onHand: 0 },
      { id: '12', sku: 'PPR-A4', name: 'A4 Bond Paper', type: 'raw_material', price: 0, cost: 0.29, onHand: 5000, purchaseUnit: 'Ream', usageUnit: 'Sheet' },
      { id: '13', sku: 'TNR-BLK', name: 'Black Toner', type: 'raw_material', price: 0, cost: 0.032, onHand: 100, purchaseUnit: 'Cartridge', usageUnit: 'Impression' },
    ],
    examPapers: mockExamPapers,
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
    completeExamClassProduction: completeExamClassProductionMock,
    createConsolidatedSchoolInvoice: vi.fn(),
    linkExamPapersInvoice: vi.fn(),
    getRawUsageUnitCost: () => 0.05,
    getInvoiceById: vi.fn(),
    openDocumentPreview: vi.fn(),
    setCurrentView: vi.fn(),
    triggerShortcutNotice: vi.fn(),
    showTransactionSuccess: showTransactionSuccessMock,
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime Printing Press', slug: 'prime', role: 'Administrator' },
    hasPermission: () => true,
    authenticated: true,
    permissions: ['exams:view_confidential', 'exams:create', 'exams:produce', 'exams:qc', 'exams:invoice'],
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

vi.mock('../common/CustomerBranchSelect', () => ({
  CustomerBranchSelect: () => null,
  useCustomerBranches: () => ({ branches: [], loading: false }),
  withBranchNote: (n: string) => n,
}));

describe('ExaminationView consolidated batch workflow & Batch Planner inputs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExamPapers = [
      {
        id: 'ep-1',
        backendId: 101,
        batchId: 501,
        jobNumber: 'EXM-101',
        schoolCustomerId: 'cust-1',
        schoolName: 'St. Mary Academy',
        assessmentName: 'Term 2 Mock',
        className: 'Grade 12',
        subjectName: 'All Subjects (Class Pack)',
        learnersCount: 120,
        pricePerLearner: 15,
        pages: 8,
        sheetsPerLearner: 4,
        copies: 120,
        teacherCopies: 2,
        plannedProductionQuantity: 122,
        sheetsUsed: 488,
        impressionsUsed: 976,
        status: 'queued',
        productionDate: '2026-07-01',
        bindingType: 'Stapled',
        paperSize: 'A4',
        printSide: 'Duplex',
        rawPaperItemId: '12',
        rawTonerItemId: '13',
        paperCost: 24,
        tonerCost: 9.6,
        materialCost: 33.6,
        totalRevenue: 1800,
      },
    ];
  });

  it('removes Batch workflow selector/button from the Batches page and keeps filters and status tabs', () => {
    const { container } = render(<ExaminationView />);

    const surfaceCards = container.querySelectorAll('section.surface');
    expect(surfaceCards.length).toBe(1);

    const mainSurface = screen.getByText('Examination Batches').closest('section.surface');
    expect(mainSurface).not.toBeNull();
    expect(mainSurface!.textContent).toContain('Examination Batches');
    expect(mainSurface!.textContent).not.toContain('Batch workflow');
    expect(screen.queryByLabelText('Select examination batch')).toBeNull();
    expect(screen.queryByRole('button', { name: /Generate Production & Invoice/i })).toBeNull();
    expect(mainSurface!.contains(screen.getByPlaceholderText('Search school, class, subject, job...'))).toBe(true);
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

  it('shows batch billing amount (not material cost) and unbracketed job number in the scheduled modal', async () => {
    render(<ExaminationView />);

    fireEvent.click(screen.getByRole('button', { name: /Schedule Exams/i }));

    const serviceSelect = screen.getByLabelText(/Billing service item/i) as HTMLSelectElement;
    const optionValues = Array.from(serviceSelect.options).map(o => o.value);
    expect(optionValues).not.toContain('10');
    expect(optionValues).toContain('11');
    expect(serviceSelect.value).toBe('11');

    fireEvent.click(screen.getByRole('button', { name: /Queue 2 Class Exam Jobs/i }));

    await waitFor(() => expect(addExamPapersBatchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(showTransactionSuccessMock).toHaveBeenCalledTimes(1));
    const [submittedPapers] = addExamPapersBatchMock.mock.calls[0];
    expect(submittedPapers).toHaveLength(2);
    expect(submittedPapers[0].printingItemId).toBe('11');
    expect(submittedPapers[0].rawPaperItemId).toBe('12');
    expect(submittedPapers[0].rawTonerItemId).toBe('13');

    const successPayload = showTransactionSuccessMock.mock.calls[0][0];
    // 180 * 1000 + 340 * 1000 = 520,000 (NOT 1,553.99 material cost)
    expect(successPayload.amountLabel).toContain('520,000');
    expect(successPayload.documentNumber).toBe('EXM-201');
    expect(successPayload.documentNumber).not.toMatch(/\(\+\d+\)/);
  });

  it('opens a batch with 2 columns, class pack page estimate, Complete Production modal (pages/sheets/wastage), and Generate Sales Invoice', async () => {
    render(<ExaminationView />);

    // Open the St. Mary Academy batch
    fireEvent.click(screen.getByRole('button', { name: /Open St\. Mary Academy examination batch/i }));

    // Right preview shows Class Preview & estimated pages per class pack (120 * 8 = 960)
    expect(screen.getByText(/Grade 12 — Class Preview/i)).toBeTruthy();
    expect(screen.getByText(/960 est\. pages \/ pack/i)).toBeTruthy();

    // Generate Sales Invoice is inside the opened batch header, disabled until all classes complete
    const invBtn = screen.getByRole('button', { name: /Generate Sales Invoice/i }) as HTMLButtonElement;
    expect(invBtn.disabled).toBe(true);

    // Open Complete Production modal from class preview header
    fireEvent.click(screen.getByRole('button', { name: /Complete Production/i }));

    const pagesInput = screen.getByLabelText(/Exact Printed Pages per Learner/i) as HTMLInputElement;
    const sheetsInput = screen.getByLabelText(/Exact Sheets per Learner/i) as HTMLInputElement;
    const wasteSheetsInput = screen.getByLabelText(/Wasted Papers \(Sheets\)/i) as HTMLInputElement;
    const wastePagesInput = screen.getByLabelText(/Wasted Printed Pages \(Toner\)/i) as HTMLInputElement;

    fireEvent.change(pagesInput, { target: { value: '10' } });
    fireEvent.change(sheetsInput, { target: { value: '5' } });
    fireEvent.change(wasteSheetsInput, { target: { value: '15' } });
    fireEvent.change(wastePagesInput, { target: { value: '24' } });

    fireEvent.click(screen.getByRole('button', { name: /Confirm & Deduct Inventory/i }));

    await waitFor(() =>
      expect(completeExamClassProductionMock).toHaveBeenCalledWith(501, {
        actualPagesPerLearner: 10,
        actualSheetsPerLearner: 5,
        wastageSheets: 15,
        wastagePrintedPages: 24,
        notes: undefined,
      })
    );
  });

  it('enables Generate Sales Invoice once all classes in the opened batch have completed production', () => {
    mockExamPapers = [
      {
        ...mockExamPapers[0],
        status: 'completed',
        qcStatus: 'passed',
      },
    ];
    render(<ExaminationView />);
    fireEvent.click(screen.getByRole('button', { name: /Open St\. Mary Academy examination batch/i }));
    const invBtn = screen.getByRole('button', { name: /Generate Sales Invoice/i }) as HTMLButtonElement;
    expect(invBtn.disabled).toBe(false);
  });

  it('updates live inventory deduction preview and displays lower material cost & higher margin when fewer papers and toner are used', async () => {
    const { rerender } = render(<ExaminationView />);
    fireEvent.click(screen.getByRole('button', { name: /Open St\. Mary Academy examination batch/i }));
    fireEvent.click(screen.getByRole('button', { name: /Complete Production/i }));

    // Planned was 8 pages / 4 sheets for 122 copies (976 imp / 488 sheets); enter LOWER 4 pages / 2 sheets => 488 imp / 244 sheets
    fireEvent.change(screen.getByLabelText(/Exact Printed Pages per Learner/i), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText(/Exact Sheets per Learner/i), { target: { value: '2' } });

    expect(screen.getByText(/^244 sheets$/i)).toBeInTheDocument();
    expect(screen.getByText(/^488 pages$/i)).toBeInTheDocument();
    // 244 * 0.05 + 488 * 0.05 = 36.60 (mock getRawUsageUnitCost returns 0.05 for both)
    expect(screen.getByText(/Total Material:.*36\.60/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Confirm & Deduct Inventory/i }));
    await waitFor(() =>
      expect(completeExamClassProductionMock).toHaveBeenCalledWith(501, {
        actualPagesPerLearner: 4,
        actualSheetsPerLearner: 2,
        wastageSheets: 0,
        wastagePrintedPages: 0,
        notes: undefined,
      })
    );

    // Simulate refreshed backend paper after lower actual completion:
    // Revenue = 120 * 15 = 1800, Material = 16.80 (half of 33.60), Profit = 1783.20 (99.1%)
    mockExamPapers = [
      {
        ...mockExamPapers[0],
        status: 'completed',
        qcStatus: 'passed',
        pages: 4,
        sheetsPerLearner: 2,
        actualPagesPerLearner: 4,
        actualSheetsPerLearner: 2,
        sheetsUsed: 244,
        impressionsUsed: 488,
        paperCost: 12,
        tonerCost: 4.8,
        materialCost: 16.8,
      },
    ];
    rerender(<ExaminationView />);
    expect(screen.getByText(/1,783\.20 \(99\.1%\)/i)).toBeInTheDocument();
  });
});
