import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { printingApi, ApiPrintingJob } from '../../services/printingApi';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { formatCurrency } from '../../utils/currency';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  Clock,
  Gauge,
  KanbanSquare,
  Loader2,
  Printer,
  RefreshCw,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  ModalBody,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  StatCard,
  StatusBadge,
  Tabs,
  type TabOption,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { appDialog } from '../../design-system';
import { FiniteScheduleTimelinePanel } from '../production/FiniteScheduleTimelinePanel';
import { CapacityBottlenecksPanel } from '../production/CapacityBottlenecksPanel';
import { MachineCalendarsPanel } from '../production/MachineCalendarsPanel';
import { ScheduleJobModal } from '../production/ScheduleJobModal';
import {
  formatUtcDateShort,
  formatUtcDateTime,
  priorityTone,
  type PriorityLevel,
  type ProductionPlanningOverview,
  type ScheduleSlotRecord,
} from '../production/planningTypes';
import {
  OPEN_JOB_EVENT,
  consumePendingJobTarget,
  type GenericRecordOpenTarget,
} from '../../services/recordNavigation';

/** Preferred left-to-right column order; any other statuses append in alpha order. */
const STATUS_ORDER = [
  'draft',
  'budget_approved',
  'approved',
  'queued',
  'scheduled',
  'in_production',
  'printing',
  'in_progress',
  'finishing',
  'qc_pending',
  'qc_hold',
  'qc_passed',
  'ready',
  'partial_delivery',
  'delivered',
  'completed',
  'invoiced',
  'cancelled',
];

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  budget_approved: 'Budget Approved',
  approved: 'Approved',
  queued: 'Queued',
  scheduled: 'Scheduled',
  in_production: 'In Production',
  printing: 'Printing',
  in_progress: 'Printing',
  finishing: 'Finishing',
  qc_pending: 'QC Pending',
  qc_hold: 'QC Hold',
  qc_passed: 'QC Passed',
  ready: 'Ready',
  partial_delivery: 'Partial Delivery',
  delivered: 'Delivered',
  completed: 'Completed',
  invoiced: 'Invoiced',
  cancelled: 'Cancelled',
};

type ScheduleTabId = 'schedule' | 'bottlenecks' | 'calendars' | 'kanban';

/**
 * Finite-capacity production planning, scheduling, capacity/bottleneck analytics,
 * machine shift calendars, and stage-based Kanban board.
 */
export const ProductionScheduleView: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const { companyProfile } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';

  const [activeTab, setActiveTab] = useState<ScheduleTabId>('schedule');
  const [horizonDays, setHorizonDays] = useState<number>(14);
  const [mobileStageFilter, setMobileStageFilter] = useState<string>('all');

  // Seed from the tenant-scoped cache for the initial horizon (14 days); a
  // horizon change re-runs `load`, which reseeds in place when that horizon
  // was fetched before instead of flashing the per-tab LoadingState.
  const initialCache = useMemo(
    () =>
      getViewCache<{ jobs: ApiPrintingJob[]; overview: ProductionPlanningOverview | null }>(
        'production-schedule:14',
        activeCompany?.id
      ),
    [activeCompany?.id]
  );
  const [jobs, setJobs] = useState<ApiPrintingJob[]>(() => initialCache?.jobs ?? []);
  const [overview, setOverview] = useState<ProductionPlanningOverview | null>(
    () => initialCache?.overview ?? null
  );
  const [loading, setLoading] = useState(() => !initialCache);
  const [error, setError] = useState<string | null>(null);
  const [planningError, setPlanningError] = useState<string | null>(null);

  const [autoScheduling, setAutoScheduling] = useState(false);
  const [dryRunMessage, setDryRunMessage] = useState<string | null>(null);

  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [modalJobId, setModalJobId] = useState<number | null>(null);
  const [modalSlot, setModalSlot] = useState<ScheduleSlotRecord | null>(null);

  const [selected, setSelected] = useState<ApiPrintingJob | null>(null);
  const [expandedParent, setExpandedParent] = useState<number | null>(null);
  const [profit, setProfit] = useState<any | null>(null);
  const [profitLoading, setProfitLoading] = useState(false);
  const [profitError, setProfitError] = useState<string | null>(null);
  const [pendingJobTarget, setPendingJobTarget] = useState<GenericRecordOpenTarget | null>(() => consumePendingJobTarget());

  useEffect(() => {
    const onOpenJob = (e: Event) => {
      const detail = (e as CustomEvent<GenericRecordOpenTarget>).detail;
      if (detail) setPendingJobTarget(detail);
    };
    window.addEventListener(OPEN_JOB_EVENT, onOpenJob);
    return () => window.removeEventListener(OPEN_JOB_EVENT, onOpenJob);
  }, []);

  // Dedicated operation capture (feeds WIP, profitability & spoilage reports)
  const [opStage, setOpStage] = useState('press_run');
  const [opMachineId, setOpMachineId] = useState('');
  const [opGoodSheets, setOpGoodSheets] = useState('');
  const [opSpoilageSheets, setOpSpoilageSheets] = useState('');
  const [opProducedQty, setOpProducedQty] = useState('');
  const [opHours, setOpHours] = useState('');
  const [opLabourRate, setOpLabourRate] = useState('');
  const [opImpressions, setOpImpressions] = useState('');
  const [opDate, setOpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [opSaving, setOpSaving] = useState(false);

  useEffect(() => {
    if (!selected) return;
    setOpStage('press_run');
    setOpMachineId('');
    setOpGoodSheets('');
    setOpSpoilageSheets('');
    setOpProducedQty('');
    setOpHours('');
    setOpLabourRate('');
    setOpImpressions('');
    setOpDate(new Date().toISOString().slice(0, 10));
  }, [selected?.id]);

  const submitOperation = async () => {
    if (!selected) return;
    setOpSaving(true);
    try {
      await printingApi.recordJobOperation(selected.id, {
        stage: opStage,
        machineId: opMachineId ? Number(opMachineId) : undefined,
        goodSheets: Number(opGoodSheets) || 0,
        spoilageSheets: Number(opSpoilageSheets) || 0,
        producedQtyAdded: Number(opProducedQty) || 0,
        actualHours: opHours || 0,
        labourRatePerHour: opLabourRate || 0,
        impressionsRun: Number(opImpressions) || 0,
        operationDate: opDate || undefined,
      });
      await appDialog.alert({ title: 'Operation Recorded', message: 'Production operation saved — WIP, profitability and spoilage figures updated.', tone: 'emerald' });
      await load();
      const fresh = await printingApi.getJobProfitability(selected.id).catch(() => null);
      if (fresh) setProfit(fresh);
    } catch (e: any) {
      await appDialog.alert({ title: 'Operation Failed', message: e?.message || 'Failed to record operation. Approve the job budget first if required.', tone: 'rose' });
    } finally {
      setOpSaving(false);
    }
  };

  const load = useCallback(async () => {
    const cacheKey = `production-schedule:${horizonDays}`;
    const cached = getViewCache<{ jobs: ApiPrintingJob[]; overview: ProductionPlanningOverview | null }>(
      cacheKey,
      activeCompany?.id
    );
    if (cached) {
      setJobs(cached.jobs);
      setOverview(cached.overview);
    } else {
      setLoading(true);
    }
    setError(null);
    setPlanningError(null);
    try {
      const [jobsResult, planningResult] = await Promise.allSettled([
        printingApi.listJobs(),
        commercialApi.getProductionPlanningOverview({ horizonDays }),
      ]);

      let nextJobs: ApiPrintingJob[] | null = null;
      let nextOverview: ProductionPlanningOverview | null = null;
      let planningOk = false;

      if (jobsResult.status === 'fulfilled') {
        nextJobs = jobsResult.value;
        setJobs(jobsResult.value);
      } else {
        throw jobsResult.reason;
      }

      if (planningResult.status === 'fulfilled') {
        planningOk = true;
        nextOverview = planningResult.value as ProductionPlanningOverview;
        setOverview(nextOverview);
      } else {
        setOverview(null);
        setPlanningError(planningResult.reason?.message || 'Finite-capacity planning overview unavailable');
      }

      if (nextJobs && planningOk) {
        setViewCache(cacheKey, { jobs: nextJobs, overview: nextOverview }, activeCompany?.id);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load production jobs');
    } finally {
      setLoading(false);
    }
  }, [horizonDays, activeCompany?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRunAutoSchedule = async (dryRun: boolean) => {
    setAutoScheduling(true);
    setDryRunMessage(null);
    try {
      const res = await commercialApi.runProductionAutoSchedule({
        horizonDays,
        respectLocked: true,
        dryRun,
      });
      const scheduledCount = Number(res?.scheduledCount ?? res?.placements?.length ?? 0);
      const unplacedCount = Array.isArray(res?.unscheduledJobIds) ? res.unscheduledJobIds.length : 0;
      const lockedCount = Number(res?.lockedCount ?? 0);
      setDryRunMessage(
        dryRun
          ? `Dry-run preview: ${scheduledCount} job(s) can be scheduled (${lockedCount} locked preserved, ${unplacedCount} unplaced due to missing active compatible press).`
          : `Auto-scheduled ${scheduledCount} job(s) into finite shift windows (${lockedCount} locked preserved${unplacedCount > 0 ? `, ${unplacedCount} unplaced` : ''}).`
      );
      if (!dryRun) {
        await load();
      }
    } catch (err: any) {
      setDryRunMessage(`Auto-schedule error: ${err?.message || 'Unable to schedule jobs'}`);
    } finally {
      setAutoScheduling(false);
    }
  };

  const openScheduleModal = (opts: { jobId?: number; slot?: ScheduleSlotRecord }) => {
    setModalJobId(opts.jobId ?? opts.slot?.jobId ?? null);
    setModalSlot(opts.slot ?? null);
    setScheduleModalOpen(true);
  };

  const openJob = async (job: ApiPrintingJob) => {
    setSelected(job);
    setProfit(null);
    setProfitError(null);
    setProfitLoading(true);
    try {
      const report = await printingApi.getJobProfitability(job.id);
      setProfit(report);
    } catch (err: any) {
      setProfitError(err?.message || 'Profitability unavailable for this job');
    } finally {
      setProfitLoading(false);
    }
  };

  // Deep-link: open the job targeted by record navigation (e.g. from
  // Finance Controls operational reports) once the job list has loaded.
  useEffect(() => {
    if (!pendingJobTarget) return;
    const match = jobs.find(
      j =>
        (pendingJobTarget.recordId != null && j.id === pendingJobTarget.recordId) ||
        (pendingJobTarget.recordNumber != null && j.jobNumber === pendingJobTarget.recordNumber)
    );
    if (match) {
      setPendingJobTarget(null);
      void openJob(match);
    }
  }, [jobs, pendingJobTarget]);

  const columns = useMemo(() => {
    const standalone = jobs.filter(
      j => j.jobType !== 'exam_batch' && j.parentJobId == null
    );
    const groups = new Map<string, ApiPrintingJob[]>();
    for (const job of standalone) {
      const key = job.status || 'draft';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(job);
    }
    const known = STATUS_ORDER.filter(s => groups.has(s));
    const extra = Array.from(groups.keys())
      .filter(s => !STATUS_ORDER.includes(s))
      .sort();
    return [...known, ...extra].map(status => ({ status, jobs: groups.get(status)! }));
  }, [jobs]);

  const examParents = useMemo(() => {
    const parents = jobs.filter(j => j.jobType === 'exam_batch');
    const childrenByParent = new Map<number, ApiPrintingJob[]>();
    for (const j of jobs) {
      if (j.parentJobId != null) {
        const list = childrenByParent.get(j.parentJobId) || [];
        list.push(j);
        childrenByParent.set(j.parentJobId, list);
      }
    }
    return parents.map(p => ({ parent: p, children: childrenByParent.get(p.id) || [] }));
  }, [jobs]);

  const summary = overview?.summary;

  const tabs: TabOption<ScheduleTabId>[] = [
    {
      id: 'schedule',
      label: 'Finite Schedule',
      icon: <CalendarClock className="h-3.5 w-3.5" />,
      badge: summary ? `${summary.scheduledJobs}/${summary.activeJobs}` : undefined,
    },
    {
      id: 'bottlenecks',
      label: 'Capacity & Delays',
      icon: <Gauge className="h-3.5 w-3.5" />,
      badge: summary && (summary.bottleneckMachineCount > 0 || summary.delayedJobCount > 0)
        ? summary.bottleneckMachineCount + summary.delayedJobCount
        : undefined,
    },
    {
      id: 'calendars',
      label: 'Shifts & Calendars',
      icon: <CalendarDays className="h-3.5 w-3.5" />,
      badge: overview ? overview.machines.length : undefined,
    },
    {
      id: 'kanban',
      label: 'Stage Board & Ops',
      icon: <KanbanSquare className="h-3.5 w-3.5" />,
      badge: jobs.length,
    },
  ];

  return (
    <PageShell>
      <PageHeader
        title="Production Planning & Schedule"
        subtitle={`${summary ? `${summary.activeJobs} active · ${summary.scheduledJobs} scheduled across ${summary.activeMachines} active press(es)` : `${jobs.length} job(s) across ${columns.length} stage(s)`}`}
        icon={<Printer className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={load}
            loading={loading}
            loadingLabel="Refreshing…"
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            className="whitespace-nowrap shrink-0"
          >
            Refresh
          </Button>
        }
      />

      {/* Top KPI Summary Strip */}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 min-[768px]:grid-cols-3 min-[1200px]:grid-cols-5">
        <StatCard
          label="Scheduled Jobs"
          value={summary ? `${summary.scheduledJobs} / ${summary.activeJobs}` : String(jobs.length)}
          hint={summary ? `${summary.unscheduledJobs} awaiting press slot` : 'Active production queue'}
          icon={<CalendarClock className="h-4 w-4" />}
          tone="blue"
          loading={loading && !overview}
        />
        <StatCard
          label="Fleet Utilisation"
          value={summary ? `${summary.avgUtilisationPct}%` : '—'}
          hint={summary ? `${summary.fleetScheduledHours}h / ${summary.fleetAvailableHours}h net` : undefined}
          progressPct={summary ? Math.min(100, summary.avgUtilisationPct) : undefined}
          icon={<Gauge className="h-4 w-4" />}
          tone={
            summary && summary.avgUtilisationPct >= 95
              ? 'rose'
              : summary && summary.avgUtilisationPct >= 80
              ? 'amber'
              : 'emerald'
          }
          loading={loading && !overview}
        />
        <StatCard
          label="Schedule Conflicts"
          value={summary ? String(summary.conflictCount) : '0'}
          hint={summary ? `${summary.criticalConflictCount} critical overlap/downtime` : 'No conflicts'}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone={summary && summary.conflictCount > 0 ? 'rose' : 'emerald'}
          loading={loading && !overview}
        />
        <StatCard
          label="Bottleneck Presses"
          value={summary ? String(summary.bottleneckMachineCount) : '0'}
          hint={summary ? `${summary.fleetBacklogHours}h unscheduled backlog` : undefined}
          icon={<Wrench className="h-4 w-4" />}
          tone={summary && summary.bottleneckMachineCount > 0 ? 'amber' : 'neutral'}
          loading={loading && !overview}
        />
        <StatCard
          label="Delayed / At Risk"
          value={summary ? `${summary.delayedJobCount} / ${summary.atRiskJobCount}` : '0 / 0'}
          hint="Projected past due date"
          icon={<Clock className="h-4 w-4" />}
          tone={
            summary && summary.delayedJobCount > 0
              ? 'rose'
              : summary && summary.atRiskJobCount > 0
              ? 'amber'
              : 'emerald'
          }
          loading={loading && !overview}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          tabs={tabs}
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel="Production planning sections"
        />
      </div>

      {error && (
        <ErrorState message={error} onRetry={load} />
      )}

      {planningError && activeTab !== 'kanban' && (
        <InlineAlert tone="warning">{planningError}</InlineAlert>
      )}

      {/* Tab 1: Finite Schedule */}
      {activeTab === 'schedule' && (
        <div role="tabpanel" id="panel-schedule" aria-labelledby="tab-schedule">
          {loading && !overview ? (
            <LoadingState label="Computing finite-capacity schedule…" />
          ) : overview ? (
            <FiniteScheduleTimelinePanel
              overview={overview}
              horizonDays={horizonDays}
              onChangeHorizon={setHorizonDays}
              onRunAutoSchedule={handleRunAutoSchedule}
              autoScheduling={autoScheduling}
              dryRunMessage={dryRunMessage}
              onDismissDryRun={() => setDryRunMessage(null)}
              onOpenScheduleModal={openScheduleModal}
              onGoToBottlenecks={() => setActiveTab('bottlenecks')}
            />
          ) : (
            <EmptyState
              title="Planning data unavailable"
              description="Switch to Stage Board & Ops or retry loading the finite-capacity planner."
            />
          )}
        </div>
      )}

      {/* Tab 2: Capacity & Bottlenecks */}
      {activeTab === 'bottlenecks' && (
        <div role="tabpanel" id="panel-bottlenecks" aria-labelledby="tab-bottlenecks">
          {loading && !overview ? (
            <LoadingState label="Analyzing press capacity and delivery ETAs…" />
          ) : overview ? (
            <CapacityBottlenecksPanel
              overview={overview}
              onOpenScheduleModal={openScheduleModal}
            />
          ) : (
            <EmptyState
              title="Capacity analysis unavailable"
              description="Retry loading production planning metrics."
            />
          )}
        </div>
      )}

      {/* Tab 3: Shifts & Calendars */}
      {activeTab === 'calendars' && (
        <div role="tabpanel" id="panel-calendars" aria-labelledby="tab-calendars">
          {loading && !overview ? (
            <LoadingState label="Loading machine calendars and downtime logs…" />
          ) : overview ? (
            <MachineCalendarsPanel overview={overview} onRefresh={load} />
          ) : (
            <EmptyState
              title="Machine calendars unavailable"
              description="Retry loading press shift configurations."
            />
          )}
        </div>
      )}

      {/* Tab 4: Existing Stage Kanban Board & Machine Ops */}
      {activeTab === 'kanban' && (
        <div role="tabpanel" id="panel-kanban" aria-labelledby="tab-kanban" className="space-y-5">
          <div className="surface p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1">
                <Wrench className="w-3.5 h-3.5" /> Machine Ops
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => openScheduleModal({})}
              >
                Finite Schedule Job
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const jobRaw = await appDialog.prompt({
                    title: 'Assign Machine to Job',
                    message: 'Enter the printing job ID to assign.',
                    label: 'Job ID',
                    inputType: 'number',
                    required: true,
                  });
                  if (!jobRaw) return;
                  const machineRaw = await appDialog.prompt({
                    title: 'Select Machine',
                    message: 'Enter the machine ID to assign to this job.',
                    label: 'Machine ID',
                    inputType: 'number',
                    required: true,
                  });
                  const jobId = Number(jobRaw);
                  const machineId = Number(machineRaw);
                  if (!jobId || !machineId) return;
                  try {
                    await commercialApi.assignJobMachine(jobId, { machineId });
                    await appDialog.alert({
                      title: 'Machine Assigned',
                      message: `Machine #${machineId} assigned to Job #${jobId}.`,
                      tone: 'emerald',
                    });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({
                      title: 'Assignment Failed',
                      message: e?.message || 'Failed to assign machine.',
                      tone: 'rose',
                    });
                  }
                }}
              >
                Assign Machine
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const jobRaw = await appDialog.prompt({
                    title: 'Move Job Stage',
                    message: 'Enter the printing job ID to update.',
                    label: 'Job ID',
                    inputType: 'number',
                    required: true,
                  });
                  if (!jobRaw) return;
                  const toStatus = await appDialog.prompt({
                    title: 'Target Production Stage',
                    message: 'Specify the new status (queued, in_production, finishing, qc_pending, ready, completed).',
                    label: 'New status',
                    defaultValue: 'in_production',
                    required: true,
                  });
                  const jobId = Number(jobRaw);
                  if (!jobId || !toStatus) return;
                  try {
                    await commercialApi.moveJobStage(jobId, { toStatus });
                    await appDialog.alert({
                      title: 'Stage Updated',
                      message: `Job #${jobId} moved to ${toStatus}.`,
                      tone: 'emerald',
                    });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({
                      title: 'Stage Update Failed',
                      message: e?.message || 'Failed to move job stage.',
                      tone: 'rose',
                    });
                  }
                }}
              >
                Move Stage
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const raw = await appDialog.prompt({
                    title: 'Cancel Job',
                    message: 'Enter the printing job ID to cancel.',
                    label: 'Job ID',
                    inputType: 'number',
                    required: true,
                  });
                  const id = Number(raw);
                  if (!id) return;
                  const reason = await appDialog.prompt({
                    title: 'Cancellation Reason',
                    message: 'Why is this job being cancelled?',
                    label: 'Reason',
                    required: false,
                  });
                  try {
                    await printingApi.cancelJob(id, reason || undefined);
                    await appDialog.alert({ title: 'Job Cancelled', message: `Job #${id} cancelled.`, tone: 'emerald' });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({ title: 'Cancel Failed', message: e?.message || 'Failed to cancel job.', tone: 'rose' });
                  }
                }}
              >
                Cancel Job
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const raw = await appDialog.prompt({
                    title: 'Invoice Job',
                    message: 'Enter the printing job ID to invoice.',
                    label: 'Job ID',
                    inputType: 'number',
                    required: true,
                  });
                  const id = Number(raw);
                  if (!id) return;
                  try {
                    await printingApi.invoiceJob(id);
                    await appDialog.alert({ title: 'Job Invoiced', message: `Job #${id} invoiced.`, tone: 'emerald' });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({ title: 'Invoice Failed', message: e?.message || 'Failed to invoice job.', tone: 'rose' });
                  }
                }}
              >
                Invoice Job
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const raw = await appDialog.prompt({
                    title: 'Reprint Job',
                    message: 'Enter the printing job ID to reprint.',
                    label: 'Job ID',
                    inputType: 'number',
                    required: true,
                  });
                  const id = Number(raw);
                  if (!id) return;
                  try {
                    await printingApi.reprintJob(id);
                    await appDialog.alert({ title: 'Reprint Created', message: `Reprint of job #${id} created.`, tone: 'emerald' });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({ title: 'Reprint Failed', message: e?.message || 'Failed to reprint job.', tone: 'rose' });
                  }
                }}
              >
                Reprint
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const raw = await appDialog.prompt({
                    title: 'Approve Job Budget',
                    message: 'Enter the printing job ID to approve the budget.',
                    label: 'Job ID',
                    inputType: 'number',
                    required: true,
                  });
                  const id = Number(raw);
                  if (!id) return;
                  try {
                    await printingApi.approveBudget(id);
                    await appDialog.alert({ title: 'Budget Approved', message: `Budget for job #${id} approved.`, tone: 'emerald' });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({ title: 'Approval Failed', message: e?.message || 'Failed to approve budget.', tone: 'rose' });
                  }
                }}
              >
                Approve Budget
              </button>
              {([
                ['Reserve', (id: number, p: any) => printingApi.reserveJobMaterials(id, p)],
                ['Issue', (id: number, p: any) => printingApi.issueJobMaterials(id, p)],
                ['Consume', (id: number, p: any) => printingApi.consumeJobMaterials(id, p)],
                ['Return', (id: number, p: any) => printingApi.returnJobMaterials(id, p)],
                ['Operation', (id: number, p: any) => printingApi.recordJobOperation(id, p)],
                ['Finishing', (id: number, p: any) => printingApi.recordJobFinishing(id, p)],
                ['QC', (id: number, p: any) => printingApi.recordJobQc(id, p)],
              ] as Array<[string, (id: number, p: any) => Promise<any>]>).map(([label, fn]) => (
                <button
                  key={label}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={async () => {
                    const raw = await appDialog.prompt({
                      title: `${label} — Job`,
                      message: 'Enter the printing job ID.',
                      label: 'Job ID',
                      inputType: 'number',
                      required: true,
                    });
                    const id = Number(raw);
                    if (!id) return;
                    const pj = await appDialog.prompt({
                      title: `${label} — Payload`,
                      message: 'JSON payload (e.g. {"lines":[{"itemId":1,"qty":10}]}), or leave blank.',
                      label: 'Payload (JSON)',
                      required: false,
                    });
                    let payload: any = {};
                    if (pj && pj.trim()) {
                      try {
                        payload = JSON.parse(pj);
                      } catch {
                        await appDialog.alert({ title: 'Invalid JSON', message: 'Payload must be valid JSON.', tone: 'rose' });
                        return;
                      }
                    }
                    try {
                      await fn(id, payload);
                      await appDialog.alert({ title: label, message: `${label} recorded for job #${id}.`, tone: 'emerald' });
                      load();
                    } catch (e: any) {
                      await appDialog.alert({ title: `${label} Failed`, message: e?.message || `Failed to ${label.toLowerCase()} job.`, tone: 'rose' });
                    }
                  }}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const name = await appDialog.prompt({ title: 'New Machine', message: 'Machine name / identifier.', label: 'Name', required: true });
                  if (!name) return;
                  const type = await appDialog.prompt({ title: 'Machine Type', message: 'e.g. digital_press, offset_press, photocopier', label: 'Type', required: false });
                  try {
                    await printingApi.createMachine({ name, machineType: type || undefined });
                    await appDialog.alert({ title: 'Machine Added', message: `Machine "${name}" created.`, tone: 'emerald' });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({ title: 'Create Failed', message: e?.message || 'Failed to create machine.', tone: 'rose' });
                  }
                }}
              >
                New Machine
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const machineRaw = await appDialog.prompt({
                    title: 'Log Machine Downtime',
                    message: 'Enter the machine ID experiencing downtime.',
                    label: 'Machine ID',
                    inputType: 'number',
                    required: true,
                  });
                  const machineId = Number(machineRaw);
                  if (!machineId) return;
                  const reasonInput = await appDialog.prompt({
                    title: 'Downtime Reason',
                    message: 'Describe the cause of downtime.',
                    label: 'Reason',
                    defaultValue: 'Maintenance',
                    required: true,
                  });
                  if (reasonInput === null) return;
                  const reason = reasonInput.trim() || 'Maintenance';
                  try {
                    await commercialApi.logMachineDowntime(machineId, {
                      reason,
                      startedAt: new Date().toISOString(),
                    });
                    await appDialog.alert({ title: 'Downtime Logged', message: `Recorded downtime for Machine #${machineId}.`, tone: 'emerald' });
                    load();
                  } catch (e: any) {
                    await appDialog.alert({ title: 'Log Failed', message: e?.message || 'Failed to log downtime.', tone: 'rose' });
                  }
                }}
              >
                Log Downtime
              </button>
            </div>
          </div>

          {examParents.length > 0 && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                <Printer className="w-3.5 h-3.5" /> Examination Production
              </div>
              {examParents.map(({ parent, children }) => {
                const done = children.filter(c =>
                  ['completed', 'qc_passed', 'packed', 'dispatched', 'delivered', 'invoiced'].includes(c.status)
                ).length;
                const pct = children.length > 0 ? Math.round((done / children.length) * 100) : 0;
                const open = expandedParent === parent.id;
                return (
                  <div key={parent.id} className="rounded-lg border border-slate-200 dark:border-slate-800">
                    <button
                      onClick={() => setExpandedParent(open ? null : parent.id)}
                      className="w-full text-left p-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-2xs font-bold text-slate-500">{parent.jobNumber}</span>
                        <span className="text-2xs text-slate-400">{STATUS_LABEL[parent.status] || parent.status}</span>
                      </div>
                      <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {parent.title || '(untitled)'}
                      </div>
                      <div className="text-2xs text-slate-500 truncate">{parent.customerName || '—'}</div>
                      <div className="mt-2 flex items-center justify-between text-2xs text-slate-500">
                        <span>{children.length} subject item(s)</span>
                        <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{pct}% complete</span>
                      </div>
                      <div className="mt-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                      </div>
                    </button>
                    {open && (
                      <div className="border-t border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                        {children.length === 0 ? (
                          <div className="p-3 text-2xs text-slate-400">No subject items linked yet.</div>
                        ) : (
                          children.map(c => (
                            <div key={c.id} className="flex items-center justify-between gap-2 p-2.5 text-2xs">
                              <div className="min-w-0">
                                <div className="font-mono text-2xs text-slate-400">{c.jobNumber}</div>
                                <div className="truncate text-slate-700 dark:text-slate-200">{c.title || '(untitled)'}</div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="text-slate-500">
                                  {c.copies} copies · {formatCurrency(Number(c.totalCost) || 0, currency)}
                                </div>
                                <div className="text-slate-400">{STATUS_LABEL[c.status] || c.status}</div>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {loading ? (
            <LoadingState label="Loading production jobs…" />
          ) : columns.length === 0 ? (
            <EmptyState
              title="No production jobs yet"
              description="Create a printing job to see it move across production stages."
            />
          ) : isMobileLayout ? (
            <div className="space-y-4">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setMobileStageFilter('all')}
                  className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    mobileStageFilter === 'all'
                      ? 'border-brand-500 bg-brand-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  All Stages ({jobs.filter(j => j.jobType !== 'exam_batch' && j.parentJobId == null).length})
                </button>
                {columns.map(col => (
                  <button
                    key={col.status}
                    type="button"
                    onClick={() => setMobileStageFilter(col.status)}
                    className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      mobileStageFilter === col.status
                        ? 'border-brand-500 bg-brand-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                    }`}
                  >
                    {STATUS_LABEL[col.status] || col.status} ({col.jobs.length})
                  </button>
                ))}
              </div>

              <div className="space-y-4">
                {columns
                  .filter(col => mobileStageFilter === 'all' || col.status === mobileStageFilter)
                  .map(col => (
                    <div key={col.status} className="space-y-2">
                      <div className="flex items-center justify-between px-1">
                        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                          {STATUS_LABEL[col.status] || col.status}
                        </h2>
                        <span className="text-2xs font-bold text-slate-400">{col.jobs.length}</span>
                      </div>
                      <div className="space-y-2">
                        {col.jobs.map(job => (
                          <button
                            key={job.id}
                            onClick={() => openJob(job)}
                            className="w-full text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 hover:border-brand-400 dark:hover:border-brand-500 transition-colors shadow-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-2xs font-bold text-slate-500">{job.jobNumber}</span>
                              <span className="text-2xs text-slate-400">
                                {job.dueDate ? `Due ${formatUtcDateShort(job.dueDate)}` : String(job.jobDate || '').slice(0, 10)}
                              </span>
                            </div>
                            <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {job.title || '(untitled)'}
                            </div>
                            <div className="text-2xs text-slate-500 truncate">{job.customerName || '—'}</div>
                            <div className="mt-2 flex items-center justify-between text-2xs">
                              <span className="text-slate-400">
                                {job.sheetsUsed || job.copies} shts · {job.pages} pp
                              </span>
                              <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                                {formatCurrency(Number(job.manualSellingPrice) || 0, currency)}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          ) : (
            <div className="flex gap-4 overflow-x-auto pb-2">
              {columns.map(col => (
                <div key={col.status} className="flex-shrink-0 w-72">
                  <div className="flex items-center justify-between px-1 pb-2">
                    <h2 className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                      {STATUS_LABEL[col.status] || col.status}
                    </h2>
                    <span className="text-2xs font-bold text-slate-400">{col.jobs.length}</span>
                  </div>
                  <div className="space-y-2">
                    {col.jobs.map(job => (
                      <button
                        key={job.id}
                        onClick={() => openJob(job)}
                        className="w-full text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 hover:border-brand-400 dark:hover:border-brand-500 transition-colors shadow-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-2xs font-bold text-slate-500">{job.jobNumber}</span>
                          <span className="text-2xs text-slate-400">
                            {job.dueDate ? `Due ${formatUtcDateShort(job.dueDate)}` : String(job.jobDate || '').slice(0, 10)}
                          </span>
                        </div>
                        <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {job.title || '(untitled)'}
                        </div>
                        <div className="text-2xs text-slate-500 truncate">{job.customerName || '—'}</div>
                        <div className="mt-2 flex items-center justify-between text-2xs">
                          <span className="text-slate-400">
                            {job.sheetsUsed || job.copies} shts · {job.pages} pp
                          </span>
                          <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                            {formatCurrency(Number(job.manualSellingPrice) || 0, currency)}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Manual / Slot Schedule Modal */}
      {overview && (
        <ScheduleJobModal
          open={scheduleModalOpen}
          onClose={() => setScheduleModalOpen(false)}
          onSaved={load}
          jobs={jobs}
          forecasts={overview.jobForecasts}
          machines={overview.machines}
          slots={overview.slots}
          conflicts={overview.conflicts}
          initialJobId={modalJobId}
          initialSlot={modalSlot}
          onOpenProfitability={id => {
            const found = jobs.find(j => j.id === id);
            if (found) openJob(found);
          }}
        />
      )}

      {/* Job detail / profitability drawer */}
      {selected && (
        <ModalShell open onClose={() => setSelected(null)} titleId="job-detail-title" size="lg">
          <ModalHeader
            titleId="job-detail-title"
            title={selected.title || '(Untitled job)'}
            subtitle={`${selected.jobNumber} · ${selected.customerName || 'No customer'}`}
            icon={<Printer className="h-5 w-5" />}
            tone="brand"
            onClose={() => setSelected(null)}
          />
          <ModalBody className="space-y-4 text-body">
            <div className="grid grid-cols-1 min-[390px]:grid-cols-2 gap-3">
              <Field label="Status" value={STATUS_LABEL[selected.status] || selected.status} />
              <Field label="Job type" value={selected.jobType} />
              <Field label="Pages × copies" value={`${selected.pages} × ${selected.copies}`} />
              <Field label="Sheets / impressions" value={`${selected.sheetsUsed} / ${selected.impressionsUsed}`} />
              <Field
                label="Priority"
                value={
                  <StatusBadge tone={priorityTone((selected.priorityLevel || 'normal') as PriorityLevel)}>
                    {selected.priorityLevel || 'normal'}
                  </StatusBadge>
                }
              />
              <Field
                label="Estimated Completion"
                value={formatUtcDateTime(selected.estimatedCompletionAt || selected.scheduledEndAt)}
              />
              <Field label="Paper cost" value={formatCurrency(Number(selected.paperCost) || 0, currency)} />
              <Field label="Toner cost" value={formatCurrency(Number(selected.tonerCost) || 0, currency)} />
              <Field label="Total cost (WIP)" value={formatCurrency(Number(selected.totalCost) || 0, currency)} />
              <Field label="Selling price" value={formatCurrency(Number(selected.manualSellingPrice) || 0, currency)} />
            </div>

            <div className="modal-paper p-3">
              <div className="modal-section-title mb-2">
                <span>
                  <TrendingUp className="mr-1 inline h-3.5 w-3.5" /> Profitability
                </span>
              </div>
              {profitLoading ? (
                <div className="flex items-center gap-2 text-slate-600 dark:text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin" /> Loading profitability…
                </div>
              ) : profitError ? (
                <div className="text-rose-600 dark:text-rose-400">{profitError}</div>
              ) : profit ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 min-[390px]:grid-cols-2 gap-2">
                    {[
                      ['Quoted revenue', profit.quotedRevenue],
                      ['Invoiced revenue', profit.invoicedRevenue],
                      ['Actual profit', profit.actualProfit],
                      ['Budget variance', profit.budgetVariance],
                    ].map(([label, v]) => (
                      <div key={label} className="flex items-center justify-between gap-2">
                        <span className="text-slate-600 dark:text-slate-500">{label}</span>
                        <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {formatCurrency(Number(v) || 0, currency)}
                        </span>
                      </div>
                    ))}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-500">Profit margin</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {Number(profit.profitMarginPct || 0).toFixed(1)}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-500">Status</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{String(profit.status || '')}</span>
                    </div>
                  </div>

                  {profit.actualCosts && (
                    <div>
                      <div className="mb-1 text-2xs font-bold uppercase tracking-wide text-slate-400">Actual costs</div>
                      <div className="grid grid-cols-1 min-[390px]:grid-cols-2 gap-2">
                        {[
                          ['Material', profit.actualCosts.material],
                          ['Labour', profit.actualCosts.labour],
                          ['Machine', profit.actualCosts.machine],
                          ['Waste (memo, incl. in material)', profit.actualCosts.wasteMemoIncludedInMaterial],
                          ['Reprints', profit.actualCosts.reprintTotal],
                          ['Combined total', profit.actualCosts.combinedTotal],
                          ['Base job total', profit.actualCosts.baseJobTotal],
                        ].map(([label, v]) => (
                          <div key={label} className="flex items-center justify-between gap-2">
                            <span className="text-slate-600 dark:text-slate-500">{label}</span>
                            <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                              {formatCurrency(Number(v) || 0, currency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {profit.approvedBudget && Number(profit.approvedBudget.total) > 0 && (
                    <div>
                      <div className="mb-1 text-2xs font-bold uppercase tracking-wide text-slate-400">Approved budget</div>
                      <div className="grid grid-cols-1 min-[390px]:grid-cols-2 gap-2">
                        {[
                          ['Material', profit.approvedBudget.material],
                          ['Labour', profit.approvedBudget.labour],
                          ['Machine', profit.approvedBudget.machine],
                          ['Total', profit.approvedBudget.total],
                        ].map(([label, v]) => (
                          <div key={label} className="flex items-center justify-between gap-2">
                            <span className="text-slate-600 dark:text-slate-500">{label}</span>
                            <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                              {formatCurrency(Number(v) || 0, currency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {Array.isArray(profit.reprints) && profit.reprints.length > 0 && (
                    <div>
                      <div className="mb-1 text-2xs font-bold uppercase tracking-wide text-slate-400">Reprints</div>
                      <div className="space-y-1">
                        {profit.reprints.map((r: any) => (
                          <div key={r.id} className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono text-slate-700 dark:text-slate-200">
                              {r.jobNumber}
                              {r.reprintReason ? <span className="text-slate-500"> — {r.reprintReason}</span> : null}
                            </span>
                            <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                              {formatCurrency(Number(r.totalCost) || 0, currency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-slate-600 dark:text-slate-500">No profitability data recorded yet.</div>
              )}
            </div>

            <div className="modal-paper p-3">
              <div className="modal-section-title mb-2">
                <span>
                  <Wrench className="mr-1 inline h-3.5 w-3.5" /> Record Production Operation
                </span>
              </div>
              <p className="mb-3 text-2xs text-slate-500 dark:text-slate-400">
                Posts labour/machine cost to WIP and records good vs spoilage sheets for the spoilage report. The job budget must be approved first.
              </p>
              <div className="grid grid-cols-2 gap-2 min-[600px]:grid-cols-3">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Stage
                  <select value={opStage} onChange={e => setOpStage(e.target.value)} className="app-input mt-1" aria-label="Operation stage">
                    <option value="prepress">Prepress</option>
                    <option value="typesetting">Typesetting</option>
                    <option value="plate_making">Plate making</option>
                    <option value="press_run">Press run</option>
                    <option value="duplex_pass">Duplex pass</option>
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Machine
                  <select value={opMachineId} onChange={e => setOpMachineId(e.target.value)} className="app-input mt-1" aria-label="Operation machine">
                    <option value="">Select machine…</option>
                    {(overview?.machines || []).map(m => (
                      <option key={m.machineId} value={m.machineId}>
                        {m.name} ({m.machineCode})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Date
                  <input type="date" value={opDate} onChange={e => setOpDate(e.target.value)} className="app-input mt-1" aria-label="Operation date" />
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Good sheets
                  <input type="number" min="0" step="any" value={opGoodSheets} onChange={e => setOpGoodSheets(e.target.value)} className="app-input mt-1" aria-label="Good sheets" placeholder="0" />
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Spoilage sheets
                  <input type="number" min="0" step="any" value={opSpoilageSheets} onChange={e => setOpSpoilageSheets(e.target.value)} className="app-input mt-1" aria-label="Spoilage sheets" placeholder="0" />
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Produced qty added
                  <input type="number" min="0" step="any" value={opProducedQty} onChange={e => setOpProducedQty(e.target.value)} className="app-input mt-1" aria-label="Produced quantity added" placeholder="0" />
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Actual hours
                  <input type="number" min="0" step="any" value={opHours} onChange={e => setOpHours(e.target.value)} className="app-input mt-1" aria-label="Actual hours" placeholder="0" />
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Labour rate / hour
                  <input type="number" min="0" step="any" value={opLabourRate} onChange={e => setOpLabourRate(e.target.value)} className="app-input mt-1" aria-label="Labour rate per hour" placeholder="0" />
                </label>
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Impressions run
                  <input type="number" min="0" step="any" value={opImpressions} onChange={e => setOpImpressions(e.target.value)} className="app-input mt-1" aria-label="Impressions run" placeholder="0" />
                </label>
              </div>
              <div className="mt-3 flex justify-end">
                <Button variant="primary" size="sm" onClick={() => void submitOperation()} disabled={opSaving} icon={<Wrench className="h-3.5 w-3.5" />}>
                  {opSaving ? 'Recording…' : 'Record operation'}
                </Button>
              </div>
            </div>
          </ModalBody>

          <footer className="modal-foot flex flex-wrap items-center justify-between gap-3">
            <span className="modal-status">{STATUS_LABEL[selected.status] || selected.status}</span>
            <div className="flex items-center gap-2">
              {overview && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    const targetId = selected.id;
                    setSelected(null);
                    openScheduleModal({ jobId: targetId });
                  }}
                  icon={<CalendarClock className="h-3.5 w-3.5" />}
                >
                  Schedule Slot
                </Button>
              )}
              <button type="button" onClick={() => setSelected(null)} className="btn btn-secondary modal-btn-secondary">
                Close
              </button>
            </div>
          </footer>
        </ModalShell>
      )}
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Production Schedule"
          moduleName="production_schedule"
          entityType={selected?.id ? 'printing_job' : undefined}
          entityId={selected?.id}
          context={selected?.id ? `Job #${selected.id}` : `Production schedule (${activeTab})`}
          suggestions={[
            'Summarize machine utilization and overdue print jobs',
            'Flag low raw materials affecting scheduled runs',
            'Analyze job cost variance and wastage rates',
          ]}
        />
      </div>
    </PageShell>
  );
};

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-2xs uppercase font-bold text-slate-400">{label}</div>
      <div className="text-slate-800 dark:text-slate-200 font-semibold mt-0.5">{value}</div>
    </div>
  );
}
