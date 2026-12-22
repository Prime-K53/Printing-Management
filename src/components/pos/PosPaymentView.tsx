import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Banknote,
  Building2,
  CheckCircle2,
  CreditCard,
  Loader2,
  Plus,
  ReceiptText,
  Smartphone,
  Tag,
  Trash2,
  UserCheck,
  Wifi,
} from 'lucide-react';
import type { ApiPosCatalog } from '../../services/smartOpsApi';
import { formatCurrency } from '../../utils/currency';
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';
import { ItemThumbnail } from '../inventory/ItemPictureField';
import {
  buildSmartCashAddSteps,
  deriveTenderMethodFromAccount,
  type CartLine,
  type PosPreviewTotals,
  type SplitTenderRow,
  type TenderMode,
} from './posTypes';

interface PosPaymentViewProps {
  currency: string;
  catalog: ApiPosCatalog | null;
  cart: CartLine[];
  totals: PosPreviewTotals;
  customerName: string;
  customerIsCreditEligible: boolean;
  customerCreditLimit: number | null;
  customerBalance: number;
  taxRateLabel: string;
  isTaxExempt: boolean;
  tenderMode: TenderMode;
  setTenderMode: (mode: TenderMode) => void;
  depositAccountId: string;
  setDepositAccountId: (id: string) => void;
  amountTendered: string;
  setAmountTendered: (val: string) => void;
  referenceNumber: string;
  setReferenceNumber: (val: string) => void;
  splitTenders: SplitTenderRow[];
  setSplitTenders: React.Dispatch<React.SetStateAction<SplitTenderRow[]>>;
  promoCode: string;
  setPromoCode: (val: string) => void;
  onApplyPromo: () => void;
  referralCode: string;
  setReferralCode: (val: string) => void;
  submitting: boolean;
  error: string | null;
  onBackToSale: () => void;
  onCancelSale: () => void;
  onCompleteSale: () => void;
  dateLabel: string;
  timeLabel: string;
  showPictures: boolean;
}

const CashIllustration: React.FC = () => (
  <svg viewBox="0 0 88 72" className="h-16 w-20 shrink-0" aria-hidden="true">
    <ellipse cx="44" cy="60" rx="34" ry="8" fill="#d3ece9" />
    <g transform="rotate(-12 36 32)">
      <rect x="8" y="18" width="54" height="30" rx="4" fill="#72c0b7" />
      <rect x="11" y="21" width="48" height="24" rx="2.5" fill="#eef7f6" />
      <circle cx="35" cy="33" r="8" fill="#3fa294" />
      <rect x="15" y="25" width="7" height="3" rx="1.5" fill="#72c0b7" />
      <rect x="48" y="38" width="7" height="3" rx="1.5" fill="#72c0b7" />
    </g>
    <g transform="rotate(-6 38 38)">
      <rect x="10" y="26" width="54" height="30" rx="4" fill="#146b60" />
      <rect x="13" y="29" width="48" height="24" rx="2.5" fill="#1f8577" />
      <circle cx="37" cy="41" r="7.5" fill="#d3ece9" />
      <rect x="17" y="33" width="6" height="2.5" rx="1.2" fill="#a6d9d3" />
    </g>
    <ellipse cx="64" cy="54" rx="11" ry="4" fill="#b97e2b" />
    <rect x="53" y="45" width="22" height="9" fill="#d99a3f" />
    <ellipse cx="64" cy="45" rx="11" ry="4" fill="#eec27a" />
    <ellipse cx="64" cy="45" rx="7" ry="2.2" fill="#d99a3f" opacity="0.45" />
    <ellipse cx="52" cy="57" rx="9" ry="3.3" fill="#b97e2b" />
    <rect x="43" y="51" width="18" height="6" fill="#d99a3f" />
    <ellipse cx="52" cy="51" rx="9" ry="3.3" fill="#fbead0" />
  </svg>
);

const TerminalIllustration: React.FC = () => (
  <svg viewBox="0 0 88 72" className="h-16 w-20 shrink-0" aria-hidden="true">
    <ellipse cx="44" cy="60" rx="34" ry="8" fill="#e4ddd1" />
    <g transform="rotate(-14 58 28)">
      <rect x="42" y="14" width="36" height="23" rx="4" fill="#146b60" />
      <rect x="42" y="20" width="36" height="5" fill="#0b3e39" />
      <rect x="47" y="29" width="10" height="4" rx="1" fill="#eec27a" />
    </g>
    <g transform="rotate(-8 34 38)">
      <rect x="16" y="14" width="36" height="46" rx="6" fill="#0b3e39" />
      <rect x="20" y="19" width="28" height="16" rx="2.5" fill="#1f8577" />
      <rect x="22" y="22" width="14" height="2.5" rx="1" fill="#eef7f6" />
      <rect x="22" y="27" width="20" height="2.5" rx="1" fill="#a6d9d3" />
      {[0, 1, 2].map(row =>
        [0, 1, 2].map(col => (
          <rect
            key={`${row}-${col}`}
            x={21 + col * 9.5}
            y={40 + row * 5.5}
            width="6.5"
            height="3.5"
            rx="1"
            fill={row === 2 && col === 2 ? '#d99a3f' : '#3fa294'}
          />
        ))
      )}
    </g>
  </svg>
);

const CouponIllustration: React.FC = () => (
  <svg viewBox="0 0 88 72" className="h-16 w-20 shrink-0" aria-hidden="true">
    <ellipse cx="44" cy="60" rx="34" ry="8" fill="#fbead0" />
    <g transform="rotate(-14 44 36)">
      <rect x="14" y="18" width="60" height="36" rx="6" fill="#146b60" />
      <circle cx="14" cy="36" r="6" fill="var(--color-surface)" />
      <circle cx="74" cy="36" r="6" fill="var(--color-surface)" />
      <line
        x1="28"
        y1="22"
        x2="28"
        y2="50"
        stroke="#eec27a"
        strokeWidth="1.5"
        strokeDasharray="3 3"
      />
      <text
        x="50"
        y="43"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="22"
        fontWeight="800"
        fontFamily="system-ui, sans-serif"
      >
        %
      </text>
    </g>
  </svg>
);

export const PosPaymentView: React.FC<PosPaymentViewProps> = ({
  currency,
  catalog,
  cart,
  totals,
  customerName,
  customerIsCreditEligible,
  customerCreditLimit,
  customerBalance,
  taxRateLabel,
  isTaxExempt,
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
  submitting,
  error,
  onBackToSale,
  onCancelSale,
  onCompleteSale,
  dateLabel,
  timeLabel,
  showPictures,
}) => {
  const [couponFocused, setCouponFocused] = useState(false);
  const [cardTapped, setCardTapped] = useState(false);
  const [activeTab, setActiveTab] = useState<'cash' | 'card' | 'coupon' | 'split' | 'mobile_money' | 'bank_transfer' | 'on_account'>(() =>
    tenderMode === 'card'
      ? 'card'
      : tenderMode === 'split'
        ? 'split'
        : tenderMode === 'mobile_money'
          ? 'mobile_money'
          : tenderMode === 'bank_transfer'
            ? 'bank_transfer'
            : tenderMode === 'on_account'
              ? 'on_account'
              : 'cash'
  );

  const accepted = catalog?.acceptedMethods || {
    cash: true,
    mobile_money: true,
    card: true,
    bank_transfer: true,
    wallet: false,
    on_account: true,
  };
  const allowSplit = catalog?.posSettings?.allowSplitPayments !== false;
  const allowCredit =
    (catalog?.posSettings?.allowCreditSalesInPos ?? true) && accepted.on_account !== false;

  const cashAddSteps = useMemo(() => buildSmartCashAddSteps(totals.total), [totals.total]);
  const tenderedNum = Math.max(0, Number(amountTendered) || 0);
  const changeDue = Math.max(0, Number((tenderedNum - totals.total).toFixed(2)));
  const cashShort = tenderMode === 'cash' && tenderedNum + 0.001 < totals.total;

  const splitSum = useMemo(
    () => splitTenders.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
    [splitTenders]
  );
  const splitRemaining = Number((totals.total - splitSum).toFixed(2));

  const chooseTab = (tab: typeof activeTab) => {
    setActiveTab(tab);
    setCouponFocused(tab === 'coupon');
    if (tab === 'cash') {
      setTenderMode('cash');
      if (!amountTendered || Number(amountTendered) === 0) {
        setAmountTendered(totals.total.toFixed(2));
      }
    } else if (tab === 'card') {
      setTenderMode('card');
    } else if (tab === 'split') {
      setTenderMode('split');
      if (splitTenders.length === 0) {
        const defaultAcct = catalog?.depositAccounts?.[0]
          ? String(catalog.depositAccounts[0].id)
          : '';
        const half = Number((totals.total / 2).toFixed(2));
        setSplitTenders([
          {
            key: `sp-${Date.now()}-1`,
            tenderMethod: 'Cash',
            depositAccountId: defaultAcct,
            amount: half.toFixed(2),
            referenceNumber: '',
          },
          {
            key: `sp-${Date.now()}-2`,
            tenderMethod: 'Card',
            depositAccountId: defaultAcct,
            amount: (totals.total - half).toFixed(2),
            referenceNumber: '',
          },
        ]);
      }
    } else if (tab === 'mobile_money') {
      setTenderMode('mobile_money');
    } else if (tab === 'bank_transfer') {
      setTenderMode('bank_transfer');
    } else if (tab === 'on_account') {
      setTenderMode('on_account');
    }
  };

  const addCash = (delta: number) => {
    const base = Number(amountTendered) || 0;
    setTenderMode('cash');
    setActiveTab('cash');
    setAmountTendered((base + delta).toFixed(2));
  };

  const setExactCash = () => {
    setTenderMode('cash');
    setActiveTab('cash');
    setAmountTendered(totals.total.toFixed(2));
  };

  const addSplitRow = () => {
    const defaultAcct = catalog?.depositAccounts?.[0] ? String(catalog.depositAccounts[0].id) : '';
    const rem = Math.max(0, totals.total - splitSum);
    setSplitTenders(prev => [
      ...prev,
      {
        key: `sp-${Date.now()}-${prev.length + 1}`,
        tenderMethod: deriveTenderMethodFromAccount(catalog?.depositAccounts, defaultAcct),
        depositAccountId: defaultAcct,
        amount: rem > 0 ? rem.toFixed(2) : '',
        referenceNumber: '',
      },
    ]);
  };

  const updateSplitRow = (key: string, patch: Partial<SplitTenderRow>) => {
    setSplitTenders(prev => prev.map(row => (row.key === key ? { ...row, ...patch } : row)));
  };

  const removeSplitRow = (key: string) => {
    setSplitTenders(prev => prev.filter(row => row.key !== key));
  };

  const primaryTabs: Array<{
    id: typeof activeTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    visible: boolean;
  }> = [
    { id: 'cash', label: 'Cash', icon: Banknote, visible: accepted.cash !== false },
    { id: 'card', label: 'Credit Card', icon: CreditCard, visible: accepted.card !== false },
    { id: 'coupon', label: 'Coupon', icon: Tag, visible: true },
    { id: 'split', label: 'Split Payment', icon: ArrowLeftRight, visible: allowSplit },
    { id: 'mobile_money', label: 'Mobile Money', icon: Smartphone, visible: accepted.mobile_money !== false },
    { id: 'bank_transfer', label: 'Bank Transfer', icon: Building2, visible: accepted.bank_transfer !== false },
    { id: 'on_account', label: 'On Account', icon: UserCheck, visible: allowCredit },
  ];

  const isSubmitDisabled =
    submitting ||
    cart.length === 0 ||
    (tenderMode === 'cash' && cashShort) ||
    (tenderMode === 'split' && (splitTenders.length < 2 || Math.abs(splitRemaining) > 0.01)) ||
    (tenderMode === 'on_account' && !customerIsCreditEligible);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col lg:flex-row">
      {/* Center Payment Column */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6 lg:px-7">
        {/* Top bar */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackToSale}
            className="btn btn-secondary"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Sale
          </button>
          <div className="flex items-center gap-3 text-xs font-medium text-ink-3">
            <span className="tabular-nums">{dateLabel}</span>
            <span className="text-hairline-strong">|</span>
            <span className="tabular-nums">{timeLabel}</span>
          </div>
        </div>

        {/* Heading */}
        <div className="mb-5">
          <div className="flex items-center gap-2.5">
            <div className="page-head-icon">
              <CreditCard className="h-5 w-5" />
            </div>
            <div>
              <h1 className="page-title">
                Payment
              </h1>
              <p className="page-subtitle mt-0.5">
                Choose a payment method to complete the sale for{' '}
                <span className="font-semibold text-ink-heading">{customerName}</span>
              </p>
            </div>
          </div>
        </div>

        {/* Method Tabs */}
        <div className="mb-5 flex flex-wrap gap-1.5">
          {primaryTabs
            .filter(t => t.visible)
            .map(tab => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => chooseTab(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                    isSelected
                      ? 'bg-brand-600 text-white shadow-xs'
                      : 'border border-hairline bg-paper text-ink-2 hover:border-brand-300 hover:bg-brand-50/40 hover:text-ink-heading dark:hover:border-brand-500/40 dark:hover:bg-brand-500/10'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
          >
            {error}
          </div>
        )}

        {/* Payment Method Cards */}
        <div className="space-y-3.5">
          {/* Cash Payment Card */}
          {(activeTab === 'cash' || activeTab === 'coupon') && accepted.cash !== false && (
            <div
              onClick={() => {
                if (tenderMode !== 'cash') setTenderMode('cash');
              }}
              className={`rounded-lg border bg-paper p-5 transition ${
                tenderMode === 'cash'
                  ? 'border-brand-500/75 shadow-xs dark:border-brand-400/50'
                  : 'border-hairline'
              }`}
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                <CashIllustration />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-ink-heading">
                        Cash Payment
                      </h2>
                      <p className="text-xs text-ink-3">
                        Enter the amount received from customer
                      </p>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-ink-3">
                        {cashShort ? 'Remaining Due' : 'Change Due'}
                      </div>
                      <div
                        className={`text-lg font-bold tabular-nums ${
                          cashShort
                            ? 'text-danger'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {cashShort
                          ? formatCurrency(totals.total - tenderedNum, currency)
                          : formatCurrency(changeDue, currency)}
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <div className="relative min-w-[160px] max-w-[240px] flex-1">
                      <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-bold text-ink-3">
                        {currency}
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={amountTendered}
                        onChange={e => {
                          setTenderMode('cash');
                          setAmountTendered(e.target.value);
                        }}
                        placeholder={totals.total.toFixed(2)}
                        aria-label="Cash amount tendered"
                        className="app-input app-input-mono py-2 pl-10 pr-3 text-lg font-bold"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={setExactCash}
                      className="btn btn-secondary shrink-0 px-3.5 py-2 text-xs"
                    >
                      Exact
                    </button>
                    {cashAddSteps.map(step => (
                      <button
                        key={step}
                        type="button"
                        onClick={() => addCash(step)}
                        className="btn btn-secondary shrink-0 px-3.5 py-2 text-xs tabular-nums"
                      >
                        +{step}
                      </button>
                    ))}
                  </div>
                  {tenderMode === 'cash' && catalog && catalog.depositAccounts.length > 0 && (
                    <div className="mt-3 max-w-xs">
                      <label className="app-label">
                        Deposit Account
                      </label>
                      <FinancialAccountSelector
                        accounts={catalog.depositAccounts}
                        value={depositAccountId}
                        onChange={setDepositAccountId}
                        currency={currency}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Card Payment Card */}
          {(activeTab === 'cash' || activeTab === 'card' || activeTab === 'coupon') &&
            accepted.card !== false && (
              <div
                className={`rounded-lg border bg-paper p-5 transition ${
                  tenderMode === 'card'
                    ? 'border-brand-500/75 shadow-xs dark:border-brand-400/50'
                    : 'border-hairline'
                }`}
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <TerminalIllustration />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-base font-bold text-ink-heading">
                          Card Payment
                        </h2>
                        <p className="text-xs text-ink-3">
                          Tap or insert the card on your terminal
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setTenderMode('card');
                          setActiveTab('card');
                          setCardTapped(true);
                          if (!referenceNumber) {
                            setReferenceNumber(`CARD-${String(Date.now()).slice(-6)}`);
                          }
                        }}
                        className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-4 py-2 text-xs font-semibold transition ${
                          tenderMode === 'card' && cardTapped
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300'
                            : 'border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300'
                        }`}
                      >
                        {tenderMode === 'card' && cardTapped ? (
                          <>
                            <CheckCircle2 className="h-4 w-4" />
                            Card Ready
                          </>
                        ) : (
                          <>
                            <Wifi className="h-4 w-4 rotate-90" />
                            Tap Card
                          </>
                        )}
                      </button>
                    </div>
                    {tenderMode === 'card' && (
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="app-label">
                            Approval / Reference Number
                          </label>
                          <input
                            type="text"
                            value={referenceNumber}
                            onChange={e => setReferenceNumber(e.target.value)}
                            placeholder="Last 4 digits or auth code"
                            className="app-input"
                          />
                        </div>
                        {catalog && catalog.depositAccounts.length > 0 && (
                          <div>
                            <label className="app-label">
                              Settlement Account
                            </label>
                            <FinancialAccountSelector
                              accounts={catalog.depositAccounts}
                              value={depositAccountId}
                              onChange={setDepositAccountId}
                              currency={currency}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

          {/* Mobile Money Card */}
          {activeTab === 'mobile_money' && (
            <div className="rounded-lg border border-brand-500/75 bg-paper p-5 shadow-xs dark:border-brand-400/50">
              <div className="flex items-start gap-4">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-brand-200/70 bg-brand-50 text-brand-700 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1 space-y-3">
                  <div>
                    <h2 className="text-base font-bold text-ink-heading">
                      Mobile Money
                    </h2>
                    <p className="text-xs text-ink-3">
                      Record the mobile money transaction reference for {formatCurrency(totals.total, currency)}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="app-label">
                        Transaction Reference
                      </label>
                      <input
                        type="text"
                        value={referenceNumber}
                        onChange={e => setReferenceNumber(e.target.value)}
                        placeholder="e.g. MM-8392014"
                        className="app-input"
                      />
                    </div>
                    {catalog && catalog.depositAccounts.length > 0 && (
                      <div>
                        <label className="app-label">
                          Mobile Money Wallet
                        </label>
                        <FinancialAccountSelector
                          accounts={catalog.depositAccounts}
                          value={depositAccountId}
                          onChange={setDepositAccountId}
                          currency={currency}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Bank Transfer Card */}
          {activeTab === 'bank_transfer' && (
            <div className="rounded-lg border border-brand-500/75 bg-paper p-5 shadow-xs dark:border-brand-400/50">
              <div className="flex items-start gap-4">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-brand-200/70 bg-brand-50 text-brand-700 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300">
                  <Building2 className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1 space-y-3">
                  <div>
                    <h2 className="text-base font-bold text-ink-heading">
                      Bank Transfer
                    </h2>
                    <p className="text-xs text-ink-3">
                      Confirm bank deposit reference for {formatCurrency(totals.total, currency)}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="app-label">
                        Transfer Reference
                      </label>
                      <input
                        type="text"
                        value={referenceNumber}
                        onChange={e => setReferenceNumber(e.target.value)}
                        placeholder="e.g. EFT-20261221"
                        className="app-input"
                      />
                    </div>
                    {catalog && catalog.depositAccounts.length > 0 && (
                      <div>
                        <label className="app-label">
                          Bank Account
                        </label>
                        <FinancialAccountSelector
                          accounts={catalog.depositAccounts}
                          value={depositAccountId}
                          onChange={setDepositAccountId}
                          currency={currency}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* On Account Card */}
          {activeTab === 'on_account' && (
            <div className="rounded-lg border border-brand-500/75 bg-paper p-5 shadow-xs dark:border-brand-400/50">
              <div className="flex items-start gap-4">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-brand-200/70 bg-brand-50 text-brand-700 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300">
                  <UserCheck className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <h2 className="text-base font-bold text-ink-heading">
                    Post On Account (Credit Sale)
                  </h2>
                  {!customerIsCreditEligible ? (
                    <p className="text-sm text-amber-700 dark:text-amber-300">
                      Please select an existing ERP customer from the Sales screen to post this invoice on account.
                    </p>
                  ) : (
                    <div className="space-y-1 text-sm text-ink-2">
                      <p>
                        Invoice will be posted to <span className="font-semibold text-ink-heading">{customerName}</span> Accounts Receivable.
                      </p>
                      <div className="flex flex-wrap gap-4 pt-1 text-xs tabular-nums text-ink-3">
                        <span>Current Balance: {formatCurrency(customerBalance, currency)}</span>
                        {customerCreditLimit != null && (
                          <span>Credit Limit: {formatCurrency(customerCreditLimit, currency)}</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Split Payment Card */}
          {activeTab === 'split' && (
            <div className="rounded-lg border border-brand-500/75 bg-paper p-5 shadow-xs dark:border-brand-400/50">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-ink-heading">
                    Split Payment
                  </h2>
                  <p className="text-xs text-ink-3">
                    Combine two or more tender methods to cover {formatCurrency(totals.total, currency)}
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-xs text-ink-3">
                    {Math.abs(splitRemaining) <= 0.01 ? 'Balanced' : splitRemaining > 0 ? 'Remaining' : 'Overpaid'}
                  </div>
                  <div
                    className={`text-sm font-bold tabular-nums ${
                      Math.abs(splitRemaining) <= 0.01
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {formatCurrency(Math.abs(splitRemaining), currency)}
                  </div>
                </div>
              </div>
              <div className="space-y-2.5">
                {splitTenders.map(row => (
                  <div
                    key={row.key}
                    className="grid grid-cols-1 gap-2 rounded-lg border border-hairline bg-paper-subtle p-3 sm:grid-cols-[1.2fr_1.4fr_1fr_1fr_auto]"
                  >
                    <select
                      value={row.tenderMethod}
                      onChange={e =>
                        updateSplitRow(row.key, {
                          tenderMethod: e.target.value as SplitTenderRow['tenderMethod'],
                        })
                      }
                      aria-label="Tender method"
                      className="app-input"
                    >
                      <option value="Cash">Cash</option>
                      <option value="Card">Card</option>
                      <option value="Mobile Money">Mobile Money</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                    </select>
                    {catalog && catalog.depositAccounts.length > 0 ? (
                      <FinancialAccountSelector
                        accounts={catalog.depositAccounts}
                        value={row.depositAccountId}
                        onChange={val =>
                          updateSplitRow(row.key, {
                            depositAccountId: val,
                            tenderMethod: deriveTenderMethodFromAccount(catalog.depositAccounts, val),
                          })
                        }
                        currency={currency}
                      />
                    ) : (
                      <div />
                    )}
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={row.amount}
                      onChange={e => updateSplitRow(row.key, { amount: e.target.value })}
                      placeholder="0.00"
                      aria-label="Tender amount"
                      className="app-input app-input-mono font-semibold"
                    />
                    <input
                      type="text"
                      value={row.referenceNumber}
                      onChange={e => updateSplitRow(row.key, { referenceNumber: e.target.value })}
                      placeholder="Ref (optional)"
                      aria-label="Tender reference"
                      className="app-input"
                    />
                    <button
                      type="button"
                      onClick={() => removeSplitRow(row.key)}
                      disabled={splitTenders.length <= 2}
                      aria-label="Remove tender row"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-3 transition hover:bg-rose-50 hover:text-danger disabled:opacity-40 dark:hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={addSplitRow}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-hairline-strong px-3.5 py-2 text-xs font-semibold text-ink-2 transition hover:border-brand-600 hover:text-brand-700 dark:hover:text-brand-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Payment Method
              </button>
            </div>
          )}

          {/* Coupon Card */}
          <div
            className={`rounded-lg border bg-paper p-5 transition ${
              couponFocused
                ? 'border-brand-500/75 shadow-xs dark:border-brand-400/50'
                : 'border-hairline'
            }`}
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <CouponIllustration />
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-bold text-ink-heading">
                  Apply Coupon
                </h2>
                <p className="text-xs text-ink-3">
                  Enter coupon or referral code
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={promoCode}
                    onChange={e => setPromoCode(e.target.value.toUpperCase())}
                    placeholder="Coupon Code..."
                    aria-label="Coupon code"
                    className="app-input min-w-[160px] flex-1 font-medium uppercase tracking-wide"
                  />
                  <input
                    type="text"
                    value={referralCode}
                    onChange={e => setReferralCode(e.target.value.toUpperCase())}
                    placeholder="Referral (optional)"
                    aria-label="Referral code"
                    className="app-input w-40 font-medium uppercase tracking-wide"
                  />
                  <button
                    type="button"
                    onClick={onApplyPromo}
                    className="inline-flex shrink-0 items-center justify-center rounded-lg border border-brand-200 bg-brand-50 px-5 py-2 text-xs font-semibold text-brand-700 transition hover:bg-brand-100 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300"
                  >
                    Apply
                  </button>
                </div>
                {totals.totalDiscount > 0 && (
                  <p className="mt-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    Discount applied: -{formatCurrency(totals.totalDiscount, currency)}
                    {totals.promoCode ? ` (${totals.promoCode})` : ''}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Action Bar */}
        <div className="mt-6 flex flex-col gap-3 border-t border-hairline pt-5 sm:flex-row">
          <button
            type="button"
            onClick={onCancelSale}
            disabled={submitting}
            className="btn btn-secondary btn-lg hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 sm:w-48 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
          >
            <Trash2 className="h-4 w-4" />
            Cancel Sale
          </button>
          <button
            type="button"
            onClick={onCompleteSale}
            disabled={isSubmitDisabled}
            className="btn btn-primary btn-lg flex-1"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4.5 w-4.5 animate-spin" />
                Processing Sale...
              </>
            ) : (
              <>
                <CheckCircle2 className="h-4.5 w-4.5" />
                Complete Sale
              </>
            )}
          </button>
        </div>
      </div>

      {/* Right Sale Summary Panel */}
      <aside className="flex w-full shrink-0 flex-col border-t border-hairline bg-paper lg:w-[340px] lg:border-l lg:border-t-0">
        <div className="flex items-center gap-2.5 border-b border-hairline bg-paper-subtle px-5 py-3.5">
          <ReceiptText className="h-4 w-4 text-brand-600 dark:text-brand-400" />
          <h2 className="text-sm font-bold text-ink-heading">Sale Summary</h2>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {cart.map(line => (
            <div key={line.key} className="flex items-center gap-3">
              {showPictures ? (
                <ItemThumbnail
                  src={line.imageUrl}
                  alt={line.description}
                  showPlaceholder
                  size="md"
                  className="rounded-lg border-hairline bg-paper-subtle"
                />
              ) : (
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-brand-200/70 bg-brand-50 text-xs font-bold text-brand-700 dark:border-brand-500/25 dark:bg-brand-500/15 dark:text-brand-300">
                  {line.description.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-ink-heading">
                  {line.description}
                </div>
                <div className="text-xs tabular-nums text-ink-3">
                  {formatCurrency(line.unitPrice, currency)}
                </div>
              </div>
              <div className="text-sm font-semibold tabular-nums text-ink-2">
                ×{line.quantity}
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-2 border-t border-hairline bg-paper-subtle/60 px-5 py-4 text-sm">
          <div className="flex items-center justify-between text-ink-3">
            <span>Subtotal</span>
            <span className="font-semibold tabular-nums text-ink">
              {formatCurrency(totals.grossSubtotal, currency)}
            </span>
          </div>
          <div className="flex items-center justify-between text-ink-3">
            <span>Discount</span>
            <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              - {formatCurrency(totals.totalDiscount, currency)}
            </span>
          </div>
          <div className="flex items-center justify-between text-ink-3">
            <span>Tax ({isTaxExempt ? 'Exempt' : `${taxRateLabel}%`})</span>
            <span className="font-semibold tabular-nums text-ink">
              {formatCurrency(totals.taxAmount, currency)}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between rounded-lg border border-brand-200/80 bg-brand-50 px-4 py-3 dark:border-brand-500/30 dark:bg-brand-500/15">
            <span className="text-sm font-bold text-ink-heading">Total</span>
            <span className="text-2xl font-bold tabular-nums text-ink-heading">
              {formatCurrency(totals.total, currency)}
            </span>
          </div>
        </div>
      </aside>
    </div>
  );
};
