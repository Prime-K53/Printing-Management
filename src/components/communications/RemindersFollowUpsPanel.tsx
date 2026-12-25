import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  CheckCircle2,
  Clock,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { commsApi, CommunicationReminder } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import {
  Button,
  EmptyState,
  FormField,
  InlineAlert,
  LoadingState,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Panel,
  StatusBadge,
} from '../common/ui';

interface RemindersFollowUpsPanelProps {
  customerId?: number;
  title?: string;
}

const CATEGORIES = [
  { id: 'all', label: 'All categories' },
  { id: 'payment_reminder', label: 'Payment reminder' },
  { id: 'overdue_balance', label: 'Overdue balance' },
  { id: 'customer_advance', label: 'Customer advance' },
  { id: 'quote_follow_up', label: 'Quote follow-up' },
  { id: 'sales_order', label: 'Sales order' },
  { id: 'delivery_note', label: 'Delivery note' },
  { id: 'production_job', label: 'Production job' },
  { id: 'complaint', label: 'Complaint' },
  { id: 'follow_up', label: 'Manual follow-up' },
];

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'pending', label: 'Pending' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'snoozed', label: 'Snoozed' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
];

export const RemindersFollowUpsPanel: React.FC<RemindersFollowUpsPanelProps> = ({
  customerId,
  title = 'Reminders & Follow-ups',
}) => {
  const { customers, triggerShortcutNotice } = useAccounting();
  const [reminders, setReminders] = useState<CommunicationReminder[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [generating, setGenerating] = useState(false);

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    customerId: customerId ? String(customerId) : '',
    category: 'follow_up',
    title: '',
    description: '',
    dueDate: new Date().toISOString().slice(0, 10),
    priority: 'normal',
    recurrenceRule: '',
  });

  const [completeTarget, setCompleteTarget] = useState<CommunicationReminder | null>(null);
  const [completeNotes, setCompleteNotes] = useState('');
  const [completeOutcome, setCompleteOutcome] = useState('completed');

  const [sendTarget, setSendTarget] = useState<CommunicationReminder | null>(null);
  const [sendForm, setSendForm] = useState({ channel: 'whatsapp', recipient: '', subject: '', body: '' });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await commsApi.reminders({
        status: statusFilter,
        category: categoryFilter,
        customerId,
      });
      setReminders(res.reminders || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load reminders');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter, customerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    if (!form.title.trim() || !form.dueDate) {
      setError('Title and due date are required');
      return;
    }
    setBusyId(-1);
    setError(null);
    try {
      await commsApi.createReminder({
        customerId: form.customerId ? Number(form.customerId) : customerId ?? null,
        category: form.category,
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        dueDate: form.dueDate,
        priority: form.priority,
        recurrenceRule: form.recurrenceRule || null,
      });
      triggerShortcutNotice?.('Reminder created');
      setShowCreate(false);
      setForm({
        customerId: customerId ? String(customerId) : '',
        category: 'follow_up',
        title: '',
        description: '',
        dueDate: new Date().toISOString().slice(0, 10),
        priority: 'normal',
        recurrenceRule: '',
      });
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to create reminder');
    } finally {
      setBusyId(null);
    }
  };

  const handleAutoGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await commsApi.autoGenerateReminders();
      triggerShortcutNotice?.(
        `Generated ${res.created} reminder${res.created === 1 ? '' : 's'} (${res.skipped} already tracked)`
      );
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to auto-generate reminders');
    } finally {
      setGenerating(false);
    }
  };

  const handleSnooze = async (rem: CommunicationReminder, days = 3) => {
    setBusyId(rem.id);
    try {
      const next = new Date();
      next.setDate(next.getDate() + days);
      const nextDate = next.toISOString().slice(0, 10);
      await commsApi.updateReminder(rem.id, { status: 'snoozed', snoozedUntil: nextDate, dueDate: nextDate });
      triggerShortcutNotice?.(`Snoozed until ${nextDate}`);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to snooze reminder');
    } finally {
      setBusyId(null);
    }
  };

  const handleComplete = async () => {
    if (!completeTarget) return;
    setBusyId(completeTarget.id);
    try {
      await commsApi.updateReminder(completeTarget.id, {
        status: 'completed',
        completionNotes: completeNotes.trim() || undefined,
        resolutionOutcome: completeOutcome,
      });
      triggerShortcutNotice?.('Reminder completed (linked communications preserved)');
      setCompleteTarget(null);
      setCompleteNotes('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to complete reminder');
    } finally {
      setBusyId(null);
    }
  };

  const openInitiateSend = async (rem: CommunicationReminder) => {
    setSendTarget(rem);
    let recipient = '';
    let channel: 'whatsapp' | 'sms' | 'email' = 'whatsapp';
    if (rem.customerId) {
      try {
        const info = await commsApi.customerRecipients(rem.customerId, 'operational', rem.category);
        const preferred = (info.preferredChannel || 'whatsapp') as 'whatsapp' | 'sms' | 'email';
        channel = ['whatsapp', 'sms', 'email'].includes(preferred) ? preferred : 'whatsapp';
        const contact = info.contacts.find(c => c.isPrimary) || info.contacts[0];
        recipient = channel === 'email' ? contact?.email || '' : contact?.phone || '';
      } catch {
        // leave empty for manual entry
      }
    }
    setSendForm({
      channel,
      recipient,
      subject: rem.title,
      body: `Hello${rem.customerName ? ` ${rem.customerName}` : ''}, following up regarding: ${rem.title}.${rem.relatedEntityRef ? ` Reference: ${rem.relatedEntityRef}.` : ''}`,
    });
  };

  const handleInitiateSend = async () => {
    if (!sendTarget || !sendForm.recipient.trim() || !sendForm.body.trim()) {
      setError('Recipient and message body are required');
      return;
    }
    setBusyId(sendTarget.id);
    try {
      await commsApi.initiateReminderCommunication(sendTarget.id, sendForm);
      triggerShortcutNotice?.('Follow-up communication recorded in the Communication Engine');
      setSendTarget(null);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to queue communication');
    } finally {
      setBusyId(null);
    }
  };

  const priorityTone = (p: string) =>
    p === 'urgent' || p === 'high' ? 'danger' : p === 'normal' ? 'info' : 'neutral';

  const statusTone = (s: string, overdue: boolean) =>
    overdue && (s === 'pending' || s === 'in_progress')
      ? 'danger'
      : s === 'completed'
      ? 'success'
      : s === 'snoozed'
      ? 'warning'
      : s === 'cancelled'
      ? 'neutral'
      : 'info';

  return (
    <Panel
      title={title}
      description="Action items separate from message records. Completing a reminder never deletes or alters linked communications."
      icon={<Bell className="h-4 w-4 text-amber-600" />}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleAutoGenerate}
            disabled={generating}
            icon={<Sparkles className="h-3.5 w-3.5" />}
          >
            {generating ? 'Scanning…' : 'Auto-generate'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={load}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setShowCreate(true)}
            icon={<Plus className="h-3.5 w-3.5" />}
          >
            New reminder
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <InlineAlert tone="error" onDismiss={() => setError(null)}>
            {error}
          </InlineAlert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {STATUS_FILTERS.map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  statusFilter === f.id
                    ? 'bg-brand-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <select
            value={categoryFilter}
            onChange={e => setCategoryFilter(e.target.value)}
            className="app-input w-auto text-xs"
            aria-label="Filter by category"
          >
            {CATEGORIES.map(c => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        {loading && reminders.length === 0 ? (
          <LoadingState label="Loading reminders..." rows={4} />
        ) : reminders.length === 0 ? (
          <EmptyState
            title="No reminders found"
            description="Create a follow-up manually or scan overdue invoices and expiring quotes."
            icon={<CalendarClock className="h-6 w-6" />}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Action / Reference</th>
                  {!customerId && <th>Customer</th>}
                  <th>Category</th>
                  <th>Due</th>
                  <th>Priority</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {reminders.map(rem => (
                  <tr key={rem.id}>
                    <td>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">
                        {rem.title}
                      </div>
                      {rem.description && (
                        <div className="mt-0.5 text-2xs text-slate-500">{rem.description}</div>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-2xs text-slate-400">
                        {rem.relatedEntityRef && (
                          <span className="font-mono">{rem.relatedEntityRef}</span>
                        )}
                        {rem.assignedToUsername && (
                          <span className="inline-flex items-center gap-1">
                            <UserCheck className="h-3 w-3" /> {rem.assignedToUsername}
                          </span>
                        )}
                        {rem.communicationMessageId && (
                          <span className="text-brand-600 dark:text-brand-400">
                            Msg #{rem.communicationMessageId}
                          </span>
                        )}
                        {rem.autoGenerated && <span>Auto-generated</span>}
                      </div>
                    </td>
                    {!customerId && (
                      <td className="text-xs text-slate-700 dark:text-slate-300">
                        {rem.customerName || '—'}
                      </td>
                    )}
                    <td>
                      <StatusBadge tone="neutral">{rem.category.replace(/_/g, ' ')}</StatusBadge>
                    </td>
                    <td className="whitespace-nowrap font-mono text-xs">
                      <span className={rem.isOverdue ? 'font-semibold text-rose-600 dark:text-rose-400' : ''}>
                        {String(rem.dueDate).slice(0, 10)}
                      </span>
                      {rem.isOverdue && (
                        <div className="inline-flex items-center gap-1 text-2xs text-rose-600 dark:text-rose-400">
                          <AlertTriangle className="h-3 w-3" /> Overdue
                        </div>
                      )}
                    </td>
                    <td>
                      <StatusBadge tone={priorityTone(rem.priority)}>{rem.priority}</StatusBadge>
                    </td>
                    <td>
                      <StatusBadge tone={statusTone(rem.status, rem.isOverdue)}>
                        {rem.status.replace(/_/g, ' ')}
                      </StatusBadge>
                      {rem.resolutionOutcome && (
                        <div className="mt-0.5 text-2xs text-slate-500">
                          Outcome: {rem.resolutionOutcome}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {rem.status !== 'completed' && rem.status !== 'cancelled' ? (
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openInitiateSend(rem)}
                            className="btn btn-secondary px-2 py-1 text-2xs"
                          >
                            <Send className="h-3 w-3" /> Message
                          </button>
                          <button
                            type="button"
                            disabled={busyId === rem.id}
                            onClick={() => void handleSnooze(rem, 3)}
                            className="btn btn-secondary px-2 py-1 text-2xs"
                          >
                            <Clock className="h-3 w-3" /> +3d
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCompleteTarget(rem);
                              setCompleteNotes('');
                              setCompleteOutcome('completed');
                            }}
                            className="btn btn-primary px-2 py-1 text-2xs"
                          >
                            <CheckCircle2 className="h-3 w-3" /> Complete
                          </button>
                        </div>
                      ) : (
                        <span className="text-2xs text-slate-400">
                          {rem.completedAt ? new Date(rem.completedAt).toLocaleDateString() : 'Closed'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate && (
        <ModalShell open onClose={() => setShowCreate(false)} size="md" titleId="new-reminder-title">
          <ModalHeader
            title="Create reminder / follow-up"
            subtitle="Track an action separately from sent messages."
            icon={<Bell className="h-4 w-4" />}
            onClose={() => setShowCreate(false)}
          />
          <div className="space-y-3 overflow-y-auto p-5">
            <FormField label="Title" required>
              <input
                value={form.title}
                onChange={e => setForm({ ...form, title: e.target.value })}
                className="app-input"
                placeholder="e.g. Call bursar about overdue invoice"
              />
            </FormField>
            {!customerId && (
              <FormField label="Customer">
                <select
                  value={form.customerId}
                  onChange={e => setForm({ ...form, customerId: e.target.value })}
                  className="app-input"
                >
                  <option value="">— No customer —</option>
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.companyName || c.name}
                    </option>
                  ))}
                </select>
              </FormField>
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <FormField label="Category">
                <select
                  value={form.category}
                  onChange={e => setForm({ ...form, category: e.target.value })}
                  className="app-input"
                >
                  {CATEGORIES.filter(c => c.id !== 'all').map(c => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Due date" required>
                <input
                  type="date"
                  value={form.dueDate}
                  onChange={e => setForm({ ...form, dueDate: e.target.value })}
                  className="app-input"
                />
              </FormField>
              <FormField label="Priority">
                <select
                  value={form.priority}
                  onChange={e => setForm({ ...form, priority: e.target.value })}
                  className="app-input"
                >
                  <option value="low">Low</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </FormField>
            </div>
            <FormField label="Description">
              <textarea
                rows={3}
                value={form.description}
                onChange={e => setForm({ ...form, description: e.target.value })}
                className="app-input"
              />
            </FormField>
          </div>
          <ModalFooter
            onCancel={() => setShowCreate(false)}
            onSubmit={handleCreate}
            submitLabel="Create reminder"
            busy={busyId === -1}
          />
        </ModalShell>
      )}

      {completeTarget && (
        <ModalShell open onClose={() => setCompleteTarget(null)} size="sm" titleId="complete-reminder-title">
          <ModalHeader
            title="Complete reminder"
            subtitle={completeTarget.title}
            icon={<CheckCircle2 className="h-4 w-4" />}
            onClose={() => setCompleteTarget(null)}
          />
          <div className="space-y-3 p-5">
            <FormField label="Resolution outcome">
              <select
                value={completeOutcome}
                onChange={e => setCompleteOutcome(e.target.value)}
                className="app-input"
              >
                <option value="completed">Completed</option>
                <option value="payment_promised">Payment promised</option>
                <option value="paid">Paid</option>
                <option value="quote_accepted">Quote accepted</option>
                <option value="resolved">Issue resolved</option>
                <option value="no_response">No response</option>
              </select>
            </FormField>
            <FormField label="Completion notes">
              <textarea
                rows={3}
                value={completeNotes}
                onChange={e => setCompleteNotes(e.target.value)}
                className="app-input"
                placeholder="Summarize the outcome..."
              />
            </FormField>
            <p className="text-2xs text-slate-500">
              Any linked communications remain unchanged in the Communication Engine.
            </p>
          </div>
          <ModalFooter
            onCancel={() => setCompleteTarget(null)}
            onSubmit={handleComplete}
            submitLabel="Mark completed"
            busy={busyId === completeTarget.id}
          />
        </ModalShell>
      )}

      {sendTarget && (
        <ModalShell open onClose={() => setSendTarget(null)} size="md" titleId="send-from-reminder-title">
          <ModalHeader
            title="Initiate follow-up message"
            subtitle="Recorded canonically in the Communication Engine and linked to this reminder."
            icon={<Send className="h-4 w-4" />}
            onClose={() => setSendTarget(null)}
          />
          <div className="space-y-3 p-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Channel">
                <select
                  value={sendForm.channel}
                  onChange={e => setSendForm({ ...sendForm, channel: e.target.value })}
                  className="app-input"
                >
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                  <option value="email">Email</option>
                </select>
              </FormField>
              <FormField label="Recipient" required>
                <input
                  value={sendForm.recipient}
                  onChange={e => setSendForm({ ...sendForm, recipient: e.target.value })}
                  className="app-input"
                  placeholder="Phone or email"
                />
              </FormField>
            </div>
            {sendForm.channel === 'email' && (
              <FormField label="Subject">
                <input
                  value={sendForm.subject}
                  onChange={e => setSendForm({ ...sendForm, subject: e.target.value })}
                  className="app-input"
                />
              </FormField>
            )}
            <FormField label="Message" required>
              <textarea
                rows={4}
                value={sendForm.body}
                onChange={e => setSendForm({ ...sendForm, body: e.target.value })}
                className="app-input"
              />
            </FormField>
          </div>
          <ModalFooter
            onCancel={() => setSendTarget(null)}
            onSubmit={handleInitiateSend}
            submitLabel="Queue message"
            busy={busyId === sendTarget.id}
          />
        </ModalShell>
      )}
    </Panel>
  );
};
