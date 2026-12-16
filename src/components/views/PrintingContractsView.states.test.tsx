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
    generateAndSyncWorkflowInvoice: vi.fn(),
    getInvoiceById: vi.fn(),
    openDocumentPreview: vi.fn(),
    openPrimePreview: vi.fn(),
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
    await user.click(await screen.findByRole('menuitem', { name: /Mark Completed & Deduct/i }));

    const confirm = await screen.findByRole('button', { name: /Confirm & Deduct Amount/i });
    await user.click(confirm);

    await waitFor(() =>
      expect(state.triggerShortcutNotice).toHaveBeenCalledWith('Server rejected the deduction', 'error')
    );
    expect(screen.getByRole('button', { name: /Confirm & Deduct Amount/i })).toBeInTheDocument();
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
});
