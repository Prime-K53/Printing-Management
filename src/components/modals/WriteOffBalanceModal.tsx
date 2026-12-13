import React, { useState } from 'react';
import { Scissors } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert, ModalBody, ModalHeader, ModalShell } from '../common/ui';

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
    <ModalShell open={isOpen} onClose={onClose} size="md" titleId="write-off-title">
      <ModalHeader
        title="Write Off Invoice Balance"
        subtitle="Remove an uncollectible balance with a posted audit trail"
        icon={<Scissors className="h-5 w-5" strokeWidth={1.8} />}
        tone="rose"
        onClose={onClose}
        titleId="write-off-title"
      />

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="space-y-4">
          {error && <InlineAlert tone="error">{error}</InlineAlert>}

          <div className="modal-paper space-y-1.5 p-3 text-caption">
            <div className="flex justify-between gap-2 text-slate-600 dark:text-slate-500">
              <span>Invoice</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white">
                {invoice.invoiceNumber || invoice.invoice_number}
              </span>
            </div>
            <div className="flex justify-between gap-2 text-slate-600 dark:text-slate-500">
              <span>Customer</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {invoice.customerName || invoice.company_name}
              </span>
            </div>
            <div className="flex justify-between gap-2 border-t border-dashed border-slate-200 pt-1.5 text-slate-600 dark:border-white/10 dark:text-slate-500">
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
        </ModalBody>

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {formatCurrency(amount || 0, currency)} of {formatCurrency(balanceDue, currency)}
          </span>
          <div className="flex w-full min-[600px]:w-auto flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="btn modal-btn-danger flex-1 min-[600px]:flex-initial"
            >
              {loading ? 'Posting…' : 'Post Write-Off'}
            </button>
          </div>
        </div>
      </form>
    </ModalShell>
  );
};
