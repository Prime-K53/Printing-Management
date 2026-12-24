import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, Package, RefreshCw } from 'lucide-react';
import { biApi, StockInvestmentReport } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';

export const StockIntelligencePanel: React.FC = () => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const [data, setData] = useState<StockInvestmentReport | null>(null);
  const [filter, setFilter] = useState<'all' | 'reorder' | 'slow' | 'overstock'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.stockIntelligence();
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load stock investment intelligence');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const rows = (data?.items || []).filter(it => {
    if (filter === 'reorder') return it.needsReorder;
    if (filter === 'slow') return it.isSlowMoving;
    if (filter === 'overstock') return it.isOverstocked;
    return true;
  });

  const exportCsv = () => {
    if (!data) return;
    downloadSafeCsv(
      `prime-stock-intelligence-${data.asOfDate}.csv`,
      [
        'SKU',
        'Item',
        'Type',
        'Category',
        'On Hand',
        'Reserved',
        'Available',
        'Reorder Pt',
        'Incoming PO',
        'Suggested Qty',
        'Unit Cost',
        'FIFO Value',
        'Days Since Move',
      ],
      rows.map(r => [
        r.sku,
        r.name,
        r.itemType,
        r.categoryName,
        r.onHand,
        r.reservedQty,
        r.availableQty,
        r.reorderPoint,
        r.incomingPoQty,
        r.suggestedReorderQty,
        r.unitCost,
        r.fifoValue,
        r.daysSinceMovement ?? 'No movement',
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

      {data && (
        <InlineAlert tone="info">
          {data.reorderPolicyNote}
          {!data.totals.fifoIsReconciled && (
            <span className="ml-2 font-semibold text-amber-800 dark:text-amber-300">
              Subledger/GL variance: {formatCurrency(Number(data.totals.fifoGlVariance), currency)}
            </span>
          )}
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total Stock Value (FIFO)"
          value={formatCurrency(data?.totals.totalValue || 0, currency)}
          hint={data?.totals.fifoIsReconciled ? 'Reconciled with GL' : 'Check FIFO reconciliation'}
          icon={<Package className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          label="Raw Material Investment"
          value={formatCurrency(data?.totals.rawMaterialValue || 0, currency)}
          hint="Paper, toner & finishing stock"
          icon={<Package className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          label="Finished & Stationery"
          value={formatCurrency((data?.totals.finishedGoodsValue || 0) + (data?.totals.stationeryValue || 0), currency)}
          hint={`FG ${formatCurrency(data?.totals.finishedGoodsValue || 0, currency)} · Stat. ${formatCurrency(data?.totals.stationeryValue || 0, currency)}`}
          icon={<Package className="h-4 w-4" />}
          tone="neutral"
          loading={loading && !data}
        />
        <StatCard
          label="Reserved Stock Value"
          value={formatCurrency(data?.totals.reservedValueEstimate || 0, currency)}
          hint="Committed to active jobs (not free)"
          icon={<AlertTriangle className="h-4 w-4" />}
          tone="amber"
          loading={loading && !data}
        />
      </div>

      {data && data.expiringLots.length > 0 && (
        <Panel title="Expiring FIFO Lots (Next 90 Days)" icon={<AlertTriangle className="h-4 w-4 text-amber-600" />}>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Lot #</th>
                  <th>Expiry Date</th>
                  <th className="text-right">Days Left</th>
                  <th className="text-right">Qty On Hand</th>
                </tr>
              </thead>
              <tbody>
                {data.expiringLots.map(l => (
                  <tr key={l.lotId}>
                    <td className="font-medium">{l.itemName}</td>
                    <td className="font-mono text-xs">{l.lotNumber}</td>
                    <td className="font-mono text-xs">{l.expiryDate}</td>
                    <td className="text-right font-mono">{l.daysToExpiry}d</td>
                    <td className="text-right font-mono">{l.qtyOnHand}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Panel
        title="Inventory Investment, Reserved vs Available & Reorder"
        description="Advisory reorder quantities consider reserved stock and open incoming purchase orders."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter stock intelligence"
              value={filter}
              onChange={e => setFilter(e.target.value as any)}
              className="app-input w-auto py-1 text-xs"
            >
              <option value="all">All Active Stock</option>
              <option value="reorder">Needs Reorder</option>
              <option value="slow">Slow-Moving (&ge;90d)</option>
              <option value="overstock">Overstocked (&gt;3x RoP)</option>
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
          <EmptyState title="No items match filter" description="Switch the filter to see all active stock items." />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="text-right">On Hand</th>
                  <th className="text-right">Reserved</th>
                  <th className="text-right">Available</th>
                  <th className="text-right">RoP / PO</th>
                  <th className="text-right">Sugg. Qty</th>
                  <th className="text-right">FIFO Value</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(it => (
                  <tr key={it.itemId}>
                    <td>
                      <a href={it.drilldownRoute} className="font-medium hover:underline">
                        {it.name}
                      </a>
                      <div className="font-mono text-[10px] text-slate-400">
                        {it.sku} · {it.categoryName}
                      </div>
                    </td>
                    <td className="text-right font-mono tabular-nums">{it.onHand}</td>
                    <td className="text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{it.reservedQty}</td>
                    <td className="text-right font-mono font-semibold tabular-nums">{it.availableQty}</td>
                    <td className="text-right font-mono text-xs text-slate-500">
                      {it.reorderPoint} / +{it.incomingPoQty}
                    </td>
                    <td className="text-right font-mono font-semibold tabular-nums text-[#0f4c4a] dark:text-teal-300">
                      {it.suggestedReorderQty > 0 ? it.suggestedReorderQty : '—'}
                    </td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {formatCurrency(it.fifoValue, currency)}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {it.needsReorder && <StatusBadge tone="danger">Reorder</StatusBadge>}
                        {it.isSlowMoving && (
                          <StatusBadge tone="warning">
                            {it.isStrategicRawMaterial ? 'Strategic / Slow' : 'Slow-Moving'}
                          </StatusBadge>
                        )}
                        {it.isOverstocked && <StatusBadge tone="info">Overstock</StatusBadge>}
                        {!it.needsReorder && !it.isSlowMoving && !it.isOverstocked && (
                          <StatusBadge tone="success">Healthy</StatusBadge>
                        )}
                      </div>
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
