import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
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
import { openContractRecord } from '../../services/recordNavigation';

interface CustomerCommunicationHistoryPanelProps {
  customerId: number;
  customerName?: string;
}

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

  const [rows, setRows] = useState<CustomerCommunicationHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const load = useCallback(async () => {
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

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onUpdate = () => void load();
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdate);
  }, [load]);

  const handleRetry = async (notificationId: number) => {
    setBusyId(notificationId);
    setError(null);
    try {
      await notificationApi.retry(notificationId);
      await load();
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
      await load();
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
      await load();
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
      await load();
    } catch (err: any) {
      setError(err?.message || 'Could not confirm delivery');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-brand-600 dark:text-brand-400" />
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Communication History
          </h4>
          <span className="text-xs text-slate-500">({rows.length})</span>
        </div>
        <button
          type="button"
          className="btn-secondary inline-flex items-center gap-1.5 h-8 px-2.5 text-xs"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {!loading && rows.length === 0 ? (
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
      )}
    </div>
  );
};
