import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  AlertTriangle,
  Check,
  CheckCheck,
  Info,
  Loader2,
  RotateCw,
  Search,
  WifiOff,
  X,
} from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { useAuth } from '../../../context/AuthContext';
import { financeControlsApi, type DashboardAlerts } from '../../../services/financeControlsApi';
import { ACCOUNTING_UPDATED_EVENT } from '../../../services/accountingApi';
import {
  notificationApi,
  NotificationItem,
  NOTIFICATIONS_UPDATED_EVENT,
  UnreadCounts,
} from '../../../services/notificationApi';
import { openContractRecord, openCustomerRecord, openInvoiceRecord } from '../../../services/recordNavigation';
import { formatCurrency } from '../../../utils/currency';
import { DropdownPanel } from './DropdownPanel';

interface NotificationsBellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type BellTab = 'notifications' | 'alerts';

/** Notifications fetched per page (the panel's "Load more" step). */
const PAGE_SIZE = 10;
/** Idle time before the search text is committed to an API query. */
const SEARCH_DEBOUNCE_MS = 300;

function alertTargetView(key: string): string {
  const k = key.toLowerCase();
  if (k.includes('pay')) return 'bills';
  if (k.includes('receiv') || k.includes('invoice')) return 'invoices';
  if (k.includes('stock') || k.includes('inventory')) return 'inventory';
  if (k.includes('bank') || k.includes('recon')) return 'reconciliation';
  if (k.includes('approval')) return 'finance-controls';
  if (k.includes('job') || k.includes('production')) return 'production-schedule';
  if (k.includes('polic') || k.includes('email')) return 'finance-controls';
  return 'reports';
}

const SEVERITY_TILE: Record<string, string> = {
  critical: 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
  urgent: 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
  warning: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
  high: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
  info: 'bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300',
  normal: 'bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300',
  low: 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300',
};

const SEVERITY_ICON: Record<string, React.ElementType> = {
  critical: AlertTriangle,
  urgent: AlertTriangle,
  warning: AlertTriangle,
  high: AlertTriangle,
  info: Info,
  normal: Info,
  low: Info,
};

/** Compact relative timestamp ("just now", "5m ago", "3h ago", "2d ago"). */
function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(then).toLocaleDateString();
}

/**
 * Header notifications bell backed by the centralized persistent notification
 * engine (`/api/notifications`) and operational alerts (`/api/dashboard/alerts`).
 * Hidden for unauthorized roles.
 *
 * The panel is tabbed (Notifications | Alerts). The notifications tab supports
 * debounced search, an unread-only filter, offset "Load more" pagination and
 * per-item actions (mark read in place, retry failed deliveries) that do not
 * navigate away. The bell badge/label combine the unread-notification count
 * and the operational-alert count.
 */
export const NotificationsBell: React.FC<NotificationsBellProps> = ({ open, onOpenChange }) => {
  const { setCurrentView, companyProfile } = useAccounting();
  const { hasPermission } = useAuth();
  const canReadNotifications = hasPermission('notifications:read');
  const canReadAlerts = hasPermission('reports:read');
  const currency = companyProfile.currency || 'K';

  const [counts, setCounts] = useState<UnreadCounts>({ unread: 0, failed: 0, preparedWhatsApp: 0 });
  const [alerts, setAlerts] = useState<DashboardAlerts | null>(null);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsError, setAlertsError] = useState(false);

  const [tab, setTab] = useState<BellTab>(canReadNotifications ? 'notifications' : 'alerts');

  // Notification list state. The list is fetched lazily on first open (the
  // badge only needs the counts), then kept fresh by filter changes and
  // update events.
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [listActivated, setListActivated] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [markAllBusy, setMarkAllBusy] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const buttonId = 'hdr-bell-button';
  const panelId = 'hdr-bell-menu';
  const searchId = 'hdr-bell-search';

  const loadCounts = useCallback(async () => {
    if (!canReadNotifications) return;
    try {
      setCounts(await notificationApi.unreadCount());
    } catch {
      // Keep the last known counts; the panel surfaces list errors inline.
    }
  }, [canReadNotifications]);

  const loadAlerts = useCallback(async () => {
    if (!canReadAlerts) return;
    setAlertsLoading(true);
    try {
      setAlerts(await financeControlsApi.dashboardAlerts());
      setAlertsError(false);
    } catch {
      setAlertsError(true);
    } finally {
      setAlertsLoading(false);
    }
  }, [canReadAlerts]);

  const refreshAll = useCallback(() => {
    void loadCounts();
    void loadAlerts();
    setReloadKey(key => key + 1);
  }, [loadCounts, loadAlerts]);

  useEffect(() => {
    void loadCounts();
    void loadAlerts();
  }, [loadCounts, loadAlerts]);

  useEffect(() => {
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, refreshAll);
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, refreshAll);
    return () => {
      window.removeEventListener(ACCOUNTING_UPDATED_EVENT, refreshAll);
      window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, refreshAll);
    };
  }, [refreshAll]);

  useEffect(() => {
    if (!open) return;
    void loadCounts();
    void loadAlerts();
    if (!listActivated) setListActivated(true);
  }, [open, loadCounts, loadAlerts, listActivated]);

  // Debounce the search box into the committed query.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // First-page fetch whenever the committed filters (or an external refresh)
  // change. Runs only after the panel has been opened once.
  useEffect(() => {
    if (!canReadNotifications || !listActivated) return;
    let cancelled = false;
    setListLoading(true);
    notificationApi
      .list({
        limit: PAGE_SIZE,
        offset: 0,
        ...(query ? { search: query } : {}),
        ...(unreadOnly ? { unreadOnly: true } : {}),
      })
      .then(res => {
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setListError(false);
      })
      .catch(() => {
        if (!cancelled) setListError(true);
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canReadNotifications, listActivated, query, unreadOnly, reloadKey]);

  if (!canReadNotifications && !canReadAlerts) return null;

  const alertList = alerts?.alerts ?? [];
  const unreadCount = canReadNotifications ? counts.unread : 0;
  const alertCount = canReadAlerts ? alertList.length : 0;
  const badgeTotal = unreadCount + alertCount;

  const badgeParts: string[] = [];
  if (unreadCount > 0) badgeParts.push(`${unreadCount} unread`);
  if (alertCount > 0) {
    badgeParts.push(`${alertCount} operational alert${alertCount === 1 ? '' : 's'}`);
  }
  const bellLabel =
    badgeParts.length > 0
      ? `Notifications, ${badgeParts.join(', ')}`
      : 'Notifications, no unread notifications';
  const bellTitle = badgeParts.length > 0 ? badgeParts.join(', ') : 'No unread notifications';

  const filtersActive = query.length > 0 || unreadOnly;
  const hasMore = items.length < total;

  const focusTrigger = () => window.setTimeout(() => triggerRef.current?.focus(), 0);

  const handleOpenNotification = async (item: NotificationItem) => {
    if (!item.isRead) {
      await notificationApi.markRead(item.id).catch(() => {});
    }
    onOpenChange(false);
    if (item.contractId) {
      setCurrentView('contracts');
      openContractRecord({ recordId: item.contractId });
    } else if (item.entityType === 'invoice' && item.entityId) {
      setCurrentView('invoices');
      openInvoiceRecord({ invoiceId: item.entityId, tab: 'invoices', mode: 'workspace' });
    } else if (item.customerId) {
      setCurrentView('customers');
      openCustomerRecord(item.customerId);
    } else {
      setCurrentView('notifications');
    }
    focusTrigger();
  };

  const handleSelectAlert = (target: string) => {
    onOpenChange(false);
    setCurrentView(target);
    focusTrigger();
  };

  const handleMarkAllRead = async () => {
    setMarkAllBusy(true);
    try {
      await notificationApi.markAllRead().catch(() => {});
      void loadCounts();
      setReloadKey(key => key + 1);
    } finally {
      setMarkAllBusy(false);
    }
  };

  const handleMarkRead = async (item: NotificationItem) => {
    setBusyId(item.id);
    try {
      await notificationApi.markRead(item.id);
      void loadCounts();
      setReloadKey(key => key + 1);
    } catch {
      // Leave the row unread so the user can retry the action.
    } finally {
      setBusyId(null);
    }
  };

  const handleRetry = async (item: NotificationItem) => {
    setBusyId(item.id);
    try {
      await notificationApi.retry(item.id);
      void loadCounts();
      setReloadKey(key => key + 1);
    } catch {
      // Leave the row failed so the user can retry again.
    } finally {
      setBusyId(null);
    }
  };

  const handleLoadMore = async () => {
    setLoadingMore(true);
    try {
      const res = await notificationApi.list({
        limit: PAGE_SIZE,
        offset: items.length,
        ...(query ? { search: query } : {}),
        ...(unreadOnly ? { unreadOnly: true } : {}),
      });
      setItems(prev => {
        const seen = new Set(prev.map(item => item.id));
        return [...prev, ...res.items.filter(item => !seen.has(item.id))];
      });
      setTotal(res.total);
      setListError(false);
    } catch {
      setListError(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const renderSkeletons = () => (
    <div aria-hidden="true" className="motion-safe:animate-pulse">
      {[0, 1, 2, 3].map(row => (
        <div key={row} className="flex items-start gap-[9px] px-2 py-2">
          <span className="h-7 w-7 flex-none rounded-lg bg-slate-200 dark:bg-white/10" />
          <span className="flex flex-1 flex-col gap-1.5 pt-0.5">
            <span className="h-2.5 w-3/4 rounded bg-slate-200 dark:bg-white/10" />
            <span className="h-2.5 w-1/2 rounded bg-slate-200 dark:bg-white/10" />
          </span>
        </div>
      ))}
    </div>
  );

  const headingCount =
    tab === 'notifications'
      ? listLoading && items.length === 0
        ? 'Loading…'
        : listError && items.length === 0
          ? '—'
          : unreadCount > 0
            ? `${unreadCount} unread`
            : 'All clear'
      : alertsLoading && !alerts
        ? 'Loading…'
        : `${alertCount} active`;

  return (
    <>
      <button
        ref={triggerRef}
        id={buttonId}
        type="button"
        className="hdr-icon-btn hdr-bell"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={bellLabel}
        title={bellTitle}
        onClick={() => onOpenChange(!open)}
      >
        <Bell aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
        {badgeTotal > 0 && (
          <span className="hdr-bell-badge" aria-hidden="true">
            {badgeTotal > 99 ? '99+' : badgeTotal}
          </span>
        )}
      </button>

      <DropdownPanel
        id={panelId}
        open={open}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        labelledBy={buttonId}
        align="end"
        className="hdr-bell-panel"
      >
        <div className="hdr-bell-heading">
          <span>Notifications</span>
          <div className="flex items-center gap-2">
            {canReadNotifications && counts.unread > 0 && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-2xs font-medium text-brand-600 hover:underline disabled:opacity-60 dark:text-brand-400"
                onClick={() => void handleMarkAllRead()}
                disabled={markAllBusy}
              >
                <CheckCheck className="h-3 w-3" aria-hidden="true" /> Mark all read
              </button>
            )}
            <span className="hdr-bell-count">{headingCount}</span>
          </div>
        </div>

        {canReadNotifications && canReadAlerts && (
          <div className="hdr-bell-tabs" role="group" aria-label="Notification feeds">
            <button
              type="button"
              className="hdr-bell-tab"
              aria-pressed={tab === 'notifications'}
              onClick={() => setTab('notifications')}
            >
              Notifications
              {unreadCount > 0 && (
                <span className="hdr-bell-tab-count" aria-hidden="true">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
            <button
              type="button"
              className="hdr-bell-tab"
              aria-pressed={tab === 'alerts'}
              onClick={() => setTab('alerts')}
            >
              Alerts
              {alertCount > 0 && (
                <span className="hdr-bell-tab-count" aria-hidden="true">
                  {alertCount > 99 ? '99+' : alertCount}
                </span>
              )}
            </button>
          </div>
        )}

        {tab === 'notifications' && canReadNotifications && (
          <>
            <div className="hdr-bell-search">
              <Search className="hdr-bell-search-icon" aria-hidden="true" />
              <label className="sr-only" htmlFor={searchId}>
                Search notifications
              </label>
              <input
                id={searchId}
                type="search"
                className="hdr-bell-search-input"
                placeholder="Search notifications…"
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                onKeyDown={e => {
                  // Keep text-cursor keys local; the panel still gets Escape/arrows.
                  if (e.key === 'Home' || e.key === 'End') e.stopPropagation();
                }}
              />
              {searchInput && (
                <button
                  type="button"
                  className="hdr-bell-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchInput('')}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="hdr-bell-chiprow">
              <button
                type="button"
                className="hdr-bell-chip"
                aria-pressed={unreadOnly}
                onClick={() => setUnreadOnly(prev => !prev)}
              >
                Unread
                {unreadCount > 0 && (
                  <span className="hdr-bell-tab-count" aria-hidden="true">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>
            </div>

            <div className="hdr-bell-list">
              {listError && items.length === 0 && (
                <div className="hdr-bell-empty flex flex-col items-center gap-2">
                  <WifiOff className="h-4 w-4 text-rose-500" aria-hidden="true" />
                  <span>Notification feed unavailable</span>
                  <button
                    type="button"
                    data-menu-item
                    className="hdr-menu-item"
                    onClick={() => setReloadKey(key => key + 1)}
                  >
                    <span className="hdr-menu-item-label">Retry</span>
                  </button>
                </div>
              )}

              {listLoading && items.length === 0 && !listError && (
                <>
                  {renderSkeletons()}
                  <span className="sr-only" role="status">
                    Loading notifications…
                  </span>
                </>
              )}

              {items.map(item => {
                const Icon = SEVERITY_ICON[item.priority] ?? Info;
                const busy = busyId === item.id;
                return (
                  <div
                    key={`notif-${item.id}`}
                    className={`hdr-bell-item ${item.isRead ? '' : 'is-unread'}`}
                  >
                    <button
                      type="button"
                      data-menu-item
                      className="hdr-bell-main"
                      onClick={() => void handleOpenNotification(item)}
                    >
                      <span
                        className={`hdr-bell-tile ${SEVERITY_TILE[item.priority] ?? SEVERITY_TILE.info}`}
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span className="hdr-bell-body">
                        <span className="hdr-bell-title">
                          {!item.isRead && <span className="hdr-bell-dot" aria-hidden="true" />}
                          {item.title}
                        </span>
                        {item.message && <span className="hdr-bell-message">{item.message}</span>}
                        <span className="hdr-bell-meta">
                          {[
                            item.category,
                            item.status.replace(/_/g, ' '),
                            item.assessmentDate,
                            timeAgo(item.createdAt),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                    </button>
                    <span className="hdr-bell-actions">
                      {item.status === 'failed' && (
                        <button
                          type="button"
                          data-menu-item
                          className="hdr-bell-action"
                          aria-label={`Retry notification: ${item.title}`}
                          title="Retry delivery"
                          disabled={busy}
                          onClick={() => void handleRetry(item)}
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      {!item.isRead && (
                        <button
                          type="button"
                          data-menu-item
                          className="hdr-bell-action"
                          aria-label={`Mark read: ${item.title}`}
                          title="Mark as read"
                          disabled={busy}
                          onClick={() => void handleMarkRead(item)}
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}

              {!listLoading && items.length === 0 && !listError && (
                <div className="hdr-bell-empty">
                  {filtersActive
                    ? 'No notifications match the current filters.'
                    : alertCount === 0 && canReadAlerts
                      ? 'No unread notifications or operational alerts.'
                      : 'No notifications to show.'}
                </div>
              )}

              {hasMore && (
                <button
                  type="button"
                  data-menu-item
                  className="hdr-bell-loadmore"
                  onClick={() => void handleLoadMore()}
                  disabled={loadingMore}
                >
                  {loadingMore ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Loading…
                    </>
                  ) : (
                    `Load more (${items.length} of ${total})`
                  )}
                </button>
              )}
            </div>
          </>
        )}

        {tab === 'alerts' && canReadAlerts && (
          <div className="hdr-bell-list">
            {alertsError && !alerts && (
              <div className="hdr-bell-empty flex flex-col items-center gap-2">
                <WifiOff className="h-4 w-4 text-rose-500" aria-hidden="true" />
                <span>Operational alerts unavailable</span>
                <button
                  type="button"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => void loadAlerts()}
                >
                  <span className="hdr-menu-item-label">Retry</span>
                </button>
              </div>
            )}

            {alertsLoading && !alerts && !alertsError && (
              <>
                {renderSkeletons()}
                <span className="sr-only" role="status">
                  Loading alerts…
                </span>
              </>
            )}

            {alertList.map(alert => {
              const SeverityIcon = SEVERITY_ICON[alert.severity] ?? Info;
              return (
                <div key={`alert-${alert.key}`} className="hdr-bell-item">
                  <button
                    type="button"
                    data-menu-item
                    className="hdr-bell-main"
                    onClick={() => handleSelectAlert(alertTargetView(alert.key))}
                  >
                    <span
                      className={`hdr-bell-tile ${SEVERITY_TILE[alert.severity] ?? SEVERITY_TILE.info}`}
                    >
                      <SeverityIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="hdr-bell-body">
                      <span className="hdr-bell-title">{alert.title}</span>
                      <span className="hdr-bell-meta">
                        {alert.count != null ? `${alert.count} item${alert.count === 1 ? '' : 's'}` : alert.detail ?? ''}
                        {alert.amount != null && Number(alert.amount) > 0
                          ? `${alert.count != null || alert.detail ? ' · ' : ''}${formatCurrency(Number(alert.amount), currency)}`
                          : ''}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}

            {!alertsLoading && alertList.length === 0 && !alertsError && (
              <div className="hdr-bell-empty">No operational alerts.</div>
            )}
          </div>
        )}

        {tab === 'notifications' && canReadNotifications && (
          <div className="border-t border-slate-100 p-1.5 dark:border-white/10">
            <button
              type="button"
              data-menu-item
              className="hdr-menu-item justify-center text-brand-600 dark:text-brand-400"
              onClick={() => handleSelectAlert('notifications')}
            >
              <span className="hdr-menu-item-label font-medium">
                Open Notification Centre
                {counts.failed > 0 ? ` (${counts.failed} failed)` : ''}
              </span>
            </button>
          </div>
        )}
      </DropdownPanel>
    </>
  );
};
