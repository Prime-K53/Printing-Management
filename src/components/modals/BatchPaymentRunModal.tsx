import React, { useMemo, useState } from 'react';
import { X, Loader2, Banknote } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert } from '../common/ui';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  bills: any[];
  bankAccounts: Array<{ id: number; name: string; code?: string }>;
}

export const BatchPaymentRunModal: React.FC<Props> = ({ isOpen, onClose, onSuccess, bills, bankAccounts }) => {
  const { companyProfile, triggerShortcutNotice } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const [bankAccountId, setBankAccountId] = useState<number>(bankAccounts[0]?.id || 0);
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [selected, setSelected] = useState<Record<number, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const payableBills = useMemo(() => bills.filter(b => !b.paymentHold && b.status !== 'voided' && b.status !== 'paid' && Number(b.balanceDue || 0) > 0), [bills]);
  const selectedBills = payableBills.filter(b => selected[b.id]);
  const total = selectedBills.reduce((s, b) => s + Number(b.balanceDue || 0), 0);
  const vendorGroups = Object.values(selectedBills.reduce((acc: any, b: any) => {
    const k = String(b.vendorId || b.vendorName || 'unknown');
    if (!acc[k]) acc[k] = { vendorName: b.vendorName || 'Vendor', count: 0, total: 0 };
    acc[k].count += 1;
    acc[k].total += Number(b.balanceDue || 0);
    return acc;
  }, {}));

  if (!isOpen) return null;

  const toggle = (id: number) => setSelected(prev => ({ ...prev, [id]: !prev[id] }));
  const allSelected = payableBills.length > 0 && selectedBills.length === payableBills.length;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bankAccountId) { setError('Select a bank account'); return; }
    if (selectedBills.length === 0) { setError('Select at least one bill'); return; }
    setLoading(true);
    setError(null);
    try {
      const res = await commercialApi.executeBatchPaymentRun({
        bankAccountId,
        billIds: selectedBills.map(b => b.id),
        paymentDate,
        memo: `Batch payment run (${selectedBills.length} bills)`,
      });
      triggerShortcutNotice(`Batch payment run ${res.runNumber || ''} posted for ${formatCurrency(total, currency)}`);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Batch payment run failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-payment-title"
        className="modal-themed flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <Banknote className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="batch-payment-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Batch Payment Run
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                Settle several open vendor bills from one bank account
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

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
            {error && <InlineAlert tone="error">{error}</InlineAlert>}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="batch-bank" className="app-label">Bank account</label>
                <select
                  id="batch-bank"
                  value={bankAccountId}
                  onChange={e => setBankAccountId(Number(e.target.value))}
                  className="app-input"
                >
                  <option value={0}>Select bank account</option>
                  {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} - ` : ''}{a.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="batch-date" className="app-label">Payment date</label>
                <input
                  id="batch-date"
                  type="date"
                  value={paymentDate}
                  onChange={e => setPaymentDate(e.target.value)}
                  className="app-input font-mono"
                />
              </div>
            </div>

            <div className="surface overflow-hidden">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all payable bills"
                        checked={allSelected}
                        onChange={e => {
                          const checked = e.target.checked;
                          const next: Record<number, boolean> = {};
                          payableBills.forEach(b => (next[b.id] = checked));
                          setSelected(next);
                        }}
                      />
                    </th>
                    <th>Bill</th>
                    <th>Vendor</th>
                    <th>Due date</th>
                    <th className="text-right">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {payableBills.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-600 dark:text-slate-500">
                        No payable bills are available. Held, voided and paid bills are excluded.
                      </td>
                    </tr>
                  ) : payableBills.map(b => (
                    <tr key={b.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select bill ${b.billNumber}`}
                          checked={!!selected[b.id]}
                          onChange={() => toggle(b.id)}
                        />
                      </td>
                      <td className="font-mono text-caption">{b.billNumber}</td>
                      <td>{b.vendorName}</td>
                      <td className="font-mono text-caption">{b.dueDate}</td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(Number(b.balanceDue || 0), currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-1 text-slate-600 dark:text-slate-500">
              <div>
                Selected <span className="font-semibold text-slate-900 dark:text-white">{selectedBills.length}</span>
                {' · '}Gross total <span className="font-semibold text-slate-900 dark:text-white">{formatCurrency(total, currency)}</span>
              </div>
              <div className="text-2xs">
                Preview is gross. Withholding, early-payment discounts and bank-balance checks are not applied here.
              </div>
              {vendorGroups.length > 0 && (
                <div className="text-2xs">
                  Vendors: {vendorGroups.map((g: any) => `${g.vendorName} (${g.count}, ${formatCurrency(g.total, currency)})`).join(' · ')}
                </div>
              )}
            </div>
          </div>

          <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">
              {selectedBills.length} bill{selectedBills.length === 1 ? '' : 's'} selected · {formatCurrency(total, currency)}
            </span>
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={onClose} disabled={loading} className="btn btn-secondary modal-btn-secondary">
                Cancel
              </button>
              <button type="submit" disabled={loading || selectedBills.length === 0} className="btn modal-btn-primary">
                {loading ? (
                  <span className="inline-flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Posting…</span>
                ) : 'Post Batch Payment'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};