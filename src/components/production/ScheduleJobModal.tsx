import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Lock, Trash2, TrendingUp } from 'lucide-react';
import {
  Button,
  FormField,
  InlineAlert,
  Input,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  ModalStatus,
  Select,
  StatusBadge,
} from '../common/ui';
import { commercialApi } from '../../services/commercialApi';
import type { ApiPrintingJob } from '../../services/printingApi';
import {
  formatMinutesAsHours,
  formatUtcDateTime,
  fromDatetimeLocalUtc,
  toDatetimeLocalUtc,
  type JobDelayForecast,
  type MachineCapacitySummary,
  type PriorityLevel,
  type ScheduleConflict,
  type ScheduleSlotRecord,
} from './planningTypes';

interface ScheduleJobModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  jobs: ApiPrintingJob[];
  forecasts: JobDelayForecast[];
  machines: MachineCapacitySummary[];
  slots: ScheduleSlotRecord[];
  conflicts: ScheduleConflict[];
  initialJobId?: number | null;
  initialSlot?: ScheduleSlotRecord | null;
  onOpenProfitability?: (jobId: number) => void;
}

export const ScheduleJobModal: React.FC<ScheduleJobModalProps> = ({
  open,
  onClose,
  onSaved,
  jobs,
  forecasts,
  machines,
  slots,
  conflicts,
  initialJobId,
  initialSlot,
  onOpenProfitability,
}) => {
  const defaultJobId = initialSlot?.jobId ?? initialJobId ?? forecasts[0]?.jobId ?? jobs[0]?.id ?? 0;

  const [jobId, setJobId] = useState<number>(defaultJobId);
  const [machineId, setMachineId] = useState<number>(initialSlot?.machineId ?? machines[0]?.machineId ?? 0);
  const [scheduledStartLocal, setScheduledStartLocal] = useState<string>('');
  const [scheduledEndLocal, setScheduledEndLocal] = useState<string>('');
  const [dueDate, setDueDate] = useState<string>('');
  const [priorityLevel, setPriorityLevel] = useState<PriorityLevel>('normal');
  const [setupMinutes, setSetupMinutes] = useState<string>('15');
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [allowConflicts, setAllowConflicts] = useState<boolean>(false);
  const [notes, setNotes] = useState<string>('');

  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const selectedForecast = useMemo(
    () => forecasts.find(f => f.jobId === jobId) || null,
    [forecasts, jobId]
  );

  const existingSlot = useMemo(
    () => slots.find(s => s.jobId === jobId && s.status !== 'cancelled') || null,
    [slots, jobId]
  );

  const jobConflicts = useMemo(
    () => conflicts.filter(c => c.jobIds.includes(jobId)),
    [conflicts, jobId]
  );

  useEffect(() => {
    if (!open) return;
    const nextJobId = initialSlot?.jobId ?? initialJobId ?? forecasts[0]?.jobId ?? jobs[0]?.id ?? 0;
    setJobId(nextJobId);
    setErrMsg(null);
    setAllowConflicts(false);
  }, [open, initialJobId, initialSlot, forecasts, jobs]);

  useEffect(() => {
    if (!open || !jobId) return;
    const slot = initialSlot?.jobId === jobId ? initialSlot : slots.find(s => s.jobId === jobId && s.status !== 'cancelled');
    const forecast = forecasts.find(f => f.jobId === jobId);
    const job = jobs.find(j => j.id === jobId);

    setMachineId(
      slot?.machineId ??
        forecast?.assignedMachineId ??
        machines.find(m => m.status === 'active')?.machineId ??
        machines[0]?.machineId ??
        0
    );

    const startIso = slot?.scheduledStart ?? forecast?.estimatedStartAt ?? new Date().toISOString();
    setScheduledStartLocal(toDatetimeLocalUtc(startIso));
    setScheduledEndLocal(slot?.scheduledEnd ? toDatetimeLocalUtc(slot.scheduledEnd) : '');
    setDueDate(
      String(slot?.dueDate ?? forecast?.dueDate ?? job?.dueDate ?? '').slice(0, 10)
    );
    setPriorityLevel(
      (slot?.priorityLevel ?? forecast?.priorityLevel ?? job?.priorityLevel ?? 'normal') as PriorityLevel
    );
    setSetupMinutes(
      String(slot?.setupMinutes ?? forecast?.setupMinutes ?? job?.setupMinutes ?? 15)
    );
    setIsLocked(Boolean(slot?.isLocked ?? forecast?.isLocked ?? job?.scheduleLocked));
    setNotes(slot?.notes ?? '');
  }, [open, jobId, initialSlot, slots, forecasts, jobs, machines]);

  const selectedMachine = useMemo(
    () => machines.find(m => m.machineId === machineId) || null,
    [machines, machineId]
  );

  const duplexMismatch = useMemo(() => {
    if (!selectedForecast || !selectedMachine) return false;
    return String(selectedForecast.printSide || '').toLowerCase() === 'duplex' && !selectedMachine.supportsDuplex;
  }, [selectedForecast, selectedMachine]);

  const handleSaveSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobId || !machineId) {
      setErrMsg('Select both a job and a target machine.');
      return;
    }
    setBusy(true);
    setErrMsg(null);
    try {
      const startIso = fromDatetimeLocalUtc(scheduledStartLocal);
      const endIso = scheduledEndLocal.trim() ? fromDatetimeLocalUtc(scheduledEndLocal) : null;
      await commercialApi.scheduleProductionJob({
        jobId,
        machineId,
        scheduledStart: startIso,
        scheduledEnd: endIso,
        setupMinutes: Math.max(0, Number(setupMinutes) || 0),
        dueDate: dueDate.trim() ? dueDate.trim() : null,
        priorityLevel,
        isLocked,
        notes: notes.trim() || null,
        allowConflicts,
      });
      await onSaved();
      onClose();
    } catch (err: any) {
      setErrMsg(err?.message || 'Unable to schedule job');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMetadataOnly = async () => {
    if (!jobId) return;
    setBusy(true);
    setErrMsg(null);
    try {
      await commercialApi.updateJobPlanningMetadata(jobId, {
        dueDate: dueDate.trim() ? dueDate.trim() : null,
        priorityLevel,
        setupMinutes: Math.max(0, Number(setupMinutes) || 0),
        scheduleLocked: isLocked,
      });
      await onSaved();
      onClose();
    } catch (err: any) {
      setErrMsg(err?.message || 'Failed to save planning metadata');
    } finally {
      setBusy(false);
    }
  };

  const handleUnschedule = async () => {
    if (!existingSlot) return;
    setBusy(true);
    setErrMsg(null);
    try {
      await commercialApi.deleteProductionScheduleSlot(existingSlot.id);
      await onSaved();
      onClose();
    } catch (err: any) {
      setErrMsg(err?.message || 'Failed to remove schedule slot');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} titleId="schedule-job-modal-title" size="xl">
      <ModalHeader
        titleId="schedule-job-modal-title"
        title="Schedule Production Job"
        subtitle="Assign press window, due date, priority, and lock status using finite-capacity shift math."
        icon={<CalendarClock className="h-5 w-5" />}
        tone="brand"
        onClose={onClose}
      />

      <ModalBody>
        <form id="schedule-job-form" onSubmit={handleSaveSlot} className="space-y-4">
          {errMsg && (
            <InlineAlert tone="error" onDismiss={() => setErrMsg(null)}>
              {errMsg}
            </InlineAlert>
          )}

          {duplexMismatch && (
            <InlineAlert tone="warning">
              Selected job prints duplex, but {selectedMachine?.name} does not support duplex printing. Enable override below or choose a duplex-capable press.
            </InlineAlert>
          )}

          {jobConflicts.length > 0 && (
            <InlineAlert tone="warning">
              <div className="space-y-1">
                <div className="font-semibold">Current scheduling conflicts for this job:</div>
                {jobConflicts.map(c => (
                  <div key={c.id} className="text-xs">
                    • {c.message}
                  </div>
                ))}
              </div>
            </InlineAlert>
          )}

          <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-2">
            <FormField label="Production Job" required>
              <Select
                value={String(jobId)}
                onChange={e => setJobId(Number(e.target.value))}
                disabled={busy}
              >
                {jobs.map(j => (
                  <option key={j.id} value={j.id}>
                    {j.jobNumber} — {j.title || '(untitled)'}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Target Press / Machine" required>
              <Select
                value={String(machineId)}
                onChange={e => setMachineId(Number(e.target.value))}
                disabled={busy}
              >
                {machines.map(m => (
                  <option key={m.machineId} value={m.machineId}>
                    {m.machineCode} · {m.name} ({m.effectiveSpeedPpm} ppm · {m.status})
                  </option>
                ))}
              </Select>
            </FormField>
          </div>

          {selectedForecast && (
            <div className="surface grid grid-cols-2 gap-3 p-3 text-xs min-[600px]:grid-cols-4">
              <div>
                <div className="text-2xs font-bold uppercase tracking-wide text-slate-400">Workload</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  {selectedForecast.impressions.toLocaleString()} imp.
                </div>
              </div>
              <div>
                <div className="text-2xs font-bold uppercase tracking-wide text-slate-400">Est. Total Time</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  {formatMinutesAsHours(selectedForecast.estimatedTotalMinutes)}
                </div>
              </div>
              <div>
                <div className="text-2xs font-bold uppercase tracking-wide text-slate-400">Print Side</div>
                <div className="mt-0.5 font-semibold capitalize text-slate-900 dark:text-white">
                  {selectedForecast.printSide || 'simplex'}
                </div>
              </div>
              <div>
                <div className="text-2xs font-bold uppercase tracking-wide text-slate-400">Projected ETA</div>
                <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-800 dark:text-slate-200">
                  {formatUtcDateTime(selectedForecast.estimatedCompletionAt)}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-2">
            <FormField label="Scheduled Start (UTC)" hint="Finite shift allocation advances automatically across working shifts.">
              <Input
                type="datetime-local"
                mono
                value={scheduledStartLocal}
                onChange={e => setScheduledStartLocal(e.target.value)}
                disabled={busy}
              />
            </FormField>

            <FormField
              label="Manual End Override (Optional UTC)"
              hint="Leave blank to calculate finish timestamp automatically from press speed & shifts."
            >
              <Input
                type="datetime-local"
                mono
                value={scheduledEndLocal}
                onChange={e => setScheduledEndLocal(e.target.value)}
                disabled={busy}
              />
            </FormField>
          </div>

          <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-3">
            <FormField label="Due Date">
              <Input
                type="date"
                mono
                value={dueDate}
                onChange={e => setDueDate(e.target.value)}
                disabled={busy}
              />
            </FormField>

            <FormField label="Priority Level">
              <Select
                value={priorityLevel}
                onChange={e => setPriorityLevel(e.target.value as PriorityLevel)}
                disabled={busy}
              >
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </Select>
            </FormField>

            <FormField label="Setup / Make-Ready (min)">
              <Input
                type="number"
                min={0}
                mono
                value={setupMinutes}
                onChange={e => setSetupMinutes(e.target.value)}
                disabled={busy}
              />
            </FormField>
          </div>

          <FormField label="Planning Notes">
            <Input
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Optional operator handoff or stock requirement…"
              disabled={busy}
            />
          </FormField>

          <div className="flex flex-wrap items-center gap-5 pt-1 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={isLocked}
                onChange={e => setIsLocked(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-brand-600"
              />
              <Lock className="h-3.5 w-3.5 text-slate-500" />
              <span>Lock slot during Auto-Schedule</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={allowConflicts}
                onChange={e => setAllowConflicts(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-amber-600"
              />
              <span>Allow placement even if conflict is detected</span>
            </label>
          </div>
        </form>
      </ModalBody>

      <ModalFooter
        onCancel={onClose}
        form="schedule-job-form"
        submitLabel={existingSlot ? 'Update Schedule Slot' : 'Assign Schedule Slot'}
        busy={busy}
        left={
          <div className="flex flex-wrap items-center gap-2">
            {existingSlot ? (
              <StatusBadge tone="info" showIcon>
                Slot #{existingSlot.id}
              </StatusBadge>
            ) : (
              <ModalStatus>Unscheduled job</ModalStatus>
            )}
            {onOpenProfitability && jobId > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onClose();
                  onOpenProfitability(jobId);
                }}
                icon={<TrendingUp className="h-3.5 w-3.5" />}
              >
                Profitability
              </Button>
            )}
          </div>
        }
        right={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSaveMetadataOnly}
              disabled={busy || !jobId}
            >
              Save Priority/Due Only
            </Button>
            {existingSlot && (
              <Button
                variant="danger"
                size="sm"
                onClick={handleUnschedule}
                disabled={busy}
                icon={<Trash2 className="h-3.5 w-3.5" />}
              >
                Unschedule
              </Button>
            )}
          </div>
        }
      />
    </ModalShell>
  );
};
