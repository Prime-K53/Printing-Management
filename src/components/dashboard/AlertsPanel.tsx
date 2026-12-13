import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, Loader2, WifiOff } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { financeControlsApi, type DashboardAlerts } from '../../services/financeControlsApi';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { formatCurrency } from '../../utils/currency';

interface AlertsPanelProps {
  /** Navigate to the module that clears an alert. */
  onNavigate: (view: string) => void;
  /** Currency code used to format alert amounts. */
  currency?: string;
}

/** Map an alert key to the module that clears it (same routing as the header bell). */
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

const SEVERITY_DOT: Record<string, string> = {
  critical: 'bg-rose-500 dark:bg-rose-400',
  warning: 'bg-amber-500 dark:bg-amber-400',
  info: 'bg-brand-500 dark:bg-brand-400',
};

/**
 * Alerts & Attention panel — a severity-ordered row list backed by the
 * authoritative `GET /api/dashboard/alerts` feed (permission-gated by
 * `reports:read`). Renders explicit loading, empty and error states; never a
 * fabricated counter.
 */
export const AlertsPanel: React.FC<AlertsPanelProps> = ({ onNavigate, currency = 'K' }) => {
  const { hasPermission } = useAuth();
  const canRead = hasPermission('reports:read');

  const [alerts, setAlerts] = useState<DashboardAlerts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!canRead) return;
    setLoading(true);
    try {
      const result = await financeControlsApi.dashboardAlerts();
      setAlerts(result);
      setError(null);
    } catch {
      setError('Alert feed unavailable');
    } finally {
      setLoading(false);
    }
  }, [canRead]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const handler = () => void load();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [load]);

  const list = alerts?.alerts ?? [];

  return (
    <section className="surface dashboard-panel alerts-panel" aria-label="Alerts and attention">
      <div className="dashboard-panel-header">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />
          <h2 className="section-title">Alerts &amp; Attention</h2>
        </div>
        <span className="dashboard-panel-meta">
          {loading && !alerts ? 'Loading…' : `${list.length} active`}
        </span>
      </div>

      <div className="dashboard-panel-body alerts-list">
        {!canRead && (
          <div className="alerts-empty">Alert feed requires reports access.</div>
        )}

        {canRead && error && !alerts && (
          <div className="alerts-empty flex flex-col items-center gap-2">
            <WifiOff className="h-4 w-4 text-rose-500" aria-hidden="true" />
            <span>{error}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}

        {canRead && !error && !alerts && loading && (
          <div className="alerts-empty flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-hidden="true" />
            <span>Loading alerts…</span>
          </div>
        )}

        {canRead && alerts && list.length === 0 && (
          <div className="alerts-empty flex items-center justify-center gap-2 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            <span>No operational alerts. Receivables, payables, stock and period controls are clear.</span>
          </div>
        )}

        {canRead &&
          list.map(alert => {
            const dotClass = SEVERITY_DOT[alert.severity] ?? SEVERITY_DOT.info;
            const hasAmount = Boolean(alert.amount && Number(alert.amount) > 0);
            return (
              <button
                key={alert.key}
                type="button"
                className="alert-row"
                onClick={() => onNavigate(alertTargetView(alert.key))}
                title={alert.detail ?? alert.title}
              >
                <span className="alert-row-dot" aria-hidden="true">
                  <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                </span>
                <span className="alert-row-copy">
                  <span className="alert-row-title">{alert.title}</span>
                  {alert.detail && <span className="alert-row-detail">{alert.detail}</span>}
                </span>
                <span className="alert-row-amount tabular-nums">
                  {hasAmount ? (
                    <span className="alert-row-value">{formatCurrency(Number(alert.amount), currency)}</span>
                  ) : typeof alert.count === 'number' ? (
                    <span className="alert-row-count">{alert.count} item{alert.count === 1 ? '' : 's'}</span>
                  ) : null}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-300 dark:text-slate-600" aria-hidden="true" />
              </button>
            );
          })}
      </div>
    </section>
  );
};