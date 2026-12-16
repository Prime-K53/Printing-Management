import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { commercialApi, ApiInvoice, ApiCustomer } from '../../services/commercialApi';
import { emitAccountingUpdated } from '../../services/accountingApi';
import { CheckCircle2, Save, X, Banknote } from 'lucide-react';
import { ModalHeader, ModalShell, InlineAlert } from '../common/ui';
import { CustomerBranchSelect, useCustomerBranches, withBranchNote } from '../common/CustomerBranchSelect';
import {
  FinancialAccountSelector,
  formatFinancialAccountOptionLabel,
  useFinancialAccounts,
  type FinancialCategoryKey,
} from '../common/FinancialAccountSelector';

function deriveLegacyPaymentMethod(
  category?: FinancialCategoryKey | null
): 'Cash' | 'Mobile Money' | 'Credit Card' | 'Bank Transfer' {
  if (category === 'cash' || category === 'undeposited') return 'Cash';
  if (category === 'mobile_money') return 'Mobile Money';
  if (category === 'credit_card') return 'Credit Card';
  return 'Bank Transfer';
}

export const ReceivePaymentModal: React.FC = () => {
  const { isReceivePaymentOpen, setIsReceivePaymentOpen, companyProfile, triggerShortcutNotice, showTransactionSuccess, printingContracts } = useAccounting();
  const baseCurrency = companyProfile.currency || 'K';
  const {
    accounts: financialAccounts,
    loading: financialAccountsLoading,
    error: financialAccountsError,
    reload: reloadFinancialAccounts,
  } = useFinancialAccounts(undefined, { includeUndepositedFallback: true });

  const [customers, setCustomers] = useState<ApiCustomer[]>([]);
  const [invoices, setInvoices] = useState<ApiInvoice[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const {
    branches: customerBranches,
    branchId: selectedBranchId,
    setBranchId: setSelectedBranchId,
    selectedBranch,
    loading: branchesLoading,
  } = useCustomerBranches(isReceivePaymentOpen ? selectedCustomerId : '');
  const [mode, setMode] = useState<'invoices' | 'wallet'>('invoices');
  const [wallets, setWallets] = useState<any[]>([]);
  const [walletAmount, setWalletAmount] = useState<number>(0);
  const [walletTxns, setWalletTxns] = useState<any[]>([]);
  const [walletRecon, setWalletRecon] = useState<any[]>([]);
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletAction, setWalletAction] = useState<'refund' | 'apply_invoice' | 'allocate_contract' | null>(null);
  const [walletActionAmount, setWalletActionAmount] = useState<string>('');
  const [walletActionTargetId, setWalletActionTargetId] = useState<string>('');
  const [refundAccountId, setRefundAccountId] = useState<string>('');
  const [walletActionError, setWalletActionError] = useState<string | null>(null);
  const [allocations, setAllocations] = useState<Record<string, { checked: boolean; amount: number }>>({});
  const [amountPaid, setAmountPaid] = useState<number>(0);
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [referenceNumber, setReferenceNumber] = useState('');
  const [depositToAccountId, setDepositToAccountId] = useState<string>('');
  const [memo, setMemo] = useState('');
  const [targetBranchId, setTargetBranchId] = useState<string>('');
  const [crossBranchConfirmed, setCrossBranchConfirmed] = useState(false);
  const idemRef = useRef('');

  useEffect(() => {
    if (!isReceivePaymentOpen) return;
    idemRef.current = `custpay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setLoading(true);
    setError(null);
    setSelectedCustomerId('');
    setMode('invoices');
    setWalletAmount(0);
    setWalletAction(null);
    setWalletActionError(null);
    setDepositToAccountId('');
    setRefundAccountId('');
    setReferenceNumber('');
    setMemo('');
    setTargetBranchId('');
    setCrossBranchConfirmed(false);
    setAmountPaid(0);
    setAllocations({});
    reloadFinancialAccounts();
    Promise.all([
      commercialApi.listCustomers().catch(() => [] as ApiCustomer[]),
      commercialApi.listInvoices().catch(() => [] as ApiInvoice[]),
      commercialApi.listWallets().catch(() => [] as any[]),
    ]).then(([custs, invs, wals]) => {
      setCustomers(custs);
      setInvoices(invs.filter(i => i.status !== 'voided' && !i.isSalesReceipt && (i.balanceDue || 0) > 0));
      setWallets(wals || []);
      setLoading(false);
    }).catch(err => { setError(err?.message || 'Failed to load data'); setLoading(false); });
  }, [isReceivePaymentOpen, reloadFinancialAccounts]);

  useEffect(() => {
    setTargetBranchId(selectedBranchId);
    setCrossBranchConfirmed(false);
  }, [selectedBranchId, selectedCustomerId]);

  const openInvoices = invoices;
  const customerInvoices = useMemo(
    () => openInvoices.filter(i => String(i.customerId) === selectedCustomerId),
    [openInvoices, selectedCustomerId]
  );
  const customerContracts = useMemo(
    () =>
      (printingContracts || []).filter(
        c =>
          String(c.schoolCustomerId) === selectedCustomerId &&
          !['cancelled', 'voided', 'completed'].includes(String(c.status || '').toLowerCase())
      ),
    [printingContracts, selectedCustomerId]
  );
  const selectedCustomer = customers.find(c => String(c.id) === selectedCustomerId) || null;

  // Display currency: the selected customer's invoices share a currency in the
  // common case; fall back to base.
  const displayCurrency = customerInvoices[0]?.currencyCode || baseCurrency;
  const displaySymbol = getCurrencySymbol(displayCurrency);

  const invoiceBalance = (inv: ApiInvoice) =>
    inv.currencyCode && inv.currencyCode !== baseCurrency
      ? Number(inv.foreignBalanceDue ?? inv.balanceDue ?? 0)
      : Number(inv.balanceDue || 0);

  const totalAllocated = Object.values(allocations).reduce(
    (s, a) => s + (a.checked ? Number(a.amount) || 0 : 0),
    0
  );
  const checkedCount = Object.values(allocations).filter(a => a.checked).length;

  const handleCustomerChange = (id: string) => {
    setSelectedCustomerId(id);
    // Auto-allocate: tick all of this customer's open invoices at full balance.
    const next: Record<string, { checked: boolean; amount: number }> = {};
    let total = 0;
    if (id) {
      for (const inv of openInvoices.filter(i => String(i.customerId) === id)) {
        const bal = invoiceBalance(inv);
        next[String(inv.id)] = { checked: true, amount: bal };
        total += bal;
      }
    }
    setAllocations(next);
    setAmountPaid(Number(total.toFixed(2)));
  };

  const toggleInvoice = (inv: ApiInvoice) => {
    const key = String(inv.id);
    setAllocations(prev => {
      const cur = prev[key];
      if (cur?.checked) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: { checked: true, amount: invoiceBalance(inv) } };
    });
  };

  const setAllocAmount = (invId: string | number, amount: number) =>
    setAllocations(prev => ({ ...prev, [String(invId)]: { checked: true, amount } }));

  const selectAll = () => {
    const next: Record<string, { checked: boolean; amount: number }> = {};
    let total = 0;
    for (const inv of customerInvoices) {
      const bal = invoiceBalance(inv);
      next[String(inv.id)] = { checked: true, amount: bal };
      total += bal;
    }
    setAllocations(next);
    setAmountPaid(Number(total.toFixed(2)));
  };
  const clearAll = () => { setAllocations({}); setAmountPaid(0); };

  const autoAllocate = () => {
    let remaining = Math.max(0, Number(amountPaid) || 0);
    const next: Record<string, { checked: boolean; amount: number }> = {};
    for (const inv of customerInvoices) {
      if (remaining <= 0) break;
      const bal = invoiceBalance(inv);
      const applied = Math.min(bal, remaining);
      if (applied > 0) {
        next[String(inv.id)] = { checked: true, amount: Number(applied.toFixed(2)) };
        remaining = Number((remaining - applied).toFixed(2));
      }
    }
    setAllocations(next);
  };
  const customerWallet = wallets.find(w => String(w.customer_id ?? w.customerId) === selectedCustomerId) || null;
  const walletId = customerWallet ? Number(customerWallet.id) : null;

  useEffect(() => {
    if (mode !== 'wallet' || !walletId) {
      setWalletTxns([]);
      setWalletRecon([]);
      return;
    }
    let cancelled = false;
    commercialApi.getWalletTransactions(walletId).then(d => { if (!cancelled) setWalletTxns(d.transactions || []); }).catch(() => {});
    commercialApi.getWalletReconciliation(walletId).then(items => { if (!cancelled) setWalletRecon(items || []); }).catch(() => {});
    return () => { cancelled = true; };
  }, [mode, walletId]);

  const selectedFinancialAccount = useMemo(
    () => financialAccounts.find(a => a.id === depositToAccountId) || null,
    [financialAccounts, depositToAccountId]
  );

  const effectivePaymentAmount =
    mode === 'invoices'
      ? Number(Math.max(totalAllocated, Number(amountPaid) || 0).toFixed(2))
      : walletAmount;
  const toWallet = Math.max(0, Number((effectivePaymentAmount - totalAllocated).toFixed(2)));

  const crossBranchInfo = useMemo(() => {
    const hasBranches = customerBranches.length > 0;
    const payerBranchId = selectedBranch ? selectedBranch.id : null;
    const payerLabel = selectedBranch ? selectedBranch.branchName : 'Head Office';
    const unappliedTargetBranchId = targetBranchId ? Number(targetBranchId) : null;
    const checkedInvoices = customerInvoices.filter(inv => allocations[String(inv.id)]?.checked);

    const groups = new Map<string, { branchId: number | null; label: string; amount: number; count: number }>();
    for (const inv of checkedInvoices) {
      const bId = inv.branchId ?? null;
      const key = bId !== null ? String(bId) : 'HEAD_OFFICE';
      const label =
        bId !== null
          ? inv.branchName || customerBranches.find(b => b.id === bId)?.branchName || `Branch #${bId}`
          : 'Head Office';
      const cur = groups.get(key) || { branchId: bId, label, amount: 0, count: 0 };
      cur.amount = Number((cur.amount + (Number(allocations[String(inv.id)]?.amount) || 0)).toFixed(2));
      cur.count += 1;
      groups.set(key, cur);
    }

    if (mode === 'invoices' && toWallet > 0) {
      const key = unappliedTargetBranchId !== null ? String(unappliedTargetBranchId) : 'HEAD_OFFICE';
      const label =
        unappliedTargetBranchId !== null
          ? customerBranches.find(b => b.id === unappliedTargetBranchId)?.branchName || `Branch #${unappliedTargetBranchId}`
          : 'Head Office';
      const cur = groups.get(key) || { branchId: unappliedTargetBranchId, label, amount: 0, count: 0 };
      cur.amount = Number((cur.amount + toWallet).toFixed(2));
      groups.set(key, cur);
    }

    const targets = Array.from(groups.values());
    const hasCrossBranchAlloc = checkedInvoices.some(inv => (inv.branchId ?? null) !== payerBranchId);
    const hasCrossBranchUnapplied = mode === 'invoices' && toWallet > 0 && unappliedTargetBranchId !== payerBranchId;
    const isSplit = targets.length > 1;
    const needsConfirmation = hasBranches && (hasCrossBranchAlloc || hasCrossBranchUnapplied || isSplit);

    return {
      hasBranches,
      payerBranchId,
      payerLabel,
      unappliedTargetBranchId,
      targets,
      hasCrossBranchAlloc,
      hasCrossBranchUnapplied,
      isSplit,
      needsConfirmation,
    };
  }, [customerBranches, selectedBranch, targetBranchId, customerInvoices, allocations, mode, toWallet]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!depositToAccountId) {
      setError('Select a Payment Method.');
      return;
    }
    const derivedMethod = deriveLegacyPaymentMethod(selectedFinancialAccount?.category);
    const paymentMethodLabel = selectedFinancialAccount
      ? formatFinancialAccountOptionLabel(selectedFinancialAccount)
      : derivedMethod;

    if (mode === 'wallet') {
      if (!selectedCustomerId || !walletId || walletAmount <= 0) return;
      setSubmitting(true);
      setError(null);
      try {
        await commercialApi.depositToWallet(walletId, {
          customerId: Number(selectedCustomerId),
          ...(selectedBranch ? { branchId: selectedBranch.id, branchName: selectedBranch.branchName } : {}),
          amount: String(walletAmount),
          bankAccountId: Number(depositToAccountId),
          currencyCode: baseCurrency,
          txnDate: date,
          referenceNumber: referenceNumber || undefined,
          memo: withBranchNote(memo, selectedBranch),
          idempotencyKey: idemRef.current,
        } as any);
        const amtStr = formatCurrency(walletAmount, baseCurrency);
        triggerShortcutNotice?.(`Added ${amtStr} to customer wallet`);
        showTransactionSuccess?.({
          title: 'Wallet Deposit Recorded Successfully',
          subtitle: 'Customer prepaid balance and General Ledger updated.',
          documentType: 'Wallet Deposit',
          documentNumber: referenceNumber || `WAL-${walletId}`,
          amountLabel: amtStr,
          statusLabel: 'Posted',
          details: [
            { label: 'Customer', value: selectedCustomer?.companyName || '—', emphasis: true },
            ...(selectedBranch ? [{ label: 'Branch', value: selectedBranch.branchName }] : []),
            { label: 'Payment Method', value: paymentMethodLabel },
            { label: 'Date', value: date, mono: true },
            ...(referenceNumber ? [{ label: 'Reference', value: referenceNumber, mono: true }] : []),
            ...(memo ? [{ label: 'Memo', value: memo }] : []),
          ],
        });
        setIsReceivePaymentOpen(false);
      } catch (err: any) {
        setError(err?.message || 'Wallet deposit failed');
      } finally {
        setSubmitting(false);
      }
      return;
    }
    if (!selectedCustomerId || totalAllocated <= 0 || checkedCount === 0) return;
    if (crossBranchInfo.needsConfirmation && !crossBranchConfirmed) {
      setError('Please confirm which billing account(s) this payment should settle.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const lines = customerInvoices
        .filter(inv => allocations[String(inv.id)]?.checked)
        .map(inv => ({ invoiceId: inv.id, amount: String(allocations[String(inv.id)].amount) }));
      const pmt = await commercialApi.recordPayment({
        customerId: Number(selectedCustomerId),
        ...(crossBranchInfo.hasBranches
          ? {
              payerBranchId: crossBranchInfo.payerBranchId,
              branchId: crossBranchInfo.payerBranchId,
              targetBranchId: toWallet > 0 ? crossBranchInfo.unappliedTargetBranchId : undefined,
              confirmCrossBranchAllocation: crossBranchInfo.needsConfirmation ? crossBranchConfirmed : false,
            }
          : {}),
        paymentDate: date,
        paymentMethod: derivedMethod,
        depositToAccountId: Number(depositToAccountId),
        referenceNumber: referenceNumber || undefined,
        currencyCode: displayCurrency,
        exchangeRate: customerInvoices[0]?.exchangeRate || 1,
        amount: String(effectivePaymentAmount),
        memo: memo.trim() || undefined,
        idempotencyKey: idemRef.current,
        allocations: lines,
      } as any, idemRef.current);
      if ((pmt as any)?.approvalRequired) {
        setError((pmt as any).message || 'This payment requires approval before it is posted.');
        return;
      }
      const pmtAmt = formatCurrency(effectivePaymentAmount, displayCurrency);
      const settledSummary = crossBranchInfo.targets.map(t => `${t.label} (${formatCurrency(t.amount, displayCurrency)})`).join(', ');
      triggerShortcutNotice?.(`Recorded payment ${pmt.paymentNumber} & updated General Ledger`);
      showTransactionSuccess?.({
        title: 'Payment Receipt Recorded Successfully',
        subtitle: 'Applied to selected invoices and posted to the General Ledger.',
        documentType: 'Payment Receipt',
        documentNumber: pmt.paymentNumber,
        amountLabel: pmtAmt,
        statusLabel: 'Received',
        details: [
          { label: 'Customer', value: selectedCustomer?.companyName || '—', emphasis: true },
          ...(crossBranchInfo.hasBranches
            ? [
                { label: 'Paying Account', value: crossBranchInfo.payerLabel },
                ...(settledSummary ? [{ label: 'Settled Account(s)', value: settledSummary }] : []),
              ]
            : []),
          { label: 'Payment Date', value: date, mono: true },
          { label: 'Payment Method', value: paymentMethodLabel },
          { label: 'Invoices Covered', value: `${lines.length} invoice${lines.length === 1 ? '' : 's'}` },
          ...(referenceNumber ? [{ label: 'Reference', value: referenceNumber, mono: true }] : []),
        ],
        sendPayload: {
          documentType: 'Payment Receipt',
          documentNumber: pmt.paymentNumber,
          documentKind: 'payment_receipt',
          documentId: pmt.id,
          customerId: Number(selectedCustomerId),
          sourceModule: 'receive_payment_modal',
          recipientName: selectedCustomer?.companyName,
          recipientEmail: selectedCustomer?.email || undefined,
          recipientPhone: selectedCustomer?.phone || undefined,
          amountLabel: pmtAmt,
          statusLabel: 'Received',
          dateLabel: date,
        },
      });
      setIsReceivePaymentOpen(false);
    } catch (err: any) {
      setError(err?.message || 'Payment failed');
    } finally {
      setSubmitting(false);
    }
  };

  const close = () => setIsReceivePaymentOpen(false);
  const canSubmit = mode === 'wallet'
    ? !!selectedCustomerId && !!walletId && walletAmount > 0 && !!depositToAccountId
    : !!selectedCustomerId &&
      totalAllocated > 0 &&
      checkedCount > 0 &&
      !!depositToAccountId &&
      (!crossBranchInfo.needsConfirmation || crossBranchConfirmed);

  return (
    <ModalShell open={isReceivePaymentOpen} onClose={close} size="3xl" titleId="payment-modal-title" className="min-[600px]:!max-w-[920px]">
      <ModalHeader
        title="Receive Customer Payment"
        subtitle="Choose a customer, then tick the invoices this payment covers"
        icon={<Banknote className="h-4 w-4" />}
        onClose={close}
        titleId="payment-modal-title"
      />

      <form id="payment-form" onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-caption text-slate-500">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" /></svg>
            Loading payment data...
          </div>
        ) : !loading && mode === 'invoices' && openInvoices.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-14 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400"><CheckCircle2 className="h-5 w-5" /></div>
            <div className="text-body font-semibold text-slate-800 dark:text-slate-100">No open invoices</div>
            <p className="mt-1 max-w-sm text-caption text-slate-500 dark:text-slate-400">All customer invoices are paid or voided. Create a new invoice first.</p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5">
          <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_320px]">
            <div className="space-y-3">
              <div>
                <label className="app-label">Receipt mode</label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMode('invoices')}
                    className={`rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors ${
                      mode === 'invoices'
                        ? 'bg-brand-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                    }`}
                  >
                    Apply to invoices
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('wallet')}
                    className={`rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors ${
                      mode === 'wallet'
                        ? 'bg-brand-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                    }`}
                  >
                    Add to wallet
                  </button>
                </div>
              </div>

              <div>
                <label className="app-label">Customer <span className="text-rose-600">*</span></label>
                <select value={selectedCustomerId} onChange={e => handleCustomerChange(e.target.value)} className="app-input" required>
                  <option value="">-- Select a customer --</option>
                  {customers.map(c => <option key={c.id} value={c.id}>{c.companyName || c.name} ({openInvoices.filter(i => String(i.customerId) === String(c.id)).length} open)</option>)}
                </select>
              </div>

              <CustomerBranchSelect
                id="payment-customer-branch"
                label={customerBranches.length > 0 ? 'Paying Billing Account (Payer)' : 'Branch / Sub-branch'}
                branches={customerBranches}
                value={selectedBranchId}
                onChange={setSelectedBranchId}
                loading={branchesLoading}
              />

              {mode === 'wallet' ? (
                <div>
                  <label className="app-label">Amount to add ({baseCurrency}) <span className="text-rose-600">*</span></label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-caption font-semibold text-brand-600">{getCurrencySymbol(baseCurrency)}</span>
                    <input type="number" min="0.01" step="0.01" value={walletAmount} onChange={e => setWalletAmount(parseFloat(e.target.value) || 0)} className="app-input app-input-mono pl-8 text-right font-semibold" required />
                  </div>
                  <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">{walletId ? 'Credits the customer wallet.' : 'No wallet for this customer.'}</p>
                </div>
              ) : (
                <div>
                  <label className="app-label">Amount paid <span className="text-rose-600">*</span></label>
                  <div className="flex flex-col min-[420px]:flex-row gap-2">
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-caption font-semibold text-brand-600">{displaySymbol}</span>
                      <input type="number" min="0" step="0.01" value={amountPaid || ''} onChange={e => setAmountPaid(parseFloat(e.target.value) || 0)} placeholder="0.00" className="app-input app-input-mono pl-8 text-right font-semibold" />
                    </div>
                    <button type="button" onClick={autoAllocate} className="btn btn-secondary shrink-0 text-caption">Auto-allocate</button>
                  </div>
                  {amountPaid > 0 && totalAllocated !== amountPaid && (
                    <p className="mt-1 text-2xs text-amber-700 dark:text-amber-400">
                      {totalAllocated < amountPaid
                        ? `Unallocated ${formatCurrency(toWallet, displayCurrency)} will remain unapplied.`
                        : 'Allocated exceeds amount paid.'}
                    </p>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="app-label">Payment date <span className="text-rose-600">*</span></label>
                  <input type="date" value={date} onChange={e => setDate(e.target.value)} className="app-input" required />
                </div>
                <div>
                  <label htmlFor="receive-payment-method" className="app-label">
                    Payment Method <span className="text-rose-600">*</span>
                  </label>
                  <FinancialAccountSelector
                    id="receive-payment-method"
                    ariaLabel="Payment Method"
                    value={depositToAccountId}
                    onChange={setDepositToAccountId}
                    accounts={financialAccounts}
                    loading={financialAccountsLoading}
                    error={financialAccountsError}
                    onRetry={reloadFinancialAccounts}
                    includeUndeposited
                    filterCurrencyCode={mode === 'wallet' ? baseCurrency : displayCurrency}
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="app-label">Reference</label>
                  <input type="text" value={referenceNumber} onChange={e => setReferenceNumber(e.target.value)} placeholder="e.g. CHK-9921" className="app-input" />
                </div>
                <div>
                  <label className="app-label">Memo</label>
                  <input type="text" value={memo} onChange={e => setMemo(e.target.value)} placeholder="Optional note for this receipt" className="app-input" />
                </div>
              </div>

              {mode === 'invoices' && crossBranchInfo.hasBranches && toWallet > 0 && (
                <div>
                  <label htmlFor="unapplied-target-branch" className="app-label">
                    Unapplied excess billing account ({formatCurrency(toWallet, displayCurrency)})
                  </label>
                  <select
                    id="unapplied-target-branch"
                    value={targetBranchId}
                    onChange={e => {
                      setTargetBranchId(e.target.value);
                      setCrossBranchConfirmed(false);
                    }}
                    className="app-input"
                  >
                    <option value="">Head Office (Main Account)</option>
                    {customerBranches.map(b => (
                      <option key={b.id} value={String(b.id)}>
                        {b.branchName}{b.branchCode ? ` (${b.branchCode})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {mode === 'invoices' && crossBranchInfo.needsConfirmation && (
                <div className="rounded-lg border border-amber-300 bg-amber-50/90 p-3 space-y-2 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
                  <div className="font-semibold">
                    Confirm receiving billing account{crossBranchInfo.targets.length > 1 ? 's' : ''}
                  </div>
                  <p className="text-2xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                    Payment is made by <strong>{crossBranchInfo.payerLabel}</strong>, and will settle:
                  </p>
                  <ul className="space-y-1 text-2xs font-mono">
                    {crossBranchInfo.targets.map(t => (
                      <li key={t.label} className="flex items-center justify-between rounded bg-white/70 px-2 py-1 dark:bg-black/20">
                        <span className="font-sans font-semibold">{t.label}</span>
                        <span>{formatCurrency(t.amount, displayCurrency)}</span>
                      </li>
                    ))}
                  </ul>
                  <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={crossBranchConfirmed}
                      onChange={e => {
                        setCrossBranchConfirmed(e.target.checked);
                        setError(null);
                      }}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-600"
                    />
                    <span className="text-2xs font-semibold">
                      I confirm {crossBranchInfo.payerLabel} is paying to settle the billing account(s) listed above.
                    </span>
                  </label>
                </div>
              )}

            </div>

            <div className="modal-paper space-y-2.5 p-3.5 text-caption min-[900px]:sticky min-[900px]:top-0 min-[900px]:self-start">
              <div className="modal-section-title">
                <span>{mode === 'wallet' ? 'Customer wallet preview' : 'Allocation & receipt preview'}</span>
              </div>
              {mode === 'wallet' ? (
                <>
                  <div>
                    {!selectedCustomerId ? (
                      <p className="text-sm leading-relaxed text-slate-500 dark:text-slate-400">Select a customer to add funds.</p>
                    ) : !walletId ? (
                      <p className="text-sm leading-relaxed text-amber-700 dark:text-amber-300">This customer has no wallet yet. Create one first (e.g. via a printing contract or wallet setup), then deposit here.</p>
                    ) : (
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between"><span className="text-slate-500 dark:text-slate-400">Wallet</span><span className="font-semibold text-slate-900 dark:text-slate-100">{customerWallet?.wallet_number || `#${walletId}`}</span></div>
                        <div className="flex justify-between"><span className="text-slate-500 dark:text-slate-400">Current balance</span><span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{formatCurrency(Number(customerWallet?.balance ?? 0), baseCurrency)}</span></div>
                        <div className="flex justify-between border-t border-slate-200 pt-2 dark:border-white/10"><span className="text-slate-500 dark:text-slate-400">Deposit</span><span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">{formatCurrency(walletAmount, baseCurrency)}</span></div>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            disabled={walletBusy}
                            onClick={async () => {
                              if (!walletId) return;
                              setWalletBusy(true);
                              try {
                                await commercialApi.setWalletStatus(walletId, customerWallet?.status === 'frozen' ? 'active' : 'frozen');
                                triggerShortcutNotice?.('Wallet status updated');
                                setWallets(await commercialApi.listWallets());
                              } catch (e: any) {
                                triggerShortcutNotice?.(e?.message || 'Failed to update wallet', 'error');
                              } finally {
                                setWalletBusy(false);
                              }
                            }}
                            className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
                          >
                            {customerWallet?.status === 'frozen' ? 'Reactivate wallet' : 'Freeze wallet'}
                          </button>
                          <button
                            type="button"
                            disabled={walletBusy}
                            onClick={() => {
                              setWalletActionError(null);
                              if (walletAction === 'refund') {
                                setWalletAction(null);
                                return;
                              }
                              setWalletAction('refund');
                              setWalletActionTargetId('');
                              setRefundAccountId(depositToAccountId || '');
                              setWalletActionAmount(String(Number(customerWallet?.balance ?? 0) || ''));
                            }}
                            className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                              walletAction === 'refund'
                                ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                                : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5'
                            }`}
                          >
                            Refund to account
                          </button>
                          <button
                            type="button"
                            disabled={walletBusy}
                            onClick={() => {
                              setWalletActionError(null);
                              if (walletAction === 'apply_invoice') {
                                setWalletAction(null);
                                return;
                              }
                              const firstInv = customerInvoices[0];
                              const bal = Number(customerWallet?.balance ?? 0);
                              setWalletAction('apply_invoice');
                              setWalletActionTargetId(firstInv ? String(firstInv.id) : '');
                              setWalletActionAmount(
                                firstInv
                                  ? String(Math.min(bal, invoiceBalance(firstInv)) || '')
                                  : String(bal || '')
                              );
                            }}
                            className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                              walletAction === 'apply_invoice'
                                ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                                : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5'
                            }`}
                          >
                            Apply to invoice
                          </button>
                          <button
                            type="button"
                            disabled={walletBusy}
                            onClick={() => {
                              setWalletActionError(null);
                              if (walletAction === 'allocate_contract') {
                                setWalletAction(null);
                                return;
                              }
                              const firstCtr = customerContracts[0];
                              setWalletAction('allocate_contract');
                              setWalletActionTargetId(firstCtr ? String(firstCtr.backendId ?? firstCtr.id) : '');
                              setWalletActionAmount(String(Number(customerWallet?.balance ?? 0) || ''));
                            }}
                            className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                              walletAction === 'allocate_contract'
                                ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                                : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5'
                            }`}
                          >
                            Allocate to contract
                          </button>
                        </div>

                        {walletAction && (
                          <div className="space-y-2.5 rounded-lg border border-blue-200 bg-blue-50/50 p-3 text-xs dark:border-blue-500/30 dark:bg-blue-950/20">
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-slate-900 dark:text-white">
                                {walletAction === 'refund'
                                  ? 'Refund Wallet Balance to Bank'
                                  : walletAction === 'apply_invoice'
                                    ? 'Apply Wallet Credit to Invoice'
                                    : 'Allocate Wallet Credit to Contract'}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setWalletAction(null);
                                  setWalletActionError(null);
                                }}
                                aria-label="Close wallet action"
                                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>

                            {walletActionError && <InlineAlert tone="error">{walletActionError}</InlineAlert>}

                            {walletAction === 'apply_invoice' && (
                              <div>
                                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                  Open Invoice
                                </label>
                                {customerInvoices.length === 0 ? (
                                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                    This customer has no open invoices with a balance due.
                                  </p>
                                ) : (
                                  <select
                                    value={walletActionTargetId}
                                    onChange={e => {
                                      const nextId = e.target.value;
                                      setWalletActionTargetId(nextId);
                                      const inv = customerInvoices.find(i => String(i.id) === nextId);
                                      if (inv) {
                                        const bal = Number(customerWallet?.balance ?? 0);
                                        setWalletActionAmount(String(Math.min(bal, invoiceBalance(inv)) || ''));
                                      }
                                    }}
                                    className="app-input text-xs"
                                  >
                                    <option value="">Select invoice…</option>
                                    {customerInvoices.map(inv => (
                                      <option key={inv.id} value={inv.id}>
                                        {inv.invoiceNumber} — Balance {formatCurrency(invoiceBalance(inv), inv.currencyCode || baseCurrency)}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            )}

                            {walletAction === 'allocate_contract' && (
                              <div>
                                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                  Printing Contract
                                </label>
                                {customerContracts.length > 0 ? (
                                  <select
                                    value={walletActionTargetId}
                                    onChange={e => setWalletActionTargetId(e.target.value)}
                                    className="app-input text-xs"
                                  >
                                    <option value="">Select contract…</option>
                                    {customerContracts.map(c => (
                                      <option key={c.id} value={String(c.backendId ?? c.id)}>
                                        {c.contractNumber || `Contract #${c.backendId ?? c.id}`} — {c.title || c.status}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                    No active printing contracts found for this customer.
                                  </p>
                                )}
                              </div>
                            )}

                            {walletAction === 'refund' && (
                              <div>
                                <label
                                  htmlFor="wallet-refund-payment-method"
                                  className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300"
                                >
                                  Payment Method <span className="text-rose-600">*</span>
                                </label>
                                <FinancialAccountSelector
                                  id="wallet-refund-payment-method"
                                  ariaLabel="Refund Payment Method"
                                  value={refundAccountId}
                                  onChange={setRefundAccountId}
                                  accounts={financialAccounts}
                                  loading={financialAccountsLoading}
                                  error={financialAccountsError}
                                  onRetry={reloadFinancialAccounts}
                                  includeUndeposited
                                  filterCurrencyCode={baseCurrency}
                                  required
                                  className="app-input text-xs"
                                />
                              </div>
                            )}

                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                Amount ({baseCurrency})
                              </label>
                              <input
                                type="number"
                                min="0.01"
                                step="0.01"
                                max={Number(customerWallet?.balance ?? 0) > 0 ? Number(customerWallet?.balance) : undefined}
                                value={walletActionAmount}
                                onChange={e => setWalletActionAmount(e.target.value)}
                                className="app-input font-mono text-xs"
                                placeholder="0.00"
                              />
                            </div>

                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                disabled={walletBusy}
                                onClick={() => {
                                  setWalletAction(null);
                                  setWalletActionError(null);
                                }}
                                className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-white dark:border-white/10 dark:text-slate-300"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={
                                  walletBusy ||
                                  (walletAction === 'refund' && !refundAccountId) ||
                                  (walletAction === 'apply_invoice' && customerInvoices.length === 0) ||
                                  (walletAction === 'allocate_contract' && customerContracts.length === 0)
                                }
                                onClick={async () => {
                                  if (!walletId) return;
                                  const amt = Number(walletActionAmount);
                                  const available = Number(customerWallet?.balance ?? 0);
                                  if (!Number.isFinite(amt) || amt <= 0) {
                                    setWalletActionError('Enter a valid amount greater than zero.');
                                    return;
                                  }
                                  if (amt > available) {
                                    setWalletActionError(`Amount exceeds available wallet balance (${formatCurrency(available, baseCurrency)}).`);
                                    return;
                                  }
                                  setWalletActionError(null);
                                  setWalletBusy(true);
                                  try {
                                    if (walletAction === 'refund') {
                                      if (!refundAccountId) {
                                        setWalletActionError('Select a Payment Method first.');
                                        return;
                                      }
                                      await commercialApi.refundWallet(walletId, {
                                        customerId: Number(selectedCustomerId),
                                        amount: String(amt),
                                        bankAccountId: Number(refundAccountId),
                                        idempotencyKey: `wallet-refund-${walletId}-${Date.now()}`,
                                      });
                                      emitAccountingUpdated();
                                      triggerShortcutNotice?.(`Refunded ${formatCurrency(amt, baseCurrency)} from selected financial account`);
                                    } else if (walletAction === 'apply_invoice') {
                                      const invId = Number(walletActionTargetId);
                                      if (!Number.isInteger(invId) || invId <= 0) {
                                        setWalletActionError('Select an open invoice.');
                                        return;
                                      }
                                      await commercialApi.applyWalletToInvoice(walletId, {
                                        customerId: Number(selectedCustomerId),
                                        invoiceId: invId,
                                        amount: String(amt),
                                        idempotencyKey: `wallet-inv-${walletId}-${Date.now()}`,
                                      });
                                      triggerShortcutNotice?.(`Applied ${formatCurrency(amt, baseCurrency)} from wallet to invoice`);
                                      const refreshedInvs = await commercialApi.listInvoices().catch(() => null);
                                      if (refreshedInvs) {
                                        setInvoices(refreshedInvs.filter(i => i.status !== 'voided' && !i.isSalesReceipt && (i.balanceDue || 0) > 0));
                                      }
                                    } else if (walletAction === 'allocate_contract') {
                                      const cid = Number(walletActionTargetId);
                                      if (!Number.isInteger(cid) || cid <= 0) {
                                        setWalletActionError('Select a printing contract.');
                                        return;
                                      }
                                      await commercialApi.allocateWalletToContract(walletId, {
                                        customerId: Number(selectedCustomerId),
                                        contractId: cid,
                                        amount: String(amt),
                                        idempotencyKey: `wallet-ctr-${walletId}-${Date.now()}`,
                                      });
                                      triggerShortcutNotice?.(`Allocated ${formatCurrency(amt, baseCurrency)} from wallet to contract`);
                                    }
                                    setWallets(await commercialApi.listWallets());
                                    setWalletAction(null);
                                  } catch (e: any) {
                                    setWalletActionError(e?.message || 'Wallet operation failed');
                                  } finally {
                                    setWalletBusy(false);
                                  }
                                }}
                                className="rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                              >
                                {walletBusy ? 'Processing…' : 'Confirm'}
                              </button>
                            </div>
                          </div>
                        )}
                        {walletRecon.length > 0 && (
                          <div className="rounded-md bg-slate-50 p-2 text-[11px] dark:bg-white/5">
                            <div className="font-semibold text-slate-600 dark:text-slate-300">Reconciliation</div>
                            {walletRecon.slice(0, 3).map((r: any, i: number) => (
                              <div key={i} className="flex justify-between text-slate-500 dark:text-slate-400">
                                <span>{r.type || r.label || 'Item'}</span>
                                <span className="font-mono">{formatCurrency(Number(r.amount ?? r.balance ?? 0), baseCurrency)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {walletTxns.length > 0 && (
                          <div>
                            <div className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">Recent activity</div>
                            {walletTxns.slice(0, 5).map((t: any, i: number) => (
                              <div key={i} className="flex justify-between border-b border-slate-100 py-1 text-[11px] last:border-0 dark:border-white/5">
                                <span className="text-slate-500 dark:text-slate-400">{String(t.txn_date || t.created_at || '').slice(0, 10)} · {t.txn_type || t.type}</span>
                                <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{formatCurrency(Number(t.amount ?? 0), baseCurrency)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-2xs font-semibold text-slate-600 dark:text-slate-300">
                      Open invoices ({customerInvoices.length})
                    </span>
                    {customerInvoices.length > 0 && (
                      <div className="flex gap-2 text-2xs font-semibold">
                        <button type="button" onClick={selectAll} className="text-brand-600 hover:underline dark:text-brand-400">Select all</button>
                        <button type="button" onClick={clearAll} className="text-slate-500 hover:underline">Clear</button>
                      </div>
                    )}
                  </div>

                  {!selectedCustomerId ? (
                    <div className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-2xs text-slate-500 dark:border-white/15 dark:text-slate-400">Select a customer to see their open invoices.</div>
                  ) : customerInvoices.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-2xs text-slate-500 dark:border-white/15 dark:text-slate-400">This customer has no open invoices.</div>
                  ) : (
                    <div className="max-h-[260px] space-y-1.5 overflow-y-auto pr-0.5">
                      {customerInvoices.map(inv => {
                        const a = allocations[String(inv.id)];
                        const bal = invoiceBalance(inv);
                        const invBranchLabel =
                          inv.branchName || (customerBranches.length > 0 ? 'Head Office' : null);
                        const isDiffBranch =
                          customerBranches.length > 0 &&
                          (inv.branchId ?? null) !== crossBranchInfo.payerBranchId;
                        return (
                          <div key={inv.id} className={`rounded-lg border p-2 transition ${a?.checked ? 'border-brand-300 bg-white dark:border-brand-500/40 dark:bg-white/[0.04]' : 'border-slate-200/80 bg-white/60 dark:border-white/10 dark:bg-transparent'}`}>
                            <div className="flex items-center gap-2">
                              <input type="checkbox" checked={!!a?.checked} onChange={() => { setCrossBranchConfirmed(false); toggleInvoice(inv); }} className="h-3.5 w-3.5 shrink-0 accent-brand-600" aria-label={`Pay invoice ${inv.invoiceNumber}`} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate font-mono text-2xs font-semibold text-slate-900 dark:text-slate-100">{inv.invoiceNumber}</span>
                                  {invBranchLabel && (
                                    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${isDiffBranch ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300' : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'}`}>
                                      {invBranchLabel}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Bal {formatCurrency(bal, displayCurrency)}</div>
                              </div>
                              <input type="number" min="0.01" step="0.01" value={a?.amount ?? bal} disabled={!a?.checked} onChange={e => { setCrossBranchConfirmed(false); setAllocAmount(String(inv.id), parseFloat(e.target.value) || 0); }} className="app-input app-input-mono !w-24 !px-2 text-right !text-2xs disabled:opacity-50" aria-label={`Amount for invoice ${inv.invoiceNumber}`} />
                            </div>
                            <div className="mt-1 flex items-center justify-between text-[10.5px]">
                              <span className="text-slate-400">{inv.invoiceDate}</span>
                              <button type="button" onClick={() => { setCrossBranchConfirmed(false); if (!a?.checked) toggleInvoice(inv); setAllocAmount(String(inv.id), bal); }} className="font-semibold text-brand-600 hover:underline dark:text-brand-400">Pay full balance</button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="space-y-1.5 border-t border-slate-200 pt-2 dark:border-white/[0.08]">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Amount paid</span>
                      <span className="font-mono text-slate-700 dark:text-slate-200">{formatCurrency(amountPaid, displayCurrency)}</span>
                    </div>
                    <div className="flex justify-between gap-2 font-semibold">
                      <span className="text-slate-600 dark:text-slate-300">Allocated ({checkedCount})</span>
                      <span className="font-mono text-brand-600 dark:text-brand-400">{formatCurrency(totalAllocated, displayCurrency)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-2xs">
                      <span className="text-slate-500 dark:text-slate-400">Unapplied / Wallet</span>
                      <span className={`font-mono font-semibold ${toWallet > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{formatCurrency(toWallet, displayCurrency)}</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
          </div>
        )}

        {error && <div className="px-5 pb-2"><InlineAlert tone="error">{error}</InlineAlert></div>}

        <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {mode === 'wallet'
              ? `${formatCurrency(walletAmount, baseCurrency)} · Wallet deposit`
              : `${formatCurrency(totalAllocated, displayCurrency)} · ${checkedCount} invoice${checkedCount === 1 ? '' : 's'} selected`}
          </span>
          <div className="flex w-full min-[600px]:w-auto flex-wrap items-center justify-end gap-2">
            <button type="button" onClick={close} className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial">Cancel</button>
            <button type="submit" form="payment-form" disabled={!canSubmit || submitting} className="btn modal-btn-primary flex-1 min-[600px]:flex-initial">
              <Save className="h-3.5 w-3.5" />
              {submitting ? 'Saving…' : mode === 'wallet' ? 'Deposit to Wallet' : 'Record payment & deposit'}
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};

export default ReceivePaymentModal;