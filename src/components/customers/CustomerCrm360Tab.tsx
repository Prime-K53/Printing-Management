import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  GraduationCap,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import {
  crmApi,
  type CustomerCenter360,
  type CustomerInteraction,
  type SchoolInstitutionalSummary,
} from '../../services/phase2Api';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, LoadingState, StatusBadge } from '../common/ui';

interface Props {
  customerId: number;
  customerType?: string;
  accountRole?: string;
  currency: string;
  canWrite?: boolean;
  onNavigateRoute?: (hashRoute: string) => void;
}

const EVENT_LABEL: Record<string, string> = {
  customer_created: 'Account',
  quote: 'Quotation',
  sales_order: 'Sales Order',
  invoice: 'Invoice',
  credit_memo: 'Credit Memo',
  payment: 'Payment',
  advance: 'Advance',
  delivery: 'Delivery',
  delivery_dispute: 'Dispute',
  whatsapp: 'WhatsApp',
  interaction: 'CRM',
  payment_notification: 'Payment Claim',
};

function sanitizeWaPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, '');
  return digits.length >= 7 ? digits : null;
}

export const CustomerCrm360Tab: React.FC<Props> = ({
  customerId,
  customerType,
  accountRole,
  currency,
  canWrite = false,
  onNavigateRoute,
}) => {
  const [data, setData] = useState<CustomerCenter360 | null>(null);
  const [school, setSchool] = useState<SchoolInstitutionalSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add interaction form
  const [showForm, setShowForm] = useState(false);
  const [ixType, setIxType] = useState<CustomerInteraction['interactionType']>('call');
  const [ixDirection, setIxDirection] = useState<CustomerInteraction['direction']>('outbound');
  const [ixSubject, setIxSubject] = useState('');
  const [ixBody, setIxBody] = useState('');
  const [ixDue, setIxDue] = useState('');
  const [saving, setSaving] = useState(false);

  const isInstitutional =
    customerType === 'school' ||
    customerType === 'institution' ||
    accountRole === 'school_parent' ||
    accountRole === 'department';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [center, schoolData] = await Promise.all([
        crmApi.customerCenter(customerId, 90),
        isInstitutional ? crmApi.schoolSummary(customerId).catch(() => null) : Promise.resolve(null),
      ]);
      setData(center);
      setSchool(schoolData);
    } catch (err: any) {
      setError(err?.message || 'Could not load customer CRM profile.');
    } finally {
      setLoading(false);
    }
  }, [customerId, isInstitutional]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveInteraction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ixSubject.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await crmApi.createInteraction(customerId, {
        interactionType: ixType,
        direction: ixDirection,
        subject: ixSubject.trim(),
        body: ixBody.trim() || null,
        followUpDueAt: ixDue ? new Date(ixDue).toISOString() : null,
        status: ixDue ? 'open' : 'completed',
      });
      setIxSubject('');
      setIxBody('');
      setIxDue('');
      setShowForm(false);
      setNotice('Interaction recorded in customer timeline.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to save interaction.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (ix: CustomerInteraction, next: CustomerInteraction['status']) => {
    setError(null);
    try {
      await crmApi.updateInteraction(customerId, ix.id, { status: next });
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to update follow-up status.');
    }
  };

  if (loading) {
    return (
      <div className="p-6">
        <LoadingState label="Loading customer CRM profile & timeline..." />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="p-4">
        <InlineAlert tone="error">{error}</InlineAlert>
      </div>
    );
  }

  if (!data) return null;

  const { flags } = data;
  const waDigits = sanitizeWaPhone(data.customer.phone);

  return (
    <div className="space-y-5 p-4 text-xs">
      {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}
      {notice && <InlineAlert tone="success" onDismiss={() => setNotice(null)}>{notice}</InlineAlert>}

      {/* Attention Summary & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-700 dark:bg-slate-800/40">
        <div className="flex flex-wrap items-center gap-2">
          {flags.doNotContact && (
            <StatusBadge tone="danger">
              <ShieldAlert className="mr-1 inline h-3 w-3" /> Do Not Contact
            </StatusBadge>
          )}
          {flags.repeatCustomer && <StatusBadge tone="success">Repeat Customer ({flags.completedOrdersCount})</StatusBadge>}
          {flags.inactiveCustomer && (
            <StatusBadge tone="warning">Inactive {flags.daysSinceLastOrder ?? 0}d</StatusBadge>
          )}
          {flags.hasOverdueInvoices && (
            <StatusBadge tone="danger">
              {flags.overdueInvoicesCount} Overdue Invoice(s) • {formatCurrency(Number(flags.overdueAmount), currency)}
            </StatusBadge>
          )}
          {flags.openQuotesCount > 0 && (
            <StatusBadge tone="info">
              {flags.openQuotesCount} Open Quote(s){flags.expiringQuotesCount > 0 ? ` (${flags.expiringQuotesCount} expiring)` : ''}
            </StatusBadge>
          )}
          {flags.openDisputesCount > 0 && (
            <StatusBadge tone="warning">{flags.openDisputesCount} Open Dispute(s)</StatusBadge>
          )}
          {flags.pendingPaymentNotifications > 0 && (
            <StatusBadge tone="warning">
              {flags.pendingPaymentNotifications} Payment Claim(s) Pending
            </StatusBadge>
          )}
          {flags.overdueFollowUpsCount > 0 && (
            <StatusBadge tone="danger">{flags.overdueFollowUpsCount} Overdue Follow-up(s)</StatusBadge>
          )}
          {!flags.needsAttention && !flags.doNotContact && (
            <StatusBadge tone="success">Healthy Relationship</StatusBadge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {waDigits && !flags.doNotContact && (
            <a
              href={`https://wa.me/${waDigits}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              <Phone className="h-3.5 w-3.5" /> WhatsApp
            </a>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
          {canWrite && (
            <Button type="button" variant="primary" size="sm" onClick={() => setShowForm(v => !v)}>
              <Plus className="h-3.5 w-3.5" /> Log Interaction
            </Button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Net Lifetime Revenue</div>
          <div className="mt-1 font-mono text-base font-bold text-[#0f4c4a] tabular-nums dark:text-teal-300">
            {formatCurrency(data.lifetimeRevenue.amount, currency)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">{data.lifetimeRevenue.definition}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Current Exposure</div>
          <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums dark:text-white">
            {formatCurrency(Number(data.customer.exposure || 0), currency)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Credit limit: {formatCurrency(Number(data.customer.creditLimit || 0), currency)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
          <div className="text-[11px] font-semibold text-slate-500 uppercase">Communication Preferences</div>
          <div className="mt-1 font-semibold text-slate-800 dark:text-slate-100">
            {data.communicationPreferences.doNotContact ? 'Opted out (Do Not Contact)' : 'Outbound permitted'}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {data.communicationPreferences.consents.length} consent record(s) logged
          </div>
        </div>
      </div>

      {/* Add Interaction Form */}
      {showForm && canWrite && (
        <form
          onSubmit={handleSaveInteraction}
          className="space-y-3 rounded-xl border border-[#0f4c4a]/25 bg-teal-50/40 p-4 dark:border-teal-800 dark:bg-teal-950/20"
        >
          <div className="flex items-center gap-2 font-bold text-[#0f4c4a] dark:text-teal-300">
            <MessageSquare className="h-4 w-4" /> Record Customer Interaction / Follow-up
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="font-semibold text-slate-700 dark:text-slate-300">Type</span>
              <select
                value={ixType}
                onChange={e => setIxType(e.target.value as CustomerInteraction['interactionType'])}
                className="app-input mt-1"
              >
                <option value="call">Phone Call</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
                <option value="visit">Site Visit</option>
                <option value="meeting">Meeting</option>
                <option value="follow_up">Follow-up Task</option>
                <option value="enquiry">Enquiry</option>
                <option value="complaint">Complaint / Issue</option>
                <option value="note">Internal Note</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700 dark:text-slate-300">Direction</span>
              <select
                value={ixDirection}
                onChange={e => setIxDirection(e.target.value as CustomerInteraction['direction'])}
                className="app-input mt-1"
              >
                <option value="outbound">Outbound</option>
                <option value="inbound">Inbound</option>
                <option value="internal">Internal</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700 dark:text-slate-300">Follow-up Due (optional)</span>
              <input
                type="datetime-local"
                value={ixDue}
                onChange={e => setIxDue(e.target.value)}
                className="app-input mt-1"
              />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold text-slate-700 dark:text-slate-300">Subject *</span>
            <input
              type="text"
              required
              maxLength={200}
              value={ixSubject}
              onChange={e => setIxSubject(e.target.value)}
              placeholder="e.g., Confirmed Term 2 stationery quantities and delivery date"
              className="app-input mt-1"
            />
          </label>
          <label className="block">
            <span className="font-semibold text-slate-700 dark:text-slate-300">Details / Service Notes</span>
            <textarea
              rows={2}
              value={ixBody}
              onChange={e => setIxBody(e.target.value)}
              className="app-input mt-1 h-auto py-2"
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowForm(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? 'Saving...' : 'Save Interaction'}
            </Button>
          </div>
        </form>
      )}

      {/* School / Institutional Summary (read-only over authoritative exam batches & departments) */}
      {school && (school.departmentCount > 0 || school.batches.length > 0) && (
        <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
              <GraduationCap className="h-4 w-4 text-amber-600" />
              Institutional &amp; Examination Batch Summary
            </div>
            <span className="text-[11px] text-slate-500">{school.examBatchSummary.formula}</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-amber-200/70 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900">
              <div className="text-[11px] text-slate-500">Departments</div>
              <div className="font-mono text-sm font-bold">{school.departmentCount}</div>
            </div>
            <div className="rounded-lg border border-amber-200/70 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900">
              <div className="text-[11px] text-slate-500">Total Learners (Batches)</div>
              <div className="font-mono text-sm font-bold">
                {school.examBatchSummary.totalLearners} ({school.examBatchSummary.batchCount} batch)
              </div>
            </div>
            <div className="rounded-lg border border-amber-200/70 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900">
              <div className="text-[11px] text-slate-500">Batch Value (Read-Only)</div>
              <div className="font-mono text-sm font-bold text-[#0f4c4a] dark:text-teal-300">
                {formatCurrency(Number(school.examBatchSummary.totalBatchCharge), currency)}
              </div>
            </div>
          </div>
          {school.departments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {school.departments.map(d => (
                <div
                  key={d.id}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                >
                  <span className="font-semibold">{d.name}</span>{' '}
                  <span className="font-mono text-slate-500">({d.departmentCode})</span> • Bal:{' '}
                  <span className="font-mono font-bold tabular-nums">
                    {formatCurrency(Number(d.balance), currency)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Open Follow-ups & Recent Interactions */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-700">
            <span className="inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
              <CalendarClock className="h-4 w-4 text-[#0f4c4a]" /> Interactions &amp; Follow-ups ({data.interactions.length})
            </span>
          </div>
          <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
            {data.interactions.length === 0 ? (
              <p className="p-6 text-center text-slate-400">No CRM interactions logged yet.</p>
            ) : (
              data.interactions.map(ix => (
                <div key={ix.id} className="space-y-1 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {ix.interactionType}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-white">{ix.subject}</span>
                    </div>
                    <StatusBadge
                      tone={ix.status === 'completed' ? 'success' : ix.status === 'cancelled' ? 'neutral' : 'warning'}
                    >
                      {ix.status}
                    </StatusBadge>
                  </div>
                  {ix.body && <p className="text-[11px] text-slate-600 dark:text-slate-300">{ix.body}</p>}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span>
                      {String(ix.createdAt).slice(0, 16).replace('T', ' ')}
                      {ix.followUpDueAt ? ` • Due ${String(ix.followUpDueAt).slice(0, 10)}` : ''}
                      {ix.assignedToUsername ? ` • @${ix.assignedToUsername}` : ''}
                    </span>
                    {canWrite && ix.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => void handleToggleStatus(ix, 'completed')}
                        className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
                      >
                        <CheckCircle2 className="h-3 w-3" /> Complete
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Chronological Activity Timeline */}
        <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-700">
            <span className="inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
              <Activity className="h-4 w-4 text-[#0f4c4a]" /> Customer Activity Timeline ({data.timeline.length})
            </span>
          </div>
          <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
            {data.timeline.length === 0 ? (
              <p className="p-6 text-center text-slate-400">No historical events recorded.</p>
            ) : (
              data.timeline.map(ev => (
                <div key={ev.id} className="flex items-start justify-between gap-2 p-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          ev.eventType === 'delivery_dispute'
                            ? 'bg-rose-100 text-rose-700'
                            : ev.eventType === 'payment_notification'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {EVENT_LABEL[ev.eventType] || ev.eventType}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                        {ev.reference}
                      </span>
                      {ev.eventType === 'delivery_dispute' && (
                        <AlertTriangle className="h-3 w-3 text-rose-600" />
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-slate-800 dark:text-slate-200">{ev.title}</div>
                    <div className="text-[11px] text-slate-400">
                      {String(ev.timestamp).slice(0, 16).replace('T', ' ')} • {ev.status.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    {ev.amount && (
                      <div className="font-mono font-bold text-slate-900 tabular-nums dark:text-white">
                        {ev.currencyCode || currency} {ev.amount}
                      </div>
                    )}
                    {onNavigateRoute && ev.linkRoute !== '#/workspace/customers' && (
                      <button
                        type="button"
                        onClick={() => onNavigateRoute(ev.linkRoute)}
                        className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                      >
                        Open <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
