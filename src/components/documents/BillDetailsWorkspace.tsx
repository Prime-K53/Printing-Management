import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  BookOpen,
  Building2,
  CheckCircle2,
  CreditCard,
  FileText,
  Lock,
  PauseCircle,
  PlayCircle,
  Printer,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  openInventoryRecord,
  openJournalRecord,
  openVendorRecord,
} from '../../services/recordNavigation';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { TransactionAuditTimeline } from '../../transaction-interaction';
import { useBackendDocumentPreview } from '../../hooks/useBackendDocumentPreview';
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

export interface BillDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onRecordPayment?: (billId: number) => void;
  onToggleHold?: (billId: number, hold: boolean) => void;
  onVoidBill?: (billId: number) => void;
  onOpenPurchaseOrder?: (poId: number) => void;
  onOpenGoodsReceipt?: (grId: number) => void;
  onOpenPayment?: (paymentId: number) => void;
  onOpenVendorCredit?: (creditId: number) => void;
  moreActionsNode?: React.ReactNode;
}

type BillTabId =
  | 'items'
  | 'matching'
  | 'settlements'
  | 'journal'
  | 'related'
  | 'attachments'
  | 'approvals'
  | 'activity';

export const BillDetailsWorkspace: React.FC<BillDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onRecordPayment,
  onToggleHold,
  onVoidBill,
  onOpenPurchaseOrder,
  onOpenGoodsReceipt,
  onOpenPayment,
  onOpenVendorCredit,
  moreActionsNode,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const openDocumentPreviewFor = useBackendDocumentPreview();
  const [activeTab, setActiveTab] = useState<BillTabId>('items');
  const [sendOpen, setSendOpen] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  const fmtMoney = (v: string | number | null | undefined) =>
    formatCurrency(Number(v ?? 0), workspace?.bill?.currencyCode || companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.bill) return [];
    const nodes: RelatedDocNode[] = [];
    const b = workspace.bill;
    if (b.purchaseOrderId && b.poNumber) {
      nodes.push({
        id: `po-${b.purchaseOrderId}`,
        type: 'Purchase Order',
        number: b.poNumber,
        status: b.poStatus,
        meta: b.poDate ? `Ordered ${fmtDate(b.poDate)}` : undefined,
        onClick: onOpenPurchaseOrder ? () => onOpenPurchaseOrder(b.purchaseOrderId) : undefined,
      });
    }
    for (const g of workspace.goodsReceipts || []) {
      nodes.push({
        id: `gr-${g.id}`,
        type: 'Goods Received Note',
        number: g.receiptNumber,
        status: g.status,
        meta: `Received ${fmtDate(g.receiptDate)}`,
        onClick: onOpenGoodsReceipt ? () => onOpenGoodsReceipt(g.id) : undefined,
      });
    }
    for (const p of workspace.payments || []) {
      nodes.push({
        id: `pmt-${p.id}`,
        type: 'Payment Voucher',
        number: p.paymentNumber,
        status: p.status,
        meta: `${fmtDate(p.paymentDate)} · ${p.paymentMethod || 'Bank'}`,
        amount: fmtMoney(p.allocatedAmount),
        onClick: onOpenPayment ? () => onOpenPayment(p.id) : undefined,
      });
    }
    for (const vc of workspace.vendorCredits || []) {
      nodes.push({
        id: `vc-${vc.id}`,
        type: 'Supplier Credit Note',
        number: vc.creditNumber,
        status: vc.status,
        meta: `Applied ${fmtDate(vc.appliedDate)}`,
        amount: `-${fmtMoney(vc.appliedAmount)}`,
        onClick: onOpenVendorCredit ? () => onOpenVendorCredit(vc.id) : undefined,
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
  }, [workspace, onOpenPurchaseOrder, onOpenGoodsReceipt, onOpenPayment, onOpenVendorCredit, setCurrentView]);

  if (loading && !workspace?.bill) {
    return <WorkspaceLoadingState backLabel="Supplier Bills" onBack={onBack} label="Loading supplier bill workspace…" />;
  }
  if (error && !workspace?.bill) {
    return <WorkspaceErrorState backLabel="Supplier Bills" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.bill) return null;

  const { bill, vendor, totals = {}, lines = [], goodsReceipts = [], payments = [], vendorCredits = [], threeWayMatch, journal, attachments = [], approvals = [], auditEntries = [], permissions = {} } = workspace;
  const discrepancies = threeWayMatch?.discrepancies || [];
  const settlementCount = payments.length + vendorCredits.length;

  const tabs: TabOption<BillTabId>[] = [
    { id: 'items', label: 'Line Items', badge: lines.length },
    { id: 'matching', label: '3-Way Match', badge: discrepancies.length || undefined },
    { id: 'settlements', label: 'Payments & Credits', badge: settlementCount || undefined },
    { id: 'journal', label: 'Journal' },
    { id: 'related', label: 'Related Docs', badge: relatedNodes.length || undefined },
    { id: 'attachments', label: 'Attachments', badge: attachments.length || undefined },
    { id: 'approvals', label: 'Approvals', badge: approvals.length || undefined },
    { id: 'activity', label: 'Audit', badge: auditEntries.length || undefined },
  ];

  const handleOpenVendor = () => {
    if (!vendor?.id) return;
    openVendorRecord(vendor.id);
    setCurrentView('vendors');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Supplier Bills
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          {permissions.canPay && onRecordPayment && (
            <Button size="sm" variant="primary" onClick={() => onRecordPayment(bill.id)}>
              <CreditCard className="h-3.5 w-3.5" />
              Pay Bill
            </Button>
          )}
          {permissions.canToggleHold && onToggleHold && (
            <Button size="sm" variant="secondary" onClick={() => onToggleHold(bill.id, !bill.paymentHold)}>
              {bill.paymentHold ? <PlayCircle className="h-3.5 w-3.5" /> : <PauseCircle className="h-3.5 w-3.5" />}
              {bill.paymentHold ? 'Release Hold' : 'Hold Payment'}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              setPrintError(null);
              if (!(await openDocumentPreviewFor('bill', bill.id, 'Unable to load bill preview'))) {
                setPrintError('Unable to load bill preview.');
              }
            }}
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setSendOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            Send
          </Button>
          {permissions.canVoid && onVoidBill && (
            <Button size="sm" variant="danger" onClick={() => onVoidBill(bill.id)}>
              <Ban className="h-3.5 w-3.5" />
              Void
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
          {moreActionsNode}
        </div>
      </div>

      {printError && <InlineAlert tone="error">{printError}</InlineAlert>}

      {/* Header */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Supplier Bill</span>
              <StatusBadge tone={docStatusTone(bill.status)}>{humanizeStatus(bill.status)}</StatusBadge>
              <StatusBadge tone={docStatusTone(threeWayMatch?.status)}>
                Match: {humanizeStatus(threeWayMatch?.status)}
              </StatusBadge>
              {bill.paymentHold && <StatusBadge tone="warning">Payment Hold</StatusBadge>}
              {bill.awaitingReceipt && <StatusBadge tone="warning">Awaiting GRN</StatusBadge>}
              {bill.immutable && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                  <Lock className="h-3 w-3" /> Locked
                </span>
              )}
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{bill.billNumber}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={handleOpenVendor}
                className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline dark:text-blue-400"
              >
                <Building2 className="h-3.5 w-3.5" />
                {vendor?.name}
              </button>
              <span>Bill Date: {fmtDate(bill.billDate)}</span>
              <span>Due: {fmtDate(bill.dueDate)}</span>
              {bill.termsLabel && <span>Terms: {bill.termsLabel}</span>}
              {bill.poNumber && (
                <span>
                  PO:{' '}
                  {onOpenPurchaseOrder && bill.purchaseOrderId ? (
                    <button
                      type="button"
                      onClick={() => onOpenPurchaseOrder(bill.purchaseOrderId)}
                      className="font-mono font-semibold text-blue-700 hover:underline dark:text-blue-400"
                    >
                      {bill.poNumber}
                    </button>
                  ) : (
                    <span className="font-mono font-semibold">{bill.poNumber}</span>
                  )}
                </span>
              )}
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500 dark:text-slate-400">
            <div>Created by {bill.createdBy || '—'}</div>
            <div>{fmtDateTime(bill.createdAt)}</div>
            {bill.updatedAt && <div>Updated {fmtDateTime(bill.updatedAt)}</div>}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <WorkspaceKpiTile label="Bill Total" value={fmtMoney(totals.total)} sub={`Subtotal ${fmtMoney(totals.subtotal)}`} />
          <WorkspaceKpiTile label="Payments Applied" value={fmtMoney(totals.paymentsApplied)} tone={Number(totals.paymentsApplied) > 0 ? 'success' : 'default'} />
          <WorkspaceKpiTile label="Credits Applied" value={fmtMoney(totals.creditsApplied)} />
          <WorkspaceKpiTile
            label="Balance Due"
            value={fmtMoney(totals.balanceDue)}
            tone={Number(totals.balanceDue) > 0 ? 'warning' : 'success'}
            sub={vendor?.openBalance ? `Vendor AP: ${fmtMoney(vendor.openBalance)}` : undefined}
          />
        </div>
      </div>

      {discrepancies.length > 0 && (
        <InlineAlert tone="warning">
          <strong>3-Way Match Discrepancy ({discrepancies.length}):</strong> One or more bill lines differ from the linked purchase order or goods received notes. Review the 3-Way Match tab before releasing payment.
        </InlineAlert>
      )}

      {bill.paymentHold && (
        <InlineAlert tone="warning">
          <strong>Payment Hold Active:</strong> This supplier bill is held and blocked from payment runs until released by an authorized user.
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-3 lg:col-span-2">
          <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
            <div className="border-b border-slate-200/80 px-3 pt-2 dark:border-white/[0.08]">
              <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
            </div>
            <div className="p-4">
              {activeTab === 'items' && (
                <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                      <tr>
                        <th className="px-3">Description / Item</th>
                        <th className="px-3">Expense / Asset Account</th>
                        <th className="px-3 text-right">Qty</th>
                        <th className="px-3 text-right">Unit Cost</th>
                        <th className="px-3 text-right">Amount</th>
                        <th className="px-3">Match</th>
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
                          <td className="px-3 text-slate-600 dark:text-slate-300">{l.accountLabel || '—'}</td>
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">{fmtQty(l.quantity)}</td>
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">{fmtMoney(l.unitCost)}</td>
                          <td className="whitespace-nowrap px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(l.amount)}</td>
                          <td className="px-3">
                            <StatusBadge tone={docStatusTone(l.matchStatus)}>{humanizeStatus(l.matchStatus)}</StatusBadge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="h-9 border-t border-slate-200 bg-slate-50/80 font-semibold dark:border-white/[0.1] dark:bg-white/[0.04]">
                      <tr>
                        <td colSpan={4} className="px-3 text-right text-slate-600 dark:text-slate-300">Total</td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">{fmtMoney(totals.total)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              {activeTab === 'matching' && (
                <div className="space-y-3">
                  {discrepancies.length === 0 ? (
                    <EmptyState
                      icon={<CheckCircle2 className="h-6 w-6 text-emerald-600" />}
                      title="No 3-way match discrepancies"
                      description={
                        bill.purchaseOrderId
                          ? 'Billed quantities and unit costs align with the linked purchase order and goods received notes.'
                          : 'This is a direct supplier bill without a linked purchase order.'
                      }
                    />
                  ) : (
                    <div className="space-y-2">
                      {discrepancies.map((d: any, idx: number) => (
                        <div
                          key={idx}
                          className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs dark:border-amber-500/30 dark:bg-amber-950/20"
                        >
                          {d.type === 'excess_billing' ? (
                            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                          ) : (
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                          )}
                          <div>
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {humanizeStatus(d.type)} · {d.description}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300">{d.message}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {goodsReceipts.length > 0 && (
                    <div className="space-y-1.5 pt-2">
                      <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">Linked Goods Received Notes</h3>
                      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200/80 dark:divide-white/[0.06] dark:border-white/[0.08]">
                        {goodsReceipts.map((g: any) => (
                          <div key={g.id} className="flex items-center justify-between px-3 py-2 text-xs">
                            <div className="flex items-center gap-2">
                              {onOpenGoodsReceipt ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenGoodsReceipt(g.id)}
                                  className="font-mono font-bold text-blue-700 hover:underline dark:text-blue-400"
                                >
                                  {g.receiptNumber}
                                </button>
                              ) : (
                                <span className="font-mono font-bold">{g.receiptNumber}</span>
                              )}
                              <StatusBadge tone={docStatusTone(g.status)}>{humanizeStatus(g.status)}</StatusBadge>
                            </div>
                            <span className="text-slate-500">{fmtDate(g.receiptDate)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'settlements' && (
                <div className="space-y-4">
                  {payments.length === 0 && vendorCredits.length === 0 ? (
                    <EmptyState
                      icon={<FileText className="h-6 w-6" />}
                      title="No payments or credits applied"
                      description="Record a supplier payment or apply a vendor credit to settle this bill."
                    />
                  ) : (
                    <>
                      {payments.length > 0 && (
                        <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                          <table className="w-full text-left text-xs">
                            <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                              <tr>
                                <th className="px-3">Payment Voucher</th>
                                <th className="px-3">Date</th>
                                <th className="px-3">Method / Bank</th>
                                <th className="px-3">Status</th>
                                <th className="px-3 text-right">Allocated</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                              {payments.map((p: any) => (
                                <tr key={p.id} className="h-9">
                                  <td className="px-3 font-mono font-semibold">
                                    {onOpenPayment ? (
                                      <button
                                        type="button"
                                        onClick={() => onOpenPayment(p.id)}
                                        className="text-blue-700 hover:underline dark:text-blue-400"
                                      >
                                        {p.paymentNumber}
                                      </button>
                                    ) : (
                                      p.paymentNumber
                                    )}
                                  </td>
                                  <td className="px-3">{fmtDate(p.paymentDate)}</td>
                                  <td className="px-3 text-slate-600 dark:text-slate-300">
                                    {p.paymentMethod}{p.bankAccount ? ` · ${p.bankAccount}` : ''}
                                  </td>
                                  <td className="px-3">
                                    <StatusBadge tone={docStatusTone(p.status)}>{humanizeStatus(p.status)}</StatusBadge>
                                  </td>
                                  <td className="px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(p.allocatedAmount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {vendorCredits.length > 0 && (
                        <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                          <table className="w-full text-left text-xs">
                            <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                              <tr>
                                <th className="px-3">Vendor Credit</th>
                                <th className="px-3">Applied Date</th>
                                <th className="px-3">Status</th>
                                <th className="px-3 text-right">Applied</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                              {vendorCredits.map((vc: any) => (
                                <tr key={vc.id} className="h-9">
                                  <td className="px-3 font-mono font-semibold">
                                    {onOpenVendorCredit ? (
                                      <button
                                        type="button"
                                        onClick={() => onOpenVendorCredit(vc.id)}
                                        className="text-blue-700 hover:underline dark:text-blue-400"
                                      >
                                        {vc.creditNumber}
                                      </button>
                                    ) : (
                                      vc.creditNumber
                                    )}
                                  </td>
                                  <td className="px-3">{fmtDate(vc.appliedDate)}</td>
                                  <td className="px-3">
                                    <StatusBadge tone={docStatusTone(vc.status)}>{humanizeStatus(vc.status)}</StatusBadge>
                                  </td>
                                  <td className="px-3 text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                                    -{fmtMoney(vc.appliedAmount)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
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

              {activeTab === 'related' && (
                <WorkspaceRelatedTree rootLabel={bill.billNumber} nodes={relatedNodes} />
              )}

              {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}

              {activeTab === 'approvals' && <WorkspaceApprovalsCard approvals={approvals} fmtMoney={fmtMoney} />}

              {activeTab === 'activity' && (
                <TransactionAuditTimeline
                  entries={auditEntries}
                  loading={false}
                  error={null}
                  notice={permissions.canReadAudit ? null : 'Audit logs require audit read permission.'}
                  emptyMessage="No audit entries recorded for this bill."
                />
              )}
            </div>
          </div>
        </div>

        {/* Right rail */}
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Supplier Details</h2>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow
                label="Supplier"
                value={
                  <button
                    type="button"
                    onClick={handleOpenVendor}
                    className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    {vendor?.name}
                  </button>
                }
              />
              {vendor?.contactName && <WorkspaceSpecRow label="Contact" value={vendor.contactName} />}
              {vendor?.email && <WorkspaceSpecRow label="Email" value={vendor.email} />}
              {vendor?.phone && <WorkspaceSpecRow label="Phone" value={vendor.phone} />}
              {vendor?.taxId && <WorkspaceSpecRow label="Tax ID" value={vendor.taxId} mono />}
              <WorkspaceSpecRow label="Open AP Balance" value={fmtMoney(vendor?.openBalance)} mono strong />
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Financial Summary</h2>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Currency" value={bill.currencyCode} mono />
              {Number(bill.exchangeRate) !== 1 && (
                <WorkspaceSpecRow label="Exchange Rate" value={bill.exchangeRate} mono />
              )}
              <WorkspaceSpecRow label="Subtotal" value={fmtMoney(totals.subtotal)} mono />
              <WorkspaceSpecRow label="Bill Total" value={fmtMoney(totals.total)} mono strong />
              <WorkspaceSpecRow label="Payments" value={fmtMoney(totals.paymentsApplied)} mono />
              <WorkspaceSpecRow label="Vendor Credits" value={fmtMoney(totals.creditsApplied)} mono />
              <WorkspaceSpecRow label="Balance Due" value={fmtMoney(totals.balanceDue)} mono strong />
            </dl>
            {bill.memo && (
              <div className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                <div className="mb-0.5 text-[11px] font-semibold text-slate-500">Memo</div>
                {bill.memo}
              </div>
            )}
          </div>
        </div>
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: 'Bill',
          documentNumber: bill.billNumber,
          documentKind: 'bill',
          documentId: bill.id,
          vendorId: vendor?.id,
          sourceModule: 'bill_details_workspace',
          recipientName: vendor?.name || '',
          recipientEmail: vendor?.email || '',
          recipientPhone: vendor?.phone || '',
          amountLabel: fmtMoney(totals.total),
          dateLabel: fmtDate(bill.billDate),
          statusLabel: humanizeStatus(bill.status),
          summaryText: `Supplier Bill ${bill.billNumber} dated ${fmtDate(bill.billDate)} — Total ${fmtMoney(totals.total)}, Balance Due ${fmtMoney(totals.balanceDue)}.`,
        }}
      />
    </div>
  );
};
