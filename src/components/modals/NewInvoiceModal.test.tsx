import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    isNewInvoiceOpen: true,
    setIsNewInvoiceOpen: vi.fn(),
    setIsNewCustomerOpen: vi.fn(),
    companyProfile: { currency: 'ZMW', salesTaxRate: 0.16 },
    triggerShortcutNotice: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => false,
  }),
}));

const fx = vi.hoisted(() => ({ baseCurrency: 'ZMW', rateFor: (_code: string): number | null => 1 }));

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
  // FinancialAccountSelector (rendered by the modal) subscribes to this event.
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

vi.mock('../../services/smartOpsApi', () => ({
  smartOpsApi: {
    listPromotions: vi.fn().mockResolvedValue({ promotions: [], redemptions: [] }),
  },
}));

vi.mock('./QuickPrintJobModal', () => ({ QuickPrintJobModal: () => null }));

import { NewInvoiceModal } from './NewInvoiceModal';
import { commercialApi } from '../../services/commercialApi';
import { accountingApi } from '../../services/accountingApi';
import { aiApi } from '../../services/v2Api';
import { smartOpsApi } from '../../services/smartOpsApi';

const customer = (over: Record<string, unknown> = {}) => ({
  id: 1,
  companyName: 'Acme',
  email: 'a@acme.test',
  currencyCode: 'ZMW',
  balance: 0,
  isTaxExempt: false,
  taxExemptionValid: true,
  taxExemptionExpiry: null,
  ...over,
});

const item = { id: 10, name: 'A4 Paper', sales_price: 50, item_type: 'stationery', unit_cost: 20 };

async function openAndLoad() {
  render(<NewInvoiceModal />);
  await waitFor(() => expect(screen.queryByText('Loading customers & items…')).not.toBeInTheDocument());
}

async function addItem() {
  fireEvent.change(screen.getByLabelText('Item'), { target: { value: 'A4' } });
  fireEvent.mouseDown(await screen.findByText('A4 Paper'));
}

beforeEach(() => {
  vi.clearAllMocks();
  fx.baseCurrency = 'ZMW';
  fx.rateFor = () => 1;
  (commercialApi.listCustomers as any).mockResolvedValue([customer()]);
  (commercialApi.listInventory as any).mockResolvedValue([item]);
  (accountingApi.listAccounts as any).mockResolvedValue([{ id: 5, account_type: 'Bank', is_active: true }]);
  (commercialApi.getCustomerCreditProfile as any).mockResolvedValue({
    creditLimit: null,
    availableCredit: null,
    exposure: 0,
    overLimit: false,
    creditHold: false,
  });
  (commercialApi.getCustomerReferralEligibility as any).mockResolvedValue({
    featureEnabled: true,
    eligible: false,
    isNewCustomer: true,
    hasReferrer: false,
    referrerCustomerId: null,
    referrerName: null,
    refereeDiscountPercent: 5,
    referrerRewardPercent: 3,
    maxRefereeDiscountPerOrder: null,
    maxReferrerRewardPerOrder: null,
    minQualifyingSpend: 0,
    rewardTrigger: 'on_paid',
    attributionId: null,
    referralCode: null,
    dateJoined: '2026-12-16',
    reason: 'NO_REFERRER',
  });
  (commercialApi.getNextNumber as any).mockResolvedValue('INV-1001');
});

describe('NewInvoiceModal', () => {
  it('variant product: popup picker first, chosen variant goes straight to the line (no dropdown)', async () => {
    (commercialApi.listInventory as any).mockResolvedValue([
      {
        ...item,
        variants: [
          { id: 31, variant_name: 'A4 80gsm', sku: 'STF-A4-80', unit_cost: 18, sales_price: 55, on_hand: 40 },
          { id: 32, variant_name: 'A4 100gsm', sku: 'STF-A4-100', unit_cost: 24, sales_price: 65, on_hand: 12 },
        ],
      },
    ]);
    (commercialApi.createInvoice as any).mockResolvedValue({ id: 2, invoiceNumber: 'INV-2', total: 65 });
    await openAndLoad();

    fireEvent.change(screen.getByLabelText('Item'), { target: { value: 'A4' } });
    const resultRow = (await screen.findByText('A4 Paper')).closest('button');
    // Variant row advertises the lowest variant price with a dropdown chevron
    expect(resultRow?.textContent).toContain('From');
    expect(resultRow?.textContent).toContain('55');
    expect(resultRow?.querySelector('svg')).not.toBeNull();
    fireEvent.mouseDown(resultRow as HTMLElement);

    // Popup appears (in front of the main modal) and nothing is added yet
    expect(await screen.findByText('Choose variant — A4 Paper')).toBeInTheDocument();
    const dialogs = screen.getAllByRole('dialog');
    const pickerDialog = dialogs[dialogs.length - 1];
    const pickerOverlay = pickerDialog.parentElement;
    expect(pickerOverlay?.style.zIndex).toBe('60');
    // Centred with a zoom enter, and no blur behind the picker (the invoice
    // modal underneath stays sharp instead of being blurred out)
    expect(pickerOverlay?.className).toContain('items-center');
    expect(pickerOverlay?.className).not.toContain('backdrop-blur');
    expect(pickerDialog.className).toContain('animate-modal-zoom');
    expect(screen.queryByDisplayValue('A4 Paper — A4 80gsm')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add variant A4 100gsm to invoice' }));

    expect(await screen.findByDisplayValue('A4 Paper — A4 100gsm')).toBeInTheDocument();
    // No per-line variant dropdown in the table
    expect(screen.queryByLabelText('Variant for line 1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createInvoice as any).mock.calls[0][0];
    expect(payload.lines[0].variantId).toBe(32);
    expect(Number(payload.lines[0].rate)).toBe(65);
  });
  it('tax-exempt customer: zero tax in preview and isTaxExempt:true in payload', async () => {
    (commercialApi.listCustomers as any).mockResolvedValue([customer({ isTaxExempt: true })]);
    (commercialApi.createInvoice as any).mockResolvedValue({ id: 1, invoiceNumber: 'INV-1', total: 50 });
    await openAndLoad();
    await addItem();

    expect(screen.getByText('Tax exempt')).toBeInTheDocument();
    expect(screen.getByText('Sales Tax (0%)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createInvoice as any).mock.calls[0][0];
    expect(payload.isTaxExempt).toBe(true);
    expect(payload.lines[0].taxable).toBe(false);
  });

  it('idempotency key: stable across retry, changed after confirmed success', async () => {
    (commercialApi.createInvoice as any)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ id: 1, invoiceNumber: 'INV-1', total: 50 });
    await openAndLoad();
    await addItem();

    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(1));
    const firstKey = (commercialApi.createInvoice as any).mock.calls[0][0].idempotencyKey;
    expect(firstKey).toBeTruthy();

    // Retry after failure reuses the same key.
    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(2));
    const retryKey = (commercialApi.createInvoice as any).mock.calls[1][0].idempotencyKey;
    expect(retryKey).toBe(firstKey);

    // A subsequent new attempt rotates the key.
    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(3));
    const nextKey = (commercialApi.createInvoice as any).mock.calls[2][0].idempotencyKey;
    expect(nextKey).not.toBe(firstKey);
  });

  it('AI Apply draft populates lines and never calls executeAction', async () => {
    (aiApi.proposeInvoice as any).mockResolvedValue({
      action: { id: 7 },
      preview: [{ description: '500 A4 flyers', quantity: 500, rate: 1.5, taxable: true }],
    });
    await openAndLoad();

    fireEvent.click(screen.getByRole('button', { name: 'AI Invoice' }));
    fireEvent.change(screen.getByLabelText('Describe the invoice'), { target: { value: '500 flyers' } });
    fireEvent.click(screen.getByRole('button', { name: 'AI draft' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Apply draft to form' }));

    expect(await screen.findByDisplayValue('500 A4 flyers')).toBeInTheDocument();
    expect(aiApi.executeAction).not.toHaveBeenCalled();
    expect(aiApi.setActionStatus).not.toHaveBeenCalled();
  });

  it('AI draft over existing lines: Cancel and Replace behave correctly', async () => {
    (aiApi.proposeInvoice as any).mockResolvedValue({
      action: { id: 7 },
      preview: [{ description: 'AI line', quantity: 2, rate: 10, taxable: true }],
    });
    await openAndLoad();
    await addItem();

    fireEvent.click(screen.getByRole('button', { name: 'AI Invoice' }));
    fireEvent.change(screen.getByLabelText('Describe the invoice'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'AI draft' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply draft to form' }));

    // Confirmation panel appears with three choices.
    expect(await screen.findByRole('button', { name: 'Replace' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Append' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Cancel' }).length).toBeGreaterThan(0);

    // Cancel keeps the existing line only.
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
    expect(screen.getByDisplayValue('A4 Paper')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('AI line')).not.toBeInTheDocument();

    // Replace swaps to the AI line only.
    fireEvent.click(screen.getByRole('button', { name: 'Apply draft to form' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    expect(screen.queryByDisplayValue('A4 Paper')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('AI line')).toBeInTheDocument();
  });

  it('AI draft over existing lines: Append keeps both', async () => {
    (aiApi.proposeInvoice as any).mockResolvedValue({
      action: { id: 7 },
      preview: [{ description: 'AI line', quantity: 2, rate: 10, taxable: true }],
    });
    await openAndLoad();
    await addItem();

    fireEvent.click(screen.getByRole('button', { name: 'AI Invoice' }));
    fireEvent.change(screen.getByLabelText('Describe the invoice'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'AI draft' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply draft to form' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Append' }));

    expect(screen.getByDisplayValue('A4 Paper')).toBeInTheDocument();
    expect(screen.getByDisplayValue('AI line')).toBeInTheDocument();
  });

  it('foreign currency without a rate blocks saving', async () => {
    fx.rateFor = () => null;
    (commercialApi.listCustomers as any).mockResolvedValue([customer({ currencyCode: 'USD' })]);
    await openAndLoad();
    await addItem();
    expect(screen.getByText(/No exchange rate for USD/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save & Finalise' })).toBeDisabled();
  });

  it('renders added line items in the table (regression: empty table)', async () => {
    await openAndLoad();
    await addItem();
    // The table starts empty; the added A4 Paper item is the first line.
    expect(screen.getByDisplayValue('A4 Paper')).toBeInTheDocument();
    expect(screen.getByLabelText('Quantity for line 1')).toHaveValue('1');
    expect(screen.getByLabelText('Price for line 1')).toHaveValue('50');
    expect(screen.getAllByRole('row').length).toBeGreaterThanOrEqual(2); // header + line
  });

  it('uses the configured company base currency symbol, not hardcoded ZMW', async () => {
    fx.baseCurrency = 'MWK';
    (commercialApi.listCustomers as any).mockResolvedValue([customer({ currencyCode: 'MWK' })]);
    await openAndLoad();
    await addItem();
    // MWK formats with the Kwacha symbol (K), never the legacy ZMW code.
    expect(screen.getAllByText(/^K\d/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/ZMW/)).not.toBeInTheDocument();
  });

  it('shows unavailable cost/profit when line cost is unknown', async () => {
    // A service with no known unit cost makes the invoice cost "unavailable".
    (commercialApi.listInventory as any).mockResolvedValue([
      item,
      { id: 11, name: 'Manual Service', sales_price: 30, item_type: 'printing_service', unit_cost: null },
    ]);
    await openAndLoad();
    await addItem();
    // The catalog item has a known unit cost in this fixture, so profit is shown.
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    // Add a service line that has a description but no known cost.
    fireEvent.change(screen.getByLabelText('Services'), { target: { value: 'Manual' } });
    fireEvent.mouseDown(await screen.findByText('Manual Service'));
    expect((await screen.findAllByText('Unavailable')).length).toBeGreaterThan(0);
  });

  it('tax field is policy-driven and read-only', async () => {
    await openAndLoad();
    const taxInput = screen.getByLabelText('Tax %') as HTMLInputElement;
    expect(taxInput).toBeDisabled();
    expect(taxInput).toHaveAttribute('readOnly');
  });

  it('displays auto-generated invoice number as read-only and underneath the text box', async () => {
    (commercialApi.getNextNumber as any).mockResolvedValue('INV-P24-015-0001');
    await openAndLoad();
    const numInput = screen.getByLabelText(/Invoice number/i) as HTMLInputElement;
    expect(numInput).toHaveAttribute('readOnly');
    expect(numInput.value).toBe('INV-P24-015-0001');
    expect(screen.getByText(/Auto-generated number:/i)).toBeInTheDocument();
    expect(screen.getByText('INV-P24-015-0001')).toBeInTheDocument();
  });

  it('toggles between fixed K and % discount, keeps line rates gross, and computes net total accurately', async () => {
    (commercialApi.createInvoice as any).mockResolvedValue({ id: 50, invoiceNumber: 'INV-50', total: 66.7 });
    await openAndLoad();
    await addItem(); // 1 x 50 = 50, tax = 16%

    // Enter K 10 discount -> net 40, tax 6.40, total 46.40
    const discountInput = screen.getByLabelText('Discount value') as HTMLInputElement;
    fireEvent.change(discountInput, { target: { value: '10' } });
    expect(screen.getAllByText(/-K10\.00/).length).toBeGreaterThanOrEqual(1);

    // Switch toggle to % -> 10% of 50 = 5.00
    const pctBtn = screen.getByRole('button', { name: '%' });
    fireEvent.click(pctBtn);
    expect(pctBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Discount (10%)')).toBeInTheDocument();

    // Add other charges 20 -> net = 50 - 5 + 20 = 65, tax 16% = 10.40, total = 75.40
    fireEvent.click(screen.getByLabelText('Other charges'));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '20' } });
    expect(screen.getByText('Other Charges')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createInvoice as any).mock.calls[0][0];
    expect(payload.discountType).toBe('percent');
    expect(payload.discountValue).toBe('10');
    expect(payload.otherCharges).toBe('20');
    // Line rates remain gross and Other charges is not pushed as a fake line item
    expect(payload.lines).toHaveLength(1);
    expect(Number(payload.lines[0].rate)).toBe(50);
  });

  it('prompts automatically to apply referrer discount when a new referred customer is eligible', async () => {
    (commercialApi.getCustomerReferralEligibility as any).mockResolvedValue({
      featureEnabled: true,
      eligible: true,
      isNewCustomer: true,
      hasReferrer: true,
      referrerCustomerId: 9,
      referrerName: 'Loyal Advocate Ltd',
      refereeDiscountPercent: 5,
      referrerRewardPercent: 3,
      maxRefereeDiscountPerOrder: null,
      maxReferrerRewardPerOrder: null,
      minQualifyingSpend: 0,
      rewardTrigger: 'on_paid',
      attributionId: 12,
      referralCode: 'REF-ADV',
      dateJoined: '2026-12-16',
      reason: null,
    });
    (commercialApi.createInvoice as any).mockResolvedValue({ id: 51, invoiceNumber: 'INV-51', total: 55.1 });

    await openAndLoad();
    await addItem();

    expect(await screen.findByText(/Referrer discount available \(5%\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Loyal Advocate Ltd/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Apply 5% Discount' }));
    expect(await screen.findByText(/5% referral discount active/i)).toBeInTheDocument();
    expect(screen.getByText('Discount (5%)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createInvoice as any).mock.calls[0][0];
    expect(payload.applyReferralDiscount).toBe(true);
    expect(payload.discountType).toBe('percent');
    expect(payload.discountValue).toBe('5');
  });

  it('prevents saving when fixed K discount exceeds subtotal', async () => {
    await openAndLoad();
    await addItem(); // 1 x 50 = 50

    fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '75' } });
    expect(await screen.findByText(/Discount cannot exceed subtotal/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save & Finalise' })).toBeDisabled();
  });

  it('wires itemized charges, adjustment credits, and coupons under Other charges', async () => {
    (smartOpsApi.listPromotions as any).mockResolvedValue({
      promotions: [
        {
          id: 77,
          code: 'SAVE10',
          name: '10% Off Promo',
          discountType: 'percent',
          discountValue: 10,
          minOrderAmount: 20,
          maxDiscountAmount: 100,
          usageLimit: 50,
          usageCount: 2,
          isActive: true,
          startsAt: null,
          endsAt: null,
        },
      ],
      redemptions: [],
    });
    (commercialApi.createInvoice as any).mockResolvedValue({ id: 52, invoiceNumber: 'INV-52', total: 69.6 });

    await openAndLoad();
    await addItem(); // 1 x 50 = 50

    fireEvent.click(screen.getByLabelText('Other charges'));
    expect(await screen.findByText(/Coupon \/ Promotion Code/i)).toBeInTheDocument();

    // Add a delivery charge (+15)
    fireEvent.change(screen.getByLabelText('Adjustment description'), { target: { value: 'Delivery / Freight' } });
    fireEvent.change(screen.getByLabelText('Adjustment amount'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('button', { name: 'Remove Delivery / Freight' })).toBeInTheDocument();

    // Add an adjustment credit (-5)
    fireEvent.change(screen.getByLabelText('Adjustment type'), { target: { value: 'adjustment_credit' } });
    fireEvent.change(screen.getByLabelText('Adjustment description'), { target: { value: 'Rounding Credit' } });
    fireEvent.change(screen.getByLabelText('Adjustment amount'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('button', { name: 'Remove Rounding Credit' })).toBeInTheDocument();

    // Apply coupon SAVE10 (10% of 50 = 5)
    fireEvent.change(screen.getByLabelText('Coupon code'), { target: { value: 'save10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply Coupon' }));
    expect(await screen.findByText('Coupon (SAVE10)')).toBeInTheDocument();

    // Submit and verify combined charges/discount payload:
    // otherCharges = 15, totalDiscountApplied = 5 (credit) + 5 (coupon) = 10
    fireEvent.click(screen.getByRole('button', { name: 'Save & Finalise' }));
    await waitFor(() => expect(commercialApi.createInvoice).toHaveBeenCalledTimes(1));
    const payload = (commercialApi.createInvoice as any).mock.calls[0][0];
    expect(payload.otherCharges).toBe('15');
    expect(payload.discountType).toBe('amount');
    expect(payload.discountValue).toBe('10');
    expect(payload.notes).toContain('Delivery / Freight');
    expect(payload.notes).toContain('Rounding Credit');
    expect(payload.notes).toContain('SAVE10');
  });
});