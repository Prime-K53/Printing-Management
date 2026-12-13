import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  Lock,
  Printer,
  RefreshCw,
  Send,
  User,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  openCustomerRecord,
  openInventoryRecord,
  openInvoiceRecord,
  openJournalRecord,
} from '../../services/recordNavigation';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { TransactionAuditTimeline } from '../../transaction-interaction';
import { printVerifiedBackendDocument } from '../../pdf/verifiedPrint';
import { appDialog } from '../../design-system';
import {
  Button,
  EmptyState,
  StatusBadge,
  Tabs,
  type TabOption,
} from '../common/ui';
import {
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

export interface CreditNoteDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onApplyCredit?: (creditMemoId: number) => void;
  moreActionsNode?: React.ReactNode;
}

type CreditTabId = 'items' | 'applications' | 'journal' | 'related' | 'attachments' | 'activity';

export const CreditNoteDetailsWorkspace: React.FC<CreditNoteDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onApplyCredit,
  moreActionsNode,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<CreditTabId>('items');
  const [sendOpen, setSendOpen] = useState(false);

  const fmtMoney = (v: string | number | null | undefined) =>
    formatCurrency(Number(v ?? 0), companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.creditNote) return [];
    const nodes: RelatedDocNode[] = [];
    for (const a of workspace.applications || []) {
      nodes.push({
        id: `inv-${a.invoiceId}-${a.id}`,
        type: 'Invoice',
        number: a.invoiceNumber,
        status: a.invoiceStatus,
        meta: `Applied ${fmtDate(a.appliedDate)} · Balance ${fmtMoney(a.invoiceBalanceDue)}`,
        amount: fmtMoney(a.amount),
        onClick: () => {
          openInvoiceRecord({ invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, mode: 'workspace' });
          setCurrentView('invoices');
        },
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
  }, [workspace, setCurrentView]);

  if (loading && !workspace?.creditNote) {
    return <WorkspaceLoadingState backLabel="Credit Notes" onBack={onBack} label="Loading credit note workspace…" />;
  }
  if (error && !workspace?.creditNote) {
    return <WorkspaceErrorState backLabel="Credit Notes" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.creditNote) return null;

  const { creditNote, customer, totals = {}, lines = [], applications = [], journal, attachments = [], auditEntries = [], permissions = {} } = workspace;

  const tabs: TabOption<CreditTabId>[] = [
    { id: 'items', label: 'Credit Lines', badge: lines.length },
    { id: 'applications', label: 'Invoice Applications', badge: applications.length || undefined },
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
          Back to Credit Notes
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          {permissions.canApply && onApplyCredit && (
            <Button size="sm" variant="primary" onClick={() => onApplyCredit(creditNote.id)}>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Apply to Invoice
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('credit_memo', creditNote.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified print document',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setSendOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            Send
          </Button>
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
          {moreActionsNode}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Customer Credit Note</span>
              <StatusBadge tone={docStatusTone(creditNote.status)}>{humanizeStatus(creditNote.status)}</StatusBadge>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <Lock className="h-3 w-3" /> Posted &amp; Immutable
              </span>
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{creditNote.creditNumber}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={() => {
                  openCustomerRecord(customer.id);
                  setCurrentView('customers');
                }}
                className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline dark:text-blue-400"
              >
                <User className="h-3.5 w-3.5" />
                {customer.name}
              </button>
              {customer.parentCustomerId && customer.parentCustomerName && (
                <button
                  type="button"
                  onClick={() => {
                    openCustomerRecord(customer.parentCustomerId);
                    setCurrentView('customers');
                  }}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-blue-700 hover:underline"
                >
                  <Building2 className="h-3 w-3" />
                  Parent: {customer.parentCustomerName}
                </button>
              )}
              <span>Credit Date: {fmtDate(creditNote.creditDate)}</span>
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500 dark:text-slate-400">
            <div>Issued by {creditNote.createdBy || '—'}</div>
            <div>{fmtDateTime(creditNote.createdAt)}</div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <WorkspaceKpiTile label="Credit Total" value={fmtMoney(totals.total)} sub={`Tax ${fmtMoney(totals.taxAmount)}`} />
          <WorkspaceKpiTile label="Subtotal" value={fmtMoney(totals.subtotal)} />
          <WorkspaceKpiTile label="Applied to Invoices" value={fmtMoney(totals.appliedTotal)} tone="success" />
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
            <div className="border-b border-slate-200/80 px-3 pt-2 dark:border-white/[0.08]">
              <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
            </div>
            <div className="p-4">
              {activeTab === 'items' && (
                <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                      <tr>
                        <th className="px-3">Description</th>
                        <th className="px-3 text-right">Qty</th>
                        <th className="px-3 text-right">Rate</th>
                        <th className="px-3 text-right">Amount</th>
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
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">{fmtQty(l.quantity)}</td>
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">{fmtMoney(l.rate)}</td>
                          <td className="whitespace-nowrap px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(l.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="h-9 border-t border-slate-200 bg-slate-50/80 font-semibold dark:border-white/[0.1] dark:bg-white/[0.04]">
                      <tr>
                        <td colSpan={3} className="px-3 text-right text-slate-600 dark:text-slate-300">Total Credit</td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">{fmtMoney(totals.total)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              {activeTab === 'applications' && (
                applications.length === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2 className="h-6 w-6" />}
                    title="Not applied to any invoices yet"
                    description="Use Apply to Invoice to offset open receivables for this customer."
                  />
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                        <tr>
                          <th className="px-3">Invoice</th>
                          <th className="px-3">Applied Date</th>
                          <th className="px-3">Invoice Status</th>
                          <th className="px-3 text-right">Invoice Total</th>
                          <th className="px-3 text-right">Applied Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {applications.map((a: any) => (
                          <tr key={a.id} className="h-9">
                            <td className="px-3 font-mono font-semibold">
                              <button
                                type="button"
                                onClick={() => {
                                  openInvoiceRecord({ invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, mode: 'workspace' });
                                  setCurrentView('invoices');
                                }}
                                className="text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {a.invoiceNumber}
                              </button>
                            </td>
                            <td className="px-3">{fmtDate(a.appliedDate)}</td>
                            <td className="px-3">
                              <StatusBadge tone={docStatusTone(a.invoiceStatus)}>{humanizeStatus(a.invoiceStatus)}</StatusBadge>
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums">{fmtMoney(a.invoiceTotal)}</td>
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

              {activeTab === 'related' && (
                <WorkspaceRelatedTree rootLabel={creditNote.creditNumber} nodes={relatedNodes} />
              )}

              {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}

              {activeTab === 'activity' && (
                <TransactionAuditTimeline
                  entries={auditEntries}
                  loading={false}
                  error={null}
                  notice={permissions.canReadAudit ? null : 'Audit logs require audit read permission.'}
                  emptyMessage="No audit entries recorded for this credit note."
                />
              )}
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Customer Account</h2>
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
                <WorkspaceSpecRow label="Parent Organization" value={customer.parentCustomerName} />
              )}
              {customer.contactName && <WorkspaceSpecRow label="Contact" value={customer.contactName} />}
              {customer.email && <WorkspaceSpecRow label="Email" value={customer.email} />}
              {customer.phone && <WorkspaceSpecRow label="Phone" value={customer.phone} />}
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Credit Summary</h2>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Subtotal" value={fmtMoney(totals.subtotal)} mono />
              <WorkspaceSpecRow label={`Tax (${Number(creditNote.taxRate || 0)}%)`} value={fmtMoney(totals.taxAmount)} mono />
              <WorkspaceSpecRow label="Total Credit" value={fmtMoney(totals.total)} mono strong />
              <WorkspaceSpecRow label="Applied" value={fmtMoney(totals.appliedTotal)} mono />
              <WorkspaceSpecRow label="Remaining" value={fmtMoney(totals.remainingCredit)} mono strong />
            </dl>
            {creditNote.memo && (
              <div className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                <div className="mb-0.5 text-[11px] font-semibold text-slate-500">Reason / Memo</div>
                {creditNote.memo}
              </div>
            )}
          </div>
        </div>
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: 'Credit Note',
          documentNumber: creditNote.creditNumber,
          documentKind: 'credit_memo',
          documentId: creditNote.id,
          customerId: customer?.id,
          sourceModule: 'credit_note_workspace',
          recipientName: customer.name || '',
          recipientEmail: customer.email || '',
          recipientPhone: customer.phone || '',
          amountLabel: fmtMoney(totals.total),
          dateLabel: fmtDate(creditNote.creditDate),
          statusLabel: humanizeStatus(creditNote.status),
          summaryText: `Credit Note ${creditNote.creditNumber} dated ${fmtDate(creditNote.creditDate)} — Total Credit ${fmtMoney(totals.total)}, Remaining ${fmtMoney(totals.remainingCredit)}.`,
        }}
      />
    </div>
  );
};
