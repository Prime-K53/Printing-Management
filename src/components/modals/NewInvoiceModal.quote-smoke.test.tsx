import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    isNewInvoiceOpen: true,
    setIsNewInvoiceOpen: vi.fn(),
    setIsNewCustomerOpen: vi.fn(),
    setCurrentView: vi.fn(),
    newInvoiceMode: 'quote',
    companyProfile: { currency: 'MWK', salesTaxRate: 0.16 },
    triggerShortcutNotice: vi.fn(),
  }),
}));

const fx = vi.hoisted(() => ({ baseCurrency: 'MWK', rateFor: (_code: string): number | null => 1 }));

vi.mock('../../hooks/useFxRates', () => ({
  useFxRates: () => ({ baseCurrency: fx.baseCurrency, rateFor: fx.rateFor, options: [], loading: false, error: null, refresh: vi.fn() }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listCustomers: vi.fn(),
    listPaymentTerms: vi.fn().mockResolvedValue([]),
    listInventory: vi.fn(),
    getCustomerCreditProfile: vi.fn(),
    getCustomerReferralEligibility: vi.fn(),
    getNextNumber: vi.fn(),
    createInvoice: vi.fn(),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  ACCOUNTING_UPDATED_EVENT: 'pms:accounting-updated',
  accountingApi: { listAccounts: vi.fn() },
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
import { commercialApi } from '../../services/commercialApi';
import { accountingApi } from '../../services/accountingApi';

beforeEach(() => {
  vi.clearAllMocks();
  (commercialApi.listCustomers as any).mockResolvedValue([
    { id: 1, companyName: 'Acme', email: 'a@acme.test', currencyCode: 'MWK', balance: 0, isTaxExempt: false, taxExemptionValid: true, taxExemptionExpiry: null },
  ]);
  (commercialApi.listInventory as any).mockResolvedValue([
    { id: 10, name: 'A4 Paper', sales_price: 50, item_type: 'stationery', unit_cost: 20 },
  ]);
  (accountingApi.listAccounts as any).mockResolvedValue([{ id: 5, account_type: 'Bank', is_active: true }]);
  (commercialApi.getCustomerCreditProfile as any).mockResolvedValue({
    creditLimit: null, availableCredit: null, exposure: 0, overLimit: false, creditHold: false,
  });
  (commercialApi.getCustomerReferralEligibility as any).mockResolvedValue({
    featureEnabled: true, eligible: false, isNewCustomer: true, hasReferrer: false,
    referrerCustomerId: null, referrerName: null, refereeDiscountPercent: 5,
    referrerRewardPercent: 3, maxRefereeDiscountPerOrder: null, maxReferrerRewardPerOrder: null,
    minQualifyingSpend: 0, rewardTrigger: 'on_paid', attributionId: null, referralCode: null,
    dateJoined: '2026-12-16', reason: 'NO_REFERRER',
  });
  (commercialApi.getNextNumber as any).mockResolvedValue('QT-1001');
});

describe('NewInvoiceModal quote mode (Create & Quick Tasks -> Create Quote)', () => {
  it('renders the quotation form without crashing', async () => {
    render(<NewInvoiceModal />);
    await waitFor(() => expect(screen.queryByText('Loading customers & items…')).not.toBeInTheDocument());
    expect(await screen.findByText('New Quotation')).toBeInTheDocument();
  });
});
