export type PriorityLevel = 'urgent' | 'high' | 'normal' | 'low';

export interface ShiftDayConfig {
  id?: number;
  machineId: number;
  dayOfWeek: number;
  shiftName: string;
  isWorkingDay: boolean;
  startMinute: number;
  endMinute: number;
  efficiencyPct: number;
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

export interface DowntimeEventRecord {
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
  downtimeEvents: DowntimeEventRecord[];
  slots: ScheduleSlotRecord[];
  unscheduledJobs: JobDelayForecast[];
  jobForecasts: JobDelayForecast[];
  conflicts: ScheduleConflict[];
  bottlenecks: MachineCapacitySummary[];
}

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function formatMinutesAsHours(mins: number): string {
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

export function formatUtcDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  return String(iso).slice(0, 10);
}

export function formatUtcDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi} UTC`;
}

export function formatUtcTimeOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

export function minuteToTimeStr(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(minute)));
  if (clamped === 1440) return '23:59';
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function timeStrToMinute(timeStr: string, fallback: number): number {
  const parts = String(timeStr || '').split(':');
  if (parts.length !== 2) return fallback;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return fallback;
  if (h === 23 && m === 59) return 1440;
  return Math.max(0, Math.min(1440, h * 60 + m));
}

export function toDatetimeLocalUtc(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 16);
}

export function fromDatetimeLocalUtc(val: string): string | undefined {
  if (!val || !val.trim()) return undefined;
  const trimmed = val.trim();
  const normalized = trimmed.endsWith('Z') ? trimmed : `${trimmed}:00.000Z`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function priorityTone(priority: PriorityLevel): 'danger' | 'warning' | 'info' | 'neutral' {
  if (priority === 'urgent') return 'danger';
  if (priority === 'high') return 'warning';
  if (priority === 'normal') return 'info';
  return 'neutral';
}

export function delayRiskMeta(risk: JobDelayForecast['delayRisk']): {
  label: string;
  tone: 'danger' | 'warning' | 'success' | 'neutral';
} {
  if (risk === 'late') return { label: 'Late', tone: 'danger' };
  if (risk === 'at_risk') return { label: 'At Risk', tone: 'warning' };
  if (risk === 'on_track') return { label: 'On Track', tone: 'success' };
  return { label: 'No Due Date', tone: 'neutral' };
}

export function conflictTypeLabel(type: ScheduleConflict['conflictType']): string {
  if (type === 'machine_overlap') return 'Machine Overlap';
  if (type === 'downtime_overlap') return 'Maintenance / Downtime Overlap';
  if (type === 'outside_shift') return 'Outside Working Shift';
  return 'Capability Mismatch';
}
