import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';

// ─── Types & Constants ────────────────────────────────────────────────────────

export type PriorityLevel = 'urgent' | 'high' | 'normal' | 'low';

export interface ShiftDayConfig {
  id?: number;
  machineId: number;
  dayOfWeek: number; // 0 = Sun ... 6 = Sat
  shiftName: string;
  isWorkingDay: boolean;
  startMinute: number; // 0..1439
  endMinute: number; // 1..1440
  efficiencyPct: number; // 1..150
  isDefault?: boolean;
}

export interface CalendarExceptionRecord {
  id: number;
  machineId: number | null;
  machineCode: string | null;
  machineName: string | null;
  exceptionType: 'maintenance' | 'holiday' | 'blackout' | 'overtime_shift';
  title: string;
  startAt: string;
  endAt: string;
  notes: string;
}

export interface ScheduleSlotRecord {
  id: number;
  jobId: number;
  jobNumber: string;
  jobTitle: string;
  customerName: string;
  jobType: string;
  jobStatus: string;
  priorityLevel: PriorityLevel;
  dueDate: string | null;
  machineId: number;
  machineCode: string;
  machineName: string;
  scheduledStart: string;
  scheduledEnd: string;
  setupMinutes: number;
  runMinutes: number;
  totalMinutes: number;
  estimatedImpressions: number;
  isLocked: boolean;
  scheduleSource: 'auto' | 'manual';
  status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
  notes: string;
}

export interface ScheduleConflict {
  id: string;
  conflictType: 'machine_overlap' | 'downtime_overlap' | 'outside_shift' | 'capability_mismatch';
  severity: 'critical' | 'warning';
  machineId: number;
  machineCode: string;
  machineName: string;
  slotIds: number[];
  jobIds: number[];
  jobNumbers: string[];
  overlapMinutes: number;
  windowStart: string | null;
  windowEnd: string | null;
  message: string;
}

export interface MachineDailyCapacityPoint {
  date: string;
  dayOfWeek: number;
  shiftMinutes: number;
  blockedMinutes: number;
  availableMinutes: number;
  scheduledMinutes: number;
  availableHours: number;
  scheduledHours: number;
  utilisationPct: number;
}

export interface MachineCapacitySummary {
  machineId: number;
  machineCode: string;
  name: string;
  machineType: string;
  status: string;
  supportsDuplex: boolean;
  maxPaperSize: string;
  speedPpm: number | null;
  effectiveSpeedPpm: number;
  speedSource: 'configured' | 'type_default';
  usingDefaultShifts: boolean;
  shiftGrossHours: number;
  blockedDowntimeHours: number;
  netAvailableHours: number;
  scheduledHours: number;
  backlogUnscheduledHours: number;
  totalRequiredHours: number;
  remainingFreeHours: number;
  utilisationPct: number;
  slotCount: number;
  unscheduledJobCount: number;
  conflictCount: number;
  isBottleneck: boolean;
  bottleneckSeverity: 'critical' | 'warning' | 'healthy';
  bottleneckReasons: string[];
  recommendation: string | null;
  dailyCapacity: MachineDailyCapacityPoint[];
}

export interface JobDelayForecast {
  jobId: number;
  jobNumber: string;
  title: string;
  customerName: string;
  jobType: string;
  jobStatus: string;
  priorityLevel: PriorityLevel;
  pages: number;
  copies: number;
  printSide: string;
  impressions: number;
  setupMinutes: number;
  estimatedRunMinutes: number;
  estimatedTotalMinutes: number;
  assignedMachineId: number | null;
  assignedMachineCode: string | null;
  assignedMachineName: string | null;
  slotId: number | null;
  isScheduled: boolean;
  isLocked: boolean;
  dueDate: string | null;
  dueDateSource: 'job' | 'contract_milestone' | 'none';
  estimatedStartAt: string | null;
  estimatedCompletionAt: string | null;
  varianceHours: number | null;
  delayDays: number | null;
  delayRisk: 'late' | 'at_risk' | 'on_track' | 'no_due_date';
  hasConflict: boolean;
  compatibilityWarning: string | null;
}

export interface ProductionPlanningOverview {
  horizonDays: number;
  anchorAt: string;
  summary: {
    activeJobs: number;
    scheduledJobs: number;
    unscheduledJobs: number;
    activeMachines: number;
    totalMachines: number;
    fleetAvailableHours: number;
    fleetScheduledHours: number;
    fleetBacklogHours: number;
    avgUtilisationPct: number;
    conflictCount: number;
    criticalConflictCount: number;
    bottleneckMachineCount: number;
    delayedJobCount: number;
    atRiskJobCount: number;
  };
  machines: MachineCapacitySummary[];
  shiftCalendars: Record<number, ShiftDayConfig[]>;
  exceptions: CalendarExceptionRecord[];
  downtimeEvents: Array<{
    id: number;
    machineId: number;
    machineCode: string;
    machineName: string;
    jobId: number | null;
    jobNumber: string | null;
    startedAt: string;
    endedAt: string | null;
    downtimeMinutes: number | null;
    reasonCode: string;
    reason: string;
  }>;
  slots: ScheduleSlotRecord[];
  unscheduledJobs: JobDelayForecast[];
  jobForecasts: JobDelayForecast[];
  conflicts: ScheduleConflict[];
  bottlenecks: MachineCapacitySummary[];
}

const TERMINAL_OR_NON_PROD_STATUSES = new Set([
  'ready',
  'qc_passed',
  'packed',
  'partial_delivery',
  'delivered',
  'completed',
  'invoiced',
  'cancelled',
]);

const IN_PROGRESS_STATUSES = new Set(['in_production', 'printing', 'in_progress', 'finishing', 'qc_pending']);

const PRESS_MACHINE_TYPES = new Set(['digital_press', 'offset_press', 'photocopier']);

const PRIORITY_RANK: Record<PriorityLevel, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const DEFAULT_SPEED_BY_TYPE: Record<string, number> = {
  offset_press: 120,
  digital_press: 60,
  photocopier: 45,
  guillotine: 50,
  stitcher: 50,
  binder: 40,
  laminator: 35,
};

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizePriority(raw: unknown): PriorityLevel {
  const s = String(raw || 'normal').toLowerCase().trim();
  if (s === 'urgent' || s === 'high' || s === 'normal' || s === 'low') return s;
  return 'normal';
}

function defaultShiftsForMachine(machineId: number): ShiftDayConfig[] {
  // Default Mon–Fri 08:00–16:00 UTC (8.0h/day), Sat/Sun off
  return [0, 1, 2, 3, 4, 5, 6].map(dayOfWeek => ({
    machineId,
    dayOfWeek,
    shiftName: 'Day Shift',
    isWorkingDay: dayOfWeek >= 1 && dayOfWeek <= 5,
    startMinute: 480,
    endMinute: 960,
    efficiencyPct: 100,
    isDefault: true,
  }));
}

interface TimeInterval {
  startMs: number;
  endMs: number;
  efficiencyPct?: number;
}

function mergeIntervals(intervals: TimeInterval[]): TimeInterval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals]
    .filter(iv => iv.endMs > iv.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (sorted.length === 0) return [];
  const out: TimeInterval[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1];
    const cur = sorted[i];
    if (cur.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, cur.endMs);
      if (prev.efficiencyPct !== undefined && cur.efficiencyPct !== undefined) {
        prev.efficiencyPct = Math.max(prev.efficiencyPct, cur.efficiencyPct);
      }
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

function subtractIntervals(base: TimeInterval[], blockers: TimeInterval[]): TimeInterval[] {
  if (base.length === 0 || blockers.length === 0) return base.map(b => ({ ...b }));
  const mergedBlockers = mergeIntervals(blockers);
  const result: TimeInterval[] = [];

  for (const iv of base) {
    let slices: TimeInterval[] = [{ ...iv }];
    for (const blk of mergedBlockers) {
      if (blk.endMs <= iv.startMs) continue;
      if (blk.startMs >= iv.endMs) break;
      const nextSlices: TimeInterval[] = [];
      for (const s of slices) {
        if (blk.endMs <= s.startMs || blk.startMs >= s.endMs) {
          nextSlices.push(s);
          continue;
        }
        if (blk.startMs > s.startMs) {
          nextSlices.push({ startMs: s.startMs, endMs: blk.startMs, efficiencyPct: s.efficiencyPct });
        }
        if (blk.endMs < s.endMs) {
          nextSlices.push({ startMs: blk.endMs, endMs: s.endMs, efficiencyPct: s.efficiencyPct });
        }
      }
      slices = nextSlices;
      if (slices.length === 0) break;
    }
    result.push(...slices);
  }
  return result.filter(r => r.endMs > r.startMs);
}

function overlapMinutes(aStartMs: number, aEndMs: number, bStartMs: number, bEndMs: number): number {
  const start = Math.max(aStartMs, bStartMs);
  const end = Math.min(aEndMs, bEndMs);
  if (end <= start) return 0;
  return Math.round((end - start) / MS_PER_MINUTE);
}

function sumIntervalMinutesWithin(intervals: TimeInterval[], winStartMs: number, winEndMs: number): number {
  let mins = 0;
  for (const iv of intervals) {
    mins += overlapMinutes(iv.startMs, iv.endMs, winStartMs, winEndMs);
  }
  return mins;
}

export function resolveEffectiveSpeedPpm(machine: {
  speedPpm: number | null;
  machineType: string;
}): { effectivePpm: number; speedSource: 'configured' | 'type_default' } {
  if (machine.speedPpm !== null && Number(machine.speedPpm) > 0) {
    return { effectivePpm: Number(machine.speedPpm), speedSource: 'configured' };
  }
  const fallback = DEFAULT_SPEED_BY_TYPE[machine.machineType] ?? 50;
  return { effectivePpm: fallback, speedSource: 'type_default' };
}

export function computeJobImpressions(job: {
  impressionsUsed: number;
  pages: number;
  copies: number;
}): number {
  const explicit = Number(job.impressionsUsed || 0);
  if (explicit > 0) return Math.round(explicit);
  return Math.max(1, Number(job.pages || 1)) * Math.max(1, Number(job.copies || 1));
}

export function computeJobRunMinutes(params: {
  impressions: number;
  speedPpm: number;
  efficiencyPct?: number;
}): number {
  const eff = Math.max(10, Number(params.efficiencyPct ?? 100)) / 100;
  const effectiveRate = Math.max(1, params.speedPpm * eff);
  return Math.max(5, Math.ceil(params.impressions / effectiveRate));
}

function buildMachineCalendarWindows(params: {
  machineId: number;
  machineStatus: string;
  shifts: ShiftDayConfig[];
  exceptions: CalendarExceptionRecord[];
  downtimeEvents: Array<{
    machineId: number;
    startedAt: string;
    endedAt: string | null;
    downtimeMinutes: number | null;
  }>;
  anchorMs: number;
  searchDays: number;
}): {
  shiftIntervals: TimeInterval[];
  blockedIntervals: TimeInterval[];
  availableIntervals: TimeInterval[];
} {
  if (params.machineStatus !== 'active') {
    return { shiftIntervals: [], blockedIntervals: [], availableIntervals: [] };
  }

  const shiftsByDay = new Map<number, ShiftDayConfig[]>();
  for (const s of params.shifts) {
    if (!s.isWorkingDay) continue;
    const arr = shiftsByDay.get(s.dayOfWeek) ?? [];
    arr.push(s);
    shiftsByDay.set(s.dayOfWeek, arr);
  }

  const anchorDate = new Date(params.anchorMs);
  const startOfAnchorUtcDay = Date.UTC(
    anchorDate.getUTCFullYear(),
    anchorDate.getUTCMonth(),
    anchorDate.getUTCDate(),
    0,
    0,
    0,
    0
  );

  const rawShiftWindows: TimeInterval[] = [];
  for (let d = 0; d < params.searchDays; d++) {
    const dayStartMs = startOfAnchorUtcDay + d * MS_PER_DAY;
    const dow = new Date(dayStartMs).getUTCDay();
    const dayShifts = shiftsByDay.get(dow) ?? [];
    for (const s of dayShifts) {
      const sStart = dayStartMs + s.startMinute * MS_PER_MINUTE;
      const sEnd = dayStartMs + s.endMinute * MS_PER_MINUTE;
      const clippedStart = Math.max(sStart, params.anchorMs);
      if (sEnd > clippedStart) {
        rawShiftWindows.push({
          startMs: clippedStart,
          endMs: sEnd,
          efficiencyPct: s.efficiencyPct,
        });
      }
    }
  }

  // Overtime shift exceptions add availability
  for (const ex of params.exceptions) {
    if (ex.exceptionType !== 'overtime_shift') continue;
    if (ex.machineId !== null && ex.machineId !== params.machineId) continue;
    const sStart = Math.max(new Date(ex.startAt).getTime(), params.anchorMs);
    const sEnd = new Date(ex.endAt).getTime();
    if (sEnd > sStart) {
      rawShiftWindows.push({ startMs: sStart, endMs: sEnd, efficiencyPct: 100 });
    }
  }

  const shiftIntervals = mergeIntervals(rawShiftWindows);

  // Blocked intervals: maintenance, holiday, blackout exceptions + downtime events
  const blockedRaw: TimeInterval[] = [];
  for (const ex of params.exceptions) {
    if (ex.exceptionType === 'overtime_shift') continue;
    if (ex.machineId !== null && ex.machineId !== params.machineId) continue;
    const bStart = new Date(ex.startAt).getTime();
    const bEnd = new Date(ex.endAt).getTime();
    if (bEnd > bStart) blockedRaw.push({ startMs: bStart, endMs: bEnd });
  }

  for (const dn of params.downtimeEvents) {
    if (dn.machineId !== params.machineId) continue;
    const dStart = new Date(dn.startedAt).getTime();
    let dEnd = dn.endedAt ? new Date(dn.endedAt).getTime() : NaN;
    if (!Number.isFinite(dEnd) || dEnd <= dStart) {
      if (dn.downtimeMinutes != null && dn.downtimeMinutes > 0) {
        dEnd = dStart + dn.downtimeMinutes * MS_PER_MINUTE;
      } else if (dStart >= params.anchorMs - MS_PER_DAY) {
        // Active unresolved downtime blocks immediate window
        dEnd = Math.max(params.anchorMs + 60 * MS_PER_MINUTE, dStart + 60 * MS_PER_MINUTE);
      } else {
        continue;
      }
    }
    if (dEnd > dStart) {
      blockedRaw.push({ startMs: dStart, endMs: dEnd });
    }
  }

  const blockedIntervals = mergeIntervals(blockedRaw);
  const availableIntervals = subtractIntervals(shiftIntervals, blockedIntervals);

  return { shiftIntervals, blockedIntervals, availableIntervals };
}

function allocateFiniteMinutes(
  freeIntervals: TimeInterval[],
  earliestStartMs: number,
  requiredMinutes: number
): { startMs: number; endMs: number } | null {
  let remainingMs = Math.max(1, requiredMinutes) * MS_PER_MINUTE;
  let allocatedStartMs: number | null = null;
  let allocatedEndMs: number | null = null;

  for (const iv of freeIntervals) {
    if (iv.endMs <= earliestStartMs) continue;
    const segStart = Math.max(iv.startMs, earliestStartMs);
    if (segStart >= iv.endMs) continue;

    if (allocatedStartMs === null) {
      allocatedStartMs = segStart;
    }
    const segDurMs = iv.endMs - segStart;
    if (segDurMs >= remainingMs) {
      allocatedEndMs = segStart + remainingMs;
      remainingMs = 0;
      break;
    } else {
      remainingMs -= segDurMs;
      allocatedEndMs = iv.endMs;
    }
  }

  if (remainingMs > 0 || allocatedStartMs === null || allocatedEndMs === null) {
    return null;
  }
  return { startMs: allocatedStartMs, endMs: allocatedEndMs };
}

function getAverageShiftEfficiency(shifts: ShiftDayConfig[]): number {
  const working = shifts.filter(s => s.isWorkingDay);
  if (working.length === 0) return 100;
  return working.reduce((s, w) => s + Number(w.efficiencyPct || 100), 0) / working.length;
}

function isMachineCompatible(
  job: { jobType: string; printSide: string },
  machine: { machineType: string; supportsDuplex: boolean; status: string }
): { compatible: boolean; duplexCompatible: boolean; reason: string | null } {
  if (machine.status !== 'active') {
    return {
      compatible: false,
      duplexCompatible: machine.supportsDuplex,
      reason: `Machine status is '${machine.status}' (not active)`,
    };
  }
  const isPressJob = ['quick_photocopy', 'type_and_printing', 'general_print', 'exam_paper', 'printed_product'].includes(
    job.jobType
  );
  if (isPressJob && !PRESS_MACHINE_TYPES.has(machine.machineType)) {
    return {
      compatible: false,
      duplexCompatible: machine.supportsDuplex,
      reason: `Machine type '${machine.machineType}' is a finishing asset, not a printing press`,
    };
  }
  const needsDuplex = String(job.printSide || '').toLowerCase() === 'duplex';
  if (needsDuplex && !machine.supportsDuplex) {
    return {
      compatible: true,
      duplexCompatible: false,
      reason: 'Job requires Duplex printing but selected machine only supports Single-Sided',
    };
  }
  return { compatible: true, duplexCompatible: true, reason: null };
}

// ─── Data Loading Helpers ─────────────────────────────────────────────────────

async function loadPlanningDataset(tx: Transaction, companyId: number) {
  const [machinesRes, shiftsRes, exceptionsRes, downtimeRes, jobsRes, slotsRes] = await Promise.all([
    tx.query<any>(
      `SELECT id, machine_code, name, machine_type, supports_duplex, max_paper_size,
              speed_ppm, click_cost_per_imp::text, status
         FROM printing_machines
        WHERE company_id = $1
        ORDER BY id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, machine_id, day_of_week, shift_name, is_working_day,
              start_minute, end_minute, efficiency_pct::text
         FROM machine_shift_calendars
        WHERE company_id = $1
        ORDER BY machine_id ASC, day_of_week ASC, start_minute ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT e.id, e.machine_id, m.machine_code, m.name AS machine_name,
              e.exception_type, e.title, e.start_at::text, e.end_at::text, e.notes
         FROM machine_calendar_exceptions e
         LEFT JOIN printing_machines m ON m.company_id = e.company_id AND m.id = e.machine_id
        WHERE e.company_id = $1
        ORDER BY e.start_at ASC, e.id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT d.id, d.machine_id, m.machine_code, m.name AS machine_name,
              d.job_id, j.job_number, d.started_at::text, d.ended_at::text,
              d.downtime_minutes, d.reason_code, d.reason
         FROM machine_downtime_events d
         JOIN printing_machines m ON m.company_id = d.company_id AND m.id = d.machine_id
         LEFT JOIN printing_jobs j ON j.company_id = d.company_id AND j.id = d.job_id
        WHERE d.company_id = $1
        ORDER BY d.started_at DESC, d.id DESC
        LIMIT 300`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT j.id, j.job_number, j.job_type, j.customer_id,
              CASE
                WHEN c.id IS NOT NULL AND j.customer_name LIKE c.company_name || ' — %' THEN j.customer_name
                ELSE COALESCE(c.company_name, j.customer_name)
              END AS customer_name,
              j.machine_id, j.exam_paper_id, j.title, j.pages, j.copies, j.print_side,
              j.sheets_used::text, j.impressions_used::text, j.job_date::text, j.status,
              j.due_date::text, j.priority_level, j.setup_minutes,
              j.scheduled_start_at::text, j.scheduled_end_at::text,
              j.estimated_completion_at::text, j.schedule_locked,
              cam.scheduled_date::text AS milestone_due_date
         FROM printing_jobs j
         LEFT JOIN customers c ON c.company_id = j.company_id AND c.id = j.customer_id
         LEFT JOIN exam_papers ep ON ep.company_id = j.company_id AND ep.id = j.exam_paper_id
         LEFT JOIN exam_assessment_batches eab ON eab.company_id = ep.company_id AND eab.id = ep.batch_id
         LEFT JOIN contract_assessment_milestones cam
           ON cam.company_id = eab.company_id
          AND cam.contract_id = eab.contract_id
          AND cam.assessment_number = eab.assessment_number
        WHERE j.company_id = $1
        ORDER BY j.id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT s.id, s.job_id, j.job_number, j.title AS job_title,
              CASE
                WHEN c.id IS NOT NULL AND j.customer_name LIKE c.company_name || ' — %' THEN j.customer_name
                ELSE COALESCE(c.company_name, j.customer_name)
              END AS customer_name,
              j.job_type, j.status AS job_status, j.priority_level, j.due_date::text,
              s.machine_id, m.machine_code, m.name AS machine_name,
              s.scheduled_start::text, s.scheduled_end::text,
              s.setup_minutes, s.run_minutes, s.total_minutes,
              s.estimated_impressions::text, s.is_locked, s.schedule_source,
              s.status, s.notes
         FROM production_schedule_slots s
         JOIN printing_jobs j ON j.company_id = s.company_id AND j.id = s.job_id
         LEFT JOIN customers c ON c.company_id = j.company_id AND c.id = j.customer_id
         JOIN printing_machines m ON m.company_id = s.company_id AND m.id = s.machine_id
        WHERE s.company_id = $1
          AND s.status IN ('scheduled', 'in_progress')
        ORDER BY s.scheduled_start ASC, s.id ASC`,
      [companyId]
    ),
  ]);

  const machines = machinesRes.rows.map((r: any) => ({
    id: Number(r.id),
    machineCode: String(r.machine_code),
    name: String(r.name),
    machineType: String(r.machine_type),
    supportsDuplex: Boolean(r.supports_duplex),
    maxPaperSize: String(r.max_paper_size || 'A3'),
    speedPpm: r.speed_ppm !== null ? Number(r.speed_ppm) : null,
    clickCostPerImp: Number(r.click_cost_per_imp || 0),
    status: String(r.status || 'active'),
  }));

  const shiftsByMachine = new Map<number, ShiftDayConfig[]>();
  for (const r of shiftsRes.rows) {
    const mid = Number(r.machine_id);
    const arr = shiftsByMachine.get(mid) ?? [];
    arr.push({
      id: Number(r.id),
      machineId: mid,
      dayOfWeek: Number(r.day_of_week),
      shiftName: String(r.shift_name || 'Day Shift'),
      isWorkingDay: Boolean(r.is_working_day),
      startMinute: Number(r.start_minute),
      endMinute: Number(r.end_minute),
      efficiencyPct: Number(r.efficiency_pct || 100),
      isDefault: false,
    });
    shiftsByMachine.set(mid, arr);
  }

  const shiftCalendars: Record<number, ShiftDayConfig[]> = {};
  const usingDefaultMap = new Map<number, boolean>();
  for (const m of machines) {
    const configured = shiftsByMachine.get(m.id);
    if (configured && configured.length > 0) {
      shiftCalendars[m.id] = configured;
      usingDefaultMap.set(m.id, false);
    } else {
      shiftCalendars[m.id] = defaultShiftsForMachine(m.id);
      usingDefaultMap.set(m.id, true);
    }
  }

  const exceptions: CalendarExceptionRecord[] = exceptionsRes.rows.map((r: any) => ({
    id: Number(r.id),
    machineId: r.machine_id !== null ? Number(r.machine_id) : null,
    machineCode: r.machine_code ? String(r.machine_code) : null,
    machineName: r.machine_name ? String(r.machine_name) : null,
    exceptionType: r.exception_type,
    title: String(r.title),
    startAt: new Date(r.start_at).toISOString(),
    endAt: new Date(r.end_at).toISOString(),
    notes: String(r.notes || ''),
  }));

  const downtimeEvents = downtimeRes.rows.map((r: any) => ({
    id: Number(r.id),
    machineId: Number(r.machine_id),
    machineCode: String(r.machine_code),
    machineName: String(r.machine_name),
    jobId: r.job_id !== null ? Number(r.job_id) : null,
    jobNumber: r.job_number ? String(r.job_number) : null,
    startedAt: new Date(r.started_at).toISOString(),
    endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
    downtimeMinutes: r.downtime_minutes !== null ? Number(r.downtime_minutes) : null,
    reasonCode: String(r.reason_code || ''),
    reason: String(r.reason || ''),
  }));

  const jobs = jobsRes.rows.map((r: any) => ({
    id: Number(r.id),
    jobNumber: String(r.job_number),
    jobType: String(r.job_type),
    customerId: r.customer_id !== null ? Number(r.customer_id) : null,
    customerName: String(r.customer_name || ''),
    machineId: r.machine_id !== null ? Number(r.machine_id) : null,
    title: String(r.title || ''),
    pages: Number(r.pages || 1),
    copies: Number(r.copies || 1),
    printSide: String(r.print_side || 'Single-Sided'),
    sheetsUsed: Number(r.sheets_used || 0),
    impressionsUsed: Number(r.impressions_used || 0),
    jobDate: String(r.job_date).slice(0, 10),
    status: String(r.status || 'draft'),
    dueDate: r.due_date ? String(r.due_date).slice(0, 10) : null,
    milestoneDueDate: r.milestone_due_date ? String(r.milestone_due_date).slice(0, 10) : null,
    priorityLevel: normalizePriority(r.priority_level),
    setupMinutes: r.setup_minutes !== null ? Number(r.setup_minutes) : 15,
    scheduledStartAt: r.scheduled_start_at ? new Date(r.scheduled_start_at).toISOString() : null,
    scheduledEndAt: r.scheduled_end_at ? new Date(r.scheduled_end_at).toISOString() : null,
    estimatedCompletionAt: r.estimated_completion_at
      ? new Date(r.estimated_completion_at).toISOString()
      : null,
    scheduleLocked: Boolean(r.schedule_locked),
  }));

  const slots: ScheduleSlotRecord[] = slotsRes.rows.map((r: any) => ({
    id: Number(r.id),
    jobId: Number(r.job_id),
    jobNumber: String(r.job_number),
    jobTitle: String(r.job_title || ''),
    customerName: String(r.customer_name || ''),
    jobType: String(r.job_type),
    jobStatus: String(r.job_status),
    priorityLevel: normalizePriority(r.priority_level),
    dueDate: r.due_date ? String(r.due_date).slice(0, 10) : null,
    machineId: Number(r.machine_id),
    machineCode: String(r.machine_code),
    machineName: String(r.machine_name),
    scheduledStart: new Date(r.scheduled_start).toISOString(),
    scheduledEnd: new Date(r.scheduled_end).toISOString(),
    setupMinutes: Number(r.setup_minutes),
    runMinutes: Number(r.run_minutes),
    totalMinutes: Number(r.total_minutes),
    estimatedImpressions: Number(r.estimated_impressions || 0),
    isLocked: Boolean(r.is_locked),
    scheduleSource: r.schedule_source === 'manual' ? 'manual' : 'auto',
    status: r.status,
    notes: String(r.notes || ''),
  }));

  return { machines, shiftCalendars, usingDefaultMap, exceptions, downtimeEvents, jobs, slots };
}

// ─── Conflict Detection ───────────────────────────────────────────────────────

function detectConflictsFromDataset(params: {
  machines: Awaited<ReturnType<typeof loadPlanningDataset>>['machines'];
  shiftCalendars: Record<number, ShiftDayConfig[]>;
  exceptions: CalendarExceptionRecord[];
  downtimeEvents: Awaited<ReturnType<typeof loadPlanningDataset>>['downtimeEvents'];
  jobs: Awaited<ReturnType<typeof loadPlanningDataset>>['jobs'];
  slots: ScheduleSlotRecord[];
  anchorMs: number;
}): ScheduleConflict[] {
  const conflicts: ScheduleConflict[] = [];
  const machineById = new Map(params.machines.map(m => [m.id, m]));
  const jobById = new Map(params.jobs.map(j => [j.id, j]));

  // Active slots (for jobs not cancelled/completed)
  const activeSlots = params.slots.filter(s => !TERMINAL_OR_NON_PROD_STATUSES.has(s.jobStatus));
  const slotsByMachine = new Map<number, ScheduleSlotRecord[]>();
  for (const s of activeSlots) {
    const arr = slotsByMachine.get(s.machineId) ?? [];
    arr.push(s);
    slotsByMachine.set(s.machineId, arr);
  }

  for (const [machineId, mSlots] of slotsByMachine.entries()) {
    const machine = machineById.get(machineId);
    if (!machine) continue;
    const sorted = [...mSlots].sort(
      (a, b) => new Date(a.scheduledStart).getTime() - new Date(b.scheduledStart).getTime()
    );

    // 1. Machine Overlap Conflicts (two jobs booked onto the same machine simultaneously)
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        const aStart = new Date(a.scheduledStart).getTime();
        const aEnd = new Date(a.scheduledEnd).getTime();
        const bStart = new Date(b.scheduledStart).getTime();
        const bEnd = new Date(b.scheduledEnd).getTime();
        if (bStart >= aEnd) break;
        const ovMins = overlapMinutes(aStart, aEnd, bStart, bEnd);
        if (ovMins > 0) {
          conflicts.push({
            id: `overlap-${machineId}-${a.id}-${b.id}`,
            conflictType: 'machine_overlap',
            severity: 'critical',
            machineId,
            machineCode: machine.machineCode,
            machineName: machine.name,
            slotIds: [a.id, b.id],
            jobIds: [a.jobId, b.jobId],
            jobNumbers: [a.jobNumber, b.jobNumber],
            overlapMinutes: ovMins,
            windowStart: new Date(Math.max(aStart, bStart)).toISOString(),
            windowEnd: new Date(Math.min(aEnd, bEnd)).toISOString(),
            message: `${machine.machineCode} (${machine.name}) double-booked: ${a.jobNumber} and ${b.jobNumber} overlap by ${ovMins} min`,
          });
        }
      }
    }

    // 2. Downtime / Maintenance / Holiday Overlap & Machine Status Conflicts
    const shifts = params.shiftCalendars[machineId] ?? defaultShiftsForMachine(machineId);
    // Compute shift coverage across max slot horizon
    const maxSlotEndMs = Math.max(
      params.anchorMs + 30 * MS_PER_DAY,
      ...sorted.map(s => new Date(s.scheduledEnd).getTime())
    );
    const minSlotStartMs = Math.min(
      params.anchorMs,
      ...sorted.map(s => new Date(s.scheduledStart).getTime())
    );
    const spanDays = Math.max(7, Math.ceil((maxSlotEndMs - minSlotStartMs) / MS_PER_DAY) + 2);
    const cal = buildMachineCalendarWindows({
      machineId,
      machineStatus: machine.status,
      shifts,
      exceptions: params.exceptions,
      downtimeEvents: params.downtimeEvents,
      anchorMs: minSlotStartMs,
      searchDays: spanDays,
    });

    for (const s of sorted) {
      const sStart = new Date(s.scheduledStart).getTime();
      const sEnd = new Date(s.scheduledEnd).getTime();

      if (machine.status !== 'active') {
        conflicts.push({
          id: `inactive-${machineId}-${s.id}`,
          conflictType: 'downtime_overlap',
          severity: 'critical',
          machineId,
          machineCode: machine.machineCode,
          machineName: machine.name,
          slotIds: [s.id],
          jobIds: [s.jobId],
          jobNumbers: [s.jobNumber],
          overlapMinutes: s.totalMinutes,
          windowStart: s.scheduledStart,
          windowEnd: s.scheduledEnd,
          message: `Job ${s.jobNumber} is scheduled on ${machine.machineCode} while machine status is '${machine.status}'`,
        });
      } else {
        for (const blk of cal.blockedIntervals) {
          const ov = overlapMinutes(sStart, sEnd, blk.startMs, blk.endMs);
          if (ov > 0) {
            conflicts.push({
              id: `blocked-${machineId}-${s.id}-${blk.startMs}`,
              conflictType: 'downtime_overlap',
              severity: 'critical',
              machineId,
              machineCode: machine.machineCode,
              machineName: machine.name,
              slotIds: [s.id],
              jobIds: [s.jobId],
              jobNumbers: [s.jobNumber],
              overlapMinutes: ov,
              windowStart: new Date(Math.max(sStart, blk.startMs)).toISOString(),
              windowEnd: new Date(Math.min(sEnd, blk.endMs)).toISOString(),
              message: `Job ${s.jobNumber} on ${machine.machineCode} overlaps maintenance/downtime window (${ov} min)`,
            });
          }
        }

        // 3. Outside Working Shift check (only flag manual slots placed completely outside working hours or insufficient shift overlap)
        if (s.scheduleSource === 'manual') {
          const coveredWorkingMins = sumIntervalMinutesWithin(cal.availableIntervals, sStart, sEnd);
          const spanMins = Math.max(1, Math.round((sEnd - sStart) / MS_PER_MINUTE));
          if (coveredWorkingMins < Math.min(spanMins, s.totalMinutes) * 0.5) {
            conflicts.push({
              id: `shift-${machineId}-${s.id}`,
              conflictType: 'outside_shift',
              severity: 'warning',
              machineId,
              machineCode: machine.machineCode,
              machineName: machine.name,
              slotIds: [s.id],
              jobIds: [s.jobId],
              jobNumbers: [s.jobNumber],
              overlapMinutes: Math.max(0, spanMins - coveredWorkingMins),
              windowStart: s.scheduledStart,
              windowEnd: s.scheduledEnd,
              message: `Manual slot for ${s.jobNumber} on ${machine.machineCode} runs outside configured working shifts`,
            });
          }
        }
      }

      // 4. Capability Mismatch check
      const job = jobById.get(s.jobId);
      if (job) {
        const compat = isMachineCompatible(job, machine);
        if (!compat.duplexCompatible || !compat.compatible) {
          conflicts.push({
            id: `compat-${machineId}-${s.id}`,
            conflictType: 'capability_mismatch',
            severity: !compat.compatible ? 'critical' : 'warning',
            machineId,
            machineCode: machine.machineCode,
            machineName: machine.name,
            slotIds: [s.id],
            jobIds: [s.jobId],
            jobNumbers: [s.jobNumber],
            overlapMinutes: 0,
            windowStart: s.scheduledStart,
            windowEnd: s.scheduledEnd,
            message: `${s.jobNumber} on ${machine.machineCode}: ${compat.reason}`,
          });
        }
      }
    }
  }

  // Also check unslotted active jobs that have an incompatible machine assigned directly
  const slottedJobIds = new Set(activeSlots.map(s => s.jobId));
  for (const job of params.jobs) {
    if (job.jobType === 'exam_batch' || TERMINAL_OR_NON_PROD_STATUSES.has(job.status)) continue;
    if (slottedJobIds.has(job.id) || !job.machineId) continue;
    const m = machineById.get(job.machineId);
    if (!m) continue;
    const compat = isMachineCompatible(job, m);
    if (!compat.compatible || !compat.duplexCompatible) {
      conflicts.push({
        id: `unslotted-compat-${m.id}-${job.id}`,
        conflictType: !compat.duplexCompatible ? 'capability_mismatch' : 'downtime_overlap',
        severity: m.status !== 'active' ? 'critical' : 'warning',
        machineId: m.id,
        machineCode: m.machineCode,
        machineName: m.name,
        slotIds: [],
        jobIds: [job.id],
        jobNumbers: [job.jobNumber],
        overlapMinutes: 0,
        windowStart: null,
        windowEnd: null,
        message: `Assigned job ${job.jobNumber} on ${m.machineCode}: ${compat.reason}`,
      });
    }
  }

  return conflicts;
}

// ─── Public Planning Service Methods ─────────────────────────────────────────

export async function upsertMachineShiftCalendar(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  machineId: number,
  shifts: Array<{
    dayOfWeek: number;
    shiftName?: string;
    isWorkingDay: boolean;
    startMinute: number;
    endMinute: number;
    efficiencyPct?: number;
  }>
): Promise<ShiftDayConfig[]> {
  const mRes = await tx.query<any>(
    `SELECT id, machine_code, name FROM printing_machines WHERE company_id = $1 AND id = $2`,
    [companyId, machineId]
  );
  if (mRes.rows.length === 0) throw new AccountingError(404, 'Machine not found', 'MACHINE_NOT_FOUND');

  if (!Array.isArray(shifts) || shifts.length === 0) {
    throw new AccountingError(400, 'At least one shift definition is required', 'INVALID_SHIFT_CALENDAR');
  }

  for (const s of shifts) {
    const dow = Number(s.dayOfWeek);
    const startMin = Number(s.startMinute);
    const endMin = Number(s.endMinute);
    const eff = Number(s.efficiencyPct ?? 100);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) {
      throw new AccountingError(400, 'dayOfWeek must be an integer 0..6', 'INVALID_SHIFT_DAY');
    }
    if (!Number.isInteger(startMin) || startMin < 0 || startMin > 1439) {
      throw new AccountingError(400, 'startMinute must be 0..1439', 'INVALID_SHIFT_TIME');
    }
    if (!Number.isInteger(endMin) || endMin < 1 || endMin > 1440 || endMin <= startMin) {
      throw new AccountingError(400, 'endMinute must be > startMinute and <= 1440', 'INVALID_SHIFT_TIME');
    }
    if (!Number.isFinite(eff) || eff <= 0 || eff > 150) {
      throw new AccountingError(400, 'efficiencyPct must be between 1 and 150', 'INVALID_EFFICIENCY');
    }
  }

  await tx.query(
    `DELETE FROM machine_shift_calendars WHERE company_id = $1 AND machine_id = $2`,
    [companyId, machineId]
  );

  for (const s of shifts) {
    await tx.query(
      `INSERT INTO machine_shift_calendars (
         company_id, machine_id, day_of_week, shift_name, is_working_day,
         start_minute, end_minute, efficiency_pct
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::NUMERIC(5,2))`,
      [
        companyId,
        machineId,
        Number(s.dayOfWeek),
        String(s.shiftName || 'Day Shift').trim().slice(0, 60) || 'Day Shift',
        Boolean(s.isWorkingDay),
        Number(s.startMinute),
        Number(s.endMinute),
        Number(s.efficiencyPct ?? 100).toFixed(2),
      ]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'MACHINE_SHIFT_CALENDAR_UPDATED',
    tableName: 'machine_shift_calendars',
    recordId: machineId,
    newValues: { machineCode: mRes.rows[0].machine_code, shiftCount: shifts.length },
  });

  const saved = await tx.query<any>(
    `SELECT id, machine_id, day_of_week, shift_name, is_working_day,
            start_minute, end_minute, efficiency_pct::text
       FROM machine_shift_calendars
      WHERE company_id = $1 AND machine_id = $2
      ORDER BY day_of_week ASC, start_minute ASC`,
    [companyId, machineId]
  );
  return saved.rows.map((r: any) => ({
    id: Number(r.id),
    machineId: Number(r.machine_id),
    dayOfWeek: Number(r.day_of_week),
    shiftName: String(r.shift_name),
    isWorkingDay: Boolean(r.is_working_day),
    startMinute: Number(r.start_minute),
    endMinute: Number(r.end_minute),
    efficiencyPct: Number(r.efficiency_pct),
    isDefault: false,
  }));
}

export async function addMachineCalendarException(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    machineId?: number | null;
    exceptionType: 'maintenance' | 'holiday' | 'blackout' | 'overtime_shift';
    title: string;
    startAt: string;
    endAt: string;
    notes?: string | null;
  }
): Promise<CalendarExceptionRecord> {
  const machineId = input.machineId ? Number(input.machineId) : null;
  let machineCode: string | null = null;
  let machineName: string | null = null;
  if (machineId !== null) {
    const mRes = await tx.query<any>(
      `SELECT id, machine_code, name FROM printing_machines WHERE company_id = $1 AND id = $2`,
      [companyId, machineId]
    );
    if (mRes.rows.length === 0) throw new AccountingError(404, 'Machine not found', 'MACHINE_NOT_FOUND');
    machineCode = mRes.rows[0].machine_code;
    machineName = mRes.rows[0].name;
  }

  const validTypes = ['maintenance', 'holiday', 'blackout', 'overtime_shift'];
  if (!validTypes.includes(input.exceptionType)) {
    throw new AccountingError(400, 'Invalid exceptionType', 'INVALID_EXCEPTION_TYPE');
  }
  const title = String(input.title || '').trim();
  if (!title) throw new AccountingError(400, 'Title is required', 'INVALID_TITLE');

  const startMs = new Date(input.startAt).getTime();
  const endMs = new Date(input.endAt).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new AccountingError(400, 'endAt must be a valid timestamp after startAt', 'INVALID_DATE_RANGE');
  }

  const ins = await tx.query<any>(
    `INSERT INTO machine_calendar_exceptions (
       company_id, machine_id, exception_type, title, start_at, end_at, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5::TIMESTAMPTZ, $6::TIMESTAMPTZ, $7, $8)
     RETURNING id, start_at::text, end_at::text`,
    [
      companyId,
      machineId,
      input.exceptionType,
      title.slice(0, 160),
      new Date(startMs).toISOString(),
      new Date(endMs).toISOString(),
      input.notes?.trim() || null,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'MACHINE_CALENDAR_EXCEPTION_ADDED',
    tableName: 'machine_calendar_exceptions',
    recordId: Number(ins.rows[0].id),
    newValues: { machineId, exceptionType: input.exceptionType, title },
  });

  return {
    id: Number(ins.rows[0].id),
    machineId,
    machineCode,
    machineName,
    exceptionType: input.exceptionType,
    title,
    startAt: new Date(ins.rows[0].start_at).toISOString(),
    endAt: new Date(ins.rows[0].end_at).toISOString(),
    notes: input.notes?.trim() || '',
  };
}

export async function deleteMachineCalendarException(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exceptionId: number
): Promise<{ deleted: true; id: number }> {
  const res = await tx.query<any>(
    `DELETE FROM machine_calendar_exceptions
      WHERE company_id = $1 AND id = $2
      RETURNING id, title`,
    [companyId, exceptionId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Calendar exception not found', 'EXCEPTION_NOT_FOUND');
  }
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'MACHINE_CALENDAR_EXCEPTION_DELETED',
    tableName: 'machine_calendar_exceptions',
    recordId: exceptionId,
    oldValues: { title: res.rows[0].title },
  });
  return { deleted: true, id: exceptionId };
}

export async function updateJobPlanningMetadata(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  jobId: number,
  input: {
    dueDate?: string | null;
    priorityLevel?: PriorityLevel;
    setupMinutes?: number;
    scheduleLocked?: boolean;
  }
) {
  const existing = await tx.query<any>(
    `SELECT id, job_number, due_date::text, priority_level, setup_minutes, schedule_locked
       FROM printing_jobs
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, jobId]
  );
  if (existing.rows.length === 0) throw new AccountingError(404, 'Printing job not found', 'JOB_NOT_FOUND');

  const cur = existing.rows[0];
  const dueDate =
    input.dueDate !== undefined ? (input.dueDate ? String(input.dueDate).slice(0, 10) : null) : cur.due_date;
  const priorityLevel =
    input.priorityLevel !== undefined ? normalizePriority(input.priorityLevel) : normalizePriority(cur.priority_level);
  const setupMinutes =
    input.setupMinutes !== undefined ? Math.max(0, Math.round(Number(input.setupMinutes))) : Number(cur.setup_minutes ?? 15);
  const scheduleLocked =
    input.scheduleLocked !== undefined ? Boolean(input.scheduleLocked) : Boolean(cur.schedule_locked);

  await tx.query(
    `UPDATE printing_jobs
        SET due_date = $3::DATE,
            priority_level = $4,
            setup_minutes = $5,
            schedule_locked = $6,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, jobId, dueDate, priorityLevel, setupMinutes, scheduleLocked]
  );

  if (input.scheduleLocked !== undefined) {
    await tx.query(
      `UPDATE production_schedule_slots
          SET is_locked = $3, updated_at = NOW()
        WHERE company_id = $1 AND job_id = $2 AND status IN ('scheduled', 'in_progress')`,
      [companyId, jobId, scheduleLocked]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'JOB_PLANNING_METADATA_UPDATED',
    tableName: 'printing_jobs',
    recordId: jobId,
    newValues: { dueDate, priorityLevel, setupMinutes, scheduleLocked },
  });

  return { jobId, jobNumber: cur.job_number, dueDate, priorityLevel, setupMinutes, scheduleLocked };
}

export async function scheduleJobManually(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    jobId: number;
    machineId: number;
    scheduledStart?: string;
    scheduledEnd?: string | null;
    setupMinutes?: number;
    dueDate?: string | null;
    priorityLevel?: PriorityLevel;
    isLocked?: boolean;
    notes?: string | null;
    allowConflicts?: boolean;
  }
) {
  const dataset = await loadPlanningDataset(tx, companyId);
  const job = dataset.jobs.find(j => j.id === Number(input.jobId));
  if (!job) throw new AccountingError(404, 'Printing job not found', 'JOB_NOT_FOUND');
  if (job.jobType === 'exam_batch') {
    throw new AccountingError(409, 'Parent exam_batch jobs cannot be scheduled directly; schedule subject jobs', 'EXAM_PARENT_NOT_SCHEDULABLE');
  }
  if (TERMINAL_OR_NON_PROD_STATUSES.has(job.status)) {
    throw new AccountingError(409, `Cannot schedule job ${job.jobNumber} in status '${job.status}'`, 'JOB_NOT_SCHEDULABLE');
  }

  const machine = dataset.machines.find(m => m.id === Number(input.machineId));
  if (!machine) throw new AccountingError(404, 'Machine not found', 'MACHINE_NOT_FOUND');

  const shifts = dataset.shiftCalendars[machine.id] ?? defaultShiftsForMachine(machine.id);
  const avgEff = getAverageShiftEfficiency(shifts);
  const { effectivePpm } = resolveEffectiveSpeedPpm(machine);
  const impressions = computeJobImpressions(job);
  const setupMinutes =
    input.setupMinutes !== undefined ? Math.max(0, Math.round(Number(input.setupMinutes))) : job.setupMinutes;
  const runMinutes = computeJobRunMinutes({ impressions, speedPpm: effectivePpm, efficiencyPct: avgEff });
  const totalMinutes = setupMinutes + runMinutes;

  const anchorMs = input.scheduledStart ? new Date(input.scheduledStart).getTime() : Date.now();
  if (!Number.isFinite(anchorMs)) {
    throw new AccountingError(400, 'Invalid scheduledStart timestamp', 'INVALID_TIMESTAMP');
  }

  let startMs = anchorMs;
  let endMs: number;

  if (input.scheduledEnd) {
    endMs = new Date(input.scheduledEnd).getTime();
    if (!Number.isFinite(endMs) || endMs <= startMs) {
      throw new AccountingError(400, 'scheduledEnd must be after scheduledStart', 'INVALID_DATE_RANGE');
    }
  } else {
    // Walk finite capacity from requested startMs if machine is active; otherwise compute raw wall-clock duration
    const cal = buildMachineCalendarWindows({
      machineId: machine.id,
      machineStatus: machine.status,
      shifts,
      exceptions: dataset.exceptions,
      downtimeEvents: dataset.downtimeEvents,
      anchorMs: startMs,
      searchDays: 90,
    });
    const alloc = allocateFiniteMinutes(cal.availableIntervals, startMs, totalMinutes);
    if (alloc) {
      startMs = alloc.startMs;
      endMs = alloc.endMs;
    } else {
      endMs = startMs + totalMinutes * MS_PER_MINUTE;
    }
  }

  const isLocked = input.isLocked !== undefined ? Boolean(input.isLocked) : true;
  const scheduledStartIso = new Date(startMs).toISOString();
  const scheduledEndIso = new Date(endMs).toISOString();

  // Check conflicts prospectively if allowConflicts === false
  const candidateSlot: ScheduleSlotRecord = {
    id: -1,
    jobId: job.id,
    jobNumber: job.jobNumber,
    jobTitle: job.title,
    customerName: job.customerName,
    jobType: job.jobType,
    jobStatus: job.status,
    priorityLevel: input.priorityLevel ?? job.priorityLevel,
    dueDate: input.dueDate !== undefined ? input.dueDate : job.dueDate,
    machineId: machine.id,
    machineCode: machine.machineCode,
    machineName: machine.name,
    scheduledStart: scheduledStartIso,
    scheduledEnd: scheduledEndIso,
    setupMinutes,
    runMinutes,
    totalMinutes,
    estimatedImpressions: impressions,
    isLocked,
    scheduleSource: 'manual',
    status: IN_PROGRESS_STATUSES.has(job.status) ? 'in_progress' : 'scheduled',
    notes: input.notes?.trim() || '',
  };

  const otherSlots = dataset.slots.filter(s => s.jobId !== job.id);
  const prospectiveConflicts = detectConflictsFromDataset({
    machines: dataset.machines,
    shiftCalendars: dataset.shiftCalendars,
    exceptions: dataset.exceptions,
    downtimeEvents: dataset.downtimeEvents,
    jobs: dataset.jobs,
    slots: [...otherSlots, candidateSlot],
    anchorMs: startMs,
  }).filter(c => c.jobIds.includes(job.id));

  if (input.allowConflicts === false && prospectiveConflicts.some(c => c.severity === 'critical')) {
    const first = prospectiveConflicts.find(c => c.severity === 'critical')!;
    throw new AccountingError(409, first.message, 'SCHEDULE_CONFLICT');
  }

  // Replace existing active slot(s) for this job
  await tx.query(
    `UPDATE production_schedule_slots
        SET status = 'cancelled', updated_at = NOW()
      WHERE company_id = $1 AND job_id = $2 AND status IN ('scheduled', 'in_progress')`,
    [companyId, job.id]
  );

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO production_schedule_slots (
       company_id, job_id, machine_id, scheduled_start, scheduled_end,
       setup_minutes, run_minutes, estimated_impressions, is_locked,
       schedule_source, status, notes, created_by
     ) VALUES ($1, $2, $3, $4::TIMESTAMPTZ, $5::TIMESTAMPTZ, $6, $7, $8::NUMERIC(19,2), $9, 'manual', $10, $11, $12)
     RETURNING id`,
    [
      companyId,
      job.id,
      machine.id,
      scheduledStartIso,
      scheduledEndIso,
      setupMinutes,
      runMinutes,
      impressions.toFixed(2),
      isLocked,
      candidateSlot.status,
      input.notes?.trim() || null,
      actor.userId,
    ]
  );
  const slotId = Number(ins.rows[0].id);

  const nextDue =
    input.dueDate !== undefined ? (input.dueDate ? String(input.dueDate).slice(0, 10) : null) : job.dueDate;
  const nextPriority =
    input.priorityLevel !== undefined ? normalizePriority(input.priorityLevel) : job.priorityLevel;

  await tx.query(
    `UPDATE printing_jobs
        SET machine_id = $3,
            due_date = $4::DATE,
            priority_level = $5,
            setup_minutes = $6,
            scheduled_start_at = $7::TIMESTAMPTZ,
            scheduled_end_at = $8::TIMESTAMPTZ,
            estimated_completion_at = $8::TIMESTAMPTZ,
            schedule_locked = $9,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      job.id,
      machine.id,
      nextDue,
      nextPriority,
      setupMinutes,
      scheduledStartIso,
      scheduledEndIso,
      isLocked,
    ]
  );

  if (job.machineId !== machine.id) {
    await tx.query(
      `INSERT INTO job_machine_assignments (company_id, job_id, machine_id, assigned_by, notes)
       VALUES ($1, $2, $3, $4, $5)`,
      [companyId, job.id, machine.id, actor.userId, 'Manual schedule placement']
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'JOB_MANUALLY_SCHEDULED',
    tableName: 'production_schedule_slots',
    recordId: slotId,
    newValues: {
      jobId: job.id,
      jobNumber: job.jobNumber,
      machineId: machine.id,
      scheduledStart: scheduledStartIso,
      scheduledEnd: scheduledEndIso,
    },
  });

  return {
    slot: { ...candidateSlot, id: slotId },
    conflicts: prospectiveConflicts,
  };
}

export async function deleteScheduleSlot(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  slotId: number
): Promise<{ deleted: true; slotId: number; jobId: number }> {
  const res = await tx.query<any>(
    `DELETE FROM production_schedule_slots
      WHERE company_id = $1 AND id = $2
      RETURNING id, job_id`,
    [companyId, slotId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Schedule slot not found', 'SLOT_NOT_FOUND');
  }
  const jobId = Number(res.rows[0].job_id);
  await tx.query(
    `UPDATE printing_jobs
        SET scheduled_start_at = NULL,
            scheduled_end_at = NULL,
            estimated_completion_at = NULL,
            schedule_locked = FALSE,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, jobId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRODUCTION_SCHEDULE_SLOT_REMOVED',
    tableName: 'production_schedule_slots',
    recordId: slotId,
    oldValues: { jobId },
  });

  return { deleted: true, slotId, jobId };
}

export async function runFiniteCapacityAutoSchedule(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  options: {
    startAt?: string;
    horizonDays?: number;
    respectLocked?: boolean;
    jobIds?: number[];
    dryRun?: boolean;
  } = {}
) {
  const dataset = await loadPlanningDataset(tx, companyId);
  const horizonDays = Math.min(90, Math.max(7, Math.round(options.horizonDays || 30)));
  const anchorMs = options.startAt ? new Date(options.startAt).getTime() : Date.now();
  if (!Number.isFinite(anchorMs)) {
    throw new AccountingError(400, 'Invalid startAt timestamp', 'INVALID_TIMESTAMP');
  }
  const respectLocked = options.respectLocked !== false;
  const targetJobFilter = Array.isArray(options.jobIds) && options.jobIds.length > 0 ? new Set(options.jobIds.map(Number)) : null;

  const activeMachines = dataset.machines.filter(m => m.status === 'active');
  if (activeMachines.length === 0) {
    throw new AccountingError(409, 'No active machines available for finite-capacity scheduling', 'NO_ACTIVE_MACHINES');
  }

  // Determine which jobs remain locked/kept vs need automatic scheduling
  const existingSlotsByJob = new Map<number, ScheduleSlotRecord>();
  for (const s of dataset.slots) {
    existingSlotsByJob.set(s.jobId, s);
  }

  const schedulableJobs = dataset.jobs.filter(j => {
    if (j.jobType === 'exam_batch') return false;
    if (TERMINAL_OR_NON_PROD_STATUSES.has(j.status)) return false;
    if (targetJobFilter && !targetJobFilter.has(j.id)) return false;
    const slot = existingSlotsByJob.get(j.id);
    if (respectLocked && (j.scheduleLocked || slot?.isLocked || (slot && IN_PROGRESS_STATUSES.has(j.status)))) {
      return false;
    }
    return true;
  });

  const rePlacedJobIds = new Set(schedulableJobs.map(j => j.id));

  // Build initial busy intervals per machine from kept/locked slots
  const busyByMachine = new Map<number, TimeInterval[]>();
  for (const m of activeMachines) busyByMachine.set(m.id, []);
  for (const s of dataset.slots) {
    if (rePlacedJobIds.has(s.jobId)) continue;
    if (TERMINAL_OR_NON_PROD_STATUSES.has(s.jobStatus)) continue;
    const arr = busyByMachine.get(s.machineId) ?? [];
    arr.push({ startMs: new Date(s.scheduledStart).getTime(), endMs: new Date(s.scheduledEnd).getTime() });
    busyByMachine.set(s.machineId, arr);
  }

  // Prebuild machine base availability windows over 90-day search span (always covers horizonDays)
  const searchDays = Math.max(90, horizonDays);
  const baseAvailByMachine = new Map<number, TimeInterval[]>();
  const avgEffByMachine = new Map<number, number>();
  for (const m of activeMachines) {
    const shifts = dataset.shiftCalendars[m.id] ?? defaultShiftsForMachine(m.id);
    avgEffByMachine.set(m.id, getAverageShiftEfficiency(shifts));
    const cal = buildMachineCalendarWindows({
      machineId: m.id,
      machineStatus: m.status,
      shifts,
      exceptions: dataset.exceptions,
      downtimeEvents: dataset.downtimeEvents,
      anchorMs,
      searchDays,
    });
    baseAvailByMachine.set(m.id, cal.availableIntervals);
  }

  // Order jobs deterministically: Priority -> Earliest Due Date -> Job Date -> ID
  const orderedJobs = [...schedulableJobs].sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priorityLevel] - PRIORITY_RANK[b.priorityLevel];
    if (pDiff !== 0) return pDiff;
    const aDue = a.dueDate || a.milestoneDueDate || '9999-12-31';
    const bDue = b.dueDate || b.milestoneDueDate || '9999-12-31';
    if (aDue !== bDue) return aDue.localeCompare(bDue);
    if (a.jobDate !== b.jobDate) return a.jobDate.localeCompare(b.jobDate);
    return a.id - b.id;
  });

  const placements: Array<{
    jobId: number;
    jobNumber: string;
    machineId: number;
    machineCode: string;
    machineName: string;
    scheduledStart: string;
    scheduledEnd: string;
    setupMinutes: number;
    runMinutes: number;
    totalMinutes: number;
    impressions: number;
    withinHorizon: boolean;
    previousMachineId: number | null;
  }> = [];
  const unplaceable: Array<{ jobId: number; jobNumber: string; reason: string }> = [];

  for (const job of orderedJobs) {
    const impressions = computeJobImpressions(job);

    // Candidate compatible active machines
    const candidates = activeMachines.filter(m => isMachineCompatible(job, m).compatible);
    if (candidates.length === 0) {
      unplaceable.push({ jobId: job.id, jobNumber: job.jobNumber, reason: 'No active compatible machine found' });
      continue;
    }

    // Prefer duplex-capable presses if job is Duplex
    const duplexPreferred =
      String(job.printSide || '').toLowerCase() === 'duplex'
        ? candidates.filter(m => m.supportsDuplex)
        : candidates;
    const pool = duplexPreferred.length > 0 ? duplexPreferred : candidates;

    let bestChoice: {
      machine: (typeof activeMachines)[0];
      startMs: number;
      endMs: number;
      runMinutes: number;
      setupMinutes: number;
    } | null = null;

    for (const m of pool) {
      const { effectivePpm } = resolveEffectiveSpeedPpm(m);
      const eff = avgEffByMachine.get(m.id) ?? 100;
      const runMinutes = computeJobRunMinutes({ impressions, speedPpm: effectivePpm, efficiencyPct: eff });
      const setupMinutes = job.setupMinutes;
      const totalMinutes = setupMinutes + runMinutes;

      const free = subtractIntervals(baseAvailByMachine.get(m.id) ?? [], busyByMachine.get(m.id) ?? []);
      const alloc = allocateFiniteMinutes(free, anchorMs, totalMinutes);
      if (!alloc) continue;

      if (
        !bestChoice ||
        alloc.endMs < bestChoice.endMs ||
        (alloc.endMs === bestChoice.endMs && job.machineId === m.id)
      ) {
        bestChoice = {
          machine: m,
          startMs: alloc.startMs,
          endMs: alloc.endMs,
          runMinutes,
          setupMinutes,
        };
      }
    }

    if (!bestChoice) {
      unplaceable.push({
        jobId: job.id,
        jobNumber: job.jobNumber,
        reason: `Insufficient finite shift capacity within ${searchDays}-day scheduling window`,
      });
      continue;
    }

    // Reserve occupied interval for subsequent jobs
    const busyList = busyByMachine.get(bestChoice.machine.id)!;
    busyList.push({ startMs: bestChoice.startMs, endMs: bestChoice.endMs });

    placements.push({
      jobId: job.id,
      jobNumber: job.jobNumber,
      machineId: bestChoice.machine.id,
      machineCode: bestChoice.machine.machineCode,
      machineName: bestChoice.machine.name,
      scheduledStart: new Date(bestChoice.startMs).toISOString(),
      scheduledEnd: new Date(bestChoice.endMs).toISOString(),
      setupMinutes: bestChoice.setupMinutes,
      runMinutes: bestChoice.runMinutes,
      totalMinutes: bestChoice.setupMinutes + bestChoice.runMinutes,
      impressions,
      withinHorizon: bestChoice.endMs <= anchorMs + horizonDays * MS_PER_DAY,
      previousMachineId: job.machineId,
    });
  }

  if (!options.dryRun && placements.length > 0) {
    const placedIds = placements.map(p => p.jobId);
    await tx.query(
      `UPDATE production_schedule_slots
          SET status = 'cancelled', updated_at = NOW()
        WHERE company_id = $1 AND job_id = ANY($2::BIGINT[]) AND status IN ('scheduled', 'in_progress')`,
      [companyId, placedIds]
    );

    for (const p of placements) {
      await tx.query(
        `INSERT INTO production_schedule_slots (
           company_id, job_id, machine_id, scheduled_start, scheduled_end,
           setup_minutes, run_minutes, estimated_impressions, is_locked,
           schedule_source, status, notes, created_by
         ) VALUES ($1, $2, $3, $4::TIMESTAMPTZ, $5::TIMESTAMPTZ, $6, $7, $8::NUMERIC(19,2), FALSE, 'auto', 'scheduled', 'Finite-capacity auto-schedule', $9)`,
        [
          companyId,
          p.jobId,
          p.machineId,
          p.scheduledStart,
          p.scheduledEnd,
          p.setupMinutes,
          p.runMinutes,
          p.impressions.toFixed(2),
          actor.userId,
        ]
      );

      await tx.query(
        `UPDATE printing_jobs
            SET machine_id = $3,
                scheduled_start_at = $4::TIMESTAMPTZ,
                scheduled_end_at = $5::TIMESTAMPTZ,
                estimated_completion_at = $5::TIMESTAMPTZ,
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, p.jobId, p.machineId, p.scheduledStart, p.scheduledEnd]
      );

      if (p.previousMachineId !== p.machineId) {
        await tx.query(
          `INSERT INTO job_machine_assignments (company_id, job_id, machine_id, assigned_by, notes)
           VALUES ($1, $2, $3, $4, $5)`,
          [companyId, p.jobId, p.machineId, actor.userId, 'Auto-scheduled via finite-capacity planner']
        );
      }
    }

    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'PRODUCTION_AUTO_SCHEDULE_EXECUTED',
      tableName: 'production_schedule_slots',
      recordId: placements[0].jobId,
      newValues: { scheduledCount: placements.length, unplaceableCount: unplaceable.length, horizonDays },
    });
  }

  const lockedCount = dataset.jobs.filter(
    j =>
      j.jobType !== 'exam_batch' &&
      !TERMINAL_OR_NON_PROD_STATUSES.has(j.status) &&
      (!targetJobFilter || targetJobFilter.has(j.id)) &&
      !rePlacedJobIds.has(j.id)
  ).length;

  return {
    dryRun: Boolean(options.dryRun),
    anchorAt: new Date(anchorMs).toISOString(),
    horizonDays,
    scheduledCount: placements.length,
    lockedCount,
    unplaceableCount: unplaceable.length,
    unscheduledJobIds: unplaceable.map(u => u.jobId),
    placements,
    unplaceable,
  };
}

export async function getProductionPlanningOverview(
  tx: Transaction,
  companyId: number,
  options: { horizonDays?: number; anchorAt?: string } = {}
): Promise<ProductionPlanningOverview> {
  const dataset = await loadPlanningDataset(tx, companyId);
  const horizonDays = Math.min(60, Math.max(7, Math.round(options.horizonDays || 14)));
  const anchorMs = options.anchorAt ? new Date(options.anchorAt).getTime() : Date.now();
  const safeAnchorMs = Number.isFinite(anchorMs) ? anchorMs : Date.now();
  const anchorIso = new Date(safeAnchorMs).toISOString();

  const anchorDate = new Date(safeAnchorMs);
  const startOfAnchorUtcDay = Date.UTC(
    anchorDate.getUTCFullYear(),
    anchorDate.getUTCMonth(),
    anchorDate.getUTCDate(),
    0,
    0,
    0,
    0
  );
  const horizonEndMs = startOfAnchorUtcDay + horizonDays * MS_PER_DAY;

  const activeSlots = dataset.slots.filter(s => !TERMINAL_OR_NON_PROD_STATUSES.has(s.jobStatus));
  const slotByJobId = new Map<number, ScheduleSlotRecord>();
  for (const s of activeSlots) {
    slotByJobId.set(s.jobId, s);
  }

  const activeJobs = dataset.jobs.filter(
    j => j.jobType !== 'exam_batch' && !TERMINAL_OR_NON_PROD_STATUSES.has(j.status)
  );

  // Build machine calendar windows over 90 days (for completion date estimation) & slice metrics for horizonDays
  const machineWindows = new Map<
    number,
    {
      shiftIntervals: TimeInterval[];
      blockedIntervals: TimeInterval[];
      availableIntervals: TimeInterval[];
      avgEff: number;
    }
  >();

  for (const m of dataset.machines) {
    const shifts = dataset.shiftCalendars[m.id] ?? defaultShiftsForMachine(m.id);
    const cal = buildMachineCalendarWindows({
      machineId: m.id,
      machineStatus: m.status,
      shifts,
      exceptions: dataset.exceptions,
      downtimeEvents: dataset.downtimeEvents,
      anchorMs: safeAnchorMs,
      searchDays: Math.max(90, horizonDays),
    });
    machineWindows.set(m.id, { ...cal, avgEff: getAverageShiftEfficiency(shifts) });
  }

  // Conflicts across real scheduled slots + incompatibly assigned jobs
  const conflicts = detectConflictsFromDataset({
    machines: dataset.machines,
    shiftCalendars: dataset.shiftCalendars,
    exceptions: dataset.exceptions,
    downtimeEvents: dataset.downtimeEvents,
    jobs: dataset.jobs,
    slots: activeSlots,
    anchorMs: safeAnchorMs,
  });

  const conflictJobIds = new Set<number>();
  const conflictCountByMachine = new Map<number, number>();
  for (const c of conflicts) {
    for (const jid of c.jobIds) conflictJobIds.add(jid);
    conflictCountByMachine.set(c.machineId, (conflictCountByMachine.get(c.machineId) ?? 0) + 1);
  }

  // Prepare simulated busy intervals for unscheduled jobs so every job receives an ETA
  const simBusyByMachine = new Map<number, TimeInterval[]>();
  for (const m of dataset.machines) simBusyByMachine.set(m.id, []);
  for (const s of activeSlots) {
    const arr = simBusyByMachine.get(s.machineId);
    if (arr) {
      arr.push({ startMs: new Date(s.scheduledStart).getTime(), endMs: new Date(s.scheduledEnd).getTime() });
    }
  }

  const activePressPool = dataset.machines.filter(m => m.status === 'active');
  const machineById = new Map(dataset.machines.map(m => [m.id, m]));

  // Sort unscheduled jobs deterministically for ETA simulation
  const unscheduledRaw = activeJobs
    .filter(j => !slotByJobId.has(j.id))
    .sort((a, b) => {
      const pDiff = PRIORITY_RANK[a.priorityLevel] - PRIORITY_RANK[b.priorityLevel];
      if (pDiff !== 0) return pDiff;
      const aDue = a.dueDate || a.milestoneDueDate || '9999-12-31';
      const bDue = b.dueDate || b.milestoneDueDate || '9999-12-31';
      if (aDue !== bDue) return aDue.localeCompare(bDue);
      return a.id - b.id;
    });

  const backlogMinutesByMachine = new Map<number, number>();
  const unscheduledCountByMachine = new Map<number, number>();
  const simulatedByJobId = new Map<
    number,
    { machine: (typeof dataset.machines)[0] | null; startIso: string | null; endIso: string | null; runMinutes: number }
  >();

  for (const job of unscheduledRaw) {
    const impressions = computeJobImpressions(job);
    let candidateMachine: (typeof dataset.machines)[0] | null = null;
    if (job.machineId && machineById.get(job.machineId)?.status === 'active') {
      candidateMachine = machineById.get(job.machineId)!;
    } else {
      const compatPool = activePressPool.filter(m => isMachineCompatible(job, m).compatible);
      const duplexPool =
        String(job.printSide || '').toLowerCase() === 'duplex'
          ? compatPool.filter(m => m.supportsDuplex)
          : compatPool;
      const pool = duplexPool.length > 0 ? duplexPool : compatPool;
      if (pool.length > 0) {
        // Pick earliest projected finish across pool
        let bestEnd = Infinity;
        for (const m of pool) {
          const mw = machineWindows.get(m.id)!;
          const { effectivePpm } = resolveEffectiveSpeedPpm(m);
          const runMins = computeJobRunMinutes({ impressions, speedPpm: effectivePpm, efficiencyPct: mw.avgEff });
          const free = subtractIntervals(mw.availableIntervals, simBusyByMachine.get(m.id) ?? []);
          const alloc = allocateFiniteMinutes(free, safeAnchorMs, job.setupMinutes + runMins);
          if (alloc && alloc.endMs < bestEnd) {
            bestEnd = alloc.endMs;
            candidateMachine = m;
          }
        }
        if (!candidateMachine) candidateMachine = pool[0];
      }
    }

    if (!candidateMachine) {
      simulatedByJobId.set(job.id, { machine: null, startIso: null, endIso: null, runMinutes: 0 });
      continue;
    }

    const mw = machineWindows.get(candidateMachine.id)!;
    const { effectivePpm } = resolveEffectiveSpeedPpm(candidateMachine);
    const runMinutes = computeJobRunMinutes({
      impressions,
      speedPpm: effectivePpm,
      efficiencyPct: mw.avgEff,
    });
    const totalMinutes = job.setupMinutes + runMinutes;
    const free = subtractIntervals(mw.availableIntervals, simBusyByMachine.get(candidateMachine.id) ?? []);
    const alloc = allocateFiniteMinutes(free, safeAnchorMs, totalMinutes);

    if (alloc) {
      simBusyByMachine.get(candidateMachine.id)!.push({ startMs: alloc.startMs, endMs: alloc.endMs });
      simulatedByJobId.set(job.id, {
        machine: candidateMachine,
        startIso: new Date(alloc.startMs).toISOString(),
        endIso: new Date(alloc.endMs).toISOString(),
        runMinutes,
      });
    } else {
      simulatedByJobId.set(job.id, {
        machine: candidateMachine,
        startIso: null,
        endIso: null,
        runMinutes,
      });
    }

    backlogMinutesByMachine.set(
      candidateMachine.id,
      (backlogMinutesByMachine.get(candidateMachine.id) ?? 0) + totalMinutes
    );
    unscheduledCountByMachine.set(
      candidateMachine.id,
      (unscheduledCountByMachine.get(candidateMachine.id) ?? 0) + 1
    );
  }

  // Build Job Delay Forecasts for every active job
  const jobForecasts: JobDelayForecast[] = activeJobs.map(job => {
    const slot = slotByJobId.get(job.id) || null;
    const sim = simulatedByJobId.get(job.id);
    const assignedMachine = slot
      ? machineById.get(slot.machineId) ?? null
      : sim?.machine ?? (job.machineId ? machineById.get(job.machineId) ?? null : null);

    const impressions = computeJobImpressions(job);
    const fallbackMachine = assignedMachine || activePressPool[0] || dataset.machines[0] || null;
    const effSpeed = fallbackMachine ? resolveEffectiveSpeedPpm(fallbackMachine).effectivePpm : 50;
    const avgEff = fallbackMachine ? machineWindows.get(fallbackMachine.id)?.avgEff ?? 100 : 100;
    const estRunMinutes = slot
      ? slot.runMinutes
      : sim?.runMinutes || computeJobRunMinutes({ impressions, speedPpm: effSpeed, efficiencyPct: avgEff });
    const setupMinutes = slot ? slot.setupMinutes : job.setupMinutes;
    const estTotalMinutes = setupMinutes + estRunMinutes;

    const estStartIso = slot ? slot.scheduledStart : sim?.startIso ?? job.scheduledStartAt;
    const estEndIso = slot ? slot.scheduledEnd : sim?.endIso ?? job.estimatedCompletionAt;

    const effectiveDueDate = job.dueDate || job.milestoneDueDate || null;
    const dueDateSource: JobDelayForecast['dueDateSource'] = job.dueDate
      ? 'job'
      : job.milestoneDueDate
      ? 'contract_milestone'
      : 'none';

    let varianceHours: number | null = null;
    let delayDays: number | null = null;
    let delayRisk: JobDelayForecast['delayRisk'] = effectiveDueDate ? 'on_track' : 'no_due_date';

    if (effectiveDueDate && estEndIso) {
      // Deadline is end-of-day working shift (16:00 UTC) on dueDate
      const dueDeadlineMs = new Date(`${effectiveDueDate}T16:00:00.000Z`).getTime();
      const estEndMs = new Date(estEndIso).getTime();
      varianceHours = round1((estEndMs - dueDeadlineMs) / MS_PER_HOUR);
      delayDays = varianceHours > 0 ? round1(varianceHours / 24) : 0;
      if (varianceHours > 0) delayRisk = 'late';
      else if (varianceHours > -4 || conflictJobIds.has(job.id)) delayRisk = 'at_risk';
      else delayRisk = 'on_track';
    } else if (effectiveDueDate && !estEndIso) {
      // Unplaceable within search window -> late/at-risk
      delayRisk = 'late';
    } else if (conflictJobIds.has(job.id)) {
      delayRisk = 'at_risk';
    }

    const compat = assignedMachine ? isMachineCompatible(job, assignedMachine) : null;
    const compatibilityWarning = compat && (!compat.compatible || !compat.duplexCompatible) ? compat.reason : null;

    return {
      jobId: job.id,
      jobNumber: job.jobNumber,
      title: job.title,
      customerName: job.customerName,
      jobType: job.jobType,
      jobStatus: job.status,
      priorityLevel: job.priorityLevel,
      pages: job.pages,
      copies: job.copies,
      printSide: job.printSide,
      impressions,
      setupMinutes,
      estimatedRunMinutes: estRunMinutes,
      estimatedTotalMinutes: estTotalMinutes,
      assignedMachineId: assignedMachine ? assignedMachine.id : null,
      assignedMachineCode: assignedMachine ? assignedMachine.machineCode : null,
      assignedMachineName: assignedMachine ? assignedMachine.name : null,
      slotId: slot ? slot.id : null,
      isScheduled: Boolean(slot),
      isLocked: slot ? slot.isLocked : job.scheduleLocked,
      dueDate: effectiveDueDate,
      dueDateSource,
      estimatedStartAt: estStartIso,
      estimatedCompletionAt: estEndIso,
      varianceHours,
      delayDays,
      delayRisk,
      hasConflict: conflictJobIds.has(job.id),
      compatibilityWarning,
    };
  });

  // Sort jobForecasts: late first, then at_risk, then earliest due / completion
  const riskOrder: Record<JobDelayForecast['delayRisk'], number> = {
    late: 0,
    at_risk: 1,
    on_track: 2,
    no_due_date: 3,
  };
  jobForecasts.sort((a, b) => {
    const rDiff = riskOrder[a.delayRisk] - riskOrder[b.delayRisk];
    if (rDiff !== 0) return rDiff;
    const pDiff = PRIORITY_RANK[a.priorityLevel] - PRIORITY_RANK[b.priorityLevel];
    if (pDiff !== 0) return pDiff;
    return a.jobId - b.jobId;
  });

  // Compute per-machine capacity metrics across horizonDays
  const machinesSummary: MachineCapacitySummary[] = dataset.machines.map(m => {
    const mw = machineWindows.get(m.id)!;
    const { effectivePpm, speedSource } = resolveEffectiveSpeedPpm(m);
    const mSlots = activeSlots.filter(s => s.machineId === m.id);
    const slotIntervals: TimeInterval[] = mSlots.map(s => ({
      startMs: new Date(s.scheduledStart).getTime(),
      endMs: new Date(s.scheduledEnd).getTime(),
    }));

    const shiftGrossMins = sumIntervalMinutesWithin(mw.shiftIntervals, safeAnchorMs, horizonEndMs);
    const availableMins = sumIntervalMinutesWithin(mw.availableIntervals, safeAnchorMs, horizonEndMs);
    const blockedMins = Math.max(0, shiftGrossMins - availableMins);
    const scheduledMinsInHorizon = sumIntervalMinutesWithin(slotIntervals, safeAnchorMs, horizonEndMs);
    const backlogMins = backlogMinutesByMachine.get(m.id) ?? 0;
    const totalReqMins = scheduledMinsInHorizon + backlogMins;

    const netAvailableHours = round2(availableMins / 60);
    const scheduledHours = round2(scheduledMinsInHorizon / 60);
    const backlogHours = round2(backlogMins / 60);
    const totalRequiredHours = round2(totalReqMins / 60);
    const utilisationPct =
      netAvailableHours > 0
        ? round1((totalRequiredHours / netAvailableHours) * 100)
        : totalRequiredHours > 0
        ? 999
        : 0;
    const remainingFreeHours = round2(Math.max(0, netAvailableHours - totalRequiredHours));

    const mConflicts = conflictCountByMachine.get(m.id) ?? 0;
    const unschedCount = unscheduledCountByMachine.get(m.id) ?? 0;

    // Daily capacity breakdown across horizonDays
    const dailyCapacity: MachineDailyCapacityPoint[] = [];
    for (let d = 0; d < horizonDays; d++) {
      const dayStart = startOfAnchorUtcDay + d * MS_PER_DAY;
      const dayEnd = dayStart + MS_PER_DAY;
      const effDayStart = Math.max(dayStart, safeAnchorMs);
      const dShift = sumIntervalMinutesWithin(mw.shiftIntervals, effDayStart, dayEnd);
      const dAvail = sumIntervalMinutesWithin(mw.availableIntervals, effDayStart, dayEnd);
      const dSched = sumIntervalMinutesWithin(slotIntervals, effDayStart, dayEnd);
      const dBlocked = Math.max(0, dShift - dAvail);
      dailyCapacity.push({
        date: new Date(dayStart).toISOString().slice(0, 10),
        dayOfWeek: new Date(dayStart).getUTCDay(),
        shiftMinutes: dShift,
        blockedMinutes: dBlocked,
        availableMinutes: dAvail,
        scheduledMinutes: dSched,
        availableHours: round2(dAvail / 60),
        scheduledHours: round2(dSched / 60),
        utilisationPct: dAvail > 0 ? round1((dSched / dAvail) * 100) : dSched > 0 ? 100 : 0,
      });
    }

    const bottleneckReasons: string[] = [];
    if (m.status !== 'active' && (mSlots.length > 0 || unschedCount > 0)) {
      bottleneckReasons.push(`Machine is '${m.status}' with ${mSlots.length + unschedCount} queued/assigned job(s)`);
    }
    if (utilisationPct > 100 && totalRequiredHours > 0) {
      bottleneckReasons.push(
        `Overloaded by ${round1(totalRequiredHours - netAvailableHours)}h (${utilisationPct}% of ${netAvailableHours}h net capacity)`
      );
    } else if (utilisationPct >= 85) {
      bottleneckReasons.push(`Near saturation at ${utilisationPct}% capacity load`);
    }
    if (dailyCapacity.some(dc => dc.availableMinutes > 0 && dc.scheduledMinutes > dc.availableMinutes)) {
      bottleneckReasons.push('Daily shift capacity exceeded on one or more days');
    }
    if (mConflicts > 0) {
      bottleneckReasons.push(`${mConflicts} active schedule conflict(s)`);
    }

    const isBottleneck = bottleneckReasons.length > 0;
    const bottleneckSeverity: MachineCapacitySummary['bottleneckSeverity'] =
      utilisationPct > 100 || (m.status !== 'active' && (mSlots.length > 0 || unschedCount > 0)) || mConflicts > 0
        ? 'critical'
        : isBottleneck
        ? 'warning'
        : 'healthy';

    const recommendation = isBottleneck
      ? m.status !== 'active'
        ? `Re-run Auto-Schedule to offload ${mSlots.length + unschedCount} job(s) to active presses.`
        : utilisationPct > 100
        ? `Add an overtime shift exception or balance ~${round1(totalRequiredHours - netAvailableHours)}h of work onto another press.`
        : `Monitor queue or add overtime window before peak days.`
      : null;

    return {
      machineId: m.id,
      machineCode: m.machineCode,
      name: m.name,
      machineType: m.machineType,
      status: m.status,
      supportsDuplex: m.supportsDuplex,
      maxPaperSize: m.maxPaperSize,
      speedPpm: m.speedPpm,
      effectiveSpeedPpm: effectivePpm,
      speedSource,
      usingDefaultShifts: dataset.usingDefaultMap.get(m.id) ?? true,
      shiftGrossHours: round2(shiftGrossMins / 60),
      blockedDowntimeHours: round2(blockedMins / 60),
      netAvailableHours,
      scheduledHours,
      backlogUnscheduledHours: backlogHours,
      totalRequiredHours,
      remainingFreeHours,
      utilisationPct,
      slotCount: mSlots.length,
      unscheduledJobCount: unschedCount,
      conflictCount: mConflicts,
      isBottleneck,
      bottleneckSeverity,
      bottleneckReasons,
      recommendation,
      dailyCapacity,
    };
  });

  const activeMachineSummaries = machinesSummary.filter(m => m.status === 'active');
  const fleetAvailableHours = round2(activeMachineSummaries.reduce((s, m) => s + m.netAvailableHours, 0));
  const fleetScheduledHours = round2(machinesSummary.reduce((s, m) => s + m.scheduledHours, 0));
  const fleetBacklogHours = round2(machinesSummary.reduce((s, m) => s + m.backlogUnscheduledHours, 0));
  const avgUtilisationPct =
    fleetAvailableHours > 0 ? round1(((fleetScheduledHours + fleetBacklogHours) / fleetAvailableHours) * 100) : 0;

  const bottlenecks = machinesSummary.filter(m => m.isBottleneck);
  const unscheduledJobs = jobForecasts.filter(j => !j.isScheduled);

  return {
    horizonDays,
    anchorAt: anchorIso,
    summary: {
      activeJobs: activeJobs.length,
      scheduledJobs: jobForecasts.filter(j => j.isScheduled).length,
      unscheduledJobs: unscheduledJobs.length,
      activeMachines: activeMachineSummaries.length,
      totalMachines: machinesSummary.length,
      fleetAvailableHours,
      fleetScheduledHours,
      fleetBacklogHours,
      avgUtilisationPct,
      conflictCount: conflicts.length,
      criticalConflictCount: conflicts.filter(c => c.severity === 'critical').length,
      bottleneckMachineCount: bottlenecks.length,
      delayedJobCount: jobForecasts.filter(j => j.delayRisk === 'late').length,
      atRiskJobCount: jobForecasts.filter(j => j.delayRisk === 'at_risk').length,
    },
    machines: machinesSummary,
    shiftCalendars: dataset.shiftCalendars,
    exceptions: dataset.exceptions,
    downtimeEvents: dataset.downtimeEvents,
    slots: activeSlots,
    unscheduledJobs,
    jobForecasts,
    conflicts,
    bottlenecks,
  };
}
