import React, { useState } from 'react';
import { Scissors, X } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert } from '../common/ui';

interface WriteOffBalanceModalProps {
  invoice: any;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const WriteOffBalanceModal: React.FC<WriteOffBalanceModalProps> = ({
  invoice,
  isOpen,
  onClose,
  onSuccess,
}) => {
  const { companyProfile, triggerShortcutNotice } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const balanceDue = Number(invoice.balanceDue ?? invoice.balance_due ?? invoice.total);

  const [amount, setAmount] = useState<number>(balanceDue);
  const [reasonCategory, setReasonCategory] = useState<'tolerance' | 'bad_debt' | 'disputed'>('tolerance');
  const [reasonDetails, setReasonDetails] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount <= 0) {
      setError('Write-off amount must be greater than zero');
      return;
    }
    if (amount > balanceDue) {
      setError(`Write-off amount cannot exceed balance due of ${formatCurrency(balanceDue, currency)}`);
      return;
    }

    const fullReason = `[${reasonCategory.toUpperCase()}] ${reasonDetails.trim() || 'Balance write-off'}`;
    setLoading(true);
    setError(null);
    try {
      await commercialApi.writeOffInvoiceBalance(invoice.id, amount, fullReason, undefined, `writeoff-${invoice.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      triggerShortcutNotice(`Wrote off ${formatCurrency(amount, currency)} on ${invoice.invoiceNumber}`);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to post balance write-off');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="write-off-title"
        className="modal-themed flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <Scissors className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="write-off-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Write Off Invoice Balance
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                Remove an uncollectible balance with a posted audit trail
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="min-h-0 flex-1 overflow-y-auto">
          <div className="space-y-4 p-5">
            {error && <InlineAlert tone="error">{error}</InlineAlert>}

            <div className="modal-paper space-y-1.5 p-3 text-caption">
              <div className="flex justify-between text-slate-600 dark:text-slate-500">
                <span>Invoice</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {invoice.invoiceNumber || invoice.invoice_number}
                </span>
              </div>
              <div className="flex justify-between text-slate-600 dark:text-slate-500">
                <span>Customer</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {invoice.customerName || invoice.company_name}
                </span>
              </div>
              <div className="flex justify-between border-t border-dashed border-slate-200 pt-1.5 text-slate-600 dark:border-white/10 dark:text-slate-500">
                <span>Outstanding balance</span>
                <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">
                  {formatCurrency(balanceDue, currency)}
                </span>
              </div>
            </div>

            <div>
              <label htmlFor="write-off-class" className="app-label">
                Write-off classification <span className="text-rose-600">*</span>
              </label>
              <select
                id="write-off-class"
                value={reasonCategory}
                onChange={e => setReasonCategory(e.target.value as any)}
                className="app-input"
              >
                <option value="tolerance">Small balance underpayment tolerance (under {formatCurrency(5000, currency)})</option>
                <option value="bad_debt">Bad debt — customer insolvent or uncollectible</option>
                <option value="disputed">Commercial settlement or print discrepancy</option>
              </select>
            </div>

            <div>
              <label htmlFor="write-off-amount" className="app-label">
                Write-off amount ({currency}) <span className="text-rose-600">*</span>
              </label>
              <input
                id="write-off-amount"
                type="number"
                step="0.01"
                min="0.01"
                max={balanceDue}
                value={amount}
                onChange={e => setAmount(Number(e.target.value))}
                className="app-input text-right font-mono tabular-nums"
                required
              />
            </div>

            <div>
              <label htmlFor="write-off-reason" className="app-label">
                Justification <span className="text-rose-600">*</span>
              </label>
              <textarea
                id="write-off-reason"
                rows={2}
                placeholder="Explain the write-off for the general ledger audit trail…"
                value={reasonDetails}
                onChange={e => setReasonDetails(e.target.value)}
                className="app-input"
                required
              />
            </div>

            <InlineAlert tone="warning">
              Posts a debit to Bad Debt / Allowance Expense (6320) and a credit to Accounts
              Receivable (1200). This cannot be undone from this dialog.
            </InlineAlert>
          </div>

          <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">
              {formatCurrency(amount || 0, currency)} of {formatCurrency(balanceDue, currency)}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                className="btn btn-secondary modal-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading}
                className="btn modal-btn-danger"
              >
                {loading ? 'Posting…' : 'Post Write-Off'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
