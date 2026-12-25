import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Landmark,
  Loader2,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import {
  customerAdvancesApi,
  type CustomerAdvanceSummaryResponse,
} from '../../services/customerAdvancesApi';
import { openAdvanceRecord, openInvoiceRecord } from '../../services/recordNavigation';
import { formatCurrency } from '../../utils/currency';
import { StatusBadge, type Tone } from '../common/ui';

interface CustomerAdvancesTabProps {
  customerId: number;
  customerName: string;
  onOpenAdvancesView?: () => void;
  onOpenPaymentsView?: () => void;
}

function statusTone(status: string): Tone {
  switch (status) {
    case 'posted':
      return 'info';
    case 'allocated':
      return 'success';
    case 'partially_allocated':
    case 'partially_refunded':
      return 'warning';
    case 'reversed':
    case 'cancelled':
      return 'danger';
    default:
      return 'neutral';
  }
}

function statusLabel(status: string): string {
  return String(status || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

export const CustomerAdvancesTab: React.FC<CustomerAdvancesTabProps> = ({
  customerId,
  customerName,
  onOpenAdvancesView,
  onOpenPaymentsView,
}) => {
  const [data, setData] = useState<CustomerAdvanceSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await customerAdvancesApi.getCustomerSummary(customerId);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load customer advances summary.');
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleOpenAdvance = (advanceId: number, advanceNumber: string) => {
    openAdvanceRecord({ recordId: advanceId, recordNumber: advanceNumber });
    onOpenAdvancesView?.();
  };

  const handleOpenInvoice = (invoiceId: number | null, invoiceNumber: string) => {
    if (!invoiceId) return;
    openInvoiceRecord({ invoiceId, invoiceNumber, tab: 'invoices', mode: 'highlight' });
    onOpenPaymentsView?.();
  };

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
            <Wallet className="h-4 w-4 text-[#0f4c81]" />
            Customer Advances (GL 2320)
          </h3>
          <p className="text-xs text-slate-500">
            Standalone advance receipts, liability balances, and invoice allocation history for{' '}
            <strong className="text-slate-700 dark:text-slate-200">{customerName}</strong>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onOpenAdvancesView && (
            <button
              type="button"
              onClick={onOpenAdvancesView}
              className="btn btn-secondary text-xs"
            >
              Open Advances Module
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadSummary()}
            className="btn btn-secondary text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading customer advances...
        </div>
      ) : !data ? null : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Total Received
              </div>
              <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white">
                {formatCurrency(data.summary.totalReceived, 'MWK')}
              </div>
              <div className="text-[11px] text-slate-500">
                {data.summary.activeCount} active receipt(s)
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Total Allocated
              </div>
              <div className="mt-1 font-mono text-base font-bold text-emerald-700 dark:text-emerald-400">
                {formatCurrency(data.summary.totalAllocated, 'MWK')}
              </div>
              <div className="text-[11px] text-slate-500">Applied to invoices / contracts</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Total Refunded
              </div>
              <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white">
                {formatCurrency(data.summary.totalRefunded, 'MWK')}
              </div>
              <div className="text-[11px] text-slate-500">
                Reserved pending: {formatCurrency(data.summary.reservedForPendingRefunds, 'MWK')}
              </div>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-500/30 dark:bg-blue-500/10">
              <div className="text-[11px] font-medium uppercase tracking-wide text-blue-700 dark:text-blue-300">
                Available Advance Balance
              </div>
              <div className="mt-1 font-mono text-base font-bold text-blue-900 dark:text-blue-100">
                {formatCurrency(data.summary.availableBalance, 'MWK')}
              </div>
              <div className="text-[11px] text-blue-700/80 dark:text-blue-300/80">
                Held in Liability GL 2320
              </div>
            </div>
          </div>

          {/* Separate callout for ordinary unapplied invoice payments (zero double counting) */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-2.5 text-xs dark:border-white/10 dark:bg-slate-800/40">
            <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
              <Landmark className="h-4 w-4 shrink-0 text-slate-500" />
              <span>
                <strong>Separate from Advances — Ordinary Unapplied Invoice Payments:</strong>{' '}
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {formatCurrency(data.summary.ordinaryUnappliedPaymentsTotal, 'MWK')}
                </span>{' '}
                ({data.summary.ordinaryUnappliedPaymentsCount} payment(s) in AR subledger). Shown separately to prevent double counting with Customer Advances Liability (GL 2320).
              </span>
            </div>
            {data.summary.ordinaryUnappliedPaymentsCount === 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" /> Clean separation
              </span>
            )}
          </div>

          {/* Advances List */}
          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Advance Receipts ({data.advances.length})
            </h4>
            {data.advances.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-white/15">
                No customer advance receipts recorded for this customer yet.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 dark:border-white/10 dark:bg-slate-800/50">
                    <tr>
                      <th className="px-3 py-2">Advance #</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Method / Ref</th>
                      <th className="px-3 py-2">Source / Ref</th>
                      <th className="px-3 py-2 text-right">Original</th>
                      <th className="px-3 py-2 text-right">Allocated</th>
                      <th className="px-3 py-2 text-right">Refunded</th>
                      <th className="px-3 py-2 text-right">Available</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {data.advances.map(a => (
                      <tr
                        key={a.id}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-white/[0.02]"
                        onClick={() => handleOpenAdvance(a.id, a.advanceNumber)}
                      >
                        <td className="px-3 py-2 font-mono font-semibold text-[#0f4c81] dark:text-sky-400">
                          {a.advanceNumber}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {a.paymentDate}
                        </td>
                        <td className="px-3 py-2">
                          <div>{a.paymentMethod}</div>
                          {a.referenceNumber && (
                            <div className="font-mono text-[10px] text-slate-500">{a.referenceNumber}</div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                          {a.sourceNumber ? (
                            <span className="font-mono">{a.sourceNumber}</span>
                          ) : a.relatedQuoteNumber || a.relatedSalesOrderNumber || a.relatedContractNumber || a.relatedInvoiceNumber ? (
                            <span className="font-mono text-[11px]">
                              {a.relatedQuoteNumber || a.relatedSalesOrderNumber || a.relatedContractNumber || a.relatedInvoiceNumber}
                            </span>
                          ) : (
                            <span className="text-slate-400">Standalone</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatCurrency(a.amount, a.currencyCode || 'MWK')}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatCurrency(a.allocatedAmount, a.currencyCode || 'MWK')}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatCurrency(a.refundedAmount, a.currencyCode || 'MWK')}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900 dark:text-white">
                          {formatCurrency(a.availableBalance, a.currencyCode || 'MWK')}
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge tone={statusTone(a.status)}>{statusLabel(a.status)}</StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Allocation History */}
          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Allocation History ({data.allocations.length})
            </h4>
            {data.allocations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-xs text-slate-500 dark:border-white/15">
                No invoice or contract allocations posted yet for this customer.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 dark:border-white/10 dark:bg-slate-800/50">
                    <tr>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Advance #</th>
                      <th className="px-3 py-2">Target Document</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {data.allocations.map(al => (
                      <tr key={al.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                        <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {new Date(al.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge tone={al.entryType === 'reversal' ? 'warning' : 'success'}>
                            {statusLabel(al.entryType)}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            className="font-mono font-semibold text-[#0f4c81] hover:underline dark:text-sky-400"
                            onClick={() => handleOpenAdvance(al.advanceId, al.advanceNumber || String(al.advanceId))}
                          >
                            {al.advanceNumber || `#${al.advanceId}`}
                          </button>
                        </td>
                        <td className="px-3 py-2">
                          {al.destinationType === 'printing_contract' ? (
                            <span className="font-mono">{al.contractNumber || 'Contract'}</span>
                          ) : al.invoiceId ? (
                            <button
                              type="button"
                              className="font-mono text-[#0f4c81] hover:underline dark:text-sky-400"
                              onClick={() => handleOpenInvoice(al.invoiceId, al.invoiceNumber)}
                            >
                              {al.invoiceNumber}
                            </button>
                          ) : (
                            <span className="font-mono">{al.invoiceNumber || '—'}</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-medium">
                          {formatCurrency(al.amount, 'MWK')}
                        </td>
                        <td className="max-w-xs truncate px-3 py-2 text-slate-500">
                          {al.reason || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
