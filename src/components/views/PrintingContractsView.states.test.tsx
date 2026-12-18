import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeContract, makeCustomer } from '../../test/fixtures/contracts';

const state = vi.hoisted(() => ({
  contracts: [] as any[],
  financialStatus: 'ready' as string,
  permissions: ['printing:read', 'printing:write', 'printing:contracts:manage', 'invoices:write'] as string[],
  completeContractAssessment: vi.fn(),
  generateAndSyncWorkflowInvoice: vi.fn(),
  openPrimePreview: vi.fn(),
  triggerShortcutNotice: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'MWK', defaultBankAccountId: 'bank-1' },
    customers: [makeCustomer()],
    accounts: [{ id: 'bank-1', code: '1010', name: 'Main Operating Bank', type: 'Bank', balance: 50000 }],
    inventoryItems: [
      { id: 'rm-paper', sku: 'RM-A4-80G', name: 'A4 Bond Paper', type: 'raw_material', cost: 0.29, onHand: 5000, purchaseUnit: 'Ream', usageUnit: 'Sheet' },
      { id: 'rm-toner', sku: 'RM-TONER-K', name: 'Black Toner', type: 'raw_material', cost: 0.032, onHand: 10000, purchaseUnit: 'Cartridge', usageUnit: 'Impression' },
    ],
    printingContracts: state.contracts,
    financialData: { printingContracts: { status: state.financialStatus, error: null } },
    refreshFinancialData: vi.fn().mockResolvedValue(undefined),
    addPrintingContract: vi.fn().mockResolvedValue({ id: 'ctr-99', contractNumber: 'CTR-2026-99' }),
    updateContractAssessment: vi.fn(),
    completeContractAssessment: state.completeContractAssessment,
    linkContractDepositInvoice: vi.fn(),
    linkMilestoneInvoice: vi.fn(),
    activatePrintingContract: vi.fn(),
    suspendContract: vi.fn(),
    resumeContract: vi.fn(),
    generateAndSyncWorkflowInvoice: state.generateAndSyncWorkflowInvoice,
    getInvoiceById: vi.fn(),
    openDocumentPreview: vi.fn(),
    openPrimePreview: state.openPrimePreview,
    getRawUsageUnitCost: (id: string) => (id === 'rm-paper' ? 0.29 : id === 'rm-toner' ? 0.032 : 0),
    getAssessmentActualStats: () => ({ papersCount: 0, totalCost: 0, sheets: 0, impressions: 0, paperCost: 0, tonerCost: 0 }),
    setCurrentView: vi.fn(),
    triggerShortcutNotice: state.triggerShortcutNotice,
    showTransactionSuccess: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime ERP', role: 'Admin' },
    hasPermission: (p: string) => state.permissions.includes(p),
    authenticated: true,
    permissions: state.permissions,
  }),
}));

import { PrintingContractsView } from './PrintingContractsView';

const twoContracts = () => [
  makeContract({ id: 'c1', contractNumber: 'PC-0001', status: 'active', backendId: 1 }),
  makeContract({ id: 'c2', contractNumber: 'PC-0002', status: 'draft', backendId: 2 }),
];

beforeEach(() => {
  vi.clearAllMocks();
  state.contracts = twoContracts();
  state.financialStatus = 'ready';
  state.permissions = ['printing:read', 'printing:write', 'printing:contracts:manage', 'invoices:write'];
  state.completeContractAssessment.mockResolvedValue(undefined);
});

describe('PrintingContractsView register states', () => {
  it('shows a loading row and hides KPIs while contract data is loading', () => {
    state.financialStatus = 'loading';
    render(<PrintingContractsView />);
    expect(screen.getByText(/Loading contracts/i)).toBeInTheDocument();
    expect(screen.queryByText('Total Contract Deposits')).not.toBeInTheDocument();
  });

  it('shows an empty state when there are no contracts', () => {
    state.contracts = [];
    render(<PrintingContractsView />);
    expect(screen.getByText(/No printing contracts yet/i)).toBeInTheDocument();
  });

  it('shows a no-match state with clear-filters recovery', async () => {
    const user = userEvent.setup();
    render(<PrintingContractsView />);
    await user.type(screen.getByLabelText(/Search contracts/i), 'zzz-no-match');
    expect(await screen.findByText(/No contracts match the current filters/i)).toBeInTheDocument();
    const emptyRegion = screen.getByText(/No contracts match the current filters/i).closest('div, td')! as HTMLElement;
    await user.click(within(emptyRegion).getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('PC-0001')).toBeInTheDocument();
  });

  it('paginates and allows page-size changes', async () => {
    const user = userEvent.setup();
    state.contracts = Array.from({ length: 12 }, (_, i) =>
      makeContract({
        id: `c${i + 1}`,
        contractNumber: `PC-${String(i + 1).padStart(4, '0')}`,
        status: 'active',
        backendId: i + 1,
      })
    );
    render(<PrintingContractsView />);
    expect(screen.getByText('PC-0001')).toBeInTheDocument();
    expect(screen.queryByText('PC-0012')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('PC-0012')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/Contracts per page/i), '25');
    expect(screen.getByText('PC-0001')).toBeInTheDocument();
    expect(screen.getByText('PC-0012')).toBeInTheDocument();
  });

  it('opens the detail workspace from the keyboard on a focused row', async () => {
    const user = userEvent.setup();
    // Table-only behaviour: pin desktop width so the focusable <tr> renders.
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    try {
      render(<PrintingContractsView />);
      const row = screen.getByText('PC-0001').closest('tr')!;
      row.focus();
      await user.keyboard('{Enter}');
      expect(await screen.findByText(/Dated Assessment & Profit Schedule/i)).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
    }
  });

  it('hides manage actions from the row menu without the contracts:manage permission', async () => {
    const user = userEvent.setup();
    state.permissions = ['printing:read'];
    render(<PrintingContractsView />);
    await user.click(screen.getByRole('button', { name: /Actions for PC-0002/i }));
    expect(screen.queryByText(/Allocate Retainer from Wallet/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Request Activation Approval/i)).not.toBeInTheDocument();
  });

  it('keeps the deduction modal open and reports the error when completion is rejected', async () => {
    const user = userEvent.setup();
    state.completeContractAssessment.mockRejectedValueOnce(new Error('Server rejected the deduction'));
    render(<PrintingContractsView />);

    await user.click(screen.getByText('PC-0001'));
    expect(await screen.findByText(/Dated Assessment & Profit Schedule/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Actions for Assessment #1/i }));
    await user.click(await screen.findByRole('menuitem', { name: /Complete Production/i }));

    const confirm = await screen.findByRole('button', { name: /Confirm & Complete Production/i });
    await user.click(confirm);

    await waitFor(() =>
      expect(state.triggerShortcutNotice).toHaveBeenCalledWith('Server rejected the deduction', 'error')
    );
    expect(screen.getByRole('button', { name: /Confirm & Complete Production/i })).toBeInTheDocument();
  });

  it('completes production via the Complete Production button and issues a Completion Receipt without creating an invoice', async () => {
    const user = userEvent.setup();
    const updated = makeContract({
      id: 'c1',
      contractNumber: 'PC-0001',
      status: 'active',
      backendId: 1,
      completedAssessments: 1,
      assessments: [
        {
          ...twoContracts()[0].assessments[0],
          status: 'completed',
          completedDate: '2026-04-10',
          completionReceiptNumber: 'CR-PC-0001-1',
        },
        twoContracts()[0].assessments[1],
      ],
    });
    state.completeContractAssessment.mockResolvedValueOnce(updated);
    render(<PrintingContractsView />);

    await user.click(screen.getByText('PC-0001'));
    expect(await screen.findByText(/Dated Assessment & Profit Schedule/i)).toBeInTheDocument();

    const completeButtons = screen.getAllByRole('button', { name: /^Complete Production$/i });
    await user.click(completeButtons[0]);

    const confirm = await screen.findByRole('button', { name: /Confirm & Complete Production/i });
    await user.click(confirm);

    await waitFor(() => expect(state.completeContractAssessment).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(state.openPrimePreview).toHaveBeenCalledWith(
        'CONTRACT_COMPLETION_RECEIPT',
        expect.objectContaining({
          receiptNumber: 'CR-PC-0001-1',
          contractNumber: 'PC-0001',
        }),
        expect.stringContaining('Completion Receipt')
      )
    );
    expect(state.generateAndSyncWorkflowInvoice).not.toHaveBeenCalled();
  });

  it('exports selected contracts to CSV', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => 'blob:x');
    (globalThis as any).URL.createObjectURL = createObjectURL;
    render(<PrintingContractsView />);

    await user.click(screen.getByLabelText(/Select contract PC-0001/i));
    expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Export selected \(1\)/i }));
    expect(createObjectURL).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText(/1 selected/i)).not.toBeInTheDocument();
  });

  it('updates live cost, profit margin, and schedule totals when completing assessment with lower papers and toner', async () => {
    const user = userEvent.setup();
    const baseContract = makeContract({
      id: 'c-low',
      contractNumber: 'PC-LOW-1',
      status: 'active',
      backendId: 10,
      expectedCandidates: 50,
      totalPrepaidAmount: 10000,
      remainingBalance: 10000,
      assessments: [
        {
          assessmentNumber: 1,
          label: 'Assessment 1',
          scheduledDate: '2026-04-01',
          agreedAmount: 5000,
          rawPaperItemId: 'rm-paper',
          rawTonerItemId: 'rm-toner',
          learnersCount: 50,
          pagesPerLearner: 24,
          sheetsPerLearner: 12,
          estimatedSheets: 600,
          estimatedImpressions: 1200,
          paperCost: 174,
          tonerCost: 38.4,
          totalCost: 212.4,
          profit: 4787.6,
          status: 'pending',
        },
        {
          assessmentNumber: 2,
          label: 'Assessment 2',
          scheduledDate: '2026-08-01',
          agreedAmount: 5000,
          rawPaperItemId: 'rm-paper',
          rawTonerItemId: 'rm-toner',
          learnersCount: 50,
          pagesPerLearner: 24,
          sheetsPerLearner: 12,
          estimatedSheets: 600,
          estimatedImpressions: 1200,
          paperCost: 174,
          tonerCost: 38.4,
          totalCost: 212.4,
          profit: 4787.6,
          status: 'pending',
        },
      ],
    });
    state.contracts = [baseContract];
    state.completeContractAssessment.mockResolvedValueOnce({
      ...baseContract,
      remainingBalance: 5000,
      completedAssessments: 1,
      assessments: [
        {
          ...baseContract.assessments[0],
          status: 'completed',
          completedDate: '2026-04-02',
          completionReceiptNumber: 'CR-PC-LOW-1-1',
          actualPagesPerLearner: 12,
          actualSheetsPerLearner: 6,
          estimatedSheets: 300,
          estimatedImpressions: 600,
          paperCost: 87,
          tonerCost: 19.2,
          totalCost: 106.2,
          profit: 4893.8,
        },
        baseContract.assessments[1],
      ],
    });

    render(<PrintingContractsView />);
    await user.click(screen.getByText('PC-LOW-1'));
    expect(await screen.findByText(/Dated Assessment & Profit Schedule/i)).toBeInTheDocument();

    const completeButtons = screen.getAllByRole('button', { name: /^Complete Production$/i });
    await user.click(completeButtons[0]);

    const pagesInput = await screen.findByLabelText(/Exact Printed Pages per Learner/i);
    const sheetsInput = screen.getByLabelText(/Exact Sheets per Learner/i);
    fireEvent.change(pagesInput, { target: { value: '12' } });
    fireEvent.change(sheetsInput, { target: { value: '6' } });

    // Lower actuals: 300 sheets * 0.29 = 87.00, 600 pages * 0.032 = 19.20, total = 106.20, profit = 4,893.80 (97.9% margin)
    expect(screen.getByText(/300 sheets/i)).toBeInTheDocument();
    expect(screen.getByText(/600 pages/i)).toBeInTheDocument();
    expect(screen.getByText(/Total Material Cost:.*106\.20/i)).toBeInTheDocument();
    expect(screen.getByText(/Est\. Profit:.*4,893\.80 \(97\.9% margin\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Confirm & Complete Production/i }));

    await waitFor(() =>
      expect(state.completeContractAssessment).toHaveBeenCalledWith(
        'c-low',
        1,
        '',
        undefined,
        expect.any(String),
        expect.objectContaining({
          actualPagesPerLearner: 12,
          actualSheetsPerLearner: 6,
          wastageSheets: 0,
          wastagePrintedPages: 0,
          copies: 50,
        })
      )
    );
  });
});
