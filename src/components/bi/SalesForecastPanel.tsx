import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, TrendingUp } from 'lucide-react';
import { biApi, SalesForecastReport } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { EmptyState, InlineAlert, Panel, StatusBadge } from '../common/ui';

interface SalesForecastPanelProps {
  branchId?: string;
}

export const SalesForecastPanel: React.FC<SalesForecastPanelProps> = ({ branchId }) => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const [horizonMonths, setHorizonMonths] = useState(3);
  const [data, setData] = useState<SalesForecastReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.salesForecast({
        horizonMonths,
        ...(branchId ? { branchId } : {}),
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load sales forecast');
    } finally {
      setLoading(false);
    }
  }, [horizonMonths, branchId]);

  useEffect(() => {
    load();
  }, [load]);

  const series = data?.forecast.series || [];
  const maxVal = Math.max(1, ...series.map(p => p.upperBound ?? p.value));

  return (
    <Panel
      title="Sales Funnel & Explainable Forecast"
      description={
        data
          ? data.forecast.methodologySummary
          : 'Deterministic monthly sales projection clearly separating historical actuals from forecast estimates.'
      }
      icon={<TrendingUp className="h-4 w-4 text-[#0f4c4a]" />}
      actions={
        <div className="flex items-center gap-2">
          <select
            aria-label="Sales forecast horizon"
            value={horizonMonths}
            onChange={e => setHorizonMonths(Number(e.target.value))}
            className="app-input w-auto py-1 text-xs"
          >
            <option value={3}>Next 3 Months</option>
            <option value={6}>Next 6 Months</option>
            <option value={12}>Next 12 Months</option>
          </select>
          <button type="button" onClick={load} disabled={loading} className="btn btn-secondary py-1 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      }
    >
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {data?.forecast.dataQualityWarning && (
        <div className="mb-3">
          <InlineAlert tone="warning">{data.forecast.dataQualityWarning}</InlineAlert>
        </div>
      )}

      {data && (
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]">
            <span className="text-slate-500">Quote → Order Conversion</span>
            <p className="font-mono text-sm font-bold">{data.funnel.quoteToOrderRatePct}%</p>
            <span className="text-[10px] text-slate-400">
              {data.funnel.quotesConverted}/{data.funnel.quotesTotal} quotes converted
            </span>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]">
            <span className="text-slate-500">Order → Fulfilled / Invoiced</span>
            <p className="font-mono text-sm font-bold">{data.funnel.orderToInvoiceRatePct}%</p>
            <span className="text-[10px] text-slate-400">
              {data.funnel.salesOrdersFulfilled}/{data.funnel.salesOrdersTotal} orders fulfilled
            </span>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]">
            <span className="text-slate-500">Historical Coverage</span>
            <p className="font-mono text-sm font-bold">{data.forecast.historicalPeriods} months</p>
            <span className="text-[10px] text-slate-400">
              Method: {data.forecast.method.replace(/_/g, ' ')}
            </span>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]">
            <span className="text-slate-500">Seasonality Detected</span>
            <p className="font-mono text-sm font-bold">
              {data.forecast.hasSeasonalPattern ? 'Yes (12+ mo)' : 'Insufficient history'}
            </p>
            <span className="text-[10px] text-slate-400">Explicitly estimated</span>
          </div>
        </div>
      )}

      {series.length === 0 ? (
        <EmptyState title="No historical sales data" description="Post invoices to establish historical sales actuals and forecasts." />
      ) : (
        <div className="space-y-2">
          {series.map(pt => {
            const isFc = pt.kind === 'forecast';
            return (
              <div key={`${pt.kind}-${pt.period}`} className="flex items-center gap-3 text-xs">
                <span className="w-16 shrink-0 font-mono text-slate-500">{pt.period}</span>
                <div className="w-16 shrink-0">
                  <StatusBadge tone={isFc ? 'warning' : 'success'}>
                    {isFc ? 'Forecast' : 'Actual'}
                  </StatusBadge>
                </div>
                <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
                  <div
                    className={`h-full rounded-full ${isFc ? 'bg-[#d99a1c]' : 'bg-[#0f4c4a]'}`}
                    style={{ width: `${Math.max(2, (pt.value / maxVal) * 100)}%` }}
                  />
                </div>
                <span className="w-28 shrink-0 text-right font-mono font-semibold tabular-nums">
                  {formatCurrency(pt.value, currency)}
                </span>
                <span className="hidden w-40 shrink-0 text-right font-mono text-[10px] text-slate-400 md:inline">
                  {pt.lowerBound !== null && pt.upperBound !== null
                    ? `${formatCurrency(pt.lowerBound, currency)} – ${formatCurrency(pt.upperBound, currency)}`
                    : '—'}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
};
