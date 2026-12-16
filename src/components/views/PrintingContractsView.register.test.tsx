import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeContract, makeCustomer } from '../../test/fixtures/contracts';

// --- Mock the two contexts the view consumes ---------------------------------
const suspendContract = vi.fn();
const resumeContract = vi.fn();
const addPrintingContractMock = vi.fn().mockResolvedValue({
  id: 'ctr-99',
  contractNumber: 'CTR-2026-99',
  schoolCustomerId: 'cust-1',
  title: '2026 School Term Examination Printing Retainer',
  academicYear: '2026',
  startDate: '2026-01-01',
  endDate: '2026-12-15',
  totalPrepaidAmount: 2400,
  totalAssessments: 2,
  status: 'draft',
});

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'MWK', defaultBankAccountId: 'bank-1' },
    customers: [makeCustomer()],
    accounts: [
      { id: 'bank-1', code: '1010', name: 'Main Operating Bank', type: 'Bank', balance: 50000 },
    ],
    bankTransactions: [],
    inventoryItems: [
      { id: 'rm-paper', sku: 'RM-A4-80G', name: 'A4 Bond Paper', type: 'raw_material', cost: 0.29, onHand: 5000, purchaseUnit: 'Ream', usageUnit: 'Sheet' },
      { id: 'rm-toner', sku: 'RM-TONER-K', name: 'Black Toner', type: 'raw_material', cost: 0.032, onHand: 10000, purchaseUnit: 'Cartridge', usageUnit: 'Impression' },
    ],
    printingContracts: [
      makeContract({ id: 'c1', contractNumber: 'PC-0001', status: 'active', backendId: 1 }),
      makeContract({ id: 'c2', contractNumber: 'PC-0002', status: 'draft', backendId: 2 }),
    ],
    addPrintingContract: addPrintingContractMock,
    updateContractAssessment: vi.fn(),
    completeContractAssessment: vi.fn(),
    linkContractDepositInvoice: vi.fn(),
    linkMilestoneInvoice: vi.fn(),
    cancelPrintingContract: vi.fn(),
    activatePrintingContract: vi.fn(),
    renewPrintingContract: vi.fn(),
    amendPrintingContract: vi.fn(),
    suspendContract,
    resumeContract,
    addContractAssessment: vi.fn(),
    removeContractAssessment: vi.fn(),
    generateAndSyncWorkflowInvoice: vi.fn(),
    getInvoiceById: vi.fn(),
    openDocumentPreview: vi.fn(),
    getRawUsageUnitCost: (id: string) => (id === 'rm-paper' ? 0.29 : id === 'rm-toner' ? 0.032 : 0),
    getAssessmentActualStats: () => ({
      papersCount: 0,
      totalCost: 0,
      sheets: 0,
      impressions: 0,
      paperCost: 0,
      tonerCost: 0,
    }),
    setCurrentView: vi.fn(),
    triggerShortcutNotice: vi.fn(),
    showTransactionSuccess: vi.fn(),
    openPrimePreview: vi.fn(),
    refreshFinancialData: vi.fn().mockResolvedValue(undefined),
    financialData: {
      printingContracts: { status: 'ready', error: null },
    },
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime ERP', role: 'Admin' },
    hasPermission: () => true,
    authenticated: true,
    permissions: ['printing:read', 'printing:write', 'printing:contracts:manage'],
  }),
}));

import { PrintingContractsView } from '../views/PrintingContractsView';

describe('PrintingContractsView register', () => {
  beforeEach(() => {
    suspendContract.mockClear();
    resumeContract.mockClear();
    addPrintingContractMock.mockClear();
  });

  it('renders the register heading and contract rows', () => {
    render(<PrintingContractsView />);
    expect(screen.getByText(/School Printing Contracts/i)).toBeInTheDocument();
    expect(screen.getByText('PC-0001')).toBeInTheDocument();
    expect(screen.getByText('PC-0002')).toBeInTheDocument();
  });

  it('filters rows by search text', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    const search = screen.getByPlaceholderText(/Search contract/i);
    await user.type(search, '0002');
    expect(screen.getByText('PC-0002')).toBeInTheDocument();
    expect(screen.queryByText('PC-0001')).not.toBeInTheDocument();
  });

  it('filters rows by status', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    const select = screen.getByDisplayValue('All statuses');
    await user.selectOptions(select, 'draft');
    expect(screen.getByText('PC-0002')).toBeInTheDocument();
    expect(screen.queryByText('PC-0001')).not.toBeInTheDocument();
  });

  it('keeps heading, search and status filter on a single toolbar row', () => {
    render(<PrintingContractsView />);
    const heading = screen.getByText(/Active & Historical School Contracts/i);
    const toolbar = heading.parentElement;
    expect(toolbar?.className).toContain('register-toolbar');
    expect(toolbar?.className).toContain('register-toolbar-nowrap');
    expect(toolbar?.className).not.toContain('flex-wrap');

    const search = screen.getByPlaceholderText(/Search contract/i);
    const status = screen.getByLabelText(/Filter contracts by status/i);
    // Search keeps a fixed usable width instead of shrinking with the page.
    expect(search.parentElement?.className).toContain('w-64');
    expect(search.parentElement?.className).toContain('shrink-0');
    // Search and the status filter share one non-wrapping controls row in the toolbar.
    expect(search.parentElement?.parentElement).toBe(status.parentElement?.parentElement);
    expect(status.parentElement?.parentElement?.className).toContain('flex-nowrap');
    expect(status.parentElement?.parentElement?.className).toContain('shrink-0');
    // Status select has a bounded wrapper width (not sized to its longest option).
    expect(status.parentElement?.className).toContain('w-40');
    expect(status.parentElement?.className).toContain('min-w-28');
    expect(toolbar).toContainElement(search);
    expect(toolbar).toContainElement(status);
  });

  it('opens the new-contract modal with the sectioned form', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    await user.click(screen.getByRole('button', { name: /New Prepaid School Contract/i }));
    expect(screen.getByText(/Parties & Type/i)).toBeInTheDocument();
    expect(screen.getByText(/Pricing Rules/i)).toBeInTheDocument();
    expect(screen.getByText(/Commercials & Period/i)).toBeInTheDocument();
    expect(screen.getByText(/Printing Specification/i)).toBeInTheDocument();
    expect(screen.getByText(/Delivery Terms/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/2026 Term 2 examination printing agreement/i)).toBeInTheDocument();
  });

  it('uses Expected candidates for learners in Commercials & Period assessment packs and computes paper/toner totals on save', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    await user.click(screen.getByRole('button', { name: /New Prepaid School Contract/i }));

    expect(screen.getByText(/Class Examination Packs \(Assessments\)/i)).toBeInTheDocument();
    const expectedCandidatesInput = screen.getByLabelText(/Expected candidates/i);
    await user.clear(expectedCandidatesInput);
    await user.type(expectedCandidatesInput, '100');

    // Table uses Class Examination Packs columns (Assessment, Learners, Rate / Lrnr, Sheets / Lrnr, Printed Pgs / Lrnr, CPS, Cost)
    const assessmentInput = screen.getByLabelText('Assessment row 1');
    const table = assessmentInput.closest('table');
    expect(table?.className).toContain('table-fixed');
    expect(within(table!).getAllByText('100')).toHaveLength(2);

    // Deposit payment method must be chosen explicitly (Save stays disabled until then).
    await user.selectOptions(screen.getByLabelText('Payment Method'), 'bank-1');
    // Pin the end date so the test does not depend on the wall clock.
    // (The label has no htmlFor association, so query within its field wrapper.)
    const endDateInput = screen.getByText(/End date \(may cross FY\)/).parentElement?.querySelector('input');
    fireEvent.change(endDateInput!, { target: { value: '2027-12-15' } });

    // 100 learners * (12 + 14) sheets = 2,600 sh; 100 * (22 + 26) imp = 4,800 imp
    // Assessment 1 & 2 at rate 12 each => 100*12 + 100*12 = 2,400 total
    await user.click(screen.getByRole('button', { name: /Save Contract/i }));

    expect(addPrintingContractMock).toHaveBeenCalledTimes(1);
    const payload = addPrintingContractMock.mock.calls[0][0];
    expect(payload.expectedCandidates).toBe(100);
    expect(payload.totalPrepaidAmount).toBe(2400);
    expect(payload.assessments).toHaveLength(2);
    expect(payload.assessments[0].estimatedSheets).toBe(1200);
    expect(payload.assessments[0].estimatedImpressions).toBe(2200);
    expect(payload.assessments[1].estimatedSheets).toBe(1400);
    expect(payload.assessments[1].estimatedImpressions).toBe(2600);
  });
});