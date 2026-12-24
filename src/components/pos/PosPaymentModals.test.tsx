import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PosPaymentModal } from './PosPaymentModal';
import { PosPaymentSuccessModal } from './PosPaymentSuccessModal';
import type { CartLine, PosPreviewTotals, SplitTenderRow, TenderMode } from './posTypes';

const baseCart: CartLine[] = [
  {
    key: 'item-1',
    itemId: 1,
    description: 'Ballpoint Pen Box',
    sku: 'PEN-01',
    quantity: 1,
    unitPrice: 32,
    isTaxable: true,
  },
  {
    key: 'item-2',
    itemId: 2,
    description: 'Exercise Book',
    sku: 'EXB-01',
    quantity: 2,
    unitPrice: 14,
    isTaxable: true,
  },
];

const baseTotals: PosPreviewTotals = {
  grossSubtotal: 60,
  promoId: null,
  promoCode: null,
  promoDiscount: 0,
  referralDiscount: 0,
  totalDiscount: 0,
  netSubtotal: 60,
  taxRate: 16,
  taxAmount: 9.6,
  total: 69.6,
  warnings: [],
  referralInfo: null,
};

const catalogStub: any = {
  depositAccounts: [
    { id: 10, code: '1050', name: 'Cash Drawer', accountType: 'OtherCurrentAsset' },
    { id: 11, code: '1031', name: 'Airtel Money', accountType: 'Bank', bankKind: 'mobile_money', detailType: 'mobile_money' },
  ],
  activePromotions: [{ id: 1, code: 'SAVE10', name: '10% off' }],
  activeReferralCodes: [],
  posSettings: { allowSplitPayments: true },
  acceptedMethods: { cash: true, mobile_money: true, card: true, bank_transfer: true, on_account: true },
};

const Harness: React.FC<{
  initialTender?: TenderMode;
  onPayNow?: () => void;
  onClose?: () => void;
  customerIsCreditEligible?: boolean;
}> = ({
  initialTender = 'cash',
  onPayNow = vi.fn(),
  onClose = vi.fn(),
  customerIsCreditEligible = false,
}) => {
  const [tenderMode, setTenderMode] = useState<TenderMode>(initialTender);
  const [amountTendered, setAmountTendered] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [splitTenders, setSplitTenders] = useState<SplitTenderRow[]>([]);
  const [promoCode, setPromoCode] = useState('');
  const [referralCode, setReferralCode] = useState('');

  return (
    <PosPaymentModal
      open
      onClose={onClose}
      currency="K"
      catalog={catalogStub}
      cart={baseCart}
      totals={baseTotals}
      customerName="Walk-In Cash Customer"
      customerIsCreditEligible={customerIsCreditEligible}
      customerCreditLimit={null}
      customerBalance={0}
      dateLabel="Dec 24, 2026"
      timeLabel="10:45 AM"
      taxRate="16"
      isTaxExempt={false}
      tenderMode={tenderMode}
      setTenderMode={setTenderMode}
      amountTendered={amountTendered}
      setAmountTendered={setAmountTendered}
      referenceNumber={referenceNumber}
      setReferenceNumber={setReferenceNumber}
      splitTenders={splitTenders}
      setSplitTenders={setSplitTenders}
      promoCode={promoCode}
      setPromoCode={setPromoCode}
      referralCode={referralCode}
      setReferralCode={setReferralCode}
      submitting={false}
      error={null}
      onPayNow={onPayNow}
    />
  );
};

describe('PosPaymentModal', () => {
  it('supports numeric keypad entry, backspace, change due, and Pay Now', () => {
    const onPayNow = vi.fn();
    render(<Harness onPayNow={onPayNow} />);

    expect(screen.getByRole('dialog', { name: 'Payment' })).toBeInTheDocument();
    expect(screen.getByText('Transaction Details')).toBeInTheDocument();
    expect(screen.getByText('Ballpoint Pen Box')).toBeInTheDocument();
    expect(screen.getByText('Items (3)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '1' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Backspace' }));

    expect(screen.getByLabelText('Cash tendered (K)')).toHaveValue('100');
    expect(screen.getByText(/Change due: K30\.40/i)).toBeInTheDocument();

    const payBtn = screen.getByRole('button', { name: 'Pay Now' });
    expect(payBtn).toBeEnabled();
    fireEvent.click(payBtn);
    expect(onPayNow).toHaveBeenCalledTimes(1);
  });

  it('disables Pay Now when cash tendered is below total due and allows quick Exact chip', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '5' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));

    expect(screen.getByText(/Short by K19\.60/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay Now' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Exact' }));
    expect(screen.getByLabelText('Cash tendered (K)')).toHaveValue('69.60');
    expect(screen.getByRole('button', { name: 'Pay Now' })).toBeEnabled();
  });

  it('switches payment method, toggles promo/referral extras, and supports Escape close', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    fireEvent.change(screen.getByLabelText('Payment method'), { target: { value: 'mobile_money' } });
    expect(screen.getByLabelText('Transaction / Reference #')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Payment method'), { target: { value: 'on_account' } });
    expect(screen.getByText(/Select a customer account/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay Now' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Promo, referral, tax & note/i }));
    fireEvent.change(screen.getByLabelText('Promo code'), { target: { value: 'save10' } });
    expect(screen.getByLabelText('Promo code')).toHaveValue('SAVE10');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('PosPaymentSuccessModal', () => {
  const order: any = {
    id: 42,
    receiptNumber: 'POS-00042',
    invoiceId: 142,
    invoiceNumber: 'SR-00142',
    orderDate: '2026-12-24',
    customerName: 'Walk-In Cash Customer',
    customerPhone: null,
    status: 'completed',
    total: 63.71,
    tenderMode: 'mobile_money',
    changeDue: 12.5,
    tenders: [{ id: 1, tenderMethod: 'Mobile Money', accountLabel: 'Airtel', amount: 63.71 }],
  };

  it('displays summary fields and fires New Order and Print Receipt callbacks', () => {
    const onNewOrder = vi.fn();
    const onPrintReceipt = vi.fn();

    render(
      <PosPaymentSuccessModal
        open
        order={order}
        currency="K"
        paymentTimeLabel="24/12/2026 10:45 AM"
        onNewOrder={onNewOrder}
        onPrintReceipt={onPrintReceipt}
      />
    );

    expect(screen.getByRole('dialog', { name: 'Payment Success!' })).toBeInTheDocument();
    expect(screen.getByText('K63.71')).toBeInTheDocument();
    expect(screen.getByText('POS-00042')).toBeInTheDocument();
    expect(screen.getByText('Mobile Money')).toBeInTheDocument();
    expect(screen.getByText('24/12/2026 10:45 AM')).toBeInTheDocument();
    expect(screen.getByText('K12.50')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'New Order' }));
    expect(onNewOrder).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Print Receipt' }));
    expect(onPrintReceipt).toHaveBeenCalledWith(order);
  });
});
