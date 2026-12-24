import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Clock, RefreshCw, TrendingUp } from 'lucide-react';
import { quotesPipelineApi, type QuotePipelineSummary } from '../../services/phase2Api';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert, LoadingState, StatusBadge } from '../common/ui';

interface Props {
  currency: string;
  onOpenQuote?: (quoteId: number) => void;
}

const STAGE_LABEL: Record<string, string> = {
  draft: 'Preparing (Draft)',
  sent: 'Sent / Awaiting',
  accepted: 'Accepted',
  declined: 'Rejected / Lost',
  expired: 'Expired',
  converted_to_sales_order: 'Converted to SO',
  converted: 'Converted to Invoice',
};

export const QuotePipelinePanel: React.FC<Props> = ({ currency, onOpenQuote }) => {
  const [data, setData] = useState<QuotePipelineSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await quotesPipelineApi.getPipeline({ expiringSoonDays: 7 });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Could not load sales pipeline summary.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <LoadingState label="Loading sales pipeline..." />
      </div>
    );
  }

  if (error || !data) {
    return <InlineAlert tone="error">{error || 'Pipeline unavailable.'}</InlineAlert>;
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="inline-flex items-center gap-2 text-sm font-bold text-[#0f4c4a] dark:text-teal-300">
            <BarChart3 className="h-4 w-4" /> Sales &amp; Quotation Conversion Pipeline
          </h2>
          <p className="text-[11px] text-slate-500">{data.governanceNote}</p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {/* Headline metrics */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-[#faf8f4] p-3 dark:border-slate-700 dark:bg-slate-800/50">
          <div className="text-[10px] font-semibold text-slate-500 uppercase">Open Pipeline</div>
          <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums dark:text-white">
            {formatCurrency(data.openPipelineValue, currency)}
          </div>
          <div className="text-[11px] text-slate-500">{data.openPipelineCount} active quotation(s)</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-[#faf8f4] p-3 dark:border-slate-700 dark:bg-slate-800/50">
          <div className="text-[10px] font-semibold text-slate-500 uppercase">Won Value</div>
          <div className="mt-1 font-mono text-base font-bold text-[#0f4c4a] tabular-nums dark:text-teal-300">
            {formatCurrency(data.wonValue, currency)}
          </div>
          <div className="text-[11px] text-slate-500">{data.wonCount} won / {data.convertedCount} converted</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-[#faf8f4] p-3 dark:border-slate-700 dark:bg-slate-800/50">
          <div className="text-[10px] font-semibold text-slate-500 uppercase">Win Rate (Decided)</div>
          <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums dark:text-white">
            {data.winRatePct ? `${data.winRatePct}%` : '—'}
          </div>
          <div className="text-[11px] text-slate-500">
            Overall conversion: {data.overallConversionRatePct ? `${data.overallConversionRatePct}%` : '—'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-[#faf8f4] p-3 dark:border-slate-700 dark:bg-slate-800/50">
          <div className="text-[10px] font-semibold text-slate-500 uppercase">Enquiry Intake</div>
          <div className="mt-1 font-mono text-base font-bold text-amber-700 tabular-nums dark:text-amber-400">
            {(data.enquiries?.newCount ?? 0) + (data.enquiries?.reviewingCount ?? 0)}
          </div>
          <div className="text-[11px] text-slate-500">
            {data.enquiries?.newCount ?? 0} new • {data.enquiries?.reviewingCount ?? 0} reviewing
          </div>
        </div>
      </div>

      {/* Funnel Stages */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {data.stages.map(s => (
          <div
            key={s.status}
            className="rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-700"
          >
            <div className="text-[10px] font-semibold text-slate-500 uppercase">{STAGE_LABEL[s.status] || s.status}</div>
            <div className="mt-1 text-base font-bold text-slate-900 tabular-nums dark:text-white">{s.count}</div>
            <div className="truncate font-mono text-[11px] text-slate-500 tabular-nums">
              {formatCurrency(s.value, currency)}
            </div>
          </div>
        ))}
      </div>

      {/* Period Comparison & Expiring Soon */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {data.periodComparison && (
          <div className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-700">
            <div className="mb-2 inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
              <TrendingUp className="h-3.5 w-3.5 text-[#0f4c4a]" />
              {data.periodComparison.windowDays}-Day Comparison
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-[10px] font-semibold text-slate-500 uppercase">
                  Current ({data.periodComparison.currentPeriod.startDate} → {data.periodComparison.currentPeriod.endDate})
                </div>
                <div className="mt-1 font-semibold">
                  {data.periodComparison.currentPeriod.totalQuotes} quotes • {data.periodComparison.currentPeriod.wonCount} won
                </div>
                <div className="font-mono text-[11px] text-[#0f4c4a] dark:text-teal-300">
                  {formatCurrency(data.periodComparison.currentPeriod.wonValue, currency)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold text-slate-500 uppercase">
                  Prior ({data.periodComparison.previousPeriod.startDate} → {data.periodComparison.previousPeriod.endDate})
                </div>
                <div className="mt-1 font-semibold">
                  {data.periodComparison.previousPeriod.totalQuotes} quotes • {data.periodComparison.previousPeriod.wonCount} won
                </div>
                <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                  {formatCurrency(data.periodComparison.previousPeriod.wonValue, currency)}
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-700">
          <div className="mb-2 inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
            <Clock className="h-3.5 w-3.5 text-amber-600" />
            Expiring Within {data.expiringSoonDays} Days ({data.expiringSoon.length})
          </div>
          {data.expiringSoon.length === 0 ? (
            <p className="text-[11px] text-slate-400">No open quotations expiring soon.</p>
          ) : (
            <div className="max-h-32 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
              {data.expiringSoon.map(q => (
                <div key={q.id} className="flex items-center justify-between gap-2 py-1.5">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenQuote?.(q.id)}
                      className="font-mono font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                    >
                      {q.quoteNumber}
                    </button>{' '}
                    <span className="truncate text-slate-600 dark:text-slate-300">{q.customerName}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge tone="warning">{q.validUntil}</StatusBadge>
                    <span className="font-mono tabular-nums">{formatCurrency(q.total, q.currencyCode || currency)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
