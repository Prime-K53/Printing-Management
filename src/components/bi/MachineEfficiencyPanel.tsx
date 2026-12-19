import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Clock, Gauge, Printer, RefreshCw, ShieldCheck } from 'lucide-react';
import { biApi, MachineUtilisationSummary } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';
import { AnimatedCounter, AnimatedHorizontalBar } from '../animation';

export const MachineEfficiencyPanel: React.FC = () => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [lookbackDays, setLookbackDays] = useState<number>(30);
  const [data, setData] = useState<MachineUtilisationSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.machineEfficiency(lookbackDays);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load machine efficiency metrics');
    } finally {
      setLoading(false);
    }
  }, [lookbackDays]);

  useEffect(() => {
    load();
  }, [load]);

  const machines = data?.machines || [];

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
          label="Avg Utilisation"
          value={<AnimatedCounter value={Number(data?.summary.avgUtilisationPct ?? 0)} formatter={v => `${v.toFixed(1)}%`} />}
          hint={`${data?.summary.activeMachines ?? 0}/${data?.summary.totalMachines ?? 0} active machines`}
          icon={<Gauge className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={1}
          label="Shop OEE"
          value={<AnimatedCounter value={Number(data?.summary.avgOeePct ?? 0)} delayMs={70} formatter={v => `${v.toFixed(1)}%`} />}
          hint="Availability × Utilisation × Quality"
          icon={<Activity className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={2}
          label="Material Yield"
          value={<AnimatedCounter value={Number(data?.summary.overallMaterialYieldPct ?? 100)} delayMs={140} formatter={v => `${v.toFixed(1)}%`} />}
          hint={
            data?.summary.overallQcPassRatePct !== null &&
            data?.summary.overallQcPassRatePct !== undefined
              ? `QC Pass Rate ${data.summary.overallQcPassRatePct}%`
              : `${Number(data?.summary.totalImpressionsInWindow || 0).toLocaleString()} impressions`
          }
          icon={<ShieldCheck className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={3}
          label="Recorded Downtime"
          value={<AnimatedCounter value={Number(data?.summary.totalDowntimeHours ?? 0)} delayMs={210} formatter={v => `${v.toFixed(1)}h`} />}
          hint={`Basis: ${data?.availableHoursPerMachine ?? '176.0'}h shift capacity/press`}
          icon={<Clock className="h-4 w-4" />}
          tone={Number(data?.summary.totalDowntimeHours || 0) > 0 ? 'amber' : 'neutral'}
          loading={loading && !data}
        />
      </div>

      <Panel
        title="Press & Equipment Utilisation & Efficiency"
        description="Per-machine capacity utilisation, availability after downtime, sheet spoilage yield, QC pass rate, and revenue generated per press hour."
        icon={<Printer className="h-4 w-4 text-brand-600" />}
        actions={
          <div className="flex items-center gap-2">
            <select
              aria-label="Machine efficiency window"
              value={lookbackDays}
              onChange={e => setLookbackDays(Number(e.target.value))}
              className="app-input w-auto py-1.5 text-xs"
            >
              <option value={14}>Last 14 Days</option>
              <option value={30}>Last 30 Days</option>
              <option value={90}>Last 90 Days</option>
              <option value={180}>Last 180 Days</option>
            </select>
            <button
              type="button"
              onClick={load}
              disabled={loading}
              className="btn btn-secondary py-1.5 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      >
        {machines.length === 0 ? (
          <EmptyState
            title="No printing machines registered"
            description="Register presses and finishing equipment in Production to track utilisation and OEE."
            icon={<Printer className="h-6 w-6" />}
          />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              {machines.map(m => {
                const util = Math.min(100, Math.max(0, Number(m.utilisationPct)));
                const oee = Math.min(100, Math.max(0, Number(m.oeePct)));
                return (
                  <div
                    key={m.machineId}
                    className="rounded-lg border border-slate-200 p-3.5 dark:border-white/[0.08]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-500">{m.machineCode}</span>
                          <span className="font-semibold text-slate-900 dark:text-white">{m.name}</span>
                        </div>
                        <div className="mt-0.5 text-2xs uppercase tracking-wide text-slate-400">
                          {m.machineType.replace(/_/g, ' ')} · {m.speedPpm ? `${m.speedPpm} ppm` : 'Unrated ppm'} ·{' '}
                          {m.jobsProcessed} jobs
                        </div>
                      </div>
                      <StatusBadge
                        tone={
                          m.status === 'active'
                            ? 'success'
                            : m.status === 'maintenance'
                            ? 'warning'
                            : 'danger'
                        }
                      >
                        {m.status}
                      </StatusBadge>
                    </div>

                    <div className="mt-3 space-y-2">
                      <div>
                        <div className="flex justify-between text-xs">
                          <span className="text-slate-500">
                            Utilisation ({m.activeHours}h / {m.availableHours}h)
                          </span>
                          <span className="font-mono font-semibold tabular-nums">{m.utilisationPct}%</span>
                        </div>
                        <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
                          <AnimatedHorizontalBar className="h-full rounded-full bg-brand-600" percent={util} />
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between text-xs">
                          <span className="text-slate-500">Composite OEE</span>
                          <span className="font-mono font-semibold tabular-nums text-emerald-600">
                            {m.oeePct}%
                          </span>
                        </div>
                        <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
                          <AnimatedHorizontalBar className="h-full rounded-full bg-emerald-500" index={1} percent={oee} />
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-2.5 text-2xs dark:border-white/[0.06]">
                      <div>
                        <div className="text-slate-400">Yield / QC</div>
                        <div className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {m.materialYieldPct}%{m.qcPassRatePct ? ` / ${m.qcPassRatePct}%` : ''}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Downtime</div>
                        <div className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {m.downtimeHours}h ({m.downtimeEvents})
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-slate-400">Rev / Hr</div>
                        <div className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {formatCurrency(Number(m.revenuePerHour), currency)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Machine</th>
                    <th className="text-right">Jobs</th>
                    <th className="text-right">Impressions</th>
                    <th className="text-right">Active / Avail</th>
                    <th className="text-right">Availability</th>
                    <th className="text-right">Yield</th>
                    <th className="text-right">Revenue</th>
                    <th className="text-right">Machine Cost</th>
                    <th className="text-right">OEE</th>
                  </tr>
                </thead>
                <tbody>
                  {machines.map(m => (
                    <tr key={`row-${m.machineId}`}>
                      <td>
                        <span className="font-mono text-xs text-slate-500">{m.machineCode}</span>{' '}
                        <span className="font-medium">{m.name}</span>
                      </td>
                      <td className="text-right font-mono tabular-nums">{m.jobsProcessed}</td>
                      <td className="text-right font-mono tabular-nums">
                        {m.impressionsProcessed.toLocaleString()}
                      </td>
                      <td className="text-right font-mono text-xs tabular-nums">
                        {m.activeHours}h / {m.availableHours}h
                      </td>
                      <td className="text-right font-mono tabular-nums">{m.availabilityPct}%</td>
                      <td className="text-right font-mono tabular-nums">{m.materialYieldPct}%</td>
                      <td className="text-right font-mono tabular-nums">
                        {formatCurrency(Number(m.machineRevenue), currency)}
                      </td>
                      <td className="text-right font-mono tabular-nums">
                        {formatCurrency(Number(m.machineCost), currency)}
                      </td>
                      <td className="text-right font-mono font-semibold tabular-nums">{m.oeePct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
};
