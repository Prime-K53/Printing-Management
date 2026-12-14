import React, { useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency, getCurrencySymbol, getCurrencyWord } from '../../utils/currency';
import { commercialApi, ApiBankAccount } from '../../services/commercialApi';
import { accountingApi, ApiAccount } from '../../services/accountingApi';
import { CreditCard, Plus, Trash2 } from 'lucide-react';
import {
  FormField,
  InlineAlert,
  ModalHeader,
  ModalShell,
} from '../common/ui';
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';

function numberToWords(num: number, currencyWord = 'Kwacha'): string {
  if (num === 0) return `Zero and 00/100 ${currencyWord}`;
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const dollars = Math.floor(num);
  const cents = Math.round((num - dollars) * 100);
  const formatHundreds = (n: number): string => {
    let str = '';
    if (n >= 100) { str += a[Math.floor(n / 100)] + ' Hundred '; n %= 100; }
    if (n >= 20) { str += b[Math.floor(n / 10)] + (n % 10 > 0 ? '-' + a[n % 10] : '') + ' '; }
    else if (n > 0) { str += a[n] + ' '; }
    return str.trim();
  };
  let word = '';
  if (dollars >= 1000000) { word += formatHundreds(Math.floor(dollars / 1000000)) + ' Million '; }
  const thousands = Math.floor((dollars % 1000000) / 1000);
  if (thousands > 0) { word += formatHundreds(thousands) + ' Thousand '; }
  const rem = dollars % 1000;
  if (rem > 0) { word += formatHundreds(rem) + ' '; }
  const centsFormatted = cents.toString().padStart(2, '0');
  return `${word.trim()} and ${centsFormatted}/100 ${currencyWord}`;
}

interface SplitLine {
  id: string;
  accountId: string;
  amount: number;
}

const makeLine = (accountId = '', amount = 0): SplitLine => ({
  id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
  accountId,
  amount,
});

/**
 * Composite amount control.
 *
 * FormField clones its child to inject `id`/`aria-describedby`, so this typed
 * wrapper forwards both to the real number input. The currency symbol stays a
 * decorative, pointer-transparent overlay and never names the input.
 */
interface AmountControlProps {
  id?: string;
  'aria-describedby'?: string;
  amount: number;
  onAmountChange: (value: number) => void;
  currencySymbol: string;
}

export const AmountControl: React.FC<AmountControlProps> = ({
  id,
  'aria-describedby': ariaDescribedBy,
  amount,
  onAmountChange,
  currencySymbol,
}) => (
  <div className="relative">
    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-body font-semibold text-slate-400">
      {currencySymbol}
    </span>
    <input
      id={id}
      aria-describedby={ariaDescribedBy}
      type="number"
      step="0.01"
      min="0.01"
      value={amount}
      onChange={e => onAmountChange(parseFloat(e.target.value) || 0)}
      className="app-input pl-7 text-lg font-semibold tabular-nums"
      required
    />
  </div>
);

export const WriteCheckModal: React.FC = () => {
  const { isWriteCheckOpen, setIsWriteCheckOpen, companyProfile, vendors, triggerShortcutNotice, showTransactionSuccess } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const currencyWord = getCurrencyWord(currency);

  const [bankAccounts, setBankAccounts] = useState<ApiBankAccount[]>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<ApiAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [checkNumber, setCheckNumber] = useState('');
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [payee, setPayee] = useState('');
  const [amount, setAmount] = useState<number>(0);
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<SplitLine[]>(() => [makeLine()]);

  useEffect(() => {
    if (!isWriteCheckOpen) return;
    setLoading(true);
    setError(null);
    Promise.all([
      commercialApi.listBankAccounts().catch(() => [] as ApiBankAccount[]),
      accountingApi.listAccounts(true).catch(() => [] as ApiAccount[]),
    ]).then(([banks, accts]) => {
      setBankAccounts(banks);
      const exp = accts.filter(a => ['Expense', 'CostOfGoodsSold', 'OtherExpense'].includes(a.account_type));
      setExpenseAccounts(exp);
      if (banks.length && !bankAccountId) setBankAccountId(String(banks[0].glAccountId));
      if (exp.length) {
        setLines(prev => {
          if (prev.length && prev[0].accountId) return prev;
          return prev.map((l, i) => (i === 0 ? { ...l, accountId: String(exp[0].id) } : l));
        });
      }
      setLoading(false);
    }).catch(err => { setError(err?.message || 'Failed to load accounts'); setLoading(false); });
  }, [isWriteCheckOpen]);

  if (!isWriteCheckOpen) return null;

  const close = () => setIsWriteCheckOpen(false);

  const currentBank = bankAccounts.find(a => String(a.glAccountId) === bankAccountId);
  const currentBankBalance = currentBank
    ? Number((currentBank as any).balance ?? (currentBank as any).currentBalance ?? currentBank.glBalance ?? 0)
    : 0;
  const balanceAfter = currentBankBalance - amount;

  const linesTotal = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const validLines = lines.length > 0 && lines.every(l => l.accountId && l.amount > 0);
  const canSubmit = Boolean(payee.trim()) && amount > 0 && Boolean(bankAccountId) && validLines && Math.abs(linesTotal - amount) < 0.005;

  const updateLine = (id: string, patch: Partial<SplitLine>) =>
    setLines(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l)));

  const removeLine = (id: string) =>
    setLines(prev => (prev.length <= 1 ? prev : prev.filter(l => l.id !== id)));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payee.trim() || amount <= 0 || !bankAccountId || !validLines) return;
    if (Math.abs(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0) - amount) >= 0.005) {
      setError('Split lines must add up to the check amount.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await commercialApi.recordExpenseOrCheck({
        bankGlAccountId: Number(bankAccountId),
        txnDate: date,
        payee,
        txnType: 'Check',
        checkNumber,
        memo: memo || 'Check written',
        lines: lines.map(l => ({ accountId: Number(l.accountId), amount: l.amount, memo })),
      }, `check-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      const bankAcct = bankAccounts.find(b => String(b.glAccountId ?? b.id) === bankAccountId);
      const amtLabel = `${currencySymbol} ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      triggerShortcutNotice?.(`Check ${checkNumber} recorded and posted to General Ledger`);
      showTransactionSuccess?.({
        title: 'Check Recorded Successfully',
        subtitle: 'Disbursement split posted to the General Ledger.',
        documentType: 'Check',
        documentNumber: checkNumber || 'Check',
        amountLabel: amtLabel,
        statusLabel: 'Posted',
        details: [
          { label: 'Payee', value: payee, emphasis: true },
          { label: 'Date', value: date, mono: true },
          ...(bankAcct?.accountName ? [{ label: 'Bank Account', value: bankAcct.accountName }] : []),
          { label: 'Split Lines', value: `${lines.length} line${lines.length === 1 ? '' : 's'}` },
          ...(memo ? [{ label: 'Memo', value: memo }] : []),
        ],
      });
      setIsWriteCheckOpen(false);
    } catch (err: any) {
      setError(err?.message || 'Failed to record check');
    } finally {
      setSubmitting(false);
    }
  };

  const splitDiff = Math.round((amount - linesTotal) * 100) / 100;
  const splitBalanced = amount > 0 && Math.abs(splitDiff) < 0.005;

  return (
    <ModalShell open={isWriteCheckOpen} onClose={close} size="4xl" titleId="write-check-title">
      <ModalHeader
        titleId="write-check-title"
        title="Write Check"
        subtitle="Record a check or expense disbursement and post the split to the General Ledger"
        icon={<CreditCard className="h-4 w-4" />}
        tone="brand"
        onClose={close}
      />

      <form id="write-check-form" onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5">
          {loading && <div className="skeleton mb-4 h-8 w-40" />}
          {error && (
            <div className="mb-4">
              <InlineAlert tone="error">{error}</InlineAlert>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_292px]">
            {/* Left column: Check details + expense split */}
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                <FormField
                  label="Paid From Account"
                  required
                  hint={currentBank ? `Available: ${formatCurrency(currentBankBalance, currency)}` : undefined}
                >
                  <FinancialAccountSelector
                    accounts={bankAccounts}
                    value={bankAccountId}
                    onChange={setBankAccountId}
                    includeCreditCard
                    currency={currency}
                    className="app-input"
                    ariaLabel="Paid From Account"
                    required
                  />
                </FormField>

                <FormField label="Payee" required>
                  <input
                    type="text"
                    value={payee}
                    onChange={e => setPayee(e.target.value)}
                    list="vendor-list"
                    placeholder="Select or type a payee"
                    className="app-input"
                    required
                  />
                  <datalist id="vendor-list">
                    {Array.from(new Set(vendors.map(v => v.companyName).filter(Boolean))).map(vendorName => (
                      <option key={vendorName} value={vendorName} />
                    ))}
                  </datalist>
                </FormField>
              </div>

              <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                <FormField label="Check No." required>
                  <input
                    type="text"
                    value={checkNumber}
                    onChange={e => setCheckNumber(e.target.value)}
                    placeholder="e.g. CHK-1042"
                    className="app-input app-input-mono"
                    required
                  />
                </FormField>
                <FormField label="Date" required>
                  <input
                    type="date"
                    value={date}
                    onChange={e => setDate(e.target.value)}
                    className="app-input app-input-mono"
                    required
                  />
                </FormField>
                <FormField label="Amount" required hint={`Recorded in ${currency}`}>
                  <AmountControl
                    amount={amount}
                    onAmountChange={setAmount}
                    currencySymbol={currencySymbol}
                  />
                </FormField>
              </div>

              <FormField label="Memo">
                <input
                  type="text"
                  value={memo}
                  onChange={e => setMemo(e.target.value)}
                  placeholder="Optional payment note or invoice reference"
                  className="app-input"
                />
              </FormField>

              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between">
                  <span className="modal-section-title !mb-0">Expense Split</span>
                  <span className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                    {lines.length} line{lines.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="surface space-y-2 p-3">
                  {lines.map(line => (
                    <div key={line.id} className="flex flex-col min-[600px]:flex-row min-[600px]:items-center gap-2">
                      <div className="min-w-0 flex-1 w-full">
                        <select
                          value={line.accountId}
                          onChange={e => updateLine(line.id, { accountId: e.target.value })}
                          className="app-input"
                          aria-label="Expense account"
                        >
                          <option value="">Select account</option>
                          {expenseAccounts.map(a => (
                            <option key={a.id} value={a.id}>
                              {a.code} - {a.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center gap-2 w-full min-[600px]:w-auto">
                        <div className="flex-1 min-[600px]:flex-initial min-[600px]:w-32 shrink-0">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={line.amount || ''}
                            onChange={e => updateLine(line.id, { amount: parseFloat(e.target.value) || 0 })}
                            className="app-input app-input-mono min-w-0 text-right tabular-nums"
                            placeholder="0.00"
                            aria-label="Line amount"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => removeLine(line.id)}
                          className="rounded-lg p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-500 disabled:opacity-40 dark:hover:bg-rose-950/40 shrink-0"
                          aria-label="Remove line"
                          disabled={lines.length <= 1}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => setLines(prev => [...prev, makeLine()])}
                      className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-brand-600 transition hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Line
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Right column: live Check Preview card */}
            <aside className="modal-paper h-fit space-y-3 p-4 min-[900px]:sticky min-[900px]:top-0">
              <div className="modal-section-title">Check Preview</div>

              <div className="rounded-lg border border-slate-200/80 bg-slate-50/80 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="flex items-center justify-between text-2xs font-mono text-slate-500 dark:text-slate-400">
                  <span>{checkNumber || 'NO. —'}</span>
                  <span>{date}</span>
                </div>
                <div className="mt-2 text-2xs uppercase tracking-wider text-slate-400">Pay to the order of</div>
                <div className="truncate text-body font-semibold text-slate-900 dark:text-white">
                  {payee.trim() || '—'}
                </div>
                <div className="mt-2 rounded bg-white px-2.5 py-1.5 text-2xs italic text-slate-600 dark:bg-slate-900/60 dark:text-slate-300">
                  {numberToWords(amount, currencyWord)}
                </div>
              </div>

              <div className="space-y-1.5 border-t border-slate-200 pt-3 text-caption dark:border-white/10">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Check amount</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {formatCurrency(amount, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Split total</span>
                  <span className={`font-mono font-semibold tabular-nums ${splitBalanced ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    {formatCurrency(linesTotal, currency)}
                  </span>
                </div>
                {!splitBalanced && amount > 0 && (
                  <div className="flex items-center justify-between text-2xs text-amber-700 dark:text-amber-300">
                    <span>Remaining to allocate</span>
                    <span className="font-mono font-semibold tabular-nums">{formatCurrency(splitDiff, currency)}</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 border-t border-dashed border-slate-200 pt-3 text-caption dark:border-white/10">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Current bank bal.</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {formatCurrency(currentBankBalance, currency)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Balance After
                  </span>
                  <span className={`font-mono text-base font-bold tabular-nums ${balanceAfter < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                    {formatCurrency(balanceAfter, currency)}
                  </span>
                </div>
              </div>
            </aside>
          </div>
        </div>

        <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {splitBalanced
              ? `Ready to post ${formatCurrency(amount, currency)}`
              : amount > 0
              ? `Split differs by ${formatCurrency(Math.abs(splitDiff), currency)}`
              : 'Enter payee, amount, and expense split'}
          </span>
          <div className="flex w-full min-[600px]:w-auto items-center gap-2.5">
            <button type="button" onClick={close} className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial">
              Cancel
            </button>
            <button
              type="submit"
              form="write-check-form"
              disabled={!canSubmit || submitting}
              className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
            >
              {submitting ? 'Posting…' : 'Save & Post'}
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};