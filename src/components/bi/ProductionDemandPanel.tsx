import React, { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Layers, Package, Printer, RefreshCw } from 'lucide-react';
import { biApi, ProductionDemandForecast } from '../../services/v2Api';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';
import { AnimatedCounter, AnimatedHorizontalBar } from '../animation';

export const ProductionDemandPanel: React.FC = () => {
  const [horizonDays, setHorizonDays] = useState<number>(60);
  const [data, setData] = useState<ProductionDemandForecast | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.productionDemandForecast(horizonDays);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load production demand forecast');
    } finally {
      setLoading(false);
    }
  }, [horizonDays]);

  useEffect(() => {
    load();
  }, [load]);

  const timeline = data?.weeklyTimeline || [];
  const maxImpressions = Math.max(1, ...timeline.map(p => p.impressions));
  const shortfalls = (data?.materialDemand || []).filter(m => m.status === 'shortfall').length;

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {shortfalls > 0 && (
        <InlineAlert tone="warning">
          <strong>Raw Material Replenishment Required:</strong> {shortfalls} raw material item(s) are projected to fall short of demand within the next{' '}
          {horizonDays} days when combining historical run-rate and scheduled contract milestones.
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          animationIndex={0}
          label="Projected Jobs"
          value={<AnimatedCounter value={Number(data?.summary.projectedJobsNextHorizon ?? 0)} formatter={v => Math.round(v).toLocaleString()} />}
          hint={`Next ${horizonDays}d (${data?.summary.historicalWeeklyJobs ?? '0'}/wk run-rate)`}
          icon={<Printer className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={1}
          label="Projected Impressions"
          value={<AnimatedCounter value={Number(data?.summary.projectedImpressionsNextHorizon || 0)} delayMs={70} formatter={v => Math.round(v).toLocaleString()} />}
          hint={`${Number(data?.summary.projectedSheetsNextHorizon || 0).toLocaleString()} sheets`}
          icon={<Layers className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={2}
          label="Committed Backlog"
          value={<AnimatedCounter value={Number(data?.summary.committedBacklogJobs ?? 0)} delayMs={140} formatter={v => Math.round(v).toLocaleString()} />}
          hint={`${data?.summary.scheduledMilestonesCount ?? 0} contract milestone(s) due`}
          icon={<CalendarClock className="h-4 w-4" />}
          tone="amber"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={3}
          label="Quote Pipeline Yield"
          value={<AnimatedCounter value={Number(data?.summary.pipelineExpectedJobs ?? 0)} delayMs={210} formatter={v => v.toFixed(1)} />}
          hint={`${data?.summary.pipelineQuotesCount ?? 0} open quotes @ ${data?.quoteConversionRatePct ?? '35.0'}% conv.`}
          icon={<Package className="h-4 w-4" />}
          tone="neutral"
          loading={loading && !data}
        />
      </div>

      <Panel
        title="Production Demand Timeline (Actual vs Forecast)"
        description="Trailing 12-week press impression run-rate combined with active production backlog, quote conversion pipeline, and scheduled contract assessment milestones."
        icon={<Layers className="h-4 w-4 text-brand-600" />}
        actions={
          <div className="flex items-center gap-2">
            <select
              aria-label="Demand forecast horizon"
              value={horizonDays}
              onChange={e => setHorizonDays(Number(e.target.value))}
              className="app-input w-auto py-1.5 text-xs"
            >
              <option value={30}>30 Days</option>
              <option value={60}>60 Days</option>
              <option value={90}>90 Days</option>
              <option value={180}>180 Days</option>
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
        {timeline.length === 0 ? (
          <EmptyState
            title="No production demand history"
            description="Production demand forecasts build from printing jobs, quotes, and contract milestones."
            icon={<Printer className="h-6 w-6" />}
          />
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-4 pb-1 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-slate-500" /> Historical Actual
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-brand-600" /> Forecasted Demand
              </span>
            </div>
            {timeline.map((pt, idx) => (
              <div key={`${pt.kind}-${pt.weekStart}`} className="flex items-center gap-3">
                <span className="w-24 shrink-0 font-mono text-2xs text-slate-500">{pt.weekStart}</span>
                <span className="w-16 shrink-0">
                  <StatusBadge tone={pt.kind === 'forecast' ? 'info' : 'neutral'}>
                    {pt.kind === 'forecast' ? 'Forecast' : 'Actual'}
                  </StatusBadge>
                </span>
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
                  <AnimatedHorizontalBar
                    className={`h-full rounded-full ${
                      pt.kind === 'forecast' ? 'bg-brand-600' : 'bg-slate-500 dark:bg-slate-400'
                    }`}
                    percent={Math.max(2, (pt.impressions / maxImpressions) * 100)}
                    index={idx}
                  />
                </div>
                <span className="w-24 shrink-0 text-right font-mono text-xs tabular-nums">
                  {pt.impressions.toLocaleString()} imp
                </span>
                <span className="w-16 shrink-0 text-right font-mono text-2xs tabular-nums text-slate-500">
                  {pt.jobs} jobs
                </span>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Demand by Job Type" description="Trailing 90d mix, active backlog, and projected volume.">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Job Type</th>
                  <th className="text-right">90d Actual</th>
                  <th className="text-right">Backlog</th>
                  <th className="text-right">Forecast ({horizonDays}d)</th>
                  <th className="text-right">Proj. Impressions</th>
                </tr>
              </thead>
              <tbody>
                {(data?.byJobType || []).map(r => (
                  <tr key={r.jobType}>
                    <td className="font-medium capitalize">{r.jobType.replace(/_/g, ' ')}</td>
                    <td className="text-right font-mono tabular-nums">{r.historicalJobs}</td>
                    <td className="text-right font-mono tabular-nums">{r.backlogJobs}</td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {r.projectedJobsNextHorizon}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {Number(r.projectedImpressionsNextHorizon).toLocaleString()}
                    </td>
                  </tr>
                ))}
                {(data?.byJobType || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-xs text-slate-500">
                      No job types recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel
          title="Raw Material Demand vs Stock Cover"
          description="Projected paper & toner requirements against current stock on hand."
        >
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Material</th>
                  <th className="text-right">On Hand</th>
                  <th className="text-right">Req. ({horizonDays}d)</th>
                  <th className="text-right">Net Gap</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(data?.materialDemand || []).map(m => (
                  <tr key={m.itemId}>
                    <td>
                      <div className="font-medium">{m.name}</div>
                      <div className="font-mono text-2xs text-slate-400">
                        {m.sku} · {m.usageUnit}
                      </div>
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {Number(m.onHand).toLocaleString()}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {Number(m.totalProjectedRequired).toLocaleString()}
                    </td>
                    <td
                      className={`text-right font-mono font-semibold tabular-nums ${
                        Number(m.projectedGap) < 0 ? 'text-rose-600' : 'text-emerald-600'
                      }`}
                    >
                      {Number(m.projectedGap).toLocaleString()}
                    </td>
                    <td>
                      <StatusBadge
                        tone={
                          m.status === 'shortfall'
                            ? 'danger'
                            : m.status === 'tight'
                            ? 'warning'
                            : 'success'
                        }
                      >
                        {m.status}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
                {(data?.materialDemand || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-xs text-slate-500">
                      No active raw materials configured.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </div>
  );
};
