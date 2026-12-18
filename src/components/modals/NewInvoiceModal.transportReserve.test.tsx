import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  mode: 'quote' as 'quote' | 'invoice',
  canReadReserve: true,
  getSettings: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    isNewInvoiceOpen: true,
    setIsNewInvoiceOpen: vi.fn(),
    setIsNewCustomerOpen: vi.fn(),
    setCurrentView: vi.fn(),
    newInvoiceMode: mocks.mode,
    companyProfile: { currency: 'MWK', salesTaxRate: 0.16 },
    triggerShortcutNotice: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: (perm: string) => perm === 'transport_reserve:read' && mocks.canReadReserve,
  }),
}));

vi.mock('../../hooks/useFxRates', () => ({
  useFxRates: () => ({ baseCurrency: 'MWK', rateFor: () => 1, options: [], loading: false, error: null, refresh: vi.fn() }),
}));

vi.mock('../../services/transportReserveApi', () => ({
  transportReserveApi: {
    getSettings: () => mocks.getSettings(),
  },
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listCustomers: vi.fn().mockResolvedValue([
      { id: 1, companyName: 'Acme', email: 'a@acme.test', currencyCode: 'MWK', balance: 0, isTaxExempt: false, taxExemptionValid: true, taxExemptionExpiry: null },
    ]),
    listPaymentTerms: vi.fn().mockResolvedValue([]),
    listInventory: vi.fn().mockResolvedValue([]),
    getCustomerCreditProfile: vi.fn().mockResolvedValue({
      creditLimit: null, availableCredit: null, exposure: 0, overLimit: false, creditHold: false,
    }),
    getCustomerReferralEligibility: vi.fn().mockResolvedValue({
      featureEnabled: false, eligible: false, isNewCustomer: false, hasReferrer: false,
      referrerCustomerId: null, referrerName: null, refereeDiscountPercent: 0, referrerRewardPercent: 0,
      maxRefereeDiscountPerOrder: null, maxReferrerRewardPerOrder: null, minQualifyingSpend: 0,
      rewardTrigger: 'on_paid', attributionId: null, referralCode: null, dateJoined: '2026-12-01', reason: 'NO_REFERRER',
    }),
    getNextNumber: vi.fn().mockResolvedValue('QT-1001'),
    createInvoice: vi.fn(),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  ACCOUNTING_UPDATED_EVENT: 'pms:accounting-updated',
  accountingApi: { listAccounts: vi.fn().mockResolvedValue([{ id: 5, account_type: 'Bank', is_active: true }]) },
}));

vi.mock('../../services/printingApi', () => ({
  printingApi: { postQuickPrintJob: vi.fn(), linkJobInvoice: vi.fn() },
}));

vi.mock('../../services/v2Api', () => ({
  aiApi: { chat: vi.fn(), proposeInvoice: vi.fn(), setActionStatus: vi.fn(), executeAction: vi.fn() },
  customerBranchApi: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));

vi.mock('./QuickPrintJobModal', () => ({ QuickPrintJobModal: () => null }));

import { NewInvoiceModal } from './NewInvoiceModal';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode = 'quote';
  mocks.canReadReserve = true;
  mocks.getSettings.mockResolvedValue({
    settings: {
      companyId: 1,
      reservePercentage: 4,
      effectiveDate: '2026-11-01',
      isShortfallActive: false,
      lastShortfallNotifiedAt: null,
      lastShortfallBalance: null,
      updatedBy: 1,
      updatedByUsername: 'admin',
      updatedAt: '2026-11-01T00:00:00Z',
    },
    history: [],
  });
});

describe('NewInvoiceModal Transport Reserve internal visibility scoping', () => {
  it('shows estimated contribution in quote mode when permitted', async () => {
    render(<NewInvoiceModal />);
    await waitFor(() => expect(screen.queryByText('Loading customers & items…')).not.toBeInTheDocument());
    expect(await screen.findByTestId('quote-modal-transport-reserve-estimate')).toBeInTheDocument();
    expect(mocks.getSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Logistics (4%)')).toBeInTheDocument();
    expect(screen.queryByText(/Internal ERP projection/i)).toBeNull();
  });

  it('never fetches settings or displays Transport Reserve in invoice mode even for admins', async () => {
    mocks.mode = 'invoice';
    mocks.canReadReserve = true;
    render(<NewInvoiceModal />);
    await waitFor(() => expect(screen.queryByText('Loading customers & items…')).not.toBeInTheDocument());
    expect(screen.queryByTestId('quote-modal-transport-reserve-estimate')).toBeNull();
    expect(mocks.getSettings).not.toHaveBeenCalled();
  });

  it('never fetches settings or displays Transport Reserve in quote mode when transport_reserve:read is absent', async () => {
    mocks.mode = 'quote';
    mocks.canReadReserve = false;
    render(<NewInvoiceModal />);
    await waitFor(() => expect(screen.queryByText('Loading customers & items…')).not.toBeInTheDocument());
    expect(screen.queryByTestId('quote-modal-transport-reserve-estimate')).toBeNull();
    expect(mocks.getSettings).not.toHaveBeenCalled();
  });
});
