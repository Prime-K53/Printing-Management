import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { commercialApi, ApiBill, ApiVendor } from '../../services/commercialApi';
import { accountingApi, ApiAccount } from '../../services/accountingApi';
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';
import { useFxRates } from '../../hooks/useFxRates';
import {
  ArrowRightLeft,
  Banknote,
  CheckCircle2,
  CreditCard,
  FileText,
  Landmark,
  Save,
  Smartphone,
} from 'lucide-react';
import { ModalHeader, ModalShell, InlineAlert } from '../common/ui';
import { AiAssistPanel } from '../ai/AiAssistPanel';

export type BillPaymentMethod =
  | 'Bank Transfer'
  | 'Cash'
  | 'Mobile Money'
  | 'Check'
  | 'ACH / Wire'
  | 'Credit Card';

const PAYMENT_METHOD_OPTIONS: Array<{
  value: BillPaymentMethod;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  refLabel: string;
  refPlaceholder: string;
}> = [
  {
    value: 'Bank Transfer',
    label: 'Bank Account',
    icon: Landmark,
    refLabel: 'Transfer reference',
    refPlaceholder: 'e.g. EFT-9921',
  },
  {
    value: 'Cash',
    label: 'Cash',
    icon: Banknote,
    refLabel: 'Cash voucher #',
    refPlaceholder: 'e.g. PCV-0042',
  },
  {
    value: 'Mobile Money',
    label: 'Mobile Money',
    icon: Smartphone,
    refLabel: 'Mobile txn / phone ref',
    refPlaceholder: 'e.g. MM-88412-TXN',
  },
  {
    value: 'Check',
    label: 'Check',
    icon: FileText,
    refLabel: 'Check # (optional)',
    refPlaceholder: 'e.g. CHK-1042',
  },
  {
    value: 'ACH / Wire',
    label: 'ACH / Wire',
    icon: ArrowRightLeft,
    refLabel: 'Wire / trace #',
    refPlaceholder: 'e.g. WIRE-7710',
  },
  {
    value: 'Credit Card',
    label: 'Credit Card',
    icon: CreditCard,
    refLabel: 'Card auth / last 4',
    refPlaceholder: 'e.g. AUTH-4412',
  },
];

export interface PayBillsModalProps {
  open?: boolean;
  onClose?: () => void;
  initialVendorId?: number | string | null;
  initialBill?: ApiBill | null;
  onPaid?: () => void | Promise<void>;
  onOpenBill?: (bill: ApiBill) => void;
}

function accountMatchesMethod(account: ApiAccount, method: BillPaymentMethod): boolean {
  const name = `${account.name} ${account.detail_type || ''} ${account.bank_kind || ''}`.toLowerCase();
  const detail = String(account.detail_type || '').toLowerCase();
  const kind = String(account.bank_kind || '').toLowerCase();
  if (method === 'Cash') {
    return (
      kind === 'cash' ||
      detail === 'cash' ||
      account.account_type === 'OtherCurrentAsset' ||
      name.includes('cash') ||
      name.includes('petty') ||
      name.includes('till')
    );
  }
  if (method === 'Mobile Money') {
    return (
      kind === 'mobile_money' ||
      detail === 'mobile_money' ||
      name.includes('mobile') ||
      name.includes('momo') ||
      name.includes('mpamba') ||
      name.includes('airtel') ||
      name.includes('wallet')
    );
  }
  if (method === 'Credit Card') {
    return account.account_type === 'CreditCard' || kind === 'credit_card' || name.includes('card');
  }
  return account.account_type === 'Bank' && kind !== 'cash' && kind !== 'mobile_money';
}

export const PayBillsModal: React.FC<PayBillsModalProps> = ({
  open,
  onClose,
  initialVendorId,
  initialBill,
  onPaid,
  onOpenBill,
}) => {
  const {
    isPayBillsOpen,
    setIsPayBillsOpen,
    companyProfile,
    triggerShortcutNotice,
    showTransactionSuccess,
  } = useAccounting();

  const isControlled = open !== undefined;
  const modalOpen = isControlled ? open : isPayBillsOpen;
  const close = () => {
    if (isControlled) {
      onClose?.();
    } else {
      setIsPayBillsOpen(false);
    }
  };

  const { options: fxOptions, baseCurrency: fxBaseCurrency, rateFor: fxRateFor } = useFxRates();
  const baseCurrency = fxBaseCurrency || companyProfile.currency || 'MWK';

  const [bills, setBills] = useState<ApiBill[]>([]);
  const [vendors, setVendors] = useState<ApiVendor[]>([]);
  const [paymentAccounts, setPaymentAccounts] = useState<ApiAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedVendorId, setSelectedVendorId] = useState<string>('');
  const [allocations, setAllocations] = useState<Record<string, { checked: boolean; amount: number }>>({});
  const [amountPaid, setAmountPaid] = useState<number>(0);
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [paymentMethod, setPaymentMethod] = useState<BillPaymentMethod>('Bank Transfer');
  const [payFromAccountId, setPayFromAccountId] = useState<string>('');
  const [accountManuallySelected, setAccountManuallySelected] = useState(false);
  const [referenceNumber, setReferenceNumber] = useState('');
  const [autoAssignCheck, setAutoAssignCheck] = useState(false);
  const [paymentCurrency, setPaymentCurrency] = useState(baseCurrency);
  const [fxRate, setFxRate] = useState('1');
  const [withholdingTax, setWithholdingTax] = useState<string>('');
  const [memo, setMemo] = useState('');
  const idemRef = useRef('');

  const billBalance = (bill: ApiBill, currency: string) =>
    bill.currencyCode && bill.currencyCode !== baseCurrency && currency === bill.currencyCode
      ? Number(bill.foreignBalanceDue ?? bill.balanceDue ?? 0)
      : Number(bill.balanceDue || 0);

  useEffect(() => {
    if (!modalOpen) return;
    idemRef.current = `billpay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setLoading(true);
    setError(null);
    setAccountManuallySelected(false);
    setReferenceNumber('');
    setAutoAssignCheck(false);
    setWithholdingTax('');
    setMemo('');
    setDate(new Date().toISOString().split('T')[0]);

    const preVendorId = initialBill?.vendorId ?? initialVendorId ?? '';
    setSelectedVendorId(preVendorId ? String(preVendorId) : '');
    setPaymentMethod('Bank Transfer');

    Promise.all([
      commercialApi.listBills().catch(() => [] as ApiBill[]),
      commercialApi.listVendors().catch(() => [] as ApiVendor[]),
      accountingApi.listAccounts(true).catch(() => [] as ApiAccount[]),
    ])
      .then(([bs, vs, accts]) => {
        const unpaid = bs.filter(b => b.status !== 'voided' && (b.balanceDue || 0) > 0);
        setBills(unpaid);
        setVendors(vs);
        const eligibleAccounts = accts.filter(
          a =>
            a.account_type === 'Bank' ||
            a.account_type === 'OtherCurrentAsset' ||
            a.account_type === 'CreditCard'
        );
        setPaymentAccounts(eligibleAccounts);
        const defaultBank =
          eligibleAccounts.find(a => a.account_type === 'Bank') || eligibleAccounts[0];
        if (defaultBank) setPayFromAccountId(String(defaultBank.id));

        if (initialBill && initialBill.balanceDue > 0) {
          const cur = initialBill.currencyCode || baseCurrency;
          const bal =
            initialBill.currencyCode && initialBill.currencyCode !== baseCurrency
              ? Number(initialBill.foreignBalanceDue ?? initialBill.balanceDue ?? 0)
              : Number(initialBill.balanceDue || 0);
          setSelectedVendorId(String(initialBill.vendorId));
          setPaymentCurrency(cur);
          setFxRate(
            cur === baseCurrency ? '1' : String(initialBill.exchangeRate || fxRateFor(cur) || 1)
          );
          setAllocations({ [String(initialBill.id)]: { checked: true, amount: bal } });
          setAmountPaid(Number(bal.toFixed(2)));
        } else if (preVendorId) {
          const vBills = unpaid.filter(
            b => String(b.vendorId) === String(preVendorId) && !b.paymentHold
          );
          const firstCur = vBills[0]?.currencyCode || baseCurrency;
          setPaymentCurrency(firstCur);
          setFxRate(
            firstCur === baseCurrency ? '1' : String(vBills[0]?.exchangeRate || fxRateFor(firstCur) || 1)
          );
          const next: Record<string, { checked: boolean; amount: number }> = {};
          let total = 0;
          for (const b of vBills) {
            const bal =
              b.currencyCode && b.currencyCode !== baseCurrency && firstCur === b.currencyCode
                ? Number(b.foreignBalanceDue ?? b.balanceDue ?? 0)
                : Number(b.balanceDue || 0);
            next[String(b.id)] = { checked: true, amount: bal };
            total += bal;
          }
          setAllocations(next);
          setAmountPaid(Number(total.toFixed(2)));
        } else {
          setPaymentCurrency(baseCurrency);
          setFxRate('1');
          setAllocations({});
          setAmountPaid(0);
        }
        setLoading(false);
      })
      .catch(err => {
        setError(err?.message || 'Failed to load supplier bills');
        setLoading(false);
      });
  }, [modalOpen, initialBill?.id, initialVendorId, baseCurrency]);

  const openBills = bills;
  const vendorBills = useMemo(
    () => openBills.filter(b => String(b.vendorId) === selectedVendorId),
    [openBills, selectedVendorId]
  );
  const payableVendorBills = useMemo(
    () => vendorBills.filter(b => !b.paymentHold),
    [vendorBills]
  );

  const selectedVendor = vendors.find(v => String(v.id) === selectedVendorId) || null;
  const selectedAccount = paymentAccounts.find(a => String(a.id) === payFromAccountId) || null;

  const displayCurrency = paymentCurrency || vendorBills[0]?.currencyCode || baseCurrency;
  const displaySymbol = getCurrencySymbol(displayCurrency);

  const totalAllocated = Object.values(allocations).reduce(
    (s, a) => s + (a.checked ? Number(a.amount) || 0 : 0),
    0
  );
  const checkedBills = vendorBills.filter(b => allocations[String(b.id)]?.checked);
  const checkedCount = checkedBills.length;
  const whtAmount = Math.max(0, Number(withholdingTax) || 0);
  const netDisbursed = Math.max(0, Number((totalAllocated - whtAmount).toFixed(2)));
  const unappliedDiff = Math.max(0, Number((amountPaid - totalAllocated).toFixed(2)));

  const currentMethodMeta =
    PAYMENT_METHOD_OPTIONS.find(m => m.value === paymentMethod) || PAYMENT_METHOD_OPTIONS[0];

  const handleMethodChange = (nextMethod: BillPaymentMethod) => {
    setPaymentMethod(nextMethod);
    if (nextMethod !== 'Check') {
      setAutoAssignCheck(false);
    }
    if (!accountManuallySelected && paymentAccounts.length > 0) {
      const preferred =
        paymentAccounts.find(a => accountMatchesMethod(a, nextMethod)) ||
        paymentAccounts.find(a => a.account_type === 'Bank') ||
        paymentAccounts[0];
      if (preferred) setPayFromAccountId(String(preferred.id));
    }
  };

  const handleVendorChange = (id: string) => {
    setSelectedVendorId(id);
    const next: Record<string, { checked: boolean; amount: number }> = {};
    let total = 0;
    if (id) {
      const matching = openBills.filter(b => String(b.vendorId) === id && !b.paymentHold);
      const nextCur = matching[0]?.currencyCode || baseCurrency;
      setPaymentCurrency(nextCur);
      setFxRate(
        nextCur === baseCurrency
          ? '1'
          : String(matching[0]?.exchangeRate || fxRateFor(nextCur) || 1)
      );
      for (const b of matching) {
        const bal = billBalance(b, nextCur);
        next[String(b.id)] = { checked: true, amount: bal };
        total += bal;
      }
    }
    setAllocations(next);
    setAmountPaid(Number(total.toFixed(2)));
  };

  const toggleBill = (b: ApiBill) => {
    if (b.paymentHold) return;
    const key = String(b.id);
    setAllocations(prev => {
      const cur = prev[key];
      if (cur?.checked) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return {
        ...prev,
        [key]: { checked: true, amount: billBalance(b, displayCurrency) },
      };
    });
  };

  const setAllocAmount = (billId: string | number, amount: number) =>
    setAllocations(prev => ({ ...prev, [String(billId)]: { checked: true, amount } }));

  const selectAll = () => {
    const next: Record<string, { checked: boolean; amount: number }> = {};
    let total = 0;
    for (const b of payableVendorBills) {
      const bal = billBalance(b, displayCurrency);
      next[String(b.id)] = { checked: true, amount: bal };
      total += bal;
    }
    setAllocations(next);
    setAmountPaid(Number(total.toFixed(2)));
  };

  const clearAll = () => {
    setAllocations({});
    setAmountPaid(0);
  };

  const autoAllocate = () => {
    let remaining = Math.max(0, Number(amountPaid) || 0);
    const sorted = [...payableVendorBills].sort((a, b) =>
      String(a.dueDate || '').localeCompare(String(b.dueDate || ''))
    );
    const next: Record<string, { checked: boolean; amount: number }> = {};
    for (const b of sorted) {
      if (remaining <= 0) break;
      const bal = billBalance(b, displayCurrency);
      const applied = Math.min(bal, remaining);
      if (applied > 0) {
        next[String(b.id)] = { checked: true, amount: Number(applied.toFixed(2)) };
        remaining = Number((remaining - applied).toFixed(2));
      }
    }
    setAllocations(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVendorId || totalAllocated <= 0 || checkedCount === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const lines = checkedBills.map(b => ({
        billId: b.id,
        amount: String(allocations[String(b.id)].amount),
      }));
      const cleanRef = referenceNumber.trim() || undefined;
      const bp = await commercialApi.recordBillPayment(
        {
          vendorId: Number(selectedVendorId),
          paymentDate: date,
          paymentMethod,
          referenceNumber: cleanRef,
          bankAccountId: payFromAccountId ? Number(payFromAccountId) : undefined,
          checkNumber: paymentMethod === 'Check' ? cleanRef : undefined,
          printLater: paymentMethod === 'Check' ? autoAssignCheck : false,
          currencyCode: displayCurrency,
          exchangeRate:
            displayCurrency === baseCurrency ? 1 : Number(fxRate || 1),
          withholding_tax_amount: whtAmount > 0 ? whtAmount : undefined,
          memo: memo.trim() || undefined,
          idempotencyKey: idemRef.current,
          allocations: lines,
        },
        idemRef.current
      );

      if ((bp as any)?.approvalRequired) {
        setError(
          (bp as any).message || 'This supplier bill payment requires approval before posting.'
        );
        return;
      }

      const amtStr = formatCurrency(totalAllocated, displayCurrency);
      const pmtNumber = bp?.paymentNumber || `BP-${date}`;
      const displayRef = bp?.referenceNumber || bp?.checkNumber || cleanRef;

      triggerShortcutNotice?.(
        `Disbursed ${pmtNumber} (${amtStr} via ${paymentMethod}) & updated General Ledger`
      );
      showTransactionSuccess?.({
        title: 'Supplier Bill Payment Disbursed Successfully',
        subtitle: 'Applied to selected supplier bills and posted to the General Ledger.',
        documentType: 'Bill Payment',
        documentNumber: pmtNumber,
        amountLabel: amtStr,
        statusLabel: 'Paid',
        details: [
          {
            label: 'Supplier',
            value: selectedVendor?.companyName || selectedVendor?.name || '—',
            emphasis: true,
          },
          { label: 'Payment Date', value: date, mono: true },
          { label: 'Payment Method', value: paymentMethod },
          {
            label: 'Paid From',
            value: selectedAccount ? `${selectedAccount.code} · ${selectedAccount.name}` : '—',
          },
          {
            label: 'Bills Covered',
            value: `${lines.length} bill${lines.length === 1 ? '' : 's'}`,
          },
          ...(displayRef ? [{ label: 'Reference', value: displayRef, mono: true }] : []),
          ...(whtAmount > 0
            ? [{ label: 'Withholding Tax', value: formatCurrency(whtAmount, displayCurrency), mono: true }]
            : []),
        ],
      });
      await onPaid?.();
      close();
    } catch (err: any) {
      setError(err?.message || 'Supplier bill payment failed');
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    !!selectedVendorId &&
    !!payFromAccountId &&
    totalAllocated > 0 &&
    checkedCount > 0;

  return (
    <ModalShell
      open={modalOpen}
      onClose={close}
      size="3xl"
      titleId="pay-bills-modal-title"
      className="min-[600px]:!max-w-[920px]"
    >
      <ModalHeader
        title="Pay Supplier Bills"
        subtitle="Choose a supplier, select a payment method, then tick the bills this payment covers"
        icon={<Banknote className="h-4 w-4" />}
        onClose={close}
        titleId="pay-bills-modal-title"
      />

      <form id="pay-bills-form" onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-caption text-slate-500">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
              <circle
                className="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="4"
              />
              <path
                className="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
              />
            </svg>
            Loading supplier bills and payment accounts...
          </div>
        ) : !loading && openBills.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-14 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div className="text-body font-semibold text-slate-800 dark:text-slate-100">
              No open supplier bills
            </div>
            <p className="mt-1 max-w-sm text-caption text-slate-500 dark:text-slate-400">
              All supplier bills are paid in full or voided. Enter a new supplier bill first.
            </p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5">
            <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_320px]">
              {/* Left Form Column — mirrors ReceivePaymentModal */}
              <div className="space-y-3">
                <div>
                  <label htmlFor="pay-bills-vendor" className="app-label">
                    Supplier / Vendor <span className="text-rose-600">*</span>
                  </label>
                  <select
                    id="pay-bills-vendor"
                    value={selectedVendorId}
                    onChange={e => handleVendorChange(e.target.value)}
                    className="app-input"
                    required
                  >
                    <option value="">-- Select a supplier --</option>
                    {vendors.map(v => (
                      <option key={v.id} value={v.id}>
                        {v.companyName || v.name} (
                        {openBills.filter(b => String(b.vendorId) === String(v.id)).length} open)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="pay-bills-amount" className="app-label">
                    Amount to pay <span className="text-rose-600">*</span>
                  </label>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-caption font-semibold text-brand-600">
                        {displaySymbol}
                      </span>
                      <input
                        id="pay-bills-amount"
                        type="number"
                        min="0"
                        step="0.01"
                        value={amountPaid || ''}
                        onChange={e => setAmountPaid(parseFloat(e.target.value) || 0)}
                        placeholder="0.00"
                        className="app-input app-input-mono pl-8 text-right font-semibold"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={autoAllocate}
                      disabled={payableVendorBills.length === 0}
                      className="btn btn-secondary shrink-0 text-caption"
                    >
                      Auto-allocate
                    </button>
                  </div>
                  {amountPaid > 0 && Math.abs(totalAllocated - amountPaid) > 0.009 && (
                    <p className="mt-1 text-2xs text-amber-700 dark:text-amber-400">
                      {totalAllocated < amountPaid
                        ? `${formatCurrency(unappliedDiff, displayCurrency)} of entered amount is not allocated to a bill.`
                        : 'Allocated bill total exceeds entered payment amount.'}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                  <div>
                    <label htmlFor="pay-bills-date" className="app-label">
                      Payment date <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="pay-bills-date"
                      type="date"
                      value={date}
                      onChange={e => setDate(e.target.value)}
                      className="app-input app-input-mono"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="pay-bills-account" className="app-label">
                      Pay from account <span className="text-rose-600">*</span>
                    </label>
                    <FinancialAccountSelector
                      id="pay-bills-account"
                      ariaLabel="Pay from account"
                      accounts={paymentAccounts}
                      value={payFromAccountId}
                      onChange={val => {
                        setPayFromAccountId(val);
                        setAccountManuallySelected(true);
                      }}
                      includeCreditCard
                      includeUndeposited
                      className="app-input"
                      required
                    />
                  </div>
                </div>

                {/* Expanded Payment Method Selector */}
                <div>
                  <span className="app-label">
                    Payment method <span className="text-rose-600">*</span>
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Supplier payment method"
                    className="mt-1 grid grid-cols-2 gap-1.5 min-[600px]:grid-cols-3"
                  >
                    {PAYMENT_METHOD_OPTIONS.map(opt => {
                      const Icon = opt.icon;
                      const active = paymentMethod === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => handleMethodChange(opt.value)}
                          className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-caption font-semibold transition-colors whitespace-nowrap ${
                            active
                              ? 'border-brand-600 bg-brand-600 text-white shadow-xs dark:border-brand-500 dark:bg-brand-600'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]'
                          }`}
                        >
                          <Icon
                            className={`h-3.5 w-3.5 shrink-0 ${
                              active ? 'text-white' : 'text-brand-600 dark:text-brand-400'
                            }`}
                          />
                          <span className="truncate">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                  <div>
                    <label htmlFor="pay-bills-reference" className="app-label">
                      {currentMethodMeta.refLabel}
                    </label>
                    <input
                      id="pay-bills-reference"
                      type="text"
                      value={referenceNumber}
                      onChange={e => setReferenceNumber(e.target.value)}
                      placeholder={
                        paymentMethod === 'Check' && autoAssignCheck
                          ? 'Auto-assigned from check sequence'
                          : currentMethodMeta.refPlaceholder
                      }
                      disabled={paymentMethod === 'Check' && autoAssignCheck}
                      className="app-input app-input-mono disabled:opacity-60"
                    />
                    {paymentMethod === 'Check' && (
                      <label className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 text-2xs text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={autoAssignCheck}
                          onChange={e => setAutoAssignCheck(e.target.checked)}
                          className="h-3.5 w-3.5 accent-brand-600"
                        />
                        Auto-assign next check number
                      </label>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="pay-bills-currency" className="app-label">
                        Currency
                      </label>
                      <select
                        id="pay-bills-currency"
                        value={displayCurrency}
                        onChange={e => {
                          const nextCur = e.target.value;
                          setPaymentCurrency(nextCur);
                          if (nextCur === baseCurrency) {
                            setFxRate('1');
                          } else {
                            const known = fxRateFor(nextCur);
                            if (known) setFxRate(String(known));
                          }
                        }}
                        className="app-input"
                      >
                        {fxOptions.map(o => (
                          <option key={o.code} value={o.code}>
                            {o.code}
                          </option>
                        ))}
                      </select>
                    </div>
                    {displayCurrency !== baseCurrency ? (
                      <div>
                        <label htmlFor="pay-bills-fx" className="app-label">
                          FX Rate
                        </label>
                        <input
                          id="pay-bills-fx"
                          type="number"
                          step="0.0001"
                          min="0.0001"
                          value={fxRate}
                          onChange={e => setFxRate(e.target.value)}
                          className="app-input app-input-mono text-right"
                        />
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="pay-bills-wht" className="app-label">
                          Withholding tax
                        </label>
                        <input
                          id="pay-bills-wht"
                          type="number"
                          min="0"
                          step="0.01"
                          value={withholdingTax}
                          onChange={e => setWithholdingTax(e.target.value)}
                          placeholder="0.00"
                          className="app-input app-input-mono text-right"
                        />
                      </div>
                    )}
                  </div>
                </div>

                {displayCurrency !== baseCurrency && (
                  <div>
                    <label htmlFor="pay-bills-wht-fx" className="app-label">
                      Withholding tax ({displayCurrency})
                    </label>
                    <input
                      id="pay-bills-wht-fx"
                      type="number"
                      min="0"
                      step="0.01"
                      value={withholdingTax}
                      onChange={e => setWithholdingTax(e.target.value)}
                      placeholder="0.00"
                      className="app-input app-input-mono text-right"
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="pay-bills-memo" className="app-label">
                    Memo
                  </label>
                  <input
                    id="pay-bills-memo"
                    type="text"
                    value={memo}
                    onChange={e => setMemo(e.target.value)}
                    placeholder="Optional remittance note for this bill payment"
                    className="app-input"
                  />
                </div>

                <AiAssistPanel
                  context={`Supplier: ${selectedVendor?.companyName || selectedVendor?.name || '—'} · Method: ${paymentMethod} · Allocated: ${formatCurrency(totalAllocated, displayCurrency)}`}
                  suggestions={[
                    'How much do we owe this supplier?',
                    'Are any supplier bills overdue?',
                  ]}
                />
              </div>

              {/* Right Allocation & Disbursement Preview Column — mirrors ReceivePaymentModal */}
              <div className="modal-paper space-y-2.5 p-3.5 text-caption min-[900px]:sticky min-[900px]:top-0 min-[900px]:self-start">
                <div className="modal-section-title">
                  <span>Allocation &amp; disbursement preview</span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-2xs font-semibold text-slate-600 dark:text-slate-300">
                    Open bills ({vendorBills.length})
                  </span>
                  {payableVendorBills.length > 0 && (
                    <div className="flex gap-2 text-2xs font-semibold">
                      <button
                        type="button"
                        onClick={selectAll}
                        className="text-brand-600 hover:underline dark:text-brand-400"
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        onClick={clearAll}
                        className="text-slate-500 hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                {!selectedVendorId ? (
                  <div className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-2xs text-slate-500 dark:border-white/15 dark:text-slate-400">
                    Select a supplier to see their open bills.
                  </div>
                ) : vendorBills.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-2xs text-slate-500 dark:border-white/15 dark:text-slate-400">
                    This supplier has no open bills.
                  </div>
                ) : (
                  <div className="max-h-[260px] space-y-1.5 overflow-y-auto pr-0.5">
                    {vendorBills.map(b => {
                      const a = allocations[String(b.id)];
                      const bal = billBalance(b, displayCurrency);
                      const isHeld = Boolean(b.paymentHold);
                      return (
                        <div
                          key={b.id}
                          className={`rounded-lg border p-2 transition ${
                            a?.checked
                              ? 'border-brand-300 bg-white dark:border-brand-500/40 dark:bg-white/[0.04]'
                              : 'border-slate-200/80 bg-white/60 dark:border-white/10 dark:bg-transparent'
                          } ${isHeld ? 'opacity-70' : ''}`}
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={!!a?.checked}
                              disabled={isHeld}
                              onChange={() => toggleBill(b)}
                              className="h-3.5 w-3.5 shrink-0 accent-brand-600"
                              aria-label={`Pay bill ${b.billNumber}`}
                            />
                            <div className="min-w-0 flex-1">
                              {onOpenBill ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenBill(b)}
                                  className="truncate font-mono text-2xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
                                >
                                  {b.billNumber}
                                </button>
                              ) : (
                                <div className="truncate font-mono text-2xs font-semibold text-slate-900 dark:text-slate-100">
                                  {b.billNumber}
                                </div>
                              )}
                              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                Bal {formatCurrency(bal, displayCurrency)}
                              </div>
                            </div>
                            <input
                              type="number"
                              min="0.01"
                              step="0.01"
                              value={a?.amount ?? bal}
                              disabled={!a?.checked || isHeld}
                              onChange={e =>
                                setAllocAmount(String(b.id), parseFloat(e.target.value) || 0)
                              }
                              className="app-input app-input-mono !w-24 !px-2 text-right !text-2xs disabled:opacity-50"
                              aria-label={`Amount for bill ${b.billNumber}`}
                            />
                          </div>
                          <div className="mt-1 flex items-center justify-between text-[10.5px]">
                            <span
                              className={
                                isHeld
                                  ? 'font-semibold text-amber-700 dark:text-amber-400'
                                  : 'text-slate-400'
                              }
                            >
                              {isHeld ? 'On payment hold' : `Due ${b.dueDate}`}
                            </span>
                            {!isHeld && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!a?.checked) toggleBill(b);
                                  setAllocAmount(String(b.id), bal);
                                }}
                                className="font-semibold text-brand-600 hover:underline dark:text-brand-400"
                              >
                                Pay full balance
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="space-y-1.5 border-t border-slate-200 pt-2 dark:border-white/[0.08]">
                  <div className="flex justify-between gap-2 text-2xs">
                    <span className="text-slate-500 dark:text-slate-400">Method</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {paymentMethod}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 text-2xs">
                    <span className="text-slate-500 dark:text-slate-400">Pay from</span>
                    <span className="truncate font-mono text-slate-700 dark:text-slate-200">
                      {selectedAccount
                        ? `${selectedAccount.code} · ${selectedAccount.name}`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Amount to pay</span>
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                      {formatCurrency(amountPaid, displayCurrency)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 font-semibold">
                    <span className="text-slate-600 dark:text-slate-300">
                      Allocated ({checkedCount})
                    </span>
                    <span className="font-mono tabular-nums text-brand-600 dark:text-brand-400">
                      {formatCurrency(totalAllocated, displayCurrency)}
                    </span>
                  </div>
                  {whtAmount > 0 && (
                    <div className="flex justify-between gap-2 text-2xs">
                      <span className="text-slate-500 dark:text-slate-400">Net cash disbursed</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                        {formatCurrency(netDisbursed, displayCurrency)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2 text-2xs">
                    <span className="text-slate-500 dark:text-slate-400">Unallocated</span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        unappliedDiff > 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {formatCurrency(unappliedDiff, displayCurrency)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="px-5 pb-2">
            <InlineAlert tone="error" onDismiss={() => setError(null)}>
              {error}
            </InlineAlert>
          </div>
        )}

        <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {checkedCount > 0
              ? `${formatCurrency(totalAllocated, displayCurrency)} · ${checkedCount} bill${checkedCount === 1 ? '' : 's'} selected · ${paymentMethod}`
              : 'Select a supplier and at least one open bill'}
          </span>
          <div className="flex w-full min-[600px]:w-auto items-center gap-2.5">
            <button
              type="button"
              onClick={close}
              className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="pay-bills-form"
              disabled={!canSubmit || submitting}
              className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
            >
              <Save className="h-3.5 w-3.5" />
              {submitting ? 'Disbursing…' : 'Record bill payment'}
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};

export default PayBillsModal;