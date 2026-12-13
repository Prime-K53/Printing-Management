import React, { useState } from 'react';
import { Wallet, X } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert } from '../common/ui';

interface ApplyCustomerDepositModalProps {
  invoice: any;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const ApplyCustomerDepositModal: React.FC<ApplyCustomerDepositModalProps> = ({
  invoice,
  isOpen,
  onClose,
  onSuccess,
}) => {
  const { companyProfile, triggerShortcutNotice } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const balanceDue = Number(invoice.balanceDue ?? invoice.balance_due ?? invoice.total);

  const [amount, setAmount] = useState<number>(balanceDue);
  const [sourceType, setSourceType] = useState<'deposit' | 'prepayment' | 'wallet'>('deposit');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount <= 0) {
      setError('Allocation amount must be greater than zero');
      return;
    }
    if (amount > balanceDue) {
      setError(`Amount cannot exceed outstanding balance of ${formatCurrency(balanceDue, currency)}`);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await commercialApi.applyDepositToInvoice(invoice.id, amount, sourceType, `deposit-${invoice.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      triggerShortcutNotice(`Deposit of ${formatCurrency(amount, currency)} applied to ${invoice.invoiceNumber}`);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to apply customer deposit');
    } finally {
      setLoading(false);
    }
  };

  const remainingAfter = Math.max(0, balanceDue - amount);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="apply-deposit-title"
        className="modal-themed flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <Wallet className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="apply-deposit-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Apply Customer Deposit
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                Use an unearned retainer or prepaid balance to settle an invoice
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
                  {invoice.customerName || invoice.company_name || 'Customer'}
                </span>
              </div>
              <div className="flex justify-between border-t border-dashed border-slate-200 pt-1.5 text-slate-600 dark:border-white/10 dark:text-slate-500">
                <span>Balance due</span>
                <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">
                  {formatCurrency(balanceDue, currency)}
                </span>
              </div>
            </div>

            <div>
              <label htmlFor="deposit-source" className="app-label">
                Deposit source
              </label>
              <select
                id="deposit-source"
                value={sourceType}
                onChange={e => setSourceType(e.target.value as any)}
                className="app-input"
              >
                <option value="deposit">Advance contract deposit / unearned retainer (2300)</option>
                <option value="prepayment">Unallocated customer prepayment (2300)</option>
                <option value="wallet">Customer prepaid account / wallet (2300)</option>
              </select>
            </div>

            <div>
              <label htmlFor="deposit-amount" className="app-label">
                Allocation amount ({currency}) <span className="text-rose-600">*</span>
              </label>
              <input
                id="deposit-amount"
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

            <div className="modal-paper flex items-center justify-between p-3 text-caption">
              <span className="text-slate-600 dark:text-slate-500">Remaining invoice balance</span>
              <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-500">
                {formatCurrency(remainingAfter, currency)}
              </span>
            </div>
          </div>

          <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">
              {formatCurrency(amount || 0, currency)} allocated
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
                className="btn modal-btn-primary"
              >
                {loading ? 'Applying…' : 'Apply Deposit'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
