import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Ban,
  Calendar,
  CheckCircle2,
  History,
  Lock,
  MapPin,
  Navigation,
  Printer,
  RefreshCw,
  Send,
  ShieldAlert,
  Truck,
  UserCheck,
  WifiOff,
} from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  openCustomerRecord,
  openInvoiceRecord,
  navigateByRecordReference,
} from '../../services/recordNavigation';
import {
  Button,
  EmptyState,
  InlineAlert,
  StatusBadge,
  Tabs,
  type TabOption,
} from '../common/ui';
import { TransactionAuditTimeline } from '../../transaction-interaction';
import { printVerifiedBackendDocument } from '../../pdf/verifiedPrint';
import { appDialog } from '../../design-system';
import {
  docStatusTone,
  fmtDate,
  fmtDateTime,
  fmtQty,
  humanizeStatus,
  RelatedDocNode,
  WorkspaceAttachmentsCard,
  WorkspaceErrorState,
  WorkspaceKpiTile,
  WorkspaceLoadingState,
  WorkspaceRelatedTree,
  WorkspaceSpecRow,
} from './DocumentWorkspaceParts';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import {
  applyWorkspaceOfflineOverlay,
  QueuedDeliveryOp,
} from '../../services/deliveryOfflineSync';

export interface DeliveryNoteWorkspaceProps {
  noteId: number;
  companyId?: number;
  refreshSignal?: number;
  outboxOps?: QueuedDeliveryOp[];
  onBack: () => void;
  onAssign?: (note: {
    id: number;
    deliveryNumber: string;
    assignedDriverId?: number | null;
    assignedVehicleId?: number | null;
    notes?: string | null;
  }) => void;
  onDispatch: (note: {
    id: number;
    deliveryNumber: string;
    customerId: number;
    customerName?: string | null;
    deliveryAddress?: string | null;
    assignedDriverId?: number | null;
    driverName?: string | null;
    assignedVehicleId?: number | null;
    vehicleReg?: string | null;
  }) => void;
  onConfirmPod: (note: {
    id: number;
    deliveryNumber: string;
    customerId: number;
    customerName?: string | null;
    deliveryAddress?: string | null;
    driverName?: string | null;
    vehicleReg?: string | null;
  }) => void;
  onRecordAttempt?: (note: { id: number; deliveryNumber: string }) => void;
  onRecordTransitGps?: (note: { id: number; deliveryNumber: string }) => void;
  onCancel: (note: { id: number; deliveryNumber: string; status?: string }) => void;
}

type DnTabId = 'items' | 'attempts' | 'schedules' | 'related' | 'attachments' | 'audit';

function safeOsmUrl(lat: number, lng: number): string {
  const slat = encodeURIComponent(lat.toFixed(7));
  const slng = encodeURIComponent(lng.toFixed(7));
  return `https://www.openstreetmap.org/?mlat=${slat}&mlon=${slng}#map=16/${slat}/${slng}`;
}

export const DeliveryNoteDetailsWorkspace: React.FC<DeliveryNoteWorkspaceProps> = ({
  noteId,
  refreshSignal = 0,
  outboxOps = [],
  onBack,
  onAssign,
  onDispatch,
  onConfirmPod,
  onRecordAttempt,
  onRecordTransitGps,
  onCancel,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [rawData, setRawData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DnTabId>('items');
  const [sendOpen, setSendOpen] = useState(false);

  const fmtMoney = useCallback(
    (v: string | number | null | undefined) => formatCurrency(Number(v ?? 0), currency),
    [currency]
  );

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await commercialApi.getDeliveryNoteWorkspace(noteId);
      setRawData(res?.workspace ?? res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load delivery note workspace');
    } finally {
      setLoading(false);
    }
  }, [noteId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace, refreshSignal]);

  const data = useMemo(
    () => (rawData ? applyWorkspaceOfflineOverlay(rawData, outboxOps) : null),
    [rawData, outboxOps]
  );

  const dn = data?.deliveryNote;
  const customer = data?.customer;
  const totals = data?.totals;
  const proof = data?.proof || null;
  const lines: any[] = data?.lines || [];
  const attempts: any[] = data?.attempts || [];
  const statusHistory: any[] = data?.statusHistory || [];
  const gpsLogs: any[] = data?.gpsLogs || [];
  const schedules: any[] = data?.schedules || [];
  const attachments: any[] = data?.attachments || [];
  const auditEntries: any[] = data?.auditEntries || [];
  const permissions = data?.permissions || {};

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    const nodes: RelatedDocNode[] = [];
    if (dn?.invoiceId && dn?.invoiceNumber) {
      nodes.push({
        id: `inv-${dn.invoiceId}`,
        type: 'Invoice',
        number: dn.invoiceNumber,
        status: dn.invoiceStatus || undefined,
        meta: dn.invoiceDate ? `Dated ${fmtDate(dn.invoiceDate)}` : undefined,
        amount: dn.invoiceTotal != null ? fmtMoney(dn.invoiceTotal) : undefined,
        onClick: () => {
          openInvoiceRecord({ invoiceId: dn.invoiceId, invoiceNumber: dn.invoiceNumber, mode: 'workspace' });
          setCurrentView('invoices');
        },
      });
    }
    const seenSo = new Set<number>();
    const seenWo = new Set<number>();
    if (dn?.salesOrderId && dn?.salesOrderNumber) {
      seenSo.add(Number(dn.salesOrderId));
      nodes.push({
        id: `so-${dn.salesOrderId}`,
        type: 'Sales Order',
        number: dn.salesOrderNumber,
        meta: 'Source customer order',
        onClick: () =>
          navigateByRecordReference({
            recordType: 'sales_order',
            recordId: dn.salesOrderId,
            number: dn.salesOrderNumber,
            setCurrentView,
          }),
      });
    }
    for (const l of lines) {
      if (l.salesOrderId && l.salesOrderNumber && !seenSo.has(l.salesOrderId)) {
        seenSo.add(l.salesOrderId);
        nodes.push({
          id: `so-${l.salesOrderId}`,
          type: 'Sales Order',
          number: l.salesOrderNumber,
          meta: 'Source customer order',
          onClick: () =>
            navigateByRecordReference({
              recordType: 'sales_order',
              recordId: l.salesOrderId,
              number: l.salesOrderNumber,
              setCurrentView,
            }),
        });
      }
      if (l.workOrderId && l.workOrderNumber && !seenWo.has(l.workOrderId)) {
        seenWo.add(l.workOrderId);
        nodes.push({
          id: `wo-${l.workOrderId}`,
          type: 'Work Order',
          number: l.workOrderNumber,
          meta: 'Linked production job',
          onClick: () =>
            navigateByRecordReference({
              recordType: 'work_order',
              recordId: l.workOrderId,
              number: l.workOrderNumber,
              setCurrentView,
            }),
        });
      }
    }
    return nodes;
  }, [dn, lines, fmtMoney, setCurrentView]);

  const tabs = useMemo<TabOption<DnTabId>[]>(
    () => [
      { id: 'items', label: 'Dispatched Items', badge: lines.length },
      { id: 'attempts', label: 'Attempts & GPS History', badge: attempts.length + statusHistory.length },
      { id: 'schedules', label: 'Schedules', badge: schedules.length },
      { id: 'related', label: 'Related Docs', badge: relatedNodes.length },
      { id: 'attachments', label: 'Attachments', badge: attachments.length },
      { id: 'audit', label: 'Audit Trail', badge: auditEntries.length },
    ],
    [lines.length, attempts.length, statusHistory.length, schedules.length, relatedNodes.length, attachments.length, auditEntries.length]
  );

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-7xl p-6">
        <WorkspaceLoadingState backLabel="Delivery Notes" onBack={onBack} label="Loading delivery note workspace…" />
      </div>
    );
  }

  if (error || !dn) {
    return (
      <div className="mx-auto max-w-7xl p-6">
        <WorkspaceErrorState
          backLabel="Delivery Notes"
          onBack={onBack}
          onRetry={loadWorkspace}
          error={error || 'Delivery note not found'}
        />
      </div>
    );
  }

  const isPendingOffline = Boolean(dn.localPendingSync || dn.syncStatus === 'pending_offline_sync');

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      {/* Top breadcrumb / back bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Delivery Notes
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={loadWorkspace} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('delivery_note', dn.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified delivery note print',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print Delivery Note / POD
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setSendOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            Send
          </Button>
          {permissions.canAssign && onAssign && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                onAssign({
                  id: dn.id,
                  deliveryNumber: dn.deliveryNumber,
                  assignedDriverId: dn.assignedDriverId,
                  assignedVehicleId: dn.assignedVehicleId,
                  notes: dn.notes,
                })
              }
            >
              <UserCheck className="h-3.5 w-3.5" />
              Assign Driver
            </Button>
          )}
          {permissions.canDispatch && (
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                onDispatch({
                  id: dn.id,
                  deliveryNumber: dn.deliveryNumber,
                  customerId: customer?.id ?? 0,
                  customerName: customer?.name,
                  deliveryAddress: dn.deliveryAddress || customer?.address,
                  assignedDriverId: dn.assignedDriverId,
                  driverName: dn.driverName,
                  assignedVehicleId: dn.assignedVehicleId,
                  vehicleReg: dn.vehicleReg,
                })
              }
            >
              <Send className="h-3.5 w-3.5" />
              Start Delivery
            </Button>
          )}
          {permissions.canRecordAttempt && onRecordAttempt && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onRecordAttempt({ id: dn.id, deliveryNumber: dn.deliveryNumber })}
            >
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
              Failed Attempt
            </Button>
          )}
          {permissions.canRecordAttempt && onRecordTransitGps && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onRecordTransitGps({ id: dn.id, deliveryNumber: dn.deliveryNumber })}
            >
              <Navigation className="h-3.5 w-3.5 text-blue-600" />
              Log GPS
            </Button>
          )}
          {permissions.canDeliver && (
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                onConfirmPod({
                  id: dn.id,
                  deliveryNumber: dn.deliveryNumber,
                  customerId: customer?.id ?? 0,
                  customerName: customer?.name,
                  deliveryAddress: dn.deliveryAddress || customer?.address,
                  driverName: dn.driverName,
                  vehicleReg: dn.vehicleReg,
                })
              }
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Confirm Delivery (POD)
            </Button>
          )}
          {permissions.canCancel && (
            <Button
              size="sm"
              variant="danger"
              onClick={() => onCancel({ id: dn.id, deliveryNumber: dn.deliveryNumber, status: dn.status })}
            >
              <Ban className="h-3.5 w-3.5" />
              Cancel
            </Button>
          )}
        </div>
      </div>

      {/* Cancelled History Banner */}
      {dn.status === 'cancelled' && (
        <InlineAlert tone="error">
          <strong>Delivery Cancelled</strong>
          {dn.cancellationReason ? ` — Reason: ${dn.cancellationReason}` : ''}
          {dn.cancelledBy ? ` · Cancelled by ${dn.cancelledBy}` : ''}
          {dn.cancelledAt ? ` on ${fmtDateTime(dn.cancelledAt)}` : ''}
        </InlineAlert>
      )}

      {/* Pending Offline Sync Banner */}
      {isPendingOffline && (
        <InlineAlert tone="warning">
          <strong>Pending Offline Sync</strong> — This delivery record contains locally queued field updates stored safely on this device and will sync automatically when online.
        </InlineAlert>
      )}

      {/* Main Header Card */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-xs dark:border-white/[0.08] dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
              <Truck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Delivery Note
                </span>
                <StatusBadge tone={docStatusTone(dn.status)} showIcon>
                  {humanizeStatus(dn.status)}
                </StatusBadge>
                {isPendingOffline ? (
                  <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    <WifiOff className="h-3 w-3" />
                    Pending Offline Sync
                  </span>
                ) : dn.status === 'delivered' ? (
                  <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    Server Verified
                  </span>
                ) : null}
                {dn.immutable && (
                  <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                    <Lock className="h-3 w-3" />
                    Locked
                  </span>
                )}
              </div>
              <h1 className="mt-0.5 font-mono text-xl font-bold text-slate-900 dark:text-white">
                {dn.deliveryNumber}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                {customer?.id ? (
                  <button
                    type="button"
                    onClick={() => {
                      openCustomerRecord(customer.id);
                      setCurrentView('customers');
                    }}
                    className="inline-flex items-center gap-0.5 font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    {customer.name}
                    <ArrowUpRight className="h-3 w-3 print:hidden" />
                  </button>
                ) : (
                  <span className="font-semibold">{customer?.name || 'Customer'}</span>
                )}
                {dn.invoiceId && dn.invoiceNumber && (
                  <>
                    <span className="text-slate-300 dark:text-slate-600">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        openInvoiceRecord({
                          invoiceId: dn.invoiceId,
                          invoiceNumber: dn.invoiceNumber,
                          mode: 'workspace',
                        });
                        setCurrentView('invoices');
                      }}
                      className="inline-flex items-center gap-0.5 font-mono font-semibold text-blue-700 hover:underline dark:text-blue-400"
                    >
                      Invoice {dn.invoiceNumber}
                      <ArrowUpRight className="h-3 w-3 print:hidden" />
                    </button>
                  </>
                )}
                {dn.salesOrderNumber && (
                  <>
                    <span className="text-slate-300 dark:text-slate-600">·</span>
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                      SO {dn.salesOrderNumber}
                    </span>
                  </>
                )}
                <span className="text-slate-300 dark:text-slate-600">·</span>
                <span>Dispatch Date: {fmtDate(dn.dispatchDate)}</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <WorkspaceKpiTile
              label="Total Qty Dispatched"
              value={fmtQty(totals?.totalQuantityDispatched)}
              sub={`${totals?.lineCount ?? lines.length} line${(totals?.lineCount ?? lines.length) === 1 ? '' : 's'}`}
            />
            <WorkspaceKpiTile
              label="Delivery Attempts"
              value={String(attempts.length)}
              sub={attempts.length === 0 ? 'No failed attempts' : `Latest: ${attempts[0]?.outcome}`}
            />
            <WorkspaceKpiTile
              label="POD Status"
              value={
                proof
                  ? proof.confirmationMode === 'gps_exception'
                    ? 'Signed (GPS Exc.)'
                    : 'Verified POD'
                  : dn.status === 'cancelled'
                  ? 'Cancelled'
                  : dn.status === 'in_transit'
                  ? 'In Transit'
                  : 'Prepared'
              }
              sub={
                dn.deliveredAt
                  ? fmtDateTime(dn.deliveredAt)
                  : dn.dispatchedAt
                  ? `Out ${fmtDateTime(dn.dispatchedAt)}`
                  : dn.driverName || 'Unassigned'
              }
              tone={proof ? 'success' : dn.status === 'cancelled' ? 'danger' : 'warning'}
            />
          </div>
        </div>

        {/* Summary Two-Column Metadata */}
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 md:grid-cols-2 dark:border-white/[0.06]">
          <div>
            <h2 className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Customer &amp; Destination
            </h2>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Customer" value={customer?.name || '—'} strong />
              {customer?.contactName && customer.contactName !== customer.name && (
                <WorkspaceSpecRow label="Contact" value={customer.contactName} />
              )}
              <WorkspaceSpecRow label="Phone" value={customer?.phone || '—'} />
              <WorkspaceSpecRow label="Email" value={customer?.email || '—'} />
              <WorkspaceSpecRow label="Delivery Address" value={dn.deliveryAddress || customer?.address || '—'} />
            </dl>
          </div>
          <div>
            <h2 className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Dispatch &amp; Logistics
            </h2>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Scheduled Dispatch" value={fmtDate(dn.dispatchDate)} mono />
              <WorkspaceSpecRow
                label="Dispatched Timestamp"
                value={dn.dispatchedAt ? `${fmtDateTime(dn.dispatchedAt)}${dn.dispatchedBy ? ` (${dn.dispatchedBy})` : ''}` : 'Not dispatched yet'}
              />
              <WorkspaceSpecRow label="Driver" value={dn.driverName || 'Unassigned'} />
              <WorkspaceSpecRow label="Vehicle Reg" value={dn.vehicleReg || '—'} mono />
              <WorkspaceSpecRow label="Recipient (POD)" value={dn.recipientName || 'Pending signature'} />
              <WorkspaceSpecRow
                label="Delivered At"
                value={dn.deliveredAt ? fmtDateTime(dn.deliveredAt) : '—'}
              />
            </dl>
          </div>
        </div>

        {dn.notes && (
          <div className="mt-4 rounded-lg border border-slate-200/70 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-700 dark:border-white/[0.06] dark:bg-white/[0.03] dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-white">Notes / Instructions: </span>
            {dn.notes}
          </div>
        )}
      </div>

      {/* Tabs & Content */}
      <div className="rounded-xl border border-slate-200/80 bg-white shadow-xs dark:border-white/[0.08] dark:bg-slate-900">
        <div className="border-b border-slate-200/80 px-4 pt-2 print:hidden dark:border-white/[0.08]">
          <Tabs<DnTabId> tabs={tabs} value={activeTab} onChange={setActiveTab} />
        </div>

        <div className="p-4">
          {activeTab === 'items' && (
            lines.length === 0 ? (
              <EmptyState
                icon={<Truck className="h-6 w-6" />}
                title="No dispatched items"
                description="This delivery note has no line items recorded."
              />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                <table className="w-full text-left text-xs">
                  <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                    <tr>
                      <th className="w-10 px-3">#</th>
                      <th className="px-3">Description</th>
                      <th className="px-3">Source Reference</th>
                      <th className="px-3 text-right">Qty Dispatched</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {lines.map((line, idx) => (
                      <tr key={line.id} className="h-9">
                        <td className="px-3 font-mono text-slate-400">{idx + 1}</td>
                        <td className="px-3 font-medium text-slate-900 dark:text-slate-100">
                          {line.description}
                        </td>
                        <td className="px-3">
                          <div className="flex flex-wrap items-center gap-2">
                            {line.salesOrderNumber && (
                              <button
                                type="button"
                                onClick={() =>
                                  navigateByRecordReference({
                                    recordType: 'sales_order',
                                    recordId: line.salesOrderId,
                                    number: line.salesOrderNumber,
                                    setCurrentView,
                                  })
                                }
                                className="inline-flex items-center gap-0.5 font-mono text-[11px] font-semibold text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {line.salesOrderNumber}
                                <ArrowUpRight className="h-3 w-3 print:hidden" />
                              </button>
                            )}
                            {line.workOrderNumber && (
                              <button
                                type="button"
                                onClick={() =>
                                  navigateByRecordReference({
                                    recordType: 'work_order',
                                    recordId: line.workOrderId,
                                    number: line.workOrderNumber,
                                    setCurrentView,
                                  })
                                }
                                className="inline-flex items-center gap-0.5 font-mono text-[11px] font-semibold text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {line.workOrderNumber}
                                <ArrowUpRight className="h-3 w-3 print:hidden" />
                              </button>
                            )}
                            {line.printingJobNumber && (
                              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                Job {line.printingJobNumber}
                              </span>
                            )}
                            {!line.salesOrderNumber && !line.workOrderNumber && !line.printingJobNumber && (
                              <span className="text-slate-400">—</span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {fmtQty(line.quantityDispatched)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="h-9 border-t border-slate-200 bg-slate-50/80 font-semibold dark:border-white/[0.1] dark:bg-white/[0.04]">
                    <tr>
                      <td colSpan={3} className="px-3 text-right text-slate-600 dark:text-slate-300">
                        Total Quantity Dispatched
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                        {fmtQty(totals?.totalQuantityDispatched)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          )}

          {activeTab === 'attempts' && (
            <div className="space-y-5">
              {/* Failed Delivery Attempts */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  Delivery Attempt History ({attempts.length})
                </h3>
                {attempts.length === 0 ? (
                  <div className="rounded-lg border border-slate-200/80 p-4 text-xs text-slate-500 dark:border-white/[0.08]">
                    No unsuccessful or rescheduled delivery attempts recorded.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                        <tr>
                          <th className="px-3">Attempt #</th>
                          <th className="px-3">Timestamp</th>
                          <th className="px-3">Outcome</th>
                          <th className="px-3">Reason &amp; Notes</th>
                          <th className="px-3">GPS</th>
                          <th className="px-3">Recorded By</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {attempts.map(a => (
                          <tr key={a.id}>
                            <td className="px-3 py-2 font-mono font-bold">#{a.attemptNumber}</td>
                            <td className="px-3 py-2 font-mono">{fmtDateTime(a.attemptedAt)}</td>
                            <td className="px-3 py-2">
                              <StatusBadge tone="warning">{humanizeStatus(a.outcome)}</StatusBadge>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-slate-900 dark:text-white">{a.reason}</div>
                              {a.notes && <div className="text-2xs text-slate-500">{a.notes}</div>}
                            </td>
                            <td className="px-3 py-2 font-mono text-2xs">
                              {a.gpsLatitude != null && a.gpsLongitude != null ? (
                                <a
                                  href={safeOsmUrl(a.gpsLatitude, a.gpsLongitude)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-blue-600 hover:underline dark:text-blue-400"
                                >
                                  {a.gpsLatitude.toFixed(4)}, {a.gpsLongitude.toFixed(4)}
                                  {a.gpsAccuracyMeters != null ? ` (±${Math.round(a.gpsAccuracyMeters)}m)` : ''}
                                </a>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="px-3 py-2 text-slate-500">{a.recordedByUsername || a.driverName || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* GPS Telemetry Log */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-blue-500" />
                  GPS Location Telemetry ({gpsLogs.length})
                </h3>
                {gpsLogs.length === 0 ? (
                  <div className="rounded-lg border border-slate-200/80 p-4 text-xs text-slate-500 dark:border-white/[0.08]">
                    No GPS coordinates logged yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                        <tr>
                          <th className="px-3">Event</th>
                          <th className="px-3">Captured At</th>
                          <th className="px-3">Coordinates &amp; Accuracy</th>
                          <th className="px-3">Device</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {gpsLogs.map(g => (
                          <tr key={g.id}>
                            <td className="px-3 py-2 font-semibold capitalize">{g.eventType}</td>
                            <td className="px-3 py-2 font-mono">{fmtDateTime(g.capturedAt)}</td>
                            <td className="px-3 py-2 font-mono">
                              <a
                                href={safeOsmUrl(g.latitude, g.longitude)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-600 hover:underline dark:text-blue-400"
                              >
                                {g.latitude.toFixed(6)}, {g.longitude.toFixed(6)}
                              </a>
                              {g.accuracyMeters != null ? ` (±${Math.round(g.accuracyMeters)}m)` : ''}
                            </td>
                            <td className="px-3 py-2 text-2xs text-slate-500">{g.deviceInfo || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Status Lifecycle History */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-slate-500" />
                  Lifecycle Transition Ledger ({statusHistory.length})
                </h3>
                {statusHistory.length === 0 ? (
                  <div className="rounded-lg border border-slate-200/80 p-4 text-xs text-slate-500 dark:border-white/[0.08]">
                    No lifecycle transitions recorded yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {statusHistory.map(h => (
                      <div
                        key={h.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 px-3 py-2 text-xs dark:border-white/[0.08]"
                      >
                        <div>
                          <span className="font-semibold text-slate-900 dark:text-white capitalize">
                            {h.eventType.replace(/_/g, ' ')}
                          </span>
                          <span className="mx-1.5 text-slate-400">·</span>
                          <span className="font-mono text-2xs text-slate-600 dark:text-slate-300">
                            {h.fromStatus ? `${h.fromStatus} → ` : ''}
                            {h.toStatus}
                          </span>
                          {h.reason && (
                            <div className="mt-0.5 text-2xs text-slate-500">{h.reason}</div>
                          )}
                        </div>
                        <div className="text-right font-mono text-2xs text-slate-500">
                          <div>{fmtDateTime(h.occurredAt)}</div>
                          {h.actorUsername && <div className="font-sans">by {h.actorUsername}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'schedules' && (
            schedules.length === 0 ? (
              <EmptyState
                icon={<Calendar className="h-6 w-6" />}
                title="No dispatch schedules"
                description="No scheduled delivery windows have been linked to this delivery note."
              />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                <table className="w-full text-left text-xs">
                  <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                    <tr>
                      <th className="px-3">Scheduled Date</th>
                      <th className="px-3">Time Window</th>
                      <th className="px-3">Driver</th>
                      <th className="px-3">Vehicle</th>
                      <th className="px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {schedules.map(s => (
                      <tr key={s.id} className="h-9">
                        <td className="px-3 font-mono">{fmtDate(s.scheduledDate)}</td>
                        <td className="px-3 text-slate-600 dark:text-slate-300">{s.timeWindow || '—'}</td>
                        <td className="px-3 text-slate-800 dark:text-slate-200">{s.driverName || '—'}</td>
                        <td className="px-3 font-mono text-slate-600 dark:text-slate-300">{s.vehicleReg || '—'}</td>
                        <td className="px-3">
                          <StatusBadge tone={docStatusTone(s.status)}>{humanizeStatus(s.status)}</StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {activeTab === 'related' && (
            <WorkspaceRelatedTree
              rootLabel={dn.deliveryNumber}
              nodes={relatedNodes}
              emptyMessage="No linked invoice, sales order, or work order found for this delivery note."
            />
          )}

          {activeTab === 'attachments' && (
            <WorkspaceAttachmentsCard
              attachments={attachments}
              emptyMessage="No signed POD scans or gate pass files are attached to this delivery note."
            />
          )}

          {activeTab === 'audit' && (
            permissions.canReadAudit ? (
              <TransactionAuditTimeline
                entries={auditEntries}
                loading={false}
                error={null}
                emptyMessage="No audit log entries recorded for this delivery note."
              />
            ) : (
              <InlineAlert tone="info">
                Your role does not include audit log visibility for delivery notes.
              </InlineAlert>
            )
          )}
        </div>
      </div>

      {/* Immutable Proof of Delivery (POD) & Signature Record */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-xs dark:border-white/[0.08] dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Proof of Delivery (POD) Record &amp; Digital Signature
          </h2>
          {proof && (
            <div className="flex items-center gap-2">
              {isPendingOffline ? (
                <StatusBadge tone="warning" showIcon>Pending Offline Sync</StatusBadge>
              ) : (
                <StatusBadge tone="success" showIcon>Server Verified · Immutable</StatusBadge>
              )}
            </div>
          )}
        </div>

        {proof ? (
          <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-3">
            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-semibold text-slate-500">Recipient&apos;s Full Name</div>
                <div className="text-sm font-bold text-slate-900 dark:text-white">{proof.recipientName}</div>
              </div>
              <div>
                <div className="text-[11px] font-semibold text-slate-500">Actual Delivery Timestamp</div>
                <div className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {fmtDateTime(proof.deliveredAt)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold text-slate-500">Driver / Vehicle</div>
                <div className="text-xs text-slate-700 dark:text-slate-300">
                  {proof.driverName || dn.driverName || '—'}
                  {proof.vehicleReg || dn.vehicleReg ? ` (${proof.vehicleReg || dn.vehicleReg})` : ''}
                </div>
              </div>
              {proof.remarks && (
                <div>
                  <div className="text-[11px] font-semibold text-slate-500">Delivery Remarks</div>
                  <div className="text-xs text-slate-700 dark:text-slate-300">{proof.remarks}</div>
                </div>
              )}
            </div>

            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-semibold text-slate-500">Delivery GPS Location</div>
                {proof.gpsLatitude != null && proof.gpsLongitude != null ? (
                  <div className="mt-1 space-y-1">
                    <a
                      href={safeOsmUrl(proof.gpsLatitude, proof.gpsLongitude)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      <MapPin className="h-3.5 w-3.5" />
                      {proof.gpsLatitude.toFixed(6)}, {proof.gpsLongitude.toFixed(6)}
                    </a>
                    <div className="font-mono text-[11px] text-slate-500">
                      Accuracy: ±{proof.gpsAccuracyMeters != null ? Math.round(proof.gpsAccuracyMeters) : '—'}m
                      {proof.gpsCapturedAt ? ` · Captured ${fmtDateTime(proof.gpsCapturedAt)}` : ''}
                    </div>
                  </div>
                ) : (
                  <div className="mt-1 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                    <div className="font-semibold flex items-center gap-1">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Authorised GPS Exception
                    </div>
                    <div className="mt-0.5 text-2xs">{proof.exceptionReason || 'No coordinates recorded'}</div>
                  </div>
                )}
              </div>
              {proof.dispatchGpsLatitude != null && proof.dispatchGpsLongitude != null && (
                <div>
                  <div className="text-[11px] font-semibold text-slate-500">Dispatch Departure GPS</div>
                  <a
                    href={safeOsmUrl(proof.dispatchGpsLatitude, proof.dispatchGpsLongitude)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-[11px] text-slate-600 hover:underline dark:text-slate-300"
                  >
                    {proof.dispatchGpsLatitude.toFixed(6)}, {proof.dispatchGpsLongitude.toFixed(6)}
                  </a>
                </div>
              )}
              {proof.serverVerifiedAt && (
                <div className="text-[11px] text-slate-500">
                  Server verified: <span className="font-mono">{fmtDateTime(proof.serverVerifiedAt)}</span>
                </div>
              )}
            </div>

            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-semibold text-slate-500 mb-1">Captured Digital Signature</div>
                <div className="rounded-lg border border-slate-200 bg-white p-2 flex items-center justify-center dark:border-slate-700">
                  <img
                    src={proof.signatureDataUrl}
                    alt={`Recipient signature by ${proof.recipientName}`}
                    className="max-h-28 object-contain"
                  />
                </div>
              </div>
              {proof.photoDataUrl && (
                <div>
                  <div className="text-[11px] font-semibold text-slate-500 mb-1">Delivery Photograph</div>
                  <img
                    src={proof.photoDataUrl}
                    alt="Delivery proof photograph"
                    className="max-h-36 w-full rounded-lg border border-slate-200 object-cover dark:border-slate-700"
                  />
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {dn.status === 'cancelled'
                ? 'Delivery was cancelled prior to completion; no proof of delivery was captured.'
                : 'Awaiting driver arrival and signed Proof of Delivery confirmation.'}
            </p>
            <div className="mt-4 grid grid-cols-1 gap-6 sm:grid-cols-3">
              <div className="space-y-2">
                <div className="border-b border-slate-300 pb-2 text-xs font-semibold text-slate-900 dark:border-slate-700 dark:text-white">
                  {dn.driverName || '\u00A0'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Assigned Driver{dn.vehicleReg ? ` · ${dn.vehicleReg}` : ''}
                </div>
              </div>
              <div className="space-y-2">
                <div className="border-b border-slate-300 pb-2 text-xs font-semibold text-slate-900 dark:border-slate-700 dark:text-white">
                  {dn.recipientName || '\u00A0'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Received &amp; signed by (Customer)
                </div>
              </div>
              <div className="space-y-2">
                <div className="border-b border-slate-300 pb-2 font-mono text-xs font-semibold text-slate-900 dark:border-slate-700 dark:text-white">
                  {dn.deliveredAt ? fmtDateTime(dn.deliveredAt) : '\u00A0'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Date &amp; time received
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: 'Delivery Note',
          documentNumber: dn.deliveryNumber,
          documentKind: 'delivery_note',
          documentId: dn.id,
          customerId: customer?.id,
          sourceModule: 'delivery_note_workspace',
          recipientName: customer?.name || dn.recipientName || undefined,
          recipientEmail: customer?.email || undefined,
          recipientPhone: customer?.phone || undefined,
          dateLabel: fmtDate(dn.dispatchDate),
          statusLabel: humanizeStatus(dn.status),
          summaryText: [
            `Delivery Note: ${dn.deliveryNumber}`,
            customer?.name ? `Customer: ${customer.name}` : null,
            dn.invoiceNumber ? `Linked Invoice: ${dn.invoiceNumber}` : null,
            `Dispatch Date: ${fmtDate(dn.dispatchDate)} · Items: ${lines.length}`,
          ]
            .filter(Boolean)
            .join('\n'),
        }}
      />
    </div>
  );
};

export default DeliveryNoteDetailsWorkspace;
