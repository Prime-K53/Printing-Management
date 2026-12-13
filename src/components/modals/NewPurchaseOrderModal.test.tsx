import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const acctMocks = vi.hoisted(() => ({
  triggerShortcutNotice: vi.fn(),
  showTransactionSuccess: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'ZMW', salesTaxRate: 0.16 },
    triggerShortcutNotice: acctMocks.triggerShortcutNotice,
    showTransactionSuccess: acctMocks.showTransactionSuccess,
  }),
}));

vi.mock('../../hooks/useFxRates', () => ({
  useFxRates: () => ({ baseCurrency: 'ZMW', rateFor: () => 1, options: [], loading: false, error: null, refresh: vi.fn() }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    getNextNumber: vi.fn(),
    listVendors: vi.fn(),
    listInventory: vi.fn(),
    createPurchaseOrder: vi.fn(),
  },
}));

import { NewPurchaseOrderModal } from './NewPurchaseOrderModal';
import { commercialApi } from '../../services/commercialApi';

const vendor = (over: Record<string, unknown> = {}) => ({
  id: 7,
  vendorCode: 'VEN-007',
  name: 'PaperMill Ltd',
  companyName: 'PaperMill Ltd',
  email: 'orders@papermill.test',
  phone: '+260970000111',
  address: 'Industrial Rd',
  taxId: '',
  is1099Eligible: false,
  defaultExpenseAccountId: null,
  paymentTermId: null,
  terms: 'Net 30',
  balance: 1500,
  status: 'active',
  currencyCode: 'ZMW',
  openingBalanceBillId: null,
  notes: '',
  vendorCategory: 'paper',
  isPreferred: true,
  bankName: '',
  bankAccountName: '',
  bankAccountNumber: '',
  bankBranch: '',
  isActive: true,
  ...over,
});

const rawPaper = {
  id: 21,
  name: 'A4 Bond Ream 80gsm',
  item_type: 'raw_material',
  unit_cost: 85,
  purchase_unit_cost: 85,
  on_hand: 40,
  purchase_unit: 'Ream',
};

beforeEach(() => {
  vi.clearAllMocks();
  (commercialApi.getNextNumber as any).mockResolvedValue('PO-2026-0042');
  (commercialApi.listVendors as any).mockResolvedValue([vendor()]);
  (commercialApi.listInventory as any).mockResolvedValue([rawPaper]);
  (commercialApi.createPurchaseOrder as any).mockResolvedValue({
    id: 501,
    poNumber: 'PO-2026-0042',
    total: 235,
  });
});

describe('NewPurchaseOrderModal', () => {
  it('displays auto-generated read-only PO number and supplier A/P summary', async () => {
    render(<NewPurchaseOrderModal open onClose={vi.fn()} />);

    await waitFor(() => expect(commercialApi.getNextNumber).toHaveBeenCalledWith('purchase_order'));
    const poInput = screen.getByLabelText('PO number') as HTMLInputElement;
    expect(poInput).toHaveAttribute('readOnly');
    expect(poInput.value).toBe('PO-2026-0042');
    expect(screen.getByText('PO-2026-0042')).toBeInTheDocument();
    // Supplier name appears in the select option, supplier summary card, and order summary row.
    expect(screen.getAllByText('PaperMill Ltd')).toHaveLength(3);
    expect(screen.getByText('orders@papermill.test')).toBeInTheDocument();
    expect(screen.getByText('Payables balance')).toBeInTheDocument();
    expect(screen.getByText(/1,500\.00/)).toBeInTheDocument();
    expect(screen.getByText('Net 30')).toBeInTheDocument();
  });

  it('adds raw material item via search picker, includes optional freight, and submits PO', async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<NewPurchaseOrderModal open onClose={onClose} onCreated={onCreated} />);

    await waitFor(() => expect(screen.queryByText('Loading suppliers & items…')).not.toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('Raw stock'), { target: { value: 'Bond' } });
    fireEvent.mouseDown(await screen.findByText('A4 Bond Ream 80gsm'));

    expect(screen.getByDisplayValue('A4 Bond Ream 80gsm')).toBeInTheDocument();
    expect(screen.getByText('40')).toBeInTheDocument();
    expect(screen.getByText('41 Sheet')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/Freight \/ Other charges/i));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '150' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save Purchase Order' }));

    await waitFor(() => expect(commercialApi.createPurchaseOrder).toHaveBeenCalledTimes(1));
    expect((commercialApi.createPurchaseOrder as any).mock.calls[0][0]).toMatchObject({
      vendorId: 7,
      lines: [
        { itemId: 21, description: 'A4 Bond Ream 80gsm', quantity: '1', rate: '85' },
        { itemId: null, description: 'Freight / Delivery charges', quantity: '1', rate: '150' },
      ],
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables Save Purchase Order when the selected supplier is blocked', async () => {
    (commercialApi.listVendors as any).mockResolvedValue([vendor({ status: 'blocked' })]);
    render(<NewPurchaseOrderModal open onClose={vi.fn()} />);

    await waitFor(() => expect(screen.queryByText('Loading suppliers & items…')).not.toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Raw stock'), { target: { value: 'Bond' } });
    fireEvent.mouseDown(await screen.findByText('A4 Bond Ream 80gsm'));

    expect(screen.getByText(/cannot receive purchase orders/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Purchase Order' })).toBeDisabled();
  });
});
