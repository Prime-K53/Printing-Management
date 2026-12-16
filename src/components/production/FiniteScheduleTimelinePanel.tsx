import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Lock,
  Play,
  Plus,
  Sparkles,
} from 'lucide-react';
import {
  Button,
  DataTableShell,
  EmptyState,
  InlineAlert,
  MobileRecordCard,
  Panel,
  Select,
  StatusBadge,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  DAY_NAMES,
  conflictTypeLabel,
  delayRiskMeta,
  formatMinutesAsHours,
  formatUtcDateShort,
  formatUtcDateTime,
  formatUtcTimeOnly,
  priorityTone,
  type JobDelayForecast,
  type PriorityLevel,
  type ProductionPlanningOverview,
  type ScheduleSlotRecord,
} from './planningTypes';

interface FiniteScheduleTimelinePanelProps {
  overview: ProductionPlanningOverview;
  horizonDays: number;
  onChangeHorizon: (days: number) => void;
  onRunAutoSchedule: (dryRun: boolean) => Promise<void>;
  autoScheduling: boolean;
  dryRunMessage: string | null;
  onDismissDryRun: () => void;
  onOpenScheduleModal: (opts: { jobId?: number; slot?: ScheduleSlotRecord }) => void;
  onGoToBottlenecks: () => void;
}

export const FiniteScheduleTimelinePanel: React.FC<FiniteScheduleTimelinePanelProps> = ({
  overview,
  horizonDays,
  onChangeHorizon,
  onRunAutoSchedule,
  autoScheduling,
  dryRunMessage,
  onDismissDryRun,
  onOpenScheduleModal,
  onGoToBottlenecks,
}) => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200; // card breakpoint matches invoice lists
  const [machineFilter, setMachineFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');

  const dayColumns = useMemo(() => {
    const firstMachine = overview.machines[0];
    if (firstMachine && firstMachine.dailyCapacity.length > 0) {
      return firstMachine.dailyCapacity.map(d => ({
        date: d.date,
        dayOfWeek: d.dayOfWeek,
      }));
    }
    const base = new Date(overview.anchorAt || Date.now());
    const startUtc = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate());
    return Array.from({ length: horizonDays }, (_, i) => {
      const dt = new Date(startUtc + i * 86400000);
      return {
        date: dt.toISOString().slice(0, 10),
        dayOfWeek: dt.getUTCDay(),
      };
    });
  }, [overview.machines, overview.anchorAt, horizonDays]);

  const filteredMachines = useMemo(() => {
    if (machineFilter === 'all') return overview.machines;
    const id = Number(machineFilter);
    return overview.machines.filter(m => m.machineId === id);
  }, [overview.machines, machineFilter]);

  const conflictSlotIds = useMemo(() => {
    const set = new Set<number>();
    for (const c of overview.conflicts) {
      for (const sid of c.slotIds) set.add(sid);
    }
    return set;
  }, [overview.conflicts]);

  const filteredSlots = useMemo(() => {
    return overview.slots.filter(s => {
      if (s.status === 'cancelled') return false;
      if (machineFilter !== 'all' && s.machineId !== Number(machineFilter)) return false;
      if (priorityFilter !== 'all' && s.priorityLevel !== priorityFilter) return false;
      return true;
    });
  }, [overview.slots, machineFilter, priorityFilter]);

  const filteredUnscheduled = useMemo(() => {
    return overview.unscheduledJobs.filter(j => {
      if (priorityFilter !== 'all' && j.priorityLevel !== (priorityFilter as PriorityLevel)) return false;
      if (machineFilter !== 'all' && j.assignedMachineId !== Number(machineFilter)) return false;
      return true;
    });
  }, [overview.unscheduledJobs, machineFilter, priorityFilter]);

  const getSlotsForMachineAndDay = (machineId: number, dateStr: string): ScheduleSlotRecord[] => {
    const dayStart = `${dateStr}T00:00:00.000Z`;
    const dayEnd = `${dateStr}T23:59:59.999Z`;
    return filteredSlots.filter(
      s => s.machineId === machineId && s.scheduledStart <= dayEnd && s.scheduledEnd >= dayStart
    );
  };

  return (
    <div className="space-y-5">
      {/* Control Toolbar */}
      <div className="surface flex flex-col gap-3 p-3.5 min-[900px]:flex-row min-[900px]:flex-wrap min-[900px]:items-center min-[900px]:justify-between">
        <div className="grid grid-cols-1 gap-2 min-[390px]:grid-cols-2 min-[600px]:flex min-[600px]:flex-wrap min-[600px]:items-center min-[600px]:gap-2.5">
          <div className="w-full min-[600px]:w-36">
            <Select
              aria-label="Planning horizon"
              value={String(horizonDays)}
              onChange={e => onChangeHorizon(Number(e.target.value))}
            >
              <option value="7">7-day horizon</option>
              <option value="14">14-day horizon</option>
              <option value="30">30-day horizon</option>
            </Select>
          </div>
          <div className="w-full min-[390px]:col-span-2 min-[600px]:w-48">
            <Select
              aria-label="Filter by machine"
              value={machineFilter}
              onChange={e => setMachineFilter(e.target.value)}
            >
              <option value="all">All presses ({overview.machines.length})</option>
              {overview.machines.map(m => (
                <option key={m.machineId} value={String(m.machineId)}>
                  {m.machineCode} · {m.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-full min-[600px]:w-40">
            <Select
              aria-label="Filter by priority"
              value={priorityFilter}
              onChange={e => setPriorityFilter(e.target.value)}
            >
              <option value="all">All priorities</option>
              <option value="urgent">Urgent only</option>
              <option value="high">High only</option>
              <option value="normal">Normal only</option>
              <option value="low">Low only</option>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onOpenScheduleModal({})}
            icon={<Plus className="h-3.5 w-3.5" />}
            className="whitespace-nowrap shrink-0"
          >
            Schedule Job
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onRunAutoSchedule(true)}
            loading={autoScheduling}
            icon={<Sparkles className="h-3.5 w-3.5" />}
            className="whitespace-nowrap shrink-0"
          >
            Preview Plan
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onRunAutoSchedule(false)}
            loading={autoScheduling}
            loadingLabel="Scheduling…"
            icon={<Play className="h-3.5 w-3.5" />}
            className="whitespace-nowrap shrink-0"
          >
            Auto-Schedule Finite Capacity
          </Button>
        </div>
      </div>

      {dryRunMessage && (
        <InlineAlert tone="info" onDismiss={onDismissDryRun}>
          {dryRunMessage}
        </InlineAlert>
      )}

      {overview.conflicts.length > 0 && (
        <InlineAlert
          tone={overview.summary.criticalConflictCount > 0 ? 'error' : 'warning'}
          action={
            <Button variant="secondary" size="sm" onClick={onGoToBottlenecks}>
              Inspect Capacity
            </Button>
          }
        >
          <div className="space-y-1">
            <div className="font-semibold">
              {overview.conflicts.length} scheduling conflict(s) detected ({overview.summary.criticalConflictCount} critical)
            </div>
            <ul className="space-y-0.5 text-xs">
              {overview.conflicts.slice(0, 4).map(c => (
                <li key={c.id}>
                  <span className="font-semibold">{conflictTypeLabel(c.conflictType)}:</span> {c.message}
                </li>
              ))}
              {overview.conflicts.length > 4 && (
                <li className="text-slate-600 dark:text-slate-300">
                  +{overview.conflicts.length - 4} additional conflict(s) in schedule
                </li>
              )}
            </ul>
          </div>
        </InlineAlert>
      )}

      {/* Machine × Day Finite Capacity Timeline */}
      <Panel
        title="Machine × Day Finite-Capacity Schedule"
        description="Slots respect working shifts, press speed (PPM), maintenance blackouts, and downtime. Click any slot to reschedule or lock."
        icon={<CalendarClock className="h-4 w-4" />}
        bodyClassName="p-0"
      >
        {filteredMachines.length === 0 ? (
          <EmptyState
            title="No printing machines configured"
            description="Add a printing press in Machine Ops to start scheduling jobs."
          />
        ) : isMobileLayout ? (
          <div className="divide-y divide-slate-200 dark:divide-white/[0.08]">
            {filteredMachines.map(machine => {
              const machineSlots = filteredSlots
                .filter(s => s.machineId === machine.machineId)
                .sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart));
              return (
                <div key={machine.machineId} className="p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                        {machine.name}
                      </div>
                      <div className="mt-0.5 font-mono text-2xs text-slate-500 dark:text-slate-400">
                        {machine.machineCode} · {machine.effectiveSpeedPpm} ppm · {machine.supportsDuplex ? 'Duplex' : 'Simplex'}
                      </div>
                    </div>
                    {machine.isBottleneck ? (
                      <StatusBadge
                        tone={machine.bottleneckSeverity === 'critical' ? 'danger' : 'warning'}
                        showIcon
                      >
                        Bottleneck
                      </StatusBadge>
                    ) : machine.status !== 'active' ? (
                      <StatusBadge tone="neutral">{machine.status}</StatusBadge>
                    ) : null}
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-2xs text-slate-500 dark:text-slate-400">
                      <span>Load {machine.scheduledHours}h / {machine.netAvailableHours}h</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                        {machine.utilisationPct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                      <div
                        className={`h-full transition-all ${
                          machine.utilisationPct > 100
                            ? 'bg-rose-600 dark:bg-rose-400'
                            : machine.utilisationPct >= 85
                            ? 'bg-amber-500 dark:bg-amber-400'
                            : 'bg-brand-600 dark:bg-brand-400'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(2, machine.utilisationPct))}%` }}
                      />
                    </div>
                  </div>

                  {machineSlots.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 px-3 py-2.5 text-2xs text-slate-500 dark:border-white/10 dark:text-slate-400">
                      No slots scheduled in this horizon.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {machineSlots.map(slot => {
                        const hasConflict = conflictSlotIds.has(slot.id);
                        return (
                          <button
                            key={slot.id}
                            type="button"
                            onClick={() => onOpenScheduleModal({ jobId: slot.jobId, slot })}
                            className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                              hasConflict
                                ? 'border-rose-300 bg-rose-50/90 text-rose-900 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-100'
                                : 'border-slate-200 bg-slate-50/80 text-slate-800 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-2xs font-bold tabular-nums">{slot.jobNumber}</span>
                              <span className="flex items-center gap-1.5 font-mono text-2xs text-slate-500 dark:text-slate-400">
                                {slot.isLocked && <Lock className="h-3 w-3" aria-label="Locked slot" />}
                                {hasConflict && <AlertTriangle className="h-3 w-3 text-rose-600 dark:text-rose-400" aria-label="Conflict" />}
                                {formatUtcDateShort(slot.scheduledStart)} · {formatUtcTimeOnly(slot.scheduledStart)}–{formatUtcTimeOnly(slot.scheduledEnd)}
                              </span>
                            </div>
                            <div className="mt-0.5 flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold">{slot.jobTitle || '(untitled)'}</span>
                              <span className="font-mono text-2xs shrink-0 text-slate-500">{formatMinutesAsHours(slot.totalMinutes)}</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <DataTableShell>
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 dark:border-white/[0.08] dark:bg-white/[0.03]">
                  <th className="sticky left-0 z-10 min-w-[220px] border-r border-slate-200 bg-slate-50 px-3.5 py-2.5 text-2xs font-bold uppercase tracking-wider text-slate-600 dark:border-white/[0.08] dark:bg-slate-900 dark:text-slate-300">
                    Press / Capacity
                  </th>
                  {dayColumns.map(col => (
                    <th
                      key={col.date}
                      className="min-w-[148px] border-r border-slate-200/70 px-2.5 py-2 text-center last:border-r-0 dark:border-white/[0.06]"
                    >
                      <div className="text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        {DAY_NAMES[col.dayOfWeek]}
                      </div>
                      <div className="font-mono text-2xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                        {col.date.slice(5)}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.08]">
                {filteredMachines.map(machine => {
                  const capByDate = new Map(machine.dailyCapacity.map(d => [d.date, d]));
                  return (
                    <tr key={machine.machineId} className="align-top hover:bg-slate-50/50 dark:hover:bg-white/[0.015]">
                      <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-3.5 py-3 dark:border-white/[0.08] dark:bg-slate-900">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-slate-900 dark:text-white">
                              {machine.name}
                            </div>
                            <div className="mt-0.5 font-mono text-2xs text-slate-500 dark:text-slate-400">
                              {machine.machineCode} · {machine.effectiveSpeedPpm} ppm · {machine.supportsDuplex ? 'Duplex' : 'Simplex'}
                            </div>
                          </div>
                          {machine.isBottleneck ? (
                            <StatusBadge
                              tone={machine.bottleneckSeverity === 'critical' ? 'danger' : 'warning'}
                              showIcon
                            >
                              Bottleneck
                            </StatusBadge>
                          ) : machine.status !== 'active' ? (
                            <StatusBadge tone="neutral">{machine.status}</StatusBadge>
                          ) : null}
                        </div>

                        <div className="mt-2.5 space-y-1">
                          <div className="flex items-center justify-between text-2xs text-slate-500 dark:text-slate-400">
                            <span>Load {machine.scheduledHours}h / {machine.netAvailableHours}h</span>
                            <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                              {machine.utilisationPct}%
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                            <div
                              className={`h-full transition-all ${
                                machine.utilisationPct > 100
                                  ? 'bg-rose-600 dark:bg-rose-400'
                                  : machine.utilisationPct >= 85
                                  ? 'bg-amber-500 dark:bg-amber-400'
                                  : 'bg-brand-600 dark:bg-brand-400'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(2, machine.utilisationPct))}%` }}
                            />
                          </div>
                        </div>
                      </td>

                      {dayColumns.map(col => {
                        const dayCap = capByDate.get(col.date);
                        const daySlots = getSlotsForMachineAndDay(machine.machineId, col.date);
                        const isOffDay = dayCap ? dayCap.availableMinutes <= 0 : false;
                        return (
                          <td
                            key={col.date}
                            className={`border-r border-slate-200/70 p-2 last:border-r-0 dark:border-white/[0.06] ${
                              isOffDay ? 'bg-slate-50/90 dark:bg-white/[0.02]' : ''
                            }`}
                          >
                            <div className="mb-1.5 flex items-center justify-between font-mono text-2xs tabular-nums text-slate-400">
                              <span>
                                {dayCap
                                  ? dayCap.availableMinutes > 0
                                    ? `${dayCap.scheduledHours}/${dayCap.availableHours}h`
                                    : 'Off'
                                  : '—'}
                              </span>
                              {dayCap && dayCap.blockedMinutes > 0 && (
                                <span className="text-amber-600 dark:text-amber-400" title="Blocked maintenance/downtime">
                                  -{Math.round(dayCap.blockedMinutes)}m
                                </span>
                              )}
                            </div>

                            <div className="space-y-1.5">
                              {daySlots.map(slot => {
                                const hasConflict = conflictSlotIds.has(slot.id);
                                return (
                                  <button
                                    key={`${slot.id}-${col.date}`}
                                    type="button"
                                    onClick={() => onOpenScheduleModal({ jobId: slot.jobId, slot })}
                                    className={`w-full rounded-md border px-2 py-1.5 text-left transition-colors ${
                                      hasConflict
                                        ? 'border-rose-300 bg-rose-50/90 text-rose-900 hover:border-rose-400 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-100'
                                        : 'border-slate-200 bg-slate-50/80 text-slate-800 hover:border-brand-400 hover:bg-brand-50/50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:hover:border-brand-400/60'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="font-mono text-2xs font-bold tabular-nums">
                                        {slot.jobNumber}
                                      </span>
                                      <span className="flex items-center gap-1">
                                        {slot.isLocked && (
                                          <Lock className="h-3 w-3 text-slate-500 dark:text-slate-300" aria-label="Locked slot" />
                                        )}
                                        {hasConflict && (
                                          <AlertTriangle className="h-3 w-3 text-rose-600 dark:text-rose-400" aria-label="Conflict" />
                                        )}
                                      </span>
                                    </div>
                                    <div className="mt-0.5 truncate text-[11px] font-medium">
                                      {slot.jobTitle || '(untitled)'}
                                    </div>
                                    <div className="mt-1 flex items-center justify-between font-mono text-2xs tabular-nums text-slate-500 dark:text-slate-400">
                                      <span>
                                        {formatUtcTimeOnly(slot.scheduledStart)}–{formatUtcTimeOnly(slot.scheduledEnd)}
                                      </span>
                                      <span>{formatMinutesAsHours(slot.totalMinutes)}</span>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableShell>
        )}
      </Panel>

      {/* Unscheduled / Queued Jobs Table */}
      <Panel
        title="Unscheduled & Queued Jobs"
        description="Active production jobs awaiting press slot placement, with finite-capacity completion projections."
        bodyClassName="p-0"
      >
        {filteredUnscheduled.length === 0 ? (
          <EmptyState
            title="All active jobs are scheduled"
            description="Every active production job in this view has an assigned press time window."
          />
        ) : isMobileLayout ? (
          <div className="record-card-list">
            {filteredUnscheduled.map((job: JobDelayForecast) => {
              const risk = delayRiskMeta(job.delayRisk);
              return (
                <MobileRecordCard
                  key={job.jobId}
                  title={job.jobNumber}
                  subtitle={`${job.title || '(untitled)'} · ${job.customerName || '—'} · ${job.printSide || 'simplex'}`}
                  badge={
                    <div className="flex flex-wrap items-center gap-1">
                      <StatusBadge tone={priorityTone(job.priorityLevel)}>{job.priorityLevel}</StatusBadge>
                      <StatusBadge tone={risk.tone} showIcon>{risk.label}</StatusBadge>
                    </div>
                  }
                  fields={[
                    { label: 'Impressions', value: job.impressions.toLocaleString() },
                    { label: 'Est. Duration', value: formatMinutesAsHours(job.estimatedTotalMinutes) },
                    { label: 'Due Date', value: formatUtcDateShort(job.dueDate) },
                    { label: 'Projected ETA', value: formatUtcDateTime(job.estimatedCompletionAt) },
                  ]}
                  actions={
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onOpenScheduleModal({ jobId: job.jobId })}
                    >
                      Schedule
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
                  <th className="px-4 py-2.5 text-right">Impressions</th>
                  <th className="px-4 py-2.5 text-right">Est. Duration</th>
                  <th className="px-4 py-2.5">Due Date</th>
                  <th className="px-4 py-2.5">Projected ETA</th>
                  <th className="px-4 py-2.5">Risk</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                {filteredUnscheduled.map((job: JobDelayForecast) => {
                  const risk = delayRiskMeta(job.delayRisk);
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
                          {job.customerName || '—'} · {job.printSide || 'simplex'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge tone={priorityTone(job.priorityLevel)}>
                          {job.priorityLevel}
                        </StatusBadge>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {job.impressions.toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {formatMinutesAsHours(job.estimatedTotalMinutes)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
                        {formatUtcDateShort(job.dueDate)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-200">
                        {formatUtcDateTime(job.estimatedCompletionAt)}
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
                          onClick={() => onOpenScheduleModal({ jobId: job.jobId })}
                        >
                          Schedule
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
