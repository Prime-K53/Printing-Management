import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRightCircle,
  Ban,
  Building2,
  CheckCircle2,
  ClipboardList,
  Lock,
  PackageCheck,
  Printer,
  RefreshCw,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  openInventoryRecord,
  openJournalRecord,
  openVendorRecord,
} from '../../services/recordNavigation';
import { TransactionAuditTimeline } from '../../transaction-interaction';
import { printVerifiedBackendDocument } from '../../pdf/verifiedPrint';
import { appDialog } from '../../design-system';
import {
  Button,
  EmptyState,
  InlineAlert,
  StatusBadge,
  Tabs,
  type TabOption,
} from '../common/ui';
import {
  WorkspaceApprovalsCard,
  WorkspaceAttachmentsCard,
  WorkspaceErrorState,
  WorkspaceJournalCard,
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

/* ============================================================================
 * 1. GOODS RECEIVED NOTE (GRN) WORKSPACE — Inventory Control Record
 * ========================================================================== */

export interface GoodsReceiptDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onOpenPurchaseOrder?: (poId: number) => void;
  onOpenBill?: (billId: number) => void;
}

export const GoodsReceiptDetailsWorkspace: React.FC<GoodsReceiptDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onOpenPurchaseOrder,
  onOpenBill,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<'items' | 'journal' | 'related' | 'attachments' | 'activity'>('items');
  const fmtMoney = (v: string | number | null | undefined) =>
    formatCurrency(Number(v ?? 0), companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.goodsReceipt) return [];
    const gr = workspace.goodsReceipt;
    const nodes: RelatedDocNode[] = [
      {
        id: `po-${gr.purchaseOrderId}`,
        type: 'Purchase Order',
        number: gr.poNumber,
        status: gr.poStatus,
        meta: gr.poDate ? `Ordered ${fmtDate(gr.poDate)}` : undefined,
        onClick: onOpenPurchaseOrder ? () => onOpenPurchaseOrder(gr.purchaseOrderId) : undefined,
      },
    ];
    if (gr.billId && gr.billNumber) {
      nodes.push({
        id: `bill-${gr.billId}`,
        type: 'Supplier Bill',
        number: gr.billNumber,
        status: gr.billStatus,
        amount: gr.billTotal ? fmtMoney(gr.billTotal) : undefined,
        onClick: onOpenBill ? () => onOpenBill(gr.billId) : undefined,
      });
    }
    if (workspace.journal?.entryNumber) {
      nodes.push({
        id: `je-${workspace.journal.id}`,
        type: 'Journal Entry',
        number: workspace.journal.entryNumber,
        status: workspace.journal.isBalanced ? 'posted' : 'discrepancy',
        meta: `Posted ${fmtDate(workspace.journal.txnDate)}`,
        amount: fmtMoney(workspace.journal.totalDebit),
        onClick: () => {
          openJournalRecord({ recordNumber: workspace.journal.entryNumber });
          setCurrentView('accounts');
        },
      });
    }
    return nodes;
  }, [workspace, onOpenPurchaseOrder, onOpenBill, setCurrentView]);

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Goods Receipts" onBack={onBack} label="Loading goods received note…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Goods Receipts" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.goodsReceipt) return null;

  const { goodsReceipt: gr, vendor, totals, lines = [], journal, attachments = [], auditEntries = [], permissions = {} } = workspace;

  const tabs: TabOption<'items' | 'journal' | 'related' | 'attachments' | 'activity'>[] = [
    { id: 'items', label: 'Received Lines', badge: lines.length },
    { id: 'journal', label: 'Inventory Accrual GL' },
    { id: 'related', label: 'Related Docs', badge: relatedNodes.length },
    { id: 'attachments', label: 'Attachments', badge: attachments.length || undefined },
    { id: 'activity', label: 'Audit', badge: auditEntries.length || undefined },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Goods Receipts
        </button>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('goods_receipt', gr.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified GRN print',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print GRN
          </Button>
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <InlineAlert tone="info">
        <strong>Inventory Control Document:</strong> A Goods Received Note records physical stock intake against a Purchase Order. Supplier payment controls live on the matched Supplier Bill.
      </InlineAlert>

      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <PackageCheck className="h-3 w-3" /> Goods Received Note (GRN)
              </span>
              <StatusBadge tone={docStatusTone(gr.status)}>{humanizeStatus(gr.status)}</StatusBadge>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <Lock className="h-3 w-3" /> Immutable Intake Record
              </span>
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{gr.receiptNumber}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={() => {
                  openVendorRecord(vendor.id);
                  setCurrentView('vendors');
                }}
                className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline dark:text-blue-400"
              >
                <Building2 className="h-3.5 w-3.5" />
                {vendor.name}
              </button>
              <span>Received: {fmtDate(gr.receiptDate)}</span>
              <span>
                PO:{' '}
                {onOpenPurchaseOrder ? (
                  <button
                    type="button"
                    onClick={() => onOpenPurchaseOrder(gr.purchaseOrderId)}
                    className="font-mono font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    {gr.poNumber}
                  </button>
                ) : (
                  <span className="font-mono font-semibold">{gr.poNumber}</span>
                )}
              </span>
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500">
            <div>Received by {gr.receivedBy || '—'}</div>
            <div>{fmtDateTime(gr.createdAt)}</div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <WorkspaceKpiTile label="Lines Received" value={String(totals.lineCount)} />
          <WorkspaceKpiTile label="PO Ordered Qty" value={fmtQty(totals.totalOrderedQty)} />
          <WorkspaceKpiTile label="Qty This GRN" value={fmtQty(totals.totalReceivedQty)} tone="success" />
          <WorkspaceKpiTile label="Stock Intake Value" value={fmtMoney(totals.totalReceivedValue)} />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="border-b border-slate-200/80 px-3 pt-2 print:hidden dark:border-white/[0.08]">
          <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
        </div>
        <div className="p-4">
          {activeTab === 'items' && (
            <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
              <table className="w-full text-left text-xs">
                <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                  <tr>
                    <th className="px-3">Item / Description</th>
                    <th className="px-3">Store</th>
                    <th className="px-3 text-right">Ordered</th>
                    <th className="px-3 text-right">This GRN</th>
                    <th className="px-3 text-right">Cum. Recv</th>
                    <th className="px-3 text-right">Remaining</th>
                    <th className="px-3 text-right">On Hand</th>
                    <th className="px-3 text-right">Unit Cost</th>
                    <th className="px-3 text-right">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  {lines.map((l: any) => (
                    <tr key={l.id} className="h-9">
                      <td className="px-3 py-1.5">
                        <div className="font-medium text-slate-900 dark:text-white">{l.description}</div>
                        {l.itemId && l.itemSku && (
                          <button
                            type="button"
                            onClick={() => {
                              openInventoryRecord({ recordId: l.itemId, recordNumber: l.itemSku });
                              setCurrentView('inventory');
                            }}
                            className="font-mono text-[11px] text-blue-700 hover:underline dark:text-blue-400"
                          >
                            {l.itemSku}
                          </button>
                        )}
                      </td>
                      <td className="px-3 text-slate-500">{l.location}</td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtQty(l.quantityOrdered)}</td>
                      <td className="px-3 text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {fmtQty(l.quantityReceivedThisNote)}
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtQty(l.quantityTotalReceived)}</td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtQty(l.quantityRemaining)}</td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtQty(l.currentStock)}</td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtMoney(l.unitCost)}</td>
                      <td className="px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(l.lineValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {activeTab === 'journal' && (
            <WorkspaceJournalCard
              journal={journal}
              fmtMoney={fmtMoney}
              onOpenJournal={entryNumber => {
                openJournalRecord({ recordNumber: entryNumber });
                setCurrentView('accounts');
              }}
            />
          )}
          {activeTab === 'related' && <WorkspaceRelatedTree rootLabel={gr.receiptNumber} nodes={relatedNodes} />}
          {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}
          {activeTab === 'activity' && (
            <TransactionAuditTimeline
              entries={auditEntries}
              loading={false}
              error={null}
              notice={permissions?.canReadAudit ? null : 'Audit logs require audit read permission.'}
              emptyMessage="No audit entries recorded for this goods receipt."
            />
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 2. SUPPLIER PAYMENT VOUCHER WORKSPACE — Outgoing Immutable Record
 * ========================================================================== */

export interface SupplierPaymentDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onVoidPayment?: (paymentId: number) => void;
  onOpenBill?: (billId: number) => void;
}

export const SupplierPaymentDetailsWorkspace: React.FC<SupplierPaymentDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onVoidPayment,
  onOpenBill,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<'allocations' | 'journal' | 'related' | 'attachments' | 'activity'>('allocations');
  const fmtMoney = (v: string | number | null | undefined) =>
    formatCurrency(Number(v ?? 0), workspace?.payment?.currencyCode || companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.payment) return [];
    const nodes: RelatedDocNode[] = [];
    for (const a of workspace.allocations || []) {
      nodes.push({
        id: `bill-${a.billId}-${a.id}`,
        type: 'Supplier Bill',
        number: a.billNumber,
        status: a.billStatus,
        meta: a.poNumber ? `PO ${a.poNumber} · Due ${fmtDate(a.dueDate)}` : `Due ${fmtDate(a.dueDate)}`,
        amount: fmtMoney(a.allocatedAmount),
        onClick: onOpenBill ? () => onOpenBill(a.billId) : undefined,
      });
    }
    if (workspace.journal?.entryNumber) {
      nodes.push({
        id: `je-${workspace.journal.id}`,
        type: 'Journal Entry',
        number: workspace.journal.entryNumber,
        status: 'posted',
        meta: `Posted ${fmtDate(workspace.journal.txnDate)}`,
        amount: fmtMoney(workspace.journal.totalDebit),
        onClick: () => {
          openJournalRecord({ recordNumber: workspace.journal.entryNumber });
          setCurrentView('accounts');
        },
      });
    }
    for (const r of workspace.reversals || []) {
      nodes.push({
        id: `rev-${r.id}`,
        type: 'Reversal Journal',
        number: r.entryNumber,
        status: 'reversed',
        meta: `Reversed ${fmtDate(r.txnDate)}`,
        onClick: () => {
          openJournalRecord({ recordNumber: r.entryNumber });
          setCurrentView('accounts');
        },
      });
    }
    return nodes;
  }, [workspace, onOpenBill, setCurrentView]);

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Supplier Payments" onBack={onBack} label="Loading payment voucher…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Supplier Payments" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.payment) return null;

  const { payment, vendor, totals, allocations = [], journal, attachments = [], auditEntries = [], permissions = {} } = workspace;

  const tabs: TabOption<'allocations' | 'journal' | 'related' | 'attachments' | 'activity'>[] = [
    { id: 'allocations', label: 'Bill Allocations', badge: allocations.length },
    { id: 'journal', label: 'Journal' },
    { id: 'related', label: 'Related Docs', badge: relatedNodes.length || undefined },
    { id: 'attachments', label: 'Attachments', badge: attachments.length || undefined },
    { id: 'activity', label: 'Audit', badge: auditEntries.length || undefined },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Supplier Payments
        </button>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('supplier_payment', payment.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified payment voucher print',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print Voucher
          </Button>
          {permissions.canVoid && onVoidPayment && (
            <Button size="sm" variant="danger" onClick={() => onVoidPayment(payment.id)}>
              <Ban className="h-3.5 w-3.5" />
              Void &amp; Reverse
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {payment.isVoided && (
        <InlineAlert tone="error">
          <strong>Voided Payment Voucher:</strong> This outgoing supplier payment has been reversed and its bill allocations released.
        </InlineAlert>
      )}

      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Outgoing Payment Voucher
              </span>
              <StatusBadge tone={docStatusTone(payment.status)}>{humanizeStatus(payment.status)}</StatusBadge>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <Lock className="h-3 w-3" /> Immutable
              </span>
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{payment.paymentNumber}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={() => {
                  openVendorRecord(vendor.id);
                  setCurrentView('vendors');
                }}
                className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline dark:text-blue-400"
              >
                <Building2 className="h-3.5 w-3.5" />
                {vendor.name}
              </button>
              <span>Paid: {fmtDate(payment.paymentDate)}</span>
              <span>Method: {payment.paymentMethod}</span>
              {payment.bankAccount && <span>Bank: {payment.bankAccount}</span>}
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500">
            <div>Prepared by {payment.preparedBy || '—'}</div>
            <div>{fmtDateTime(payment.createdAt)}</div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <WorkspaceKpiTile label="Amount Paid" value={fmtMoney(totals.amountPaid)} tone={payment.isVoided ? 'danger' : 'success'} />
          <WorkspaceKpiTile label="Allocated to Bills" value={fmtMoney(totals.allocatedTotal)} />
          <WorkspaceKpiTile label="Unallocated" value={fmtMoney(totals.unallocatedAmount)} />
          <WorkspaceKpiTile label="Reversed" value={fmtMoney(totals.reversedAmount)} tone={payment.isVoided ? 'danger' : 'default'} />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="border-b border-slate-200/80 px-3 pt-2 print:hidden dark:border-white/[0.08]">
          <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
        </div>
        <div className="p-4">
          {activeTab === 'allocations' && (
            <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
              <table className="w-full text-left text-xs">
                <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                  <tr>
                    <th className="px-3">Supplier Bill</th>
                    <th className="px-3">PO Ref</th>
                    <th className="px-3">Bill Date</th>
                    <th className="px-3">Status</th>
                    <th className="px-3 text-right">Bill Total</th>
                    <th className="px-3 text-right">Balance Due</th>
                    <th className="px-3 text-right">Allocated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  {allocations.map((a: any) => (
                    <tr key={a.id} className="h-9">
                      <td className="px-3 font-mono font-semibold">
                        {onOpenBill ? (
                          <button
                            type="button"
                            onClick={() => onOpenBill(a.billId)}
                            className="text-blue-700 hover:underline dark:text-blue-400"
                          >
                            {a.billNumber}
                          </button>
                        ) : (
                          a.billNumber
                        )}
                      </td>
                      <td className="px-3 font-mono text-slate-500">{a.poNumber || '—'}</td>
                      <td className="px-3">{fmtDate(a.billDate)}</td>
                      <td className="px-3">
                        <StatusBadge tone={docStatusTone(a.billStatus)}>{humanizeStatus(a.billStatus)}</StatusBadge>
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtMoney(a.billTotal)}</td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtMoney(a.billBalanceDue)}</td>
                      <td className="px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(a.allocatedAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {activeTab === 'journal' && (
            <WorkspaceJournalCard
              journal={journal}
              fmtMoney={fmtMoney}
              onOpenJournal={entryNumber => {
                openJournalRecord({ recordNumber: entryNumber });
                setCurrentView('accounts');
              }}
            />
          )}
          {activeTab === 'related' && <WorkspaceRelatedTree rootLabel={payment.paymentNumber} nodes={relatedNodes} />}
          {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}
          {activeTab === 'activity' && (
            <TransactionAuditTimeline
              entries={auditEntries}
              loading={false}
              error={null}
              notice={permissions.canReadAudit ? null : 'Audit logs require audit read permission.'}
              emptyMessage="No audit entries recorded for this payment voucher."
            />
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 3. PURCHASE REQUISITION WORKSPACE — Non-Posting Pre-Order Request
 * ========================================================================== */

export interface RequisitionDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onApprove?: (reqId: number) => void;
  onConvertToPo?: (reqId: number) => void;
  onOpenPurchaseOrder?: (poId: number) => void;
}

export const RequisitionDetailsWorkspace: React.FC<RequisitionDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onApprove,
  onConvertToPo,
  onOpenPurchaseOrder,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<'items' | 'related' | 'approvals' | 'attachments' | 'activity'>('items');
  const fmtMoney = (v: string | number | null | undefined) =>
    formatCurrency(Number(v ?? 0), companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.requisition) return [];
    const nodes: RelatedDocNode[] = [];
    if (workspace.requisition.sourceJobNumber) {
      nodes.push({
        id: `job-${workspace.requisition.sourceJobId}`,
        type: 'Source Printing Job',
        number: workspace.requisition.sourceJobNumber,
      });
    }
    for (const po of workspace.purchaseOrders || []) {
      nodes.push({
        id: `po-${po.id}`,
        type: 'Converted Purchase Order',
        number: po.poNumber,
        status: po.status,
        meta: `${po.vendorName} · ${fmtDate(po.poDate)}`,
        amount: fmtMoney(po.total),
        onClick: onOpenPurchaseOrder ? () => onOpenPurchaseOrder(po.id) : undefined,
      });
    }
    return nodes;
  }, [workspace, onOpenPurchaseOrder]);

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Requisitions" onBack={onBack} label="Loading purchase requisition…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Requisitions" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.requisition) return null;

  const { requisition: req, totals, lines = [], purchaseOrders = [], approvals = [], attachments = [], auditEntries = [], permissions = {} } = workspace;

  const tabs: TabOption<'items' | 'related' | 'approvals' | 'attachments' | 'activity'>[] = [
    { id: 'items', label: 'Requested Items', badge: lines.length },
    { id: 'related', label: 'Converted POs', badge: relatedNodes.length || undefined },
    { id: 'approvals', label: 'Approvals', badge: approvals.length || undefined },
    { id: 'attachments', label: 'Attachments', badge: attachments.length || undefined },
    { id: 'activity', label: 'Audit', badge: auditEntries.length || undefined },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Requisitions
        </button>
        <div className="flex items-center gap-1.5">
          {permissions.canApprove && onApprove && (
            <Button size="sm" variant="primary" onClick={() => onApprove(req.id)}>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Approve Request
            </Button>
          )}
          {permissions.canConvertToPo && onConvertToPo && (
            <Button size="sm" variant="primary" onClick={() => onConvertToPo(req.id)}>
              <ArrowRightCircle className="h-3.5 w-3.5" />
              Convert to PO
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('purchase_requisition', req.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified requisition print',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <InlineAlert tone="info">
        <strong>Non-Posting Internal Request:</strong> Purchase requisitions do not affect inventory stock levels, accounts payable, or the general ledger until converted to a Purchase Order and received.
      </InlineAlert>

      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <ClipboardList className="h-3 w-3" /> Purchase Requisition
              </span>
              <StatusBadge tone={docStatusTone(req.status)}>{humanizeStatus(req.status)}</StatusBadge>
              {req.demandSource && <StatusBadge tone="neutral">{humanizeStatus(req.demandSource)}</StatusBadge>}
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{req.requisitionNumber}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <span>Date: {fmtDate(req.reqDate)}</span>
              {req.neededByDate && <span>Needed By: {fmtDate(req.neededByDate)}</span>}
              {req.sourceJobNumber && <span>Job: <span className="font-mono font-semibold">{req.sourceJobNumber}</span></span>}
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500">
            <div>Requested by {req.requestedBy || '—'}</div>
            {req.approvedBy && <div>Approved by {req.approvedBy} ({fmtDate(req.approvedAt)})</div>}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <WorkspaceKpiTile label="Line Items" value={String(totals.lineCount)} />
          <WorkspaceKpiTile label="Total Requested Qty" value={fmtQty(totals.totalQuantity)} />
          <WorkspaceKpiTile label="Estimated Cost" value={fmtMoney(totals.estimatedTotal)} />
          <WorkspaceKpiTile label="Converted POs" value={String(purchaseOrders.length)} tone={purchaseOrders.length > 0 ? 'success' : 'default'} />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="border-b border-slate-200/80 px-3 pt-2 print:hidden dark:border-white/[0.08]">
          <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
        </div>
        <div className="p-4">
          {activeTab === 'items' && (
            <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
              <table className="w-full text-left text-xs">
                <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                  <tr>
                    <th className="px-3">Item / Description</th>
                    <th className="px-3">Preferred Supplier</th>
                    <th className="px-3 text-right">On Hand</th>
                    <th className="px-3 text-right">Reorder Pt</th>
                    <th className="px-3 text-right">Qty</th>
                    <th className="px-3 text-right">Est. Unit</th>
                    <th className="px-3 text-right">Est. Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  {lines.map((l: any) => (
                    <tr key={l.id} className="h-9">
                      <td className="px-3 py-1.5">
                        <div className="font-medium text-slate-900 dark:text-white">{l.description}</div>
                        {l.itemId && l.itemSku && (
                          <button
                            type="button"
                            onClick={() => {
                              openInventoryRecord({ recordId: l.itemId, recordNumber: l.itemSku });
                              setCurrentView('inventory');
                            }}
                            className="font-mono text-[11px] text-blue-700 hover:underline dark:text-blue-400"
                          >
                            {l.itemSku}
                          </button>
                        )}
                      </td>
                      <td className="px-3 text-slate-600 dark:text-slate-300">
                        {l.preferredVendorId && l.preferredVendorName ? (
                          <button
                            type="button"
                            onClick={() => {
                              openVendorRecord(l.preferredVendorId);
                              setCurrentView('vendors');
                            }}
                            className="text-blue-700 hover:underline dark:text-blue-400"
                          >
                            {l.preferredVendorName}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtQty(l.currentStock)}</td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtQty(l.reorderPoint)}</td>
                      <td className="px-3 text-right font-mono font-semibold tabular-nums">{fmtQty(l.quantity)} {l.unit}</td>
                      <td className="px-3 text-right font-mono tabular-nums">{fmtMoney(l.estimatedUnitCost)}</td>
                      <td className="px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(l.estimatedTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {activeTab === 'related' && (
            <WorkspaceRelatedTree
              rootLabel={req.requisitionNumber}
              nodes={relatedNodes}
              emptyMessage="Not converted to a Purchase Order yet."
            />
          )}
          {activeTab === 'approvals' && (
            <WorkspaceApprovalsCard
              approvals={approvals}
              fmtMoney={fmtMoney}
              inlineEvents={
                req.approvedBy
                  ? [{ label: 'Approved', actor: req.approvedBy, at: req.approvedAt, tone: 'success' }]
                  : []
              }
            />
          )}
          {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}
          {activeTab === 'activity' && (
            <TransactionAuditTimeline
              entries={auditEntries}
              loading={false}
              error={null}
              notice={permissions.canReadAudit ? null : 'Audit logs require audit read permission.'}
              emptyMessage="No audit entries recorded for this requisition."
            />
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 4. SUPPLIER CREDIT NOTE (VENDOR CREDIT) WORKSPACE
 * ========================================================================== */

export interface VendorCreditDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onApplyCredit?: (vendorCreditId: number) => void;
  onOpenBill?: (billId: number) => void;
}

export const VendorCreditDetailsWorkspace: React.FC<VendorCreditDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onApplyCredit,
  onOpenBill,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<'items' | 'applications' | 'journal' | 'related' | 'attachments' | 'activity'>('items');
  const fmtMoney = (v: string | number | null | undefined) =>
    formatCurrency(Number(v ?? 0), companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.vendorCredit) return [];
    const vc = workspace.vendorCredit;
    const nodes: RelatedDocNode[] = [];
    if (vc.originalBillId && vc.originalBillNumber) {
      nodes.push({
        id: `orig-bill-${vc.originalBillId}`,
        type: 'Original Bill',
        number: vc.originalBillNumber,
        onClick: onOpenBill ? () => onOpenBill(vc.originalBillId) : undefined,
      });
    }
    for (const a of workspace.applications || []) {
      nodes.push({
        id: `app-bill-${a.billId}-${a.id}`,
        type: 'Applied to Bill',
        number: a.billNumber,
        status: a.billStatus,
        meta: `Applied ${fmtDate(a.appliedDate)}`,
        amount: fmtMoney(a.amount),
        onClick: onOpenBill ? () => onOpenBill(a.billId) : undefined,
      });
    }
    if (workspace.journal?.entryNumber) {
      nodes.push({
        id: `je-${workspace.journal.id}`,
        type: 'Journal Entry',
        number: workspace.journal.entryNumber,
        status: 'posted',
        meta: `Posted ${fmtDate(workspace.journal.txnDate)}`,
        amount: fmtMoney(workspace.journal.totalDebit),
        onClick: () => {
          openJournalRecord({ recordNumber: workspace.journal.entryNumber });
          setCurrentView('accounts');
        },
      });
    }
    return nodes;
  }, [workspace, onOpenBill, setCurrentView]);

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Vendor Credits" onBack={onBack} label="Loading supplier credit note…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Vendor Credits" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.vendorCredit) return null;

  const { vendorCredit: vc, vendor, totals, lines = [], applications = [], journal, attachments = [], auditEntries = [], permissions = {} } = workspace;

  const tabs: TabOption<'items' | 'applications' | 'journal' | 'related' | 'attachments' | 'activity'>[] = [
    { id: 'items', label: 'Credit Lines', badge: lines.length },
    { id: 'applications', label: 'Bill Applications', badge: applications.length || undefined },
    { id: 'journal', label: 'Journal' },
    { id: 'related', label: 'Related Docs', badge: relatedNodes.length || undefined },
    { id: 'attachments', label: 'Attachments', badge: attachments.length || undefined },
    { id: 'activity', label: 'Audit', badge: auditEntries.length || undefined },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Vendor Credits
        </button>
        <div className="flex items-center gap-1.5">
          {permissions.canApply && onApplyCredit && (
            <Button size="sm" variant="primary" onClick={() => onApplyCredit(vc.id)}>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Apply to Bill
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('vendor_credit', vc.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified vendor credit print',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Supplier Credit Note
              </span>
              <StatusBadge tone={docStatusTone(vc.status)}>{humanizeStatus(vc.status)}</StatusBadge>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <Lock className="h-3 w-3" /> Immutable
              </span>
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{vc.creditNumber}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={() => {
                  openVendorRecord(vendor.id);
                  setCurrentView('vendors');
                }}
                className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline dark:text-blue-400"
              >
                <Building2 className="h-3.5 w-3.5" />
                {vendor.name}
              </button>
              <span>Credit Date: {fmtDate(vc.creditDate)}</span>
              {vc.originalBillNumber && (
                <span>
                  Original Bill:{' '}
                  {onOpenBill && vc.originalBillId ? (
                    <button
                      type="button"
                      onClick={() => onOpenBill(vc.originalBillId)}
                      className="font-mono font-semibold text-blue-700 hover:underline dark:text-blue-400"
                    >
                      {vc.originalBillNumber}
                    </button>
                  ) : (
                    <span className="font-mono font-semibold">{vc.originalBillNumber}</span>
                  )}
                </span>
              )}
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500">
            <div>Created by {vc.createdBy || '—'}</div>
            <div>{fmtDateTime(vc.createdAt)}</div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <WorkspaceKpiTile label="Total Credit" value={fmtMoney(totals.total)} />
          <WorkspaceKpiTile label="Applied to Bills" value={fmtMoney(totals.appliedTotal)} tone="success" />
          <WorkspaceKpiTile
            label="Remaining Credit"
            value={fmtMoney(totals.remainingCredit)}
            tone={Number(totals.remainingCredit) > 0 ? 'warning' : 'default'}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
            <div className="border-b border-slate-200/80 px-3 pt-2 print:hidden dark:border-white/[0.08]">
              <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
            </div>
            <div className="p-4">
              {activeTab === 'items' && (
                <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                      <tr>
                        <th className="px-3">Description</th>
                        <th className="px-3">Account</th>
                        <th className="px-3 text-right">Qty</th>
                        <th className="px-3 text-right">Rate</th>
                        <th className="px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                      {lines.map((l: any) => (
                        <tr key={l.id} className="h-9">
                          <td className="px-3 py-1.5 font-medium text-slate-900 dark:text-white">{l.description}</td>
                          <td className="px-3 text-slate-600 dark:text-slate-300">{l.accountLabel || '—'}</td>
                          <td className="px-3 text-right font-mono tabular-nums">{fmtQty(l.quantity)}</td>
                          <td className="px-3 text-right font-mono tabular-nums">{fmtMoney(l.rate)}</td>
                          <td className="px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(l.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {activeTab === 'applications' && (
                applications.length === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2 className="h-6 w-6" />}
                    title="Not applied to any bills yet"
                    description="Apply this vendor credit to offset open supplier bills."
                  />
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                        <tr>
                          <th className="px-3">Bill</th>
                          <th className="px-3">Applied Date</th>
                          <th className="px-3">Status</th>
                          <th className="px-3 text-right">Applied Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {applications.map((a: any) => (
                          <tr key={a.id} className="h-9">
                            <td className="px-3 font-mono font-semibold">
                              {onOpenBill ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenBill(a.billId)}
                                  className="text-blue-700 hover:underline dark:text-blue-400"
                                >
                                  {a.billNumber}
                                </button>
                              ) : (
                                a.billNumber
                              )}
                            </td>
                            <td className="px-3">{fmtDate(a.appliedDate)}</td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(a.billStatus)}>{humanizeStatus(a.billStatus)}</StatusBadge>
                            </td>
                            <td className="px-3 text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                              {fmtMoney(a.amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
              {activeTab === 'journal' && (
                <WorkspaceJournalCard
                  journal={journal}
                  fmtMoney={fmtMoney}
                  onOpenJournal={entryNumber => {
                    openJournalRecord({ recordNumber: entryNumber });
                    setCurrentView('accounts');
                  }}
                />
              )}
              {activeTab === 'related' && <WorkspaceRelatedTree rootLabel={vc.creditNumber} nodes={relatedNodes} />}
              {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}
              {activeTab === 'activity' && (
                <TransactionAuditTimeline
                  entries={auditEntries}
                  loading={false}
                  error={null}
                  notice={permissions.canReadAudit ? null : 'Audit logs require audit read permission.'}
                  emptyMessage="No audit entries recorded for this vendor credit."
                />
              )}
            </div>
          </div>
        </div>
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Supplier &amp; Notes</h2>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Supplier" value={vendor.name} strong />
              {vendor.email && <WorkspaceSpecRow label="Email" value={vendor.email} />}
              {vendor.phone && <WorkspaceSpecRow label="Phone" value={vendor.phone} />}
              <WorkspaceSpecRow label="Total Credit" value={fmtMoney(totals.total)} mono />
              <WorkspaceSpecRow label="Remaining" value={fmtMoney(totals.remainingCredit)} mono strong />
            </dl>
            {vc.memo && (
              <div className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                <div className="mb-0.5 text-[11px] font-semibold text-slate-500">Memo</div>
                {vc.memo}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
