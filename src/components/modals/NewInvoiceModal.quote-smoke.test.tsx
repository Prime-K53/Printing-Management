import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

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

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => false,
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

const quoteMocks = vi.hoisted(() => ({ create: vi.fn(), setStatus: vi.fn() }));

vi.mock('../../services/quoteApi', () => ({
  quoteApi: {
    create: (...args: any[]) => quoteMocks.create(...args),
    setStatus: (...args: any[]) => quoteMocks.setStatus(...args),
  },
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
  quoteMocks.create.mockResolvedValue({
    id: 99,
    quote_number: 'QT-1002',
    quote: { id: 99, quote_number: 'QT-1002' },
  });
  quoteMocks.setStatus.mockResolvedValue({});
});

describe('NewInvoiceModal quote mode (Create & Quick Tasks -> Create Quote)', () => {
  it('renders the quotation form without crashing', async () => {
    render(<NewInvoiceModal />);
    await waitFor(() => expect(screen.queryByText('Loading customers & items…')).not.toBeInTheDocument());
    expect(await screen.findByText('New Quotation')).toBeInTheDocument();
  });

  it('opens pre-filled from an existing quotation and saves edits as a new quotation', async () => {
    (commercialApi.listCustomers as any).mockResolvedValue([
      { id: 1, companyName: 'Acme', email: 'a@acme.test', currencyCode: 'MWK', balance: 0, isTaxExempt: false, taxExemptionValid: true, taxExemptionExpiry: null },
      { id: 2, companyName: 'Beta Traders', email: 'b@acme.test', currencyCode: 'MWK', balance: 0, isTaxExempt: false, taxExemptionValid: true, taxExemptionExpiry: null },
    ]);

    render(
      <NewInvoiceModal
        mode="quote"
        open
        onClose={vi.fn()}
        quotePrefill={{
          customerId: 1,
          title: 'Book block run',
          notes: 'Customer facing note',
          validUntil: '2099-12-31',
          taxRate: '16.000000',
          lines: [
            { itemId: 10, description: 'A4 Paper', quantity: '2', rate: '50', unitCost: '20', taxable: true },
            { itemId: null, description: 'Custom flyer design', quantity: 100, rate: '2.5', unitCost: null, taxable: false },
          ],
        }}
      />
    );

    // Exact items from the source quotation are loaded.
    expect(await screen.findByDisplayValue('A4 Paper')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Custom flyer design')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Customer facing note')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(/Valid until/)).toHaveValue('2099-12-31'));

    const billTo = screen.getByLabelText(/Bill to/);
    expect(billTo).toHaveValue('1');

    // The user changes the customer, then saves a brand-new quotation.
    fireEvent.change(billTo, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Quotation' }));

    await waitFor(() => expect(quoteMocks.create).toHaveBeenCalledTimes(1));
    const payload = quoteMocks.create.mock.calls[0][0];
    expect(payload.customerId).toBe(2);
    expect(payload.title).toBe('Book block run');
    expect(payload.taxRate).toBe('16');
    expect(payload.lines).toEqual([
      expect.objectContaining({ itemId: 10, description: 'A4 Paper', quantity: '2', rate: '50', taxable: true }),
      expect.objectContaining({ itemId: null, description: 'Custom flyer design', quantity: '100', rate: '2.5', taxable: false }),
    ]);
  });
});
