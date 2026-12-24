import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Repeat, Users, TrendingDown, Sparkles } from 'lucide-react';
import { biApi, CustomerRetentionAndGrowthReport } from '../../services/v2Api';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';

interface Props {
  currency: string;
  branchId?: string;
}

export const CustomerRetentionPanel: React.FC<Props> = ({ currency, branchId }) => {
  const [data, setData] = useState<CustomerRetentionAndGrowthReport | null>(null);
  const [inactiveDays, setInactiveDays] = useState(90);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.customerRetention({
        inactiveDays,
        ...(branchId ? { branchId } : {}),
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load customer retention intelligence');
    } finally {
      setLoading(false);
    }
  }, [inactiveDays, branchId]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-slate-600 dark:text-slate-300">Inactive threshold:</span>
          <select
            value={inactiveDays}
            onChange={e => setInactiveDays(Number(e.target.value))}
            className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800 sm:w-auto dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
            <option value={120}>120 days</option>
            <option value={180}>180 days</option>
          </select>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {data && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Repeat Customer Rate"
              value={data.summary.repeatRatePct ? `${data.summary.repeatRatePct}%` : '—'}
              hint={`${data.summary.repeatCustomers} of ${data.summary.activeOrderingCustomers} ordering customers`}
              icon={<Repeat className="h-4 w-4 text-teal-700" />}
            />
            <StatCard
              label="90-Day Retention"
              value={data.summary.retentionRate90dPct ? `${data.summary.retentionRate90dPct}%` : '—'}
              hint="Prior 90d buyers ordering again"
              icon={<Users className="h-4 w-4 text-teal-700" />}
            />
            <StatCard
              label="Avg Order Value"
              value={formatCurrency(data.summary.averageOrderValue, currency)}
              hint={`Net lifetime rev ${formatCurrency(data.summary.totalLifetimeRevenue, currency)}`}
              icon={<Sparkles className="h-4 w-4 text-amber-600" />}
            />
            <StatCard
              label="Open Quote Opps"
              value={String(data.summary.openQuoteOpportunitiesCount)}
              hint={formatCurrency(data.summary.openQuoteOpportunitiesValue, currency)}
              icon={<TrendingDown className="h-4 w-4 text-amber-600" />}
            />
          </div>

          <Panel
            title="Sales by product category"
            description="Authoritative posted non-voided invoice lines grouped by item type."
          >
            {data.salesByProductCategory.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500">No posted sales lines yet.</p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {data.salesByProductCategory.map(c => (
                  <div
                    key={c.itemType}
                    className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-700 dark:bg-slate-800/50"
                  >
                    <div className="text-[11px] font-semibold text-slate-500 uppercase">
                      {c.itemType.replace(/_/g, ' ')}
                    </div>
                    <div className="mt-1 font-mono text-sm font-bold text-slate-900 tabular-nums dark:text-white">
                      {formatCurrency(c.revenue, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500">{c.invoiceLines} invoice line(s)</div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel
            title="Customer retention & follow-up opportunities"
            description={data.lifetimeRevenueDefinition}
          >
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th className="text-right">Orders</th>
                    <th className="text-right">Lifetime Net</th>
                    <th className="text-right">AOV</th>
                    <th className="text-right">90d / Prev</th>
                    <th>Status</th>
                    <th>Draft Recommendation</th>
                  </tr>
                </thead>
                <tbody>
                  {data.customers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-xs text-slate-500">
                        No active customer ordering activity yet.
                      </td>
                    </tr>
                  ) : (
                    data.customers.map(c => (
                      <tr key={c.customerId}>
                        <td className="font-medium">{c.companyName}</td>
                        <td className="text-right tabular-nums">{c.totalOrders}</td>
                        <td className="text-right font-mono tabular-nums">
                          {formatCurrency(c.lifetimeRevenue, currency)}
                        </td>
                        <td className="text-right font-mono tabular-nums">
                          {formatCurrency(c.averageOrderValue, currency)}
                        </td>
                        <td className="text-right font-mono tabular-nums">
                          {c.ordersLast90d} / {c.ordersPrev90d}
                        </td>
                        <td>
                          {c.isInactive ? (
                            <StatusBadge tone="warning">Inactive {c.daysSinceLastOrder}d</StatusBadge>
                          ) : c.isDecliningFrequency ? (
                            <StatusBadge tone="warning">Declining</StatusBadge>
                          ) : c.isRepeatCustomer ? (
                            <StatusBadge tone="success">Repeat</StatusBadge>
                          ) : (
                            <StatusBadge tone="neutral">Active</StatusBadge>
                          )}
                        </td>
                        <td className="text-xs text-slate-600 dark:text-slate-300">
                          {c.recommendedDraftAction || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-[11px] text-slate-500">{data.governanceNote}</p>
          </Panel>
        </>
      )}
    </div>
  );
};
