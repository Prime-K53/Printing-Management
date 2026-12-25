import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  setIsPosModalOpen: vi.fn(),
  triggerShortcutNotice: vi.fn(),
  openDocumentPreview: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    isPosModalOpen: true,
    setIsPosModalOpen: mocks.setIsPosModalOpen,
    companyProfile: { name: 'Prime Printing', currency: 'K', salesTaxRate: 0.16 },
    triggerShortcutNotice: mocks.triggerShortcutNotice,
    openDocumentPreview: mocks.openDocumentPreview,
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 7, username: 'amina', displayName: 'Amina Banda', email: 'amina@example.com', mustChangePassword: false },
  }),
}));

vi.mock('../pos/OnlineStatusBanner', () => ({ OnlineStatusBanner: () => null }));
vi.mock('./QuickPrintJobModal', () => ({ QuickPrintJobModal: () => null }));

vi.mock('../../services/smartOpsApi', () => ({
  smartOpsApi: {
    getPosCatalog: vi.fn(),
    previewPos: vi.fn(),
    checkoutPos: vi.fn(),
    voidPosOrder: vi.fn(),
  },
}));

vi.mock('../../services/printingApi', () => ({
  printingApi: { postQuickPrintJob: vi.fn(), linkJobInvoice: vi.fn() },
}));

import { PosModal } from './PosModal';
import { smartOpsApi } from '../../services/smartOpsApi';

const catalogFixture = {
  company: { name: 'Prime Printing', currencySymbol: 'K', baseCurrency: 'MWK', defaultTaxRate: 16 },
  items: [
    {
      id: 12,
      sku: 'ST-A4',
      name: 'A4 Ream Counter Pack',
      itemType: 'stationery',
      unitCost: 150,
      salesPrice: 250,
      availableQty: 15,
      unitLabel: 'ream',
      isTaxable: true,
      variants: [],
    },
  ],
  customers: [{ id: 3, companyName: 'Acme Print Shop', phone: '+265999000111', isTaxExempt: false }],
  depositAccounts: [{ id: 10, code: '1050', name: 'Undeposited Cash' }],
  activePromotions: [],
  activeReferralCodes: [],
  recentOrders: [],
  posSettings: { allowSplitPayments: true, defaultWalkInName: 'Walk-In Cash Customer' },
  acceptedMethods: { cash: true, mobile_money: true, card: true, bank_transfer: true, on_account: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  (smartOpsApi.getPosCatalog as any).mockResolvedValue(catalogFixture);
  (smartOpsApi.previewPos as any).mockResolvedValue({
    grossSubtotal: 250,
    promoApplied: null,
    promoDiscount: 0,
    referralApplied: null,
    referralDiscount: 0,
    totalDiscount: 0,
    netSubtotal: 250,
    taxAmount: 40,
    total: 290,
  });
  (smartOpsApi.checkoutPos as any).mockResolvedValue({
    id: 99,
    receiptNumber: 'POS-00099',
    invoiceId: 199,
    invoiceNumber: 'SR-00199',
    journalTxnId: 399,
    orderDate: '2026-12-08',
    customerId: null,
    customerName: 'Walk-In Cash Customer',
    customerPhone: null,
    cashierName: 'Store Cashier',
    lines: [{ desc: 'A4 Ream Counter Pack', qty: 1, price: 250, total: 250 }],
    status: 'completed',
    netSubtotal: 250,
    taxRate: 16,
    taxAmount: 40,
    total: 290,
    totalDiscount: 0,
    tenderMode: 'cash',
    amountTendered: 290,
    changeDue: 0,
    tenders: [{ id: 1, tenderMethod: 'Cash', accountLabel: '1050', amount: 290 }],
  });
});

describe('PosModal', () => {
  it('renders redesigned POS layout, opens Payment modal on Complete Sale, and shows Payment Success modal', async () => {
    render(<PosModal />);

    expect(await screen.findByRole('heading', { name: 'Point of Sale' })).toBeInTheDocument();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('modal-themed');
    expect(dialog.className).toContain('min-[600px]:!w-[80vw]');

    // Redesigned catalog chrome: no left rail, no Custom Line, button-only actions above categories, Price & margin preview summary.
    expect(screen.queryByLabelText('POS quick navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quick Print' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Custom Line' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Receipts (0)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reports' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All Items' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Printing' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Printed Products' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stationery' })).toBeInTheDocument();
    expect(screen.queryByText('Cost a print job')).not.toBeInTheDocument();
    expect(screen.queryByText('Add a line')).not.toBeInTheDocument();
    expect(screen.queryByText('Sales history')).not.toBeInTheDocument();
    expect(screen.queryByText('X & Z summary')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mobile money' })).not.toBeInTheDocument();
    expect(screen.getByText('Price & margin preview')).toBeInTheDocument();
    expect(screen.getByText('Cost of Sales')).toBeInTheDocument();
    expect(screen.getByText('Gross Profit')).toBeInTheDocument();
    expect(screen.getByText('Subtotal')).toBeInTheDocument();
    expect(screen.getByText('Total Due')).toBeInTheDocument();
    expect(
      screen.getByText('Posted directly to Accounts Receivable, Inventory & General Ledger on save.')
    ).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /Add A4 Ream Counter Pack to ticket/i }));
    await waitFor(() => expect(smartOpsApi.previewPos).toHaveBeenCalled());
    // Ticket invoice row appears with qty stepper and editable rate.
    expect(screen.getByLabelText('Decrease quantity for A4 Ream Counter Pack')).toBeInTheDocument();
    expect(screen.getByLabelText('Rate for A4 Ream Counter Pack')).toBeInTheDocument();

    const submitBtn = screen.getByRole('button', { name: /Complete Sale/i });
    expect(submitBtn).toBeEnabled();
    fireEvent.click(submitBtn);

    // Payment modal opens with scalloped receipt details and Pay Now button
    expect(await screen.findByRole('dialog', { name: 'Payment' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pay Now' }));

    await waitFor(() => expect(smartOpsApi.checkoutPos).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('dialog', { name: 'Payment Success!' })).toBeInTheDocument();
    expect(screen.getByText('POS-00099')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Print Receipt/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New Order/i })).toBeInTheDocument();

    // Print Receipt carries the order's cashier and real item lines into the
    // preview model (no synthetic "POS Counter Sale" line, no System User).
    fireEvent.click(screen.getByRole('button', { name: /Print Receipt/i }));
    await waitFor(() => expect(mocks.openDocumentPreview).toHaveBeenCalledTimes(1));
    const previewArg = (mocks.openDocumentPreview.mock.calls[0] as any)[0];
    expect(previewArg.posMeta.cashierName).toBe('Store Cashier');
    expect(previewArg.posMeta.items).toEqual([
      { desc: 'A4 Ream Counter Pack', qty: 1, price: 250, total: 250 },
    ]);
  });

  it('variant product: popup picker first, chosen variant goes straight to the ticket', async () => {
    (smartOpsApi.getPosCatalog as any).mockResolvedValue({
      ...catalogFixture,
      items: [
        {
          ...catalogFixture.items[0],
          variants: [
            { id: 301, variantName: 'Pack of 5', sku: 'ST-A4-5', unitCost: 200, salesPrice: 900, onHand: 20 },
            { id: 302, variantName: 'Pack of 10', sku: 'ST-A4-10', unitCost: 380, salesPrice: 1700, onHand: 8 },
          ],
        },
      ],
    });
    render(<PosModal />);

    const catalogCard = await screen.findByRole('button', { name: 'Select variant for A4 Ream Counter Pack' });
    // Variant card advertises the lowest variant price with a dropdown chevron
    expect(catalogCard.textContent).toContain('From');
    expect(catalogCard.textContent).toContain('900');
    expect(catalogCard.querySelector('svg')).not.toBeNull();
    fireEvent.click(catalogCard);

    expect(await screen.findByText('Choose variant — A4 Ream Counter Pack')).toBeInTheDocument();
    const dialogs = screen.getAllByRole('dialog');
    const pickerDialog = dialogs[dialogs.length - 1];
    const pickerOverlay = pickerDialog.parentElement;
    expect(pickerOverlay?.style.zIndex).toBe('60');
    // Centred with a zoom enter, and no blur behind the picker
    expect(pickerOverlay?.className).toContain('items-center');
    expect(pickerOverlay?.className).not.toContain('backdrop-blur');
    expect(pickerDialog.className).toContain('animate-modal-zoom');
    // Nothing added until a variant is chosen
    expect(screen.queryByLabelText(/Decrease quantity for/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add variant Pack of 10 to ticket' }));

    expect(await screen.findByLabelText('Decrease quantity for A4 Ream Counter Pack (Pack of 10)')).toBeInTheDocument();
    await waitFor(() => expect(smartOpsApi.previewPos).toHaveBeenCalled());
    const lastCall = (smartOpsApi.previewPos as any).mock.calls.at(-1)[0];
    expect(lastCall.lines[0].variantId).toBe(302);
  });

  it('supports Split mode inside the Payment modal', async () => {
    (smartOpsApi.getPosCatalog as any).mockResolvedValue({
      ...catalogFixture,
      depositAccounts: [
        { id: 10, code: '1050', name: 'Cash Drawer', accountType: 'OtherCurrentAsset' },
        { id: 11, code: '1031', name: 'Airtel Money', accountType: 'Bank', bankKind: 'mobile_money', detailType: 'mobile_money' },
      ],
    });
    render(<PosModal />);

    fireEvent.click(await screen.findByRole('button', { name: /Add A4 Ream Counter Pack to ticket/i }));
    await waitFor(() => expect(smartOpsApi.previewPos).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /Complete Sale/i }));
    expect(await screen.findByRole('dialog', { name: 'Payment' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Payment method'), { target: { value: 'split' } });
    expect(screen.getByText(/Split Payment Methods/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Payment Method leg 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Payment Method leg 2')).toBeInTheDocument();
    expect(screen.getByLabelText('Split amount leg 1')).toHaveValue(145);
    expect(screen.getByLabelText('Split amount leg 2')).toHaveValue(145);
    expect(screen.getByRole('button', { name: /\+ Add Tender Leg/i })).toBeInTheDocument();
  });

  it('respects itemPictureDisplayMode and variant picker picture settings on POS', async () => {
    const sampleImg =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    // 1. POS only -> pictures appear on POS catalog card & variant picker
    (smartOpsApi.getPosCatalog as any).mockResolvedValue({
      ...catalogFixture,
      posSettings: {
        ...catalogFixture.posSettings,
        itemPictureDisplayMode: 'pos_only',
        posPictureLayout: 'card_banner',
        showPicturesInPosVariantPicker: true,
      },
      items: [
        {
          ...catalogFixture.items[0],
          imageUrl: sampleImg,
          variants: [
            { id: 301, variantName: 'Pack of 5', sku: 'ST-A4-5', unitCost: 200, salesPrice: 900, onHand: 20 },
          ],
        },
      ],
    });
    const { unmount } = render(<PosModal />);
    const cardImg = await screen.findByAltText('A4 Ream Counter Pack');
    expect(cardImg).toHaveAttribute('src', sampleImg);

    fireEvent.click(screen.getByRole('button', { name: 'Select variant for A4 Ream Counter Pack' }));
    await waitFor(() => {
      expect(screen.getAllByAltText('A4 Ream Counter Pack')).toHaveLength(2);
    });
    unmount();

    // 2. Inventory only -> pictures are hidden on POS
    (smartOpsApi.getPosCatalog as any).mockResolvedValue({
      ...catalogFixture,
      posSettings: {
        ...catalogFixture.posSettings,
        itemPictureDisplayMode: 'inventory_only',
        showMissingPicturePlaceholder: true,
      },
      items: [
        {
          ...catalogFixture.items[0],
          imageUrl: sampleImg,
        },
      ],
    });
    render(<PosModal />);
    await screen.findByRole('button', { name: /Add A4 Ream Counter Pack to ticket/i });
    expect(screen.queryByAltText('A4 Ream Counter Pack')).not.toBeInTheDocument();
  });
});
