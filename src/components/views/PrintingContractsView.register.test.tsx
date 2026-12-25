import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeContract, makeCustomer } from '../../test/fixtures/contracts';

import { DEFAULT_MASTER_SETTINGS } from '../../shared/settingsSchema';

// --- Mock the two contexts the view consumes ---------------------------------
const suspendContract = vi.fn();
const resumeContract = vi.fn();
const openSettingsDestinationMock = vi.fn();
const addPrintingContractMock = vi.fn().mockResolvedValue({
  id: 'ctr-99',
  contractNumber: 'CTR-2026-99',
  schoolCustomerId: 'cust-1',
  title: '2026 School Term Examination Printing Retainer',
  academicYear: '2026',
  startDate: '2026-01-01',
  endDate: '2026-12-15',
  totalPrepaidAmount: 200000,
  totalAssessments: 2,
  status: 'draft',
});

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'MWK', defaultBankAccountId: 'bank-1' },
    masterSettings: DEFAULT_MASTER_SETTINGS,
    openSettingsDestination: openSettingsDestinationMock,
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
    openSettingsDestinationMock.mockClear();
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

  it('opens the new-contract modal with View Settings and sectioned form', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    await user.click(screen.getByRole('button', { name: /New Prepaid School Contract/i }));
    expect(screen.getByText(/Parties & Period/i)).toBeInTheDocument();
    expect(screen.getByText(/Scope & Pricing/i)).toBeInTheDocument();
    expect(screen.getByText(/Delivery Terms/i)).toBeInTheDocument();
    expect(screen.getByText(/Additional Notes/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/2026 Term 2 examination printing agreement/i)).toBeInTheDocument();

    // Removed fields: pages-per-copy/copies/spec-notes/general-terms/delivery-timeline no longer render.
    expect(screen.queryByText(/Pages per copy/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Specification notes/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Delivery timeline/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/General terms/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Copies/i)).not.toBeInTheDocument();

    // Academic year is a dropdown defaulting to the current year.
    const academicYearSelect = screen.getByLabelText(/Academic year/i);
    expect(academicYearSelect.tagName).toBe('SELECT');
    expect(academicYearSelect).toHaveValue(String(new Date().getFullYear()));
    await user.selectOptions(academicYearSelect, String(new Date().getFullYear() + 1));
    expect(academicYearSelect).toHaveValue(String(new Date().getFullYear() + 1));

    // Sections follow dependency order: parties/period (incl. payment method)
    // first, then the scope drivers + assessments table, then delivery.
    const parties = screen.getByText(/Parties & Period/i);
    const payment = screen.getByLabelText('Payment Method');
    const scope = screen.getByText(/Scope & Pricing/i);
    const sides = screen.getByLabelText(/Sides/i);
    const packs = screen.getByText(/Class Examination Packs \(Assessments\)/i);
    const printDelivery = screen.getByText(/Delivery Terms/i);
    expect(parties.compareDocumentPosition(payment) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(payment.compareDocumentPosition(scope) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Sides drives Sheets/Lrnr, so it sits above the packs table it feeds.
    expect(sides.compareDocumentPosition(packs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(packs.compareDocumentPosition(printDelivery) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /View Settings/i }));
    expect(openSettingsDestinationMock).toHaveBeenCalledWith('production_manufacturing');
  });

  it('multiplies Sheets/Lrnr and Pages/Lrnr by 6 subjects, renders Rate/Sheets/Pages as non-editable text (no textboxes), and saves computed totals', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    await user.click(screen.getByRole('button', { name: /New Prepaid School Contract/i }));

    expect(screen.getByText(/Class Examination Packs \(Assessments\)/i)).toBeInTheDocument();
    const expectedCandidatesInput = screen.getByLabelText(/Expected candidates/i);
    await user.clear(expectedCandidatesInput);
    await user.type(expectedCandidatesInput, '100');

    // Select "Four pages" (4 pages/subject, 1000/lrnr)
    await user.selectOptions(screen.getByLabelText(/Assessment type/i), 'assess_4p');

    // Table uses Class Examination Packs columns with non-editable Rate / Lrnr, Sheets / Lrnr, Printed Pgs / Lrnr
    const assessmentInput = screen.getByLabelText('Assessment row 1');
    const table = assessmentInput.closest('table');
    expect(table?.className).toContain('table-fixed');
    expect(within(table!).getAllByText('100')).toHaveLength(2);

    // Rate / Lrnr (1,000.00), Sheets / Lrnr (2 * 6 = 12), Printed Pgs / Lrnr (4 * 6 = 24)
    // must be plain read-only cells, NOT <input> or <textarea> textboxes
    const rateCell = screen.getByLabelText('Rate per learner row 1');
    const sheetsCell = screen.getByLabelText('Sheets per learner row 1');
    const pagesCell = screen.getByLabelText('Printed pages per learner row 1');
    expect(rateCell.tagName).toBe('TD');
    expect(sheetsCell.tagName).toBe('TD');
    expect(pagesCell.tagName).toBe('TD');
    expect(rateCell).toHaveTextContent('1,000.00');
    expect(sheetsCell).toHaveTextContent('12');
    expect(pagesCell).toHaveTextContent('24');
    expect(within(table!).queryAllByRole('spinbutton')).toHaveLength(0);

    // Switching print sides to Single-Sided updates Sheets / Lrnr to 4 * 6 = 24
    await user.selectOptions(screen.getByLabelText(/Sides/i), 'Single-Sided');
    expect(screen.getByLabelText('Sheets per learner row 1')).toHaveTextContent('24');
    // Switch back to Duplex -> 12 sheets/lrnr
    await user.selectOptions(screen.getByLabelText(/Sides/i), 'Duplex');
    expect(screen.getByLabelText('Sheets per learner row 1')).toHaveTextContent('12');

    // Deposit payment method must be chosen explicitly (Save stays disabled until then).
    await user.selectOptions(screen.getByLabelText('Payment Method'), 'bank-1');
    const endDateInput = screen.getByText(/End date \(may cross FY\)/).parentElement?.querySelector('input');
    fireEvent.change(endDateInput!, { target: { value: '2027-12-15' } });

    // 100 learners * 12 sheets = 1,200 sh per assessment; 100 * 24 imp = 2,400 imp per assessment
    // 2 assessments at 1,000/lrnr => 100*1000 * 2 = 200,000 total
    await user.click(screen.getByRole('button', { name: /Save Contract/i }));

    expect(addPrintingContractMock).toHaveBeenCalledTimes(1);
    const payload = addPrintingContractMock.mock.calls[0][0];
    expect(payload.expectedCandidates).toBe(100);
    expect(payload.assessmentTypeId).toBe('assess_4p');
    expect(payload.totalPrepaidAmount).toBe(200000);
    expect(payload.assessments).toHaveLength(2);
    expect(payload.assessments[0].sheetsPerLearner).toBe(12);
    expect(payload.assessments[0].pagesPerLearner).toBe(24);
    expect(payload.assessments[0].estimatedSheets).toBe(1200);
    expect(payload.assessments[0].estimatedImpressions).toBe(2400);
    expect(payload.assessments[1].estimatedSheets).toBe(1200);
    expect(payload.assessments[1].estimatedImpressions).toBe(2400);
  });

  it('supports 5 assessments with per-assessment rate (1000 each) and Charge per candidate (5000)', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    await user.click(screen.getByRole('button', { name: /New Prepaid School Contract/i }));

    await user.selectOptions(screen.getByLabelText(/Assessment type/i), 'assess_4p');
    const expectedCandidatesInput = screen.getByLabelText(/Expected candidates/i);
    await user.clear(expectedCandidatesInput);
    await user.type(expectedCandidatesInput, '10');

    // Add 3 more assessments -> 5 total
    const addBtn = screen.getByRole('button', { name: /Add assessment/i });
    await user.click(addBtn);
    await user.click(addBtn);
    await user.click(addBtn);

    for (let i = 1; i <= 5; i += 1) {
      expect(screen.getByLabelText(`Rate per learner row ${i}`)).toHaveTextContent('1,000.00');
      expect(screen.getByLabelText(`Sheets per learner row ${i}`)).toHaveTextContent('12');
      expect(screen.getByLabelText(`Printed pages per learner row ${i}`)).toHaveTextContent('24');
    }

    // Switch pricing model to Charge per candidate -> auto 1000 * 5 = 5000
    await user.selectOptions(screen.getByLabelText(/Pricing model/i), 'per_candidate');
    expect(screen.getByLabelText(/Charge per candidate/i)).toHaveValue(5000);
  });

  it('renders Rate/Sheets/Pages as non-editable text (no textboxes) in mobile layout too', async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    window.dispatchEvent(new Event('resize'));
    try {
      render(<PrintingContractsView />);
      await user.click(screen.getByRole('button', { name: /New Prepaid School Contract/i }));
      await user.selectOptions(screen.getByLabelText(/Assessment type/i), 'assess_4p');

      const rateEl = screen.getByLabelText('Rate per learner row 1');
      const sheetsEl = screen.getByLabelText('Sheets per learner row 1');
      const pagesEl = screen.getByLabelText('Printed pages per learner row 1');
      expect(rateEl.tagName).not.toBe('INPUT');
      expect(sheetsEl.tagName).not.toBe('INPUT');
      expect(pagesEl.tagName).not.toBe('INPUT');
      expect(rateEl).toHaveTextContent('1,000.00');
      expect(sheetsEl).toHaveTextContent('12');
      expect(pagesEl).toHaveTextContent('24');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
      window.dispatchEvent(new Event('resize'));
    }
  });
});