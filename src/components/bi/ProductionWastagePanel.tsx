import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, Printer, RefreshCw } from 'lucide-react';
import { biApi, ProductionWastageReport } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';

interface ProductionWastagePanelProps {
  preset: string;
  startDate?: string;
  endDate?: string;
  branchId?: string;
}

export const ProductionWastagePanel: React.FC<ProductionWastagePanelProps> = ({
  preset,
  startDate,
  endDate,
  branchId,
}) => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const [data, setData] = useState<ProductionWastageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.productionWastage({
        preset,
        ...(preset === 'custom' && startDate && endDate ? { startDate, endDate } : {}),
        ...(branchId ? { branchId } : {}),
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load production efficiency & wastage');
    } finally {
      setLoading(false);
    }
  }, [preset, startDate, endDate, branchId]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = () => {
    if (!data) return;
    downloadSafeCsv(
      `prime-production-wastage-${data.period.startDate}-${data.period.endDate}.csv`,
      ['Item', 'Role', 'Unit', 'Planned', 'Issued', 'Good Used', 'Waste', 'Variance', 'Waste %'],
      data.materialVarianceByUnit.map(m => [
        m.itemName,
        m.materialRole,
        m.usageUnit,
        m.plannedQty,
        m.issuedQty,
        m.actualGoodQty,
        m.wasteQty,
        m.varianceQty,
        m.wastePct,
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

      {data && <InlineAlert tone="info">{data.unitIntegrityNote}</InlineAlert>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Jobs Received / Completed"
          value={`${data?.summary.jobsReceived ?? 0} / ${data?.summary.jobsCompleted ?? 0}`}
          hint={
            data?.summary.avgTurnaroundDays !== null && data?.summary.avgTurnaroundDays !== undefined
              ? `Est. avg turnaround ${data.summary.avgTurnaroundDays}d (from updated_at)`
              : 'Turnaround pending completed jobs (est. from updated_at)'
          }
          icon={<Printer className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          label="Delayed Jobs"
          value={String(data?.summary.jobsDelayed ?? 0)}
          hint="Past scheduled due date"
          icon={<AlertTriangle className="h-4 w-4" />}
          tone={(data?.summary.jobsDelayed ?? 0) > 0 ? 'rose' : 'emerald'}
          loading={loading && !data}
        />
        <StatCard
          label="Total Waste Cost"
          value={formatCurrency(data?.summary.totalWasteCost || 0, currency)}
          hint={`Material cost ${formatCurrency(data?.summary.totalMaterialCost || 0, currency)}`}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone="amber"
          loading={loading && !data}
        />
        <StatCard
          label={`Reprints (${data?.summary.reprintCount ?? 0})`}
          value={formatCurrency(
            (data?.summary.reprintCostInternal || 0) +
              (data?.summary.reprintCostCustomerCharged || 0) +
              (data?.summary.reprintCostUnclassified || 0),
            currency
          )}
          hint={`Internal ${formatCurrency(data?.summary.reprintCostInternal || 0, currency)} · Cust. ${formatCurrency(data?.summary.reprintCostCustomerCharged || 0, currency)}`}
          icon={<Printer className="h-4 w-4" />}
          tone="neutral"
          loading={loading && !data}
        />
      </div>

      <Panel
        title="Expected vs Actual Material Consumption (Unit-Safe)"
        description="Grouped strictly by material role and usage unit so reams, sheets, and impressions are never mixed."
        actions={
          <div className="flex items-center gap-2">
            <button type="button" onClick={exportCsv} disabled={!data?.materialVarianceByUnit.length} className="btn btn-secondary py-1 text-xs">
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
        {(data?.materialVarianceByUnit || []).length === 0 ? (
          <EmptyState title="No BOM material usage recorded" description="Issued job material requirements populate expected vs actual variance." />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Role</th>
                  <th>Unit</th>
                  <th className="text-right">Planned</th>
                  <th className="text-right">Issued</th>
                  <th className="text-right">Actual Good</th>
                  <th className="text-right">Waste</th>
                  <th className="text-right">Variance</th>
                  <th className="text-right">Waste %</th>
                </tr>
              </thead>
              <tbody>
                {(data?.materialVarianceByUnit || []).map(m => (
                  <tr key={`${m.itemId}-${m.materialRole}-${m.usageUnit}`}>
                    <td className="font-medium">{m.itemName}</td>
                    <td className="text-xs capitalize text-slate-500">{m.materialRole}</td>
                    <td className="font-mono text-xs">{m.usageUnit}</td>
                    <td className="text-right font-mono tabular-nums">{m.plannedQty}</td>
                    <td className="text-right font-mono tabular-nums">{m.issuedQty}</td>
                    <td className="text-right font-mono tabular-nums">{m.actualGoodQty}</td>
                    <td className="text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{m.wasteQty}</td>
                    <td className={`text-right font-mono font-semibold tabular-nums ${m.varianceQty > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                      {m.varianceQty > 0 ? '+' : ''}
                      {m.varianceQty}
                    </td>
                    <td className="text-right font-mono tabular-nums">{m.wastePct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Wastage by Reason">
          {(data?.wastageByReason || []).length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500">No wastage reasons logged in this period.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {data!.wastageByReason.map(w => (
                <div key={w.reason} className="flex items-center justify-between rounded bg-slate-50 px-3 py-2 dark:bg-white/[0.04]">
                  <span>
                    {w.reason} <span className="text-slate-400">({w.jobCount} jobs)</span>
                  </span>
                  <span className="font-mono font-semibold">{formatCurrency(w.wasteCost, currency)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Wastage by Branch">
          {(data?.wastageByBranch || []).length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500">No branch wastage recorded in this period.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {data!.wastageByBranch.map(w => (
                <div key={w.branchName} className="flex items-center justify-between rounded bg-slate-50 px-3 py-2 dark:bg-white/[0.04]">
                  <span>
                    {w.branchName} <span className="text-slate-400">({w.jobCount} jobs)</span>
                  </span>
                  <span className="font-mono font-semibold">{formatCurrency(w.wasteCost, currency)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Flagged Jobs (Delayed, Reprints, High Waste, Low Margin)">
        {(data?.flaggedJobs || []).length === 0 ? (
          <EmptyState title="No flagged jobs" description="All jobs in this period are on schedule without abnormal waste or reprints." />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Status</th>
                  <th>Flags</th>
                  <th className="text-right">Cost</th>
                  <th className="text-right">Waste</th>
                  <th className="text-right">Revenue</th>
                  <th className="text-right">Margin %</th>
                </tr>
              </thead>
              <tbody>
                {data!.flaggedJobs.map(j => (
                  <tr key={j.jobId}>
                    <td>
                      <a href={j.drilldownRoute} className="font-mono text-xs font-semibold hover:underline">
                        {j.jobNumber}
                      </a>
                      <div className="max-w-[200px] truncate text-[11px] text-slate-500">{j.title}</div>
                    </td>
                    <td><StatusBadge tone="neutral">{j.status}</StatusBadge></td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {j.isDelayed && <StatusBadge tone="danger">Delayed</StatusBadge>}
                        {j.isReprint && (
                          <StatusBadge tone="warning">
                            Reprint{j.reprintChargeType ? `: ${j.reprintChargeType.replace('_', ' ')}` : ''}
                          </StatusBadge>
                        )}
                      </div>
                    </td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(j.totalCost, currency)}</td>
                    <td className="text-right font-mono tabular-nums text-amber-700">{formatCurrency(j.wasteCost, currency)}</td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(j.revenue, currency)}</td>
                    <td className="text-right font-mono tabular-nums">{j.marginPct}%</td>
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
