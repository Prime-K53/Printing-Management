import React, { useEffect, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { accountingApi, ApiAccount } from '../../services/accountingApi';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { Plus, Trash2, CheckCircle2, AlertTriangle, Save, Loader2, FileText } from 'lucide-react';
import { ModalShell, ModalHeader } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

interface DraftLine {
  id: string;
  accountId: string;
  description: string;
  basis: 'both' | 'accrual' | 'cash';
  debitStr: string;
  creditStr: string;
}

function parseCents(val: string): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

export const JournalEntryModal: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const {
    isJournalEntryOpen,
    setIsJournalEntryOpen,
    companyProfile,
    triggerShortcutNotice,
    showTransactionSuccess,
  } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);

  const [accounts, setAccounts] = useState<ApiAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [reference, setReference] = useState('');
  const [memo, setMemo] = useState('Month-end depreciation & accrual adjustment');
  const [isAdjusting, setIsAdjusting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const draftKeyRef = useRef<string>('');

  const [lines, setLines] = useState<DraftLine[]>([
    { id: 'jl-1', accountId: '', description: '', basis: 'both', debitStr: '', creditStr: '' },
    { id: 'jl-2', accountId: '', description: '', basis: 'both', debitStr: '', creditStr: '' },
  ]);

  useEffect(() => {
    if (!isJournalEntryOpen) return;
    setErrorMsg(null);
    draftKeyRef.current = `je-ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    let cancelled = false;
    setLoadingAccounts(true);
    accountingApi
      .listAccounts(false)
      .then(list => {
        if (cancelled) return;
        setAccounts(list);
        setLines(prev => {
          const defaultDr = list.find(a => a.code === '6300') || list[0];
          const defaultCr = list.find(a => a.code === '1590') || list[1] || list[0];
          return prev.map((l, idx) => {
            if (l.accountId && list.some(a => String(a.id) === l.accountId)) return l;
            if (idx === 0 && defaultDr) return { ...l, accountId: String(defaultDr.id) };
            if (idx === 1 && defaultCr) return { ...l, accountId: String(defaultCr.id) };
            return { ...l, accountId: list[0] ? String(list[0].id) : '' };
          });
        });
      })
      .catch(err => {
        if (!cancelled) setErrorMsg(err?.message || 'Failed to load Chart of Accounts');
      })
      .finally(() => {
        if (!cancelled) setLoadingAccounts(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isJournalEntryOpen, activeCompany?.id]);

  // Static hook order: the dialog is dismissible with Escape even though the
  // component returns early while closed.
  useEffect(() => {
    if (!isJournalEntryOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsJournalEntryOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isJournalEntryOpen, setIsJournalEntryOpen]);

  if (!isJournalEntryOpen) return null;

  const updateLine = (id: string, patch: Partial<DraftLine>) => {
    setLines(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l)));
  };

  const addLine = () => {
    setLines(prev => [
      ...prev,
      {
        id: `jl-${Date.now()}-${prev.length}`,
        accountId: accounts[0] ? String(accounts[0].id) : '',
        description: '',
        basis: 'both',
        debitStr: '',
        creditStr: '',
      },
    ]);
  };

  const removeLine = (id: string) => {
    if (lines.length > 2) {
      setLines(prev => prev.filter(l => l.id !== id));
    }
  };

  const totalDebitCents = lines.reduce((sum, l) => sum + parseCents(l.debitStr), 0);
  const totalCreditCents = lines.reduce((sum, l) => sum + parseCents(l.creditStr), 0);
  const totalDebits = totalDebitCents / 100;
  const totalCredits = totalCreditCents / 100;
  const difference = Math.abs(totalDebitCents - totalCreditCents) / 100;
  const allHaveAccounts = lines.every(l => Number(l.accountId) > 0 && (parseCents(l.debitStr) > 0 || parseCents(l.creditStr) > 0));
  const isBalanced = totalDebitCents > 0 && totalDebitCents === totalCreditCents && allHaveAccounts;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isBalanced || submitting) return;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await accountingApi.postJournal({
        txnDate: date,
        description: memo.trim(),
        reference: reference.trim() || undefined,
        isAdjusting,
        idempotencyKey: draftKeyRef.current,
        lines: lines.map(l => ({
          accountId: Number(l.accountId),
          debit: l.debitStr.trim() ? l.debitStr.trim() : '0',
          credit: l.creditStr.trim() ? l.creditStr.trim() : '0',
          description: l.description.trim() || undefined,
          basis: l.basis,
        })),
      });

      const amtLabel = formatCurrency(totalDebits, currency);
      triggerShortcutNotice(
        `Posted ${result.entry.entryNumber} (${amtLabel}) to General Ledger`
      );
      showTransactionSuccess?.({
        title: 'Journal Entry Posted Successfully',
        subtitle: 'Balanced debits and credits recorded in the General Ledger.',
        documentType: isAdjusting ? 'Adjusting Journal' : 'Journal Entry',
        documentNumber: result.entry.entryNumber,
        amountLabel: amtLabel,
        statusLabel: 'Posted',
        details: [
          { label: 'Entry Date', value: date, mono: true },
          ...(reference.trim() ? [{ label: 'Reference', value: reference.trim(), mono: true }] : []),
          ...(memo.trim() ? [{ label: 'Memo', value: memo.trim() }] : []),
          { label: 'Lines', value: `${lines.length} balanced lines` },
        ],
      });
      setIsJournalEntryOpen(false);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to post journal entry');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open={isJournalEntryOpen}
      onClose={() => setIsJournalEntryOpen(false)}
      size="5xl"
      titleId="journal-entry-title"
    >
      <ModalHeader
        titleId="journal-entry-title"
        title="Make Journal Entry"
        subtitle="Post a balanced double-entry adjustment to the General Ledger"
        icon={<FileText className="h-4 w-4" />}
        tone="brand"
        onClose={() => setIsJournalEntryOpen(false)}
      />

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5 text-body">
          {errorMsg && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-200"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <div className="font-medium">{errorMsg}</div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_268px]">
            {/* Left column: Metadata + Double-entry lines */}
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 min-[768px]:grid-cols-12">
                <div className="space-y-1 min-[768px]:col-span-3">
                  <label htmlFor="journal-date" className="app-label">Entry date *</label>
                  <input
                    id="journal-date"
                    type="date"
                    value={date}
                    onChange={e => setDate(e.target.value)}
                    className="app-input app-input-mono"
                    required
                  />
                </div>
                <div className="space-y-1 min-[768px]:col-span-3">
                  <label htmlFor="journal-reference" className="app-label">Reference</label>
                  <input
                    id="journal-reference"
                    type="text"
                    value={reference}
                    onChange={e => setReference(e.target.value)}
                    placeholder="e.g. ADJ-2026-11"
                    className="app-input app-input-mono"
                  />
                </div>
                <div className="space-y-1 min-[768px]:col-span-6">
                  <label htmlFor="journal-memo" className="app-label">Memo / description *</label>
                  <input
                    id="journal-memo"
                    type="text"
                    value={memo}
                    onChange={e => setMemo(e.target.value)}
                    placeholder="Reason for this adjustment…"
                    className="app-input"
                    required
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-caption dark:bg-white/[0.03]">
                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={isAdjusting}
                    onChange={e => setIsAdjusting(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-brand-600"
                  />
                  <span className="font-semibold">Mark as adjusting entry</span>
                  <span className="hidden text-2xs text-slate-500 min-[600px]:inline">
                    (permitted in soft-closed periods)
                  </span>
                </label>
                {loadingAccounts && (
                  <span className="inline-flex items-center gap-1.5 text-2xs text-slate-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Loading accounts…
                  </span>
                )}
              </div>

              {/* Lines Table / Mobile Stacked Cards */}
              <div className="surface overflow-hidden">
                {isMobileLayout ? (
                  <div className="divide-y divide-slate-200 dark:divide-white/[0.08]">
                    {lines.map((line, index) => (
                      <div key={line.id} className="p-3 space-y-2.5 text-body">
                        <div className="flex items-center justify-between">
                          <span className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Line #{index + 1}
                          </span>
                          {lines.length > 2 && (
                            <button
                              type="button"
                              onClick={() => removeLine(line.id)}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                              aria-label="Remove line"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>
                        <div className="space-y-1">
                          <span className="app-label">Account</span>
                          <select
                            value={line.accountId}
                            onChange={e => updateLine(line.id, { accountId: e.target.value })}
                            className="app-input"
                            aria-label="Account"
                            required
                          >
                            <option value="">Select account…</option>
                            {accounts.map(acc => (
                              <option key={acc.id} value={String(acc.id)}>
                                {acc.code ? `${acc.code} - ` : ''}{acc.name} ({acc.account_type})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="grid grid-cols-1 min-[600px]:grid-cols-[minmax(0,1fr)_120px] gap-2">
                          <div className="space-y-1">
                            <span className="app-label">Line memo</span>
                            <input
                              type="text"
                              value={line.description}
                              onChange={e => updateLine(line.id, { description: e.target.value })}
                              placeholder="Line memo…"
                              aria-label="Line memo"
                              className="app-input"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="app-label">Basis</span>
                            <select
                              value={line.basis}
                              onChange={e => updateLine(line.id, { basis: e.target.value as 'both' | 'accrual' | 'cash' })}
                              className="app-input"
                              aria-label="Accounting basis"
                            >
                              <option value="both">Both</option>
                              <option value="accrual">Accrual</option>
                              <option value="cash">Cash</option>
                            </select>
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <span className="app-label">Debit ({currencySymbol})</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={line.debitStr}
                              onChange={e => {
                                const v = e.target.value;
                                updateLine(line.id, {
                                  debitStr: v,
                                  creditStr: Number(v) > 0 ? '' : line.creditStr,
                                });
                              }}
                              placeholder="0.00"
                              aria-label="Debit amount"
                              className="app-input app-input-mono min-w-0 text-right tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="app-label">Credit ({currencySymbol})</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={line.creditStr}
                              onChange={e => {
                                const v = e.target.value;
                                updateLine(line.id, {
                                  creditStr: v,
                                  debitStr: Number(v) > 0 ? '' : line.debitStr,
                                });
                              }}
                              placeholder="0.00"
                              aria-label="Credit amount"
                              className="app-input app-input-mono min-w-0 text-right tabular-nums"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <div className="min-w-[600px]">
                      <div className="grid grid-cols-12 gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-400">
                        <div className="col-span-4">Account</div>
                        <div className="col-span-3">Line memo</div>
                        <div className="col-span-1">Basis</div>
                        <div className="col-span-2 text-right">Debit ({currencySymbol})</div>
                        <div className="col-span-2 text-right">Credit ({currencySymbol})</div>
                      </div>

                      <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {lines.map(line => (
                          <div key={line.id} className="grid grid-cols-12 items-center gap-2 p-2.5 text-body">
                            <div className="col-span-4">
                              <select
                                value={line.accountId}
                                onChange={e => updateLine(line.id, { accountId: e.target.value })}
                                className="app-input"
                                aria-label="Account"
                                required
                              >
                                <option value="">Select account…</option>
                                {accounts.map(acc => (
                                  <option key={acc.id} value={String(acc.id)}>
                                    {acc.code ? `${acc.code} - ` : ''}{acc.name} ({acc.account_type})
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="col-span-3">
                              <input
                                type="text"
                                value={line.description}
                                onChange={e => updateLine(line.id, { description: e.target.value })}
                                placeholder="Line memo…"
                                aria-label="Line memo"
                                className="app-input"
                              />
                            </div>

                            <div className="col-span-1">
                              <select
                                value={line.basis}
                                onChange={e => updateLine(line.id, { basis: e.target.value as 'both' | 'accrual' | 'cash' })}
                                className="app-input !px-1 text-2xs"
                                aria-label="Accounting basis"
                              >
                                <option value="both">Both</option>
                                <option value="accrual">Accr.</option>
                                <option value="cash">Cash</option>
                              </select>
                            </div>

                            <div className="col-span-2 min-w-0">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={line.debitStr}
                                onChange={e => {
                                  const v = e.target.value;
                                  updateLine(line.id, {
                                    debitStr: v,
                                    creditStr: Number(v) > 0 ? '' : line.creditStr,
                                  });
                                }}
                                placeholder="0.00"
                                aria-label="Debit amount"
                                className="app-input app-input-mono min-w-0 text-right tabular-nums"
                              />
                            </div>

                            <div className="col-span-2 flex min-w-0 items-center gap-1">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={line.creditStr}
                                onChange={e => {
                                  const v = e.target.value;
                                  updateLine(line.id, {
                                    creditStr: v,
                                    debitStr: Number(v) > 0 ? '' : line.debitStr,
                                  });
                                }}
                                placeholder="0.00"
                                aria-label="Credit amount"
                                className="app-input app-input-mono min-w-0 flex-1 text-right tabular-nums"
                              />
                              {lines.length > 2 && (
                                <button
                                  type="button"
                                  onClick={() => removeLine(line.id)}
                                  className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                                  aria-label="Remove line"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/70 px-3 py-2 dark:border-white/10 dark:bg-white/[0.03]">
                  <button
                    type="button"
                    onClick={addLine}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-brand-600 hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add split line</span>
                  </button>
                  <span className="font-mono text-2xs text-slate-500">{lines.length} lines</span>
                </div>
              </div>
            </div>

            {/* Right column: Trial Balance Live Preview */}
            <aside className="modal-paper h-fit space-y-3 p-4 min-[900px]:sticky min-[900px]:top-0">
              <div className="modal-section-title">Trial Balance Preview</div>

              <div className="space-y-1.5 text-caption">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Entry Date</span>
                  <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{date}</span>
                </div>
                {reference.trim() && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Reference</span>
                    <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{reference.trim()}</span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Type</span>
                  <span className="text-2xs font-semibold text-slate-700 dark:text-slate-200">
                    {isAdjusting ? 'Adjusting entry' : 'Standard journal'}
                  </span>
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-200 pt-3 font-mono text-caption tabular-nums dark:border-white/10">
                <div className="flex items-center justify-between">
                  <span className="font-sans text-slate-500 dark:text-slate-400">Total debits</span>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {formatCurrency(totalDebits, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-sans text-slate-500 dark:text-slate-400">Total credits</span>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {formatCurrency(totalCredits, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-dashed border-slate-200 pt-2 dark:border-white/10">
                  <span className="font-sans text-xs font-semibold text-slate-600 dark:text-slate-300">Difference</span>
                  <span className={`font-bold ${difference === 0 && totalDebitCents > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    {formatCurrency(difference, currency)}
                  </span>
                </div>
              </div>

              <div
                className={`flex items-start gap-2 rounded-lg p-2.5 text-2xs font-medium ${
                  isBalanced
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                    : 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300'
                }`}
              >
                {isBalanced ? (
                  <>
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>Balanced and ready to post</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {totalDebitCents === 0
                        ? 'Enter debit and credit amounts on at least two accounts'
                        : !allHaveAccounts
                        ? 'Every non-zero line must select an active account'
                        : `Out of balance by ${formatCurrency(difference, currency)}`}
                    </span>
                  </>
                )}
              </div>
            </aside>
          </div>
        </div>

        <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {isBalanced
              ? `Debits equal credits · ${formatCurrency(totalDebits, currency)}`
              : 'Entry is not balanced yet'}
          </span>
          <div className="flex w-full min-[600px]:w-auto items-center gap-2.5">
            <button
              type="button"
              onClick={() => setIsJournalEntryOpen(false)}
              className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!isBalanced || submitting}
              className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span>{submitting ? 'Posting…' : 'Post Journal Entry'}</span>
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};
