import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  DollarSign,
  Factory,
  Loader2,
  Package,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Truck,
} from 'lucide-react';
import {
  enterpriseIntelligenceApi,
  type EnterpriseDashboardResponse,
} from '../../../services/enterpriseIntelligenceApi';
import { Button, InlineAlert, Panel, StatCard, StatusBadge } from '../../common/ui';

function fmtMoney(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtHubLabel(hub: string): string {
  return hub.charAt(0).toUpperCase() + hub.slice(1);
}

interface EnterpriseDashboardTabProps {
  onNotice: (msg: string, tone?: any) => void;
  onOpenActionCentre: (hub?: string) => void;
  onNavigate?: (viewId: string) => void;
}

export const EnterpriseDashboardTab: React.FC<EnterpriseDashboardTabProps> = ({
  onNotice,
  onOpenActionCentre,
  onNavigate,
}) => {
  const [data, setData] = useState<EnterpriseDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [sweeping, setSweeping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await enterpriseIntelligenceApi.dashboard();
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Unable to load enterprise intelligence dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRunSweep = async () => {
    setSweeping(true);
    try {
      const res = await enterpriseIntelligenceApi.runMonitoringSweep(false);
      onNotice(res.summary, res.ran ? 'success' : 'warning');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Monitoring sweep failed.', 'error');
    } finally {
      setSweeping(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-[var(--color-text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading enterprise operational intelligence...
      </div>
    );
  }

  if (error) {
    return (
      <InlineAlert tone="error">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span><strong>Enterprise Dashboard Unavailable:</strong> {error}</span>
          <Button size="sm" variant="secondary" onClick={load}>
            Retry
          </Button>
        </div>
      </InlineAlert>
    );
  }

  if (!data) return null;

  const { businessPerformance: bp, operationalHealth: oh, predictiveIntelligence: pi, managementActions: ma, monitoring } = data;
  const hubEntries = Object.entries(oh.findingsByHub).sort((a, b) => b[1].critical - a[1].critical || b[1].active - a[1].active);

  return (
    <div className="space-y-5">
      {/* Top Status & Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <StatusBadge tone={monitoring.enabled ? 'success' : 'warning'}>
            {monitoring.enabled ? 'Monitoring Active' : 'Kill Switch OFF'}
          </StatusBadge>
          <span className="text-[var(--color-text-muted)]">
            Mode: <strong className="uppercase text-[var(--color-text-primary)]">{monitoring.defaultAuthorityMode}</strong>
          </span>
          <span className="text-[var(--color-text-muted)]">
            Cadence: <strong className="text-[var(--color-text-primary)]">{monitoring.frequency}</strong>
          </span>
          {monitoring.lastRunAt && (
            <span className="text-[var(--color-text-muted)]">
              Last sweep: {new Date(monitoring.lastRunAt).toLocaleString()}
              {monitoring.lastRunDurationMs != null ? ` (${monitoring.lastRunDurationMs}ms)` : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={load} icon={<RefreshCw className="h-3.5 w-3.5" />}>
            Refresh
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={handleRunSweep}
            disabled={sweeping}
            icon={sweeping ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
          >
            Run Monitoring Sweep
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => onOpenActionCentre()}
            icon={<ArrowRight className="h-3.5 w-3.5" />}
          >
            Action Centre ({oh.totalActiveFindings})
          </Button>
        </div>
      </div>

      {!monitoring.enabled && (
        <InlineAlert tone="warning">
          <strong>Proactive Monitoring Disabled:</strong> The monitoring kill switch is currently turned off. Scheduled and standard manual sweeps will not generate new findings until re-enabled in Action Centre &rarr; Monitoring Controls.
        </InlineAlert>
      )}

      {/* 1. Business Performance (Authoritative Posted Actuals) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">Business Performance</h3>
          <span className="text-[11px] font-medium uppercase tracking-wide text-[var(--color-text-muted)]">
            As of {data.asOfDate} &middot; Posted Actuals
          </span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <StatCard
            label="Month Revenue"
            value={bp.revenue ? fmtMoney(bp.revenue.currentMonth) : 'Restricted'}
            hint={
              bp.revenue
                ? `${bp.revenue.invoiceCount} inv · ${bp.revenue.trendPct != null ? `${bp.revenue.trendPct >= 0 ? '+' : ''}${bp.revenue.trendPct}% vs prev` : 'no prior baseline'}`
                : 'Requires reports:read'
            }
            icon={<DollarSign className="h-4 w-4" />}
          />
          <StatCard
            label="Realized Job Profit"
            value={bp.grossProfit.available ? fmtMoney(bp.grossProfit.realizedProfit) : bp.grossProfit.status === 'restricted' ? 'Restricted' : 'Unavailable'}
            hint={
              bp.grossProfit.available && bp.grossProfit.realizedMarginPct != null
                ? `${bp.grossProfit.realizedMarginPct}% margin (excl. overhead)`
                : bp.grossProfit.status === 'restricted'
                  ? 'Requires estimates:read_costs'
                  : 'No invoiced job cost records'
            }
            icon={<TrendingUp className="h-4 w-4" />}
          />
          <StatCard
            label="Posted Cash & Bank"
            value={bp.cashAndBank ? fmtMoney(bp.cashAndBank.postedBalance) : 'Restricted'}
            hint={bp.cashAndBank ? `${bp.cashAndBank.accountCount} account(s) · Actual GL` : 'Requires reports:read'}
            icon={<ShieldCheck className="h-4 w-4" />}
          />
          <StatCard
            label="Receivables / Overdue"
            value={bp.receivables ? fmtMoney(bp.receivables.totalBalance) : 'Restricted'}
            hint={bp.receivables ? `Overdue: ${fmtMoney(bp.receivables.overdueBalance)} (${bp.receivables.overdueInvoiceCount})` : 'Requires reports:read'}
            tone={bp.receivables && bp.receivables.overdueBalance > 0 ? 'amber' : 'neutral'}
            icon={<Clock className="h-4 w-4" />}
          />
          <StatCard
            label="Inventory Value"
            value={bp.inventoryValue ? fmtMoney(bp.inventoryValue.totalValue) : 'Restricted'}
            hint={bp.inventoryValue ? `Raw: ${fmtMoney(bp.inventoryValue.rawMaterialValue)} · ${bp.inventoryValue.activeItemCount} items` : 'Requires estimates:read_costs'}
            icon={<Package className="h-4 w-4" />}
          />
          <StatCard
            label="Production Workload"
            value={String(bp.productionWorkload.activeJobs)}
            hint={`${bp.productionWorkload.queuedJobs} queued · ${bp.productionWorkload.inProgressJobs} WIP · ${bp.productionWorkload.costOverrunJobs} overrun`}
            tone={bp.productionWorkload.costOverrunJobs > 0 ? 'amber' : 'neutral'}
            icon={<Factory className="h-4 w-4" />}
          />
        </div>
      </section>

      {/* 2. Operational Health */}
      <Panel
        title="Operational Health & Exceptions"
        description="Cross-module findings prioritized across Finance, Inventory, Production, Purchasing, Commercial, Communications, and People."
        icon={<ShieldAlert className="h-4 w-4" />}
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 mb-4">
          <button
            type="button"
            onClick={() => onOpenActionCentre()}
            className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] p-3 text-left transition hover:border-[var(--color-accent)]"
          >
            <div className="text-[11px] text-[var(--color-text-muted)]">Active Findings</div>
            <div className="mt-1 text-xl font-semibold text-[var(--color-text-primary)]">{oh.totalActiveFindings}</div>
          </button>
          <button
            type="button"
            onClick={() => onOpenActionCentre()}
            className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] p-3 text-left transition hover:border-[var(--color-accent)]"
          >
            <div className="text-[11px] text-[var(--color-text-muted)]">Critical</div>
            <div className={`mt-1 text-xl font-semibold ${oh.criticalFindings > 0 ? 'text-rose-600' : 'text-[var(--color-text-primary)]'}`}>
              {oh.criticalFindings}
            </div>
          </button>
          <button
            type="button"
            onClick={() => onOpenActionCentre('production')}
            className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] p-3 text-left transition hover:border-[var(--color-accent)]"
          >
            <div className="text-[11px] text-[var(--color-text-muted)]">Late-Risk Jobs</div>
            <div className={`mt-1 text-xl font-semibold ${oh.productionDeadlineRisks > 0 ? 'text-amber-600' : 'text-[var(--color-text-primary)]'}`}>
              {oh.productionDeadlineRisks}
            </div>
          </button>
          <button
            type="button"
            onClick={() => onOpenActionCentre('inventory')}
            className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] p-3 text-left transition hover:border-[var(--color-accent)]"
          >
            <div className="text-[11px] text-[var(--color-text-muted)]">Stock Shortages</div>
            <div className={`mt-1 text-xl font-semibold ${oh.inventoryShortages > 0 ? 'text-amber-600' : 'text-[var(--color-text-primary)]'}`}>
              {oh.inventoryShortages}
            </div>
          </button>
          <button
            type="button"
            onClick={() => onOpenActionCentre('purchasing')}
            className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] p-3 text-left transition hover:border-[var(--color-accent)]"
          >
            <div className="text-[11px] text-[var(--color-text-muted)]">Overdue POs</div>
            <div className={`mt-1 text-xl font-semibold ${oh.procurementDelays > 0 ? 'text-amber-600' : 'text-[var(--color-text-primary)]'}`}>
              {oh.procurementDelays}
            </div>
          </button>
          <button
            type="button"
            onClick={() => onOpenActionCentre()}
            className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] p-3 text-left transition hover:border-[var(--color-accent)]"
          >
            <div className="text-[11px] text-[var(--color-text-muted)]">Pending Approvals</div>
            <div className="mt-1 text-xl font-semibold text-[var(--color-text-primary)]">{oh.outstandingApprovals}</div>
          </button>
        </div>

        {hubEntries.length > 0 ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {hubEntries.map(([hub, counts]) => (
              <button
                key={hub}
                type="button"
                onClick={() => onOpenActionCentre(hub)}
                className="flex items-center justify-between rounded-md border border-[var(--color-border-subtle)] px-3 py-2 text-left text-xs transition hover:border-[var(--color-accent)]"
              >
                <span className="font-medium text-[var(--color-text-primary)]">{fmtHubLabel(hub)}</span>
                <span className="flex items-center gap-1.5">
                  <span className="text-[var(--color-text-muted)]">{counts.active} active</span>
                  {counts.critical > 0 && <StatusBadge tone="danger">{counts.critical} crit</StatusBadge>}
                  {counts.critical === 0 && counts.high > 0 && <StatusBadge tone="warning">{counts.high} high</StatusBadge>}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-[var(--color-text-muted)]">No active operational findings recorded yet. Run a monitoring sweep to evaluate current ERP signals.</p>
        )}
      </Panel>

      {/* 3. Predictive Intelligence (Forecasts Explicitly Separated From Actuals) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel
          title="90-Day Cash Flow Outlook"
          description="Weighted forecast — NOT a posted accounting balance."
          icon={<TrendingDown className="h-4 w-4" />}
          actions={<StatusBadge tone="info">Forecast</StatusBadge>}
        >
          {pi.cashFlowOutlook ? (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded border border-[var(--color-border-subtle)] p-2.5">
                  <div className="text-[10px] uppercase text-[var(--color-text-muted)]">Opening Actual</div>
                  <div className="mt-0.5 text-sm font-semibold">{fmtMoney(pi.cashFlowOutlook.postedOpeningCash)}</div>
                </div>
                <div className="rounded border border-[var(--color-border-subtle)] p-2.5">
                  <div className="text-[10px] uppercase text-[var(--color-text-muted)]">Lowest Projected</div>
                  <div className={`mt-0.5 text-sm font-semibold ${pi.cashFlowOutlook.cashShortfallRisk ? 'text-rose-600' : ''}`}>
                    {fmtMoney(pi.cashFlowOutlook.lowestProjectedCash)}
                  </div>
                  {pi.cashFlowOutlook.lowestProjectedDate && (
                    <div className="text-[10px] text-[var(--color-text-muted)]">{pi.cashFlowOutlook.lowestProjectedDate}</div>
                  )}
                </div>
                <div className="rounded border border-[var(--color-border-subtle)] p-2.5">
                  <div className="text-[10px] uppercase text-[var(--color-text-muted)]">90d Projected End</div>
                  <div className="mt-0.5 text-sm font-semibold">{fmtMoney(pi.cashFlowOutlook.projectedEndingCash90d)}</div>
                </div>
              </div>
              {pi.cashFlowOutlook.cashShortfallRisk && (
                <InlineAlert tone="warning">
                  <strong>Projected Cash Shortfall:</strong> Forecasted liquidity dips below zero within 90 days based on expected collections and payables. Verify AR aging and scheduled payments before committing new spend.
                </InlineAlert>
              )}
              {pi.cashFlowOutlook.assumptions.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--color-text-muted)]">
                  {pi.cashFlowOutlook.assumptions.slice(0, 4).map((a, idx) => (
                    <li key={idx}>{a}</li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <p className="text-xs text-[var(--color-text-muted)]">
              Cash flow outlook is restricted (requires <code>reports:read</code>) or has insufficient baseline data.
            </p>
          )}
        </Panel>

        <Panel
          title="Material Shortages & Production Risk"
          description="Finite-capacity schedule & demand-weighted material outlook."
          icon={<Truck className="h-4 w-4" />}
          actions={<StatusBadge tone="info">Projection</StatusBadge>}
        >
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                Shortages ({pi.materialShortages?.horizonDays ?? 30}d):{' '}
                <strong>{pi.materialShortages?.shortageCount ?? 0}</strong> ({pi.materialShortages?.criticalCount ?? 0} critical)
              </span>
              <span>
                Late jobs: <strong>{pi.productionRisks?.lateCount ?? 0}</strong>
              </span>
              <span>
                Bottleneck machines: <strong>{pi.productionRisks?.bottleneckMachines ?? 0}</strong>
              </span>
              {pi.customerDemandSignals.decliningAlertActive && (
                <StatusBadge tone="warning">Declining Customer Demand Signal</StatusBadge>
              )}
            </div>

            {pi.materialShortages && pi.materialShortages.topItems.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-[var(--color-border-subtle)] text-[var(--color-text-muted)]">
                    <tr>
                      <th className="py-1.5 pr-2 font-medium">Material</th>
                      <th className="py-1.5 pr-2 font-medium">On Hand</th>
                      <th className="py-1.5 pr-2 font-medium">Est. Stockout</th>
                      <th className="py-1.5 pr-2 font-medium">Replenish</th>
                      <th className="py-1.5 font-medium">Risk</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-subtle)]">
                    {pi.materialShortages.topItems.map((it) => (
                      <tr key={it.itemId}>
                        <td className="py-1.5 pr-2 font-medium text-[var(--color-text-primary)]">{it.name}</td>
                        <td className="py-1.5 pr-2">{it.onHand}</td>
                        <td className="py-1.5 pr-2">{it.estimatedStockoutDate || '—'}</td>
                        <td className="py-1.5 pr-2">{it.recommendedReplenishmentQty}</td>
                        <td className="py-1.5">
                          <StatusBadge tone={it.riskLevel === 'critical' ? 'danger' : 'warning'}>{it.riskLevel}</StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-[11px] text-[var(--color-text-muted)]">No material shortages projected inside the configured horizon.</p>
            )}

            {pi.productionRisks && pi.productionRisks.topLateJobs.length > 0 && (
              <div className="pt-1">
                <div className="mb-1 text-[11px] font-medium text-[var(--color-text-primary)]">Top Late / At-Risk Jobs</div>
                <div className="flex flex-wrap gap-1.5">
                  {pi.productionRisks.topLateJobs.map((j, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => onNavigate?.('printing')}
                      className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                    >
                      {j.jobNumber || `Job #${j.jobId ?? idx + 1}`}
                      {j.dueDate ? ` (due ${j.dueDate})` : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Panel>
      </div>

      {/* 4. Management Actions */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel
          title="Actions Awaiting Human Approval"
          description="All draft preparations and ERP actions pause here until approved."
          icon={<AlertTriangle className="h-4 w-4" />}
          actions={
            <Button size="sm" variant="secondary" onClick={() => onOpenActionCentre()}>
              Review All
            </Button>
          }
        >
          {ma.awaitingApproval.length === 0 ? (
            <p className="text-xs text-[var(--color-text-muted)]">No pending AI-prepared actions require review.</p>
          ) : (
            <ul className="divide-y divide-[var(--color-border-subtle)] text-xs">
              {ma.awaitingApproval.map((a) => (
                <li key={a.id} className="flex items-start justify-between gap-2 py-2">
                  <div>
                    <div className="font-medium text-[var(--color-text-primary)]">{a.description}</div>
                    <div className="text-[11px] text-[var(--color-text-muted)]">
                      {a.actionType} &middot; {fmtHubLabel(a.businessHub)} &middot; {new Date(a.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <StatusBadge tone="warning">{a.authorityLevel}</StatusBadge>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="Recently Completed or Failed Actions"
          description="Audit outcome of human-approved executions."
          icon={<CheckCircle2 className="h-4 w-4" />}
        >
          {ma.recentlyCompletedOrFailed.length === 0 ? (
            <p className="text-xs text-[var(--color-text-muted)]">No recently executed or failed actions recorded.</p>
          ) : (
            <ul className="divide-y divide-[var(--color-border-subtle)] text-xs">
              {ma.recentlyCompletedOrFailed.map((a) => (
                <li key={a.id} className="flex items-start justify-between gap-2 py-2">
                  <div>
                    <div className="font-medium text-[var(--color-text-primary)]">{a.description}</div>
                    <div className="text-[11px] text-[var(--color-text-muted)]">
                      {a.actionType} &middot; {new Date(a.executedAt || a.updatedAt).toLocaleString()}
                    </div>
                    {a.lastError && <div className="mt-0.5 text-[11px] text-rose-600">{a.lastError}</div>}
                  </div>
                  <StatusBadge tone={a.status === 'executed' ? 'success' : 'danger'}>{a.status}</StatusBadge>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* Definitions & Authoritative Sources */}
      <Panel title="Metric Definitions & Authoritative ERP Sources" description="Every figure traces back to its authoritative Prime ERP engine.">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="border-b border-[var(--color-border-subtle)] text-[var(--color-text-muted)]">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Metric</th>
                <th className="py-1.5 pr-3 font-medium">Source Engine / Table</th>
                <th className="py-1.5 font-medium">Basis</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-subtle)]">
              {data.definitions.map((d) => (
                <tr key={d.metric}>
                  <td className="py-1.5 pr-3 font-medium text-[var(--color-text-primary)]">{d.metric}</td>
                  <td className="py-1.5 pr-3 font-mono text-[10px] text-[var(--color-text-muted)]">{d.source}</td>
                  <td className="py-1.5">{d.nature}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
};
