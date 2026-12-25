import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  HeartPulse,
  MessageSquare,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import {
  CustomerCommunicationHistoryItem,
  isSafeWhatsAppUrl,
  notificationApi,
  NOTIFICATIONS_UPDATED_EVENT,
} from '../../services/notificationApi';
import {
  commsApi,
  ConsolidatedTimelineEntry,
  CustomerHealthReport,
  NextBestActionRecommendation,
} from '../../services/v2Api';
import {
  formatDeliveryModeLabel,
  formatMessageStatusLabel,
} from '../../shared/deviceMessaging';
import { openContractRecord } from '../../services/recordNavigation';
import { StatusBadge } from '../common/ui';

interface CustomerCommunicationHistoryPanelProps {
  customerId: number;
  customerName?: string;
}

const TIMELINE_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'communications', label: 'Communications' },
  { id: 'transactions', label: 'Transactions' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'interactions', label: 'Interactions' },
  { id: 'marketing', label: 'Marketing' },
];

function fmtDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return dt.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function DeliveryStatusBadge({ status, isPermanent }: { status: string | null; isPermanent: boolean }) {
  switch (status) {
    case 'confirmed_delivered':
      return (
        <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
          <CheckCheck className="h-3 w-3" /> Provider Delivered
        </span>
      );
    case 'user_confirmed_sent':
      return (
        <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-semibold bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
          <Check className="h-3 w-3" /> User-Confirmed Sent
        </span>
      );
    case 'opened':
      return (
        <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-semibold bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
          <ExternalLink className="h-3 w-3" /> WhatsApp Opened
        </span>
      );
    case 'prepared':
      return (
        <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
          <Clock className="h-3 w-3" /> Prepared (Not Sent)
        </span>
      );
    case 'failed_permanent':
    case 'failed_retryable':
      return (
        <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          <AlertTriangle className="h-3 w-3" /> {isPermanent ? 'Failed (Permanent)' : 'Failed (Retrying)'}
        </span>
      );
    case 'cancelled':
      return (
        <span className="inline-flex items-center rounded px-1.5 py-0.5 text-2xs font-semibold bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-400">
          Cancelled
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center rounded px-1.5 py-0.5 text-2xs font-semibold bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300">
          Scheduled
        </span>
      );
  }
}

export const CustomerCommunicationHistoryPanel: React.FC<CustomerCommunicationHistoryPanelProps> = ({
  customerId,
}) => {
  const { hasPermission } = useAuth();
  const { setCurrentView } = useAccounting();
  const canWrite = hasPermission('notifications:write');

  const [mode, setMode] = useState<'timeline' | 'notifications' | 'insights'>('notifications');
  const [timelineFilter, setTimelineFilter] = useState('all');
  const [timeline, setTimeline] = useState<ConsolidatedTimelineEntry[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  const [health, setHealth] = useState<CustomerHealthReport | null>(null);
  const [recommendations, setRecommendations] = useState<NextBestActionRecommendation[]>([]);
  const [insightsLoading, setInsightsLoading] = useState(false);

  const [rows, setRows] = useState<CustomerCommunicationHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const history = await notificationApi.customerHistory(customerId);
      setRows(history);
    } catch (err: any) {
      setError(err?.message || 'Unable to load communication history');
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  const loadTimeline = useCallback(async () => {
    setTimelineLoading(true);
    try {
      const res = await commsApi.customerTimeline(customerId, timelineFilter, 120);
      setTimeline(res.timeline || []);
    } catch {
      setTimeline([]);
    } finally {
      setTimelineLoading(false);
    }
  }, [customerId, timelineFilter]);

  const loadInsights = useCallback(async () => {
    setInsightsLoading(true);
    try {
      const res = await commsApi.aiCustomerInsights(customerId);
      setHealth(res.health);
      setRecommendations(res.recommendations || []);
    } catch {
      setHealth(null);
      setRecommendations([]);
    } finally {
      setInsightsLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline]);

  useEffect(() => {
    if (mode === 'insights') void loadInsights();
  }, [mode, loadInsights]);

  useEffect(() => {
    const onUpdate = () => {
      void loadNotifications();
      void loadTimeline();
    };
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdate);
  }, [loadNotifications, loadTimeline]);

  const handleRetry = async (notificationId: number) => {
    setBusyId(notificationId);
    setError(null);
    try {
      await notificationApi.retry(notificationId);
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Retry failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkOpened = async (deliveryId: number, notificationId: number) => {
    setBusyId(notificationId);
    try {
      await notificationApi.markDeliveryOpened(deliveryId);
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Could not record WhatsApp opened');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmSent = async (deliveryId: number, notificationId: number) => {
    setBusyId(notificationId);
    try {
      await notificationApi.confirmDeliverySent(deliveryId);
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Could not confirm sent');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelivered = async (deliveryId: number, notificationId: number) => {
    setBusyId(notificationId);
    try {
      await notificationApi.confirmDeliveryDelivered(deliveryId);
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Could not confirm delivery');
    } finally {
      setBusyId(null);
    }
  };

  const openEntrySource = (entry: ConsolidatedTimelineEntry) => {
    if (entry.originTable === 'communications_messages') {
      setCurrentView('communications');
    } else if (entry.originTable === 'communication_reminders') {
      setCurrentView('reminders-log');
    } else if (entry.relatedEntityType === 'invoice') {
      setCurrentView('invoices');
    } else if (entry.relatedEntityType === 'quotation') {
      setCurrentView('quotes');
    } else if (entry.relatedEntityType === 'sales_order') {
      setCurrentView('sales-orders');
    } else if (entry.relatedEntityType === 'delivery_note') {
      setCurrentView('delivery-notes');
    } else if (entry.originTable === 'notifications') {
      setMode('notifications');
    }
  };

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MessageSquare className="h-4 w-4 text-brand-600 dark:text-brand-400" />
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Communication History
          </h4>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-white/[0.06]">
            <button
              type="button"
              onClick={() => setMode('timeline')}
              className={`rounded-md px-2 py-1 text-2xs font-medium ${
                mode === 'timeline'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Unified Timeline ({timeline.length})
            </button>
            <button
              type="button"
              onClick={() => setMode('notifications')}
              className={`rounded-md px-2 py-1 text-2xs font-medium ${
                mode === 'notifications'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Notifications ({rows.length})
            </button>
            <button
              type="button"
              onClick={() => setMode('insights')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium ${
                mode === 'insights'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <HeartPulse className="h-3 w-3" /> Health &amp; Next Best Action
            </button>
          </div>
        </div>
        <button
          type="button"
          className="btn-secondary inline-flex items-center gap-1.5 h-8 px-2.5 text-xs"
          onClick={() => {
            void loadNotifications();
            void loadTimeline();
            if (mode === 'insights') void loadInsights();
          }}
          disabled={loading || timelineLoading || insightsLoading}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading || timelineLoading || insightsLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {mode === 'timeline' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {TIMELINE_FILTERS.map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setTimelineFilter(f.id)}
                className={`rounded-md px-2.5 py-1 text-2xs font-medium transition-colors ${
                  timelineFilter === f.id
                    ? 'bg-brand-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {!timelineLoading && timeline.length === 0 ? (
            <div className="rounded border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500 dark:border-white/10 dark:text-slate-400">
              No entries found in the unified customer timeline for this filter.
            </div>
          ) : (
            <ul className="space-y-2">
              {timeline.map(entry => (
                <li
                  key={entry.id}
                  onClick={() => openEntrySource(entry)}
                  className="surface surface-hover flex cursor-pointer flex-wrap items-start justify-between gap-3 p-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge tone="info">{entry.bucket}</StatusBadge>
                      {entry.direction && (
                        <StatusBadge tone={entry.direction === 'inbound' ? 'success' : 'neutral'}>
                          {entry.direction}
                        </StatusBadge>
                      )}
                      {entry.channel && <StatusBadge tone="neutral">{entry.channel}</StatusBadge>}
                      {entry.deliveryMode && entry.deliveryMode !== 'unspecified' && (
                        <StatusBadge tone={entry.deliveryMode === 'device_assisted' ? 'info' : 'neutral'}>
                          {formatDeliveryModeLabel(entry.deliveryMode)}
                        </StatusBadge>
                      )}
                      {entry.status && (
                        <StatusBadge
                          tone={
                            entry.status === 'delivered' || entry.status === 'read'
                              ? 'success'
                              : entry.status === 'failed' || entry.status === 'undelivered'
                              ? 'danger'
                              : entry.status === 'unknown' || entry.status === 'handed_off' || entry.status === 'whatsapp_opened'
                              ? 'warning'
                              : 'neutral'
                          }
                        >
                          {formatMessageStatusLabel(entry.status)}
                        </StatusBadge>
                      )}
                      {entry.bucket === 'communications' && (
                        <StatusBadge tone={entry.hasProviderEvidence ? 'success' : 'neutral'}>
                          {entry.hasProviderEvidence ? 'Provider Evidence' : 'Employee / Unverified'}
                        </StatusBadge>
                      )}
                      <span className="text-xs font-semibold text-slate-900 dark:text-white">
                        {entry.title}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                      {entry.preview}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-3 text-2xs text-slate-400">
                      <span>Source: {entry.originTable}#{entry.originId}</span>
                      {entry.recipientMasked && <span className="font-mono">To: {entry.recipientMasked}</span>}
                      {entry.provider && <span>Provider: {entry.provider}</span>}
                      {entry.actor && <span>Actor: {entry.actor}</span>}
                      {entry.relatedEntityType && entry.relatedEntityId && (
                        <span>
                          Linked: {entry.relatedEntityType}#{entry.relatedEntityId}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono text-2xs text-slate-400">
                    {fmtDateTime(entry.timestamp)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {mode === 'insights' && (
        <div className="space-y-3">
          {insightsLoading ? (
            <div className="py-6 text-center text-xs text-slate-500">Analyzing verified ERP customer records…</div>
          ) : health ? (
            <>
              <div className="surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-12 w-12 items-center justify-center rounded-xl text-lg font-bold ${
                        health.band === 'healthy'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                          : health.band === 'watch'
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                      }`}
                    >
                      {health.score}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">
                          Customer Health Score
                        </span>
                        <StatusBadge
                          tone={health.band === 'healthy' ? 'success' : health.band === 'watch' ? 'warning' : 'danger'}
                        >
                          {health.band.replace('_', ' ')}
                        </StatusBadge>
                      </div>
                      <p className="text-2xs text-slate-500">
                        Explainable deterministic score computed solely from verified ERP records.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs">
                    <div>
                      <div className="text-2xs text-slate-400">Outstanding</div>
                      <div className="font-mono font-semibold">{health.verifiedFacts.outstandingBalance}</div>
                    </div>
                    <div>
                      <div className="text-2xs text-slate-400">Overdue inv.</div>
                      <div className="font-mono font-semibold">{health.verifiedFacts.overdueInvoices}</div>
                    </div>
                    <div>
                      <div className="text-2xs text-slate-400">Delivered msgs</div>
                      <div className="font-mono font-semibold">{health.verifiedFacts.deliveredMessages}</div>
                    </div>
                    <div>
                      <div className="text-2xs text-slate-400">Open reminders</div>
                      <div className="font-mono font-semibold">{health.verifiedFacts.openReminders}</div>
                    </div>
                  </div>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {health.factors.map((f, i) => (
                    <div
                      key={i}
                      className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 p-2 text-xs dark:bg-white/[0.03]"
                    >
                      <div>
                        <div className="font-medium text-slate-800 dark:text-slate-200">{f.label}</div>
                        <div className="text-2xs text-slate-500">{f.evidence}</div>
                      </div>
                      <span
                        className={`font-mono text-xs font-semibold ${
                          f.impact >= 0 ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {f.impact >= 0 ? `+${f.impact}` : f.impact}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <Bot className="h-3.5 w-3.5 text-amber-600" />
                  AI Next Best Actions (recommendations only — not executed automatically)
                </div>
                {recommendations.length === 0 ? (
                  <div className="rounded border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500 dark:border-white/10">
                    No urgent actions recommended right now.
                  </div>
                ) : (
                  recommendations.map(rec => (
                    <div
                      key={rec.id}
                      className="surface border-l-4 border-l-amber-400 p-3 text-xs dark:border-l-amber-500"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {rec.recommendedAction}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <StatusBadge tone={rec.urgency === 'urgent' || rec.urgency === 'high' ? 'danger' : 'warning'}>
                            {rec.urgency} urgency
                          </StatusBadge>
                          <StatusBadge tone="neutral">{rec.confidence} confidence</StatusBadge>
                        </div>
                      </div>
                      <p className="mt-1 text-slate-600 dark:text-slate-300">{rec.reason}</p>
                      <div className="mt-1.5 flex flex-wrap gap-3 text-2xs text-slate-400">
                        <span>Evidence: {rec.evidenceQuality}</span>
                        <span>Relevance: {rec.businessRelevance}</span>
                        {rec.supportingRecords.length > 0 && (
                          <span>
                            Records: {rec.supportingRecords.map(r => r.ref).join(', ')}
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <div className="rounded border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500 dark:border-white/10">
              <Activity className="mx-auto mb-1 h-5 w-5 text-slate-400" />
              Unable to load customer health insights.
            </div>
          )}
        </div>
      )}

      {mode === 'notifications' && (
        !loading && rows.length === 0 ? (
          <div className="rounded border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500 dark:border-white/10 dark:text-slate-400">
            No customer notifications or WhatsApp communications have been recorded for this customer yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Purpose / Contract &amp; Assessment</th>
                  <th>Recipient / Channel</th>
                  <th>Prepared</th>
                  <th>Opened</th>
                  <th>Confirmed Sent</th>
                  <th>Provider Delivered</th>
                  <th>Status &amp; Attempts</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(item => {
                  const isBusy = busyId === item.notificationId;
                  const isExpanded = expandedId === item.notificationId;
                  const canRetry =
                    canWrite &&
                    (item.notificationStatus === 'failed' ||
                      item.notificationStatus === 'late_scheduled' ||
                      item.deliveryStatus === 'failed_permanent' ||
                      item.deliveryStatus === 'failed_retryable');
                  return (
                    <React.Fragment key={item.notificationId}>
                      <tr>
                        <td>
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {item.purpose}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-2xs text-slate-500">
                            {item.contractNumber && (
                              <button
                                type="button"
                                className="text-brand-600 hover:underline dark:text-brand-400"
                                onClick={() => {
                                  setCurrentView('contracts');
                                  openContractRecord({
                                    recordId: item.contractId ?? undefined,
                                    recordNumber: item.contractNumber ?? undefined,
                                  });
                                }}
                              >
                                {item.contractNumber}
                              </button>
                            )}
                            {item.assessmentLabel && (
                              <span>
                                {item.assessmentLabel}
                                {item.assessmentDate ? ` (${item.assessmentDate})` : ''}
                              </span>
                            )}
                            {item.lateReason && (
                              <span className="text-amber-700 dark:text-amber-300">
                                Late-scheduled
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="text-xs text-slate-800 dark:text-slate-200">
                            {item.recipientName || 'Customer'}
                          </div>
                          <div className="text-2xs text-slate-500">
                            {item.channel.toUpperCase()}
                            {item.destinationMasked ? ` · ${item.destinationMasked}` : ''}
                          </div>
                        </td>
                        <td className="text-2xs text-slate-600 dark:text-slate-400">
                          {fmtDateTime(item.preparedAt)}
                        </td>
                        <td className="text-2xs text-slate-600 dark:text-slate-400">
                          {fmtDateTime(item.openedAt)}
                        </td>
                        <td className="text-2xs text-slate-600 dark:text-slate-400">
                          {fmtDateTime(item.userConfirmedSentAt)}
                        </td>
                        <td className="text-2xs text-slate-600 dark:text-slate-400">
                          {fmtDateTime(item.confirmedDeliveredAt)}
                        </td>
                        <td>
                          <DeliveryStatusBadge
                            status={item.deliveryStatus}
                            isPermanent={item.isPermanentFailure}
                          />
                          <div className="mt-0.5 text-2xs text-slate-500">
                            Attempts: {item.attemptCount}/{item.maxAttempts}
                            {item.failureReason && (
                              <span className="block text-rose-600 dark:text-rose-400">
                                {item.failureReason}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1">
                            {item.deliveryId &&
                              isSafeWhatsAppUrl(item.whatsappUrl) &&
                              (item.deliveryStatus === 'prepared' || item.deliveryStatus === 'opened') && (
                                <a
                                  href={item.whatsappUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn-secondary inline-flex items-center gap-1 h-7 px-2 text-2xs"
                                  onClick={() => {
                                    if (canWrite && item.deliveryId) {
                                      void handleMarkOpened(item.deliveryId, item.notificationId);
                                    }
                                  }}
                                >
                                  <ExternalLink className="h-3 w-3" /> Send via WhatsApp
                                </a>
                              )}
                            {canWrite &&
                              item.deliveryId &&
                              (item.deliveryStatus === 'prepared' || item.deliveryStatus === 'opened') && (
                                <button
                                  type="button"
                                  className="btn-secondary h-7 px-2 text-2xs"
                                  disabled={isBusy}
                                  onClick={() => void handleConfirmSent(item.deliveryId!, item.notificationId)}
                                >
                                  Confirm Sent
                                </button>
                              )}
                            {canWrite &&
                              item.deliveryId &&
                              item.deliveryStatus === 'user_confirmed_sent' && (
                                <button
                                  type="button"
                                  className="btn-secondary h-7 px-2 text-2xs"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleConfirmDelivered(item.deliveryId!, item.notificationId)
                                  }
                                >
                                  Mark Delivered
                                </button>
                              )}
                            {canRetry && (
                              <button
                                type="button"
                                className="btn-primary inline-flex items-center gap-1 h-7 px-2 text-2xs"
                                disabled={isBusy}
                                onClick={() => void handleRetry(item.notificationId)}
                              >
                                <RotateCcw className="h-3 w-3" /> Retry
                              </button>
                            )}
                            {item.attemptHistory.length > 0 && (
                              <button
                                type="button"
                                className="btn-secondary h-7 px-2 text-2xs"
                                onClick={() =>
                                  setExpandedId(isExpanded ? null : item.notificationId)
                                }
                              >
                                {isExpanded ? 'Hide log' : `History (${item.attemptHistory.length})`}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={8} className="bg-slate-50/70 dark:bg-white/[0.02] p-3">
                            {item.lateReason && (
                              <div className="mb-2 text-xs text-amber-700 dark:text-amber-300">
                                <strong>Late-scheduling note:</strong> {item.lateReason}
                              </div>
                            )}
                            <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1">
                              Retry &amp; Delivery Attempt History
                            </div>
                            <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300">
                              {item.attemptHistory.map(a => (
                                <li key={`${a.attempt}-${a.at}`} className="flex flex-wrap gap-3">
                                  <span className="font-mono">#{a.attempt}</span>
                                  <span>{fmtDateTime(a.at)}</span>
                                  <span className="font-semibold">{a.outcome}</span>
                                  <span className="text-slate-500">via {a.provider}</span>
                                  {a.providerRef && (
                                    <span className="font-mono text-2xs text-slate-500">
                                      ref: {a.providerRef}
                                    </span>
                                  )}
                                  {a.errorReason && (
                                    <span className="text-rose-600 dark:text-rose-400">
                                      {a.errorCode ? `[${a.errorCode}] ` : ''}
                                      {a.errorReason}
                                    </span>
                                  )}
                                  {a.nextRetryAt && (
                                    <span className="text-slate-500">
                                      next retry: {fmtDateTime(a.nextRetryAt)}
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  );
};
