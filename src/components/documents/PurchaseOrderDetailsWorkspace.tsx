import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  ClipboardList,
  Download,
  FileText,
  History,
  PackageCheck,
  Printer,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { downloadPrimeDocumentLazy } from '../../pdf/lazyDownload';
import { getStoredCompanyConfig } from '../../pdf/templateSettings';
import {
  navigateByRecordReference,
  openInventoryRecord,
  openVendorRecord,
} from '../../services/recordNavigation';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { TransactionAuditTimeline } from '../../transaction-interaction';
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

export interface PurchaseOrderDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onRecordGoodsReceipt?: (poId: number) => void;
  onCreateSupplierBill?: (poId: number) => void;
  onPrintPreview?: (poId: number) => void;
  onDuplicate?: (poId: number) => void;
  moreActionsNode?: React.ReactNode;
}

type PoTabId = 'items' | 'receipts' | 'matching' | 'related' | 'attachments' | 'approvals' | 'activity';

export const PurchaseOrderDetailsWorkspace: React.FC<PurchaseOrderDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onRecordGoodsReceipt,
  onCreateSupplierBill,
  onPrintPreview,
  moreActionsNode,
}) => {
  const { companyProfile, setCurrentView, triggerShortcutNotice } = useAccounting();
  const [activeTab, setActiveTab] = useState<PoTabId>('items');
  const [sendOpen, setSendOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const po = workspace?.purchaseOrder ?? null;
  const vendor = workspace?.vendor ?? null;
  const totals = workspace?.totals ?? null;
  const lines: any[] = workspace?.lines ?? [];
  const goodsReceipts: any[] = workspace?.goodsReceipts ?? [];
  const bills: any[] = workspace?.bills ?? [];
  const supplierPayments: any[] = workspace?.supplierPayments ?? [];
  const threeWayMatch = workspace?.threeWayMatch ?? { status: 'in_progress', discrepancyCount: 0, discrepancies: [] };
  const attachments: any[] = workspace?.attachments ?? [];
  const approvals: any[] = workspace?.approvals ?? [];
  const auditEntries: any[] = workspace?.auditEntries ?? [];
  const permissions = workspace?.permissions ?? {};

  const currencyCode = companyProfile.currency || 'MWK';
  const fmtMoney = useCallback(
    (v: string | number | null | undefined) => {
      if (v === null || v === undefined || v === '') return '—';
      const n = Number(v);
      return Number.isFinite(n) ? formatCurrency(n, currencyCode) : String(v);
    },
    [currencyCode]
  );

  const handleDownloadPdf = useCallback(async () => {
    if (!po?.id || downloading) return;
    setDownloading(true);
    try {
      const apiPreview = await documentsApi.getDocumentPreview('purchase_order', po.id);
      const model = mapApiPreviewToModel(apiPreview);
      const mapped = mapPreviewModelToPrimeDoc(model);
      if (!mapped) throw new Error('Purchase order PDF template is unavailable');
      await downloadPrimeDocumentLazy(
        mapped.type,
        mapped.data,
        getStoredCompanyConfig(),
        `${po.poNumber || 'purchase-order'}.pdf`
      );
      triggerShortcutNotice(`Downloaded ${po.poNumber}.pdf`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not generate purchase order PDF', 'error');
    } finally {
      setDownloading(false);
    }
  }, [po, downloading, triggerShortcutNotice]);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!po) return [];
    const nodes: RelatedDocNode[] = [];
    if (po.requisitionNumber) {
      nodes.push({
        id: `req-${po.requisitionId}`,
        type: 'Purchase Requisition',
        number: po.requisitionNumber,
        meta: 'Originating procurement request',
      });
    }
    for (const gr of goodsReceipts) {
      nodes.push({
        id: `gr-${gr.id}`,
        type: 'Goods Receipt',
        number: gr.receiptNumber,
        status: gr.status,
        meta: `${fmtDate(gr.receiptDate)} · Qty received: ${fmtQty(gr.totalQuantityReceived)}${
          gr.receivedBy ? ` · By ${gr.receivedBy}` : ''
        }`,
      });
    }
    for (const b of bills) {
      const billPmts = supplierPayments.filter(sp => sp.billId === b.id);
      nodes.push({
        id: `bill-${b.id}`,
        type: 'Supplier Bill',
        number: b.billNumber,
        status: b.status,
        meta: `${fmtDate(b.billDate)} · Paid ${fmtMoney(b.amountPaid)} · Balance ${fmtMoney(b.balanceDue)}`,
        amount: fmtMoney(b.total),
        onClick: () =>
          navigateByRecordReference({
            number: b.billNumber,
            recordId: b.id,
            recordType: 'bill',
            setCurrentView,
          }),
        children: billPmts.map(sp => ({
          id: `bp-${sp.id}-${b.id}`,
          type: 'Supplier Payment',
          number: sp.paymentNumber,
          status: sp.status,
          meta: `${fmtDate(sp.paymentDate)} · ${sp.paymentMethod}`,
          amount: fmtMoney(sp.allocatedAmount),
        })),
      });
    }
    return nodes;
  }, [po, goodsReceipts, bills, supplierPayments, fmtMoney, setCurrentView]);

  const tabs = useMemo<TabOption<PoTabId>[]>(
    () => [
      { id: 'items', label: 'Order Items', badge: lines.length },
      { id: 'receipts', label: 'Goods Received', badge: goodsReceipts.length },
      {
        id: 'matching',
        label: 'Bills & 3-Way Match',
        badge: threeWayMatch.discrepancyCount > 0 ? `${threeWayMatch.discrepancyCount}!` : bills.length,
      },
      { id: 'related', label: 'Related Documents', badge: relatedNodes.length },
      { id: 'attachments', label: 'Attachments', badge: attachments.length },
      { id: 'approvals', label: 'Approvals', badge: approvals.length },
      { id: 'activity', label: 'Activity' },
    ],
    [lines.length, goodsReceipts.length, bills.length, threeWayMatch.discrepancyCount, relatedNodes.length, attachments.length, approvals.length]
  );

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Purchase Orders" onBack={onBack} label="Loading purchase order…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Purchase Orders" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!po || !vendor || !totals) return null;

  return (
    <div data-testid="purchase-order-details-workspace" className="space-y-4 pb-8">
      {/* Header */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-white/[0.08] dark:bg-slate-900/70">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Purchase Orders
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-white/[0.1] dark:bg-slate-800 dark:text-slate-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <ClipboardList className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h1 className="font-mono text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                {po.poNumber}
              </h1>
              <StatusBadge tone={docStatusTone(po.status)}>{humanizeStatus(po.status)}</StatusBadge>
              <StatusBadge tone={docStatusTone(po.receiptStatus)}>
                Receipt: {humanizeStatus(po.receiptStatus)}
              </StatusBadge>
              <StatusBadge tone={docStatusTone(po.billingStatus)}>
                Billing: {humanizeStatus(po.billingStatus)}
              </StatusBadge>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={() => {
                  openVendorRecord(vendor.id);
                  setCurrentView('vendors');
                }}
                className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
              >
                {vendor.name}
              </button>
              <span>· Ordered {fmtDate(po.poDate)}</span>
              {po.expectedDate && <span>· Expected {fmtDate(po.expectedDate)}</span>}
              {po.requisitionNumber && (
                <span className="font-mono text-slate-500">· Req {po.requisitionNumber}</span>
              )}
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {po.createdBy ? `Created by ${po.createdBy}` : 'Purchase order commitment'}
              {po.updatedAt ? ` · Updated ${fmtDateTime(po.updatedAt)}` : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {permissions.canReceive && onRecordGoodsReceipt && (
              <Button size="sm" variant="primary" onClick={() => onRecordGoodsReceipt(po.id)}>
                <PackageCheck className="h-3.5 w-3.5" />
                Record Goods Received
              </Button>
            )}
            {permissions.canBill && onCreateSupplierBill && (
              <Button size="sm" variant="secondary" onClick={() => onCreateSupplierBill(po.id)}>
                <FileText className="h-3.5 w-3.5" />
                Convert to Bill
              </Button>
            )}
            {onPrintPreview && (
              <Button size="sm" variant="secondary" onClick={() => onPrintPreview(po.id)}>
                <Printer className="h-3.5 w-3.5" />
                Print
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={handleDownloadPdf} disabled={downloading}>
              <Download className="h-3.5 w-3.5" />
              {downloading ? 'Generating…' : 'Download PDF'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setSendOpen(true)}>
              <Send className="h-3.5 w-3.5" />
              Send to Supplier
            </Button>
            {moreActionsNode}
          </div>
        </div>

        {/* PO-specific KPI strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3.5 dark:border-white/[0.06] sm:grid-cols-4">
          <WorkspaceKpiTile
            label="Order Commitment"
            value={fmtMoney(totals.total)}
            sub={`${fmtQty(totals.orderedQty)} total qty ordered`}
          />
          <WorkspaceKpiTile
            label="Goods Received"
            value={`${fmtQty(totals.receivedQty)} / ${fmtQty(totals.orderedQty)}`}
            sub={`Value: ${fmtMoney(totals.receivedValue)}`}
            tone={po.receiptStatus === 'fully_received' ? 'success' : po.receiptStatus === 'partially_received' ? 'warning' : 'default'}
          />
          <WorkspaceKpiTile
            label="Supplier Bills"
            value={fmtMoney(totals.billedValue)}
            sub={`Paid: ${fmtMoney(totals.paidValue)}`}
          />
          <WorkspaceKpiTile
            label="3-Way Match"
            value={
              threeWayMatch.discrepancyCount > 0
                ? `${threeWayMatch.discrepancyCount} Discrepancy${threeWayMatch.discrepancyCount === 1 ? '' : 'ies'}`
                : humanizeStatus(threeWayMatch.status)
            }
            sub={`Remaining: ${fmtMoney(totals.remainingCommitment)}`}
            tone={threeWayMatch.discrepancyCount > 0 ? 'danger' : threeWayMatch.status === 'matched' ? 'success' : 'default'}
          />
        </div>
      </div>

      {threeWayMatch.discrepancyCount > 0 && (
        <InlineAlert tone="warning">
          <strong>Three-way match discrepancies detected ({threeWayMatch.discrepancyCount}):</strong> Review the Bills &amp; 3-Way Match tab before approving supplier payment. Discrepancies are never auto-approved.
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Sidebar */}
        <aside className="space-y-4 lg:col-span-4">
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/70">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <Building2 className="h-3.5 w-3.5 text-slate-400" />
                Supplier Information
              </div>
              <button
                type="button"
                onClick={() => {
                  openVendorRecord(vendor.id);
                  setCurrentView('vendors');
                }}
                className="text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                Open Supplier
              </button>
            </div>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Supplier" value={vendor.name} strong />
              {vendor.contactName && vendor.contactName !== vendor.name && (
                <WorkspaceSpecRow label="Contact" value={vendor.contactName} />
              )}
              {vendor.phone && <WorkspaceSpecRow label="Phone" value={vendor.phone} />}
              {vendor.email && <WorkspaceSpecRow label="Email" value={vendor.email} />}
              {vendor.address && <WorkspaceSpecRow label="Address" value={vendor.address} />}
              {vendor.taxId && <WorkspaceSpecRow label="Tax ID" value={vendor.taxId} mono />}
              {vendor.termsLabel && <WorkspaceSpecRow label="Payment Terms" value={vendor.termsLabel} />}
              {vendor.payableBalance !== null && (
                <WorkspaceSpecRow
                  label="Open AP Balance"
                  value={fmtMoney(vendor.payableBalance)}
                  mono
                  strong
                />
              )}
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/70">
            <div className="mb-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
              Financial Summary
            </div>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Subtotal" value={fmtMoney(totals.subtotal)} mono />
              <WorkspaceSpecRow label="Discounts" value={fmtMoney(totals.discounts)} mono />
              <WorkspaceSpecRow label="Tax" value={fmtMoney(totals.taxAmount)} mono />
              <WorkspaceSpecRow label="Purchase Order Total" value={fmtMoney(totals.total)} mono strong />
              <WorkspaceSpecRow label="Received Value" value={fmtMoney(totals.receivedValue)} mono />
              <WorkspaceSpecRow label="Billed Value" value={fmtMoney(totals.billedValue)} mono />
              <WorkspaceSpecRow label="Paid Against Bills" value={fmtMoney(totals.paidValue)} mono />
              <WorkspaceSpecRow label="Remaining Commitment" value={fmtMoney(totals.remainingCommitment)} mono strong />
            </dl>
            <p className="mt-2.5 text-[11px] text-slate-500 dark:text-slate-400">
              A purchase order is a commitment only. Stock increases solely on authorized goods receipt, and payables arise through supplier bills.
            </p>
          </div>

          {(po.shipTo || po.notes) && (
            <div className="rounded-xl border border-slate-200/80 bg-white p-4 text-xs dark:border-white/[0.08] dark:bg-slate-900/70">
              {po.shipTo && (
                <div className="mb-2">
                  <div className="font-semibold text-slate-700 dark:text-slate-200">Deliver To</div>
                  <p className="mt-0.5 text-slate-600 dark:text-slate-300">{po.shipTo}</p>
                </div>
              )}
              {po.notes && (
                <div>
                  <div className="font-semibold text-slate-700 dark:text-slate-200">Notes</div>
                  <p className="mt-0.5 text-slate-600 dark:text-slate-300">{po.notes}</p>
                </div>
              )}
            </div>
          )}
        </aside>

        {/* Right Primary Tabs */}
        <section className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/70 lg:col-span-8">
          <div className="mb-4 border-b border-slate-200/80 pb-3 dark:border-white/[0.08]">
            <Tabs<PoTabId> tabs={tabs} value={activeTab} onChange={setActiveTab} />
          </div>

          {activeTab === 'items' && (
            <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
              <table className="w-full text-left text-xs">
                <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                  <tr>
                    <th className="px-3">Item / Description</th>
                    <th className="px-3">Stock Context</th>
                    <th className="px-3 text-right">Ordered</th>
                    <th className="px-3 text-right">Received</th>
                    <th className="px-3 text-right">Outstanding</th>
                    <th className="px-3 text-right">Rate</th>
                    <th className="px-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  {lines.map((l: any) => (
                    <tr key={l.id} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {l.itemId && l.itemSku ? (
                            <button
                              type="button"
                              onClick={() => {
                                openInventoryRecord({ recordId: l.itemId, recordNumber: l.itemSku });
                                setCurrentView('inventory');
                              }}
                              className="mr-1.5 font-mono text-blue-700 hover:underline dark:text-blue-400"
                            >
                              {l.itemSku}
                            </button>
                          ) : null}
                          {l.description}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {l.unit}
                          {l.accountLabel ? ` · ${l.accountLabel}` : ''}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[11px] text-slate-500">
                        {l.currentStock !== null ? (
                          <div>
                            <div>On hand: <span className="font-mono">{fmtQty(l.currentStock)}</span></div>
                            <div>After receipt: <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{fmtQty(l.expectedStockAfterReceipt)}</span></div>
                          </div>
                        ) : (
                          <span>Non-stock / Service</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{fmtQty(l.quantityOrdered)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{fmtQty(l.quantityReceived)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums">{fmtQty(l.quantityOutstanding)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{fmtMoney(l.rate)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">{fmtMoney(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'receipts' && (
            <div className="space-y-3">
              {goodsReceipts.length === 0 ? (
                <EmptyState
                  icon={<PackageCheck className="h-6 w-6" />}
                  title="No goods received yet"
                  description="Inventory balances remain unchanged until an authorized goods receipt is posted."
                />
              ) : (
                goodsReceipts.map((gr: any) => (
                  <div
                    key={gr.id}
                    className="rounded-lg border border-slate-200/80 p-3.5 text-xs dark:border-white/[0.08]"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">{gr.receiptNumber}</span>
                        <StatusBadge tone={docStatusTone(gr.status)}>{humanizeStatus(gr.status)}</StatusBadge>
                        <span className="text-slate-500">· {fmtDate(gr.receiptDate)}</span>
                        {gr.receivedBy && <span className="text-slate-500">· Received by {gr.receivedBy}</span>}
                      </div>
                      {gr.journalEntryNumber && (
                        <span className="font-mono text-[11px] text-slate-500">JE: {gr.journalEntryNumber}</span>
                      )}
                    </div>
                    <table className="w-full text-left text-[11px]">
                      <thead className="border-b border-slate-100 text-slate-500 dark:border-white/[0.06]">
                        <tr>
                          <th className="py-1">Item</th>
                          <th className="py-1 text-right">Qty Received</th>
                          <th className="py-1 text-right">Unit Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                        {(gr.lines || []).map((gl: any) => (
                          <tr key={gl.id}>
                            <td className="py-1 text-slate-800 dark:text-slate-200">{gl.description}</td>
                            <td className="py-1 text-right font-mono font-semibold">{fmtQty(gl.quantityReceived)}</td>
                            <td className="py-1 text-right font-mono">{fmtMoney(gl.unitCost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {gr.notes && <p className="mt-2 text-[11px] text-slate-500">{gr.notes}</p>}
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'matching' && (
            <div className="space-y-4">
              {/* Discrepancy alerts */}
              {threeWayMatch.discrepancies.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400">
                    <ShieldAlert className="h-4 w-4" />
                    Discrepancies Requiring Review ({threeWayMatch.discrepancies.length})
                  </div>
                  {threeWayMatch.discrepancies.map((d: any, idx: number) => (
                    <div
                      key={idx}
                      className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <div>
                        <span className="font-semibold">{humanizeStatus(d.type)}</span> — {d.description}: {d.message}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200/80 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>No three-way match discrepancies detected across PO, goods receipts, and supplier bills.</span>
                </div>
              )}

              {/* Per-line 3-way comparison */}
              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                <table className="w-full text-left text-xs">
                  <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                    <tr>
                      <th className="px-3">Line Item</th>
                      <th className="px-3 text-right">PO Qty</th>
                      <th className="px-3 text-right">GRN Qty</th>
                      <th className="px-3 text-right">Billed Qty</th>
                      <th className="px-3 text-right">PO Amt</th>
                      <th className="px-3 text-right">Billed Amt</th>
                      <th className="px-3">Match</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {lines.map((l: any) => (
                      <tr key={l.id} className="h-9">
                        <td className="px-3 font-medium text-slate-800 dark:text-slate-100">{l.description}</td>
                        <td className="px-3 text-right font-mono">{fmtQty(l.quantityOrdered)}</td>
                        <td className="px-3 text-right font-mono">{fmtQty(l.quantityReceived)}</td>
                        <td className="px-3 text-right font-mono">{fmtQty(l.quantityBilled)}</td>
                        <td className="px-3 text-right font-mono">{fmtMoney(l.amount)}</td>
                        <td className="px-3 text-right font-mono">{fmtMoney(l.billedAmount)}</td>
                        <td className="px-3">
                          <StatusBadge tone={docStatusTone(l.matchStatus)}>
                            {humanizeStatus(l.matchStatus)}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Linked Supplier Bills */}
              <div>
                <h3 className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Linked Supplier Bills ({bills.length})
                </h3>
                {bills.length === 0 ? (
                  <EmptyState
                    icon={<FileText className="h-6 w-6" />}
                    title="No supplier bills linked"
                    description="Convert received goods into a supplier bill to post the accounts payable liability."
                  />
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3">Bill #</th>
                          <th className="px-3">Date</th>
                          <th className="px-3">Status</th>
                          <th className="px-3 text-right">Total</th>
                          <th className="px-3 text-right">Paid</th>
                          <th className="px-3 text-right">Balance Due</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {bills.map((b: any) => (
                          <tr key={b.id} className="h-9">
                            <td className="px-3 font-mono">
                              <RecordNumberLink
                                number={b.billNumber}
                                onClick={() =>
                                  navigateByRecordReference({
                                    number: b.billNumber,
                                    recordId: b.id,
                                    recordType: 'bill',
                                    setCurrentView,
                                  })
                                }
                              />
                              {b.awaitingReceipt && (
                                <span className="ml-1.5 text-[10px] text-amber-600">(awaiting GRN)</span>
                              )}
                            </td>
                            <td className="px-3 text-slate-500">{fmtDate(b.billDate)}</td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(b.status)}>{humanizeStatus(b.status)}</StatusBadge>
                            </td>
                            <td className="px-3 text-right font-mono">{fmtMoney(b.total)}</td>
                            <td className="px-3 text-right font-mono">{fmtMoney(b.amountPaid)}</td>
                            <td className="px-3 text-right font-mono font-semibold">{fmtMoney(b.balanceDue)}</td>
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
              rootLabel={`Purchase Order ${po.poNumber}`}
              nodes={relatedNodes}
              emptyMessage="No requisitions, goods receipts, bills, or supplier payments linked yet."
            />
          )}

          {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}

          {activeTab === 'approvals' && <WorkspaceApprovalsCard approvals={approvals} fmtMoney={fmtMoney} />}

          {activeTab === 'activity' && (
            <div>
              <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <History className="h-3.5 w-3.5" />
                Purchase Order Activity Timeline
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
                emptyMessage="No audit events recorded for this purchase order yet."
              />
            </div>
          )}
        </section>
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: 'Purchase Order',
          documentNumber: po.poNumber,
          documentKind: 'purchase_order',
          documentId: po.id,
          vendorId: vendor?.id,
          sourceModule: 'purchase_order_workspace',
          recipientName: vendor.name,
          recipientEmail: vendor.email || undefined,
          recipientPhone: vendor.phone || undefined,
          amountLabel: fmtMoney(totals.total),
          statusLabel: humanizeStatus(po.status),
          dateLabel: fmtDate(po.poDate),
          summaryText: [
            `Purchase Order: ${po.poNumber} (Not evidence of payment)`,
            `Supplier: ${vendor.name}`,
            `Order Date: ${fmtDate(po.poDate)}${po.expectedDate ? ` · Expected: ${fmtDate(po.expectedDate)}` : ''}`,
            `Total Commitment: ${fmtMoney(totals.total)}`,
            `Items: ${lines.length} line(s)`,
          ].join('\n'),
        }}
      />
    </div>
  );
};
