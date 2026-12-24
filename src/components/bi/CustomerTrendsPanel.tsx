import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Repeat, TrendingDown, TrendingUp, Users } from 'lucide-react';
import {
  biApi,
  CustomerIntelligenceReport,
  CustomerPurchasingTrendRow,
  CustomerPurchasingTrends,
} from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';
import { AnimatedCounter, AnimatedHorizontalBar } from '../animation';

const TREND_TONE: Record<CustomerPurchasingTrendRow['trend'], 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = {
  growing: 'success',
  new: 'info',
  stable: 'neutral',
  declining: 'warning',
  dormant: 'danger',
};

interface CustomerTrendsPanelProps {
  preset?: string;
  startDate?: string;
  endDate?: string;
  branchId?: string;
}

export const CustomerTrendsPanel: React.FC<CustomerTrendsPanelProps> = ({
  preset = 'fy',
  startDate,
  endDate,
  branchId,
}) => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [months, setMonths] = useState<number>(12);
  const [trendFilter, setTrendFilter] = useState<string>('all');
  const [data, setData] = useState<CustomerPurchasingTrends | null>(null);
  const [intel, setIntel] = useState<CustomerIntelligenceReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, ci] = await Promise.all([
        biApi.customerTrends(months),
        biApi.customerIntelligence
          ? biApi
              .customerIntelligence({
                preset,
                ...(preset === 'custom' && startDate && endDate ? { startDate, endDate } : {}),
                ...(branchId ? { branchId } : {}),
              })
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      setData(res);
      setIntel(ci);
    } catch (err: any) {
      setError(err?.message || 'Failed to load customer purchasing trends');
    } finally {
      setLoading(false);
    }
  }, [months, preset, startDate, endDate, branchId]);

  useEffect(() => {
    load();
  }, [load]);

  const rows = (data?.customers || []).filter(c =>
    trendFilter === 'all' ? true : c.trend === trendFilter
  );

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          animationIndex={0}
          label="Active Buyers"
          value={<AnimatedCounter value={Number(data?.summary.buyersInWindow ?? 0)} formatter={v => Math.round(v).toLocaleString()} />}
          hint={`of ${data?.summary.totalActiveCustomers ?? 0} active accounts (${months}m)`}
          icon={<Users className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={1}
          label="Repeat Buyer Rate"
          value={<AnimatedCounter value={Number(data?.summary.repeatBuyerRatePct ?? 0)} delayMs={70} formatter={v => `${v.toFixed(1)}%`} />}
          hint={`Avg order ${formatCurrency(Number(data?.summary.averageOrderValue || 0), currency)}`}
          icon={<Repeat className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={2}
          label="Growing / New"
          value={<AnimatedCounter value={Number(data?.summary.growingCount ?? 0)} delayMs={140} formatter={v => Math.round(v).toLocaleString()} />}
          hint={`Top customer share ${data?.summary.topCustomerConcentrationPct ?? '0.0'}%`}
          icon={<TrendingUp className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={3}
          label="Declining / Dormant"
          value={<AnimatedCounter value={Number(data?.summary.decliningOrDormantCount ?? 0)} delayMs={210} formatter={v => Math.round(v).toLocaleString()} />}
          hint="No recent orders or ≥15% spend drop"
          icon={<TrendingDown className="h-4 w-4" />}
          tone="amber"
          loading={loading && !data}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Revenue by Customer Segment"
          description="School, corporate, government, and individual purchasing mix."
          actions={
            <div className="flex items-center gap-2">
              <select
                aria-label="Customer trend lookback"
                value={months}
                onChange={e => setMonths(Number(e.target.value))}
                className="app-input w-auto py-1 text-xs"
              >
                <option value={6}>Last 6 Months</option>
                <option value={12}>Last 12 Months</option>
                <option value={24}>Last 24 Months</option>
              </select>
              <button
                type="button"
                onClick={load}
                disabled={loading}
                className="btn btn-secondary py-1 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          }
        >
          <div className="space-y-3">
            {(data?.bySegment || []).map((seg, idx) => (
              <div key={seg.segment} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium capitalize">
                    {seg.segment}{' '}
                    <span className="text-2xs text-slate-400">
                      ({seg.activeBuyers}/{seg.customerCount} active)
                    </span>
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatCurrency(Number(seg.totalRevenue), currency)} ·{' '}
                    <span className="text-emerald-600">{seg.marginPct}% GM</span>
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
                  <AnimatedHorizontalBar
                    className="h-full rounded-full bg-brand-600"
                    percent={Math.max(3, Number(seg.revenueSharePct))}
                    index={idx}
                  />
                </div>
              </div>
            ))}
            {(data?.bySegment || []).length === 0 && (
              <p className="py-4 text-center text-xs text-slate-500">No customer segment activity.</p>
            )}
          </div>
        </Panel>

        <Panel
          title="Monthly Buyer Retention"
          description="Total active buying accounts vs returning repeat accounts per month."
        >
          {(data?.monthlyActivity || []).length === 0 ? (
            <EmptyState title="No monthly activity" description="Posted invoices populate monthly buyer retention." />
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Month</th>
                    <th className="text-right">Active</th>
                    <th className="text-right">Repeat</th>
                    <th className="text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.monthlyActivity || []).map(m => (
                    <tr key={m.month}>
                      <td className="font-mono text-xs">{m.month}</td>
                      <td className="text-right font-mono tabular-nums">{m.activeCustomers}</td>
                      <td className="text-right font-mono tabular-nums text-emerald-600">
                        {m.repeatCustomers}
                      </td>
                      <td className="text-right font-mono font-semibold tabular-nums">
                        {formatCurrency(Number(m.revenue), currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      <Panel
        title="Customer Purchasing Cadence & Growth"
        description="Period-over-period spend momentum, average order value, and reorder cadence."
        actions={
          <select
            aria-label="Filter customer trend"
            value={trendFilter}
            onChange={e => setTrendFilter(e.target.value)}
            className="app-input w-auto py-1 text-xs"
          >
            <option value="all">All Trends</option>
            <option value="growing">Growing</option>
            <option value="new">New</option>
            <option value="stable">Stable</option>
            <option value="declining">Declining</option>
            <option value="dormant">Dormant</option>
          </select>
        }
      >
        {rows.length === 0 ? (
          <EmptyState title="No customers match filter" description="Adjust the trend filter or lookback period." />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Segment</th>
                  <th className="text-right">Orders</th>
                  <th className="text-right">Spend</th>
                  <th className="text-right">AOV</th>
                  <th className="text-right">Margin %</th>
                  <th className="text-right">Reorder Cadence</th>
                  <th className="text-right">Growth</th>
                  <th>Trend</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(c => (
                  <tr key={c.customerId}>
                    <td className="font-medium">{c.customerName}</td>
                    <td className="text-xs capitalize text-slate-500">{c.customerType}</td>
                    <td className="text-right font-mono tabular-nums">{c.invoiceCount}</td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {formatCurrency(Number(c.totalSpend), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(c.avgOrderValue), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">{c.marginPct}%</td>
                    <td className="text-right font-mono text-xs text-slate-500">
                      {c.avgReorderDays !== null ? `${c.avgReorderDays}d` : '—'}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {c.growthPct !== null ? `${Number(c.growthPct) >= 0 ? '+' : ''}${c.growthPct}%` : '—'}
                    </td>
                    <td>
                      <StatusBadge tone={TREND_TONE[c.trend]}>{c.trend}</StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {intel && (
        <Panel
          title="Customer Profitability, Advances & Payment Behaviour"
          description={`${intel.period.label} (${intel.period.startDate} to ${intel.period.endDate}). ${intel.policyNote}`}
        >
          {intel.customers.length === 0 ? (
            <EmptyState title="No customer invoices in period" description="Select another period or branch to inspect customer profitability and aging." />
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th className="text-right">Revenue</th>
                    <th className="text-right">COGS</th>
                    <th className="text-right">Gross Profit</th>
                    <th className="text-right">Credits/Disc</th>
                    <th className="text-right">Advances</th>
                    <th className="text-right">AR / Overdue</th>
                    <th className="text-right">Avg Delay</th>
                    <th>Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {intel.customers.map(c => (
                    <tr key={`intel-${c.customerId}`}>
                      <td>
                        <a href={c.drilldownRoute} className="font-medium hover:underline">
                          {c.customerName}
                        </a>
                        {!c.costCoverageComplete && (
                          <div className="text-[10px] text-amber-600">Partial cost attribution</div>
                        )}
                      </td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(c.invoicedRevenue, currency)}</td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(c.actualCogs, currency)}</td>
                      <td className="text-right font-mono font-semibold tabular-nums">
                        {formatCurrency(c.grossProfit, currency)}{' '}
                        <span className="text-[10px] text-slate-400">({c.grossMarginPct}%)</span>
                      </td>
                      <td className="text-right font-mono text-xs tabular-nums text-slate-500">
                        {formatCurrency(c.creditNotes + c.discounts, currency)}
                      </td>
                      <td className="text-right font-mono text-xs tabular-nums text-[#0f4c4a] dark:text-teal-300">
                        {formatCurrency(c.customerAdvances, currency)}
                      </td>
                      <td className="text-right font-mono text-xs tabular-nums">
                        {formatCurrency(c.outstandingBalance, currency)}
                        {c.overdueAmount > 0 && (
                          <div className="text-[10px] text-rose-600">
                            {formatCurrency(c.overdueAmount, currency)} overdue
                          </div>
                        )}
                      </td>
                      <td className="text-right font-mono text-xs tabular-nums">
                        {c.avgPaymentDelayDays !== null ? `${c.avgPaymentDelayDays}d` : '—'}
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {c.flags.map(f => (
                            <span key={f.code} title={f.reason}>
                              <StatusBadge tone={f.tone}>{f.label}</StatusBadge>
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
};

