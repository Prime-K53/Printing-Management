import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  BookOpen,
  Building2,
  Download,
  ExternalLink,
  History,
  Landmark,
  Link2,
  Mail,
  Paperclip,
  Printer,
  Receipt,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShoppingCart,
  User,
} from 'lucide-react';
import {
  EmptyState,
  LoadingState,
  MobileRecordCard,
  Panel,
  StatusBadge,
  type Tone,
} from '../common/ui';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { useAccounting } from '../../context/AccountingContext';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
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
  AdvanceBucketDto,
  AdvanceDetailResponse,
  AdvanceRecord,
} from '../../services/customerAdvancesApi';
import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { downloadPrimeDocumentLazy } from '../../pdf/lazyDownload';
import { getStoredCompanyConfig } from '../../pdf/templateSettings';

/**
 * Advance Payment Workspace — the dedicated, single-record experience opened
 * from the Customer Advances register. Mirrors the Quotation workspace
 * design: a document header surface (back action, record number, status
 * pill, lifecycle actions), a two-column body with the record's financial
 * breakdown and append-only ledgers on the left and customer / receipt /
 * linked-document panels on the right, and collapsible record cards on
 * narrow viewports instead of dense tables.
 */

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

const ADVANCE_STATUS_PILL: Record<string, string> = {
  posted: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  allocated: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  approved: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  disbursed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  partially_allocated: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  partially_refunded: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  pending_approval: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  reversed: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  rejected: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  cancelled: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
};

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

/** Sidebar definition/value row, matching the quotation workspace panels. */
const InfoRow: React.FC<{ label: string; mono?: boolean; children: React.ReactNode }> = ({
  label,
  mono = false,
  children,
}) => (
  <div>
    <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">{label}</dt>
    <dd
      className={`${mono ? 'font-mono tabular-nums ' : ''}text-slate-700 dark:text-slate-300`}
    >
      {children}
    </dd>
  </div>
);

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
  const { width: viewportWidth } = useResponsiveHeader();
  const isMobileView = viewportWidth < 768;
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
      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to customer advances"
          className="btn btn-secondary shrink-0 self-start"
        >
          <ArrowLeft className="w-4 h-4" /> Customer Advances
        </button>
        <div className="surface p-4">
          <EmptyState
            title="Advance receipt not found"
            description="Select an advance receipt from the register to view its workspace."
          />
        </div>
      </div>
    );
  }

  const evidenceUrl = safeHref(adv.supportingEvidenceUrl);

  const gotoCustomer = () => {
    openCustomerRecord(adv.customerId);
    setCurrentView('customers');
  };

  const gotoSource = () => {
    if (!adv.sourceId) return;
    if (adv.sourceType === 'quote') {
      openQuoteRecord({ recordId: adv.sourceId, recordNumber: adv.sourceNumber || undefined });
      setCurrentView('quotes');
    } else if (adv.sourceType === 'sales_order') {
      openSalesOrderRecord(adv.sourceId);
      setCurrentView('sales-orders');
    } else if (adv.sourceType === 'printing_contract') {
      openContractRecord({ recordId: adv.sourceId, recordNumber: adv.sourceNumber || undefined });
      setCurrentView('contracts');
    }
  };

  const gotoQuote = (id?: number | null, number?: string | null) => {
    if (id == null || !number) return;
    openQuoteRecord({ recordId: id, recordNumber: number });
    setCurrentView('quotes');
  };

  const gotoSalesOrder = (id?: number | null) => {
    if (id == null) return;
    openSalesOrderRecord(id);
    setCurrentView('sales-orders');
  };

  const gotoContract = (id?: number | null, number?: string | null) => {
    if (id == null) return;
    openContractRecord({ recordId: id, recordNumber: number || undefined });
    setCurrentView('contracts');
  };

  const gotoInvoice = (id?: number | null, number?: string | null) => {
    if (id == null && !number) return;
    openInvoiceRecord({ invoiceId: id ?? undefined, invoiceNumber: number || '', mode: 'workspace' });
    setCurrentView('invoices');
  };

  const gotoBucket = (b: AdvanceBucketDto) => {
    if (b.docId == null) return;
    if (b.docType === 'quote') {
      openQuoteRecord({ recordId: b.docId, recordNumber: b.docNumber || undefined });
      setCurrentView('quotes');
    } else if (b.docType === 'sales_order') {
      openSalesOrderRecord(b.docId);
      setCurrentView('sales-orders');
    } else if (b.docType === 'printing_contract') {
      openContractRecord({ recordId: b.docId, recordNumber: b.docNumber || undefined });
      setCurrentView('contracts');
    }
  };

  const bucketLabel = (b: AdvanceBucketDto): string =>
    b.docNumber || (b.docType === 'unallocated' ? 'Unallocated' : statusLabel(b.docType));

  const bucketTypeLabel = (docType: string): string => {
    switch (docType) {
      case 'quote':
        return 'Quote';
      case 'sales_order':
        return 'Sales Order';
      case 'printing_contract':
        return 'Contract';
      case 'unallocated':
        return 'Unallocated';
      default:
        return statusLabel(docType);
    }
  };

  const allocationActions = (al: AdvanceAllocationRecord) =>
    al.entryType === 'allocation' &&
    (al.destinationType || 'invoice') === 'invoice' &&
    !al.isReversed &&
    canReverseAllocation ? (
      <div className="inline-flex items-center gap-1">
        {onReallocate && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onReallocate(al)}
            title="Reverse and reallocate to another invoice"
          >
            <ArrowLeftRight className="h-3 w-3" />
            Reallocate
          </button>
        )}
        {onReverseAllocation && (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => onReverseAllocation(al)}
            title="Reverse this allocation and restore available balance"
          >
            <RotateCcw className="h-3 w-3" />
            Reverse
          </button>
        )}
      </div>
    ) : al.isReversed ? (
      <StatusBadge tone="neutral">Reversed</StatusBadge>
    ) : (
      <span className="text-slate-400">—</span>
    );

  const journalLink = (journalTxnId: number | null | undefined, journalEntryNumber: string | null | undefined) =>
    journalEntryNumber || journalTxnId ? (
      <RecordNumberLink
        number={journalEntryNumber || `JE-${journalTxnId}`}
        onClick={() => {
          if (journalTxnId) {
            openJournalRecord({
              recordId: journalTxnId,
              recordNumber: journalEntryNumber || undefined,
            });
            setCurrentView('accounts');
          }
        }}
      />
    ) : (
      '—'
    );

  return (
    <div className="flex flex-col gap-3" data-testid="advance-details-workspace">
      {/* ── Document header ─────────────────────────────────────────────── */}
      <div className="surface p-4">
        <div className="flex flex-wrap items-start gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to customer advances"
            className="btn btn-secondary shrink-0"
          >
            <ArrowLeft className="w-4 h-4" /> Customer Advances
          </button>
          {/* Basis + min-width keep the meta readable: with plain flex-1
              (basis 0%) the actions row claims its one-line width first and
              this block is crushed into a narrow wrapping column. */}
          <div className="min-w-0 flex-1 min-[600px]:min-w-[240px]">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[17px] font-semibold leading-tight whitespace-nowrap text-slate-900 dark:text-white">
                {adv.advanceNumber}
              </h1>
              <span
                className={`rounded-full px-2 py-0.5 text-2xs font-bold capitalize ${
                  ADVANCE_STATUS_PILL[adv.status] ||
                  'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {statusLabel(adv.status)}
              </span>
              {adv.sourceNumber && adv.sourceId ? (
                <button
                  type="button"
                  onClick={gotoSource}
                  className={`rounded-full px-2 py-0.5 text-2xs font-bold ${
                    adv.sourceType === 'sales_order'
                      ? 'bg-teal-50 text-teal-700 dark:bg-teal-900/20 dark:text-teal-300'
                      : 'bg-violet-50 text-violet-700 dark:bg-violet-900/20 dark:text-violet-300'
                  }`}
                >
                  {adv.sourceType === 'quote'
                    ? `Quote ${adv.sourceNumber}`
                    : adv.sourceType === 'sales_order'
                      ? `SO ${adv.sourceNumber}`
                      : adv.sourceNumber}
                </button>
              ) : (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-2xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  Unallocated
                </span>
              )}
            </div>
            <p className="mt-0.5 text-caption text-slate-600 dark:text-slate-400">
              Customer Advance Receipt ·{' '}
              <button
                type="button"
                onClick={gotoCustomer}
                className="font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
              >
                {adv.customerName}
              </button>{' '}
              · {adv.paymentDate} · {adv.paymentMethod}
              {adv.referenceNumber && (
                <>
                  {' '}
                  · Ref <span className="font-mono">{adv.referenceNumber}</span>
                </>
              )}
            </p>
            <p className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
              Created {formatDateTime(adv.createdAt)} by {adv.createdByUsername || '—'}
              {adv.updatedAt
                ? ` · Last modified ${String(adv.updatedAt).replace('T', ' ').slice(0, 16)}`
                : ''}
            </p>
          </div>

          <div className="flex min-w-0 flex-wrap items-center justify-start gap-2 min-[768px]:justify-end">
            <button type="button" onClick={onRefresh} disabled={loading} className="btn btn-secondary">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button type="button" onClick={() => onPrint(adv)} className="btn btn-secondary">
              <Printer className="w-4 h-4" /> Print
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadPdf()}
              disabled={downloading}
              className="btn btn-secondary"
            >
              <Download className="w-4 h-4" /> {downloading ? 'Downloading…' : 'Download'}
            </button>
            {adv.status !== 'reversed' && (
              <button type="button" onClick={() => onSend(adv)} className="btn btn-secondary">
                <Mail className="w-4 h-4" /> Send Receipt
              </button>
            )}
            {actionsSlot}
          </div>
        </div>
      </div>

      {loading && detail == null ? (
        <LoadingState label="Loading advance details…" rows={4} />
      ) : (
        <div className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-3">
          {/* ── Left column: buckets, allocations, journals, activity ───── */}
          <div className="flex flex-col gap-3 min-[900px]:col-span-2">
            <Panel
              title="Balance buckets"
              description={`${buckets.length} bucket${buckets.length === 1 ? '' : 's'} · where this advance is held across quotations, sales orders, or unallocated departmental ownership.`}
              icon={<Landmark className="h-4 w-4" />}
              actions={
                <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-600/30 bg-brand-50 px-2.5 py-1 font-mono text-2xs font-semibold text-brand-700 dark:border-brand-500/40 dark:bg-brand-500/10 dark:text-brand-300">
                  Available {formatCurrency(adv.availableBalance, ccy)}
                </span>
              }
              bodyClassName=""
            >
              {buckets.length === 0 ? (
                <div className="p-4">
                  <EmptyState title="No balance buckets" description="No per-document buckets recorded." />
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="flex flex-wrap items-center gap-2 text-2xs text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-600 dark:text-slate-300">
                        Receipt {adv.paymentDate}
                      </span>
                      <span>·</span>
                      <span>{adv.paymentMethod}</span>
                      <span>·</span>
                      <span>
                        {buckets.length} bucket{buckets.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <span className="font-mono text-body font-semibold tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(adv.amount, ccy)}
                    </span>
                  </div>

                  {isMobileView ? (
                    <div className="record-card-list">
                      {buckets.map((b) => (
                        <MobileRecordCard
                          key={`${b.docType}-${b.docId ?? 0}`}
                          title={bucketLabel(b)}
                          onClick={b.docId != null && b.docType !== 'unallocated' ? () => gotoBucket(b) : undefined}
                          badge={
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-2xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              {bucketTypeLabel(b.docType)}
                            </span>
                          }
                          amount={formatCurrency(b.available, ccy)}
                          amountLabel="Available"
                          fields={[
                            { label: 'Received', value: formatCurrency(b.received, ccy), mono: true },
                            { label: 'Xfer In', value: formatCurrency(b.transferredIn, ccy), mono: true },
                            { label: 'Xfer Out', value: formatCurrency(b.transferredOut, ccy), mono: true },
                            { label: 'Allocated', value: formatCurrency(b.allocated, ccy), mono: true },
                            { label: 'Pending Xfer', value: formatCurrency(b.pendingTransferOut, ccy), mono: true },
                          ]}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="data-table w-full">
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
                              <td>
                                <div className="py-0.5">
                                  {b.docId != null && b.docType !== 'unallocated' ? (
                                    <button
                                      type="button"
                                      onClick={() => gotoBucket(b)}
                                      className="font-mono font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                                    >
                                      {bucketLabel(b)}
                                    </button>
                                  ) : (
                                    <span className="font-medium text-slate-900 dark:text-white">
                                      {bucketLabel(b)}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1 text-2xs">
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                    {bucketTypeLabel(b.docType)}
                                  </span>
                                </div>
                              </td>
                              <td className="text-right font-mono tabular-nums">
                                {formatCurrency(b.received, ccy)}
                              </td>
                              <td className="text-right font-mono tabular-nums">
                                {formatCurrency(b.transferredIn, ccy)}
                              </td>
                              <td className="text-right font-mono tabular-nums">
                                {formatCurrency(b.transferredOut, ccy)}
                              </td>
                              <td className="text-right font-mono tabular-nums">
                                {formatCurrency(b.allocated, ccy)}
                              </td>
                              <td className="text-right font-mono tabular-nums">
                                {formatCurrency(b.pendingTransferOut, ccy)}
                              </td>
                              <td className="text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                                {formatCurrency(b.available, ccy)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {/* Exact-money balance breakdown — figures come from the
                  server-posted advance record, never recomputed. */}
              <div className="flex justify-end border-t border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="w-full max-w-[320px] space-y-1">
                  <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                    <span>Original advance</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(adv.amount, ccy)}
                    </span>
                  </div>
                  <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                    <span>Allocated to invoices</span>
                    <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(adv.allocatedAmount, ccy)}
                    </span>
                  </div>
                  <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                    <span>Refunded</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(adv.refundedAmount, ccy)}
                    </span>
                  </div>
                  {adv.reservedRefundAmount > 0 && (
                    <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                      <span>Reserved for refund</span>
                      <span className="font-mono font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                        {formatCurrency(adv.reservedRefundAmount, ccy)}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between border-t border-dashed border-slate-200 pt-1.5 dark:border-white/10">
                    <span className="text-2xs font-semibold text-brand-700 dark:text-brand-300">
                      Available balance
                    </span>
                    <span className="font-mono text-[17px] font-semibold tabular-nums text-brand-700 dark:text-white">
                      {formatCurrency(adv.availableBalance, ccy)}
                    </span>
                  </div>
                  <p className="text-right text-2xs text-slate-500 dark:text-slate-400">
                    of {formatCurrency(adv.amount, ccy)} received
                  </p>
                </div>
              </div>
            </Panel>

            <Panel
              title="Allocations & reversals"
              description="Append-only record of invoice settlements and allocation reversals drawn from this advance."
              icon={<ReceiptText className="h-4 w-4" />}
              bodyClassName=""
            >
              {allocations.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    title="No allocations recorded"
                    description="Allocate this advance to an open customer invoice when ready."
                  />
                </div>
              ) : isMobileView ? (
                <div className="record-card-list">
                  {allocations.map((al) => (
                    <MobileRecordCard
                      key={al.id}
                      title={
                        al.destinationType === 'printing_contract' && al.contractNumber
                          ? al.contractNumber
                          : al.invoiceNumber
                      }
                      badge={
                        <StatusBadge tone={al.entryType === 'reversal' ? 'warning' : 'success'}>
                          {statusLabel(al.entryType)}
                        </StatusBadge>
                      }
                      amount={formatCurrency(al.amount, ccy)}
                      fields={[
                        { label: 'Date', value: formatDateTime(al.createdAt) },
                        { label: 'Journal', value: journalLink(al.journalTxnId, al.journalEntryNumber), mono: true },
                        { label: 'By', value: al.createdByUsername || '—' },
                      ]}
                      details={
                        al.reason ? <div className="text-2xs text-slate-500 dark:text-slate-400">{al.reason}</div> : undefined
                      }
                      actions={allocationActions(al)}
                    />
                  ))}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table w-full">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Type</th>
                        <th>Destination</th>
                        <th>Journal</th>
                        <th className="text-right">Amount</th>
                        <th>By</th>
                        <th>Reason</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {allocations.map((al) => (
                        <tr key={al.id}>
                          <td className="whitespace-nowrap text-slate-600 dark:text-slate-300">
                            {formatDateTime(al.createdAt)}
                          </td>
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
                          <td className="font-mono">{journalLink(al.journalTxnId, al.journalEntryNumber)}</td>
                          <td className="text-right font-mono font-semibold tabular-nums">
                            {formatCurrency(al.amount, ccy)}
                          </td>
                          <td className="text-slate-600 dark:text-slate-300">{al.createdByUsername || '—'}</td>
                          <td className="text-slate-600 dark:text-slate-300">{al.reason || '—'}</td>
                          <td className="text-right">{allocationActions(al)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            <Panel
              title="Accounting entries"
              description="Balanced double-entry journal postings linked to this customer advance receipt, allocations, reversals, and refunds."
              icon={<BookOpen className="h-4 w-4" />}
              bodyClassName=""
            >
              {journalEntries.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    title="No posted journals found"
                    description="Double-entry journals linked to this advance will appear here."
                  />
                </div>
              ) : (
                <div className="space-y-4 p-4">
                  {journalEntries.map((je) => (
                    <div key={je.id} className="overflow-hidden rounded-lg border border-slate-200 dark:border-white/10">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-3 py-2 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                        <div className="flex flex-wrap items-center gap-2">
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
                          <span className="font-mono text-slate-500 dark:text-slate-400">{je.txnDate}</span>
                        </div>
                        <span className="max-w-md truncate text-slate-500 dark:text-slate-400">{je.description}</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="data-table w-full">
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
                                <td className="font-medium text-slate-900 dark:text-white">
                                  {line.accountCode ? `${line.accountCode} — ` : ''}
                                  {line.accountName}
                                </td>
                                <td className="text-slate-600 dark:text-slate-300">{line.description || '—'}</td>
                                <td className="text-right font-mono tabular-nums">
                                  {line.debit > 0 ? formatCurrency(line.debit, ccy) : '—'}
                                </td>
                                <td className="text-right font-mono tabular-nums">
                                  {line.credit > 0 ? formatCurrency(line.credit, ccy) : '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>

            {canViewAudit && (
              <Panel
                title="Activity"
                description="Audit history recorded for this advance receipt."
                icon={<History className="h-4 w-4" />}
                bodyClassName=""
              >
                {auditEvents.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      title="No audit events recorded"
                      description="Lifecycle events for this customer advance will appear here chronologically."
                    />
                  </div>
                ) : isMobileView ? (
                  <div className="record-card-list">
                    {auditEvents.map((ev) => (
                      <MobileRecordCard
                        key={ev.id}
                        title={statusLabel(ev.eventType)}
                        subtitle={formatDateTime(ev.createdAt)}
                        badge={
                          <StatusBadge
                            tone={
                              ev.eventType.includes('reversed') || ev.eventType.includes('rejected')
                                ? 'warning'
                                : ev.eventType.includes('approved') ||
                                    ev.eventType.includes('disbursed') ||
                                    ev.eventType.includes('posted') ||
                                    ev.eventType.includes('received')
                                  ? 'success'
                                  : 'info'
                            }
                          >
                            {statusLabel(ev.eventType)}
                          </StatusBadge>
                        }
                        amount={formatCurrency(ev.amount, ccy)}
                        fields={[
                          {
                            label: 'Prev Avail',
                            value:
                              ev.previousAvailableBalance !== null
                                ? formatCurrency(ev.previousAvailableBalance, ccy)
                                : '—',
                            mono: true,
                          },
                          {
                            label: 'Result Avail',
                            value:
                              ev.resultingAvailableBalance !== null
                                ? formatCurrency(ev.resultingAvailableBalance, ccy)
                                : '—',
                            mono: true,
                          },
                          { label: 'Document', value: ev.relatedDocNumber || '—', mono: true },
                          { label: 'Journal', value: journalLink(ev.journalTxnId, ev.journalEntryNumber), mono: true },
                          { label: 'User', value: ev.actorUsername || '—' },
                        ]}
                        details={
                          ev.reason ? (
                            <div className="text-2xs text-slate-500 dark:text-slate-400">{ev.reason}</div>
                          ) : undefined
                        }
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table w-full">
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
                            <td className="whitespace-nowrap text-slate-600 dark:text-slate-300">
                              {formatDateTime(ev.createdAt)}
                            </td>
                            <td>
                              <StatusBadge
                                tone={
                                  ev.eventType.includes('reversed') || ev.eventType.includes('rejected')
                                    ? 'warning'
                                    : ev.eventType.includes('approved') ||
                                        ev.eventType.includes('disbursed') ||
                                        ev.eventType.includes('posted') ||
                                        ev.eventType.includes('received')
                                      ? 'success'
                                      : 'info'
                                }
                              >
                                {statusLabel(ev.eventType)}
                              </StatusBadge>
                            </td>
                            <td className="text-right font-mono tabular-nums">{formatCurrency(ev.amount, ccy)}</td>
                            <td className="text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {ev.previousAvailableBalance !== null
                                ? formatCurrency(ev.previousAvailableBalance, ccy)
                                : '—'}
                            </td>
                            <td className="text-right font-mono font-medium tabular-nums">
                              {ev.resultingAvailableBalance !== null
                                ? formatCurrency(ev.resultingAvailableBalance, ccy)
                                : '—'}
                            </td>
                            <td className="font-mono">{ev.relatedDocNumber || '—'}</td>
                            <td className="font-mono">{journalLink(ev.journalTxnId, ev.journalEntryNumber)}</td>
                            <td className="text-slate-600 dark:text-slate-300">{ev.actorUsername || '—'}</td>
                            <td className="max-w-xs truncate text-slate-600 dark:text-slate-300" title={ev.reason || ''}>
                              {ev.reason || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            )}
          </div>

          {/* ── Right column: customer, receipt details, linked documents ─ */}
          <div className="flex flex-col gap-3">
            <Panel
              title="Customer"
              icon={<User className="h-4 w-4" />}
              actions={
                <button type="button" onClick={gotoCustomer} className="btn btn-secondary">
                  Open Customer Centre
                </button>
              }
            >
              <dl className="space-y-2 text-xs">
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Account</dt>
                  <dd>
                    <button
                      type="button"
                      onClick={gotoCustomer}
                      className="font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                    >
                      {adv.customerName}
                    </button>
                    {adv.parentSchoolName && (
                      <span className="ml-1.5 text-2xs text-slate-500 dark:text-slate-400">
                        under {adv.parentSchoolName}
                      </span>
                    )}
                  </dd>
                </div>
                <InfoRow label="Department / Role">
                  {adv.departmentCode || statusLabel(adv.customerAccountRole)}
                </InfoRow>
                {adv.parentSchoolName && (
                  <InfoRow label="Parent school">{adv.parentSchoolName}</InfoRow>
                )}
                <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                  <InfoRow label="Receipt date" mono>
                    {adv.paymentDate}
                  </InfoRow>
                  <InfoRow label="Currency">{ccy}</InfoRow>
                  <InfoRow label="Payment method">{adv.paymentMethod}</InfoRow>
                  <InfoRow label="Reference" mono>
                    {adv.referenceNumber || '—'}
                  </InfoRow>
                </div>
              </dl>
            </Panel>

            <Panel title="Receipt & accounting details" icon={<Building2 className="h-4 w-4" />}>
              <dl className="space-y-2 text-xs">
                <InfoRow label="Receiving branch">
                  {adv.receivingBranchName || 'Head Office / None'}
                </InfoRow>
                <InfoRow label="Deposit account">{adv.depositToAccountName}</InfoRow>
                <InfoRow label="Liability account">
                  {`${adv.liabilityAccountCode || '2320'} — ${adv.liabilityAccountName}`}
                </InfoRow>
                {adv.externalPaymentReference && (
                  <InfoRow label="External payment ref" mono>
                    {adv.externalPaymentReference}
                  </InfoRow>
                )}
                {adv.description && <InfoRow label="Description">{adv.description}</InfoRow>}
                {adv.memo && <InfoRow label="Memo / Notes">{adv.memo}</InfoRow>}
                {adv.supportingEvidenceNote && (
                  <InfoRow label="Evidence note">{adv.supportingEvidenceNote}</InfoRow>
                )}
                {evidenceUrl && (
                  <InfoRow label="Evidence link">
                    <a
                      href={evidenceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                    >
                      Open evidence <ExternalLink className="h-3 w-3" />
                    </a>
                  </InfoRow>
                )}
                <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                  <InfoRow label="Recorded by">{adv.createdByUsername || '—'}</InfoRow>
                  <InfoRow label="Created at">{formatDateTime(adv.createdAt)}</InfoRow>
                  <InfoRow label="Bank txn ID" mono>
                    {adv.bankTxnId ? `#${adv.bankTxnId}` : '—'}
                  </InfoRow>
                  <InfoRow label="Receipt journal" mono>
                    {journalLink(adv.journalTxnId, null)}
                  </InfoRow>
                </div>
                {(adv.reversedAt || adv.reversalReason) && (
                  <div className="space-y-2 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                    {adv.reversedAt && <InfoRow label="Reversed at">{formatDateTime(adv.reversedAt)}</InfoRow>}
                    {adv.reversedByUsername && (
                      <InfoRow label="Reversed by">{adv.reversedByUsername}</InfoRow>
                    )}
                    {adv.reversalReason && <InfoRow label="Reversal reason">{adv.reversalReason}</InfoRow>}
                  </div>
                )}
              </dl>
            </Panel>

            <Panel title="Linked documents" icon={<Link2 className="h-4 w-4" />}>
              <div className="space-y-2 text-xs">
                {adv.sourceNumber && adv.sourceId ? (
                  <button
                    type="button"
                    onClick={gotoSource}
                    className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left font-semibold text-teal-700 hover:bg-slate-50 dark:border-white/10 dark:text-teal-300 dark:hover:bg-white/[0.04]"
                  >
                    <span className="inline-flex items-center gap-2">
                      {adv.sourceType === 'sales_order' ? (
                        <ShoppingCart className="h-4 w-4" />
                      ) : (
                        <Receipt className="h-4 w-4" />
                      )}
                      {adv.sourceType === 'quote'
                        ? `Quote ${adv.sourceNumber}`
                        : adv.sourceType === 'sales_order'
                          ? `Sales Order ${adv.sourceNumber}`
                          : adv.sourceNumber}
                    </span>
                    <span className="text-2xs font-normal">Open →</span>
                  </button>
                ) : (
                  <div className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                    Unallocated (departmental) — no source document linked.
                  </div>
                )}

                <dl className="space-y-2 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                  <InfoRow label="Primary source type">{statusLabel(adv.sourceType)}</InfoRow>
                  <InfoRow label="Related quotation">
                    {adv.relatedQuoteId != null && adv.relatedQuoteNumber ? (
                      <button
                        type="button"
                        onClick={() => gotoQuote(adv.relatedQuoteId, adv.relatedQuoteNumber)}
                        className="font-mono font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                      >
                        {adv.relatedQuoteNumber}
                      </button>
                    ) : adv.relatedQuoteNumber ? (
                      <span className="font-mono">{adv.relatedQuoteNumber}</span>
                    ) : (
                      '—'
                    )}
                  </InfoRow>
                  <InfoRow label="Related sales order">
                    {adv.relatedSalesOrderId != null && adv.relatedSalesOrderNumber ? (
                      <button
                        type="button"
                        onClick={() => gotoSalesOrder(adv.relatedSalesOrderId)}
                        className="font-mono font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                      >
                        {adv.relatedSalesOrderNumber}
                      </button>
                    ) : adv.relatedSalesOrderNumber ? (
                      <span className="font-mono">{adv.relatedSalesOrderNumber}</span>
                    ) : (
                      '—'
                    )}
                  </InfoRow>
                  <InfoRow label="Related printing contract">
                    {adv.relatedContractNumber ? (
                      adv.relatedContractId != null ? (
                        <button
                          type="button"
                          onClick={() => gotoContract(adv.relatedContractId, adv.relatedContractNumber)}
                          className="font-mono font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                        >
                          {adv.relatedContractNumber}
                        </button>
                      ) : (
                        <span className="font-mono">{adv.relatedContractNumber}</span>
                      )
                    ) : (
                      '—'
                    )}
                  </InfoRow>
                  <InfoRow label="Related production job">
                    {adv.relatedPrintingJobNumber ? (
                      <span className="font-mono">{adv.relatedPrintingJobNumber}</span>
                    ) : (
                      '—'
                    )}
                  </InfoRow>
                  <InfoRow label="Related invoice">
                    {adv.relatedInvoiceId != null && adv.relatedInvoiceNumber ? (
                      <button
                        type="button"
                        onClick={() => gotoInvoice(adv.relatedInvoiceId, adv.relatedInvoiceNumber)}
                        className="font-mono font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                      >
                        {adv.relatedInvoiceNumber}
                      </button>
                    ) : adv.relatedInvoiceNumber ? (
                      <span className="font-mono">{adv.relatedInvoiceNumber}</span>
                    ) : (
                      '—'
                    )}
                  </InfoRow>
                </dl>
              </div>
            </Panel>

            <Panel
              title="Transfers & refunds"
              icon={<ArrowLeftRight className="h-4 w-4" />}
              description={`${transfers.length} transfer${transfers.length === 1 ? '' : 's'} · ${refunds.length} refund${refunds.length === 1 ? '' : 's'}`}
            >
              {transfers.length === 0 && refunds.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No transfers or refunds recorded for this receipt yet.
                </p>
              ) : (
                <div className="space-y-2 text-xs">
                  {transfers.map((t) => (
                    <div
                      key={`tr-${t.id}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 dark:border-white/10"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {t.transferNumber}
                        </span>
                        <span className="text-slate-600 dark:text-slate-300"> → {t.destDocNumber}</span>
                        <div className="text-2xs text-slate-500 dark:text-slate-400">
                          {t.requestedAt ? String(t.requestedAt).slice(0, 10) : ''}
                          {t.sourceDocNumber ? ` · from ${t.sourceDocNumber}` : ''}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {formatCurrency(t.amount, ccy)}
                        </span>
                        <StatusBadge tone={statusTone(t.status)}>{statusLabel(t.status)}</StatusBadge>
                      </div>
                    </div>
                  ))}
                  {refunds.map((r) => (
                    <div
                      key={`rf-${r.id}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 dark:border-white/10"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {r.refundNumber}
                        </span>
                        <div className="text-2xs text-slate-500 dark:text-slate-400">
                          {r.paymentMethod || 'Pending'}
                          {r.disbursementDate ? ` · ${String(r.disbursementDate).slice(0, 10)}` : ''}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {formatCurrency(r.amount, ccy)}
                        </span>
                        <StatusBadge tone={statusTone(r.status)}>{statusLabel(r.status)}</StatusBadge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>

            <Panel title="Supporting evidence" icon={<Paperclip className="h-4 w-4" />}>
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
                      <div
                        key={att.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-white/10"
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold text-slate-900 dark:text-white">{att.label}</div>
                          {att.note && (
                            <div className="text-slate-600 dark:text-slate-300">{att.note}</div>
                          )}
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {formatDateTime(att.createdAt)}
                          </div>
                        </div>
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-secondary btn-sm"
                          >
                            Open evidence <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    );
                  })}
                  {attachments.length === 0 && evidenceUrl && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
                      <div className="space-y-0.5">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          Receipt evidence
                        </div>
                        {adv.supportingEvidenceNote && (
                          <div className="text-slate-600 dark:text-slate-300">
                            {adv.supportingEvidenceNote}
                          </div>
                        )}
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {formatDateTime(adv.createdAt)}
                        </div>
                      </div>
                      <a
                        href={evidenceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary btn-sm"
                      >
                        Open evidence <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  )}
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
};
