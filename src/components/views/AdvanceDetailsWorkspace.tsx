import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  BookOpen,
  Building2,
  CheckCircle2,
  Download,
  ExternalLink,
  History,
  Landmark,
  Mail,
  Paperclip,
  Printer,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Undo2,
  Wallet,
} from 'lucide-react';
import {
  Button,
  DataTableShell,
  EmptyState,
  LoadingState,
  MetricTile,
  Panel,
  StatusBadge,
  SummaryRow,
  Tabs,
  type TabOption,
  type Tone,
} from '../common/ui';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  openContractRecord,
  openCustomerRecord,
  openInvoiceRecord,
  openJournalRecord,
  openQuoteRecord,
  openSalesOrderRecord,
} from '../../services/recordNavigation';
import type {
  AdvanceAllocationRecord,
  AdvanceDetailResponse,
  AdvanceRecord,
} from '../../services/customerAdvancesApi';
import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { downloadPrimeDocumentLazy } from '../../pdf/lazyDownload';
import { getStoredCompanyConfig } from '../../pdf/templateSettings';

export interface AdvanceDetailsWorkspaceProps {
  detail: AdvanceDetailResponse | null;
  recordHint?: AdvanceRecord | null;
  loading: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onPrint: (advance: AdvanceRecord) => void;
  onSend: (advance: AdvanceRecord) => void;
  canReverseAllocation?: boolean;
  canViewAudit?: boolean;
  onReverseAllocation?: (allocation: AdvanceAllocationRecord) => void;
  onReallocate?: (allocation: AdvanceAllocationRecord) => void;
  actionsSlot?: React.ReactNode;
}

type AdvanceTabId =
  | 'overview'
  | 'allocations'
  | 'receipt_details'
  | 'accounting_entries'
  | 'audit_history'
  | 'attachments';

function statusTone(status: string): Tone {
  switch (status) {
    case 'posted':
      return 'info';
    case 'allocated':
    case 'approved':
    case 'disbursed':
      return 'success';
    case 'partially_allocated':
    case 'partially_refunded':
    case 'pending_approval':
      return 'warning';
    case 'reversed':
    case 'rejected':
    case 'cancelled':
      return 'danger';
    default:
      return 'neutral';
  }
}

function statusLabel(status: string): string {
  return String(status || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDateTime(raw?: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw).slice(0, 16);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function safeHref(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

export const AdvanceDetailsWorkspace: React.FC<AdvanceDetailsWorkspaceProps> = ({
  detail,
  recordHint,
  loading,
  onBack,
  onRefresh,
  onPrint,
  onSend,
  canReverseAllocation = false,
  canViewAudit = true,
  onReverseAllocation,
  onReallocate,
  actionsSlot,
}) => {
  const { setCurrentView, triggerShortcutNotice } = useAccounting();
  const [activeTab, setActiveTab] = useState<AdvanceTabId>('overview');
  const [downloading, setDownloading] = useState(false);

  const adv = detail?.advance ?? recordHint ?? null;
  const buckets = detail?.buckets ?? [];
  const allocations = detail?.allocations ?? [];
  const transfers = detail?.transfers ?? [];
  const refunds = detail?.refunds ?? [];
  const journalEntries = detail?.journalEntries ?? [];
  const auditEvents = detail?.auditEvents ?? [];
  const attachments = detail?.attachments ?? [];
  const ccy = adv?.currencyCode || 'MWK';

  const tabs = useMemo<TabOption<AdvanceTabId>[]>(() => {
    const list: TabOption<AdvanceTabId>[] = [
      { id: 'overview', label: 'Overview', badge: buckets.length },
      { id: 'allocations', label: 'Allocations', badge: allocations.length },
      { id: 'receipt_details', label: 'Receipt & Payment Details' },
      { id: 'accounting_entries', label: 'Accounting Entries', badge: journalEntries.length || undefined },
    ];
    if (canViewAudit) {
      list.push({ id: 'audit_history', label: 'Audit History', badge: auditEvents.length || undefined });
    }
    list.push({ id: 'attachments', label: 'Attachments', badge: attachments.length || undefined });
    return list;
  }, [buckets.length, allocations.length, journalEntries.length, auditEvents.length, attachments.length, canViewAudit]);

  const handleDownloadPdf = async () => {
    if (!adv) return;
    setDownloading(true);
    try {
      const raw = await documentsApi.getDocumentPreview('advance_payment_receipt', adv.id);
      const model = mapApiPreviewToModel(raw);
      const mapped = mapPreviewModelToPrimeDoc(model);
      if (!mapped) {
        triggerShortcutNotice('Advance receipt template could not be mapped.', 'error');
        return;
      }
      const config = getStoredCompanyConfig();
      const fileName = `${adv.advanceNumber || 'Advance-Receipt'}.pdf`;
      await downloadPrimeDocumentLazy(mapped.type as any, mapped.data, config, fileName);
      triggerShortcutNotice(`Downloaded ${fileName}`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to download advance receipt PDF.', 'error');
    } finally {
      setDownloading(false);
    }
  };

  if (loading && !adv) {
    return <LoadingState label="Loading advance payment workspace…" rows={6} />;
  }

  if (!adv) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Customer Advances
        </button>
        <EmptyState
          title="Advance receipt not found"
          description="Select an advance receipt from the register to view its workspace."
        />
      </div>
    );
  }

  const evidenceUrl = safeHref(adv.supportingEvidenceUrl);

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
          Back to Customer Advances
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onRefresh} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onPrint(adv)}>
            <Printer className="h-3.5 w-3.5" />
            Print / Preview PDF
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void handleDownloadPdf()} disabled={downloading}>
            <Download className="h-3.5 w-3.5" />
            {downloading ? 'Downloading…' : 'Download PDF'}
          </Button>
          {adv.status !== 'reversed' && (
            <Button size="sm" variant="secondary" onClick={() => onSend(adv)}>
              <Mail className="h-3.5 w-3.5" />
              Send Receipt
            </Button>
          )}
          {actionsSlot}
        </div>
      </div>

      {/* Header Card */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Customer Advance Receipt
              </span>
              <StatusBadge tone={statusTone(adv.status)}>{statusLabel(adv.status)}</StatusBadge>
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">
              {adv.advanceNumber}
            </h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <span>
                Customer:{' '}
                <button
                  type="button"
                  onClick={() => {
                    openCustomerRecord(adv.customerId);
                    setCurrentView('customers');
                  }}
                  className="font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  {adv.customerName}
                </button>
              </span>
              <span>
                Date: <span className="font-mono">{adv.paymentDate}</span>
              </span>
              <span>Method: {adv.paymentMethod}</span>
              {adv.referenceNumber && (
                <span>
                  Ref: <span className="font-mono">{adv.referenceNumber}</span>
                </span>
              )}
              {adv.sourceNumber && adv.sourceId ? (
                <span>
                  Linked:{' '}
                  <button
                    type="button"
                    onClick={() => {
                      if (adv.sourceType === 'quote') {
                        openQuoteRecord({ recordId: adv.sourceId!, recordNumber: adv.sourceNumber! });
                        setCurrentView('quotes');
                      } else if (adv.sourceType === 'sales_order') {
                        openSalesOrderRecord(adv.sourceId!);
                        setCurrentView('sales-orders');
                      }
                    }}
                    className="font-mono font-semibold text-brand-700 hover:underline dark:text-brand-300"
                  >
                    {adv.sourceType === 'quote' ? 'Quote' : 'SO'} {adv.sourceNumber}
                  </button>
                </span>
              ) : (
                <span className="text-slate-400">Unallocated (Departmental)</span>
              )}
            </div>
          </div>

          <div className="text-right">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Available Balance
            </div>
            <div className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400">
              {formatCurrency(adv.availableBalance, ccy)}
            </div>
            <div className="text-2xs text-slate-500">
              of {formatCurrency(adv.amount, ccy)} received
            </div>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MetricTile
            label="Original Advance"
            value={formatCurrency(adv.amount, ccy)}
            compact
            tone="blue"
            icon={<Landmark className="h-4 w-4" />}
          />
          <MetricTile
            label="Allocated to Invoices"
            value={formatCurrency(adv.allocatedAmount, ccy)}
            compact
            tone="emerald"
            icon={<CheckCircle2 className="h-4 w-4" />}
          />
          <MetricTile
            label="Refunded"
            value={formatCurrency(adv.refundedAmount, ccy)}
            compact
            tone="neutral"
            icon={<Undo2 className="h-4 w-4" />}
          />
          <MetricTile
            label="Available Balance"
            value={formatCurrency(adv.availableBalance, ccy)}
            hint={
              adv.reservedRefundAmount > 0
                ? `${formatCurrency(adv.reservedRefundAmount, ccy)} reserved for refund`
                : undefined
            }
            compact
            tone={adv.availableBalance > 0 ? 'amber' : 'neutral'}
            icon={<Wallet className="h-4 w-4" />}
          />
        </div>
      </div>

      {/* Tabs */}
      <Tabs<AdvanceTabId> tabs={tabs} value={activeTab} onChange={setActiveTab} />

      {loading && detail == null ? (
        <LoadingState label="Loading advance details…" rows={4} />
      ) : (
        <>
          {activeTab === 'overview' && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <Panel
                  title="Per-Document Balance Buckets"
                  description="Tracks where this advance is held across quotations, sales orders, or unallocated departmental ownership."
                >
                  {buckets.length === 0 ? (
                    <EmptyState
                      title="No balance buckets"
                      description="No per-document buckets recorded."
                    />
                  ) : (
                    <DataTableShell>
                      <table className="table w-full text-xs">
                        <thead>
                          <tr>
                            <th>Bucket</th>
                            <th className="text-right">Received</th>
                            <th className="text-right">Xfer In</th>
                            <th className="text-right">Xfer Out</th>
                            <th className="text-right">Allocated</th>
                            <th className="text-right">Pending Xfer</th>
                            <th className="text-right">Available</th>
                          </tr>
                        </thead>
                        <tbody>
                          {buckets.map((b) => (
                            <tr key={`${b.docType}-${b.docId ?? 0}`}>
                              <td className="font-medium">{b.docNumber || statusLabel(b.docType)}</td>
                              <td className="text-right font-mono">{formatCurrency(b.received, ccy)}</td>
                              <td className="text-right font-mono">{formatCurrency(b.transferredIn, ccy)}</td>
                              <td className="text-right font-mono">{formatCurrency(b.transferredOut, ccy)}</td>
                              <td className="text-right font-mono">{formatCurrency(b.allocated, ccy)}</td>
                              <td className="text-right font-mono">{formatCurrency(b.pendingTransferOut, ccy)}</td>
                              <td className="text-right font-mono font-semibold">{formatCurrency(b.available, ccy)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableShell>
                  )}
                </Panel>
              </div>

              <div>
                <Panel title="Receipt & Accounting Details" icon={<Building2 className="h-4 w-4" />}>
                  <div className="space-y-2 text-xs">
                    <SummaryRow
                      label="Department / Role"
                      value={adv.departmentCode || statusLabel(adv.customerAccountRole)}
                    />
                    <SummaryRow
                      label="Receiving Branch"
                      value={adv.receivingBranchName || 'Head Office / None'}
                    />
                    <SummaryRow label="Deposit Account" value={adv.depositToAccountName} />
                    <SummaryRow
                      label="Liability Account"
                      value={`${adv.liabilityAccountCode || '2320'} — ${adv.liabilityAccountName}`}
                    />
                    <SummaryRow label="Recorded By" value={adv.createdByUsername || '—'} />
                    <SummaryRow label="Created At" value={formatDateTime(adv.createdAt)} />
                    {adv.supportingEvidenceNote && (
                      <SummaryRow label="Evidence Note" value={adv.supportingEvidenceNote} />
                    )}
                    {evidenceUrl && (
                      <SummaryRow
                        label="Evidence Link"
                        value={
                          <a
                            href={evidenceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-brand-700 underline dark:text-brand-300"
                          >
                            Open Evidence <ExternalLink className="h-3 w-3" />
                          </a>
                        }
                      />
                    )}
                    {adv.memo && <SummaryRow label="Memo" value={adv.memo} />}
                  </div>
                </Panel>
              </div>
            </div>
          )}

          {activeTab === 'allocations' && (
            <Panel
              title={`Allocations & Reversals (${allocations.length})`}
              description="Append-only record of invoice settlements and allocation reversals drawn from this advance."
            >
              {allocations.length === 0 ? (
                <EmptyState
                  title="No allocations recorded"
                  description="Allocate this advance to an open customer invoice when ready."
                />
              ) : (
                <DataTableShell>
                  <table className="table w-full text-xs">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Type</th>
                        <th>Destination</th>
                        <th>Journal</th>
                        <th className="text-right">Amount</th>
                        <th>By</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allocations.map((al) => (
                        <tr key={al.id}>
                          <td>{formatDateTime(al.createdAt)}</td>
                          <td>
                            <StatusBadge tone={al.entryType === 'reversal' ? 'warning' : 'success'}>
                              {statusLabel(al.entryType)}
                            </StatusBadge>
                          </td>
                          <td className="font-mono">
                            {al.destinationType === 'printing_contract' && al.contractNumber ? (
                              <RecordNumberLink
                                number={al.contractNumber}
                                onClick={() => {
                                  openContractRecord({
                                    recordId: al.printingContractId ?? undefined,
                                    recordNumber: al.contractNumber ?? undefined,
                                  });
                                  setCurrentView('contracts');
                                }}
                              />
                            ) : (
                              <RecordNumberLink
                                number={al.invoiceNumber}
                                onClick={() => {
                                  openInvoiceRecord({
                                    invoiceId: al.invoiceId ?? undefined,
                                    invoiceNumber: al.invoiceNumber,
                                    mode: 'workspace',
                                  });
                                  setCurrentView('invoices');
                                }}
                              />
                            )}
                          </td>
                          <td className="font-mono">
                            {al.journalEntryNumber || al.journalTxnId ? (
                              <RecordNumberLink
                                number={al.journalEntryNumber || `JE-${al.journalTxnId}`}
                                onClick={() => {
                                  if (al.journalTxnId) {
                                    openJournalRecord({
                                      recordId: al.journalTxnId,
                                      recordNumber: al.journalEntryNumber || undefined,
                                    });
                                    setCurrentView('accounts');
                                  }
                                }}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="text-right font-mono font-semibold">{formatCurrency(al.amount, ccy)}</td>
                          <td>{al.createdByUsername || '—'}</td>
                          <td>{al.reason || '—'}</td>
                          <td className="text-right">
                            {al.entryType === 'allocation' &&
                            (al.destinationType || 'invoice') === 'invoice' &&
                            !al.isReversed &&
                            canReverseAllocation ? (
                              <div className="inline-flex items-center gap-1">
                                {onReallocate && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => onReallocate(al)}
                                    title="Reverse and reallocate to another invoice"
                                  >
                                    <ArrowLeftRight className="h-3 w-3" />
                                    Reallocate
                                  </Button>
                                )}
                                {onReverseAllocation && (
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    onClick={() => onReverseAllocation(al)}
                                    title="Reverse this allocation and restore available balance"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Reverse
                                  </Button>
                                )}
                              </div>
                            ) : al.isReversed ? (
                              <StatusBadge tone="neutral">Reversed</StatusBadge>
                            ) : (
                              <span className="text-text-muted">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>
          )}

          {activeTab === 'receipt_details' && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Panel
                title="Receipt & Payment Details"
                description="Immutable posted receipt metadata captured upon verification."
                icon={<ReceiptText className="h-4 w-4" />}
              >
                <div className="space-y-2 text-xs">
                  <SummaryRow label="Receipt #" value={adv.advanceNumber} />
                  <SummaryRow label="Customer" value={adv.customerName} />
                  <SummaryRow label="Branch" value={adv.receivingBranchName || 'Head Office'} />
                  <SummaryRow label="Receipt Date" value={adv.paymentDate} />
                  <SummaryRow label="Payment Method" value={adv.paymentMethod} />
                  <SummaryRow label="Cash / Bank Account" value={adv.depositToAccountName} />
                  <SummaryRow label="Liability Account" value={`${adv.liabilityAccountCode || '2320'} — ${adv.liabilityAccountName}`} />
                  <SummaryRow label="Receipt Reference #" value={adv.referenceNumber || '—'} />
                  <SummaryRow label="External Payment Ref" value={adv.externalPaymentReference || '—'} />
                  <SummaryRow label="Description" value={adv.description || '—'} />
                  <SummaryRow label="Memo / Notes" value={adv.memo || '—'} />
                  <SummaryRow label="Created By" value={adv.createdByUsername || '—'} />
                  <SummaryRow label="Created At" value={formatDateTime(adv.createdAt)} />
                  <SummaryRow label="Bank Txn ID" value={adv.bankTxnId ? `#${adv.bankTxnId}` : '—'} />
                </div>
              </Panel>

              <Panel
                title="Optional Commercial References"
                description="Informational links do not restrict allocation reuse or trigger premature revenue recognition."
                icon={<Building2 className="h-4 w-4" />}
              >
                <div className="space-y-2 text-xs">
                  <SummaryRow label="Primary Source Type" value={statusLabel(adv.sourceType)} />
                  <SummaryRow label="Primary Source Doc" value={adv.sourceNumber || 'None (Standalone)'} />
                  <SummaryRow label="Related Quotation" value={adv.relatedQuoteNumber || '—'} />
                  <SummaryRow label="Related Sales Order" value={adv.relatedSalesOrderNumber || '—'} />
                  <SummaryRow label="Related Printing Contract" value={adv.relatedContractNumber || '—'} />
                  <SummaryRow label="Related Production Job" value={adv.relatedPrintingJobNumber || '—'} />
                  <SummaryRow label="Related Invoice" value={adv.relatedInvoiceNumber || '—'} />
                </div>

                {(transfers.length > 0 || refunds.length > 0) && (
                  <div className="mt-4 space-y-2 border-t border-border pt-3 text-xs">
                    <div className="font-semibold text-text-primary">
                      Transfers ({transfers.length}) &amp; Refunds ({refunds.length})
                    </div>
                    {transfers.map((t) => (
                      <div key={`tr-${t.id}`} className="flex items-center justify-between rounded-md border border-border px-2.5 py-1.5">
                        <span>
                          <span className="font-mono font-semibold">{t.transferNumber}</span> → {t.destDocNumber}
                        </span>
                        <span className="inline-flex items-center gap-2">
                          <span className="font-mono">{formatCurrency(t.amount, ccy)}</span>
                          <StatusBadge tone={statusTone(t.status)}>{statusLabel(t.status)}</StatusBadge>
                        </span>
                      </div>
                    ))}
                    {refunds.map((r) => (
                      <div key={`rf-${r.id}`} className="flex items-center justify-between rounded-md border border-border px-2.5 py-1.5">
                        <span>
                          <span className="font-mono font-semibold">{r.refundNumber}</span> ({r.paymentMethod || 'Pending'})
                        </span>
                        <span className="inline-flex items-center gap-2">
                          <span className="font-mono">{formatCurrency(r.amount, ccy)}</span>
                          <StatusBadge tone={statusTone(r.status)}>{statusLabel(r.status)}</StatusBadge>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
            </div>
          )}

          {activeTab === 'accounting_entries' && (
            <Panel
              title="General Ledger Accounting Entries"
              description="Balanced double-entry journal postings linked to this customer advance receipt, allocations, reversals, and refunds."
              icon={<BookOpen className="h-4 w-4" />}
            >
              {journalEntries.length === 0 ? (
                <EmptyState
                  title="No posted journals found"
                  description="Double-entry journals linked to this advance will appear here."
                />
              ) : (
                <div className="space-y-4">
                  {journalEntries.map((je) => (
                    <div key={je.id} className="rounded-lg border border-border overflow-hidden">
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-muted px-3 py-2 text-xs">
                        <div className="flex items-center gap-2">
                          <RecordNumberLink
                            number={je.entryNumber}
                            onClick={() => {
                              openJournalRecord({ recordId: je.id, recordNumber: je.entryNumber });
                              setCurrentView('accounts');
                            }}
                          />
                          <StatusBadge tone={je.isReversal ? 'warning' : 'info'}>
                            {je.isReversal ? 'Reversal' : statusLabel(je.sourceType)}
                          </StatusBadge>
                          <span className="text-text-muted">{je.txnDate}</span>
                        </div>
                        <span className="text-text-muted truncate max-w-md">{je.description}</span>
                      </div>
                      <DataTableShell>
                        <table className="table w-full text-xs">
                          <thead>
                            <tr>
                              <th>Account</th>
                              <th>Description</th>
                              <th className="text-right">Debit</th>
                              <th className="text-right">Credit</th>
                            </tr>
                          </thead>
                          <tbody>
                            {je.lines.map((line) => (
                              <tr key={line.id}>
                                <td className="font-medium">
                                  {line.accountCode ? `${line.accountCode} — ` : ''}
                                  {line.accountName}
                                </td>
                                <td className="text-text-muted">{line.description || '—'}</td>
                                <td className="text-right font-mono">
                                  {line.debit > 0 ? formatCurrency(line.debit, ccy) : '—'}
                                </td>
                                <td className="text-right font-mono">
                                  {line.credit > 0 ? formatCurrency(line.credit, ccy) : '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </DataTableShell>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}

          {activeTab === 'audit_history' && canViewAudit && (
            <Panel
              title="Immutable Audit History"
              description="Append-only record of every receipt, allocation, partial allocation, reversal, reallocation, approval, and refund event."
              icon={<History className="h-4 w-4" />}
            >
              {auditEvents.length === 0 ? (
                <EmptyState
                  title="No audit events recorded"
                  description="Lifecycle events for this customer advance will appear here chronologically."
                />
              ) : (
                <DataTableShell>
                  <table className="table w-full text-xs">
                    <thead>
                      <tr>
                        <th>Timestamp</th>
                        <th>Event</th>
                        <th className="text-right">Amount</th>
                        <th className="text-right">Prev Avail</th>
                        <th className="text-right">Result Avail</th>
                        <th>Document</th>
                        <th>Journal</th>
                        <th>User</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td className="whitespace-nowrap">{formatDateTime(ev.createdAt)}</td>
                          <td>
                            <StatusBadge
                              tone={
                                ev.eventType.includes('reversed') || ev.eventType.includes('rejected')
                                  ? 'warning'
                                  : ev.eventType.includes('approved') || ev.eventType.includes('disbursed') || ev.eventType.includes('posted') || ev.eventType.includes('received')
                                    ? 'success'
                                    : 'info'
                              }
                            >
                              {statusLabel(ev.eventType)}
                            </StatusBadge>
                          </td>
                          <td className="text-right font-mono">{formatCurrency(ev.amount, ccy)}</td>
                          <td className="text-right font-mono text-text-muted">
                            {ev.previousAvailableBalance !== null ? formatCurrency(ev.previousAvailableBalance, ccy) : '—'}
                          </td>
                          <td className="text-right font-mono font-medium">
                            {ev.resultingAvailableBalance !== null ? formatCurrency(ev.resultingAvailableBalance, ccy) : '—'}
                          </td>
                          <td className="font-mono">{ev.relatedDocNumber || '—'}</td>
                          <td className="font-mono">
                            {ev.journalEntryNumber || ev.journalTxnId ? (
                              <RecordNumberLink
                                number={ev.journalEntryNumber || `JE-${ev.journalTxnId}`}
                                onClick={() => {
                                  if (ev.journalTxnId) {
                                    openJournalRecord({
                                      recordId: ev.journalTxnId,
                                      recordNumber: ev.journalEntryNumber || undefined,
                                    });
                                    setCurrentView('accounts');
                                  }
                                }}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>{ev.actorUsername || '—'}</td>
                          <td className="max-w-xs truncate" title={ev.reason || ''}>{ev.reason || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>
          )}

          {activeTab === 'attachments' && (
            <Panel
              title="Supporting Evidence & Attachments"
              description="Verified payment proofs and refund disbursement evidence linked to this advance."
              icon={<Paperclip className="h-4 w-4" />}
            >
              {attachments.length === 0 && !evidenceUrl ? (
                <EmptyState
                  title="No supporting attachments"
                  description="Evidence notes or verified document links entered during receipt or refund posting appear here."
                />
              ) : (
                <div className="space-y-2 text-xs">
                  {attachments.map((att) => {
                    const href = safeHref(att.url);
                    return (
                      <div key={att.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
                        <div className="space-y-0.5">
                          <div className="font-semibold text-text-primary">{att.label}</div>
                          {att.note && <div className="text-text-muted">{att.note}</div>}
                          <div className="text-[11px] text-text-muted">{formatDateTime(att.createdAt)}</div>
                        </div>
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-brand-700 hover:bg-surface-muted dark:text-brand-300"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open Evidence
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
          )}
        </>
      )}
    </div>
  );
};
