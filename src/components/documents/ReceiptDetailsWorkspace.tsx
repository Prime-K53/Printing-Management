import React, { useCallback, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  CreditCard,
  Download,
  History,
  Lock,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  Split,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { downloadPrimeDocumentLazy } from '../../pdf/lazyDownload';
import { getStoredCompanyConfig } from '../../pdf/templateSettings';
import {
  openCustomerRecord,
  openInvoiceRecord,
  openJournalRecord,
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
  WorkspaceJournalCard,
  WorkspaceKpiTile,
  WorkspaceLoadingState,
  WorkspaceRelatedTree,
  WorkspaceSpecRow,
  docStatusTone,
  fmtDate,
  fmtDateTime,
  humanizeStatus,
  type RelatedDocNode,
} from './DocumentWorkspaceParts';

export interface ReceiptDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onPrintPreview?: (paymentId: number) => void;
  onAllocate?: (paymentId: number) => void;
  onVoidReceipt?: (paymentId: number, receiptNumber: string) => void;
  moreActionsNode?: React.ReactNode;
}

type ReceiptTabId = 'allocations' | 'related' | 'journal' | 'attachments' | 'approvals' | 'activity';

export const ReceiptDetailsWorkspace: React.FC<ReceiptDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onPrintPreview,
  onAllocate,
  onVoidReceipt,
  moreActionsNode,
}) => {
  const { companyProfile, setCurrentView, triggerShortcutNotice } = useAccounting();
  const [activeTab, setActiveTab] = useState<ReceiptTabId>('allocations');
  const [sendOpen, setSendOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const receipt = workspace?.receipt ?? null;
  const customer = workspace?.customer ?? null;
  const totals = workspace?.totals ?? null;
  const allocations: any[] = workspace?.allocations ?? [];
  const journal = workspace?.journal ?? null;
  const reversals: any[] = workspace?.reversals ?? [];
  const attachments: any[] = workspace?.attachments ?? [];
  const approvals: any[] = workspace?.approvals ?? [];
  const auditEntries: any[] = workspace?.auditEntries ?? [];
  const permissions = workspace?.permissions ?? {};

  const currencyCode = receipt?.currencyCode || companyProfile.currency || 'MWK';
  const fmtMoney = useCallback(
    (v: string | number | null | undefined) => {
      if (v === null || v === undefined || v === '') return '—';
      const n = Number(v);
      return Number.isFinite(n) ? formatCurrency(n, currencyCode) : String(v);
    },
    [currencyCode]
  );

  const handleDownloadPdf = useCallback(async () => {
    if (!receipt?.id || downloading) return;
    setDownloading(true);
    try {
      const apiPreview = await documentsApi.getDocumentPreview('payment_receipt', receipt.id);
      const model = mapApiPreviewToModel(apiPreview);
      const mapped = mapPreviewModelToPrimeDoc(model);
      if (!mapped) throw new Error('Receipt PDF template is unavailable');
      await downloadPrimeDocumentLazy(
        mapped.type,
        mapped.data,
        getStoredCompanyConfig(),
        `${receipt.receiptNumber || 'receipt'}.pdf`
      );
      triggerShortcutNotice(`Downloaded ${receipt.receiptNumber}.pdf`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not generate receipt PDF', 'error');
    } finally {
      setDownloading(false);
    }
  }, [receipt, downloading, triggerShortcutNotice]);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!receipt) return [];
    const nodes: RelatedDocNode[] = [];
    for (const a of allocations) {
      nodes.push({
        id: `inv-${a.invoiceId}`,
        type: 'Invoice',
        number: a.invoiceNumber,
        status: a.invoiceStatus,
        meta: `Invoice ${fmtMoney(a.invoiceTotal)} · Allocated ${fmtMoney(a.allocatedAmount)} · Balance ${fmtMoney(a.invoiceBalanceDue)}${
          a.otherPaymentsCount > 0 ? ` · ${a.otherPaymentsCount} other payment(s)` : ''
        }`,
        amount: fmtMoney(a.allocatedAmount),
        onClick: () => {
          openInvoiceRecord({ invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, mode: 'workspace' });
          setCurrentView('invoices');
        },
      });
    }
    if (journal) {
      nodes.push({
        id: `je-${journal.id}`,
        type: 'Posted Journal',
        number: journal.entryNumber,
        status: journal.isBalanced ? 'posted' : 'discrepancy',
        meta: `${fmtDate(journal.txnDate)} · ${journal.description || 'Customer payment posting'}`,
        amount: fmtMoney(journal.totalDebit),
        onClick: () => {
          openJournalRecord({ recordNumber: journal.entryNumber });
          setCurrentView('accounts');
        },
      });
    }
    for (const rev of reversals) {
      nodes.push({
        id: `rev-${rev.id}`,
        type: 'Reversal Journal',
        number: rev.entryNumber,
        status: 'reversed',
        meta: `${fmtDate(rev.txnDate)} · ${rev.description || 'Reversal entry'}`,
        onClick: () => {
          openJournalRecord({ recordNumber: rev.entryNumber });
          setCurrentView('accounts');
        },
      });
    }
    return nodes;
  }, [receipt, allocations, journal, reversals, fmtMoney, setCurrentView]);

  const tabs = useMemo<TabOption<ReceiptTabId>[]>(
    () => [
      { id: 'allocations', label: 'Invoice Allocations', badge: allocations.length },
      { id: 'related', label: 'Related Documents', badge: relatedNodes.length },
      { id: 'journal', label: 'Accounting Ledger' },
      { id: 'attachments', label: 'Attachments', badge: attachments.length },
      { id: 'approvals', label: 'Approvals', badge: approvals.length },
      { id: 'activity', label: 'Activity' },
    ],
    [allocations.length, relatedNodes.length, attachments.length, approvals.length]
  );

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Receipts" onBack={onBack} label="Loading payment receipt…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Receipts" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!receipt || !customer || !totals) return null;

  const isVoided = Boolean(receipt.isVoided);
  const unallocatedNum = Number(totals.unallocatedAmount || 0);
  const methodLower = String(receipt.paymentMethod || '').toLowerCase();
  const isCash = methodLower === 'cash';
  const isMobileMoney = methodLower.includes('mobile');
  const isBankOrCheck = methodLower.includes('ach') || methodLower.includes('wire') || methodLower.includes('check') || methodLower.includes('bank');

  return (
    <div data-testid="receipt-details-workspace" className="space-y-4 pb-8">
      {/* Header */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-white/[0.08] dark:bg-slate-900/70">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Receipts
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
              <Receipt className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h1 className="font-mono text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                {receipt.receiptNumber}
              </h1>
              <StatusBadge tone={docStatusTone(receipt.status)}>
                {isVoided ? 'Reversed / Voided' : 'Posted'}
              </StatusBadge>
              <StatusBadge tone="info">Customer Receipt · Incoming</StatusBadge>
              <StatusBadge tone="neutral">
                <span className="inline-flex items-center gap-1">
                  <Lock className="h-2.5 w-2.5" />
                  Immutable
                </span>
              </StatusBadge>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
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
                <span className="text-slate-500">(Account under {customer.parentCustomerName})</span>
              )}
              <span>· {fmtDate(receipt.paymentDate)}</span>
              <span>· {receipt.paymentMethod}</span>
              {receipt.referenceNumber && (
                <span className="font-mono text-slate-500">· Ref {receipt.referenceNumber}</span>
              )}
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {receipt.receivedBy ? `Received by ${receipt.receivedBy}` : 'Posted receipt'}
              {receipt.createdAt ? ` · Recorded ${fmtDateTime(receipt.createdAt)}` : ''}
            </p>
          </div>

          {/* Actions — NO ordinary edit/delete for posted receipts */}
          <div className="flex flex-wrap items-center gap-2">
            {onPrintPreview && (
              <Button size="sm" variant="primary" onClick={() => onPrintPreview(receipt.id)}>
                <Printer className="h-3.5 w-3.5" />
                Print Receipt
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={handleDownloadPdf} disabled={downloading}>
              <Download className="h-3.5 w-3.5" />
              {downloading ? 'Generating…' : 'Download PDF'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setSendOpen(true)}>
              <Send className="h-3.5 w-3.5" />
              Send Receipt
            </Button>
            {permissions.canAllocate && onAllocate && unallocatedNum > 0 && (
              <Button size="sm" variant="secondary" onClick={() => onAllocate(receipt.id)}>
                <Split className="h-3.5 w-3.5" />
                Allocate Credit
              </Button>
            )}
            {permissions.canVoid && onVoidReceipt && !isVoided && (
              <Button
                size="sm"
                variant="danger"
                onClick={() => onVoidReceipt(receipt.id, receipt.receiptNumber)}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reverse / Void
              </Button>
            )}
            {moreActionsNode}
          </div>
        </div>

        {/* Receipt-specific KPI strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3.5 dark:border-white/[0.06] sm:grid-cols-4">
          <WorkspaceKpiTile
            label="Amount Received"
            value={fmtMoney(totals.amountReceived)}
            sub={isVoided ? 'Reversed transaction' : receipt.currencyCode}
            tone={isVoided ? 'danger' : 'success'}
          />
          <WorkspaceKpiTile
            label="Allocated to Invoices"
            value={fmtMoney(totals.allocatedTotal)}
            sub={`${allocations.length} invoice${allocations.length === 1 ? '' : 's'} linked`}
          />
          <WorkspaceKpiTile
            label="Unallocated / Credit"
            value={fmtMoney(totals.unallocatedAmount)}
            sub={unallocatedNum > 0 ? 'Available for allocation' : 'Fully allocated'}
            tone={unallocatedNum > 0 ? 'warning' : 'default'}
          />
          <WorkspaceKpiTile
            label={isVoided ? 'Reversed Amount' : 'Payment Method'}
            value={isVoided ? fmtMoney(totals.reversedAmount) : receipt.paymentMethod}
            sub={receipt.depositAccount || 'Posted deposit account'}
            tone={isVoided ? 'danger' : 'default'}
          />
        </div>
      </div>

      {isVoided && (
        <InlineAlert tone="error">
          <strong>This receipt has been reversed.</strong> The original posted record is preserved for audit traceability and no longer reduces customer receivables.
        </InlineAlert>
      )}

      {error && (
        <InlineAlert tone="warning">
          <strong>Refresh notice:</strong> {error}
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Sidebar */}
        <aside className="space-y-4 lg:col-span-4">
          {/* Customer Account Card */}
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/70">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <Building2 className="h-3.5 w-3.5 text-slate-400" />
                Customer Account
              </div>
              <button
                type="button"
                onClick={() => {
                  openCustomerRecord(customer.id);
                  setCurrentView('customers');
                }}
                className="text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                Open Account
              </button>
            </div>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Account Name" value={customer.name} strong />
              {customer.parentCustomerName && (
                <WorkspaceSpecRow label="Parent School / Org" value={customer.parentCustomerName} />
              )}
              {customer.contactName && customer.contactName !== customer.name && (
                <WorkspaceSpecRow label="Contact" value={customer.contactName} />
              )}
              {customer.phone && <WorkspaceSpecRow label="Phone" value={customer.phone} />}
              {customer.email && <WorkspaceSpecRow label="Email" value={customer.email} />}
              {customer.billingAddress && (
                <WorkspaceSpecRow label="Billing Address" value={customer.billingAddress} />
              )}
            </dl>
          </div>

          {/* Payment Information Card (method-aware, never fabricates references) */}
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/70">
            <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
              <CreditCard className="h-3.5 w-3.5 text-slate-400" />
              Payment Information
            </div>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Payment Method" value={receipt.paymentMethod} strong />
              <WorkspaceSpecRow label="Payment Date" value={fmtDate(receipt.paymentDate)} />
              <WorkspaceSpecRow
                label={isCash ? 'Cash Account' : isMobileMoney ? 'Mobile Money Account' : 'Deposit Account'}
                value={receipt.depositAccount}
              />
              {!isCash && receipt.referenceNumber && (
                <WorkspaceSpecRow
                  label={isBankOrCheck ? 'Bank / Cheque Ref' : isMobileMoney ? 'Transaction Ref' : 'Reference'}
                  value={receipt.referenceNumber}
                  mono
                />
              )}
              {isCash && receipt.referenceNumber && (
                <WorkspaceSpecRow label="Receipt Ref" value={receipt.referenceNumber} mono />
              )}
              <WorkspaceSpecRow label="Received By" value={receipt.receivedBy || '—'} />
              {receipt.branchName && (
                <WorkspaceSpecRow label="Paying Billing Account" value={receipt.branchName} />
              )}
              {receipt.targetBranchName && (
                <WorkspaceSpecRow label="Receiving Billing Account" value={receipt.targetBranchName} />
              )}
              {receipt.crossBranchConfirmed && (
                <WorkspaceSpecRow
                  label="Cross-Branch Confirmed"
                  value={receipt.allocationConfirmedByUsername ? `Confirmed by ${receipt.allocationConfirmedByUsername}` : 'Yes'}
                />
              )}
              <WorkspaceSpecRow label="Currency" value={receipt.currencyCode} mono />
              {receipt.memo && <WorkspaceSpecRow label="Memo" value={receipt.memo} />}
              {receipt.discountOverride && (
                <WorkspaceSpecRow
                  label="Discount Override"
                  value={receipt.discountOverrideNote || 'Applied'}
                />
              )}
            </dl>
          </div>

          {/* Financial Reconciliation Summary */}
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/70">
            <div className="mb-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
              Financial Summary
            </div>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Total Payment Received" value={fmtMoney(totals.amountReceived)} mono strong />
              <WorkspaceSpecRow label="Amount Allocated" value={fmtMoney(totals.allocatedTotal)} mono />
              <WorkspaceSpecRow label="Unallocated Amount" value={fmtMoney(totals.unallocatedAmount)} mono />
              {Number(totals.customerCreditCreated) > 0 && (
                <WorkspaceSpecRow label="Customer Credit Created" value={fmtMoney(totals.customerCreditCreated)} mono />
              )}
              {isVoided && (
                <WorkspaceSpecRow label="Reversed Amount" value={fmtMoney(totals.reversedAmount)} mono strong />
              )}
            </dl>
            <p className="mt-2.5 text-[11px] text-slate-500 dark:text-slate-400">
              Posted receipts are immutable evidence of payment. Reprinting generates a copy without creating another payment.
            </p>
          </div>
        </aside>

        {/* Right Primary Tabs */}
        <section className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/70 lg:col-span-8">
          <div className="mb-4 border-b border-slate-200/80 pb-3 dark:border-white/[0.08]">
            <Tabs<ReceiptTabId> tabs={tabs} value={activeTab} onChange={setActiveTab} />
          </div>

          {activeTab === 'allocations' && (
            <div className="space-y-3">
              {allocations.length === 0 ? (
                <EmptyState
                  icon={<Split className="h-6 w-6" />}
                  title="No invoice allocations"
                  description="This payment has not been allocated to any customer invoices yet."
                />
              ) : (
                <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                      <tr>
                        <th className="px-3">Invoice</th>
                        <th className="px-3">Billing Account</th>
                        <th className="px-3">Date</th>
                        <th className="px-3">Status</th>
                        <th className="px-3 text-right">Invoice Total</th>
                        <th className="px-3 text-right">Allocated Here</th>
                        <th className="px-3 text-right">Balance Due</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                      {allocations.map((a: any) => (
                        <tr key={a.id} className="h-9 hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                          <td className="whitespace-nowrap px-3 font-mono">
                            <RecordNumberLink
                              number={a.invoiceNumber}
                              onClick={() => {
                                openInvoiceRecord({
                                  invoiceId: a.invoiceId,
                                  invoiceNumber: a.invoiceNumber,
                                  mode: 'workspace',
                                });
                                setCurrentView('invoices');
                              }}
                            />
                            {a.otherPaymentsCount > 0 && (
                              <span className="ml-1.5 text-[10px] text-slate-400">
                                (+{a.otherPaymentsCount} pmt)
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 text-slate-600 dark:text-slate-300">
                            <span>{a.targetBranchName || 'Head Office'}</span>
                            {a.isCrossBranch && (
                              <span className="ml-1.5 inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                                Cross-branch{a.confirmedByUsername ? ` · ${a.confirmedByUsername}` : ''}
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 text-slate-500">{fmtDate(a.invoiceDate)}</td>
                          <td className="whitespace-nowrap px-3">
                            <StatusBadge tone={docStatusTone(a.invoiceStatus)}>
                              {humanizeStatus(a.invoiceStatus)}
                            </StatusBadge>
                          </td>
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                            {fmtMoney(a.invoiceTotal)}
                          </td>
                          <td className="whitespace-nowrap px-3 text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                            {fmtMoney(a.allocatedAmount)}
                          </td>
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-100">
                            {fmtMoney(a.invoiceBalanceDue)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="h-9 border-t border-slate-200 bg-slate-50/80 font-semibold dark:border-white/[0.1] dark:bg-white/[0.04]">
                      <tr>
                        <td colSpan={4} className="px-3 text-right text-slate-600 dark:text-slate-300">
                          Totals
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">
                          {fmtMoney(totals.linkedInvoicesTotal)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                          {fmtMoney(totals.allocatedTotal)}
                        </td>
                        <td className="px-3 text-right text-[11px] font-normal text-slate-500">
                          Unalloc: {fmtMoney(totals.unallocatedAmount)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'related' && (
            <WorkspaceRelatedTree
              rootLabel={`Receipt ${receipt.receiptNumber}`}
              nodes={relatedNodes}
              emptyMessage="No linked invoices or journal entries found for this receipt."
            />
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

          {activeTab === 'attachments' && (
            <WorkspaceAttachmentsCard
              attachments={attachments}
              emptyMessage="No deposit slips or payment evidence files are attached to this receipt."
            />
          )}

          {activeTab === 'approvals' && (
            <WorkspaceApprovalsCard approvals={approvals} fmtMoney={fmtMoney} />
          )}

          {activeTab === 'activity' && (
            <div>
              <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <History className="h-3.5 w-3.5" />
                Receipt Activity Timeline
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
                emptyMessage="No audit events recorded for this receipt yet."
              />
            </div>
          )}
        </section>
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: 'Payment Receipt',
          documentNumber: receipt.receiptNumber,
          documentKind: 'payment_receipt',
          documentId: receipt.id,
          customerId: customer?.id,
          sourceModule: 'receipt_details_workspace',
          recipientName: customer.name,
          recipientEmail: customer.email || undefined,
          recipientPhone: customer.phone || undefined,
          amountLabel: fmtMoney(totals.amountReceived),
          statusLabel: isVoided ? 'Reversed' : 'Posted',
          dateLabel: fmtDate(receipt.paymentDate),
          summaryText: [
            `Payment Receipt: ${receipt.receiptNumber}`,
            `Customer: ${customer.name}`,
            `Date: ${fmtDate(receipt.paymentDate)}`,
            `Amount Received: ${fmtMoney(totals.amountReceived)}`,
            `Method: ${receipt.paymentMethod}${receipt.referenceNumber ? ` (Ref: ${receipt.referenceNumber})` : ''}`,
            `Allocated: ${fmtMoney(totals.allocatedTotal)} · Unallocated: ${fmtMoney(totals.unallocatedAmount)}`,
          ].join('\n'),
        }}
      />
    </div>
  );
};
