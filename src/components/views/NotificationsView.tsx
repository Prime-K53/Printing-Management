import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  Lock,
  Mail,
  MailOpen,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import {
  isSafeWhatsAppUrl,
  notificationApi,
  NotificationCategory,
  NotificationChannel,
  NotificationItem,
  NotificationPriority,
  NotificationRuleItem,
  NOTIFICATIONS_UPDATED_EVENT,
  UnreadCounts,
} from '../../services/notificationApi';
import {
  OPEN_VIEW_TAB_EVENT,
  consumePendingViewTabTarget,
  openBillRecord,
  openContractRecord,
  openCustomerRecord,
  openExamRecord,
  openInventoryRecord,
  openInvoiceRecord,
  type ViewTabTarget,
} from '../../services/recordNavigation';
import { parseWorkspaceLocation } from '../../routing/workspaceRoutes';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  PageHeader,
  PageShell,
  formatCompactTxnDate,
  type CompactAmountTone,
  type CompactStatusTone,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

type CentreTab = 'inbox' | 'all' | 'failed' | 'whatsapp' | 'rules';

const CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'All categories' },
  { value: 'assessment', label: 'Assessment' },
  { value: 'contract', label: 'Contract' },
  { value: 'payment', label: 'Payment' },
  { value: 'billing', label: 'Billing' },
  { value: 'inventory', label: 'Inventory' },
  { value: 'purchasing', label: 'Purchasing' },
  { value: 'production', label: 'Production' },
  { value: 'delivery', label: 'Delivery' },
  { value: 'system', label: 'System' },
];

const PRIORITY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'All priorities' },
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low' },
];

const PRIORITY_BADGE: Record<NotificationPriority, string> = {
  urgent: 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  high: 'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  normal: 'bg-brand-50 text-brand-700 border border-brand-200 dark:bg-brand-500/15 dark:text-brand-300 dark:border-brand-500/30',
  low: 'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-white/10 dark:text-slate-300 dark:border-white/10',
};

const STATUS_BADGE: Record<string, string> = {
  scheduled: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300',
  late_scheduled: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  queued: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
  processing: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
  prepared: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  sent: 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300',
  delivered: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  failed: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  cancelled: 'bg-slate-100 text-slate-500 dark:bg-white/5 dark:text-slate-400',
  superseded: 'bg-slate-100 text-slate-500 dark:bg-white/5 dark:text-slate-400',
  skipped: 'bg-slate-100 text-slate-500 dark:bg-white/5 dark:text-slate-400',
};

function fmtDateTime(val: string | null | undefined): string {
  if (!val) return '—';
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return val;
  return dt.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDeliveryLabel(status: string): string {
  switch (status) {
    case 'prepared':
      return 'Prepared (awaiting send)';
    case 'opened':
      return 'WhatsApp opened (not confirmed sent)';
    case 'user_confirmed_sent':
      return 'User-confirmed sent';
    case 'confirmed_delivered':
      return 'Provider-confirmed delivered';
    case 'failed_retryable':
      return 'Failed (retry scheduled)';
    case 'failed_permanent':
      return 'Failed (permanent)';
    case 'cancelled':
      return 'Cancelled';
    case 'processing':
      return 'Processing';
    default:
      return 'Pending';
  }
}

export const NotificationsView: React.FC = () => {
  const { hasPermission } = useAuth();
  const { setCurrentView } = useAccounting();
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;

  const canRead = hasPermission('notifications:read');
  const canWrite = hasPermission('notifications:write');
  const canManageRules = hasPermission('notifications:manage_rules');

  const [tab, setTab] = useState<CentreTab>(() => {
    const pending = consumePendingViewTabTarget('notifications');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqTab = pending?.tab ?? urlQuery?.tab;
    if (
      reqTab === 'inbox' ||
      reqTab === 'all' ||
      reqTab === 'failed' ||
      reqTab === 'whatsapp' ||
      reqTab === 'rules'
    ) {
      return reqTab;
    }
    return 'inbox';
  });
  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState('');
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(() => {
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    return urlQuery?.filter === 'unread';
  });

  useEffect(() => {
    const onTab = (e: Event) => {
      const detail = (e as CustomEvent<ViewTabTarget>).detail;
      if (!detail || detail.view !== 'notifications') return;
      if (
        detail.tab === 'inbox' ||
        detail.tab === 'all' ||
        detail.tab === 'failed' ||
        detail.tab === 'whatsapp' ||
        detail.tab === 'rules'
      ) {
        setTab(detail.tab);
      }
      if (detail.filter === 'unread') {
        setUnreadOnly(true);
      }
    };
    window.addEventListener(OPEN_VIEW_TAB_EVENT, onTab);
    return () => window.removeEventListener(OPEN_VIEW_TAB_EVENT, onTab);
  }, []);

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<UnreadCounts>({ unread: 0, failed: 0, preparedWhatsApp: 0 });
  const [selected, setSelected] = useState<NotificationItem | null>(null);

  const [rules, setRules] = useState<NotificationRuleItem[]>([]);
  const [editingRule, setEditingRule] = useState<NotificationRuleItem | null>(null);
  const [ruleDraft, setRuleDraft] = useState<{
    isEnabled: boolean;
    offsetDays: number;
    sendTimeLocal: string;
    channel: NotificationChannel;
    priority: NotificationPriority;
    recipientStrategy: string;
    templateTitle: string;
    templateBody: string;
    confirmProtectedOverride: boolean;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const [listRes, countRes] = await Promise.all([
        notificationApi.list({
          category: category || undefined,
          priority: priority || undefined,
          search: search.trim() || undefined,
          unreadOnly: tab === 'inbox' ? unreadOnly : undefined,
          failedOnly: tab === 'failed' ? true : undefined,
          channel: tab === 'whatsapp' ? 'whatsapp' : undefined,
          limit: 100,
        }),
        notificationApi.unreadCount(),
      ]);
      setItems(listRes.items);
      setTotal(listRes.total);
      setCounts(countRes);
      if (selected) {
        const refreshed = listRes.items.find(i => i.id === selected.id);
        if (refreshed) setSelected(refreshed);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load notifications');
    } finally {
      setLoading(false);
    }
  }, [canRead, category, priority, search, tab, unreadOnly, selected?.id]);

  const loadRules = useCallback(async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const list = await notificationApi.listRules();
      setRules(list);
    } catch (err: any) {
      setError(err?.message || 'Unable to load notification rules');
    } finally {
      setLoading(false);
    }
  }, [canRead]);

  useEffect(() => {
    if (tab === 'rules') {
      void loadRules();
    } else {
      void loadNotifications();
    }
  }, [tab, loadNotifications, loadRules]);

  useEffect(() => {
    const handler = () => {
      if (tab !== 'rules') void loadNotifications();
    };
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, handler);
    return () => window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, handler);
  }, [tab, loadNotifications]);

  if (!canRead) {
    return (
      <PageShell>
        <div className="surface p-6 text-center">
          <Lock className="mx-auto mb-2 h-6 w-6 text-slate-400" />
          <h2 className="section-title">Access Restricted</h2>
          <p className="mt-1 text-xs text-slate-500">
            You do not have permission to view the Notification Centre.
          </p>
        </div>
      </PageShell>
    );
  }

  const navigateToRelatedRecord = (item: NotificationItem) => {
    if (item.contractId) {
      setCurrentView('contracts');
      openContractRecord({
        recordId: item.contractId,
        recordNumber:
          typeof item.metadata?.contractNumber === 'string'
            ? item.metadata.contractNumber
            : undefined,
      });
      return;
    }
    if (item.entityType === 'invoice' && item.entityId) {
      setCurrentView('invoices');
      openInvoiceRecord({ invoiceId: item.entityId, tab: 'invoices', mode: 'workspace' });
      return;
    }
    if (item.entityType === 'bill' && item.entityId) {
      setCurrentView('bills');
      openBillRecord({ billId: item.entityId, tab: 'bills' });
      return;
    }
    if (item.entityType === 'purchase_order' && item.entityId) {
      setCurrentView('purchase-orders');
      openBillRecord({ poId: item.entityId, tab: 'purchaseOrders' });
      return;
    }
    if (item.entityType === 'inventory_item' && item.entityId) {
      setCurrentView('inventory');
      openInventoryRecord({ recordId: item.entityId });
      return;
    }
    if (item.entityType === 'exam_batch' && item.entityId) {
      setCurrentView('examinations');
      openExamRecord({ recordId: item.entityId });
      return;
    }
    if (item.customerId) {
      setCurrentView('customers');
      openCustomerRecord(item.customerId);
    }
  };

  const handleToggleRead = async (item: NotificationItem) => {
    setBusyAction(true);
    setError(null);
    try {
      if (item.isRead) {
        await notificationApi.markUnread(item.id);
      } else {
        await notificationApi.markRead(item.id);
      }
      await loadNotifications();
      if (selected?.id === item.id) {
        setSelected({ ...item, isRead: !item.isRead });
      }
    } catch (err: any) {
      setError(err?.message || 'Could not update read status');
    } finally {
      setBusyAction(false);
    }
  };

  const handleMarkAllRead = async () => {
    setBusyAction(true);
    setError(null);
    try {
      const res = await notificationApi.markAllRead();
      setNotice(`Marked ${res.marked} notification${res.marked === 1 ? '' : 's'} as read.`);
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Could not mark all notifications as read');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRetry = async (item: NotificationItem) => {
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await notificationApi.retry(item.id);
      setSelected(updated);
      setNotice(`Retry processed for notification #${item.id} (status: ${updated.status}).`);
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Retry failed');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCancel = async (item: NotificationItem) => {
    setBusyAction(true);
    setError(null);
    try {
      const updated = await notificationApi.cancel(item.id, 'cancelled_from_notification_centre');
      setSelected(updated);
      setNotice(`Notification #${item.id} cancelled.`);
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Cancel failed');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeliveryAction = async (
    deliveryId: number,
    action: 'opened' | 'confirm-sent' | 'confirm-delivered'
  ) => {
    setBusyAction(true);
    setError(null);
    try {
      if (action === 'opened') await notificationApi.markDeliveryOpened(deliveryId);
      else if (action === 'confirm-sent') await notificationApi.confirmDeliverySent(deliveryId);
      else await notificationApi.confirmDeliveryDelivered(deliveryId);
      if (selected) {
        const refreshed = await notificationApi.getById(selected.id);
        setSelected(refreshed);
      }
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Could not update delivery status');
    } finally {
      setBusyAction(false);
    }
  };

  const handleReconcile = async (processDue: boolean) => {
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      await notificationApi.reconcile(processDue);
      setNotice(
        processDue
          ? 'Reconciled contract assessment schedules and processed due notifications.'
          : 'Reconciled contract assessment reminder schedules.'
      );
      await loadNotifications();
    } catch (err: any) {
      setError(err?.message || 'Reconciliation failed');
    } finally {
      setBusyAction(false);
    }
  };

  const startEditRule = (rule: NotificationRuleItem) => {
    setEditingRule(rule);
    setRuleDraft({
      isEnabled: rule.isEnabled,
      offsetDays: rule.offsetDays,
      sendTimeLocal: rule.sendTimeLocal,
      channel: rule.channel,
      priority: rule.priority,
      recipientStrategy: rule.recipientStrategy,
      templateTitle: rule.templateTitle,
      templateBody: rule.templateBody,
      confirmProtectedOverride: false,
    });
  };

  const saveRule = async () => {
    if (!editingRule || !ruleDraft) return;
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      await notificationApi.updateRule(editingRule.id, ruleDraft);
      setNotice(`Saved notification rule "${editingRule.name}".`);
      setEditingRule(null);
      setRuleDraft(null);
      await loadRules();
    } catch (err: any) {
      setError(err?.message || 'Failed to update rule');
    } finally {
      setBusyAction(false);
    }
  };

  const getCompactStatusTone = (status: string): CompactStatusTone => {
    if (status === 'sent' || status === 'delivered') return 'paid';
    if (
      status === 'scheduled' ||
      status === 'late_scheduled' ||
      status === 'queued' ||
      status === 'processing' ||
      status === 'prepared'
    ) {
      return 'open';
    }
    if (status === 'failed') return 'danger';
    return 'neutral';
  };

  const getCompactAmountTone = (item: NotificationItem): CompactAmountTone => {
    if (item.priority === 'urgent') return 'danger';
    if (item.priority === 'high') return 'open';
    return 'neutral';
  };

  const renderItemActions = (item: NotificationItem) => {
    const canRetry = canWrite && (item.status === 'failed' || item.status === 'late_scheduled');
    return (
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="btn-secondary h-7 px-2 text-2xs"
          aria-label={item.isRead ? 'Mark as unread' : 'Mark as read'}
          title={item.isRead ? 'Mark as unread' : 'Mark as read'}
          disabled={busyAction}
          onClick={() => void handleToggleRead(item)}
        >
          {item.isRead ? <Mail className="h-3 w-3" /> : <MailOpen className="h-3 w-3" />}
        </button>
        {(item.contractId || item.customerId || item.entityId) && (
          <button
            type="button"
            className="btn-secondary h-7 px-2 text-2xs"
            onClick={() => navigateToRelatedRecord(item)}
          >
            Open
          </button>
        )}
        {canRetry && (
          <button
            type="button"
            className="btn-primary inline-flex items-center gap-1 h-7 px-2 text-2xs"
            disabled={busyAction}
            onClick={() => void handleRetry(item)}
          >
            <RotateCcw className="h-3 w-3" /> Retry
          </button>
        )}
      </div>
    );
  };

  return (
    <PageShell>
      <PageHeader
        title="Notification Centre"
        subtitle="Internal ERP alerts, 14-day assessment reminders, and WhatsApp delivery tracking"
        icon={<Bell className="h-4 w-4" strokeWidth={1.75} />}
        actions={
          <>
            {tab !== 'rules' && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction || counts.unread === 0}
                onClick={() => void handleMarkAllRead()}
                icon={<CheckCheck className="h-3.5 w-3.5" strokeWidth={1.75} />}
              >
                Mark all read ({counts.unread})
              </Button>
            )}
            {canManageRules && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => void handleReconcile(true)}
                icon={<Clock className="h-3.5 w-3.5" strokeWidth={1.75} />}
              >
                Sync &amp; Run Due
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => void (tab === 'rules' ? loadRules() : loadNotifications())}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} />}
            >
              Refresh
            </Button>
          </>
        }
      />

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-1 dark:border-slate-800">
        <nav className="flex items-center gap-1" role="tablist" aria-label="Notification sections">
          {(
            [
              { id: 'inbox', label: 'Inbox', badge: counts.unread },
              { id: 'whatsapp', label: 'Customer WhatsApp', badge: counts.preparedWhatsApp },
              { id: 'failed', label: 'Failed Queue', badge: counts.failed },
              { id: 'all', label: 'All History', badge: null },
              { id: 'rules', label: 'Notification Rules', badge: null },
            ] as const
          ).map(t => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium transition-colors ${
                tab === t.id
                  ? 'border-brand-600 text-brand-700 dark:border-brand-400 dark:text-brand-300'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
              onClick={() => {
                setTab(t.id);
                setSelected(null);
              }}
            >
              {t.id === 'rules' && <Settings className="h-3.5 w-3.5" />}
              {t.label}
              {t.badge != null && t.badge > 0 && (
                <span
                  className={`rounded px-1.5 py-0.25 text-2xs font-semibold tabular-nums ${
                    t.id === 'failed'
                      ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                      : 'bg-brand-50 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300'
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </nav>
      </div>

      {/* Feedback banners */}
      {(error || notice) && (
        <div className="space-y-1.5">
          {error && (
            <div
              role="alert"
              className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
            >
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
              {notice}
            </div>
          )}
        </div>
      )}

      {/* Body */}
      <div>
        {tab === 'rules' ? (
          <div className="space-y-4">
            <div className="overflow-x-auto rounded border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Category</th>
                    <th>Channel</th>
                    <th>Timing</th>
                    <th>Priority</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map(rule => (
                    <tr key={rule.id}>
                      <td>
                        <div className="flex items-center gap-1.5 font-medium text-slate-900 dark:text-slate-100">
                          {rule.isSystemProtected && (
                            <span title="Protected default business rule">
                              <Lock className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                            </span>
                          )}
                          {rule.name}
                        </div>
                        {rule.description && (
                          <div className="text-2xs text-slate-500 max-w-md">{rule.description}</div>
                        )}
                      </td>
                      <td className="capitalize text-xs">{rule.category}</td>
                      <td className="uppercase text-2xs font-medium">{rule.channel}</td>
                      <td className="text-xs font-mono tabular-nums">
                        {rule.offsetDays === 0
                          ? 'Immediate'
                          : `${Math.abs(rule.offsetDays)}d ${rule.offsetDays < 0 ? 'before' : 'after'} @ ${rule.sendTimeLocal}`}
                      </td>
                      <td>
                        <span className={`rounded px-1.5 py-0.5 text-2xs font-semibold capitalize ${PRIORITY_BADGE[rule.priority]}`}>
                          {rule.priority}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`rounded px-1.5 py-0.5 text-2xs font-semibold ${
                            rule.isEnabled
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : 'bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-400'
                          }`}
                        >
                          {rule.isEnabled ? 'Enabled' : 'Disabled'}
                        </span>
                      </td>
                      <td>
                        {canManageRules ? (
                          <button
                            type="button"
                            className="btn-secondary h-7 px-2 text-2xs"
                            onClick={() => startEditRule(rule)}
                          >
                            Configure
                          </button>
                        ) : (
                          <span className="text-2xs text-slate-400">Admin only</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {editingRule && ruleDraft && (
              <div className="rounded border border-slate-200 bg-white p-4 space-y-3 dark:border-white/10 dark:bg-slate-900">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Configure Rule: {editingRule.name}
                  </h3>
                  <button
                    type="button"
                    className="btn-secondary h-7 px-2 text-2xs"
                    onClick={() => {
                      setEditingRule(null);
                      setRuleDraft(null);
                    }}
                  >
                    Close
                  </button>
                </div>

                {editingRule.isSystemProtected && (
                  <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                    Protected default business rule. Ordinary users cannot modify or disable this rule.
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <label className="text-xs space-y-1">
                    <span className="block font-medium text-slate-700 dark:text-slate-300">Channel</span>
                    <select
                      className="app-input"
                      value={ruleDraft.channel}
                      onChange={e =>
                        setRuleDraft({ ...ruleDraft, channel: e.target.value as NotificationChannel })
                      }
                    >
                      <option value="internal">Internal ERP</option>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="both">Both</option>
                    </select>
                  </label>
                  <label className="text-xs space-y-1">
                    <span className="block font-medium text-slate-700 dark:text-slate-300">Priority</span>
                    <select
                      className="app-input"
                      value={ruleDraft.priority}
                      onChange={e =>
                        setRuleDraft({ ...ruleDraft, priority: e.target.value as NotificationPriority })
                      }
                    >
                      <option value="low">Low</option>
                      <option value="normal">Normal</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </select>
                  </label>
                  <label className="text-xs space-y-1">
                    <span className="block font-medium text-slate-700 dark:text-slate-300">
                      Offset (calendar days)
                    </span>
                    <input
                      type="number"
                      className="app-input font-mono"
                      value={ruleDraft.offsetDays}
                      onChange={e =>
                        setRuleDraft({ ...ruleDraft, offsetDays: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label className="text-xs space-y-1">
                    <span className="block font-medium text-slate-700 dark:text-slate-300">
                      Local send time (HH:MM)
                    </span>
                    <input
                      type="text"
                      className="app-input font-mono"
                      value={ruleDraft.sendTimeLocal}
                      onChange={e =>
                        setRuleDraft({ ...ruleDraft, sendTimeLocal: e.target.value })
                      }
                    />
                  </label>
                </div>

                <label className="block text-xs space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Title Template</span>
                  <input
                    type="text"
                    className="app-input"
                    value={ruleDraft.templateTitle}
                    onChange={e => setRuleDraft({ ...ruleDraft, templateTitle: e.target.value })}
                  />
                </label>

                <label className="block text-xs space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Message Template</span>
                  <textarea
                    rows={3}
                    className="app-input h-auto py-2"
                    value={ruleDraft.templateBody}
                    onChange={e => setRuleDraft({ ...ruleDraft, templateBody: e.target.value })}
                  />
                </label>

                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={ruleDraft.isEnabled}
                      onChange={e =>
                        setRuleDraft({
                          ...ruleDraft,
                          isEnabled: e.target.checked,
                          confirmProtectedOverride: false,
                        })
                      }
                    />
                    Rule enabled
                  </label>
                  {editingRule.isSystemProtected && !ruleDraft.isEnabled && (
                    <label className="inline-flex items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
                      <input
                        type="checkbox"
                        checked={ruleDraft.confirmProtectedOverride}
                        onChange={e =>
                          setRuleDraft({ ...ruleDraft, confirmProtectedOverride: e.target.checked })
                        }
                      />
                      Confirm disabling protected 14-day assessment reminder
                    </label>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    className="btn-secondary h-8 px-3 text-xs"
                    onClick={() => {
                      setEditingRule(null);
                      setRuleDraft(null);
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-primary h-8 px-3 text-xs"
                    disabled={
                      busyAction ||
                      (editingRule.isSystemProtected &&
                        !ruleDraft.isEnabled &&
                        !ruleDraft.confirmProtectedOverride)
                    }
                    onClick={() => void saveRule()}
                  >
                    Save Rule
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* List Column */}
            <div className={selected ? 'lg:col-span-7 space-y-3' : 'lg:col-span-12 space-y-3'}>
              {/* Filters */}
              <div className="flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-white p-2.5 dark:border-white/10 dark:bg-slate-900">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    className="app-input pl-8"
                    placeholder="Search notifications, customers, contracts..."
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />
                </div>
                <select
                  aria-label="Filter by category"
                  className="app-input w-40"
                  value={category}
                  onChange={e => setCategory(e.target.value as NotificationCategory | '')}
                >
                  {CATEGORY_OPTIONS.map(o => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by priority"
                  className="app-input w-36"
                  value={priority}
                  onChange={e => setPriority(e.target.value)}
                >
                  {PRIORITY_OPTIONS.map(o => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {tab === 'inbox' && (
                  <label className="inline-flex items-center gap-1.5 px-2 text-xs text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={unreadOnly}
                      onChange={e => setUnreadOnly(e.target.checked)}
                    />
                    Unread only
                  </label>
                )}
                <span className="ml-auto text-2xs text-slate-500 tabular-nums">
                  {total} record{total === 1 ? '' : 's'}
                </span>
              </div>

              {/* Table */}
              {isCompactCardLayout ? (
                items.length === 0 && !loading ? (
                  <div className="rounded border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-slate-900">
                    No notifications match the current filters.
                  </div>
                ) : (
                  <div className="compact-txn-list">
                    {items.map(item => {
                      const isSelected = selected?.id === item.id;
                      return (
                        <CompactTransactionCard
                          key={item.id}
                          recordId={`notification-${item.id}`}
                          selected={isSelected}
                          onClick={() => setSelected(item)}
                          primaryId={
                            <>
                              {!item.isRead && (
                                <span
                                  aria-label="Unread"
                                  className="mr-1.5 inline-block h-2 w-2 rounded-full bg-brand-600 align-middle"
                                />
                              )}
                              {item.title}
                            </>
                          }
                          badge={
                            <CompactStatusPill tone={getCompactStatusTone(item.status)}>
                              {item.status.replace(/_/g, ' ')}
                            </CompactStatusPill>
                          }
                          amount={`${item.priority} priority`}
                          amountTone={getCompactAmountTone(item)}
                          subtitle={`${item.recipientName ? `${item.recipientName} · ` : ''}${item.channel.toUpperCase()}`}
                          meta={
                            <CompactTxnMeta
                              items={[
                                formatCompactTxnDate(item.dueDate ? item.scheduledFor : item.createdAt),
                                item.category,
                                item.assessmentDate ? `Assessment ${item.assessmentDate}` : null,
                              ]}
                            />
                          }
                          actions={renderItemActions(item)}
                        />
                      );
                    })}
                  </div>
                )
              ) : (
              <div className="overflow-x-auto rounded border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
                {items.length === 0 && !loading ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No notifications match the current filters.
                  </div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Notification</th>
                        <th>Category</th>
                        <th>Priority</th>
                        <th>Status</th>
                        <th>Scheduled / Created</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map(item => {
                        const isSelected = selected?.id === item.id;
                        return (
                          <tr
                            key={item.id}
                            className={`cursor-pointer ${
                              isSelected
                                ? 'bg-brand-50/70 dark:bg-brand-500/10'
                                : !item.isRead
                                  ? 'font-medium bg-white dark:bg-slate-900'
                                  : 'bg-slate-50/40 text-slate-600 dark:bg-slate-900/60 dark:text-slate-400'
                            }`}
                            onClick={() => setSelected(item)}
                          >
                            <td>
                              <div className="flex items-start gap-2">
                                {!item.isRead && (
                                  <span
                                    className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-600"
                                    aria-label="Unread"
                                  />
                                )}
                                <div>
                                  <div className="text-xs text-slate-900 dark:text-slate-100">
                                    {item.title}
                                  </div>
                                  <div className="text-2xs text-slate-500 line-clamp-1">
                                    {item.recipientName ? `${item.recipientName} · ` : ''}
                                    {item.channel.toUpperCase()}
                                    {item.assessmentDate ? ` · Assessment ${item.assessmentDate}` : ''}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="capitalize text-2xs">{item.category}</td>
                            <td>
                              <span
                                className={`rounded px-1.5 py-0.5 text-2xs font-semibold capitalize ${PRIORITY_BADGE[item.priority]}`}
                              >
                                {item.priority}
                              </span>
                            </td>
                            <td>
                              <span
                                className={`rounded px-1.5 py-0.5 text-2xs font-semibold ${
                                  STATUS_BADGE[item.status] || STATUS_BADGE.scheduled
                                }`}
                              >
                                {item.status.replace(/_/g, ' ')}
                              </span>
                            </td>
                            <td className="text-2xs text-slate-500 tabular-nums">
                              {fmtDateTime(item.dueDate ? item.scheduledFor : item.createdAt)}
                            </td>
                            <td onClick={e => e.stopPropagation()}>{renderItemActions(item)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
              )}
            </div>

            {/* Detail Column */}
            {selected && (
              <div className="lg:col-span-5 rounded border border-slate-200 bg-white p-4 space-y-4 dark:border-white/10 dark:bg-slate-900">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      <span
                        className={`rounded px-1.5 py-0.5 text-2xs font-semibold capitalize ${PRIORITY_BADGE[selected.priority]}`}
                      >
                        {selected.priority}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-2xs font-semibold ${
                          STATUS_BADGE[selected.status] || STATUS_BADGE.scheduled
                        }`}
                      >
                        {selected.status.replace(/_/g, ' ')}
                      </span>
                      <span className="text-2xs uppercase text-slate-500">{selected.category}</span>
                    </div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {selected.title}
                    </h2>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary h-7 px-2 text-2xs"
                    onClick={() => setSelected(null)}
                  >
                    Close
                  </button>
                </div>

                <div className="rounded bg-slate-50 p-3 text-xs text-slate-800 whitespace-pre-wrap dark:bg-white/[0.03] dark:text-slate-200">
                  {selected.message}
                </div>

                {selected.lateReason && (
                  <div className="rounded border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                    <strong>Late-scheduling explanation:</strong> {selected.lateReason}
                  </div>
                )}

                {selected.cancelReason && (
                  <div className="rounded border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-400">
                    <strong>Cancelled / superseded reason:</strong> {selected.cancelReason}
                  </div>
                )}

                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-2xs text-slate-500">Recipient</dt>
                    <dd className="font-medium">{selected.recipientName || selected.recipientRole || 'Staff'}</dd>
                  </div>
                  <div>
                    <dt className="text-2xs text-slate-500">Channel</dt>
                    <dd className="uppercase">{selected.channel}</dd>
                  </div>
                  <div>
                    <dt className="text-2xs text-slate-500">Scheduled For ({selected.timezone})</dt>
                    <dd>{fmtDateTime(selected.scheduledFor)}</dd>
                  </div>
                  <div>
                    <dt className="text-2xs text-slate-500">Created</dt>
                    <dd>{fmtDateTime(selected.createdAt)}</dd>
                  </div>
                  {selected.assessmentDate && (
                    <div>
                      <dt className="text-2xs text-slate-500">Assessment Date</dt>
                      <dd className="font-mono">{selected.assessmentDate} (v{selected.scheduleVersion})</dd>
                    </div>
                  )}
                  {selected.dueDate && (
                    <div>
                      <dt className="text-2xs text-slate-500">Reminder Due Date</dt>
                      <dd className="font-mono">{selected.dueDate}</dd>
                    </div>
                  )}
                </dl>

                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-white/10">
                  <button
                    type="button"
                    className="btn-secondary h-8 px-2.5 text-xs"
                    disabled={busyAction}
                    onClick={() => void handleToggleRead(selected)}
                  >
                    {selected.isRead ? 'Mark Unread' : 'Mark Read'}
                  </button>
                  {(selected.contractId || selected.customerId || selected.entityId) && (
                    <button
                      type="button"
                      className="btn-secondary h-8 px-2.5 text-xs"
                      onClick={() => navigateToRelatedRecord(selected)}
                    >
                      Open Related Record
                    </button>
                  )}
                  {canWrite &&
                    (selected.status === 'failed' || selected.status === 'late_scheduled') && (
                      <button
                        type="button"
                        className="btn-primary inline-flex items-center gap-1 h-8 px-2.5 text-xs"
                        disabled={busyAction}
                        onClick={() => void handleRetry(selected)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {selected.status === 'late_scheduled' ? 'Send Reminder Now' : 'Retry Delivery'}
                      </button>
                    )}
                  {canWrite &&
                    ['scheduled', 'late_scheduled', 'queued', 'failed', 'prepared'].includes(
                      selected.status
                    ) && (
                      <button
                        type="button"
                        className="btn-secondary inline-flex items-center gap-1 h-8 px-2.5 text-xs text-rose-600 dark:text-rose-400"
                        disabled={busyAction}
                        onClick={() => void handleCancel(selected)}
                      >
                        <XCircle className="h-3.5 w-3.5" /> Cancel
                      </button>
                    )}
                </div>

                {/* Deliveries & honest WhatsApp lifecycle */}
                <div className="border-t border-slate-100 pt-3 space-y-2 dark:border-white/10">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Delivery Lifecycle &amp; Attempts
                  </h3>
                  {(selected.deliveries || []).length === 0 ? (
                    <p className="text-xs text-slate-500">No delivery records yet.</p>
                  ) : (
                    (selected.deliveries || []).map(del => (
                      <div
                        key={del.id}
                        className="rounded border border-slate-200 p-3 space-y-2 text-xs dark:border-white/10"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold uppercase">{del.channel}</span>
                          <span className="text-2xs font-medium text-slate-600 dark:text-slate-300">
                            {formatDeliveryLabel(del.deliveryStatus)}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 text-2xs text-slate-600 dark:text-slate-400">
                          <div>Destination: {del.destinationMasked || '—'}</div>
                          <div>Attempts: {del.attemptCount}/{del.maxAttempts}</div>
                          <div>Prepared: {fmtDateTime(del.preparedAt)}</div>
                          <div>Opened: {fmtDateTime(del.openedAt)}</div>
                          <div>Confirmed Sent: {fmtDateTime(del.userConfirmedSentAt)}</div>
                          <div>Delivered: {fmtDateTime(del.confirmedDeliveredAt)}</div>
                        </div>
                        {del.failureReason && (
                          <div className="flex items-start gap-1.5 text-2xs text-rose-600 dark:text-rose-400">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                            <span>
                              {del.failureCode ? `[${del.failureCode}] ` : ''}
                              {del.failureReason}
                              {del.nextRetryAt ? ` · Next retry: ${fmtDateTime(del.nextRetryAt)}` : ''}
                            </span>
                          </div>
                        )}
                        {del.channel === 'whatsapp' &&
                          (del.deliveryStatus === 'prepared' || del.deliveryStatus === 'opened') && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              {isSafeWhatsAppUrl(del.whatsappUrl) && (
                                <a
                                  href={del.whatsappUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn-secondary inline-flex items-center gap-1 h-7 px-2 text-2xs"
                                  onClick={() => {
                                    if (canWrite) void handleDeliveryAction(del.id, 'opened');
                                  }}
                                >
                                  <ExternalLink className="h-3 w-3" /> Send via WhatsApp
                                </a>
                              )}
                              {canWrite && (
                                <button
                                  type="button"
                                  className="btn-primary inline-flex items-center gap-1 h-7 px-2 text-2xs"
                                  disabled={busyAction}
                                  onClick={() => void handleDeliveryAction(del.id, 'confirm-sent')}
                                >
                                  <Check className="h-3 w-3" /> Confirm Sent
                                </button>
                              )}
                            </div>
                          )}
                        {del.channel === 'whatsapp' &&
                          canWrite &&
                          del.deliveryStatus === 'user_confirmed_sent' && (
                            <button
                              type="button"
                              className="btn-secondary inline-flex items-center gap-1 h-7 px-2 text-2xs"
                              disabled={busyAction}
                              onClick={() => void handleDeliveryAction(del.id, 'confirm-delivered')}
                            >
                              <CheckCheck className="h-3 w-3" /> Confirm Provider Delivered
                            </button>
                          )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </PageShell>
  );
};
