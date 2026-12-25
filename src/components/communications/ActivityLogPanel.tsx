import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  MessageSquare,
  PhoneCall,
  Plus,
  RefreshCw,
  Search,
  Settings2,
} from 'lucide-react';
import { commsApi, UnifiedActivityEntry } from '../../services/v2Api';
import { requestJson } from '../../services/http';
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

interface ActivityLogPanelProps {
  customerId?: number;
  title?: string;
}

const SOURCE_FILTERS = [
  { id: 'all', label: 'All sources' },
  { id: 'communication', label: 'Communications' },
  { id: 'manual_activity', label: 'Manual Activities' },
  { id: 'system_event', label: 'System Events' },
  { id: 'ai_recommendation', label: 'AI Recommendations' },
];

const SOURCE_META: Record<
  UnifiedActivityEntry['sourceKind'],
  { label: string; tone: 'info' | 'success' | 'neutral' | 'warning'; icon: React.ElementType }
> = {
  communication: { label: 'Communication', tone: 'info', icon: MessageSquare },
  manual_activity: { label: 'Manual activity', tone: 'success', icon: PhoneCall },
  system_event: { label: 'System event', tone: 'neutral', icon: Settings2 },
  ai_recommendation: { label: 'AI recommendation (not customer statement)', tone: 'warning', icon: Bot },
};

export const ActivityLogPanel: React.FC<ActivityLogPanelProps> = ({
  customerId,
  title = 'Activity Log',
}) => {
  const { customers, triggerShortcutNotice } = useAccounting();
  const [entries, setEntries] = useState<UnifiedActivityEntry[]>([]);
  const [source, setSource] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showLog, setShowLog] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    customerId: customerId ? String(customerId) : '',
    interactionType: 'call',
    summary: '',
    outcome: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await commsApi.activityLog({
        source,
        customerId,
        search: search.trim() || undefined,
      });
      setEntries(res.activities || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load activity log');
    } finally {
      setLoading(false);
    }
  }, [source, customerId, search]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleLogManual = async () => {
    const cid = form.customerId ? Number(form.customerId) : customerId;
    if (!cid || !form.summary.trim()) {
      setError('Customer and summary are required');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await requestJson(`/api/crm/customers/${cid}/interactions`, {
        method: 'POST',
        body: JSON.stringify({
          interactionType: form.interactionType,
          summary: form.summary.trim(),
          outcome: form.outcome.trim() || undefined,
        }),
      });
      triggerShortcutNotice?.('Manual activity logged');
      setShowLog(false);
      setForm({
        customerId: customerId ? String(customerId) : '',
        interactionType: 'call',
        summary: '',
        outcome: '',
      });
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to log manual activity');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel
      title={title}
      description="Chronological record clearly separating actual communications, manual activities, system events, and AI recommendations."
      icon={<Activity className="h-4 w-4 text-brand-600" />}
      actions={
        <div className="flex items-center gap-2">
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
            onClick={() => setShowLog(true)}
            icon={<Plus className="h-3.5 w-3.5" />}
          >
            Log activity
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
            {SOURCE_FILTERS.map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSource(f.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  source === f.id
                    ? 'bg-brand-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search log..."
              className="app-input pl-8 text-xs"
            />
          </div>
        </div>

        {loading && entries.length === 0 ? (
          <LoadingState label="Loading activity log..." rows={5} />
        ) : entries.length === 0 ? (
          <EmptyState
            title="No activities recorded"
            description="Messages, manual calls/meetings, system events, and AI recommendations appear here."
            icon={<Activity className="h-6 w-6" />}
          />
        ) : (
          <ul className="space-y-2">
            {entries.map(item => {
              const meta = SOURCE_META[item.sourceKind];
              const Icon = meta.icon;
              return (
                <li
                  key={item.id}
                  className={`surface flex flex-wrap items-start justify-between gap-3 p-3.5 ${
                    item.isAiGenerated
                      ? 'border-l-4 border-l-amber-400 dark:border-l-amber-500'
                      : ''
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                        {item.channel && <StatusBadge tone="neutral">{item.channel}</StatusBadge>}
                        {item.status && <StatusBadge tone="neutral">{item.status}</StatusBadge>}
                        {item.customerName && !customerId && (
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                            {item.customerName}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-sm font-medium text-slate-900 dark:text-white">
                        {item.title}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                        {item.description}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-3 text-2xs text-slate-400">
                        <span>Origin: {item.originTable}#{item.originId}</span>
                        {item.actor && <span>Actor: {item.actor}</span>}
                        {item.outcome && <span>Outcome: {item.outcome}</span>}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono text-2xs text-slate-400">
                    {new Date(item.timestamp).toLocaleString()}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {showLog && (
        <ModalShell open onClose={() => setShowLog(false)} size="md" titleId="log-manual-activity-title">
          <ModalHeader
            title="Log manual customer activity"
            subtitle="Record calls, meetings, enquiries, commitments, or complaint updates."
            icon={<PhoneCall className="h-4 w-4" />}
            onClose={() => setShowLog(false)}
          />
          <div className="space-y-3 p-5">
            {!customerId && (
              <FormField label="Customer" required>
                <select
                  value={form.customerId}
                  onChange={e => setForm({ ...form, customerId: e.target.value })}
                  className="app-input"
                >
                  <option value="">Select customer...</option>
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.companyName || c.name}
                    </option>
                  ))}
                </select>
              </FormField>
            )}
            <FormField label="Activity type">
              <select
                value={form.interactionType}
                onChange={e => setForm({ ...form, interactionType: e.target.value })}
                className="app-input"
              >
                <option value="call">Customer call</option>
                <option value="meeting">Meeting</option>
                <option value="note">Internal note</option>
                <option value="enquiry">Customer enquiry</option>
                <option value="follow_up_outcome">Follow-up outcome</option>
                <option value="complaint_update">Complaint update</option>
                <option value="sales_discussion">Sales discussion</option>
                <option value="commitment">Customer commitment</option>
                <option value="account_management">Account management</option>
              </select>
            </FormField>
            <FormField label="Summary" required>
              <textarea
                rows={3}
                value={form.summary}
                onChange={e => setForm({ ...form, summary: e.target.value })}
                className="app-input"
              />
            </FormField>
            <FormField label="Outcome (optional)">
              <input
                value={form.outcome}
                onChange={e => setForm({ ...form, outcome: e.target.value })}
                className="app-input"
                placeholder="e.g. Agreed to settle by Friday"
              />
            </FormField>
          </div>
          <ModalFooter
            onCancel={() => setShowLog(false)}
            onSubmit={handleLogManual}
            submitLabel="Save activity"
            busy={saving}
          />
        </ModalShell>
      )}
    </Panel>
  );
};
