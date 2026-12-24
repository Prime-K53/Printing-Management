import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, Package, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { biApi, ProductProfitabilityReport } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';

interface ProductProfitabilityPanelProps {
  preset: string;
  startDate?: string;
  endDate?: string;
  branchId?: string;
}

export const ProductProfitabilityPanel: React.FC<ProductProfitabilityPanelProps> = ({
  preset,
  startDate,
  endDate,
  branchId,
}) => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const [data, setData] = useState<ProductProfitabilityReport | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.productProfitability({
        preset,
        ...(preset === 'custom' && startDate && endDate ? { startDate, endDate } : {}),
        ...(branchId ? { branchId } : {}),
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load product profitability');
    } finally {
      setLoading(false);
    }
  }, [preset, startDate, endDate, branchId]);

  useEffect(() => {
    load();
  }, [load]);

  const rows = (data?.items || []).filter(it => (typeFilter === 'all' ? true : it.itemType === typeFilter));

  const exportCsv = () => {
    if (!data) return;
    downloadSafeCsv(
      `prime-product-profitability-${data.period.startDate}-${data.period.endDate}.csv`,
      [
        'SKU',
        'Item',
        'Type',
        'Units Sold',
        'Revenue',
        'Discounts',
        'Returns',
        'COGS',
        'Wastage/Reprint',
        'Labour/Machine',
        'Gross Profit',
        'GM %',
        'Net Contribution',
      ],
      rows.map(r => [
        r.sku,
        r.name,
        r.itemType,
        r.unitsSold,
        r.salesRevenue,
        r.discounts,
        r.returns,
        r.actualMaterialAndCogs,
        r.wastageAndReprintCost,
        r.directLabourAndMachineCost,
        r.grossProfit,
        r.grossMarginPct,
        r.netContribution,
      ])
    );
  };

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Net Product Revenue"
          value={formatCurrency(data?.summary.totalRevenueNumber || 0, currency)}
          hint={data?.period.label || ''}
          icon={<TrendingUp className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          label="Actual Material & COGS"
          value={formatCurrency(data?.summary.totalCogsNumber || 0, currency)}
          hint="Posted invoice & FIFO cost basis"
          icon={<Package className="h-4 w-4" />}
          tone="neutral"
          loading={loading && !data}
        />
        <StatCard
          label="Gross Profit"
          value={formatCurrency(data?.summary.totalGrossProfitNumber || 0, currency)}
          hint={`${data?.summary.overallMarginPct || '0.00'}% margin`}
          icon={<TrendingUp className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          label="Wastage & Reprint Cost"
          value={formatCurrency(data?.summary.totalWastageAndReprintNumber || 0, currency)}
          hint="Attributable production waste"
          icon={<AlertTriangle className="h-4 w-4" />}
          tone="amber"
          loading={loading && !data}
        />
      </div>

      {data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Panel title="Loss-Making & Low Margin" icon={<TrendingDown className="h-4 w-4 text-rose-600" />}>
            <div className="space-y-2 text-xs">
              {data.insights.lossMaking.length === 0 && data.insights.lowMargin.length === 0 ? (
                <p className="text-slate-500">No loss-making or sub-20% margin items in this period.</p>
              ) : (
                <>
                  {data.insights.lossMaking.map(i => (
                    <a key={`loss-${i.itemId}`} href={i.drilldownRoute} className="flex justify-between rounded bg-rose-50 px-2.5 py-1.5 text-rose-800 hover:bg-rose-100 dark:bg-rose-950/30 dark:text-rose-300">
                      <span className="truncate font-medium">{i.name}</span>
                      <span className="font-mono">{formatCurrency(i.netContribution, currency)}</span>
                    </a>
                  ))}
                  {data.insights.lowMargin.map(i => (
                    <a key={`low-${i.itemId}`} href={i.drilldownRoute} className="flex justify-between rounded bg-amber-50 px-2.5 py-1.5 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/30 dark:text-amber-300">
                      <span className="truncate">{i.name}</span>
                      <span className="font-mono">{i.marginPct}% GM</span>
                    </a>
                  ))}
                </>
              )}
            </div>
          </Panel>

          <Panel title="Rising Costs & Falling Sales" icon={<AlertTriangle className="h-4 w-4 text-[#d99a1c]" />}>
            <div className="space-y-2 text-xs">
              {data.insights.increasingCosts.length === 0 && data.insights.fallingSales.length === 0 ? (
                <p className="text-slate-500">No sharp cost spikes (&gt;10%) or sales drops (&gt;20%) vs prior period.</p>
              ) : (
                <>
                  {data.insights.increasingCosts.map(i => (
                    <a key={`cost-${i.itemId}`} href={i.drilldownRoute} className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5 hover:bg-slate-100 dark:bg-white/[0.04]">
                      <span className="truncate">{i.name} (cost ↑)</span>
                      <span className="font-mono text-rose-600">{formatCurrency(i.currentUnitCost, currency)}</span>
                    </a>
                  ))}
                  {data.insights.fallingSales.map(i => (
                    <a key={`fall-${i.itemId}`} href={i.drilldownRoute} className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5 hover:bg-slate-100 dark:bg-white/[0.04]">
                      <span className="truncate">{i.name} (sales ↓)</span>
                      <span className="font-mono text-amber-700">{formatCurrency(i.currentRevenue, currency)}</span>
                    </a>
                  ))}
                </>
              )}
            </div>
          </Panel>

          <Panel title="Mix by Product Type" icon={<Package className="h-4 w-4 text-[#0f4c4a]" />}>
            <div className="space-y-2 text-xs">
              {data.byItemType.map(t => (
                <div key={t.itemType} className="flex items-center justify-between rounded bg-slate-50 px-2.5 py-1.5 dark:bg-white/[0.04]">
                  <span className="capitalize">
                    {t.itemType.replace('_', ' ')} <span className="text-slate-400">({t.itemCount})</span>
                  </span>
                  <span className="font-mono font-semibold">
                    {formatCurrency(t.revenue, currency)} · {t.marginPct}%
                  </span>
                </div>
              ))}
              {data.byItemType.length === 0 && <p className="text-slate-500">No posted product sales in period.</p>}
            </div>
          </Panel>
        </div>
      )}

      <Panel
        title="Product & Service Profitability Detail"
        description="Includes prorated discounts, credit-memo returns, actual material/COGS, and linked production waste/reprints."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter product type"
              value={typeFilter}
              onChange={e => setTypeFilter(e.target.value)}
              className="app-input w-auto py-1 text-xs"
            >
              <option value="all">All Types</option>
              <option value="printed_product">Printed Products</option>
              <option value="stationery">Stationery</option>
              <option value="printing_service">Services</option>
              <option value="raw_material">Raw Materials</option>
            </select>
            <button type="button" onClick={exportCsv} disabled={!rows.length} className="btn btn-secondary py-1 text-xs">
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
            <button type="button" onClick={load} disabled={loading} className="btn btn-secondary py-1 text-xs">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      >
        {rows.length === 0 && !loading ? (
          <EmptyState title="No profitability records" description="Post invoices for this period and branch filter to populate profitability." />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Type</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Revenue</th>
                  <th className="text-right">Disc / Ret</th>
                  <th className="text-right">COGS</th>
                  <th className="text-right">Waste/Lab</th>
                  <th className="text-right">Gross Profit</th>
                  <th className="text-right">GM %</th>
                  <th className="text-right">Net Contrib.</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.itemId}>
                    <td>
                      <a href={r.drilldownRoute} className="font-medium hover:underline">
                        {r.name}
                      </a>
                      <div className="font-mono text-[10px] text-slate-400">{r.sku}</div>
                    </td>
                    <td>
                      <StatusBadge tone="neutral">{r.itemType.replace('_', ' ')}</StatusBadge>
                    </td>
                    <td className="text-right font-mono tabular-nums">{r.unitsSold}</td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(r.salesRevenueNumber, currency)}</td>
                    <td className="text-right font-mono text-xs tabular-nums text-slate-500">
                      {formatCurrency(r.discountsNumber + r.returnsNumber, currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(r.actualMaterialAndCogsNumber, currency)}</td>
                    <td className="text-right font-mono text-xs tabular-nums text-amber-700 dark:text-amber-400">
                      {formatCurrency(r.wastageAndReprintCostNumber + r.directLabourAndMachineCostNumber, currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(r.grossProfitNumber, currency)}</td>
                    <td className="text-right font-mono tabular-nums">{r.grossMarginPct}%</td>
                    <td
                      className={`text-right font-mono font-semibold tabular-nums ${
                        r.netContributionNumber < 0 ? 'text-rose-600' : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {formatCurrency(r.netContributionNumber, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};
