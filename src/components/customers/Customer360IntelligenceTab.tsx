import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BellPlus,
  CheckCircle2,
  CreditCard,
  Factory,
  MessageSquare,
  RefreshCw,
  Repeat,
  ShieldAlert,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import {
  customerIntelligenceApi,
  type AssistantResponse,
  type CostStatus,
  type Customer360Intelligence,
  type CustomerIntelligenceSnapshot,
  type FollowUpAssignee,
  type HealthBand,
} from '../../services/customerIntelligenceApi';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, LoadingState, StatusBadge } from '../common/ui';

interface Props {
  customerId: number;
  currency: string;
  canWriteCustomer?: boolean;
  canWriteComms?: boolean;
  canUseAi?: boolean;
  onOpenTimeline?: () => void;
  onOpenCommsInbox?: () => void;
}

const BAND_TONE: Record<HealthBand, 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = {
  healthy: 'success',
  watch: 'warning',
  at_risk: 'danger',
  critical: 'danger',
  insufficient_data: 'neutral',
};

const COST_STATUS_META: Record<CostStatus, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  actual: { label: 'Actual Profit', tone: 'success' },
  estimated: { label: 'Estimated Profit', tone: 'warning' },
  incomplete: { label: 'Incomplete Cost Data', tone: 'warning' },
  unavailable: { label: 'Unavailable Cost Data', tone: 'neutral' },
  restricted: { label: 'Restricted (No Cost Permission)', tone: 'neutral' },
};

const DOMAIN_STYLE: Record<string, string> = {
  commercial: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800',
  financial: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/30 dark:text-rose-300 dark:border-rose-800',
  service: 'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/30 dark:text-indigo-300 dark:border-indigo-800',
};

export const Customer360IntelligenceTab: React.FC<Props> = ({
  customerId,
  currency,
  canWriteCustomer = false,
  canWriteComms = false,
  canUseAi = true,
  onOpenTimeline,
  onOpenCommsInbox,
}) => {
  const [data, setData] = useState<Customer360Intelligence | null>(null);
  const [snapshots, setSnapshots] = useState<CustomerIntelligenceSnapshot[]>([]);
  const [assignees, setAssignees] = useState<FollowUpAssignee[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastDraftCreated, setLastDraftCreated] = useState(false);

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [savingSnap, setSavingSnap] = useState(false);

  // Customer Intelligence Assistant state
  const [question, setQuestion] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState<AssistantResponse | null>(null);

  // Follow-up integration state (always creates reminder + draft message only)
  const [showFollowUp, setShowFollowUp] = useState(false);
  const [fuTitle, setFuTitle] = useState('');
  const [fuDue, setFuDue] = useState(() => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10));
  const [fuPriority, setFuPriority] = useState<'normal' | 'high' | 'urgent'>('normal');
  const [fuAssigneeId, setFuAssigneeId] = useState<string>('');
  const [fuRelatedType, setFuRelatedType] = useState<string | null>(null);
  const [fuRelatedId, setFuRelatedId] = useState<number | null>(null);
  const [fuPrepareDraft, setFuPrepareDraft] = useState(false);
  const [fuChannel, setFuChannel] = useState<'whatsapp' | 'email' | 'sms'>('whatsapp');
  const [fuMessageBody, setFuMessageBody] = useState('');
  const [fuAiGenerated, setFuAiGenerated] = useState(false);
  const [fuSaving, setFuSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, snapRes] = await Promise.all([
        customerIntelligenceApi.getCustomer360(customerId, {
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
        }),
        customerIntelligenceApi.getSnapshots(customerId).catch(() => ({ snapshots: [] })),
      ]);
      setData(res);
      setSnapshots(snapRes.snapshots || []);
      if (res.engagement.preferredChannel === 'email' || res.engagement.preferredChannel === 'sms' || res.engagement.preferredChannel === 'whatsapp') {
        setFuChannel(res.engagement.preferredChannel);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load Customer 360 intelligence.');
    } finally {
      setLoading(false);
    }
  }, [customerId, dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canWriteComms) return;
    customerIntelligenceApi
      .listAssignees()
      .then(res => setAssignees(res.assignees || []))
      .catch(() => setAssignees([]));
  }, [canWriteComms]);

  const handleSaveSnapshot = async () => {
    setSavingSnap(true);
    setNotice(null);
    setLastDraftCreated(false);
    setError(null);
    try {
      await customerIntelligenceApi.saveSnapshot(customerId, {
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      });
      setNotice('Intelligence snapshot recorded for historical trend tracking.');
      const snapRes = await customerIntelligenceApi.getSnapshots(customerId).catch(() => ({ snapshots: [] }));
      setSnapshots(snapRes.snapshots || []);
    } catch (err: any) {
      setError(err?.message || 'Could not save snapshot.');
    } finally {
      setSavingSnap(false);
    }
  };

  const handleAskAi = async (e: React.FormEvent) => {
    e.preventDefault();
    setAiBusy(true);
    setError(null);
    try {
      const res = await customerIntelligenceApi.askCustomerAssistant(customerId, {
        question: question.trim() || 'Explain profitability, health drivers, risks, and recommended next actions.',
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      });
      setAiResult(res);
    } catch (err: any) {
      setError(err?.message || 'Customer Intelligence Assistant request failed.');
    } finally {
      setAiBusy(false);
    }
  };

  const openFollowUpWith = (
    title: string,
    draftBody?: string,
    opts?: { relatedEntityType?: string; relatedEntityId?: number; priority?: 'normal' | 'high' | 'urgent'; aiGenerated?: boolean }
  ) => {
    setFuTitle(title);
    setFuMessageBody(draftBody || '');
    setFuPrepareDraft(Boolean(draftBody) && !data?.engagement.doNotContact);
    setFuRelatedType(opts?.relatedEntityType || null);
    setFuRelatedId(opts?.relatedEntityId || null);
    setFuPriority(opts?.priority || 'normal');
    setFuAiGenerated(Boolean(opts?.aiGenerated));
    setShowFollowUp(true);
  };

  const handleSubmitFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fuTitle.trim()) return;
    setFuSaving(true);
    setError(null);
    setNotice(null);
    setLastDraftCreated(false);
    try {
      const res = await customerIntelligenceApi.createFollowUp(customerId, {
        title: fuTitle.trim(),
        dueDate: fuDue,
        priority: fuPriority,
        assignedToUserId: fuAssigneeId ? Number(fuAssigneeId) : null,
        relatedEntityType: fuRelatedType,
        relatedEntityId: fuRelatedId,
        prepareDraft: fuPrepareDraft,
        channel: fuChannel,
        messageSubject: fuTitle.trim(),
        messageBody: fuPrepareDraft ? fuMessageBody.trim() : undefined,
        messageCategory: 'operational',
        aiGenerated: fuAiGenerated,
      });
      setLastDraftCreated(Boolean(res.draftMessage));
      const msg = res.draftMessage
        ? 'Follow-up reminder created and draft message queued for review in Communications Inbox.'
        : res.messageBlockedReason
        ? `Follow-up reminder created. Draft message blocked: ${res.messageBlockedReason}`
        : 'Follow-up reminder created in Reminders & Follow-ups.';
      setNotice(msg);
      setShowFollowUp(false);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to create follow-up.');
    } finally {
      setFuSaving(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="p-6">
        <LoadingState label="Computing authoritative Customer 360 intelligence..." />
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

  const { commercial, financial, operational, engagement, profitability, health, reorders, opportunities, risks } = data;
  const costMeta = COST_STATUS_META[profitability.costStatus];

  return (
    <div className="space-y-5 p-4 text-xs">
      {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}
      {notice && (
        <InlineAlert tone="success" onDismiss={() => { setNotice(null); setLastDraftCreated(false); }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{notice}</span>
            {lastDraftCreated && onOpenCommsInbox && (
              <button
                type="button"
                onClick={onOpenCommsInbox}
                className="font-semibold underline hover:opacity-80"
              >
                Open Communications Inbox
              </button>
            )}
          </div>
        </InlineAlert>
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-700 dark:bg-slate-800/40">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-700 dark:text-slate-200">Period:</span>
          <input
            type="date"
            value={dateFrom}
            onChange={e => setDateFrom(e.target.value)}
            aria-label="Period start date"
            className="app-input h-8 w-36 text-xs"
          />
          <span className="text-slate-400">to</span>
          <input
            type="date"
            value={dateTo}
            onChange={e => setDateTo(e.target.value)}
            aria-label="Period end date"
            className="app-input h-8 w-36 text-xs"
          />
          {(dateFrom || dateTo) && (
            <Button type="button" variant="ghost" size="sm" onClick={() => { setDateFrom(''); setDateTo(''); }}>
              Clear
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-slate-500">
            Calculated {data.calculatedAt.slice(0, 16).replace('T', ' ')} UTC
          </span>
          <Button type="button" variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
          {canWriteCustomer && (
            <Button type="button" variant="secondary" size="sm" onClick={() => void handleSaveSnapshot()} disabled={savingSnap}>
              {savingSnap ? 'Saving...' : 'Save Snapshot'}
            </Button>
          )}
          {canWriteComms && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => openFollowUpWith(`Follow up with ${data.customer.companyName || data.customer.name}`)}
            >
              <BellPlus className="h-3.5 w-3.5" /> Create Follow-up
            </Button>
          )}
        </div>
      </div>

      {/* Follow-up Integration Drawer */}
      {showFollowUp && canWriteComms && (
        <form
          onSubmit={handleSubmitFollowUp}
          className="space-y-3 rounded-xl border border-[#0f4c4a]/30 bg-teal-50/40 p-4 dark:border-teal-800 dark:bg-teal-950/20"
        >
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-bold text-[#0f4c4a] dark:text-teal-300">
              <BellPlus className="h-4 w-4" /> Create Follow-up Reminder &amp; Optional Draft Message
            </span>
            <span className="text-[11px] text-slate-500">Messages are saved as drafts for human review (never auto-sent).</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <label className="block sm:col-span-2">
              <span className="font-semibold text-slate-700 dark:text-slate-300">Follow-up Title *</span>
              <input
                type="text"
                required
                value={fuTitle}
                onChange={e => setFuTitle(e.target.value)}
                className="app-input mt-1"
              />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700 dark:text-slate-300">Assign To</span>
              <select value={fuAssigneeId} onChange={e => setFuAssigneeId(e.target.value)} className="app-input mt-1">
                <option value="">Unassigned</option>
                {assignees.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.displayName} ({a.role})
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Due Date</span>
                <input type="date" value={fuDue} onChange={e => setFuDue(e.target.value)} className="app-input mt-1" />
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Priority</span>
                <select value={fuPriority} onChange={e => setFuPriority(e.target.value as any)} className="app-input mt-1">
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </label>
            </div>
          </div>
          <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={fuPrepareDraft}
              onChange={e => setFuPrepareDraft(e.target.checked)}
              disabled={engagement.doNotContact}
            />
            Prepare a draft message in the Communications Inbox
            {engagement.doNotContact && (
              <span className="text-rose-600">(Disabled — customer is Do Not Contact)</span>
            )}
          </label>
          {fuPrepareDraft && !engagement.doNotContact && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <label className="block">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Channel</span>
                <select value={fuChannel} onChange={e => setFuChannel(e.target.value as any)} className="app-input mt-1">
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                  <option value="sms">SMS</option>
                </select>
              </label>
              <label className="block sm:col-span-3">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Draft Message Body</span>
                <textarea
                  rows={2}
                  value={fuMessageBody}
                  onChange={e => setFuMessageBody(e.target.value)}
                  className="app-input mt-1 h-auto py-1.5"
                  placeholder="Preview and edit before queueing as draft..."
                />
              </label>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowFollowUp(false)}>Cancel</Button>
            <Button type="submit" variant="primary" size="sm" disabled={fuSaving}>
              {fuSaving ? 'Creating...' : 'Save Follow-up'}
            </Button>
          </div>
        </form>
      )}

      {/* Explainable Health Score Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-3 dark:border-slate-800">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Deterministic Customer Health Score
            </div>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                {health.score !== null ? `${health.score} / 100` : 'Insufficient Data'}
              </span>
              <StatusBadge tone={BAND_TONE[health.band]}>{health.band.replace('_', ' ')}</StatusBadge>
              <span className="text-[11px] text-slate-500">
                Data completeness: <strong className="font-mono">{health.dataCompletenessPct}%</strong> ({health.confidence} confidence)
              </span>
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500">
            <div>Scored weight: {health.scorableWeight} / {health.totalWeight}</div>
            <div>Unavailable domains are excluded (never penalized).</div>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {health.factors.map(f => (
            <div
              key={f.key}
              className="rounded-lg border border-slate-200/80 bg-slate-50/60 p-2.5 dark:border-slate-700 dark:bg-slate-800/40"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold text-slate-800 dark:text-slate-100">{f.label}</span>
                <span className="font-mono text-[11px] font-bold tabular-nums">
                  {f.available && f.score !== null ? `${f.score}` : 'N/A'}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">{f.evidence}</div>
              <div
                className={`mt-1 text-[10px] font-semibold ${
                  f.impact === 'positive'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : f.impact === 'negative'
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-slate-500'
                }`}
              >
                {f.reason}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Authoritative Customer Profitability */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <BarChart3 className="h-4 w-4 text-[#0f4c4a]" />
            Customer Profitability Analysis
          </div>
          <StatusBadge tone={costMeta.tone}>{costMeta.label}</StatusBadge>
        </div>
        <div className="mt-1 text-[11px] text-slate-500">{profitability.basisLabel}</div>

        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-200/80 p-2.5 dark:border-slate-700">
            <div className="text-[10px] uppercase text-slate-500">Net Revenue (ex-tax)</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums">{formatCurrency(profitability.netRevenue, currency)}</div>
            <div className="text-[10px] text-slate-400">Credits: -{formatCurrency(profitability.creditNoteAdjustments, currency)}</div>
          </div>
          <div className="rounded-lg border border-slate-200/80 p-2.5 dark:border-slate-700">
            <div className="text-[10px] uppercase text-slate-500">Attributed Cost</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums">
              {profitability.totalAttributedCost !== null ? formatCurrency(profitability.totalAttributedCost, currency) : '—'}
            </div>
            <div className="text-[10px] text-slate-400">Coverage: {profitability.costCoveragePct}% of revenue</div>
          </div>
          <div className="rounded-lg border border-slate-200/80 p-2.5 dark:border-slate-700">
            <div className="text-[10px] uppercase text-slate-500">Gross Profit</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#0f4c4a] dark:text-teal-300">
              {profitability.grossProfit !== null ? formatCurrency(profitability.grossProfit, currency) : 'Withheld'}
            </div>
            <div className="text-[10px] text-slate-400">
              Margin: {profitability.grossMarginPct !== null ? `${profitability.grossMarginPct}%` : 'N/A'}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200/80 p-2.5 dark:border-slate-700">
            <div className="text-[10px] uppercase text-slate-500">Payment Exposure</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums">{formatCurrency(profitability.paymentExposure, currency)}</div>
            <div className="text-[10px] text-slate-400">AR Open: {formatCurrency(profitability.outstandingReceivables, currency)}</div>
          </div>
        </div>

        {profitability.costAccessGranted && profitability.totalAttributedCost !== null && (
          <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-slate-600 dark:text-slate-300">
            {profitability.directMaterialCost !== null && <span>Direct/Material: <strong className="font-mono">{formatCurrency(profitability.directMaterialCost, currency)}</strong></span>}
            {profitability.productionLabourCost !== null && <span>Labour: <strong className="font-mono">{formatCurrency(profitability.productionLabourCost, currency)}</strong></span>}
            {profitability.productionMachineCost !== null && <span>Machine: <strong className="font-mono">{formatCurrency(profitability.productionMachineCost, currency)}</strong></span>}
            {profitability.reprintCost !== null && <span>Reprints: <strong className="font-mono">{formatCurrency(profitability.reprintCost, currency)}</strong></span>}
            {profitability.estimatedLegacyPrintCost !== null && <span>Estimated Job Costs: <strong className="font-mono">{formatCurrency(profitability.estimatedLegacyPrintCost, currency)}</strong></span>}
          </div>
        )}

        {profitability.limitations.length > 0 && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
            <strong>Data &amp; Cost Basis Disclosures:</strong>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {profitability.limitations.map((lim, i) => <li key={i}>{lim}</li>)}
            </ul>
          </div>
        )}

        {profitability.monthlyTrend.length > 0 && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                <tr>
                  <th className="py-1.5 pr-3">Month</th>
                  <th className="py-1.5 px-2 text-right">Revenue</th>
                  <th className="py-1.5 px-2 text-right">Attributed Cost</th>
                  <th className="py-1.5 px-2 text-right">Gross Profit</th>
                  <th className="py-1.5 px-2 text-right">Margin</th>
                  <th className="py-1.5 pl-2">Basis</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {profitability.monthlyTrend.map(pt => (
                  <tr key={pt.month}>
                    <td className="py-1.5 pr-3 font-mono">{pt.month}</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">{formatCurrency(pt.revenue, currency)}</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">{pt.cost !== null ? formatCurrency(pt.cost, currency) : '—'}</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">{pt.grossProfit !== null ? formatCurrency(pt.grossProfit, currency) : '—'}</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">{pt.grossMarginPct !== null ? `${pt.grossMarginPct}%` : '—'}</td>
                    <td className="py-1.5 pl-2 capitalize text-slate-500">{pt.costStatus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4-Domain Customer 360 Summary */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Commercial */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <TrendingUp className="h-4 w-4 text-[#0f4c4a]" /> Commercial Profile
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
            <div><dt className="text-slate-500">Lifetime Net Revenue</dt><dd className="font-mono font-bold">{formatCurrency(commercial.netLifetimeRevenue, currency)}</dd></div>
            <div><dt className="text-slate-500">Invoiced Orders (Period)</dt><dd className="font-mono font-bold">{commercial.totalInvoices} ({formatCurrency(commercial.invoicedRevenue, currency)})</dd></div>
            <div><dt className="text-slate-500">Quotations / Conversion</dt><dd className="font-mono font-bold">{commercial.totalQuotes} ({commercial.quoteConversionRatePct !== null ? `${commercial.quoteConversionRatePct}%` : 'N/A'})</dd></div>
            <div><dt className="text-slate-500">Sales Orders</dt><dd className="font-mono font-bold">{commercial.totalSalesOrders} ({formatCurrency(commercial.salesOrdersValue, currency)})</dd></div>
            <div><dt className="text-slate-500">Avg Order Value</dt><dd className="font-mono font-bold">{commercial.averageOrderValue !== null ? formatCurrency(commercial.averageOrderValue, currency) : '—'}</dd></div>
            <div><dt className="text-slate-500">Last Transaction</dt><dd className="font-mono font-bold">{commercial.lastTransactionDate ? `${commercial.lastTransactionDate} (${commercial.daysSinceLastTransaction}d ago)` : 'None'}</dd></div>
            <div><dt className="text-slate-500">Frequency / Avg Cycle</dt><dd className="font-mono font-bold">{commercial.purchaseFrequencyPerMonth ?? '—'}/mo · {commercial.averagePurchaseIntervalDays ?? '—'}d</dd></div>
            <div><dt className="text-slate-500">90d Sales Trend</dt><dd className="font-mono font-bold">{commercial.salesTrendPct !== null ? `${commercial.salesTrendPct > 0 ? '+' : ''}${commercial.salesTrendPct}%` : 'No baseline'}</dd></div>
          </dl>
          {commercial.topProducts.length > 0 && (
            <div className="mt-3 border-t border-slate-100 pt-2 dark:border-slate-800">
              <div className="mb-1 text-[10px] font-semibold uppercase text-slate-500">Top Purchased Products / Services</div>
              <div className="space-y-1">
                {commercial.topProducts.slice(0, 4).map(prod => (
                  <div key={prod.key} className="flex justify-between gap-2 text-[11px]">
                    <span className="truncate text-slate-700 dark:text-slate-200">{prod.label} ({prod.orderCount}×)</span>
                    <span className="shrink-0 font-mono tabular-nums">{formatCurrency(prod.totalRevenue, currency)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Financial */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
              <CreditCard className="h-4 w-4 text-[#0f4c4a]" /> Financial Profile
            </span>
            <StatusBadge tone={financial.paymentReliability === 'excellent' || financial.paymentReliability === 'good' ? 'success' : financial.paymentReliability === 'poor' ? 'danger' : 'neutral'}>
              {financial.paymentReliability.replace('_', ' ')}
            </StatusBadge>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
            <div><dt className="text-slate-500">Outstanding Receivables</dt><dd className="font-mono font-bold">{formatCurrency(financial.outstandingReceivables, currency)}</dd></div>
            <div><dt className="text-slate-500">Overdue Balance</dt><dd className={`font-mono font-bold ${financial.overdueBalance > 0 ? 'text-rose-600' : ''}`}>{formatCurrency(financial.overdueBalance, currency)} ({financial.overdueInvoicesCount})</dd></div>
            <div><dt className="text-slate-500">Credit Exposure / Limit</dt><dd className="font-mono font-bold">{formatCurrency(financial.creditExposure, currency)} / {formatCurrency(financial.creditLimit, currency)}</dd></div>
            <div><dt className="text-slate-500">Credit Utilization</dt><dd className="font-mono font-bold">{financial.creditUtilizationPct !== null ? `${financial.creditUtilizationPct}%` : 'No limit'}</dd></div>
            <div><dt className="text-slate-500">Unapplied Advances</dt><dd className="font-mono font-bold">{formatCurrency(financial.unappliedAdvancesAmount, currency)} ({financial.advancesCount})</dd></div>
            <div><dt className="text-slate-500">Avg Payment Delay</dt><dd className="font-mono font-bold">{financial.averagePaymentDelayDays !== null ? `${financial.averagePaymentDelayDays}d` : 'Insufficient data'}</dd></div>
            <div><dt className="text-slate-500">Payments Recorded</dt><dd className="font-mono font-bold">{financial.totalPaymentsCount} ({formatCurrency(financial.totalPaidAmount, currency)})</dd></div>
            <div><dt className="text-slate-500">Credit Notes</dt><dd className="font-mono font-bold">{financial.creditMemosCount} ({formatCurrency(financial.creditMemosValue, currency)})</dd></div>
          </dl>
          <div className="mt-3 border-t border-slate-100 pt-2 text-[10px] text-slate-500 dark:border-slate-800">
            Aging — Current: <span className="font-mono">{formatCurrency(financial.agingBuckets.current, currency)}</span> ·
            1–30d: <span className="font-mono">{formatCurrency(financial.agingBuckets.d1_30, currency)}</span> ·
            31–60d: <span className="font-mono">{formatCurrency(financial.agingBuckets.d31_60, currency)}</span> ·
            61–90d: <span className="font-mono">{formatCurrency(financial.agingBuckets.d61_90, currency)}</span> ·
            90+d: <span className="font-mono">{formatCurrency(financial.agingBuckets.d90plus, currency)}</span>
          </div>
        </div>

        {/* Operational */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Factory className="h-4 w-4 text-[#0f4c4a]" /> Operational &amp; Production Profile
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
            <div><dt className="text-slate-500">Production Jobs</dt><dd className="font-mono font-bold">{operational.totalProductionJobs} ({operational.completedJobs} done, {operational.activeJobs} active)</dd></div>
            <div><dt className="text-slate-500">Reprint Jobs (Issues)</dt><dd className="font-mono font-bold">{operational.reprintJobsCount}</dd></div>
            <div><dt className="text-slate-500">Deliveries</dt><dd className="font-mono font-bold">{operational.deliveredCount}/{operational.totalDeliveries} delivered</dd></div>
            <div><dt className="text-slate-500">Delivery Disputes</dt><dd className="font-mono font-bold">{operational.openDisputesCount} open / {operational.disputesCount} total</dd></div>
            <div><dt className="text-slate-500">Avg Dispatch → Delivery</dt><dd className="font-mono font-bold">{operational.avgDispatchToDeliveryDays !== null ? `${operational.avgDispatchToDeliveryDays}d` : 'N/A'}</dd></div>
            <div><dt className="text-slate-500">Late Delivery Disputes</dt><dd className="font-mono font-bold">{operational.lateDeliveriesCount}</dd></div>
          </dl>
          {operational.frequentPrintProducts.length > 0 && (
            <div className="mt-3 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
              <div className="mb-1 text-[10px] font-semibold uppercase text-slate-500">Frequent Print Products</div>
              <div className="space-y-1">
                {operational.frequentPrintProducts.slice(0, 4).map((fp, i) => (
                  <div key={i} className="flex justify-between gap-2">
                    <span className="truncate text-slate-700 dark:text-slate-200">{fp.title} ({fp.count}×)</span>
                    <span className="shrink-0 text-[10px] text-slate-400">Last {fp.lastJobDate}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {operational.productionRequirementsNotes.length > 0 && (
            <div className="mt-3 border-t border-slate-100 pt-2 text-[11px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
              <div className="mb-1 text-[10px] font-semibold uppercase text-slate-500">Recorded Requirements / Notes</div>
              <ul className="list-disc space-y-0.5 pl-4">
                {operational.productionRequirementsNotes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </div>
          )}
        </div>

        {/* Engagement (reuses unified timeline) */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
              <MessageSquare className="h-4 w-4 text-[#0f4c4a]" /> Engagement Profile
            </span>
            {onOpenTimeline && (
              <button
                type="button"
                onClick={onOpenTimeline}
                className="text-[11px] font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
              >
                Open Unified Timeline
              </button>
            )}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
            <div><dt className="text-slate-500">Preferred Channel</dt><dd className="font-semibold capitalize">{engagement.preferredChannel || 'Not set'}</dd></div>
            <div><dt className="text-slate-500">Consent Status</dt><dd className="font-semibold">{engagement.doNotContact ? 'Do Not Contact' : engagement.marketingConsentActive ? 'Marketing Opt-in' : 'Transactional Only'}</dd></div>
            <div><dt className="text-slate-500">Outbound Sent</dt><dd className="font-mono font-bold">{engagement.totalOutboundMessages} ({engagement.deliveryOutcomes.delivered + engagement.deliveryOutcomes.read} delivered/read)</dd></div>
            <div><dt className="text-slate-500">Failed Outbound</dt><dd className="font-mono font-bold">{engagement.deliveryOutcomes.failed}</dd></div>
            <div><dt className="text-slate-500">Inbound Replies</dt><dd className="font-mono font-bold">{engagement.inboundRepliesCount} ({engagement.unresolvedInboundCount} unresolved)</dd></div>
            <div><dt className="text-slate-500">Reminders / Follow-ups</dt><dd className="font-mono font-bold">{engagement.openRemindersCount} open ({engagement.overdueRemindersCount} overdue)</dd></div>
          </dl>
          <div className="mt-2 text-[10px] text-slate-400">{engagement.timelineViewNote}</div>
        </div>
      </div>

      {/* Radars: Risk, Opportunity, Reorder */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Risk Radar */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <ShieldAlert className="h-4 w-4 text-rose-600" /> Risk Radar ({risks.length})
          </div>
          {risks.length === 0 ? (
            <p className="text-[11px] text-slate-500">No commercial, financial, or service risk flags active.</p>
          ) : (
            <div className="space-y-2">
              {risks.map(r => (
                <div key={r.id} className={`rounded-lg border p-2.5 text-[11px] ${DOMAIN_STYLE[r.domain] || ''}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold uppercase tracking-wide text-[10px]">{r.domain} • {r.severity}</span>
                  </div>
                  <div className="mt-0.5 font-semibold">{r.title}</div>
                  <div className="mt-0.5 opacity-90">{r.evidence}</div>
                  {canWriteComms && (
                    <button
                      type="button"
                      onClick={() =>
                        openFollowUpWith(
                          `Address ${r.domain} risk: ${r.title}`,
                          undefined,
                          {
                            relatedEntityType: r.sourceRecords[0]?.type,
                            relatedEntityId: r.sourceRecords[0]?.id,
                            priority: r.severity === 'critical' || r.severity === 'high' ? 'high' : 'normal',
                          }
                        )
                      }
                      className="mt-1.5 font-semibold underline hover:opacity-80"
                    >
                      + Create Follow-up
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Opportunity Radar */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Activity className="h-4 w-4 text-[#0f4c4a]" /> Opportunity Radar ({opportunities.length})
          </div>
          {opportunities.length === 0 ? (
            <p className="text-[11px] text-slate-500">No evidence-backed opportunities currently detected.</p>
          ) : (
            <div className="space-y-2">
              {opportunities.map(o => (
                <div key={o.id} className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 text-[11px] dark:border-slate-700 dark:bg-slate-800/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{o.title}</span>
                    <StatusBadge tone={o.priority === 'high' ? 'warning' : 'info'}>{o.priority}</StatusBadge>
                  </div>
                  {o.estimatedValue !== null && (
                    <div className="mt-0.5 font-mono text-[#0f4c4a] dark:text-teal-300">
                      {formatCurrency(o.estimatedValue, currency)} <span className="font-sans text-[10px] text-slate-400">({o.estimatedValueBasis})</span>
                    </div>
                  )}
                  <div className="mt-0.5 text-slate-600 dark:text-slate-300">{o.evidence}</div>
                  {canWriteComms && (
                    <button
                      type="button"
                      onClick={() =>
                        openFollowUpWith(o.title, o.suggestedAction, {
                          relatedEntityType: o.sourceRecords[0]?.type,
                          relatedEntityId: o.sourceRecords[0]?.id,
                          priority: o.priority === 'high' ? 'high' : 'normal',
                        })
                      }
                      className="mt-1.5 font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                    >
                      + Create Follow-up
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Reorder Radar */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Repeat className="h-4 w-4 text-sky-600" /> Reorder Radar ({reorders.length})
          </div>
          {reorders.length === 0 ? (
            <p className="text-[11px] text-slate-500">Requires ≥ 2 historical orders of the same product to detect cycle patterns.</p>
          ) : (
            <div className="space-y-2">
              {reorders.map(r => (
                <div key={r.id} className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 text-[11px] dark:border-slate-700 dark:bg-slate-800/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-slate-900 dark:text-white">{r.productLabel}</span>
                    <StatusBadge tone={r.windowStatus === 'overdue_cycle' ? 'warning' : r.windowStatus === 'due_soon' ? 'info' : 'neutral'}>
                      {r.windowStatus.replace('_', ' ')}
                    </StatusBadge>
                  </div>
                  <div className="mt-0.5 text-slate-600 dark:text-slate-300">
                    Window: {r.expectedReorderWindow.from} → {r.expectedReorderWindow.to} · {r.confidence} confidence
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">{r.evidence}</div>
                  {canWriteComms && (
                    <button
                      type="button"
                      onClick={() =>
                        openFollowUpWith(
                          `Reorder check-in: ${r.productLabel}`,
                          `Hello ${data.customer.companyName || data.customer.name}, based on your past order cycle we are checking whether you expect to restock "${r.productLabel}" soon. We would be glad to prepare a quotation.`,
                          { priority: r.windowStatus === 'overdue_cycle' ? 'high' : 'normal' }
                        )
                      }
                      className="mt-1.5 font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                    >
                      + Create Follow-up
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Prime Intelligence Customer Assistant */}
      {canUseAi && (
        <div className="rounded-xl border border-[#0f4c4a]/25 bg-white p-4 dark:border-teal-900 dark:bg-slate-900">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-bold text-[#0f4c4a] dark:text-teal-300">
              <Sparkles className="h-4 w-4" /> Prime Intelligence — Customer Analyst
            </span>
            <span className="text-[10px] text-slate-500">Grounded strictly in authoritative ERP records</span>
          </div>
          <form onSubmit={handleAskAi} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              placeholder="Ask why this customer is profitable, at risk, overdue, or what to follow up next..."
              className="app-input flex-1 min-w-[220px]"
            />
            <Button type="submit" variant="primary" size="sm" disabled={aiBusy}>
              {aiBusy ? 'Analyzing...' : 'Ask Assistant'}
            </Button>
          </form>
          {aiResult && (
            <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-700 dark:bg-slate-800/40">
              <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                <StatusBadge tone={aiResult.aiSource === 'llm' ? 'info' : 'neutral'}>
                  {aiResult.aiSource === 'llm' ? 'LLM (Grounded)' : 'Deterministic Fallback'}
                </StatusBadge>
                <span>Trace: {aiResult.traceRef}</span>
                {aiResult.rejectedClaims.length > 0 && (
                  <span className="inline-flex items-center gap-1 font-semibold text-rose-600">
                    <AlertTriangle className="h-3 w-3" /> {aiResult.rejectedClaims.length} unsupported claim(s) flagged
                  </span>
                )}
                {aiResult.rejectedClaims.length === 0 && aiResult.claimChecks.length > 0 && (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" /> {aiResult.claimChecks.length} fact(s) verified
                  </span>
                )}
              </div>
              <pre className="whitespace-pre-wrap font-sans text-[12px] leading-relaxed text-slate-800 dark:text-slate-100">
                {aiResult.answer}
              </pre>
              {aiResult.limitations && aiResult.limitations.length > 0 && (
                <div className="rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[10px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  <strong>Limitations disclosed:</strong> {aiResult.limitations.join(' ')}
                </div>
              )}
              {aiResult.evidence.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1 text-[10px] text-slate-500">
                  {aiResult.evidence.map((ev, i) => (
                    <span key={i} className="rounded border border-slate-200 bg-white px-2 py-0.5 dark:border-slate-700 dark:bg-slate-900">
                      <strong>{ev.reference}:</strong> {ev.detail}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Historical Intelligence Snapshots */}
      {snapshots.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 font-bold text-slate-900 dark:text-white">
            Saved Intelligence Snapshots ({snapshots.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                <tr>
                  <th className="py-1.5 pr-3">Calculated</th>
                  <th className="py-1.5 px-2">Health</th>
                  <th className="py-1.5 px-2 text-right">Completeness</th>
                  <th className="py-1.5 px-2 text-right">Net Revenue</th>
                  <th className="py-1.5 px-2 text-right">Gross Profit</th>
                  <th className="py-1.5 px-2">Cost Basis</th>
                  <th className="py-1.5 pl-2 text-right">Overdue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {snapshots.slice(0, 10).map(s => (
                  <tr key={s.id}>
                    <td className="py-1.5 pr-3 font-mono">{String(s.calculatedAt).slice(0, 16).replace('T', ' ')}</td>
                    <td className="py-1.5 px-2">
                      <StatusBadge tone={BAND_TONE[s.healthBand]}>
                        {s.healthScore !== null ? `${s.healthScore}` : 'N/A'}
                      </StatusBadge>
                    </td>
                    <td className="py-1.5 px-2 text-right font-mono">{s.dataCompletenessPct}%</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">{formatCurrency(s.netRevenue, currency)}</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">
                      {s.grossProfit !== null ? formatCurrency(s.grossProfit, currency) : '—'}
                    </td>
                    <td className="py-1.5 px-2 capitalize text-slate-500">{s.costStatus}</td>
                    <td className="py-1.5 pl-2 text-right font-mono tabular-nums">{formatCurrency(s.overdueExposure, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
