import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, AlertTriangle, CheckCheck, Info, Loader2, WifiOff } from 'lucide-react';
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

/**
 * Header notifications bell backed by the centralized persistent notification
 * engine (`/api/notifications`) and operational alerts (`/api/dashboard/alerts`).
 * Hidden for unauthorized roles.
 */
export const NotificationsBell: React.FC<NotificationsBellProps> = ({ open, onOpenChange }) => {
  const { setCurrentView, companyProfile } = useAccounting();
  const { hasPermission } = useAuth();
  const canReadNotifications = hasPermission('notifications:read');
  const canReadAlerts = hasPermission('reports:read');
  const currency = companyProfile.currency || 'K';

  const [counts, setCounts] = useState<UnreadCounts>({ unread: 0, failed: 0, preparedWhatsApp: 0 });
  const [recent, setRecent] = useState<NotificationItem[]>([]);
  const [alerts, setAlerts] = useState<DashboardAlerts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const buttonId = 'hdr-bell-button';
  const panelId = 'hdr-bell-menu';

  const load = useCallback(async () => {
    if (!canReadNotifications && !canReadAlerts) return;
    setLoading(true);
    try {
      const tasks: Promise<void>[] = [];
      if (canReadNotifications) {
        tasks.push(
          notificationApi.unreadCount().then(setCounts),
          notificationApi.list({ limit: 8 }).then(res => setRecent(res.items))
        );
      }
      if (canReadAlerts) {
        tasks.push(financeControlsApi.dashboardAlerts().then(setAlerts));
      }
      await Promise.all(tasks);
      setError(null);
    } catch {
      setError('Notification feed unavailable');
    } finally {
      setLoading(false);
    }
  }, [canReadNotifications, canReadAlerts]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const handler = () => void load();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, handler);
    return () => {
      window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
      window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, handler);
    };
  }, [load]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!canReadNotifications && !canReadAlerts) return null;

  const alertList = alerts?.alerts ?? [];
  const badgeCount = canReadNotifications ? counts.unread : alertList.length;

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
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const handleSelectAlert = (target: string) => {
    onOpenChange(false);
    setCurrentView(target);
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const handleMarkAllRead = async () => {
    await notificationApi.markAllRead().catch(() => {});
    void load();
  };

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
        aria-label={
          badgeCount > 0
            ? `Notifications, ${badgeCount} unread`
            : 'Notifications, no unread notifications'
        }
        title={
          badgeCount > 0
            ? `${badgeCount} unread notification${badgeCount === 1 ? '' : 's'}`
            : 'No unread notifications'
        }
        onClick={() => onOpenChange(!open)}
      >
        <Bell aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
        {badgeCount > 0 && (
          <span className="hdr-bell-badge" aria-hidden="true">
            {badgeCount > 99 ? '99+' : badgeCount}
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
                className="inline-flex items-center gap-1 text-2xs font-medium text-brand-600 hover:underline dark:text-brand-400"
                onClick={() => void handleMarkAllRead()}
              >
                <CheckCheck className="h-3 w-3" /> Mark all read
              </button>
            )}
            <span className="hdr-bell-count">
              {loading && recent.length === 0 && !alerts
                ? 'Loading…'
                : badgeCount > 0
                  ? `${badgeCount} unread`
                  : error
                    ? '—'
                    : 'All clear'}
            </span>
          </div>
        </div>

        {error && recent.length === 0 && !alerts && (
          <div className="hdr-bell-empty flex flex-col items-center gap-2">
            <WifiOff className="h-4 w-4 text-rose-500" aria-hidden="true" />
            <span>{error}</span>
            <button
              type="button"
              data-menu-item
              className="hdr-menu-item"
              onClick={() => void load()}
            >
              <span className="hdr-menu-item-label">Retry</span>
            </button>
          </div>
        )}

        {!error && recent.length === 0 && !alerts && loading && (
          <div className="hdr-bell-empty flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-hidden="true" />
            <span>Loading notifications…</span>
          </div>
        )}

        {canReadNotifications &&
          recent.map(item => {
            const Icon = SEVERITY_ICON[item.priority] ?? Info;
            return (
              <button
                key={`notif-${item.id}`}
                type="button"
                data-menu-item
                className={`hdr-bell-item ${!item.isRead ? 'font-medium' : 'opacity-75'}`}
                onClick={() => void handleOpenNotification(item)}
              >
                <span
                  className={`hdr-bell-tile ${SEVERITY_TILE[item.priority] ?? SEVERITY_TILE.info}`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <span className="hdr-bell-body">
                  <span className="hdr-bell-title">{item.title}</span>
                  <span className="hdr-bell-meta">
                    {item.category} · {item.status.replace(/_/g, ' ')}
                    {item.assessmentDate ? ` · ${item.assessmentDate}` : ''}
                  </span>
                </span>
              </button>
            );
          })}

        {alerts &&
          alertList.slice(0, 5).map(alert => {
            const SeverityIcon = SEVERITY_ICON[alert.severity] ?? Info;
            return (
              <button
                key={`alert-${alert.key}`}
                type="button"
                data-menu-item
                className="hdr-bell-item"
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
            );
          })}

        {recent.length === 0 && alertList.length === 0 && !loading && !error && (
          <div className="hdr-bell-empty">
            No unread notifications or operational alerts.
          </div>
        )}

        {canReadNotifications && (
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
