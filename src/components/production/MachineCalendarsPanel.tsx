import React, { useEffect, useState } from 'react';
import { CalendarDays, Plus, Save, Trash2, Wrench } from 'lucide-react';
import {
  Button,
  DataTableShell,
  EmptyState,
  FormField,
  InlineAlert,
  Input,
  MobileRecordCard,
  Panel,
  Select,
  StatusBadge,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { commercialApi } from '../../services/commercialApi';
import {
  DAY_NAMES,
  formatUtcDateTime,
  fromDatetimeLocalUtc,
  minuteToTimeStr,
  timeStrToMinute,
  type CalendarExceptionRecord,
  type ProductionPlanningOverview,
  type ShiftDayConfig,
} from './planningTypes';

interface MachineCalendarsPanelProps {
  overview: ProductionPlanningOverview;
  onRefresh: () => Promise<void> | void;
}

export const MachineCalendarsPanel: React.FC<MachineCalendarsPanelProps> = ({
  overview,
  onRefresh,
}) => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200; // card breakpoint matches invoice lists
  const [selectedMachineId, setSelectedMachineId] = useState<number>(
    overview.machines[0]?.machineId ?? 0
  );
  const [draftShifts, setDraftShifts] = useState<ShiftDayConfig[]>([]);
  const [savingShifts, setSavingShifts] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // Exception form state
  const [exScopeMachineId, setExScopeMachineId] = useState<string>('all');
  const [exType, setExType] = useState<CalendarExceptionRecord['exceptionType']>('maintenance');
  const [exTitle, setExTitle] = useState('');
  const [exStartLocal, setExStartLocal] = useState('');
  const [exEndLocal, setExEndLocal] = useState('');
  const [exNotes, setExNotes] = useState('');
  const [savingException, setSavingException] = useState(false);

  // Downtime log form state
  const [dtMachineId, setDtMachineId] = useState<number>(overview.machines[0]?.machineId ?? 0);
  const [dtReasonCode, setDtReasonCode] = useState<string>('maintenance');
  const [dtReason, setDtReason] = useState<string>('Planned press maintenance');
  const [dtStartLocal, setDtStartLocal] = useState<string>('');
  const [dtEndLocal, setDtEndLocal] = useState<string>('');
  const [savingDowntime, setSavingDowntime] = useState(false);

  useEffect(() => {
    if (overview.machines.length > 0 && !overview.machines.some(m => m.machineId === selectedMachineId)) {
      setSelectedMachineId(overview.machines[0].machineId);
    }
    if (overview.machines.length > 0 && !overview.machines.some(m => m.machineId === dtMachineId)) {
      setDtMachineId(overview.machines[0].machineId);
    }
  }, [overview.machines, selectedMachineId, dtMachineId]);

  useEffect(() => {
    if (!selectedMachineId) {
      setDraftShifts([]);
      return;
    }
    const base = overview.shiftCalendars[selectedMachineId] || [];
    setDraftShifts(base.map(s => ({ ...s })));
  }, [selectedMachineId, overview.shiftCalendars]);

  const selectedMachine = overview.machines.find(m => m.machineId === selectedMachineId) || null;

  const updateShiftRow = (dayOfWeek: number, patch: Partial<ShiftDayConfig>) => {
    setDraftShifts(prev =>
      prev.map(row => (row.dayOfWeek === dayOfWeek ? { ...row, ...patch } : row))
    );
  };

  const handleSaveShifts = async () => {
    if (!selectedMachineId || draftShifts.length === 0) return;
    setSavingShifts(true);
    setFeedback(null);
    try {
      await commercialApi.upsertMachineShifts(
        selectedMachineId,
        draftShifts.map(s => ({
          dayOfWeek: s.dayOfWeek,
          shiftName: s.shiftName,
          isWorkingDay: s.isWorkingDay,
          startMinute: s.startMinute,
          endMinute: s.endMinute,
          efficiencyPct: s.efficiencyPct,
        }))
      );
      setFeedback({
        tone: 'success',
        text: `Saved 7-day shift calendar for ${selectedMachine?.name || `Machine #${selectedMachineId}`}.`,
      });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ tone: 'error', text: err?.message || 'Failed to save shift calendar' });
    } finally {
      setSavingShifts(false);
    }
  };

  const handleAddException = async (e: React.FormEvent) => {
    e.preventDefault();
    const startIso = fromDatetimeLocalUtc(exStartLocal);
    const endIso = fromDatetimeLocalUtc(exEndLocal);
    if (!exTitle.trim() || !startIso || !endIso) {
      setFeedback({ tone: 'error', text: 'Title, start time, and end time are required.' });
      return;
    }
    setSavingException(true);
    setFeedback(null);
    try {
      const targetMachineId = exScopeMachineId === 'all' ? null : Number(exScopeMachineId);
      await commercialApi.addMachineCalendarException(targetMachineId, {
        exceptionType: exType,
        title: exTitle.trim(),
        startAt: startIso,
        endAt: endIso,
        notes: exNotes.trim() || null,
      });
      setExTitle('');
      setExNotes('');
      setFeedback({ tone: 'success', text: 'Added calendar exception.' });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ tone: 'error', text: err?.message || 'Failed to add calendar exception' });
    } finally {
      setSavingException(false);
    }
  };

  const handleDeleteException = async (id: number) => {
    setFeedback(null);
    try {
      await commercialApi.deleteMachineCalendarException(id);
      await onRefresh();
    } catch (err: any) {
      setFeedback({ tone: 'error', text: err?.message || 'Failed to remove exception' });
    }
  };

  const handleLogDowntime = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dtMachineId) return;
    const startIso = fromDatetimeLocalUtc(dtStartLocal) || new Date().toISOString();
    const endIso = dtEndLocal ? fromDatetimeLocalUtc(dtEndLocal) : undefined;
    setSavingDowntime(true);
    setFeedback(null);
    try {
      await commercialApi.logMachineDowntime(dtMachineId, {
        reasonCode: dtReasonCode,
        reason: dtReason.trim() || 'Maintenance',
        startedAt: startIso,
        endedAt: endIso ?? null,
      });
      setFeedback({ tone: 'success', text: 'Logged machine downtime event.' });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ tone: 'error', text: err?.message || 'Failed to log downtime' });
    } finally {
      setSavingDowntime(false);
    }
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <InlineAlert tone={feedback.tone} onDismiss={() => setFeedback(null)}>
          {feedback.text}
        </InlineAlert>
      )}

      {/* 7-Day Working Shift Calendar */}
      <Panel
        title="Machine Working Shift Calendar"
        description="Configure weekly operating hours and press efficiency multipliers used by the finite-capacity scheduler."
        icon={<CalendarDays className="h-4 w-4" />}
        actions={
          <div className="flex flex-wrap items-center gap-2 w-full min-[600px]:w-auto">
            <div className="w-full min-[600px]:w-56">
              <Select
                aria-label="Select press for shift configuration"
                value={String(selectedMachineId)}
                onChange={e => setSelectedMachineId(Number(e.target.value))}
              >
                {overview.machines.map(m => (
                  <option key={m.machineId} value={String(m.machineId)}>
                    {m.machineCode} · {m.name}
                  </option>
                ))}
              </Select>
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveShifts}
              loading={savingShifts}
              loadingLabel="Saving…"
              icon={<Save className="h-3.5 w-3.5" />}
              disabled={!selectedMachineId}
              className="whitespace-nowrap shrink-0"
            >
              Save Shift Calendar
            </Button>
          </div>
        }
        bodyClassName="p-0"
      >
        {selectedMachine?.usingDefaultShifts && (
          <div className="border-b border-slate-200 bg-slate-50/70 px-4 py-2 text-2xs text-slate-600 dark:border-white/[0.06] dark:bg-white/[0.02] dark:text-slate-300">
            Currently using shop default Mon–Fri 08:00–16:00 UTC schedule. Edit below and save to persist custom shifts for this machine.
          </div>
        )}

        {draftShifts.length === 0 ? (
          <EmptyState title="No machine selected" description="Select a press to edit its weekly shift calendar." />
        ) : isMobileLayout ? (
          <div className="divide-y divide-slate-200 dark:divide-white/[0.06]">
            {draftShifts.map(row => {
              const rawHours = row.isWorkingDay
                ? Math.max(0, (row.endMinute - row.startMinute) / 60)
                : 0;
              const effHours = rawHours * (Math.max(1, row.efficiencyPct) / 100);
              return (
                <div key={row.dayOfWeek} className="p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 font-semibold text-sm text-slate-900 dark:text-white cursor-pointer">
                      <input
                        type="checkbox"
                        aria-label={`${DAY_NAMES[row.dayOfWeek]} working day`}
                        checked={row.isWorkingDay}
                        onChange={e => updateShiftRow(row.dayOfWeek, { isWorkingDay: e.target.checked })}
                        className="h-4 w-4 rounded border-slate-300 text-brand-600"
                      />
                      <span>{DAY_NAMES[row.dayOfWeek]}</span>
                    </label>
                    <span className="font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                      {row.isWorkingDay ? `${effHours.toFixed(1)}h` : 'Off'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="col-span-2">
                      <Input
                        value={row.shiftName}
                        onChange={e => updateShiftRow(row.dayOfWeek, { shiftName: e.target.value })}
                        disabled={!row.isWorkingDay}
                        placeholder="Shift name"
                      />
                    </div>
                    <FormField label="Start (UTC)">
                      <Input
                        type="time"
                        mono
                        value={minuteToTimeStr(row.startMinute)}
                        onChange={e =>
                          updateShiftRow(row.dayOfWeek, {
                            startMinute: timeStrToMinute(e.target.value, row.startMinute),
                          })
                        }
                        disabled={!row.isWorkingDay}
                      />
                    </FormField>
                    <FormField label="End (UTC)">
                      <Input
                        type="time"
                        mono
                        value={minuteToTimeStr(row.endMinute)}
                        onChange={e =>
                          updateShiftRow(row.dayOfWeek, {
                            endMinute: timeStrToMinute(e.target.value, row.endMinute),
                          })
                        }
                        disabled={!row.isWorkingDay}
                      />
                    </FormField>
                    <FormField label="Efficiency %" className="col-span-2">
                      <Input
                        type="number"
                        min={10}
                        max={150}
                        mono
                        value={String(row.efficiencyPct)}
                        onChange={e =>
                          updateShiftRow(row.dayOfWeek, {
                            efficiencyPct: Math.max(10, Math.min(150, Number(e.target.value) || 100)),
                          })
                        }
                        disabled={!row.isWorkingDay}
                      />
                    </FormField>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <DataTableShell>
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-400">
                  <th className="px-4 py-2.5">Day</th>
                  <th className="px-4 py-2.5">Working</th>
                  <th className="px-4 py-2.5">Shift Name</th>
                  <th className="px-4 py-2.5">Start (UTC)</th>
                  <th className="px-4 py-2.5">End (UTC)</th>
                  <th className="px-4 py-2.5 text-right">Efficiency %</th>
                  <th className="px-4 py-2.5 text-right">Effective Hrs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                {draftShifts.map(row => {
                  const rawHours = row.isWorkingDay
                    ? Math.max(0, (row.endMinute - row.startMinute) / 60)
                    : 0;
                  const effHours = rawHours * (Math.max(1, row.efficiencyPct) / 100);
                  return (
                    <tr key={row.dayOfWeek} className="hover:bg-slate-50/60 dark:hover:bg-white/[0.015]">
                      <td className="px-4 py-2 font-semibold text-slate-900 dark:text-white">
                        {DAY_NAMES[row.dayOfWeek]}
                      </td>
                      <td className="px-4 py-2">
                        <input
                          type="checkbox"
                          aria-label={`${DAY_NAMES[row.dayOfWeek]} working day`}
                          checked={row.isWorkingDay}
                          onChange={e => updateShiftRow(row.dayOfWeek, { isWorkingDay: e.target.checked })}
                          className="h-4 w-4 rounded border-slate-300 text-brand-600"
                        />
                      </td>
                      <td className="px-4 py-2">
                        <Input
                          value={row.shiftName}
                          onChange={e => updateShiftRow(row.dayOfWeek, { shiftName: e.target.value })}
                          disabled={!row.isWorkingDay}
                          className="max-w-[160px]"
                        />
                      </td>
                      <td className="px-4 py-2">
                        <Input
                          type="time"
                          mono
                          value={minuteToTimeStr(row.startMinute)}
                          onChange={e =>
                            updateShiftRow(row.dayOfWeek, {
                              startMinute: timeStrToMinute(e.target.value, row.startMinute),
                            })
                          }
                          disabled={!row.isWorkingDay}
                          className="w-28"
                        />
                      </td>
                      <td className="px-4 py-2">
                        <Input
                          type="time"
                          mono
                          value={minuteToTimeStr(row.endMinute)}
                          onChange={e =>
                            updateShiftRow(row.dayOfWeek, {
                              endMinute: timeStrToMinute(e.target.value, row.endMinute),
                            })
                          }
                          disabled={!row.isWorkingDay}
                          className="w-28"
                        />
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Input
                          type="number"
                          min={10}
                          max={150}
                          mono
                          value={String(row.efficiencyPct)}
                          onChange={e =>
                            updateShiftRow(row.dayOfWeek, {
                              efficiencyPct: Math.max(10, Math.min(150, Number(e.target.value) || 100)),
                            })
                          }
                          disabled={!row.isWorkingDay}
                          className="ml-auto w-20 text-right"
                        />
                      </td>
                      <td className="px-4 py-2 text-right font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                        {row.isWorkingDay ? `${effHours.toFixed(1)}h` : 'Off'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableShell>
        )}
      </Panel>

      {/* Calendar Exceptions (Maintenance / Holidays / Overtime) */}
      <Panel
        title="Calendar Exceptions (Maintenance, Holidays & Overtime)"
        description="Block capacity for planned maintenance or shop holidays, or add extra overtime windows."
      >
        <form onSubmit={handleAddException} className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[900px]:grid-cols-3 min-[1200px]:grid-cols-6">
          <FormField label="Scope">
            <Select value={exScopeMachineId} onChange={e => setExScopeMachineId(e.target.value)}>
              <option value="all">All Machines (Shop-wide)</option>
              {overview.machines.map(m => (
                <option key={m.machineId} value={String(m.machineId)}>
                  {m.machineCode} · {m.name}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField label="Type">
            <Select
              value={exType}
              onChange={e => setExType(e.target.value as CalendarExceptionRecord['exceptionType'])}
            >
              <option value="maintenance">Maintenance</option>
              <option value="holiday">Holiday</option>
              <option value="blackout">Blackout</option>
              <option value="overtime_shift">Overtime Shift (+Capacity)</option>
            </Select>
          </FormField>

          <FormField label="Title" required>
            <Input
              value={exTitle}
              onChange={e => setExTitle(e.target.value)}
              placeholder="e.g. Drum replacement"
            />
          </FormField>

          <FormField label="Start (UTC)" required>
            <Input
              type="datetime-local"
              mono
              value={exStartLocal}
              onChange={e => setExStartLocal(e.target.value)}
            />
          </FormField>

          <FormField label="End (UTC)" required>
            <Input
              type="datetime-local"
              mono
              value={exEndLocal}
              onChange={e => setExEndLocal(e.target.value)}
            />
          </FormField>

          <div className="flex items-end">
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              loading={savingException}
              icon={<Plus className="h-3.5 w-3.5" />}
              className="w-full whitespace-nowrap"
            >
              Add Exception
            </Button>
          </div>
        </form>

        <div className="mt-4">
          {overview.exceptions.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No calendar exceptions scheduled in this window.
            </div>
          ) : isMobileLayout ? (
            <div className="record-card-list">
              {overview.exceptions.map(ex => (
                <MobileRecordCard
                  key={ex.id}
                  title={ex.title}
                  subtitle={`${ex.machineName ? `${ex.machineCode} · ${ex.machineName}` : 'All Machines'} · ${formatUtcDateTime(ex.startAt)} → ${formatUtcDateTime(ex.endAt)}`}
                  badge={
                    <StatusBadge tone={ex.exceptionType === 'overtime_shift' ? 'success' : 'warning'}>
                      {ex.exceptionType.replace(/_/g, ' ')}
                    </StatusBadge>
                  }
                  actions={
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDeleteException(ex.id)}
                      icon={<Trash2 className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />}
                    >
                      Delete
                    </Button>
                  }
                />
              ))}
            </div>
          ) : (
            <DataTableShell>
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                    <th className="py-2 pr-3">Machine</th>
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">Title</th>
                    <th className="py-2 pr-3">Window (UTC)</th>
                    <th className="py-2 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                  {overview.exceptions.map(ex => (
                    <tr key={ex.id}>
                      <td className="py-2 pr-3 text-slate-700 dark:text-slate-200">
                        {ex.machineName ? `${ex.machineCode} · ${ex.machineName}` : 'All Machines'}
                      </td>
                      <td className="py-2 pr-3">
                        <StatusBadge
                          tone={ex.exceptionType === 'overtime_shift' ? 'success' : 'warning'}
                        >
                          {ex.exceptionType.replace(/_/g, ' ')}
                        </StatusBadge>
                      </td>
                      <td className="py-2 pr-3 font-medium text-slate-900 dark:text-white">{ex.title}</td>
                      <td className="py-2 pr-3 font-mono text-2xs tabular-nums text-slate-600 dark:text-slate-300">
                        {formatUtcDateTime(ex.startAt)} → {formatUtcDateTime(ex.endAt)}
                      </td>
                      <td className="py-2 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeleteException(ex.id)}
                          icon={<Trash2 className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />}
                        >
                          Delete
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </div>
      </Panel>

      {/* Machine Downtime Events */}
      <Panel
        title="Unplanned & Logged Machine Downtime"
        description="Downtime records reduce net available press capacity and trigger conflict alerts when active slots overlap."
        icon={<Wrench className="h-4 w-4" />}
      >
        <form onSubmit={handleLogDowntime} className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[900px]:grid-cols-3 min-[1200px]:grid-cols-6">
          <FormField label="Machine" required>
            <Select value={String(dtMachineId)} onChange={e => setDtMachineId(Number(e.target.value))}>
              {overview.machines.map(m => (
                <option key={m.machineId} value={String(m.machineId)}>
                  {m.machineCode} · {m.name}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField label="Reason Code">
            <Select value={dtReasonCode} onChange={e => setDtReasonCode(e.target.value)}>
              <option value="maintenance">Maintenance</option>
              <option value="breakdown">Breakdown</option>
              <option value="calibration">Calibration</option>
              <option value="paper_jam">Paper Jam</option>
              <option value="power_outage">Power Outage</option>
              <option value="other">Other</option>
            </Select>
          </FormField>

          <FormField label="Description" required>
            <Input value={dtReason} onChange={e => setDtReason(e.target.value)} />
          </FormField>

          <FormField label="Start (UTC)">
            <Input
              type="datetime-local"
              mono
              value={dtStartLocal}
              onChange={e => setDtStartLocal(e.target.value)}
            />
          </FormField>

          <FormField label="End (UTC)">
            <Input
              type="datetime-local"
              mono
              value={dtEndLocal}
              onChange={e => setDtEndLocal(e.target.value)}
            />
          </FormField>

          <div className="flex items-end">
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              loading={savingDowntime}
              className="w-full whitespace-nowrap"
            >
              Log Downtime
            </Button>
          </div>
        </form>

        <div className="mt-4">
          {overview.downtimeEvents.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No downtime events recorded.
            </div>
          ) : isMobileLayout ? (
            <div className="record-card-list">
              {overview.downtimeEvents.map(dt => (
                <MobileRecordCard
                  key={dt.id}
                  title={dt.reason}
                  subtitle={`${dt.machineCode} · ${dt.machineName}`}
                  badge={<StatusBadge tone="neutral">{dt.reasonCode}</StatusBadge>}
                  amount={dt.downtimeMinutes != null ? `${Math.round(dt.downtimeMinutes)}m` : 'Ongoing'}
                  amountLabel="Duration"
                  fields={[
                    { label: 'Started', value: formatUtcDateTime(dt.startedAt) },
                    { label: 'Ended', value: formatUtcDateTime(dt.endedAt) },
                  ]}
                />
              ))}
            </div>
          ) : (
            <DataTableShell>
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                    <th className="py-2 pr-3">Machine</th>
                    <th className="py-2 pr-3">Code</th>
                    <th className="py-2 pr-3">Reason</th>
                    <th className="py-2 pr-3">Started</th>
                    <th className="py-2 pr-3">Ended</th>
                    <th className="py-2 text-right">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                  {overview.downtimeEvents.map(dt => (
                    <tr key={dt.id}>
                      <td className="py-2 pr-3 font-medium text-slate-900 dark:text-white">
                        {dt.machineCode} · {dt.machineName}
                      </td>
                      <td className="py-2 pr-3">
                        <StatusBadge tone="neutral">{dt.reasonCode}</StatusBadge>
                      </td>
                      <td className="py-2 pr-3 text-slate-700 dark:text-slate-200">{dt.reason}</td>
                      <td className="py-2 pr-3 font-mono text-2xs tabular-nums text-slate-600 dark:text-slate-300">
                        {formatUtcDateTime(dt.startedAt)}
                      </td>
                      <td className="py-2 pr-3 font-mono text-2xs tabular-nums text-slate-600 dark:text-slate-300">
                        {formatUtcDateTime(dt.endedAt)}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {dt.downtimeMinutes != null ? `${Math.round(dt.downtimeMinutes)}m` : 'Ongoing'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </div>
      </Panel>
    </div>
  );
};
