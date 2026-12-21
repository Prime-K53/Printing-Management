import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import {
  CheckCircle2,
  Eye,
  FileText,
  Printer,
  RefreshCw,
  Search,
  Send,
  Truck,
  XCircle,
} from 'lucide-react';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  EmptyState,
  LoadingState,
  PageHeader,
  PageShell,
  formatCompactTxnDate,
  type CompactAmountTone,
  type CompactStatusTone,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { SalesOrderDetailsWorkspace } from '../documents/SalesOrderDetailsWorkspace';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { RowActionMenu, type RowActionItem } from '../common/RowActionMenu';
import { SalesOrderCompleteInvoiceModal } from '../modals/SalesOrderCompleteInvoiceModal';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';
import { requestJson } from '../../services/http';
import { commercialApi } from '../../services/commercialApi';
import {
  OPEN_SALES_ORDER_EVENT,
  consumePendingSalesOrderTarget,
  type GenericRecordOpenTarget,
} from '../../services/recordNavigation';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { formatCurrency } from '../../utils/currency';
import { appDialog, StatusBadge } from '../../design-system';
import { useBackendDocumentPreview } from '../../hooks/useBackendDocumentPreview';

function prettyStatus(status: string): string {
  return String(status || 'draft').replace(/_/g, ' ');
}

function salesOrderCompactStatusTone(status: string): CompactStatusTone {
  switch (status) {
    case 'confirmed':
      return 'info';
    case 'partially_fulfilled':
      return 'partial';
    case 'fulfilled':
    case 'closed':
      return 'paid';
    case 'cancelled':
      return 'neutral';
    default:
      return 'open';
  }
}

function salesOrderCompactAmountTone(status: string): CompactAmountTone {
  switch (status) {
    case 'fulfilled':
    case 'closed':
    case 'cancelled':
      return 'paid';
    default:
      return 'open';
  }
}

export const SalesOrdersView: React.FC = () => {
  const { companyProfile, customers, triggerShortcutNotice } = useAccounting();
const openDocumentPreviewFor = useBackendDocumentPreview();
  const { activeCompany, hasPermission } = useAuth();
  const { width: viewportWidth } = useResponsiveHeader();
  const isCompactCardLayout = viewportWidth < 1200;
  const currency = companyProfile.currency || 'K';
  const fmt = (n: number) => formatCurrency(Number.isFinite(n) ? n : 0, currency);

  const canWrite = hasPermission('sales_orders:write') || hasPermission('estimates:write');
  const canInvoice = hasPermission('invoices:write');

  const initialSoCache = useMemo(
    () => getViewCache<any[]>('sales-orders:list', activeCompany?.id),
    [activeCompany?.id]
  );

  const [rows, setRows] = useState<any[]>(() => initialSoCache ?? []);
  const [loading, setLoading] = useState(() => !initialSoCache);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'date_desc' | 'date_asc' | 'total_desc' | 'total_asc' | 'number_asc'>('date_desc');

  const [soOpenId, setSoOpenId] = useState<number | null>(null);
  const [soWorkspace, setSoWorkspace] = useState<any | null>(null);
  const [soWorkspaceError, setSoWorkspaceError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [, setBusy] = useState(false);
  const [rowSendDoc, setRowSendDoc] = useState<SendDocumentPayload | null>(null);
  const [completeInvoiceTarget, setCompleteInvoiceTarget] = useState<{
    id: number;
    workspace?: any | null;
  } | null>(null);
  const openingRef = useRef(false);
  const clickGuardRef = useRef<{ id: number; at: number } | null>(null);
  const pendingSoTargetRef = useRef<GenericRecordOpenTarget | null>(null);

  const load = useCallback(async () => {
    const cached = getViewCache<any[]>('sales-orders:list', activeCompany?.id);
    if (!cached) setLoading(true);
    try {
      const res = await requestJson<{ salesOrders: any[] }>('/api/sales-orders');
      const next = res.salesOrders || [];
      setRows(next);
      setViewCache('sales-orders:list', next, activeCompany?.id);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load sales orders', 'error');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, triggerShortcutNotice]);

  useEffect(() => {
    load();
  }, [load]);

  const openOrder = useCallback(
    async (id: number, { force = false } = {}) => {
      const now = Date.now();
      if (
        !force &&
        clickGuardRef.current &&
        clickGuardRef.current.id === id &&
        now - clickGuardRef.current.at < 450
      ) {
        return;
      }
      if (openingRef.current && !force) return;
      clickGuardRef.current = { id, at: now };
      openingRef.current = true;
      setSoOpenId(id);
      setDetailLoading(true);
      setSoWorkspaceError(null);
      try {
        const ws = await commercialApi.getSalesOrderWorkspace(id);
        setSoWorkspace(ws);
      } catch (err: any) {
        const msg = err?.message || 'Failed to load sales order';
        setSoWorkspaceError(msg);
        triggerShortcutNotice(msg, 'error');
      } finally {
        setDetailLoading(false);
        openingRef.current = false;
      }
    },
    [triggerShortcutNotice]
  );

  useEffect(() => {
    const applyTarget = (target: GenericRecordOpenTarget | null): boolean => {
      if (!target) return false;
      if (target.recordId != null && Number(target.recordId) > 0) {
        void openOrder(Number(target.recordId), { force: true });
        return true;
      }
      if (target.recordNumber) {
        const match = rows.find(
          (r) =>
            String(r.sales_order_number || '').trim().toUpperCase() ===
            String(target.recordNumber).trim().toUpperCase()
        );
        if (match) {
          void openOrder(Number(match.id), { force: true });
          return true;
        }
      }
      return false;
    };

    const onOpen = (e: Event) => {
      const detailTarget = (e as CustomEvent<GenericRecordOpenTarget>).detail;
      if (!detailTarget) return;
      if (!applyTarget(detailTarget)) pendingSoTargetRef.current = detailTarget;
      else pendingSoTargetRef.current = null;
    };
    window.addEventListener(OPEN_SALES_ORDER_EVENT, onOpen);
    const pending = consumePendingSalesOrderTarget() || pendingSoTargetRef.current;
    if (pending) {
      if (applyTarget(pending)) pendingSoTargetRef.current = null;
      else pendingSoTargetRef.current = pending;
    }
    return () => window.removeEventListener(OPEN_SALES_ORDER_EVENT, onOpen);
  }, [rows, openOrder]);

  const confirmOrder = async (id: number) => {
    if (
      !(await appDialog.confirm({
        title: 'Confirm Sales Order',
        message: 'Confirm this Sales Order? Stock will be reserved and work orders will be created.',
        confirmLabel: 'Confirm',
        tone: 'brand',
      }))
    )
      return;
    setBusy(true);
    try {
      await requestJson(`/api/sales-orders/${id}/confirm`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      triggerShortcutNotice('Sales Order confirmed');
      await load();
      if (soOpenId === id) await openOrder(id, { force: true });
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to confirm sales order', 'error');
    } finally {
      setBusy(false);
    }
  };

  const cancelOrderWithCredit = async (id: number) => {
    if (
      !(await appDialog.confirm({
        title: 'Cancel with Credit & Return',
        message:
          'Cancel this Sales Order, issue credit memos for invoiced lines, restock returned/delivered goods, and cancel linked delivery notes? Use this when the order has invoiced or delivered quantities.',
        confirmLabel: 'Cancel with Credit',
        destructive: true,
      }))
    )
      return;
    const reason = await appDialog.prompt({
      title: 'Cancellation reason',
      message: 'Provide a reason recorded on the credit memo(s) and audit trail (optional).',
      label: 'Reason (optional)',
      placeholder: 'Customer cancelled / order superseded…',
      confirmLabel: 'Cancel with Credit',
      destructive: true,
      multiline: true,
    });
    if (reason === null) return;
    setBusy(true);
    try {
      const res = await requestJson<any>(`/api/sales-orders/${id}/cancel-with-credit`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() || undefined, restockReturnedGoods: true }),
      });
      const cmCount = Array.isArray(res.creditMemos) ? res.creditMemos.length : 0;
      triggerShortcutNotice(
        `Sales Order cancelled with credit${cmCount > 0 ? ` (${cmCount} credit memo${cmCount === 1 ? '' : 's'} issued)` : ''}`
      );
      await load();
      if (soOpenId === id) await openOrder(id, { force: true });
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to cancel sales order with credit', 'error');
    } finally {
      setBusy(false);
    }
  };

  const cancelOrder = async (id: number) => {
    if (
      !(await appDialog.confirm({
        title: 'Cancel Sales Order',
        message: 'Cancel this Sales Order and release active reservations?',
        confirmLabel: 'Cancel Order',
        destructive: true,
      }))
    )
      return;
    setBusy(true);
    try {
      await requestJson(`/api/sales-orders/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled from UI' }),
      });
      triggerShortcutNotice('Sales Order cancelled');
      await load();
      if (soOpenId === id) await openOrder(id, { force: true });
    } catch (err: any) {
      const msg = err?.message || 'Failed to cancel sales order';
      // Invoiced/delivered orders cannot use plain cancel — route the user
      // into the credit/return workflow instead of dead-ending on a 409.
      if (/invoice|deliver/i.test(msg)) {
        triggerShortcutNotice(`${msg} Use “Cancel with credit & return” instead.`, 'error');
        await cancelOrderWithCredit(id);
        return;
      }
      triggerShortcutNotice(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const createDeliveryNoteFromSO = async (id: number) => {
    setBusy(true);
    try {
      const target = (await requestJson<{ salesOrder: any }>(`/api/sales-orders/${id}`)).salesOrder;
      const lines = (target.lines || [])
        .map((l: any) => {
          const remaining = Math.max(
            0,
            Number(l.quantity) - Number(l.qty_delivered) - Number(l.qty_cancelled)
          );
          return remaining > 0
            ? {
                description: l.description,
                quantityDispatched: remaining,
                salesOrderLineId: Number(l.id),
              }
            : null;
        })
        .filter(Boolean);
      if (lines.length === 0) {
        triggerShortcutNotice('No remaining lines to deliver for this Sales Order', 'error');
        return;
      }
      if (
        !(await appDialog.confirm({
          title: 'Create Delivery Note',
          message: `Create a delivery note for ${lines.length} remaining line(s)?`,
          confirmLabel: 'Create',
          tone: 'brand',
        }))
      )
        return;
      const res = await requestJson<any>('/api/delivery/notes', {
        method: 'POST',
        body: JSON.stringify({
          customerId: Number(target.customer_id),
          dispatchDate: new Date().toISOString().slice(0, 10),
          lines,
          notes: `From Sales Order ${target.sales_order_number}`,
        }),
      });
      triggerShortcutNotice(`Delivery note ${res.deliveryNote?.deliveryNumber || ''} created`);
      await load();
      if (soOpenId === id) await openOrder(id, { force: true });
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to create delivery note', 'error');
    } finally {
      setBusy(false);
    }
  };

  const completeFulfilment = async (id: number) => {
    if (
      !(await appDialog.confirm({
        title: 'Complete Fulfilment',
        message:
          'Deliver all remaining stock and print items, complete linked work orders and printing jobs, and mark this Sales Order Fulfilled?',
        confirmLabel: 'Complete Fulfilment',
        tone: 'brand',
      }))
    )
      return;
    setBusy(true);
    try {
      const res = await commercialApi.completeSalesOrderFulfilment(id);
      const dnNumber = res?.deliveryNote?.deliveryNumber;
      triggerShortcutNotice(
        dnNumber
          ? `Fulfilment completed (${dnNumber}) — Sales Order marked Fulfilled`
          : 'Fulfilment completed — Sales Order marked Fulfilled'
      );
      await load();
      if (soOpenId === id) await openOrder(id, { force: true });
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to complete fulfilment', 'error');
    } finally {
      setBusy(false);
    }
  };

  const findCustomer = (customerId: any, fallbackName?: string) =>
    customers.find(
      c =>
        String(c.id) === String(customerId) ||
        (fallbackName && c.companyName?.toLowerCase() === fallbackName.toLowerCase())
    );

  const buildSendPayload = (order: any): SendDocumentPayload => {
    const cust = findCustomer(order.customer_id, order.customer_name);
    const lineSummary = Array.isArray(order.lines) && order.lines.length > 0
      ? `Items (${order.lines.length}):\n${order.lines
          .map((l: any, i: number) => `${i + 1}. ${l.description} — Qty ${Number(l.quantity)} (Delivered: ${Number(l.qty_delivered || 0)})`)
          .join('\n')}`
      : undefined;
    return {
      documentType: 'Sales Order',
      documentNumber: order.sales_order_number || `SO-${order.id}`,
      documentKind: 'sales_order',
      documentId: Number(order.id),
      customerId: order.customer_id ?? cust?.id,
      sourceModule: 'sales_orders_list',
      recipientName: order.customer_name || cust?.companyName || `Customer #${order.customer_id}`,
      recipientEmail: cust?.email || order.customer_email || '',
      recipientPhone: cust?.phone || order.customer_phone || '',
      amountLabel: fmt(Number(order.total || 0)),
      statusLabel: prettyStatus(order.status),
      dateLabel: order.order_date ? String(order.order_date).slice(0, 10) : undefined,
      summaryText: lineSummary,
    };
  };

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = rows.filter(r => {
      if (statusFilter !== 'all' && String(r.status) !== statusFilter) return false;
      if (!q) return true;
      return [r.sales_order_number, r.customer_name, r.status, r.order_date].some(v =>
        String(v || '').toLowerCase().includes(q)
      );
    });
    return [...filtered].sort((a, b) => {
      if (sortBy === 'date_asc') return String(a.order_date || '').localeCompare(String(b.order_date || ''));
      if (sortBy === 'total_desc') return Number(b.total || 0) - Number(a.total || 0);
      if (sortBy === 'total_asc') return Number(a.total || 0) - Number(b.total || 0);
      if (sortBy === 'number_asc') return String(a.sales_order_number || '').localeCompare(String(b.sales_order_number || ''));
      return String(b.order_date || '').localeCompare(String(a.order_date || ''));
    });
  }, [rows, search, statusFilter, sortBy]);

  const rowMenuItems = (r: any): RowActionItem[] => {
    const items: RowActionItem[] = [
      {
        id: 'view',
        label: 'View details',
        icon: <Eye className="h-3.5 w-3.5" />,
        onClick: () => void openOrder(Number(r.id)),
      },
      {
        id: 'send',
        label: 'Send sales order',
        icon: <Send className="h-3.5 w-3.5" />,
        onClick: () => setRowSendDoc(buildSendPayload(r)),
      },
      {
        id: 'print',
        label: 'Print',
        icon: <Printer className="h-3.5 w-3.5" />,
        onClick: () => {
          void openDocumentPreviewFor('sales_order', Number(r.id), 'Unable to load sales order preview');
        },
      },
    ];
    if (canWrite && r.status === 'draft') {
      items.push({
        id: 'confirm',
        label: 'Confirm order',
        icon: <CheckCircle2 className="h-3.5 w-3.5" />,
        onClick: () => void confirmOrder(Number(r.id)),
      });
    }
    if (canWrite && Boolean(r.can_deliver) && ['confirmed', 'partially_fulfilled'].includes(r.status)) {
      items.push({
        id: 'dn',
        label: 'Create delivery note',
        icon: <Truck className="h-3.5 w-3.5" />,
        onClick: () => void createDeliveryNoteFromSO(Number(r.id)),
      });
    }
    if (
      (canWrite || canInvoice) &&
      Boolean(r.can_complete_fulfilment) &&
      !['cancelled', 'closed', 'fulfilled'].includes(r.status)
    ) {
      items.push({
        id: 'complete-fulfilment',
        label: 'Complete fulfilment',
        icon: <CheckCircle2 className="h-3.5 w-3.5" />,
        onClick: () => void completeFulfilment(Number(r.id)),
      });
    }
    if (canInvoice && Boolean(r.can_invoice) && !['cancelled', 'closed'].includes(r.status)) {
      items.push({
        id: 'invoice',
        label: 'Convert to invoice',
        icon: <FileText className="h-3.5 w-3.5" />,
        onClick: () => setCompleteInvoiceTarget({ id: Number(r.id), workspace: null }),
      });
    }
    if (canWrite && !['cancelled', 'fulfilled', 'closed'].includes(r.status)) {
      items.push({
        id: 'cancel',
        label: 'Cancel order',
        icon: <XCircle className="h-3.5 w-3.5" />,
        danger: true,
        dividerBefore: true,
        onClick: () => void cancelOrder(Number(r.id)),
      });
      items.push({
        id: 'cancel-credit',
        label: 'Cancel with credit & return',
        icon: <XCircle className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () => void cancelOrderWithCredit(Number(r.id)),
      });
    }
    return items;
  };

  return (
    <PageShell>
      <PageHeader
        title="Sales Orders"
        subtitle="Fulfillment orders from accepted quotations. Click any row to inspect fulfillment, send, deliver, or invoice."
        icon={<Truck className="h-5 w-5" />}
        actions={
          soOpenId == null && (
            <Button
              variant="secondary"
              size="sm"
              onClick={load}
              disabled={loading}
              aria-label="Refresh sales orders"
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </Button>
          )
        }
      />

      {soOpenId != null ? (
        <SalesOrderDetailsWorkspace
          workspace={soWorkspace}
          loading={detailLoading}
          error={soWorkspaceError}
          onBack={() => {
            setSoOpenId(null);
            setSoWorkspace(null);
            setSoWorkspaceError(null);
          }}
          onRefresh={() => void openOrder(soOpenId, { force: true })}
          onConfirm={(id) => void confirmOrder(id)}
          onCancel={(id) => void cancelOrder(id)}
          onCreateDelivery={() => void createDeliveryNoteFromSO(soOpenId)}
          onCompleteFulfilment={() => void completeFulfilment(soOpenId)}
          onCreateInvoice={() =>
            setCompleteInvoiceTarget({ id: soOpenId, workspace: soWorkspace })
          }
          onPrint={() => void openDocumentPreviewFor('sales_order', soOpenId, 'Unable to load sales order preview')}
        />
      ) : (
        <>
          <div className="surface overflow-hidden">
            <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
              <div className="relative w-full min-[600px]:w-64 min-w-0">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                <input
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="Search SO #, customer, status..."
                  className="app-input pl-8"
                />
              </div>
              <div className="flex w-full min-w-0 flex-wrap items-center gap-2 min-[900px]:w-auto min-[900px]:flex-nowrap">
              <div className="w-full min-[600px]:w-44 min-w-0">
                <select
                  aria-label="Filter by sales order status"
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value)}
                  className="app-input"
                >
                  <option value="all">All statuses</option>
                  <option value="draft">Draft</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="partially_fulfilled">Partially fulfilled</option>
                  <option value="fulfilled">Fulfilled</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
              <div className="w-full min-[600px]:w-36 min-w-0">
                <select
                  aria-label="Sort sales orders"
                  value={sortBy}
                  onChange={e => setSortBy(e.target.value as typeof sortBy)}
                  className="app-input"
                >
                  <option value="date_desc">Date (Newest)</option>
                  <option value="date_asc">Date (Oldest)</option>
                  <option value="total_desc">Total (High–Low)</option>
                  <option value="total_asc">Total (Low–High)</option>
                  <option value="number_asc">SO # (A–Z)</option>
                </select>
              </div>
              {(search || statusFilter !== 'all' || sortBy !== 'date_desc') && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('all');
                    setSortBy('date_desc');
                  }}
                >
                  Reset filters
                </Button>
              )}
            </div>
            </div>
            <ContentReveal
              loading={loading && rows.length === 0}
              fallback={<LoadingState label="Loading sales orders…" />}
              revealKey={`${statusFilter}-${isCompactCardLayout ? 'mobile' : 'table'}`}
            >
            {rows.length === 0 ? (
              <EmptyState
                title="No sales orders found"
                description="Accepted quotations converted to sales orders will appear here for stock reservation and fulfillment."
                icon={<Truck className="h-5 w-5" />}
              />
            ) : visibleRows.length === 0 ? (
              <EmptyState
                title="No sales orders match filters"
                description="Adjust your search text or status filter."
                icon={<Truck className="h-5 w-5" />}
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSearch('');
                      setStatusFilter('all');
                    }}
                  >
                    Reset filters
                  </Button>
                }
              />
            ) : isCompactCardLayout ? (
              <div className="compact-txn-list p-3">
                {visibleRows.map(r => {
                  const invoicingLabel =
                    r.invoicing_status === 'invoiced'
                      ? 'Invoiced'
                      : r.invoicing_status === 'partially_invoiced'
                        ? 'Part-Invoiced'
                        : null;
                  const soCurrency = r.currency_code || r.currencyCode;
                  return (
                    <CompactTransactionCard
                      key={r.id}
                      recordId={`sales-order-${r.id}`}
                      muted={r.status === 'cancelled'}
                      onClick={() => void openOrder(Number(r.id))}
                      primaryId={r.sales_order_number}
                      badge={
                        <CompactStatusPill tone={salesOrderCompactStatusTone(r.status)} className="capitalize">
                          {prettyStatus(r.status)}
                        </CompactStatusPill>
                      }
                      currencyTag={soCurrency && soCurrency !== currency ? soCurrency : null}
                      amount={fmt(Number(r.total || 0))}
                      amountTone={salesOrderCompactAmountTone(r.status)}
                      subtitle={r.customer_name || `Customer #${r.customer_id}`}
                      meta={
                        <CompactTxnMeta
                          items={[
                            formatCompactTxnDate(r.order_date ? String(r.order_date) : ''),
                            invoicingLabel ? `Invoicing: ${invoicingLabel}` : null,
                          ]}
                        />
                      }
                      actions={
                        <div className="flex flex-wrap items-center justify-end gap-1.5" onClick={e => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => void openOrder(Number(r.id))}
                            className="rounded border border-slate-200 px-2 py-1 text-2xs font-semibold dark:border-slate-700"
                          >
                            View
                          </button>
                          {canWrite && r.status === 'draft' && (
                            <button
                              type="button"
                              onClick={() => void confirmOrder(Number(r.id))}
                              className="rounded bg-brand-50 px-2 py-1 text-2xs font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300"
                            >
                              Confirm
                            </button>
                          )}
                          {canWrite &&
                            Boolean(r.can_deliver) &&
                            ['confirmed', 'partially_fulfilled'].includes(r.status) && (
                              <button
                                type="button"
                                onClick={() => void createDeliveryNoteFromSO(Number(r.id))}
                                className="rounded bg-teal-50 px-2 py-1 text-2xs font-semibold text-teal-700 dark:bg-teal-900/20 dark:text-teal-300"
                              >
                                Create DN
                              </button>
                            )}
                          {(canWrite || canInvoice) &&
                            Boolean(r.can_complete_fulfilment) &&
                            !['cancelled', 'closed', 'fulfilled'].includes(r.status) && (
                              <button
                                type="button"
                                onClick={() => void completeFulfilment(Number(r.id))}
                                className="rounded bg-emerald-50 px-2 py-1 text-2xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
                              >
                                Complete Fulfilment
                              </button>
                            )}
                          {canInvoice &&
                            Boolean(r.can_invoice) &&
                            !['cancelled', 'closed'].includes(r.status) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setCompleteInvoiceTarget({
                                    id: Number(r.id),
                                    workspace: null,
                                  })
                                }
                                className="rounded bg-emerald-50 px-2 py-1 text-2xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
                              >
                                Convert to Invoice
                              </button>
                            )}
                          <RowActionMenu
                            items={rowMenuItems(r)}
                            label={`Actions for ${r.sales_order_number}`}
                          />
                        </div>
                      }
                    />
                  );
                })}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SO #</th>
                      <th>Customer</th>
                      <th>Date</th>
                      <th>Status</th>
                      <th className="numeric-cell">Total</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map(r => (
                      <tr
                        key={r.id}
                        data-testid={`sales-order-row-${r.id}`}
                        onClick={() => void openOrder(Number(r.id))}
                        className="cursor-pointer"
                      >
                        <td className="whitespace-nowrap">
                          <RecordNumberLink
                            number={r.sales_order_number}
                            title={`Open sales order ${r.sales_order_number}`}
                            onClick={() => void openOrder(Number(r.id))}
                          />
                        </td>
                        <td className="font-semibold text-slate-900 dark:text-white">
                          {r.customer_name || `Customer #${r.customer_id}`}
                        </td>
                        <td className="font-mono text-xs whitespace-nowrap text-slate-500 dark:text-slate-400">
                          {r.order_date ? String(r.order_date).slice(0, 10) : '—'}
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge
                              tone={
                                r.status === 'confirmed'
                                  ? 'info'
                                  : r.status === 'fulfilled'
                                    ? 'success'
                                    : r.status === 'cancelled'
                                      ? 'neutral'
                                      : 'warning'
                              }
                            >
                              {prettyStatus(r.status)}
                            </StatusBadge>
                            {r.invoicing_status === 'invoiced' && (
                              <StatusBadge tone="success">Invoiced</StatusBadge>
                            )}
                            {r.invoicing_status === 'partially_invoiced' && (
                              <StatusBadge tone="warning">Part-Invoiced</StatusBadge>
                            )}
                          </div>
                        </td>
                        <td className="numeric-cell font-mono font-semibold tabular-nums">
                          {fmt(Number(r.total || 0))}
                        </td>
                        <td className="whitespace-nowrap text-right">
                          <div
                            className="inline-flex items-center justify-end gap-1.5"
                            onClick={e => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => void openOrder(Number(r.id))}
                              className="rounded border border-slate-200 px-2 py-1 text-2xs font-semibold dark:border-slate-700"
                            >
                              View
                            </button>
                            {canWrite && r.status === 'draft' && (
                              <button
                                type="button"
                                onClick={() => void confirmOrder(Number(r.id))}
                                className="rounded bg-brand-50 px-2 py-1 text-2xs font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300"
                              >
                                Confirm
                              </button>
                            )}
                            {canWrite &&
                              Boolean(r.can_deliver) &&
                              ['confirmed', 'partially_fulfilled'].includes(r.status) && (
                                <button
                                  type="button"
                                  onClick={() => void createDeliveryNoteFromSO(Number(r.id))}
                                  className="rounded bg-teal-50 px-2 py-1 text-2xs font-semibold text-teal-700 dark:bg-teal-900/20 dark:text-teal-300"
                                >
                                  Create DN
                                </button>
                              )}
                            {(canWrite || canInvoice) &&
                              Boolean(r.can_complete_fulfilment) &&
                              !['cancelled', 'closed', 'fulfilled'].includes(r.status) && (
                                <button
                                  type="button"
                                  onClick={() => void completeFulfilment(Number(r.id))}
                                  className="rounded bg-emerald-50 px-2 py-1 text-2xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
                                >
                                  Complete Fulfilment
                                </button>
                              )}
                            {canInvoice &&
                              Boolean(r.can_invoice) &&
                              !['cancelled', 'closed'].includes(r.status) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCompleteInvoiceTarget({
                                      id: Number(r.id),
                                      workspace: null,
                                    })
                                  }
                                  className="rounded bg-emerald-50 px-2 py-1 text-2xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
                                >
                                  Convert to Invoice
                                </button>
                              )}
                            <RowActionMenu
                              items={rowMenuItems(r)}
                              label={`Actions for ${r.sales_order_number}`}
                            />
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
        </>
      )}

      <SendDocumentModal
        open={Boolean(rowSendDoc)}
        onClose={() => setRowSendDoc(null)}
        document={rowSendDoc}
      />

      <SalesOrderCompleteInvoiceModal
        open={Boolean(completeInvoiceTarget)}
        salesOrderId={completeInvoiceTarget?.id ?? null}
        initialWorkspace={completeInvoiceTarget?.workspace ?? null}
        onClose={() => setCompleteInvoiceTarget(null)}
        onCompleted={() => {
          void load();
          if (soOpenId != null) {
            void openOrder(soOpenId, { force: true });
          }
        }}
      />
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Sales Orders"
          moduleName="sales_orders"
          entityType={soOpenId ? 'sales_order' : undefined}
          entityId={soOpenId ?? undefined}
          context={soOpenId ? `Sales Order #${soOpenId}` : 'Sales Orders Workspace'}
          suggestions={[
            'Check production bottlenecks affecting open orders',
            'Flag low raw materials for pending print orders',
            'Summarize overdue deliveries and billing status',
          ]}
        />
      </div>
    </PageShell>
  );
};
