import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ClipboardList,
  Factory,
  Info,
  Package,
  RefreshCw,
  ShoppingCart,
  Truck,
} from 'lucide-react';
import { financeControlsApi } from '../../services/financeControlsApi';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, LoadingState, StatusBadge } from '../common/ui';

export interface OperationalControlSummaryPanelProps {
  initialStartDate?: string;
  initialEndDate?: string;
}

function ScopeTag({ label, tone = 'slate' }: { label: string; tone?: 'slate' | 'blue' | 'amber' | 'emerald' }) {
  const cls =
    tone === 'blue'
      ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900/60'
      : tone === 'amber'
      ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900/60'
      : tone === 'emerald'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900/60'
      : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${cls}`}>
      {label}
    </span>
  );
}

function MetricCard({
  label,
  value,
  sub,
  tag,
  tagTone,
  highlight,
}: {
  label: string;
  value: string | number;
  sub?: string;
  tag?: string;
  tagTone?: 'slate' | 'blue' | 'amber' | 'emerald';
  highlight?: 'danger' | 'warning' | 'success' | 'neutral';
}) {
  const border =
    highlight === 'danger'
      ? 'border-l-4 border-l-rose-500'
      : highlight === 'warning'
      ? 'border-l-4 border-l-amber-500'
      : highlight === 'success'
      ? 'border-l-4 border-l-emerald-500'
      : '';
  return (
    <div className={`rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 ${border}`}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          {label}
        </span>
        {tag && <ScopeTag label={tag} tone={tagTone} />}
      </div>
      <div className="mt-1.5 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-white">
        {value}
      </div>
      {sub && <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{sub}</div>}
    </div>
  );
}

export const OperationalControlSummaryPanel: React.FC<OperationalControlSummaryPanelProps> = ({
  initialStartDate = '',
  initialEndDate = '',
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [startDate, setStartDate] = useState(initialStartDate);
  const [endDate, setEndDate] = useState(initialEndDate);
  const [location, setLocation] = useState('');
  const [locations, setLocations] = useState<string[]>([]);
  const [data, setData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const report = await financeControlsApi.getOperationalControlSummary({
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        location: location || undefined,
      });
      setData(report);
    } catch (err: any) {
      setError(err?.message || 'Failed to load operational control summary.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, location]);

  useEffect(() => {
    commercialApi
      .listStockCountLocations()
      .then(setLocations)
      .catch(() => setLocations([]));
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const fmtMoney = (val: unknown) => formatCurrency(Number(val ?? 0), currency);
  const fmtQty = (val: unknown) =>
    Number(val ?? 0).toLocaleString(undefined, { maximumFractionDigits: 4 });

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="surface p-3.5 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
            Period From
          </label>
          <input
            type="date"
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
            className="app-input text-xs py-1.5"
            aria-label="Operational summary start date"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
            Period To
          </label>
          <input
            type="date"
            value={endDate}
            onChange={e => setEndDate(e.target.value)}
            className="app-input text-xs py-1.5"
            aria-label="Operational summary end date"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
            Alert Location
          </label>
          <select
            value={location}
            onChange={e => setLocation(e.target.value)}
            className="app-input text-xs py-1.5 min-w-[160px]"
            aria-label="Filter stock alerts by location"
          >
            <option value="">All locations</option>
            {locations.map(loc => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
          </select>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void loadSummary()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Summary
        </Button>
        {data && (
          <div className="ml-auto text-[11px] text-slate-500 dark:text-slate-400">
            As of <span className="font-mono font-semibold">{data.asOfDate}</span> · Period{' '}
            <span className="font-mono">{data.startDate}</span> →{' '}
            <span className="font-mono">{data.endDate}</span>
          </div>
        )}
      </div>

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {loading && !data ? (
        <LoadingState label="Computing operational control summary…" />
      ) : !data ? null : (
        <>
          {/* Reconciliation Status Banner */}
          {data.inventory.reconciled ? (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                    Inventory Subledger Reconciled to GL 1200
                  </div>
                  <div className="text-xs text-emerald-800/90 dark:text-emerald-300/90">
                    FIFO stock valuation ({fmtMoney(data.inventory.stockValueFifo)}) agrees with posted GL 1200 (
                    {fmtMoney(data.inventory.generalLedgerInventory)}). Difference: {fmtMoney(data.inventory.difference)}.
                  </div>
                </div>
              </div>
              <StatusBadge tone="success" showIcon>Reconciled</StatusBadge>
            </div>
          ) : (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/80 dark:bg-rose-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-bold text-rose-900 dark:text-rose-200">
                    Reconciliation Difference Detected — Do Not Treat as Confirmed Balance
                  </div>
                  <div className="text-xs text-rose-800 dark:text-rose-300">
                    FIFO inventory valuation is <strong className="font-mono">{fmtMoney(data.inventory.stockValueFifo)}</strong>{' '}
                    while posted GL 1200 is <strong className="font-mono">{fmtMoney(data.inventory.generalLedgerInventory)}</strong>.{' '}
                    Unreconciled difference: <strong className="font-mono">{fmtMoney(data.inventory.difference)}</strong>.
                    Investigate historical journals, unlinked COGS postings, or pending stock counts before closing the period.
                  </div>
                </div>
              </div>
              <StatusBadge tone="danger" showIcon>Variance Detected</StatusBadge>
            </div>
          )}

          {/* Legend distinguishing Actual / Pending / Reconciliation / Data Scope */}
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-slate-400 px-1">
            <Info className="h-3.5 w-3.5 shrink-0" />
            <span>Badge key:</span>
            <ScopeTag label="Actual (Posted GL)" tone="emerald" />
            <ScopeTag label="Pending / In-Flight" tone="amber" />
            <ScopeTag label="Period-Filtered" tone="blue" />
            <ScopeTag label="As-of Snapshot" tone="slate" />
          </div>

          {/* 1. Inventory & FIFO Reconciliation */}
          <section className="surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-blue-600" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Inventory &amp; FIFO Reconciliation
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCurrentView('inventory-operations')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                Open Inventory Operations / Stock Counts
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                label="FIFO Subledger Valuation"
                value={fmtMoney(data.inventory.stockValueFifo)}
                sub="Company-wide active lot valuation"
                tag="As-of Snapshot"
                tagTone="slate"
              />
              <MetricCard
                label="GL 1200 Inventory Balance"
                value={fmtMoney(data.inventory.generalLedgerInventory)}
                sub="Posted general ledger asset balance"
                tag="Actual (Posted GL)"
                tagTone="emerald"
              />
              <MetricCard
                label="FIFO vs GL Difference"
                value={fmtMoney(data.inventory.difference)}
                sub={data.inventory.reconciled ? 'Balanced to 4 decimals' : 'Requires reconciliation investigation'}
                tag={data.inventory.reconciled ? 'Balanced' : 'Reconciliation Gap'}
                tagTone={data.inventory.reconciled ? 'emerald' : 'amber'}
                highlight={data.inventory.reconciled ? 'success' : 'danger'}
              />
              <MetricCard
                label="Stock In Transit"
                value={`${data.inventory.inTransitTransferCount} transfers`}
                sub={`Qty in transit: ${fmtQty(data.inventory.inTransitQty)} (company-wide)`}
                tag="Pending / In-Flight"
                tagTone="amber"
              />
              <MetricCard
                label="Low Stock Alerts"
                value={data.inventory.lowStockCount}
                sub={data.location ? `Filtered to ${data.location}` : 'All locations'}
                tag={data.location ? `Loc: ${data.location}` : 'As-of Snapshot'}
                tagTone="slate"
                highlight={data.inventory.lowStockCount > 0 ? 'warning' : 'neutral'}
              />
              <MetricCard
                label="Out of Stock Items"
                value={data.inventory.outOfStockCount}
                sub={data.location ? `Filtered to ${data.location}` : 'Items with reorder point > 0'}
                tag={data.location ? `Loc: ${data.location}` : 'As-of Snapshot'}
                tagTone="slate"
                highlight={data.inventory.outOfStockCount > 0 ? 'danger' : 'neutral'}
              />
              <MetricCard
                label="Slow-Moving Inventory"
                value={data.inventory.slowMovingItemCount}
                sub="On hand > 0 with no movement in 90 days (company-wide)"
                tag="As-of Snapshot"
                tagTone="slate"
                highlight={data.inventory.slowMovingItemCount > 0 ? 'warning' : 'neutral'}
              />
            </div>
          </section>

          {/* 2. Purchasing & GRNI */}
          <section className="surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Purchasing &amp; Goods Received Not Invoiced (GRNI)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCurrentView('purchase-orders')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                Open Purchase Orders
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <MetricCard
                label="Open Requisitions"
                value={data.purchasing.openRequisitionCount}
                sub="Draft, submitted, or approved"
                tag="Pending / In-Flight"
                tagTone="amber"
              />
              <MetricCard
                label="Open Purchase Orders"
                value={data.purchasing.openPoCount}
                sub="Open, sent, approved, or partial"
                tag="Pending / In-Flight"
                tagTone="amber"
              />
              <MetricCard
                label="Delayed POs"
                value={data.purchasing.delayedPoCount}
                sub="Expected date before today"
                tag="Pending / In-Flight"
                tagTone="amber"
                highlight={data.purchasing.delayedPoCount > 0 ? 'danger' : 'neutral'}
              />
              <MetricCard
                label="Partially Received POs"
                value={data.purchasing.partiallyReceivedPoCount}
                sub="Awaiting remaining goods receipt"
                tag="Pending / In-Flight"
                tagTone="amber"
              />
              <MetricCard
                label="GRNI Balance (GL 2055)"
                value={fmtMoney(data.purchasing.grniBalance)}
                sub="Goods received not yet billed"
                tag="Actual (Posted GL)"
                tagTone="emerald"
              />
            </div>
          </section>

          {/* 3. Production, WIP, Spoilage & Reprints */}
          <section className="surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Factory className="h-4 w-4 text-amber-600" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Production, Work in Progress, Spoilage &amp; Reprints
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCurrentView('production-schedule')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                Open Production Schedule
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                label="Active Production Jobs"
                value={data.production.activeJobCount}
                sub="Draft through finishing"
                tag="Pending / In-Flight"
                tagTone="amber"
              />
              <MetricCard
                label="QC-Pending Jobs"
                value={data.production.pendingQcCount}
                sub={`${data.production.completedUnapprovedCount} with produced > QC-approved qty`}
                tag="Pending / In-Flight"
                tagTone="amber"
                highlight={data.production.pendingQcCount > 0 ? 'warning' : 'neutral'}
              />
              <MetricCard
                label="WIP Balance (GL 1250)"
                value={fmtMoney(data.production.wipBalance)}
                sub="Posted work-in-progress control balance"
                tag="Actual (Posted GL)"
                tagTone="emerald"
              />
              <MetricCard
                label="Period Spoilage (GL 5100)"
                value={fmtMoney(data.production.periodSpoilageCost)}
                sub={`Recorded waste qty: ${fmtQty(data.production.periodMaterialWasteQty)}`}
                tag="Period-Filtered"
                tagTone="blue"
                highlight={Number(data.production.periodSpoilageCost) > 0 ? 'warning' : 'neutral'}
              />
              <MetricCard
                label="Period Reprints"
                value={data.production.reprintCount}
                sub={`${data.production.internalErrorReprintCount} internal error · ${data.production.customerChargedReprintCount} customer-charged`}
                tag="Period-Filtered"
                tagTone="blue"
                highlight={data.production.internalErrorReprintCount > 0 ? 'warning' : 'neutral'}
              />
            </div>
          </section>

          {/* 4. Delivery & Disputes */}
          <section className="surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Truck className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Delivery Status &amp; Open Disputes
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCurrentView('delivery-notes')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                Open Delivery Notes &amp; Disputes
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                label="Awaiting Dispatch"
                value={data.delivery.awaitingDispatchCount}
                sub="Prepared delivery notes"
                tag="Pending / In-Flight"
                tagTone="amber"
              />
              <MetricCard
                label="In Transit"
                value={data.delivery.inTransitCount}
                sub="Dispatched awaiting signed POD"
                tag="Pending / In-Flight"
                tagTone="amber"
              />
              <MetricCard
                label="Confirmed Delivered (POD)"
                value={data.delivery.confirmedDeliveredCount}
                sub="Delivered with verified proof record"
                tag="As-of Snapshot"
                tagTone="slate"
                highlight="success"
              />
              <MetricCard
                label="Open Delivery Disputes"
                value={data.delivery.openDisputeCount}
                sub={`Disputed qty: ${fmtQty(data.delivery.totalDisputedQty)}`}
                tag="Pending / In-Flight"
                tagTone="amber"
                highlight={data.delivery.openDisputeCount > 0 ? 'danger' : 'neutral'}
              />
            </div>
          </section>

          {/* Data Scope & Limitations Footer */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3 text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
              <ClipboardList className="h-3.5 w-3.5" />
              Reporting Scope &amp; Data Completeness Notes
            </div>
            <ul className="list-disc pl-5 space-y-0.5">
              <li>
                <strong>Period filters</strong> apply to Spoilage (GL 5100), Material Waste Qty, and Reprint counts.
                GL 1200, GL 1250 (WIP), GL 2055 (GRNI), PO counts, Active/QC jobs, Delivery statuses, and Disputes reflect live as-of snapshots.
              </li>
              <li>
                <strong>Location filter</strong> narrows Low Stock and Out of Stock alert counts. FIFO valuation, GL balances,
                in-transit transfers, and slow-moving item counts remain company-wide because GL accounts and transfer headers are not scoped to a single bin.
              </li>
              <li>
                <strong>Estimated values:</strong> this endpoint reports posted ledger balances and recorded operational quantities only; no unverified estimates are synthesized client-side.
              </li>
            </ul>
          </div>
        </>
      )}
    </div>
  );
};

export default OperationalControlSummaryPanel;
