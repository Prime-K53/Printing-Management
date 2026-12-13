import React, { useCallback, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  ClipboardList,
  Factory,
  FileText,
  History,
  Info,
  Package,
  Printer,
  RefreshCw,
  Send,
  Truck,
  XCircle,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  navigateByRecordReference,
  openCustomerRecord,
  openInventoryRecord,
  openInvoiceRecord,
} from '../../services/recordNavigation';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { TransactionAuditTimeline } from '../../transaction-interaction';
import { printVerifiedBackendDocument } from '../../pdf/verifiedPrint';
import { appDialog } from '../../design-system';
import {
  Button,
  EmptyState,
  InlineAlert,
  MobileRecordCard,
  StatusBadge,
  Tabs,
  type TabOption,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  WorkspaceApprovalsCard,
  WorkspaceAttachmentsCard,
  WorkspaceErrorState,
  WorkspaceKpiTile,
  WorkspaceLoadingState,
  WorkspaceRelatedTree,
  WorkspaceSpecRow,
  docStatusTone,
  fmtDate,
  fmtDateTime,
  fmtQty,
  humanizeStatus,
  type RelatedDocNode,
} from './DocumentWorkspaceParts';

export interface SalesOrderDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onConfirm?: (soId: number) => void;
  onCancel?: (soId: number) => void;
  onCreateDelivery?: () => void;
  onCreateInvoice?: () => void;
  onPrint?: () => void;
  moreActionsNode?: React.ReactNode;
}

type SoTabId =
  | 'items'
  | 'fulfilment'
  | 'billing'
  | 'related'
  | 'attachments'
  | 'approvals'
  | 'activity';

export const SalesOrderDetailsWorkspace: React.FC<SalesOrderDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onConfirm,
  onCancel,
  onCreateDelivery,
  onCreateInvoice,
  onPrint,
  moreActionsNode,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const { width: viewportWidth } = useResponsiveHeader();
  const isMobileView = viewportWidth < 768;
  const [activeTab, setActiveTab] = useState<SoTabId>('items');
  const [sendOpen, setSendOpen] = useState(false);

  const so = workspace?.salesOrder ?? null;
  const customer = workspace?.customer ?? null;
  const totals = workspace?.totals ?? null;
  const lines: any[] = workspace?.lines ?? [];
  const workOrders: any[] = workspace?.workOrders ?? [];
  const reservations: any[] = workspace?.reservations ?? [];
  const deliveryNotes: any[] = workspace?.deliveryNotes ?? [];
  const invoices: any[] = workspace?.invoices ?? [];
  const receipts: any[] = workspace?.receipts ?? [];
  const attachments: any[] = workspace?.attachments ?? [];
  const approvals: any[] = workspace?.approvals ?? [];
  const auditEntries: any[] = workspace?.auditEntries ?? [];
  const permissions = workspace?.permissions ?? {};

  const currencyCode = so?.currencyCode || companyProfile.currency || 'MWK';
  const fmtMoney = useCallback(
    (v: string | number | null | undefined) => {
      if (v === null || v === undefined || v === '') return '—';
      const n = Number(v);
      return Number.isFinite(n) ? formatCurrency(n, currencyCode) : String(v);
    },
    [currencyCode]
  );

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!so) return [];
    const nodes: RelatedDocNode[] = [];

    if (so.estimateNumber) {
      nodes.push({
        id: `est-${so.estimateId}`,
        type: 'Quotation / Estimate',
        number: so.estimateNumber,
        meta: so.estimateDate ? `Quoted ${fmtDate(so.estimateDate)}` : 'Originating quotation',
        onClick: () =>
          navigateByRecordReference({
            number: so.estimateNumber,
            recordId: so.estimateId,
            recordType: 'quote',
            setCurrentView,
          }),
      });
    }

    for (const wo of workOrders) {
      const children: RelatedDocNode[] = [];
      if (wo.printingJobNumber) {
        children.push({
          id: `pj-${wo.printingJobId}`,
          type: 'Printing Job',
          number: wo.printingJobNumber,
          status: wo.printingJobStatus,
          meta: 'Linked production job',
        });
      }
      nodes.push({
        id: `wo-${wo.id}`,
        type: 'Work Order',
        number: wo.workOrderNumber,
        status: wo.status,
        meta: `Ordered ${fmtQty(wo.quantityOrdered)} · Completed ${fmtQty(wo.quantityCompleted)}${wo.dueDate ? ` · Due ${fmtDate(wo.dueDate)}` : ''}`,
        children,
      });
    }

    for (const dn of deliveryNotes) {
      nodes.push({
        id: `dn-${dn.id}`,
        type: 'Delivery Note',
        number: dn.deliveryNumber,
        status: dn.status,
        meta: `Dispatched ${fmtDate(dn.dispatchDate)} · Qty ${fmtQty(dn.qtyDeliveredForOrder)}${dn.recipientName ? ` · Recipient: ${dn.recipientName}` : ''}`,
        onClick: () =>
          navigateByRecordReference({
            number: dn.deliveryNumber,
            recordId: dn.id,
            setCurrentView,
          }),
      });
    }

    for (const inv of invoices) {
      const invReceipts: RelatedDocNode[] = receipts
        .filter((r: any) => Number(r.invoiceId) === Number(inv.id))
        .map((r: any) => ({
          id: `rcpt-${r.paymentId}-${inv.id}`,
          type: 'Payment Receipt',
          number: r.receiptNumber,
          status: r.status,
          meta: `${fmtDate(r.paymentDate)} · ${humanizeStatus(r.paymentMethod)}`,
          amount: fmtMoney(r.allocatedAmount),
          onClick: () =>
            navigateByRecordReference({
              number: r.receiptNumber,
              recordId: r.paymentId,
              recordType: 'receipt',
              setCurrentView,
            }),
        }));

      nodes.push({
        id: `inv-${inv.id}`,
        type: 'Invoice',
        number: inv.invoiceNumber,
        status: inv.status,
        meta: `Issued ${fmtDate(inv.invoiceDate)} · Balance ${fmtMoney(inv.balanceDue)}`,
        amount: fmtMoney(inv.orderLinkedAmount),
        onClick: () => {
          openInvoiceRecord({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, mode: 'workspace' });
          setCurrentView('invoices');
        },
        children: invReceipts,
      });
    }

    return nodes;
  }, [so, workOrders, deliveryNotes, invoices, receipts, fmtMoney, setCurrentView]);

  const inlineApprovalEvents = useMemo(() => {
    if (!so) return [];
    const events: Array<{
      label: string;
      actor?: string | null;
      at?: string | null;
      note?: string | null;
      tone: 'success' | 'danger' | 'info' | 'warning' | 'neutral';
    }> = [];
    if (so.confirmedAt) {
      events.push({
        label: 'Order Confirmed',
        actor: so.confirmedBy,
        at: so.confirmedAt,
        tone: 'success',
      });
    }
    if (so.cancelledAt) {
      events.push({
        label: 'Order Cancelled',
        actor: so.cancelledBy,
        at: so.cancelledAt,
        note: so.cancelReason,
        tone: 'danger',
      });
    }
    return events;
  }, [so]);

  const tabs = useMemo<TabOption<SoTabId>[]>(() => {
    const fulfilmentCount = workOrders.length + reservations.length + deliveryNotes.length;
    const billingCount = invoices.length + receipts.length;
    return [
      { id: 'items', label: 'Order Items', badge: lines.length },
      { id: 'fulfilment', label: 'Fulfilment & Production', badge: fulfilmentCount },
      { id: 'billing', label: 'Invoices & Receipts', badge: billingCount },
      { id: 'related', label: 'Related Documents', badge: relatedNodes.length },
      { id: 'attachments', label: 'Attachments', badge: attachments.length },
      {
        id: 'approvals',
        label: 'Approvals',
        badge: approvals.length + inlineApprovalEvents.length,
      },
      { id: 'activity', label: 'Activity', badge: auditEntries.length },
    ];
  }, [
    lines.length,
    workOrders.length,
    reservations.length,
    deliveryNotes.length,
    invoices.length,
    receipts.length,
    relatedNodes.length,
    attachments.length,
    approvals.length,
    inlineApprovalEvents.length,
    auditEntries.length,
  ]);

  if (loading && !workspace) {
    return (
      <WorkspaceLoadingState
        backLabel="Sales Orders"
        onBack={onBack}
        label="Loading sales order details…"
      />
    );
  }

  if (error || !so) {
    return (
      <WorkspaceErrorState
        backLabel="Sales Orders"
        onBack={onBack}
        onRetry={onRefresh}
        error={error || 'Sales order could not be found.'}
      />
    );
  }

  const handlePrintAction = () => {
    if (onPrint) {
      onPrint();
    } else {
      void printVerifiedBackendDocument('sales_order', so.id).catch(err =>
        void appDialog.alert({
          title: 'Verification QR Required',
          message: err?.message || 'Unable to prepare verified sales order print',
          tone: 'amber',
        })
      );
    }
  };

  const remainingUninvoicedNum = Number(totals?.remainingUninvoiced ?? 0);
  const outstandingQtyNum = Number(totals?.outstandingQty ?? 0);

  return (
    <div className="space-y-4">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Sales Orders
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onRefresh} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {permissions.canConfirm && onConfirm && (
            <Button size="sm" variant="primary" onClick={() => onConfirm(so.id)}>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Confirm Order
            </Button>
          )}
          {permissions.canDeliver && onCreateDelivery && (
            <Button size="sm" variant="secondary" onClick={onCreateDelivery}>
              <Truck className="h-3.5 w-3.5" />
              Create Delivery
            </Button>
          )}
          {permissions.canInvoice && onCreateInvoice && (
            <Button size="sm" variant="emerald" onClick={onCreateInvoice}>
              <FileText className="h-3.5 w-3.5" />
              Create Invoice
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setSendOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            Send
          </Button>
          <Button size="sm" variant="secondary" onClick={handlePrintAction}>
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
          {permissions.canCancel && onCancel && (
            <Button size="sm" variant="ghost" onClick={() => onCancel(so.id)}>
              <XCircle className="h-3.5 w-3.5 text-rose-600" />
              Cancel
            </Button>
          )}
          {moreActionsNode}
        </div>
      </div>

      {/* Header Card */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Sales Order
              </span>
              <StatusBadge tone={docStatusTone(so.status)}>
                {humanizeStatus(so.status)}
              </StatusBadge>
              <StatusBadge tone={docStatusTone(so.fulfilmentStatus)}>
                Fulfilment: {humanizeStatus(so.fulfilmentStatus)}
              </StatusBadge>
              <StatusBadge tone={docStatusTone(so.invoicingStatus)}>
                Invoicing: {humanizeStatus(so.invoicingStatus)}
              </StatusBadge>
            </div>
            <h1 className="font-mono text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              {so.salesOrderNumber}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              {customer && (
                <span>
                  Customer:{' '}
                  <button
                    type="button"
                    onClick={() => {
                      openCustomerRecord(customer.id);
                      setCurrentView('customers');
                    }}
                    className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    {customer.name}
                  </button>
                  {customer.parentCustomerName && (
                    <span className="text-slate-500"> ({customer.parentCustomerName})</span>
                  )}
                </span>
              )}
              <span>· Order date: {fmtDate(so.orderDate)}</span>
              {so.dueDate && <span>· Due: {fmtDate(so.dueDate)}</span>}
              {so.estimateNumber && (
                <span>
                  · Quote:{' '}
                  <RecordNumberLink number={so.estimateNumber} />
                </span>
              )}
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500 dark:text-slate-400">
            <div>Created by {so.createdBy || 'System'}</div>
            <div>{fmtDateTime(so.createdAt)}</div>
            {so.updatedAt && <div>Updated {fmtDateTime(so.updatedAt)}</div>}
          </div>
        </div>

        {/* KPI Strip */}
        <div className="mt-4 grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 min-[900px]:grid-cols-4">
          <WorkspaceKpiTile
            label="Order Value"
            value={fmtMoney(totals?.total)}
            sub={`Subtotal ${fmtMoney(totals?.subtotal)} · Tax ${fmtMoney(totals?.taxAmount)}`}
          />
          <WorkspaceKpiTile
            label="Fulfilment Progress"
            value={`${fmtQty(totals?.deliveredQty)} / ${fmtQty(totals?.orderedQty)}`}
            sub={
              outstandingQtyNum > 0
                ? `${fmtQty(totals?.outstandingQty)} remaining to deliver`
                : 'Fully delivered'
            }
            tone={
              so.fulfilmentStatus === 'fulfilled'
                ? 'success'
                : so.fulfilmentStatus === 'cancelled'
                  ? 'danger'
                  : 'default'
            }
          />
          <WorkspaceKpiTile
            label="Invoiced Amount"
            value={fmtMoney(totals?.invoicedAmount)}
            sub={`${invoices.length} linked invoice${invoices.length === 1 ? '' : 's'}`}
            tone={so.invoicingStatus === 'invoiced' ? 'success' : 'default'}
          />
          <WorkspaceKpiTile
            label="Remaining Uninvoiced"
            value={fmtMoney(totals?.remainingUninvoiced)}
            sub={humanizeStatus(so.invoicingStatus)}
            tone={remainingUninvoicedNum > 0 ? 'warning' : 'success'}
          />
        </div>
      </div>

      {so.status === 'cancelled' && (
        <InlineAlert tone="error">
          <strong>Sales order cancelled:</strong>{' '}
          {so.cancelReason || 'This order was cancelled and cannot be fulfilled or invoiced.'}
        </InlineAlert>
      )}

      {/* Customer & Financial Summary Grid */}
      <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-3">
        <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <Building2 className="h-3.5 w-3.5" />
            Customer Account
          </div>
          {customer ? (
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow
                label="Account"
                value={
                  <button
                    type="button"
                    onClick={() => {
                      openCustomerRecord(customer.id);
                      setCurrentView('customers');
                    }}
                    className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    {customer.name}
                  </button>
                }
              />
              {customer.parentCustomerName && (
                <WorkspaceSpecRow
                  label="Parent Organisation"
                  value={
                    customer.parentCustomerId ? (
                      <button
                        type="button"
                        onClick={() => {
                          openCustomerRecord(customer.parentCustomerId);
                          setCurrentView('customers');
                        }}
                        className="text-blue-700 hover:underline dark:text-blue-400"
                      >
                        {customer.parentCustomerName}
                      </button>
                    ) : (
                      customer.parentCustomerName
                    )
                  }
                />
              )}
              {customer.contactName && (
                <WorkspaceSpecRow label="Contact" value={customer.contactName} />
              )}
              {customer.phone && <WorkspaceSpecRow label="Phone" value={customer.phone} />}
              {customer.email && <WorkspaceSpecRow label="Email" value={customer.email} />}
              {customer.termsLabel && (
                <WorkspaceSpecRow label="Terms" value={customer.termsLabel} />
              )}
              {customer.accountBalance != null && (
                <WorkspaceSpecRow
                  label="Open AR Balance"
                  value={fmtMoney(customer.accountBalance)}
                  mono
                />
              )}
              {customer.creditLimit != null && (
                <WorkspaceSpecRow
                  label="Credit Limit"
                  value={fmtMoney(customer.creditLimit)}
                  mono
                />
              )}
            </dl>
          ) : (
            <p className="text-xs text-slate-500">No customer details.</p>
          )}
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <ClipboardList className="h-3.5 w-3.5" />
            Order Specifications
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            <WorkspaceSpecRow label="Order Date" value={fmtDate(so.orderDate)} />
            <WorkspaceSpecRow label="Expected Delivery" value={fmtDate(so.dueDate)} />
            <WorkspaceSpecRow label="Currency" value={currencyCode} mono />
            <WorkspaceSpecRow label="Reserved Qty" value={fmtQty(totals?.reservedQty)} mono />
            <WorkspaceSpecRow
              label="In Production Qty"
              value={fmtQty(totals?.inProductionQty)}
              mono
            />
            {customer?.shippingAddress && (
              <WorkspaceSpecRow label="Ship To" value={customer.shippingAddress} />
            )}
            {so.notes && <WorkspaceSpecRow label="Notes" value={so.notes} />}
          </dl>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <FileText className="h-3.5 w-3.5" />
            Financial Summary
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            <WorkspaceSpecRow label="Subtotal" value={fmtMoney(totals?.subtotal)} mono />
            <WorkspaceSpecRow
              label={`Tax (${fmtQty(so.taxRate)}%)`}
              value={fmtMoney(totals?.taxAmount)}
              mono
            />
            <WorkspaceSpecRow label="Order Total" value={fmtMoney(totals?.total)} mono strong />
            <WorkspaceSpecRow
              label="Invoiced to Date"
              value={fmtMoney(totals?.invoicedAmount)}
              mono
            />
            <WorkspaceSpecRow
              label="Remaining Uninvoiced"
              value={fmtMoney(totals?.remainingUninvoiced)}
              mono
              strong
            />
          </dl>
          <div className="mt-2.5 flex items-start gap-1.5 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px] text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            <span>
              Sales orders represent commercial commitments, not posted receivables. Revenue and AR
              are posted only when invoices are issued.
            </span>
          </div>
        </div>
      </div>

      {/* Tabs Section */}
      <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="border-b border-slate-200/80 px-4 pt-2 dark:border-white/[0.08]">
          <Tabs<SoTabId> tabs={tabs} value={activeTab} onChange={setActiveTab} />
        </div>

        <div className="p-4">
          {activeTab === 'items' && (
            lines.length === 0 ? (
              <div className="rounded-lg border border-slate-200/80 px-3 py-8 text-center text-xs text-slate-500 dark:border-white/[0.08]">
                No line items on this sales order.
              </div>
            ) : isMobileView ? (
              <div className="record-card-list">
                {lines.map((l: any) => (
                  <MobileRecordCard
                    key={l.id}
                    title={
                      l.itemId ? (
                        <button
                          type="button"
                          onClick={() => {
                            openInventoryRecord({ recordId: l.itemId, recordNumber: l.itemSku });
                            setCurrentView('inventory');
                          }}
                          className="text-left font-semibold text-blue-700 hover:underline dark:text-blue-400"
                        >
                          {l.itemSku ? `${l.itemSku} · ` : ''}
                          {l.description}
                        </button>
                      ) : (
                        l.description
                      )
                    }
                    subtitle={humanizeStatus(l.fulfillmentType)}
                    badge={<StatusBadge tone={docStatusTone(l.status)}>{humanizeStatus(l.status)}</StatusBadge>}
                    amount={fmtMoney(l.amount)}
                    fields={[
                      { label: 'Ordered', value: fmtQty(l.quantity), mono: true },
                      { label: 'Delivered', value: fmtQty(l.qtyDelivered), mono: true },
                      { label: 'Invoiced', value: fmtQty(l.qtyInvoiced), mono: true },
                      { label: 'Rate', value: fmtMoney(l.rate), mono: true },
                      ...(permissions.canReadCosts
                        ? [{ label: 'Unit Cost', value: l.unitCost != null ? fmtMoney(l.unitCost) : '—', mono: true }]
                        : []),
                    ]}
                  />
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                <table className="w-full text-left text-xs">
                  <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                    <tr>
                      <th className="px-3">Item / Description</th>
                      <th className="px-3">Fulfilment</th>
                      <th className="px-3 text-right">Ordered</th>
                      <th className="px-3 text-right">Reserved</th>
                      <th className="px-3 text-right">In Prod</th>
                      <th className="px-3 text-right">Delivered</th>
                      <th className="px-3 text-right">Invoiced</th>
                      <th className="px-3 text-right">Rate</th>
                      {permissions.canReadCosts && <th className="px-3 text-right">Unit Cost</th>}
                      <th className="px-3 text-right">Amount</th>
                      <th className="px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {lines.map((l: any) => (
                      <tr key={l.id} className="min-h-9 hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-900 dark:text-white">
                            {l.itemId ? (
                              <button
                                type="button"
                                onClick={() => {
                                  openInventoryRecord({ recordId: l.itemId, recordNumber: l.itemSku });
                                  setCurrentView('inventory');
                                }}
                                className="text-left font-semibold text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {l.itemSku ? `${l.itemSku} · ` : ''}
                                {l.description}
                              </button>
                            ) : (
                              l.description
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-slate-500 dark:text-slate-400">
                            {l.itemType && <span>{humanizeStatus(l.itemType)}</span>}
                            {l.paperSpec && (
                              <span>
                                · Paper: {l.paperSpec.size || l.paperSpec.code}
                                {l.paperSpec.gsm ? ` ${l.paperSpec.gsm}gsm` : ''}
                                {l.paperSpec.finish ? ` ${l.paperSpec.finish}` : ''}
                              </span>
                            )}
                            {l.bomComponentCount > 0 && (
                              <span>· BOM: {l.bomComponentCount} components</span>
                            )}
                            {l.availableStock != null && (
                              <span>· Avail stock: {fmtQty(l.availableStock)} {l.unit}</span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 text-[11px] text-slate-600 dark:text-slate-300">
                          {humanizeStatus(l.fulfillmentType)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">
                          {fmtQty(l.quantity)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {fmtQty(l.qtyReserved)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {fmtQty(l.qtyInProduction)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">
                          {fmtQty(l.qtyDelivered)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">
                          {fmtQty(l.qtyInvoiced)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">
                          {fmtMoney(l.rate)}
                        </td>
                        {permissions.canReadCosts && (
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-500">
                            {l.unitCost != null ? fmtMoney(l.unitCost) : '—'}
                          </td>
                        )}
                        <td className="whitespace-nowrap px-3 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {fmtMoney(l.amount)}
                        </td>
                        <td className="whitespace-nowrap px-3">
                          <StatusBadge tone={docStatusTone(l.status)}>
                            {humanizeStatus(l.status)}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {activeTab === 'fulfilment' && (
            <div className="space-y-5">
              {/* Work Orders */}
              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <Factory className="h-3.5 w-3.5" />
                  Production Work Orders ({workOrders.length})
                </h3>
                {workOrders.length === 0 ? (
                  <EmptyState
                    icon={<Factory className="h-5 w-5" />}
                    title="No work orders"
                    description="Printed or BOM-based line items generate production work orders once confirmed."
                  />
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3">Work Order</th>
                          <th className="px-3">Printing Job</th>
                          <th className="px-3">Due Date</th>
                          <th className="px-3 text-right">Ordered</th>
                          <th className="px-3 text-right">Completed</th>
                          <th className="px-3 text-right">Delivered</th>
                          <th className="px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {workOrders.map((wo: any) => (
                          <tr key={wo.id} className="h-9">
                            <td className="px-3 font-mono font-semibold text-slate-900 dark:text-white">
                              {wo.workOrderNumber}
                            </td>
                            <td className="px-3 font-mono text-slate-600 dark:text-slate-300">
                              {wo.printingJobNumber || '—'}
                            </td>
                            <td className="px-3">{fmtDate(wo.dueDate)}</td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtQty(wo.quantityOrdered)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtQty(wo.quantityCompleted)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtQty(wo.quantityDelivered)}
                            </td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(wo.status)}>
                                {humanizeStatus(wo.status)}
                              </StatusBadge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Stock Reservations */}
              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <Package className="h-3.5 w-3.5" />
                  Stock Reservations ({reservations.length})
                </h3>
                {reservations.length === 0 ? (
                  <p className="text-xs text-slate-500">No inventory stock reservations linked.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3">Item</th>
                          <th className="px-3">Location</th>
                          <th className="px-3 text-right">Reserved</th>
                          <th className="px-3 text-right">Fulfilled</th>
                          <th className="px-3 text-right">Released</th>
                          <th className="px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {reservations.map((r: any) => (
                          <tr key={r.id} className="h-9">
                            <td className="px-3 font-medium">
                              {r.itemSku ? `${r.itemSku} · ` : ''}
                              {r.itemName || `Item #${r.itemId}`}
                            </td>
                            <td className="px-3 text-slate-600 dark:text-slate-300">
                              {r.location}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtQty(r.quantityReserved)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtQty(r.quantityFulfilled)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtQty(r.quantityReleased)}
                            </td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(r.status)}>
                                {humanizeStatus(r.status)}
                              </StatusBadge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Delivery Notes */}
              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <Truck className="h-3.5 w-3.5" />
                  Delivery Notes ({deliveryNotes.length})
                </h3>
                {deliveryNotes.length === 0 ? (
                  <p className="text-xs text-slate-500">No deliveries recorded for this order yet.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3">Delivery Note</th>
                          <th className="px-3">Dispatch Date</th>
                          <th className="px-3">Delivered</th>
                          <th className="px-3">Driver / Recipient</th>
                          <th className="px-3 text-right">Qty</th>
                          <th className="px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {deliveryNotes.map((dn: any) => (
                          <tr key={dn.id} className="h-9">
                            <td className="px-3">
                              <RecordNumberLink number={dn.deliveryNumber} />
                            </td>
                            <td className="px-3">{fmtDate(dn.dispatchDate)}</td>
                            <td className="px-3">{fmtDate(dn.deliveredAt)}</td>
                            <td className="px-3 text-slate-600 dark:text-slate-300">
                              {[dn.driverName, dn.recipientName].filter(Boolean).join(' · ') || '—'}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtQty(dn.qtyDeliveredForOrder)}
                            </td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(dn.status)}>
                                {humanizeStatus(dn.status)}
                              </StatusBadge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'billing' && (
            <div className="space-y-5">
              <div>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Linked Invoices ({invoices.length})
                </h3>
                {invoices.length === 0 ? (
                  <EmptyState
                    icon={<FileText className="h-5 w-5" />}
                    title="No invoices issued"
                    description="Invoicing is tracked independently of delivery. Create an invoice to bill this sales order."
                  />
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3">Invoice</th>
                          <th className="px-3">Date</th>
                          <th className="px-3">Due</th>
                          <th className="px-3 text-right">Order Amount</th>
                          <th className="px-3 text-right">Invoice Total</th>
                          <th className="px-3 text-right">Paid</th>
                          <th className="px-3 text-right">Balance</th>
                          <th className="px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {invoices.map((inv: any) => (
                          <tr key={inv.id} className="h-9">
                            <td className="px-3">
                              <button
                                type="button"
                                onClick={() => {
                                  openInvoiceRecord({
                                    invoiceId: inv.id,
                                    invoiceNumber: inv.invoiceNumber,
                                    mode: 'workspace',
                                  });
                                  setCurrentView('invoices');
                                }}
                                className="font-mono font-bold text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {inv.invoiceNumber}
                              </button>
                            </td>
                            <td className="px-3">{fmtDate(inv.invoiceDate)}</td>
                            <td className="px-3">{fmtDate(inv.dueDate)}</td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtMoney(inv.orderLinkedAmount)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtMoney(inv.total)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">
                              {fmtMoney(inv.amountPaid)}
                            </td>
                            <td className="px-3 text-right font-mono font-semibold tabular-nums">
                              {fmtMoney(inv.balanceDue)}
                            </td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(inv.status)}>
                                {humanizeStatus(inv.status)}
                              </StatusBadge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Customer Payment Receipts ({receipts.length})
                </h3>
                {receipts.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No customer payments have been allocated to invoices linked to this order yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3">Receipt</th>
                          <th className="px-3">Date</th>
                          <th className="px-3">Method</th>
                          <th className="px-3">Applied to Invoice</th>
                          <th className="px-3 text-right">Allocated</th>
                          <th className="px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {receipts.map((r: any, idx: number) => (
                          <tr key={`${r.paymentId}-${r.invoiceId}-${idx}`} className="h-9">
                            <td className="px-3">
                              <RecordNumberLink number={r.receiptNumber} />
                            </td>
                            <td className="px-3">{fmtDate(r.paymentDate)}</td>
                            <td className="px-3">{humanizeStatus(r.paymentMethod)}</td>
                            <td className="px-3">
                              <RecordNumberLink number={r.invoiceNumber} />
                            </td>
                            <td className="px-3 text-right font-mono font-semibold tabular-nums">
                              {fmtMoney(r.allocatedAmount)}
                            </td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(r.status)}>
                                {humanizeStatus(r.status)}
                              </StatusBadge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'related' && (
            <WorkspaceRelatedTree
              rootLabel={`${so.salesOrderNumber} (Sales Order)`}
              nodes={relatedNodes}
              emptyMessage="No quotations, work orders, delivery notes, or invoices linked yet."
            />
          )}

          {activeTab === 'attachments' && (
            <WorkspaceAttachmentsCard
              attachments={attachments}
              emptyMessage="No artwork proofs, LPOs, or supporting files attached to this sales order."
            />
          )}

          {activeTab === 'approvals' && (
            <WorkspaceApprovalsCard
              approvals={approvals}
              fmtMoney={fmtMoney}
              inlineEvents={inlineApprovalEvents}
            />
          )}

          {activeTab === 'activity' && (
            <div>
              <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <History className="h-3.5 w-3.5" />
                Sales Order Activity Timeline
              </div>
              <TransactionAuditTimeline
                entries={auditEntries}
                loading={false}
                error={null}
                notice={
                  permissions.canReadAudit
                    ? null
                    : 'Viewing the activity timeline requires audit log read permission.'
                }
                emptyMessage="No audit events recorded for this sales order yet."
              />
            </div>
          )}
        </div>
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: 'Sales Order',
          documentNumber: so.salesOrderNumber,
          title: `Sales Order ${so.salesOrderNumber}`,
          documentKind: 'sales_order',
          documentId: so.id,
          customerId: customer?.id,
          sourceModule: 'sales_order_workspace',
          recipientName: customer?.name || undefined,
          recipientEmail: customer?.email || undefined,
          recipientPhone: customer?.phone || undefined,
          amountLabel: fmtMoney(totals?.total),
          dateLabel: fmtDate(so.orderDate),
          statusLabel: humanizeStatus(so.status),
          summaryText: [
            `Sales Order: ${so.salesOrderNumber} (Order confirmation — not a tax invoice or payment receipt)`,
            `Customer: ${customer?.name || 'Customer'}`,
            `Order Date: ${fmtDate(so.orderDate)}${so.dueDate ? ` · Due: ${fmtDate(so.dueDate)}` : ''}`,
            `Total Commitment: ${fmtMoney(totals?.total)}`,
            `Fulfilment: ${humanizeStatus(so.fulfilmentStatus)} · Invoicing: ${humanizeStatus(so.invoicingStatus)}`,
          ].join('\n'),
        }}
      />
    </div>
  );
};
