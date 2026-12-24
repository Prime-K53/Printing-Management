import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Banknote,
  Building2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Delete,
  Loader2,
  Plus,
  Smartphone,
  Tag,
  UserCheck,
  X,
} from 'lucide-react';
import type { ApiPosCatalog } from '../../services/smartOpsApi';
import { formatCurrency } from '../../utils/currency';
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';
import {
  buildSmartCashAddSteps,
  deriveTenderMethodFromAccount,
  type CartLine,
  type PosPreviewTotals,
  type SplitTenderRow,
  type TenderMode,
} from './posTypes';

export interface PosPaymentModalProps {
  open: boolean;
  onClose: () => void;
  currency: string;
  catalog: ApiPosCatalog | null;
  cart: CartLine[];
  totals: PosPreviewTotals;
  customerName: string;
  customerSubtitle?: string;
  customerIsCreditEligible: boolean;
  customerCreditLimit: number | null;
  customerBalance: number;
  dateLabel: string;
  timeLabel: string;
  taxRate: string;
  onTaxRateChange?: (val: string) => void;
  isTaxExempt: boolean;
  onTaxExemptChange?: (val: boolean) => void;
  tenderMode: TenderMode;
  setTenderMode: (mode: TenderMode) => void;
  depositAccountId?: string;
  setDepositAccountId?: (id: string) => void;
  amountTendered: string;
  setAmountTendered: (val: string) => void;
  referenceNumber: string;
  setReferenceNumber: (val: string) => void;
  splitTenders: SplitTenderRow[];
  setSplitTenders: React.Dispatch<React.SetStateAction<SplitTenderRow[]>>;
  promoCode: string;
  setPromoCode: (val: string) => void;
  onApplyPromo?: () => void;
  referralCode: string;
  setReferralCode: (val: string) => void;
  notes?: string;
  onNotesChange?: (val: string) => void;
  sendWhatsAppReceipt?: boolean;
  onSendWhatsAppReceiptChange?: (val: boolean) => void;
  submitting: boolean;
  error: string | null;
  onPayNow: () => void;
  promoApplied?: { code: string; name?: string } | null;
  referralApplied?: { code: string; referrerName: string; rewardAmount?: number } | null;
}

const TENDER_OPTIONS: Array<{
  id: TenderMode;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'cash', label: 'Cash', icon: Banknote },
  { id: 'mobile_money', label: 'Mobile Money', icon: Smartphone },
  { id: 'card', label: 'Card', icon: CreditCard },
  { id: 'bank_transfer', label: 'Bank Transfer', icon: Building2 },
  { id: 'split', label: 'Split Payment', icon: ArrowLeftRight },
  { id: 'on_account', label: 'On Account', icon: UserCheck },
];

const KEYPAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'backspace'] as const;

function buildCustomerInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'WC';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

function buildQuickCashAmounts(total: number): number[] {
  const baseSteps = buildSmartCashAddSteps(total);
  const roundedUpTen = total > 0 ? Math.ceil(total / 10) * 10 : 10;
  const roundedUpFifty = total > 0 ? Math.ceil(total / 50) * 50 : 50;
  const roundedUpHundred = total > 0 ? Math.ceil(total / 100) * 100 : 100;
  const candidates = [...baseSteps, roundedUpTen, roundedUpFifty, roundedUpHundred]
    .filter(n => n > 0)
    .sort((a, b) => a - b);
  return Array.from(new Set(candidates)).slice(0, 4);
}

function applyKeypadPress(current: string, key: string): string {
  if (key === 'backspace') {
    return current.slice(0, -1);
  }
  if (key === '.') {
    if (current.includes('.')) return current;
    return current ? `${current}.` : '0.';
  }
  if (current === '0') return key;
  const dotIdx = current.indexOf('.');
  if (dotIdx >= 0 && current.length - dotIdx > 2) return current;
  return `${current}${key}`;
}

export const PosPaymentModal: React.FC<PosPaymentModalProps> = ({
  open,
  onClose,
  currency,
  catalog,
  cart,
  totals,
  customerName,
  customerSubtitle,
  customerIsCreditEligible,
  customerCreditLimit,
  customerBalance,
  dateLabel,
  timeLabel,
  taxRate,
  onTaxRateChange,
  isTaxExempt,
  onTaxExemptChange,
  tenderMode,
  setTenderMode,
  depositAccountId,
  setDepositAccountId,
  amountTendered,
  setAmountTendered,
  referenceNumber,
  setReferenceNumber,
  splitTenders,
  setSplitTenders,
  promoCode,
  setPromoCode,
  onApplyPromo,
  referralCode,
  setReferralCode,
  notes,
  onNotesChange,
  sendWhatsAppReceipt,
  onSendWhatsAppReceiptChange,
  submitting,
  error,
  onPayNow,
  promoApplied,
  referralApplied,
}) => {
  const [activeSplitIdx, setActiveSplitIdx] = useState(0);
  const [showExtras, setShowExtras] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (promoCode || referralCode || notes) {
      setShowExtras(true);
    }
  }, [open, promoCode, referralCode, notes]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, submitting]);

  const itemCount = useMemo(
    () => cart.reduce((sum, line) => sum + line.quantity, 0),
    [cart]
  );

  const quickCashAmounts = useMemo(
    () => buildQuickCashAmounts(totals.total),
    [totals.total]
  );

  if (!open) return null;

  const isMethodAllowed = (id: TenderMode): boolean => {
    if (id === 'split') return catalog?.posSettings?.allowSplitPayments ?? true;
    if (!catalog?.acceptedMethods) return true;
    return catalog.acceptedMethods[id] !== false;
  };

  const ensureSplitRows = () => {
    if (splitTenders.length >= 2) return;
    const half = Math.round((totals.total / 2) * 100) / 100;
    const rem = Math.round((totals.total - half) * 100) / 100;
    setSplitTenders([
      {
        key: `st-${Date.now()}-1`,
        tenderMethod: 'Cash',
        depositAccountId: '',
        amount: String(half),
        referenceNumber: '',
      },
      {
        key: `st-${Date.now()}-2`,
        tenderMethod: 'Mobile Money',
        depositAccountId: '',
        amount: String(rem),
        referenceNumber: '',
      },
    ]);
    setActiveSplitIdx(0);
  };

  const handleMethodChange = (nextMode: TenderMode) => {
    if (!isMethodAllowed(nextMode)) return;
    if (nextMode === 'split') {
      ensureSplitRows();
    }
    setTenderMode(nextMode);
  };

  const handleKeypad = (key: string) => {
    if (tenderMode === 'cash') {
      setAmountTendered(applyKeypadPress(amountTendered, key));
    } else if (tenderMode === 'split') {
      setSplitTenders(prev =>
        prev.map((row, idx) =>
          idx === activeSplitIdx
            ? { ...row, amount: applyKeypadPress(row.amount, key) }
            : row
        )
      );
    }
  };

  const parsedTendered = Number(amountTendered) || 0;
  const cashChangeDue =
    tenderMode === 'cash' && parsedTendered > totals.total
      ? Math.round((parsedTendered - totals.total) * 100) / 100
      : 0;
  const cashShortBy =
    tenderMode === 'cash' && amountTendered !== '' && parsedTendered < totals.total
      ? Math.round((totals.total - parsedTendered) * 100) / 100
      : 0;

  const splitSum = splitTenders.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const splitRemaining = Math.round((totals.total - splitSum) * 100) / 100;

  const splitInvalid =
    tenderMode === 'split' &&
    (splitTenders.length === 0 ||
      Math.abs(splitRemaining) > 0.01 ||
      splitTenders.some(t => (Number(t.amount) || 0) > 0 && !t.depositAccountId));

  const onAccountBlocked = tenderMode === 'on_account' && !customerIsCreditEligible;
  const cashInsufficient = tenderMode === 'cash' && amountTendered !== '' && parsedTendered < totals.total;

  const payDisabled = submitting || cart.length === 0 || splitInvalid || onAccountBlocked || cashInsufficient;

  const ActiveMethodMeta = TENDER_OPTIONS.find(m => m.id === tenderMode) || TENDER_OPTIONS[0];
  const ActiveIcon = ActiveMethodMeta.icon;
  const projectedBalance = customerBalance + totals.total;
  const overCreditLimit =
    customerCreditLimit !== null && customerCreditLimit > 0 && projectedBalance > customerCreditLimit;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-brand-950/55 p-3 sm:p-5"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-payment-modal-title"
        onClick={e => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-[840px] flex-col overflow-hidden rounded-2xl border border-hairline bg-paper shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between px-6 pb-3 pt-5">
          <h2
            id="pos-payment-modal-title"
            className="text-xl font-bold tracking-tight text-ink-heading"
          >
            Payment
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close payment modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-paper-subtle text-ink-3 transition hover:bg-paper-inset hover:text-ink-heading disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-y-auto px-6 pb-6 pt-2 md:grid-cols-[1fr_1.05fr]">
          {/* Left Column: Customer Info + Scalloped Transaction Details */}
          <div className="flex min-w-0 flex-col gap-4">
            <div>
              <div className="mb-2.5 text-xs font-semibold text-ink-heading">
                Customer Info
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-700 text-sm font-bold text-white shadow-xs">
                    {buildCustomerInitials(customerName)}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-ink-heading">
                      {customerName}
                    </div>
                    <div className="truncate text-xs text-ink-3">
                      {customerSubtitle || (customerIsCreditEligible ? 'Customer Account' : 'Walk-In Counter Sale')}
                    </div>
                  </div>
                </div>
                <div className="shrink-0 text-right text-[11px] tabular-nums text-ink-3">
                  <div>{dateLabel}</div>
                  <div>{timeLabel}</div>
                </div>
              </div>
            </div>

            {/* Scalloped Receipt Panel */}
            <div className="relative flex flex-col">
              <div className="rounded-t-2xl bg-paper-subtle px-5 pb-6 pt-4">
                <h3 className="mb-3.5 text-sm font-bold text-ink-heading">
                  Transaction Details
                </h3>

                <div className="max-h-52 space-y-3 overflow-y-auto pr-1">
                  {cart.map(line => (
                    <div key={line.key} className="flex items-start justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-ink">
                          {line.description}
                        </div>
                        <div className="mt-0.5 tabular-nums text-ink-3">
                          {formatCurrency(line.quantity * line.unitPrice, currency)}
                        </div>
                      </div>
                      <span className="shrink-0 font-semibold tabular-nums text-ink-heading">
                        {line.quantity}×
                      </span>
                    </div>
                  ))}
                </div>

                <div className="mt-4 space-y-1.5 border-t border-dashed border-hairline-strong pt-3.5 text-xs">
                  <div className="flex items-center justify-between text-ink-2">
                    <span>Items ({itemCount})</span>
                    <span className="font-medium tabular-nums text-ink">
                      {formatCurrency(totals.grossSubtotal, currency)}
                    </span>
                  </div>
                  {totals.totalDiscount > 0 && (
                    <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                      <span>Discount</span>
                      <span className="font-semibold tabular-nums">
                        −{formatCurrency(totals.totalDiscount, currency)}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between text-ink-2">
                    <span>Tax ({isTaxExempt ? 0 : taxRate}%)</span>
                    <span className="font-medium tabular-nums text-ink">
                      {formatCurrency(totals.taxAmount, currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-hairline pt-2.5 text-sm font-bold text-ink-heading">
                    <span>Total</span>
                    <span className="text-base font-bold tabular-nums">
                      {formatCurrency(totals.total, currency)}
                    </span>
                  </div>
                </div>
              </div>
              {/* Pure CSS scalloped receipt bottom edge */}
              <div
                aria-hidden="true"
                className="h-3 w-full"
                style={{
                  backgroundImage:
                    'radial-gradient(circle at 10px 0, transparent 7px, var(--color-surface-subtle) 7.5px)',
                  backgroundSize: '20px 12px',
                  backgroundRepeat: 'repeat-x',
                }}
              />
            </div>

            {/* Collapsible Discounts, Tax & Receipt Options */}
            <div className="rounded-xl border border-hairline bg-paper p-3">
              <button
                type="button"
                onClick={() => setShowExtras(v => !v)}
                aria-expanded={showExtras}
                className="flex w-full items-center justify-between text-xs font-semibold text-ink-2 hover:text-ink-heading"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Tag className="h-3.5 w-3.5 text-gold-600 dark:text-gold-300" />
                  Promo, referral, tax &amp; note
                </span>
                {showExtras ? (
                  <ChevronUp className="h-3.5 w-3.5 text-ink-3" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-ink-3" />
                )}
              </button>

              {showExtras && (
                <div className="mt-3 space-y-2.5 border-t border-hairline pt-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        list="pos-pay-promo-list"
                        aria-label="Promo code"
                        placeholder="Promo code"
                        value={promoCode}
                        onChange={e => setPromoCode(e.target.value.toUpperCase())}
                        className="app-input app-input-mono min-w-0 flex-1 text-xs uppercase"
                      />
                      {onApplyPromo && (
                        <button
                          type="button"
                          onClick={onApplyPromo}
                          className="btn btn-secondary btn-sm shrink-0 text-xs"
                        >
                          Apply
                        </button>
                      )}
                      <datalist id="pos-pay-promo-list">
                        {catalog?.activePromotions?.map(p => (
                          <option key={p.id} value={p.code}>
                            {p.name}
                          </option>
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <input
                        type="text"
                        list="pos-pay-ref-list"
                        aria-label="Referral code"
                        placeholder="Referral code"
                        value={referralCode}
                        onChange={e => setReferralCode(e.target.value.toUpperCase())}
                        className="app-input app-input-mono w-full text-xs uppercase"
                      />
                      <datalist id="pos-pay-ref-list">
                        {catalog?.activeReferralCodes?.map(r => (
                          <option key={r.id} value={r.code}>
                            {r.referrerName}
                          </option>
                        ))}
                      </datalist>
                    </div>
                  </div>

                  {promoApplied && (
                    <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                      Promo {promoApplied.code} applied (−{formatCurrency(totals.promoDiscount, currency)})
                    </div>
                  )}
                  {referralApplied && (
                    <div className="text-[11px] font-medium text-brand-700 dark:text-brand-300">
                      Referral {referralApplied.code} ({referralApplied.referrerName})
                      {totals.referralDiscount > 0
                        ? ` · −${formatCurrency(totals.referralDiscount, currency)}`
                        : ''}
                    </div>
                  )}

                  {(onTaxExemptChange || onTaxRateChange) && (
                    <div className="flex items-center justify-between gap-3">
                      {onTaxExemptChange && (
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-2">
                          <input
                            type="checkbox"
                            checked={isTaxExempt}
                            onChange={e => onTaxExemptChange(e.target.checked)}
                            className="h-4 w-4 rounded border-hairline-strong accent-brand-600"
                          />
                          Tax-exempt
                        </label>
                      )}
                      {onTaxRateChange && (
                        <div className="flex items-center gap-1.5 text-xs">
                          <span className="text-ink-3">Tax %</span>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.5"
                            aria-label="Tax rate percent"
                            disabled={isTaxExempt}
                            value={taxRate}
                            onChange={e => onTaxRateChange(e.target.value)}
                            className="app-input app-input-mono w-16 text-right text-xs"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {onSendWhatsAppReceiptChange && (
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-2">
                      <input
                        type="checkbox"
                        checked={Boolean(sendWhatsAppReceipt)}
                        onChange={e => onSendWhatsAppReceiptChange(e.target.checked)}
                        className="h-4 w-4 rounded border-hairline-strong accent-brand-600"
                      />
                      Send WhatsApp receipt (if rule enabled)
                    </label>
                  )}

                  {onNotesChange && (
                    <input
                      type="text"
                      aria-label="Receipt note"
                      placeholder="Optional receipt note..."
                      value={notes || ''}
                      onChange={e => onNotesChange(e.target.value)}
                      className="app-input w-full text-xs"
                    />
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Payment Method, Amount Display, Quick Chips, Keypad, Pay Now */}
          <div className="flex min-w-0 flex-col justify-between gap-4">
            <div className="space-y-4">
              {/* Payment Method Dropdown */}
              <div>
                <label
                  htmlFor="pos-payment-method-select"
                  className="mb-2 block text-xs font-semibold text-ink-heading"
                >
                  Select a payment method
                </label>
                <div className="relative flex items-center">
                  <ActiveIcon
                    className="pointer-events-none absolute left-3.5 h-4 w-4 text-brand-700 dark:text-brand-300"
                    aria-hidden="true"
                  />
                  <select
                    id="pos-payment-method-select"
                    aria-label="Payment method"
                    value={tenderMode}
                    onChange={e => handleMethodChange(e.target.value as TenderMode)}
                    className="h-11 w-full appearance-none rounded-xl border border-hairline bg-paper pl-10 pr-10 text-sm font-medium text-ink-heading outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20"
                  >
                    {TENDER_OPTIONS.map(opt => (
                      <option key={opt.id} value={opt.id} disabled={!isMethodAllowed(opt.id)}>
                        {opt.label}
                        {!isMethodAllowed(opt.id) ? ' (Disabled)' : ''}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-3.5 h-4 w-4 text-ink-3"
                    aria-hidden="true"
                  />
                </div>
              </div>

              {/* CASH MODE */}
              {tenderMode === 'cash' && (
                <>
                  <div className="flex flex-col items-center justify-center py-2">
                    <div className="flex items-baseline justify-center gap-1.5 border-b-2 border-transparent pb-0.5 transition focus-within:border-brand-500">
                      <span className="text-2xl font-medium text-ink-4">{currency}</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Cash tendered (${currency})`}
                        placeholder={totals.total.toFixed(2)}
                        value={amountTendered}
                        onChange={e => {
                          const next = e.target.value.replace(/[^0-9.]/g, '');
                          const parts = next.split('.');
                          const cleaned =
                            parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : next;
                          setAmountTendered(cleaned);
                        }}
                        style={{
                          width: `${Math.max((amountTendered || totals.total.toFixed(2)).length, 3) + 0.5}ch`,
                          boxShadow: 'none',
                          border: 'none',
                          outline: 'none',
                        }}
                        className="min-w-[2.5ch] max-w-[10ch] bg-transparent p-0 text-center text-4xl font-bold tabular-nums tracking-tight text-ink-heading outline-none placeholder:text-4xl placeholder:font-semibold placeholder:text-ink-4/70"
                      />
                    </div>
                    <div className="mt-1.5 h-5 text-xs font-semibold tabular-nums">
                      {cashShortBy > 0 ? (
                        <span className="text-rose-600 dark:text-rose-400">
                          Short by {formatCurrency(cashShortBy, currency)}
                        </span>
                      ) : cashChangeDue > 0 ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Change due: {formatCurrency(cashChangeDue, currency)}
                        </span>
                      ) : (
                        <span className="text-ink-3">
                          Total due: {formatCurrency(totals.total, currency)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Quick Amount Chips */}
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setAmountTendered(totals.total.toFixed(2))}
                      className="rounded-lg border border-brand-200 bg-brand-50 px-3 py-1.5 text-xs font-semibold tabular-nums text-brand-700 transition hover:bg-brand-100 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300"
                    >
                      Exact
                    </button>
                    {quickCashAmounts.map(amt => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setAmountTendered(String(amt))}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-semibold tabular-nums transition ${
                          Number(amountTendered) === amt
                            ? 'border-brand-600 bg-brand-600 text-white'
                            : 'border-hairline bg-brand-50/70 text-brand-700 hover:bg-brand-100/80 dark:border-brand-500/20 dark:bg-brand-500/10 dark:text-brand-300'
                        }`}
                      >
                        {currency}
                        {amt.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {/* MOBILE MONEY / CARD / BANK TRANSFER */}
              {(tenderMode === 'mobile_money' ||
                tenderMode === 'card' ||
                tenderMode === 'bank_transfer') && (
                <div className="space-y-3 rounded-xl border border-hairline bg-paper-subtle/60 p-4">
                  <div className="text-center">
                    <div className="text-xs font-medium text-ink-3">Amount to Charge</div>
                    <div className="mt-0.5 text-3xl font-bold tabular-nums text-ink-heading">
                      {formatCurrency(totals.total, currency)}
                    </div>
                  </div>
                  {setDepositAccountId && catalog?.depositAccounts?.length ? (
                    <div>
                      <label className="app-label">Deposit Account</label>
                      <FinancialAccountSelector
                        ariaLabel="Deposit account"
                        value={depositAccountId || ''}
                        onChange={setDepositAccountId}
                        accounts={catalog.depositAccounts}
                        includeCategories={
                          tenderMode === 'mobile_money'
                            ? ['mobile_money', 'cash', 'bank']
                            : tenderMode === 'card'
                            ? ['clearing', 'bank', 'cash']
                            : ['bank', 'clearing', 'cash']
                        }
                        includeUndeposited
                        className="app-input text-xs"
                      />
                    </div>
                  ) : null}
                  <div>
                    <label className="app-label" htmlFor="pos-pay-ref-input">
                      Transaction / Reference #
                    </label>
                    <input
                      id="pos-pay-ref-input"
                      type="text"
                      value={referenceNumber}
                      onChange={e => setReferenceNumber(e.target.value)}
                      placeholder={
                        tenderMode === 'mobile_money'
                          ? 'MoMo transaction ID'
                          : tenderMode === 'card'
                          ? 'Card auth code'
                          : 'Bank transfer reference'
                      }
                      className="app-input app-input-mono w-full text-sm"
                    />
                  </div>
                </div>
              )}

              {/* SPLIT PAYMENT */}
              {tenderMode === 'split' && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-ink-2">
                    <span>
                      Split Payment Methods <span className="text-rose-600">*</span>
                    </span>
                    <span
                      className={`font-mono tabular-nums ${
                        Math.abs(splitRemaining) <= 0.01
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      Remaining: {formatCurrency(splitRemaining, currency)}
                    </span>
                  </div>
                  <div className="max-h-40 space-y-2 overflow-y-auto pr-0.5">
                    {splitTenders.map((row, idx) => (
                      <div
                        key={row.key}
                        onClick={() => setActiveSplitIdx(idx)}
                        className={`grid grid-cols-[minmax(0,1fr)_96px_auto] items-center gap-1.5 rounded-xl border p-1.5 transition ${
                          activeSplitIdx === idx
                            ? 'border-brand-500 bg-brand-50/40 dark:bg-brand-500/10'
                            : 'border-hairline bg-paper'
                        }`}
                      >
                        <FinancialAccountSelector
                          ariaLabel={`Payment Method leg ${idx + 1}`}
                          value={row.depositAccountId}
                          onChange={acctId => {
                            const nextMethod = deriveTenderMethodFromAccount(
                              catalog?.depositAccounts,
                              acctId
                            );
                            setSplitTenders(prev =>
                              prev.map((r, i) =>
                                i === idx
                                  ? { ...r, depositAccountId: acctId, tenderMethod: nextMethod }
                                  : r
                              )
                            );
                          }}
                          accounts={catalog?.depositAccounts}
                          includeCategories={['cash', 'bank', 'mobile_money', 'clearing', 'undeposited']}
                          includeUndeposited
                          className="app-input text-xs"
                          required
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          aria-label={`Split amount leg ${idx + 1}`}
                          value={row.amount}
                          onFocus={() => setActiveSplitIdx(idx)}
                          onChange={e =>
                            setSplitTenders(prev =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, amount: e.target.value } : r
                              )
                            )
                          }
                          className="app-input app-input-mono text-right text-xs"
                        />
                        {splitTenders.length > 2 ? (
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              setSplitTenders(prev => prev.filter((_, i) => i !== idx));
                              setActiveSplitIdx(0);
                            }}
                            aria-label={`Remove tender leg ${idx + 1}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-3 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <span className="w-2" />
                        )}
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSplitTenders(prev => {
                        const next = [
                          ...prev,
                          {
                            key: `st-${Date.now()}`,
                            tenderMethod: 'Card' as const,
                            depositAccountId: '',
                            amount: String(Math.max(0, splitRemaining)),
                            referenceNumber: '',
                          },
                        ];
                        setActiveSplitIdx(next.length - 1);
                        return next;
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
                  >
                    <Plus className="h-3.5 w-3.5" />+ Add Tender Leg
                  </button>
                </div>
              )}

              {/* ON ACCOUNT */}
              {tenderMode === 'on_account' && (
                <div className="space-y-2 rounded-xl border border-hairline bg-paper-subtle/60 p-4 text-xs">
                  {!customerIsCreditEligible ? (
                    <p className="font-medium text-rose-700 dark:text-rose-400">
                      Select a customer account before posting a credit sale on account.
                    </p>
                  ) : (
                    <>
                      <div className="flex justify-between">
                        <span className="text-ink-3">Current balance</span>
                        <span className="font-mono font-semibold tabular-nums text-ink">
                          {formatCurrency(customerBalance, currency)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-3">This sale</span>
                        <span className="font-mono font-semibold tabular-nums text-ink-heading">
                          {formatCurrency(totals.total, currency)}
                        </span>
                      </div>
                      {customerCreditLimit !== null && (
                        <div className="flex justify-between border-t border-hairline pt-2">
                          <span className="text-ink-3">Credit limit</span>
                          <span className="font-mono font-semibold tabular-nums text-ink">
                            {formatCurrency(customerCreditLimit, currency)}
                          </span>
                        </div>
                      )}
                      {overCreditLimit && (
                        <p className="pt-1 font-semibold text-amber-700 dark:text-amber-300">
                          Projected balance exceeds customer credit limit.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* 3×4 Numeric Keypad (Cash & Split modes) */}
              {(tenderMode === 'cash' || tenderMode === 'split') && (
                <div className="grid grid-cols-3 gap-1.5 pt-1" role="group" aria-label="Numeric keypad">
                  {KEYPAD_KEYS.map(key => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleKeypad(key)}
                      aria-label={key === 'backspace' ? 'Backspace' : key === '.' ? 'Decimal point' : key}
                      className="flex h-12 items-center justify-center rounded-xl text-xl font-medium text-ink-heading transition hover:bg-paper-subtle active:scale-[0.97] active:bg-paper-inset"
                    >
                      {key === 'backspace' ? (
                        <Delete className="h-5 w-5 text-ink-2" />
                      ) : (
                        key
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Error + Pay Now CTA */}
            <div className="space-y-2.5 pt-1">
              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
                >
                  {error}
                </div>
              )}
              <button
                type="button"
                disabled={payDisabled}
                onClick={onPayNow}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gold-500 px-5 text-sm font-bold text-brand-950 shadow-sm transition hover:bg-gold-600 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Processing…
                  </>
                ) : (
                  'Pay Now'
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
