import React, { useMemo, useState } from 'react';
import { Loader2, Banknote } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert, MobileRecordCard, ModalBody, ModalHeader, ModalShell } from '../common/ui';
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  bills: any[];
  bankAccounts: Array<{
    id: number;
    name: string;
    code?: string;
    account_type?: string;
    detail_type?: string | null;
    bank_kind?: string | null;
    balance?: number;
  }>;
}

export const BatchPaymentRunModal: React.FC<Props> = ({ isOpen, onClose, onSuccess, bills, bankAccounts }) => {
  const { companyProfile, triggerShortcutNotice } = useAccounting();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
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
    <ModalShell open={isOpen} onClose={onClose} size="4xl" titleId="batch-payment-title">
      <ModalHeader
        title="Batch Payment Run"
        subtitle="Settle several open vendor bills from one bank account"
        icon={<Banknote className="h-5 w-5" strokeWidth={1.8} />}
        onClose={onClose}
        titleId="batch-payment-title"
      />

      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="space-y-4 text-body">
          {error && <InlineAlert tone="error">{error}</InlineAlert>}

          <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
            <div>
              <label htmlFor="batch-bank" className="app-label">Pay from account</label>
              <FinancialAccountSelector
                id="batch-bank"
                ariaLabel="Pay from account"
                accounts={bankAccounts as any}
                value={bankAccountId || ''}
                onChange={val => setBankAccountId(Number(val))}
                includeCreditCard
                placeholder="Select financial account"
                className="app-input"
              />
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
            {isMobileLayout ? (
              <div className="space-y-2 p-2.5">
                {payableBills.length > 0 && (
                  <label className="flex items-center gap-2 px-1 py-1 text-2xs font-semibold text-slate-600 dark:text-slate-300">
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
                    Select all ({payableBills.length})
                  </label>
                )}
                {payableBills.length === 0 ? (
                  <div className="py-6 text-center text-slate-600 dark:text-slate-500">
                    No payable bills are available. Held, voided and paid bills are excluded.
                  </div>
                ) : (
                  <div className="record-card-list">
                    {payableBills.map(b => (
                      <MobileRecordCard
                        key={b.id}
                        selected={!!selected[b.id]}
                        onToggleSelect={() => toggle(b.id)}
                        selectLabel={`Select bill ${b.billNumber}`}
                        onClick={() => toggle(b.id)}
                        title={<span className="font-mono">{b.billNumber}</span>}
                        subtitle={b.vendorName}
                        amount={formatCurrency(Number(b.balanceDue || 0), currency)}
                        amountLabel="Balance"
                        fields={[{ label: 'Due Date', value: b.dueDate, mono: true }]}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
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
            )}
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
        </ModalBody>

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {selectedBills.length} bill{selectedBills.length === 1 ? '' : 's'} selected · {formatCurrency(total, currency)}
          </span>
          <div className="flex w-full min-[600px]:w-auto flex-wrap items-center justify-end gap-2">
            <button type="button" onClick={onClose} disabled={loading} className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial">
              Cancel
            </button>
            <button type="submit" disabled={loading || selectedBills.length === 0} className="btn modal-btn-primary flex-1 min-[600px]:flex-initial">
              {loading ? (
                <span className="inline-flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Posting…</span>
              ) : 'Post Batch Payment'}
            </button>
          </div>
        </div>
      </form>
    </ModalShell>
  );
};