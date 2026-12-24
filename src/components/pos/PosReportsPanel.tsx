import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Printer,
  RefreshCw,
} from 'lucide-react';
import {
  smartOpsApi,
  type ApiPosReportCashDrawer,
  type ApiPosReportSalesSummary,
  type ApiPosReportTenderRow,
  type ApiPosXReport,
  type ApiPosYReport,
  type ApiPosZReport,
} from '../../services/smartOpsApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, Panel, StatusBadge, type Tone } from '../common/ui';

type ReportTab = 'X' | 'Z' | 'Y';

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysIso(baseIso: string, delta: number): string {
  const dt = new Date(`${baseIso}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function startOfMonthIso(baseIso: string): string {
  return `${baseIso.slice(0, 7)}-01`;
}

function lastMonthRange(): { startDate: string; endDate: string } {
  const now = new Date();
  const firstPrev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const lastPrev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  return {
    startDate: firstPrev.toISOString().slice(0, 10),
    endDate: lastPrev.toISOString().slice(0, 10),
  };
}

function formatDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function varianceTone(status: string): Tone {
  if (status === 'balanced') return 'success';
  if (status === 'short') return 'danger';
  if (status === 'over') return 'warning';
  return 'info';
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

function downloadCsv(filename: string, rows: Array<Array<unknown>>) {
  const csv = rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export interface PosReportsPanelProps {
  /** Compact mode when embedded inside the POS Terminal modal. */
  compact?: boolean;
  initialTab?: ReportTab;
}

export const PosReportsPanel: React.FC<PosReportsPanelProps> = ({
  compact = false,
  initialTab = 'X',
}) => {
  const { companyProfile } = useAccounting();
  const [activeTab, setActiveTab] = useState<ReportTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // X report filters/data
  const [xShiftId, setXShiftId] = useState<string>('');
  const [xReport, setXReport] = useState<ApiPosXReport | null>(null);

  // Z report filters/data
  const [zDate, setZDate] = useState<string>(todayIso());
  const [zShiftId, setZShiftId] = useState<string>('');
  const [zReport, setZReport] = useState<ApiPosZReport | null>(null);

  // Y report filters/data
  const [yStart, setYStart] = useState<string>(() => addDaysIso(todayIso(), -6));
  const [yEnd, setYEnd] = useState<string>(todayIso());
  const [yReport, setYReport] = useState<ApiPosYReport | null>(null);

  const loadActive = useCallback(
    async (tab: ReportTab = activeTab) => {
      setLoading(true);
      setError(null);
      try {
        if (tab === 'X') {
          const idNum = xShiftId ? Number(xShiftId) : undefined;
          const res = await smartOpsApi.getPosXReport(idNum && idNum > 0 ? idNum : undefined);
          setXReport(res);
        } else if (tab === 'Z') {
          const idNum = zShiftId ? Number(zShiftId) : undefined;
          const res = await smartOpsApi.getPosZReport({
            date: zDate || undefined,
            shiftId: idNum && idNum > 0 ? idNum : undefined,
          });
          setZReport(res);
        } else {
          if (yStart && yEnd && yStart > yEnd) {
            setError('Start date must be on or before end date.');
            setLoading(false);
            return;
          }
          const res = await smartOpsApi.getPosYReport({
            startDate: yStart || undefined,
            endDate: yEnd || undefined,
          });
          setYReport(res);
        }
      } catch (err: any) {
        setError(err?.message || `Failed to load ${tab} report`);
      } finally {
        setLoading(false);
      }
    },
    [activeTab, xShiftId, zDate, zShiftId, yStart, yEnd]
  );

  useEffect(() => {
    void loadActive(activeTab);
  }, [activeTab, xShiftId, zDate, zShiftId, yStart, yEnd, loadActive]);

  const currency =
    (activeTab === 'X' ? xReport?.currencyCode : activeTab === 'Z' ? zReport?.currencyCode : yReport?.currencyCode) ||
    companyProfile?.currency ||
    'MWK';
  const fmt = (val: number | null | undefined) => formatCurrency(Number(val || 0), currency);

  const handleExportCsv = () => {
    const activeReport = activeTab === 'X' ? xReport : activeTab === 'Z' ? zReport : yReport;
    if (!activeReport) return;
    const rows: Array<Array<unknown>> = [
      [`POS ${activeReport.reportType} Report`, activeReport.reportNumber],
      ['Company', activeReport.companyName],
      ['Generated At', activeReport.generatedAt],
    ];
    if (activeTab === 'X' && xReport?.shift) {
      rows.push(['Shift ID', xReport.shift.id], ['Cashier', xReport.shift.cashierName], ['Status', xReport.shift.status]);
    }
    if (activeTab === 'Z' && zReport) {
      rows.push(['Business Date', zReport.reportDate], ['Fully Closed', zReport.isFullyClosed ? 'Yes' : 'No']);
    }
    if (activeTab === 'Y' && yReport) {
      rows.push(['Period', `${yReport.startDate} to ${yReport.endDate}`], ['Days', yReport.daysInRange]);
    }
    rows.push([]);
    rows.push(['Metric', 'Value']);
    rows.push(['Completed Orders', activeReport.summary.completedCount]);
    rows.push(['Voided Orders', activeReport.summary.voidedCount]);
    rows.push(['Voided Total', activeReport.summary.voidedTotal.toFixed(2)]);
    rows.push(['Refunded Orders', activeReport.summary.refundedCount]);
    rows.push(['Refunded Total', activeReport.summary.refundedTotal.toFixed(2)]);
    rows.push(['Gross Sales', activeReport.summary.grossSales.toFixed(2)]);
    rows.push(['Promo Discounts', activeReport.summary.promoDiscounts.toFixed(2)]);
    rows.push(['Referral Discounts', activeReport.summary.referralDiscounts.toFixed(2)]);
    rows.push(['Total Discounts', activeReport.summary.totalDiscounts.toFixed(2)]);
    rows.push(['Net Sales (Excl. Tax)', activeReport.summary.netSales.toFixed(2)]);
    rows.push(['Tax Collected', activeReport.summary.taxCollected.toFixed(2)]);
    rows.push(['Total Sales (Incl. Tax)', activeReport.summary.totalSales.toFixed(2)]);
    rows.push(['Net Revenue (After Refunds)', activeReport.summary.netRevenue.toFixed(2)]);
    rows.push(['Average Basket Size', activeReport.summary.averageBasketSize.toFixed(2)]);
    rows.push([]);
    rows.push(['Cash Drawer Reconciliation', 'Amount']);
    rows.push(['Opening Float', activeReport.cashDrawer.openingFloat.toFixed(2)]);
    rows.push(['Cash Sales', activeReport.cashDrawer.cashSales.toFixed(2)]);
    rows.push(['Cash In / Paid In', activeReport.cashDrawer.cashIn.toFixed(2)]);
    rows.push(['Cash Refunds', (-activeReport.cashDrawer.cashRefunds).toFixed(2)]);
    rows.push(['Cash Out / Paid Out', (-activeReport.cashDrawer.cashOut).toFixed(2)]);
    rows.push(['Bank Deposits', (-activeReport.cashDrawer.cashDeposits).toFixed(2)]);
    rows.push(['Expected Cash', activeReport.cashDrawer.expectedCash.toFixed(2)]);
    rows.push(['Actual Cash', activeReport.cashDrawer.actualCash !== null ? activeReport.cashDrawer.actualCash.toFixed(2) : '']);
    rows.push(['Variance', activeReport.cashDrawer.variance !== null ? activeReport.cashDrawer.variance.toFixed(2) : '']);
    rows.push([]);
    rows.push(['Tender Method', 'Count', 'Amount', 'Share %']);
    for (const t of activeReport.tenders) {
      rows.push([t.method, t.count, t.amount.toFixed(2), t.sharePct.toFixed(2)]);
    }
    if (activeTab === 'Y' && yReport && yReport.dailyBreakdown.length > 0) {
      rows.push([]);
      rows.push(['Date', 'Orders', 'Voids', 'Gross Sales', 'Discounts', 'Net Sales', 'Tax', 'Total', 'Refunds', 'Net Revenue']);
      for (const d of yReport.dailyBreakdown) {
        rows.push([
          d.date,
          d.completedCount,
          d.voidedCount,
          d.grossSales.toFixed(2),
          d.totalDiscounts.toFixed(2),
          d.netSales.toFixed(2),
          d.taxCollected.toFixed(2),
          d.totalSales.toFixed(2),
          d.refundedTotal.toFixed(2),
          d.netRevenue.toFixed(2),
        ]);
      }
    }
    if (activeReport.topItems.length > 0) {
      rows.push([]);
      rows.push(['Top Item', 'Quantity', 'Revenue']);
      for (const item of activeReport.topItems) {
        rows.push([item.description, item.quantity, item.revenue.toFixed(2)]);
      }
    }
    downloadCsv(`pos-${activeReport.reportNumber.toLowerCase()}.csv`, rows);
  };

  const renderSummaryCards = (summary: ApiPosReportSalesSummary) => (
    <div className={`grid gap-2.5 ${compact ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-2 md:grid-cols-4'}`}>
      <div className="rounded-lg border border-slate-200/80 bg-white p-3 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          Net Revenue
        </div>
        <div className="mt-1 font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
          {fmt(summary.netRevenue)}
        </div>
        <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
          {summary.completedCount} sale{summary.completedCount === 1 ? '' : 's'} · Avg {fmt(summary.averageBasketSize)}
        </div>
      </div>

      <div className="rounded-lg border border-slate-200/80 bg-white p-3 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          Gross Sales
        </div>
        <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
          {fmt(summary.grossSales)}
        </div>
        <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
          Discounts: -{fmt(summary.totalDiscounts)}
        </div>
      </div>

      <div className="rounded-lg border border-slate-200/80 bg-white p-3 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          Tax Collected
        </div>
        <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
          {fmt(summary.taxCollected)}
        </div>
        <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
          Net Sales: {fmt(summary.netSales)}
        </div>
      </div>

      <div className="rounded-lg border border-slate-200/80 bg-white p-3 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          Refunds &amp; Voids
        </div>
        <div className="mt-1 font-mono text-base font-bold tabular-nums text-rose-600 dark:text-rose-400">
          {fmt(summary.refundedTotal)}
        </div>
        <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
          {summary.refundedCount} refund{summary.refundedCount === 1 ? '' : 's'} · {summary.voidedCount} void ({fmt(summary.voidedTotal)})
        </div>
      </div>
    </div>
  );

  const renderTendersAndDrawer = (tenders: ApiPosReportTenderRow[], drawer: ApiPosReportCashDrawer) => (
    <div className="grid gap-3 min-[860px]:grid-cols-2">
      <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Tender Breakdown
        </h3>
        {tenders.length === 0 ? (
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No payments recorded in this period.</p>
        ) : (
          <div className="mt-3 space-y-2.5">
            {tenders.map((t) => (
              <div key={t.method} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {t.method}{' '}
                    <span className="font-normal text-slate-500 dark:text-slate-400">({t.count})</span>
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {fmt(t.amount)}{' '}
                    <span className="text-2xs font-normal text-slate-500 dark:text-slate-400">
                      {t.sharePct.toFixed(1)}%
                    </span>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-brand-500"
                    style={{ width: `${Math.min(100, Math.max(2, t.sharePct))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Cash Drawer Reconciliation
          </h3>
          <StatusBadge tone={varianceTone(drawer.varianceStatus)}>
            {drawer.varianceStatus === 'open'
              ? 'Open / Uncounted'
              : drawer.varianceStatus === 'balanced'
                ? 'Balanced'
                : drawer.varianceStatus === 'over'
                  ? 'Over'
                  : 'Short'}
          </StatusBadge>
        </div>
        <dl className="mt-2.5 divide-y divide-dashed divide-slate-200/80 text-xs dark:divide-white/[0.08]">
          <div className="flex justify-between py-1">
            <dt className="text-slate-600 dark:text-slate-300">Opening Float</dt>
            <dd className="font-mono tabular-nums">{fmt(drawer.openingFloat)}</dd>
          </div>
          <div className="flex justify-between py-1">
            <dt className="text-slate-600 dark:text-slate-300">+ Cash Sales</dt>
            <dd className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300">{fmt(drawer.cashSales)}</dd>
          </div>
          <div className="flex justify-between py-1">
            <dt className="text-slate-600 dark:text-slate-300">+ Cash In / Paid In</dt>
            <dd className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300">{fmt(drawer.cashIn)}</dd>
          </div>
          <div className="flex justify-between py-1">
            <dt className="text-slate-600 dark:text-slate-300">− Cash Refunds</dt>
            <dd className="font-mono tabular-nums text-rose-600 dark:text-rose-400">-{fmt(drawer.cashRefunds)}</dd>
          </div>
          <div className="flex justify-between py-1">
            <dt className="text-slate-600 dark:text-slate-300">− Cash Out / Paid Out</dt>
            <dd className="font-mono tabular-nums text-rose-600 dark:text-rose-400">-{fmt(drawer.cashOut)}</dd>
          </div>
          <div className="flex justify-between py-1">
            <dt className="text-slate-600 dark:text-slate-300">− Bank Deposits</dt>
            <dd className="font-mono tabular-nums text-rose-600 dark:text-rose-400">-{fmt(drawer.cashDeposits)}</dd>
          </div>
          <div className="flex justify-between pt-2 pb-1 font-bold text-slate-900 dark:text-white">
            <dt>Expected Cash</dt>
            <dd className="font-mono tabular-nums">{fmt(drawer.expectedCash)}</dd>
          </div>
          {drawer.actualCash !== null && (
            <>
              <div className="flex justify-between py-1 font-semibold">
                <dt className="text-slate-700 dark:text-slate-200">Actual Counted Cash</dt>
                <dd className="font-mono tabular-nums">{fmt(drawer.actualCash)}</dd>
              </div>
              <div className="flex justify-between pt-1.5 font-bold">
                <dt className="text-slate-700 dark:text-slate-200">Over / Short Variance</dt>
                <dd
                  className={`font-mono tabular-nums ${
                    drawer.varianceStatus === 'short'
                      ? 'text-rose-600 dark:text-rose-400'
                      : drawer.varianceStatus === 'over'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {(drawer.variance ?? 0) >= 0 ? '+' : ''}
                  {fmt(drawer.variance ?? 0)}
                </dd>
              </div>
            </>
          )}
        </dl>
      </div>
    </div>
  );

  const renderTopItems = (items: Array<{ description: string; quantity: number; revenue: number }>) =>
    items.length > 0 ? (
      <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Top Selling Items ({items.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="data-table data-table-compact">
            <thead>
              <tr>
                <th>Item</th>
                <th className="text-right">Qty</th>
                <th className="text-right">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => (
                <tr key={`${item.description}-${idx}`}>
                  <td className="font-medium text-slate-900 dark:text-white">{item.description}</td>
                  <td className="text-right font-mono tabular-nums">{item.quantity}</td>
                  <td className="text-right font-mono font-semibold tabular-nums">{fmt(item.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    ) : null;

  const activeReport = activeTab === 'X' ? xReport : activeTab === 'Z' ? zReport : yReport;

  return (
    <Panel
      title="POS Reports (X · Z · Y)"
      description="X = Current Shift (read-only) · Z = End of Day · Y = Periodic Date Range"
      icon={<BarChart3 className="h-4 w-4" />}
      actions={
        <div className="flex flex-wrap items-center gap-1.5 print:hidden">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void loadActive(activeTab)}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={handleExportCsv}
            disabled={!activeReport || loading}
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => window.print()}
            disabled={!activeReport || loading}
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Report Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <div
            role="tablist"
            aria-label="POS report type"
            className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.06]"
          >
            {(
              [
                { id: 'X', label: 'X · Current Shift' },
                { id: 'Z', label: 'Z · End of Day' },
                { id: 'Y', label: 'Y · Periodic' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === tab.id
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Filter controls per report type */}
          {activeTab === 'X' && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="pos-x-shift" className="text-2xs font-semibold text-slate-500 dark:text-slate-400">
                Shift
              </label>
              <select
                id="pos-x-shift"
                value={xShiftId}
                onChange={(e) => setXShiftId(e.target.value)}
                className="app-input !w-auto min-w-[200px] py-1.5 text-xs"
              >
                <option value="">Active Open Shift</option>
                {(xReport?.availableShifts ?? []).map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    Shift #{s.id} · {s.cashierName} ({s.status})
                  </option>
                ))}
              </select>
            </div>
          )}

          {activeTab === 'Z' && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="pos-z-date" className="text-2xs font-semibold text-slate-500 dark:text-slate-400">
                Date
              </label>
              <input
                id="pos-z-date"
                type="date"
                value={zDate}
                onChange={(e) => {
                  setZDate(e.target.value);
                  setZShiftId('');
                }}
                className="app-input !w-auto min-w-[145px] py-1.5 text-xs"
              />
              {zReport && zReport.shifts.length > 1 && (
                <select
                  aria-label="Filter Z report by shift"
                  value={zShiftId}
                  onChange={(e) => setZShiftId(e.target.value)}
                  className="app-input !w-auto min-w-[170px] py-1.5 text-xs"
                >
                  <option value="">All Shifts ({zReport.shifts.length})</option>
                  {zReport.shifts.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      Shift #{s.id} · {s.cashierName}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {activeTab === 'Y' && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label="Periodic report start date"
                value={yStart}
                onChange={(e) => setYStart(e.target.value)}
                className="app-input !w-auto min-w-[140px] py-1.5 text-xs"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                aria-label="Periodic report end date"
                value={yEnd}
                onChange={(e) => setYEnd(e.target.value)}
                className="app-input !w-auto min-w-[140px] py-1.5 text-xs"
              />
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const t = todayIso();
                    setYStart(t);
                    setYEnd(t);
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const y = addDaysIso(todayIso(), -1);
                    setYStart(y);
                    setYEnd(y);
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  Yesterday
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const t = todayIso();
                    setYStart(addDaysIso(t, -6));
                    setYEnd(t);
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  7D
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const t = todayIso();
                    setYStart(startOfMonthIso(t));
                    setYEnd(t);
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  This Month
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const lm = lastMonthRange();
                    setYStart(lm.startDate);
                    setYEnd(lm.endDate);
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  Last Month
                </button>
              </div>
            </div>
          )}
        </div>

        {error && (
          <InlineAlert tone="error" onDismiss={() => setError(null)}>
            {error}
          </InlineAlert>
        )}

        {loading && !activeReport ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            Loading POS {activeTab} report…
          </div>
        ) : null}

        {/* X REPORT VIEW */}
        {activeTab === 'X' && xReport && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs dark:border-white/[0.08] dark:bg-white/[0.03]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold text-slate-900 dark:text-white">{xReport.reportNumber}</span>
                <StatusBadge tone="info">X Reading · Non-Closing</StatusBadge>
                {xReport.shift ? (
                  <>
                    <span className="text-slate-600 dark:text-slate-300">
                      Shift #{xReport.shift.id} · {xReport.shift.cashierName}
                    </span>
                    <StatusBadge tone={xReport.shift.status === 'open' ? 'warning' : 'success'}>
                      {xReport.shift.status === 'open' ? 'Open' : 'Closed'}
                    </StatusBadge>
                  </>
                ) : (
                  <span className="text-slate-500 dark:text-slate-400">No open shift currently active</span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-2xs text-slate-500 dark:text-slate-400">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                Generated {formatDateTimeShort(xReport.generatedAt)}
              </div>
            </div>

            {!xReport.shift ? (
              <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-white/15 dark:text-slate-400">
                No active open shift was found. Open a cashier shift or select a previous shift from the dropdown to inspect its X reading.
              </div>
            ) : (
              <>
                {xReport.suspendedCount > 0 && (
                  <InlineAlert tone="warning">
                    {xReport.suspendedCount} parked / suspended sale{xReport.suspendedCount === 1 ? '' : 's'} remain on this shift.
                  </InlineAlert>
                )}
                {renderSummaryCards(xReport.summary)}
                {renderTendersAndDrawer(xReport.tenders, xReport.cashDrawer)}

                {xReport.movements.length > 0 && (
                  <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
                    <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Cash Movements ({xReport.movements.length})
                    </h3>
                    <div className="overflow-x-auto">
                      <table className="data-table data-table-compact">
                        <thead>
                          <tr>
                            <th>Time</th>
                            <th>Type</th>
                            <th>Reason</th>
                            <th className="text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {xReport.movements.map((m) => (
                            <tr key={m.id}>
                              <td className="font-mono text-2xs">{formatDateTimeShort(m.createdAt)}</td>
                              <td className="capitalize">{m.movementType.replace(/_/g, ' ')}</td>
                              <td>{m.reason || '—'}</td>
                              <td className="text-right font-mono font-semibold tabular-nums">{fmt(m.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {renderTopItems(xReport.topItems)}
              </>
            )}
          </div>
        )}

        {/* Z REPORT VIEW */}
        {activeTab === 'Z' && zReport && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs dark:border-white/[0.08] dark:bg-white/[0.03]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold text-slate-900 dark:text-white">{zReport.reportNumber}</span>
                <StatusBadge tone="neutral">Z End of Day</StatusBadge>
                <span className="font-mono text-slate-600 dark:text-slate-300">{zReport.reportDate}</span>
                <StatusBadge tone={zReport.isFullyClosed ? 'success' : 'warning'}>
                  {zReport.isFullyClosed ? (
                    <span className="inline-flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3" /> All Shifts Closed
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3" /> {zReport.openShiftCount} Shift{zReport.openShiftCount === 1 ? '' : 's'} Still Open
                    </span>
                  )}
                </StatusBadge>
              </div>
              <div className="text-2xs text-slate-500 dark:text-slate-400">
                {zReport.closedShiftCount} closed · {zReport.openShiftCount} open · Generated {formatDateTimeShort(zReport.generatedAt)}
              </div>
            </div>

            {!zReport.isFullyClosed && (
              <InlineAlert tone="warning">
                End-of-day close is incomplete: {zReport.openShiftCount} shift{zReport.openShiftCount === 1 ? ' is' : 's are'} still open. Close all shifts for final variance reconciliation.
              </InlineAlert>
            )}

            {renderSummaryCards(zReport.summary)}
            {renderTendersAndDrawer(zReport.tenders, zReport.cashDrawer)}

            {/* Shift Breakdown Table */}
            <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Shift Reconciliation Breakdown ({zReport.shifts.length})
              </h3>
              {zReport.shifts.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No shifts opened or closed on {zReport.reportDate}.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th>Shift</th>
                        <th>Cashier</th>
                        <th>Status</th>
                        <th className="text-right">Sales</th>
                        <th className="text-right">Expected Cash</th>
                        <th className="text-right">Counted</th>
                        <th className="text-right">Variance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {zReport.shifts.map((s) => (
                        <tr key={s.id}>
                          <td className="font-mono font-semibold">#{s.id}</td>
                          <td>{s.cashierName}</td>
                          <td>
                            <StatusBadge tone={s.status === 'closed' ? 'success' : 'warning'}>
                              {s.status}
                            </StatusBadge>
                          </td>
                          <td className="text-right font-mono tabular-nums">{fmt(s.totalSales)}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(s.expectedCash)}</td>
                          <td className="text-right font-mono tabular-nums">
                            {s.actualCash !== null ? fmt(s.actualCash) : '—'}
                          </td>
                          <td className="text-right font-mono font-semibold tabular-nums">
                            {s.variance !== null ? `${s.variance >= 0 ? '+' : ''}${fmt(s.variance)}` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {zReport.cashiers.length > 0 && (
              <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Cashier Summary ({zReport.cashiers.length})
                </h3>
                <div className="overflow-x-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th>Cashier</th>
                        <th className="text-right">Orders</th>
                        <th className="text-right">Voids</th>
                        <th className="text-right">Discounts</th>
                        <th className="text-right">Total Sales</th>
                        <th className="text-right">Avg Basket</th>
                      </tr>
                    </thead>
                    <tbody>
                      {zReport.cashiers.map((c, idx) => (
                        <tr key={`${c.cashierId ?? idx}-${c.cashierName}`}>
                          <td className="font-medium text-slate-900 dark:text-white">{c.cashierName}</td>
                          <td className="text-right font-mono tabular-nums">{c.transactionCount}</td>
                          <td className="text-right font-mono tabular-nums">{c.voidedCount}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(c.totalDiscounts)}</td>
                          <td className="text-right font-mono font-semibold tabular-nums">{fmt(c.totalSales)}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(c.averageBasketSize)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {renderTopItems(zReport.topItems)}
          </div>
        )}

        {/* Y REPORT VIEW */}
        {activeTab === 'Y' && yReport && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs dark:border-white/[0.08] dark:bg-white/[0.03]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold text-slate-900 dark:text-white">{yReport.reportNumber}</span>
                <StatusBadge tone="info">Y Periodic</StatusBadge>
                <span className="font-mono text-slate-600 dark:text-slate-300">
                  {yReport.startDate} → {yReport.endDate} ({yReport.daysInRange} day{yReport.daysInRange === 1 ? '' : 's'})
                </span>
              </div>
              <div className="text-2xs text-slate-500 dark:text-slate-400">
                {yReport.shiftCount} shift{yReport.shiftCount === 1 ? '' : 's'} · Generated {formatDateTimeShort(yReport.generatedAt)}
              </div>
            </div>

            {renderSummaryCards(yReport.summary)}
            {renderTendersAndDrawer(yReport.tenders, yReport.cashDrawer)}

            {/* Daily Trend Breakdown */}
            <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
              <div className="mb-2 flex items-center gap-2">
                <FileSpreadsheet className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Daily Sales Breakdown ({yReport.dailyBreakdown.length} active day{yReport.dailyBreakdown.length === 1 ? '' : 's'})
                </h3>
              </div>
              {yReport.dailyBreakdown.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No POS transactions recorded between {yReport.startDate} and {yReport.endDate}.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th className="text-right">Orders</th>
                        <th className="text-right">Gross</th>
                        <th className="text-right">Discounts</th>
                        <th className="text-right">Tax</th>
                        <th className="text-right">Refunds</th>
                        <th className="text-right">Net Revenue</th>
                      </tr>
                    </thead>
                    <tbody>
                      {yReport.dailyBreakdown.map((d) => (
                        <tr key={d.date}>
                          <td className="font-mono font-semibold">{d.date}</td>
                          <td className="text-right font-mono tabular-nums">{d.completedCount}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(d.grossSales)}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(d.totalDiscounts)}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(d.taxCollected)}</td>
                          <td className="text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                            {d.refundedTotal > 0 ? `-${fmt(d.refundedTotal)}` : fmt(0)}
                          </td>
                          <td className="text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                            {fmt(d.netRevenue)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {yReport.cashiers.length > 0 && (
              <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Cashier Performance ({yReport.cashiers.length})
                </h3>
                <div className="overflow-x-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th>Cashier</th>
                        <th className="text-right">Orders</th>
                        <th className="text-right">Voids</th>
                        <th className="text-right">Discounts</th>
                        <th className="text-right">Total Sales</th>
                        <th className="text-right">Avg Basket</th>
                      </tr>
                    </thead>
                    <tbody>
                      {yReport.cashiers.map((c, idx) => (
                        <tr key={`${c.cashierId ?? idx}-${c.cashierName}`}>
                          <td className="font-medium text-slate-900 dark:text-white">{c.cashierName}</td>
                          <td className="text-right font-mono tabular-nums">{c.transactionCount}</td>
                          <td className="text-right font-mono tabular-nums">{c.voidedCount}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(c.totalDiscounts)}</td>
                          <td className="text-right font-mono font-semibold tabular-nums">{fmt(c.totalSales)}</td>
                          <td className="text-right font-mono tabular-nums">{fmt(c.averageBasketSize)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {renderTopItems(yReport.topItems)}
          </div>
        )}
      </div>
    </Panel>
  );
};
