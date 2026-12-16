import React from 'react';
import { AlertTriangle, Clock, Gauge } from 'lucide-react';
import {
  Button,
  DataTableShell,
  EmptyState,
  MobileRecordCard,
  Panel,
  StatusBadge,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  delayRiskMeta,
  formatMinutesAsHours,
  formatUtcDateShort,
  formatUtcDateTime,
  priorityTone,
  type ProductionPlanningOverview,
  type ScheduleSlotRecord,
} from './planningTypes';

interface CapacityBottlenecksPanelProps {
  overview: ProductionPlanningOverview;
  onOpenScheduleModal: (opts: { jobId?: number; slot?: ScheduleSlotRecord }) => void;
}

export const CapacityBottlenecksPanel: React.FC<CapacityBottlenecksPanelProps> = ({
  overview,
  onOpenScheduleModal,
}) => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200; // card breakpoint matches invoice lists
  const slotById = new Map(overview.slots.map(s => [s.id, s]));

  return (
    <div className="space-y-6">
      {/* Machine Capacity & Bottleneck Forecast */}
      <Panel
        title="Machine Capacity & Bottleneck Analysis"
        description={`Finite shift hours, maintenance/downtime deductions, and bottleneck saturation across the ${overview.horizonDays}-day planning horizon.`}
        icon={<Gauge className="h-4 w-4" />}
        bodyClassName="p-0"
      >
        {overview.machines.length === 0 ? (
          <EmptyState
            title="No machines found"
            description="Register printing presses to evaluate shift capacity and bottlenecks."
          />
        ) : isMobileLayout ? (
          <div className="record-card-list">
            {overview.machines.map(m => {
              const statusTone =
                m.bottleneckSeverity === 'critical'
                  ? 'danger'
                  : m.bottleneckSeverity === 'warning'
                  ? 'warning'
                  : 'success';
              const statusLabel =
                m.bottleneckSeverity === 'critical'
                  ? 'Critical Bottleneck'
                  : m.bottleneckSeverity === 'warning'
                  ? 'Tight Capacity'
                  : 'Healthy';

              return (
                <MobileRecordCard
                  key={m.machineId}
                  title={m.name}
                  subtitle={`${m.machineCode} · ${m.effectiveSpeedPpm} ppm · ${m.machineType.replace(/_/g, ' ')} · ${m.status}`}
                  badge={<StatusBadge tone={statusTone} showIcon>{statusLabel}</StatusBadge>}
                  amount={`${m.utilisationPct}%`}
                  amountLabel="Utilisation"
                  fields={[
                    { label: 'Net Avail', value: `${m.netAvailableHours.toFixed(1)}h` },
                    { label: 'Scheduled', value: `${m.scheduledHours.toFixed(1)}h` },
                    { label: 'Backlog', value: `${m.backlogUnscheduledHours.toFixed(1)}h` },
                    { label: 'Blocked', value: `${m.blockedDowntimeHours.toFixed(1)}h` },
                  ]}
                  details={
                    <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                      {m.bottleneckReasons.length > 0 ? (
                        <>
                          {m.bottleneckReasons.map((r, idx) => (
                            <div key={idx} className="flex items-start gap-1">
                              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
                              <span>{r}</span>
                            </div>
                          ))}
                          {m.recommendation && (
                            <div className="text-2xs font-medium text-brand-700 dark:text-brand-300">
                              Recommendation: {m.recommendation}
                            </div>
                          )}
                        </>
                      ) : (
                        <span className="text-slate-400">Balanced load · {m.remainingFreeHours.toFixed(1)}h free</span>
                      )}
                    </div>
                  }
                  detailsLabel="Findings & Action"
                />
              );
            })}
          </div>
        ) : (
          <DataTableShell>
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-400">
                  <th className="px-4 py-2.5">Machine</th>
                  <th className="px-4 py-2.5 text-right">Speed</th>
                  <th className="px-4 py-2.5 text-right">Shift Hrs</th>
                  <th className="px-4 py-2.5 text-right">Blocked</th>
                  <th className="px-4 py-2.5 text-right">Net Avail</th>
                  <th className="px-4 py-2.5 text-right">Scheduled</th>
                  <th className="px-4 py-2.5 text-right">Backlog</th>
                  <th className="px-4 py-2.5 text-right">Utilisation</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Bottleneck Findings & Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                {overview.machines.map(m => {
                  const statusTone =
                    m.bottleneckSeverity === 'critical'
                      ? 'danger'
                      : m.bottleneckSeverity === 'warning'
                      ? 'warning'
                      : 'success';
                  const statusLabel =
                    m.bottleneckSeverity === 'critical'
                      ? 'Critical Bottleneck'
                      : m.bottleneckSeverity === 'warning'
                      ? 'Tight Capacity'
                      : 'Healthy';

                  return (
                    <tr key={m.machineId} className="align-top hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900 dark:text-white">{m.name}</div>
                        <div className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                          {m.machineCode} · {m.machineType.replace(/_/g, ' ')} · {m.status}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {m.effectiveSpeedPpm} ppm
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {m.shiftGrossHours.toFixed(1)}h
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300">
                        {m.blockedDowntimeHours.toFixed(1)}h
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                        {m.netAvailableHours.toFixed(1)}h
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {m.scheduledHours.toFixed(1)}h
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {m.backlogUnscheduledHours.toFixed(1)}h
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        {m.utilisationPct}%
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge tone={statusTone} showIcon>
                          {statusLabel}
                        </StatusBadge>
                      </td>
                      <td className="max-w-xs px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                        {m.bottleneckReasons.length > 0 ? (
                          <div className="space-y-1">
                            {m.bottleneckReasons.map((r, idx) => (
                              <div key={idx} className="flex items-start gap-1">
                                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
                                <span>{r}</span>
                              </div>
                            ))}
                            {m.recommendation && (
                              <div className="text-2xs font-medium text-brand-700 dark:text-brand-300">
                                Recommendation: {m.recommendation}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Balanced load · {m.remainingFreeHours.toFixed(1)}h free</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableShell>
        )}
      </Panel>

      {/* Estimated Completion Dates & Delay Risk Forecast */}
      <Panel
        title="Production Delay & Estimated Completion Forecast"
        description="Deterministic completion ETAs calculated from scheduled slots or simulated finite-capacity queue order against job and contract due dates."
        icon={<Clock className="h-4 w-4" />}
        bodyClassName="p-0"
      >
        {overview.jobForecasts.length === 0 ? (
          <EmptyState
            title="No active production jobs"
            description="Active jobs will appear here with finite-capacity completion ETAs and delay risks."
          />
        ) : isMobileLayout ? (
          <div className="record-card-list">
            {overview.jobForecasts.map(job => {
              const risk = delayRiskMeta(job.delayRisk);
              const slot = job.slotId ? slotById.get(job.slotId) : undefined;
              return (
                <MobileRecordCard
                  key={job.jobId}
                  title={job.jobNumber}
                  subtitle={`${job.title || '(untitled)'} · ${job.customerName || '—'} · ${job.isScheduled ? 'Scheduled' : 'Simulated queue'}`}
                  badge={
                    <div className="flex flex-wrap items-center gap-1">
                      <StatusBadge tone={priorityTone(job.priorityLevel)}>{job.priorityLevel}</StatusBadge>
                      <StatusBadge tone={risk.tone} showIcon>{risk.label}</StatusBadge>
                    </div>
                  }
                  fields={[
                    { label: 'Machine', value: job.assignedMachineName || 'Unassigned' },
                    { label: 'Work Time', value: formatMinutesAsHours(job.estimatedTotalMinutes) },
                    { label: 'Due Date', value: formatUtcDateShort(job.dueDate) },
                    {
                      label: 'Variance',
                      value:
                        job.varianceHours == null
                          ? '—'
                          : job.varianceHours > 0
                          ? `+${job.varianceHours.toFixed(1)}h late`
                          : `${Math.abs(job.varianceHours).toFixed(1)}h slack`,
                    },
                  ]}
                  actions={
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onOpenScheduleModal({ jobId: job.jobId, slot })}
                    >
                      {job.isScheduled ? 'Reschedule' : 'Schedule'}
                    </Button>
                  }
                />
              );
            })}
          </div>
        ) : (
          <DataTableShell>
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-400">
                  <th className="px-4 py-2.5">Job</th>
                  <th className="px-4 py-2.5">Priority</th>
                  <th className="px-4 py-2.5">Machine</th>
                  <th className="px-4 py-2.5 text-right">Work Time</th>
                  <th className="px-4 py-2.5">Due Date</th>
                  <th className="px-4 py-2.5">Estimated Completion</th>
                  <th className="px-4 py-2.5 text-right">Variance</th>
                  <th className="px-4 py-2.5">Delay Risk</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                {overview.jobForecasts.map(job => {
                  const risk = delayRiskMeta(job.delayRisk);
                  const slot = job.slotId ? slotById.get(job.slotId) : undefined;
                  return (
                    <tr key={job.jobId} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-2xs font-semibold text-slate-500 dark:text-slate-400">
                          {job.jobNumber}
                        </div>
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {job.title || '(untitled)'}
                        </div>
                        <div className="text-2xs text-slate-500 dark:text-slate-400">
                          {job.customerName || '—'} · {job.isScheduled ? 'Scheduled' : 'Simulated queue'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge tone={priorityTone(job.priorityLevel)}>
                          {job.priorityLevel}
                        </StatusBadge>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-200">
                        {job.assignedMachineName ? (
                          <div>
                            <div className="font-medium">{job.assignedMachineName}</div>
                            <div className="font-mono text-2xs text-slate-400">{job.assignedMachineCode}</div>
                          </div>
                        ) : (
                          <span className="text-slate-400">Unassigned</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {formatMinutesAsHours(job.estimatedTotalMinutes)}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                          {formatUtcDateShort(job.dueDate)}
                        </div>
                        {job.dueDateSource === 'contract_milestone' && (
                          <div className="text-2xs text-slate-400">Contract milestone</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-800 dark:text-slate-100">
                        {formatUtcDateTime(job.estimatedCompletionAt)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {job.varianceHours == null ? (
                          <span className="text-slate-400">—</span>
                        ) : job.varianceHours > 0 ? (
                          <span className="font-semibold text-rose-600 dark:text-rose-400">
                            +{job.varianceHours.toFixed(1)}h late
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            {Math.abs(job.varianceHours).toFixed(1)}h slack
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge tone={risk.tone} showIcon>
                          {risk.label}
                        </StatusBadge>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => onOpenScheduleModal({ jobId: job.jobId, slot })}
                        >
                          {job.isScheduled ? 'Reschedule' : 'Schedule'}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableShell>
        )}
      </Panel>
    </div>
  );
};
