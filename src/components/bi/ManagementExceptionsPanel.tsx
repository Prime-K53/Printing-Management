import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import { biApi, ManagementExceptionItem, ManagementExceptionsResponse } from '../../services/v2Api';
import { downloadSafeCsv } from '../../utils/csv';
import { useAccounting } from '../../context/AccountingContext';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';

const SEV_TONE: Record<ManagementExceptionItem['severity'], 'danger' | 'warning' | 'info' | 'neutral'> = {
  critical: 'danger',
  high: 'danger',
  medium: 'warning',
  low: 'info',
};

export const ManagementExceptionsPanel: React.FC = () => {
  const { triggerShortcutNotice } = useAccounting();
  const [data, setData] = useState<ManagementExceptionsResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState('open');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.exceptions({ status: statusFilter, category: categoryFilter });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load management exceptions');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const runScan = async () => {
    setRefreshing(true);
    try {
      await biApi.refreshExceptions();
      await load();
      triggerShortcutNotice('Exception scans refreshed');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Refresh requires bi:write permission', 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const changeStatus = async (alertId: number, status: 'acknowledged' | 'resolved' | 'dismissed') => {
    try {
      await biApi.updateExceptionStatus(alertId, status);
      await load();
      triggerShortcutNotice(`Exception marked ${status}`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Status update failed', 'error');
    }
  };

  const exportCsv = () => {
    if (!data) return;
    downloadSafeCsv(
      'prime-management-exceptions.csv',
      ['Severity', 'Category', 'Title', 'Description', 'Evidence', 'Impact', 'Recommended Action', 'Status', 'Detected'],
      data.exceptions.map(e => [
        e.severity,
        e.category,
        e.title,
        e.description,
        e.evidence,
        e.impact,
        e.recommendedAction,
        e.status,
        e.detectedAt,
      ])
    );
  };

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard
          label="Critical"
          value={String(data?.counts.critical ?? 0)}
          icon={<ShieldAlert className="h-4 w-4" />}
          tone={(data?.counts.critical ?? 0) > 0 ? 'rose' : 'neutral'}
          loading={loading && !data}
        />
        <StatCard
          label="High"
          value={String(data?.counts.high ?? 0)}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone={(data?.counts.high ?? 0) > 0 ? 'amber' : 'neutral'}
          loading={loading && !data}
        />
        <StatCard
          label="Medium"
          value={String(data?.counts.medium ?? 0)}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          label="Total Shown"
          value={String(data?.counts.total ?? 0)}
          icon={<CheckCircle2 className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
      </div>

      <Panel
        title="Management Attention Centre"
        description="Consolidated, deduplicated Financial, Inventory, Production, Sales, and Operational exceptions requiring human review."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter exception category"
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              className="app-input w-auto py-1 text-xs"
            >
              <option value="all">All Categories</option>
              <option value="financial">Financial</option>
              <option value="inventory">Inventory</option>
              <option value="production">Production</option>
              <option value="sales">Sales & Customers</option>
              <option value="operations">Operations</option>
            </select>
            <select
              aria-label="Filter exception status"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="app-input w-auto py-1 text-xs"
            >
              <option value="open">Open</option>
              <option value="acknowledged">Acknowledged</option>
              <option value="resolved">Resolved</option>
              <option value="dismissed">Dismissed</option>
              <option value="all">All Statuses</option>
            </select>
            <button type="button" onClick={runScan} disabled={refreshing} className="btn btn-primary py-1 text-xs">
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Run Scans
            </button>
            <button type="button" onClick={exportCsv} disabled={!data?.exceptions.length} className="btn btn-secondary py-1 text-xs">
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          </div>
        }
      >
        {(data?.exceptions || []).length === 0 ? (
          <EmptyState
            title="No exceptions require attention"
            description="All financial, inventory, production, and operational checks are clear for this filter."
            icon={<CheckCircle2 className="h-6 w-6 text-emerald-600" />}
          />
        ) : (
          <div className="space-y-3">
            {data!.exceptions.map(ex => (
              <div
                key={ex.id}
                className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={SEV_TONE[ex.severity]}>{ex.severity}</StatusBadge>
                      <StatusBadge tone="neutral">{ex.category}</StatusBadge>
                      <span className="font-semibold text-slate-900 dark:text-white">{ex.title}</span>
                      <span className="font-mono text-[11px] text-slate-400">{ex.detectedAt}</span>
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300">{ex.description}</p>
                    <div className="grid grid-cols-1 gap-1 pt-1 text-[11px] text-slate-500 sm:grid-cols-2">
                      <div>
                        <strong className="text-slate-700 dark:text-slate-300">Impact:</strong> {ex.impact}
                      </div>
                      <div>
                        <strong className="text-slate-700 dark:text-slate-300">Recommended:</strong> {ex.recommendedAction}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <a href={ex.drilldownRoute} className="btn btn-secondary py-1 text-xs">
                      Open Record
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    {ex.alertId !== null && ex.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => changeStatus(ex.alertId!, 'acknowledged')}
                        className="btn btn-secondary py-1 text-xs"
                      >
                        Acknowledge
                      </button>
                    )}
                    {ex.alertId !== null && (ex.status === 'open' || ex.status === 'acknowledged') && (
                      <>
                        <button
                          type="button"
                          onClick={() => changeStatus(ex.alertId!, 'resolved')}
                          className="btn btn-primary py-1 text-xs"
                        >
                          Resolve
                        </button>
                        <button
                          type="button"
                          onClick={() => changeStatus(ex.alertId!, 'dismissed')}
                          className="btn btn-secondary py-1 text-xs"
                        >
                          Dismiss
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
};
