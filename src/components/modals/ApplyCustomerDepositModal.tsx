import React, { useState } from 'react';
import { Wallet } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert, ModalBody, ModalHeader, ModalShell } from '../common/ui';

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
    <ModalShell open={isOpen} onClose={onClose} size="md" titleId="apply-deposit-title">
      <ModalHeader
        title="Apply Customer Deposit"
        subtitle="Use an unearned retainer or prepaid balance to settle an invoice"
        icon={<Wallet className="h-5 w-5" strokeWidth={1.8} />}
        onClose={onClose}
        titleId="apply-deposit-title"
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
                {invoice.customerName || invoice.company_name || 'Customer'}
              </span>
            </div>
            <div className="flex justify-between gap-2 border-t border-dashed border-slate-200 pt-1.5 text-slate-600 dark:border-white/10 dark:text-slate-500">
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

          <div className="modal-paper flex items-center justify-between gap-2 p-3 text-caption">
            <span className="text-slate-600 dark:text-slate-500">Remaining invoice balance</span>
            <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-500">
              {formatCurrency(remainingAfter, currency)}
            </span>
          </div>
        </ModalBody>

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {formatCurrency(amount || 0, currency)} allocated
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
              className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
            >
              {loading ? 'Applying…' : 'Apply Deposit'}
            </button>
          </div>
        </div>
      </form>
    </ModalShell>
  );
};
