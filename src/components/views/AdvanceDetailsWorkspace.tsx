import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  Download,
  ExternalLink,
  History,
  Landmark,
  Mail,
  Printer,
  RefreshCw,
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
import type { AdvanceDetailResponse, AdvanceRecord } from '../../services/customerAdvancesApi';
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
  actionsSlot?: React.ReactNode;
}

type AdvanceTabId = 'overview' | 'allocations' | 'transfers_refunds' | 'activity';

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
  const ccy = adv?.currencyCode || 'MWK';

  const tabs = useMemo<TabOption<AdvanceTabId>[]>(
    () => [
      { id: 'overview', label: 'Overview & Buckets', badge: buckets.length },
      { id: 'allocations', label: 'Allocations & Reversals', badge: allocations.length },
      { id: 'transfers_refunds', label: 'Transfers & Refunds', badge: transfers.length + refunds.length },
      { id: 'activity', label: 'Accounting & Audit' },
    ],
    [buckets.length, allocations.length, transfers.length, refunds.length]
  );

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
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>
          )}

          {activeTab === 'transfers_refunds' && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Panel title={`Transfers (${transfers.length})`} icon={<ArrowLeftRight className="h-4 w-4" />}>
                {transfers.length === 0 ? (
                  <p className="text-xs text-text-muted">No transfers recorded for this advance.</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {transfers.map((t) => (
                      <div key={t.id} className="rounded-lg border border-border p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold">{t.transferNumber}</span>
                          <StatusBadge tone={statusTone(t.status)}>{statusLabel(t.status)}</StatusBadge>
                        </div>
                        <div className="mt-1">
                          {t.sourceDocNumber || statusLabel(t.sourceDocType)} → {t.destDocNumber} (
                          <span className="font-mono font-semibold">{formatCurrency(t.amount, ccy)}</span>)
                        </div>
                        <div className="mt-0.5 text-text-muted">
                          Requested: {t.requestedByUsername || '—'} · Approved: {t.approvedByUsername || '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>

              <Panel title={`Refunds (${refunds.length})`} icon={<Undo2 className="h-4 w-4" />}>
                {refunds.length === 0 ? (
                  <p className="text-xs text-text-muted">No refunds recorded for this advance.</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {refunds.map((r) => (
                      <div key={r.id} className="rounded-lg border border-border p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold">{r.refundNumber}</span>
                          <StatusBadge tone={statusTone(r.status)}>{statusLabel(r.status)}</StatusBadge>
                        </div>
                        <div className="mt-1">
                          <span className="font-mono font-semibold">{formatCurrency(r.amount, ccy)}</span> ·{' '}
                          {r.paymentMethod || 'Pending method'}
                        </div>
                        <div className="mt-0.5 text-text-muted">
                          Requested: {r.requestedByUsername || '—'} · Approved: {r.approvedByUsername || '—'} · Paid:{' '}
                          {r.disbursedByUsername || '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
            </div>
          )}

          {activeTab === 'activity' && (
            <Panel
              title="Accounting & Audit Trail"
              description="Immutable customer advance subledger (GL 2320)."
              icon={<History className="h-4 w-4" />}
            >
              <div className="space-y-2 text-xs">
                <SummaryRow label="Journal Txn ID" value={adv.journalTxnId ? `#${adv.journalTxnId}` : '—'} />
                <SummaryRow label="Bank Txn ID" value={adv.bankTxnId ? `#${adv.bankTxnId}` : '—'} />
                <SummaryRow label="Created By" value={adv.createdByUsername || '—'} />
                <SummaryRow label="Created At" value={formatDateTime(adv.createdAt)} />
                {adv.reversedAt && (
                  <>
                    <SummaryRow label="Reversed At" value={formatDateTime(adv.reversedAt)} />
                    <SummaryRow label="Reversed By" value={adv.reversedByUsername || '—'} />
                    <SummaryRow label="Reversal Reason" value={adv.reversalReason || '—'} />
                    <SummaryRow
                      label="Reversal Journal Txn"
                      value={adv.reversalJournalTxnId ? `#${adv.reversalJournalTxnId}` : '—'}
                    />
                  </>
                )}
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  );
};
