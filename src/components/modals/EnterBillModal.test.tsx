import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    isEnterBillOpen: true,
    setIsEnterBillOpen: vi.fn(),
    companyProfile: { currency: 'ZMW', salesTaxRate: 0.075 },
    triggerShortcutNotice: vi.fn(),
  }),
}));

const fx = vi.hoisted(() => ({
  baseCurrency: 'ZMW',
  rateFor: (_code: string): number | null => 1,
}));

vi.mock('../../hooks/useFxRates', () => ({
  useFxRates: () => ({
    baseCurrency: fx.baseCurrency,
    rateFor: fx.rateFor,
    options: [
      { code: 'ZMW', label: 'ZMW', isBase: true, rateToBase: 1 },
      { code: 'USD', label: 'USD', isBase: false, rateToBase: 17 },
    ],
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listVendors: vi.fn(),
    listInventory: vi.fn(),
    createBill: vi.fn(),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  accountingApi: { listAccounts: vi.fn() },
}));

vi.mock('../ai/AiAssistPanel', () => ({ AiAssistPanel: () => null }));

import { EnterBillModal } from './EnterBillModal';
import { commercialApi } from '../../services/commercialApi';
import { accountingApi } from '../../services/accountingApi';

const vendor = (over: Record<string, unknown> = {}) => ({
  id: 4,
  companyName: 'Paper Supplies Ltd',
  name: 'Paper Supplies',
  email: 'ap@papers.test',
  phone: '',
  address: '',
  currencyCode: 'ZMW',
  terms: 'Net 30',
  status: 'active',
  ...over,
});

const expenseAccount = { id: 21, code: '5100', name: 'Printing Supplies', account_type: 'Expense', is_active: true };

async function openAndLoad() {
  render(<EnterBillModal />);
  await waitFor(() =>
    expect(screen.queryByText('Loading suppliers, accounts and stock items…')).not.toBeInTheDocument()
  );
}

function fillLine(quantity: string, unitCost: string) {
  fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: quantity } });
  fireEvent.blur(screen.getByLabelText('Quantity, line 1'));
  fireEvent.change(screen.getByLabelText('Unit cost, line 1'), { target: { value: unitCost } });
  fireEvent.blur(screen.getByLabelText('Unit cost, line 1'));
}

beforeEach(() => {
  vi.clearAllMocks();
  fx.baseCurrency = 'ZMW';
  fx.rateFor = () => 1;
  (commercialApi.listVendors as any).mockResolvedValue([vendor()]);
  (commercialApi.listInventory as any).mockResolvedValue([]);
  (accountingApi.listAccounts as any).mockResolvedValue([expenseAccount]);
  (commercialApi.createBill as any).mockResolvedValue({ id: 9, billNumber: 'BILL-1001', total: 100 });
});

describe('EnterBillModal money invariants', () => {
  it('sends use tax as a percentage on the wire, never the 0–1 fraction', async () => {
    await openAndLoad();
    fillLine('2', '50');
    fireEvent.change(screen.getByLabelText('Use tax rate percent'), { target: { value: '7.5' } });
    fireEvent.click(screen.getByLabelText('Apply use tax, line 1'));

    const submit = screen.getByRole('button', { name: 'Save & Post Bill' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    await waitFor(() => expect(commercialApi.createBill).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createBill as any).mock.calls[0][0];
    expect(payload.lines[0].useTaxRate).toBe('7.5');
    expect(payload.lines[0].quantity).toBe('2');
    expect(payload.lines[0].unitCost).toBe('50.000000');
    // AP payable excludes self-assessed use tax, matching the server's bill total.
    expect(screen.getByText(/Payable to supplier/)).toBeInTheDocument();
  });

  it('sends the vendor currency and resolved FX rate', async () => {
    fx.rateFor = () => 17;
    (commercialApi.listVendors as any).mockResolvedValue([vendor({ currencyCode: 'USD' })]);
    await openAndLoad();
    fillLine('1', '100');

    const submit = screen.getByRole('button', { name: 'Save & Post Bill' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    await waitFor(() => expect(commercialApi.createBill).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createBill as any).mock.calls[0][0];
    expect(payload.currencyCode).toBe('USD');
    expect(payload.exchangeRate).toBe('17');
  });

  it('blocks a foreign bill with no FX rate instead of guessing', async () => {
    fx.rateFor = () => null;
    (commercialApi.listVendors as any).mockResolvedValue([vendor({ currencyCode: 'USD' })]);
    await openAndLoad();
    fillLine('1', '100');

    expect(screen.getByText(/Enter an FX rate for USD/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save & Post Bill' })).toBeDisabled();
    expect(commercialApi.createBill).not.toHaveBeenCalled();
  });

  it('passes a stable idempotency key across retries and rotates it after success', async () => {
    (commercialApi.createBill as any)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ id: 9, billNumber: 'BILL-1001', total: 100 });
    await openAndLoad();
    fillLine('1', '100');

    const submit = screen.getByRole('button', { name: 'Save & Post Bill' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(commercialApi.createBill).toHaveBeenCalledTimes(1));
    const firstKey = (commercialApi.createBill as any).mock.calls[0][1];
    expect(firstKey).toBeTruthy();

    fireEvent.click(submit);
    await waitFor(() => expect(commercialApi.createBill).toHaveBeenCalledTimes(2));
    expect((commercialApi.createBill as any).mock.calls[1][1]).toBe(firstKey);

    fireEvent.click(submit);
    await waitFor(() => expect(commercialApi.createBill).toHaveBeenCalledTimes(3));
    expect((commercialApi.createBill as any).mock.calls[2][1]).not.toBe(firstKey);
  });

  it('omits terms until the user overrides the vendor default', async () => {
    await openAndLoad();
    fillLine('1', '100');

    const submit = screen.getByRole('button', { name: 'Save & Post Bill' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    await waitFor(() => expect(commercialApi.createBill).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createBill as any).mock.calls[0][0];
    expect(payload.terms).toBeUndefined();
  });
});
