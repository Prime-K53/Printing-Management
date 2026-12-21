import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { RefreshCw, Search, Wrench } from 'lucide-react';
import { Button, CompactStatusPill, CompactTransactionCard, CompactTxnMeta, EmptyState, LoadingState, PageHeader, PageShell } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { requestJson } from '../../services/http';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { StatusBadge } from '../../design-system';
import { WorkOrderDetailsWorkspace } from '../documents/WorkOrderDetailsWorkspace';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';

const NEXT_STATUSES: Record<string, string[]> = {
  pending: ['scheduled', 'in_production', 'cancelled'],
  scheduled: ['in_production', 'cancelled'],
  in_production: ['qc', 'ready', 'cancelled'],
  qc: ['ready', 'in_production', 'cancelled'],
  ready: ['delivered', 'cancelled'],
  partially_delivered: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

export const WorkOrdersView: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;
  const { triggerShortcutNotice } = useAccounting();
  const { activeCompany, hasPermission } = useAuth();
  const canWrite = hasPermission('work_orders:write');
  const initialWoCache = useMemo(
    () => getViewCache<any[]>('work-orders:list', activeCompany?.id),
    [activeCompany?.id]
  );
  const [rows, setRows] = useState<any[]>(() => initialWoCache ?? []);
  const [loading, setLoading] = useState(() => !initialWoCache);
  const [soFilter, setSoFilter] = useState('');

  const [openWoId, setOpenWoId] = useState<number | null>(null);
  const [woWorkspace, setWoWorkspace] = useState<any | null>(null);
  const [woLoading, setWoLoading] = useState(false);
  const [woError, setWoError] = useState<string | null>(null);
  const lastRowClickRef = useRef<{ id: number; at: number } | null>(null);

  const load = useCallback(async () => {
    const cached = getViewCache<any[]>('work-orders:list', activeCompany?.id);
    if (!cached) setLoading(true);
    try {
      const res = await requestJson<{ workOrders: any[] }>('/api/work-orders');
      const next = res.workOrders || [];
      setRows(next);
      setViewCache('work-orders:list', next, activeCompany?.id);
    } catch (err: any) { triggerShortcutNotice(err?.message || 'Failed to load work orders', 'error'); }
    finally { setLoading(false); }
  }, [activeCompany?.id, triggerShortcutNotice]);

  useEffect(() => { load(); }, [load]);

  const openWorkspace = useCallback(async (id: number, force = false) => {
    const now = Date.now();
    if (!force && lastRowClickRef.current && lastRowClickRef.current.id === id && now - lastRowClickRef.current.at < 450) {
      return;
    }
    lastRowClickRef.current = { id, at: now };
    setOpenWoId(id);
    setWoLoading(true);
    setWoError(null);
    try {
      const ws = await commercialApi.getWorkOrderWorkspace(id);
      setWoWorkspace(ws);
    } catch (err: any) {
      setWoError(err?.message || 'Failed to load work order workspace');
    } finally {
      setWoLoading(false);
    }
  }, []);

  const filtered = useMemo(() => {
    const q = soFilter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => String(r.sales_order_number || '').toLowerCase().includes(q) || String(r.sales_order_id).includes(q));
  }, [rows, soFilter]);

  const setStatus = async (id: number, status: string) => {
    try {
      await requestJson(`/api/work-orders/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      triggerShortcutNotice(`Work order updated to ${status}`);
      await load();
      if (openWoId === id) {
        await openWorkspace(id, true);
      }
    } catch (err: any) { triggerShortcutNotice(err?.message || 'Failed to update work order', 'error'); }
  };

  if (openWoId !== null) {
    return (
      <PageShell>
        <WorkOrderDetailsWorkspace
          workspace={woWorkspace}
          loading={woLoading}
          error={woError}
          onBack={() => {
            setOpenWoId(null);
            setWoWorkspace(null);
            setWoError(null);
          }}
          onRefresh={() => void openWorkspace(openWoId, true)}
          onUpdateStatus={(id, status) => void setStatus(id, status)}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Work Orders"
        subtitle="Production work orders generated from Sales Order custom-print lines."
        icon={<Wrench className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={load}
            disabled={loading}
            aria-label="Refresh work orders"
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
          >
            Refresh
          </Button>
        }
      />

      <div className="register-shell">
        <div className="register-toolbar">
          <div className="relative w-full min-[600px]:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              value={soFilter}
              onChange={(e) => setSoFilter(e.target.value)}
              placeholder="Filter by SO #"
              aria-label="Filter work orders by Sales Order number"
              className="app-input pl-8"
            />
          </div>
          <span className="ml-auto text-2xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            {filtered.length} work order(s)
          </span>
        </div>

        <ContentReveal
          loading={loading && rows.length === 0}
          fallback={<LoadingState label="Loading work orders…" />}
          revealKey={isCompactCardLayout ? 'mobile' : 'table'}
        >
        {filtered.length === 0 ? (
          <EmptyState
            title="No work orders found"
            description={soFilter ? 'No work orders match the Sales Order filter.' : 'Custom-print lines on confirmed sales orders will create work orders here.'}
            icon={<Wrench className="h-5 w-5" />}
          />
        ) : isCompactCardLayout ? (
          <div className="compact-txn-list">
            {filtered.map((r) => (
              <CompactTransactionCard
                key={r.id}
                muted={r.status === 'cancelled'}
                onClick={() => void openWorkspace(Number(r.id))}
                primaryId={r.work_order_number}
                badge={
                  <CompactStatusPill
                    tone={
                      r.status === 'delivered'
                        ? 'paid'
                        : r.status === 'cancelled'
                        ? 'neutral'
                        : r.status === 'ready'
                        ? 'info'
                        : r.status === 'partially_delivered'
                        ? 'partial'
                        : 'open'
                    }
                  >
                    {r.status}
                  </CompactStatusPill>
                }
                amount={`${Number(r.quantity_completed)} / ${Number(r.quantity_ordered)} done`}
                amountTone={r.status === 'delivered' || r.status === 'cancelled' ? 'paid' : 'open'}
                subtitle={r.customer_name || `Customer #${r.customer_id}`}
                meta={
                  <CompactTxnMeta
                    items={[
                      `SO ${r.sales_order_number || `#${r.sales_order_id}`}`,
                      `Ordered ${Number(r.quantity_ordered)}`,
                      `Completed ${Number(r.quantity_completed)}`,
                      `Delivered ${Number(r.quantity_delivered)}`,
                    ]}
                  />
                }
                actions={
                  canWrite && (NEXT_STATUSES[r.status] || []).length > 0 ? (
                    <div className="flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
                      {(NEXT_STATUSES[r.status] || []).map((s) => (
                        <Button
                          key={s}
                          variant={s === 'cancelled' ? 'danger' : 'secondary'}
                          size="sm"
                          onClick={() => setStatus(Number(r.id), s)}
                        >
                          {s.replace(/_/g, ' ')}
                        </Button>
                      ))}
                    </div>
                  ) : undefined
                }
              />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>WO #</th>
                  <th>SO</th>
                  <th>Customer</th>
                  <th className="numeric-cell">Ordered</th>
                  <th className="numeric-cell hidden min-[900px]:table-cell">Completed</th>
                  <th className="numeric-cell hidden min-[900px]:table-cell">Delivered</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => void openWorkspace(Number(r.id))}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-white/[0.03]"
                  >
                    <td className="font-mono font-bold text-brand-700 dark:text-brand-300 whitespace-nowrap">{r.work_order_number}</td>
                    <td className="font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">{r.sales_order_number || `#${r.sales_order_id}`}</td>
                    <td className="font-medium">{r.customer_name || `Customer #${r.customer_id}`}</td>
                    <td className="numeric-cell font-mono">{Number(r.quantity_ordered)}</td>
                    <td className="numeric-cell font-mono hidden min-[900px]:table-cell">{Number(r.quantity_completed)}</td>
                    <td className="numeric-cell font-mono hidden min-[900px]:table-cell">{Number(r.quantity_delivered)}</td>
                    <td>
                      <StatusBadge tone={r.status === 'delivered' ? 'success' : r.status === 'cancelled' ? 'neutral' : r.status === 'ready' ? 'info' : 'warning'}>
                        {r.status}
                      </StatusBadge>
                    </td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex flex-wrap justify-end gap-1">
                        {canWrite && (NEXT_STATUSES[r.status] || []).map((s) => (
                          <Button
                            key={s}
                            variant={s === 'cancelled' ? 'danger' : 'secondary'}
                            size="sm"
                            onClick={() => setStatus(Number(r.id), s)}
                          >
                            {s.replace(/_/g, ' ')}
                          </Button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </ContentReveal>
      </div>
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Work Orders"
          moduleName="work_orders"
          context="Production Work Orders Workspace"
          suggestions={[
            'Identify delayed work orders and machine bottlenecks',
            'Check paper wastage and production cost variance',
            'Investigate printing profitability changes this month',
          ]}
        />
      </div>
    </PageShell>
  );
};
