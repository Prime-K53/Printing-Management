import React, { useCallback, useMemo, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileMinus,
  FileText,
  History,
  Layers,
  Loader2,
  Mail,
  MapPin,
  PackageCheck,
  Phone,
  Printer,
  Receipt,
  Search,
  Send,
  ShieldAlert,
  Truck,
  Wallet,
} from 'lucide-react';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import {
  navigateByRecordReference,
  openAdvanceRecord,
  openCustomerRecord,
  openInvoiceRecord,
  openJournalRecord,
  openQuoteRecord,
  openSalesOrderRecord,
} from '../../services/recordNavigation';
import { customerAdvancesApi } from '../../services/customerAdvancesApi';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { documentsApi } from '../../services/documentsApi';
import { requestJson } from '../../services/http';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { downloadPrimeDocumentLazy } from '../../pdf/lazyDownload';
import { getStoredCompanyConfig } from '../../pdf/templateSettings';
import {
  TransactionAuditTimeline,
  useTransactionAudit,
  type TransactionRef,
} from '../../transaction-interaction';
import { formatCurrency } from '../../utils/currency';
import {
  Button,
  EmptyState,
  InlineAlert,
  MobileRecordCard,
  StatusBadge,
  Tabs,
  type TabOption,
  type Tone,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

export interface InvoiceWorkspaceProps {
  workspace: any;
  onBack: () => void;
  /** Refresh workspace data after applying an advance or mutating settlements. */
  onRefresh?: () => void;
  /** Contextual More actions menu provided by InvoicesView. */
  actionsSlot?: React.ReactNode;
  /** Open the existing credit memo creation workflow for this invoice. */
  onCreateCreditNote?: () => void;
}

type WorkspaceTab = 'lines' | 'settlements' | 'delivery' | 'production' | 'notes';

function toNum(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function shortDate(v: any): string {
  return v ? String(v).slice(0, 10) : '—';
}

function initialsFor(name: string): string {
  const parts = String(name || 'C').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'CU';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function docStatusTone(status: string): Tone {
  const s = String(status || '').toLowerCase();
  if (s === 'paid') return 'success';
  if (s === 'voided' || s === 'cancelled') return 'neutral';
  if (s === 'partial') return 'warning';
  if (s === 'overdue' || s === 'disputed') return 'danger';
  return 'info';
}

function paymentStatusBadge(
  paymentStatus: string,
  isOverdue: boolean,
  daysOverdue: number,
  isSalesReceipt: boolean
): { label: string; tone: Tone } {
  const s = String(paymentStatus || '').toLowerCase();
  if (s === 'voided') return { label: 'Voided', tone: 'neutral' };
  if (s === 'paid') return { label: 'Paid', tone: 'success' };
  if (isOverdue && !isSalesReceipt) {
    return {
      label: daysOverdue > 0 ? `Overdue · ${daysOverdue}d` : 'Overdue',
      tone: 'danger',
    };
  }
  if (s === 'partial') return { label: 'Partial', tone: 'warning' };
  return { label: isSalesReceipt ? 'Receipt' : 'Unpaid', tone: 'warning' };
}

function jobStatusTone(status: string): Tone {
  const s = String(status || '').toLowerCase();
  if (['delivered', 'invoiced', 'completed', 'approved', 'passed', 'posted'].includes(s)) return 'success';
  if (['voided', 'cancelled', 'failed', 'rejected'].includes(s)) return 'danger';
  if (['printing', 'in_progress', 'dispatched', 'qc_pending', 'pending'].includes(s)) return 'warning';
  return 'info';
}

export const InvoiceDetailsWorkspace: React.FC<InvoiceWorkspaceProps> = ({
  workspace,
  onBack,
  onRefresh,
  actionsSlot,
  onCreateCreditNote,
}) => {
  const { companyProfile, openDocumentPreview, setCurrentView, setIsReceivePaymentOpen, triggerShortcutNotice } = useAccounting();
  const { hasPermission } = useAuth();
  const canAllocateAdvance = hasPermission('customer_advances:allocate');
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const [sendOpen, setSendOpen] = useState(false);
  const w = workspace || {};
  const inv = w.invoice || {};
  const totals = w.totals || {};
  const origin = w.origin || {};
  const originQuotes: any[] = Array.isArray(origin.quotes) ? origin.quotes : [];
  const originSalesOrders: any[] = Array.isArray(origin.salesOrders) ? origin.salesOrders : [];
  const customer = w.customer || {};
  const lines = Array.isArray(w.lines) ? w.lines : [];
  const payments = Array.isArray(w.payments) ? w.payments : [];
  const credits = Array.isArray(w.credits) ? w.credits : [];
  const deposits = Array.isArray(w.deposits) ? w.deposits : [];
  const allocatedAdvances: any[] = Array.isArray(w.allocatedAdvances) ? w.allocatedAdvances : [];
  const linkedAdvances: any[] = Array.isArray(w.linkedAdvances) ? w.linkedAdvances : [];
  const deliveryNotes = Array.isArray(w.deliveryNotes) ? w.deliveryNotes : [];
  const production = Array.isArray(w.production) ? w.production : [];
  const perms = w.permissions || {};

  const currency = inv.currencyCode || companyProfile.currency || 'MWK';
  const fmt = (v: any) => formatCurrency(toNum(v), currency);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('lines');
  const [lineQuery, setLineQuery] = useState('');
  const [previewBusy, setPreviewBusy] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [applyingAdvanceId, setApplyingAdvanceId] = useState<number | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applyAmounts, setApplyAmounts] = useState<Record<number, string>>({});

  const customerDisplayName =
    inv.customerName || customer.companyName || customer.contactName || customer.name || 'Customer';
  const parentSchoolDisplayName = customer.schoolParentName || null;
  const branchDepartmentName =
    inv.branchName ||
    (parentSchoolDisplayName &&
    parentSchoolDisplayName.toLowerCase() !== customerDisplayName.toLowerCase()
      ? customerDisplayName
      : customer.accountRole === 'department' || customer.accountRole === 'legacy_sub'
        ? customerDisplayName
        : null);
  const billToDisplayName = parentSchoolDisplayName || customerDisplayName;
  const billToRegisteredAddress =
    parentSchoolDisplayName && customer.parentBillingAddress
      ? customer.parentBillingAddress
      : customer.billingAddress;
  const branchAccountCode =
    inv.branchCode ||
    customer.departmentCode ||
    (branchDepartmentName ? customer.customerCode : null) ||
    null;
  const hasBranchOrDepartment = Boolean(branchDepartmentName);

  const totalAmount = toNum(totals.total ?? inv.total);
  const subtotalAmount = toNum(totals.subtotal ?? inv.subtotal);
  const discountsAmount = toNum(totals.discounts ?? inv.discountAmount);
  const discountType = totals.discountType ?? inv.discountType ?? null;
  const discountValue = totals.discountValue ?? inv.discountValue ?? null;
  const additionalChargesAmount = toNum(totals.additionalCharges ?? inv.otherCharges);
  const taxAmount = toNum(totals.tax ?? inv.taxAmount);
  const postedPayments = toNum(totals.postedPayments);
  const allocatedDeposits = toNum(totals.allocatedDeposits);
  const allocatedWallet = toNum(totals.allocatedWalletCredits);
  const allocatedAdvancesTotal = toNum(totals.allocatedAdvances);
  const availableLinkedAdvancesTotal = toNum(totals.availableLinkedAdvances);
  const creditNotesTotal = toNum(totals.creditNotes);
  const adjustmentsTotal = toNum(totals.adjustments);
  const outstandingBalance = toNum(totals.outstandingBalance ?? inv.balanceDue);
  const nonCashOffsets =
    allocatedDeposits + allocatedWallet + allocatedAdvancesTotal + creditNotesTotal + adjustmentsTotal;
  const totalSettled = postedPayments + nonCashOffsets;

  const progressDenom = Math.max(totalAmount, totalSettled + outstandingBalance, 0.01);
  const paidPct = totalAmount > 0 ? Math.min(100, (postedPayments / progressDenom) * 100) : 0;
  const offsetPct = totalAmount > 0 ? Math.min(100 - paidPct, (nonCashOffsets / progressDenom) * 100) : 0;
  const duePct = Math.max(0, 100 - paidPct - offsetPct);

  const paymentBadge = paymentStatusBadge(
    inv.paymentStatus,
    Boolean(inv.isOverdue),
    Number(inv.daysOverdue || 0),
    Boolean(inv.isSalesReceipt)
  );

  const filteredLines = useMemo(() => {
    const q = lineQuery.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter(
      (l: any) =>
        String(l.description || '').toLowerCase().includes(q) ||
        String(l.variantName || '').toLowerCase().includes(q)
    );
  }, [lines, lineQuery]);

  const settlementCount =
    payments.length + credits.length + deposits.length + allocatedAdvances.length + linkedAdvances.length;

  const resolveAdvanceId = (adv: any): number => {
    const raw = adv?.advanceId ?? adv?.id;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : 0;
  };

  const handlePrintAdvanceReceipt = async (advanceId: number) => {
    const validId = Number(advanceId);
    if (!Number.isInteger(validId) || validId <= 0) {
      setPreviewError('Invalid customer advance ID for receipt preview.');
      return;
    }
    setPreviewBusy(`advance-${validId}`);
    setPreviewError(null);
    try {
      const raw = await documentsApi.getDocumentPreview('advance_payment_receipt', validId);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch (err: any) {
      setPreviewError(err?.message || 'Unable to load advance receipt preview');
    } finally {
      setPreviewBusy(null);
    }
  };

  const handleApplyAdvance = async (adv: any) => {
    if (!inv.id || !canAllocateAdvance) return;
    const advanceId = resolveAdvanceId(adv);
    if (advanceId <= 0) {
      setApplyError('Unable to apply advance: missing valid advance ID. Refresh the invoice and try again.');
      return;
    }
    const avail = toNum(adv.availableBalance);
    const defaultCap = Math.min(avail, outstandingBalance);
    const rawVal = applyAmounts[advanceId] ?? (defaultCap > 0 ? defaultCap.toFixed(2) : '');
    const amt = Number(rawVal);
    if (!Number.isFinite(amt) || amt <= 0) {
      setApplyError('Enter a valid positive amount to apply.');
      return;
    }
    if (amt > avail + 0.0001) {
      setApplyError(`Amount cannot exceed available balance (${fmt(avail)}).`);
      return;
    }
    if (amt > outstandingBalance + 0.0001) {
      setApplyError(`Amount cannot exceed invoice balance due (${fmt(outstandingBalance)}).`);
      return;
    }
    setApplyingAdvanceId(advanceId);
    setApplyError(null);
    try {
      await customerAdvancesApi.allocate(advanceId, {
        allocations: [
          {
            invoiceId: Number(inv.id),
            amount: amt.toFixed(2),
            sourceDocType: adv.sourceType,
            sourceDocId: adv.sourceId ?? null,
          },
        ],
        reason: `Applied from invoice ${inv.invoiceNumber || inv.id}`,
      });
      triggerShortcutNotice(`Applied ${fmt(amt)} from advance ${adv.advanceNumber}`);
      onRefresh?.();
    } catch (err: any) {
      setApplyError(err?.message || 'Failed to apply customer advance');
    } finally {
      setApplyingAdvanceId(null);
    }
  };

  const tabOptions: Array<TabOption<WorkspaceTab>> = useMemo(() => {
    const tabs: Array<TabOption<WorkspaceTab>> = [
      { id: 'lines', label: 'Line Items', icon: <FileText className="h-3.5 w-3.5" />, badge: lines.length },
      {
        id: 'settlements',
        label: 'Payments & Credits',
        icon: <CreditCard className="h-3.5 w-3.5" />,
        badge: settlementCount,
      },
    ];
    if (perms.canReadDelivery) {
      tabs.push({
        id: 'delivery',
        label: 'Delivery Notes',
        icon: <Truck className="h-3.5 w-3.5" />,
        badge: deliveryNotes.length,
      });
    }
    if (perms.canReadProduction) {
      tabs.push({
        id: 'production',
        label: 'Production Jobs',
        icon: <Layers className="h-3.5 w-3.5" />,
        badge: production.length,
      });
    }
    tabs.push({
      id: 'notes',
      label: 'Notes & Activity',
      icon: <Clock className="h-3.5 w-3.5" />,
    });
    return tabs;
  }, [lines.length, settlementCount, perms.canReadDelivery, perms.canReadProduction, deliveryNotes.length, production.length]);

  const handlePrint = async () => {
    if (!inv.id) return;
    setPreviewBusy('invoice');
    setPreviewError(null);
    try {
      const kind = inv.isSalesReceipt ? 'sales_receipt' : 'invoice';
      const raw = await documentsApi.getDocumentPreview(kind, inv.id);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch (err: any) {
      setPreviewError(err?.message || 'Unable to load invoice PDF preview');
    } finally {
      setPreviewBusy(null);
    }
  };

  const handleDownloadPdf = async () => {
    if (!inv.id) return;
    setPreviewBusy('download');
    setPreviewError(null);
    try {
      const kind = inv.isSalesReceipt ? 'sales_receipt' : 'invoice';
      const raw = await documentsApi.getDocumentPreview(kind, inv.id);
      const model = mapApiPreviewToModel(raw, currency);
      const mapped = mapPreviewModelToPrimeDoc(model);
      if (!mapped?.type) {
        throw new Error('Unable to prepare invoice PDF');
      }
      const config = {
        ...(getStoredCompanyConfig() || {}),
        companyName: companyProfile.name,
        address: companyProfile.address,
        phone: companyProfile.phone,
        email: companyProfile.email,
      };
      const fileName = `${inv.isSalesReceipt ? 'receipt' : 'invoice'}-${inv.invoiceNumber || inv.id}.pdf`;
      await downloadPrimeDocumentLazy(mapped.type as any, mapped.data, config, fileName);
      triggerShortcutNotice?.(`Downloaded ${fileName}`);
    } catch (err: any) {
      setPreviewError(err?.message || 'Unable to download invoice PDF');
    } finally {
      setPreviewBusy(null);
    }
  };

  const handleOpenDeliveryNote = (dn: any) => {
    navigateByRecordReference({
      number: dn.deliveryNumber,
      recordId: dn.id,
      recordType: 'delivery_note',
      setCurrentView,
    });
  };

  const handleOpenReceipt = async (paymentId: number) => {
    setPreviewBusy(`receipt-${paymentId}`);
    setPreviewError(null);
    try {
      const raw = await documentsApi.getDocumentPreview('payment_receipt', paymentId);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch (err: any) {
      setPreviewError(err?.message || 'Unable to load payment receipt preview');
    } finally {
      setPreviewBusy(null);
    }
  };

  const handleGoToCustomer = () => {
    if (!inv.customerId) return;
    openCustomerRecord(inv.customerId);
    setCurrentView('customers');
  };

  const auditRef = useMemo<TransactionRef>(
    () => ({
      id: inv.id,
      number: inv.invoiceNumber,
      moduleKey: 'invoices',
      entityType: inv.isSalesReceipt ? 'sales_receipt' : 'invoice',
      status: inv.status,
    }),
    [inv.id, inv.invoiceNumber, inv.isSalesReceipt, inv.status]
  );

  const auditLoader = useCallback(async (ref: TransactionRef) => {
    const data = await requestJson<any>(`/api/audit/logs?limit=200`);
    const rows = (data.logs || []).filter(
      (l: any) =>
        (l.tableName === 'invoices' && String(l.recordId) === String(ref.id)) ||
        (l.newValues && String(l.newValues.invoiceId ?? l.newValues.invoice_id ?? '') === String(ref.id))
    );
    return rows.map((l: any) => ({
      id: l.id,
      occurredAt: l.occurredAt,
      actorUsername: l.actorUsername,
      action: String(l.action || 'Event').replace(/[._]/g, ' '),
      tableName: l.tableName,
      recordId: l.recordId,
      source: l.source,
      newValues: l.newValues,
    }));
  }, []);

  const audit = useTransactionAudit(perms.canReadAudit && inv.id ? auditLoader : undefined, auditRef);
  const auditNotice = perms.canReadAudit
    ? audit.notice
    : 'Viewing the activity timeline requires permission to read audit logs.';

  return (
    <div className="space-y-5">
      {/* Top Bar: Back + Breadcrumb + Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-2xs text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-brand-700 transition-colors hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-500/15"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Invoices
            </button>
            <span aria-hidden="true">/</span>
            <span>Sales</span>
            <span aria-hidden="true">/</span>
            <span>Invoices</span>
            <span aria-hidden="true">/</span>
            <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
              {inv.invoiceNumber || `#${inv.id || '—'}`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              {inv.isSalesReceipt ? 'Sales Receipt' : 'Invoice'} {inv.invoiceNumber}
            </h1>
            <StatusBadge tone={docStatusTone(inv.status)} showIcon>
              {inv.status || 'open'}
            </StatusBadge>
            <StatusBadge tone={paymentBadge.tone} showIcon>
              {paymentBadge.label}
            </StatusBadge>
            {inv.creditStatus === 'credited' && (
              <StatusBadge tone="info">Credited</StatusBadge>
            )}
            {inv.poNumber && (
              <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-2xs font-medium text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 inline-flex items-center gap-1">
                <span>PO #</span>
                <RecordNumberLink
                  number={inv.poNumber}
                  onClick={() =>
                    navigateByRecordReference({
                      number: inv.poNumber,
                      recordType: 'purchase_order',
                      setCurrentView,
                    })
                  }
                />
              </span>
            )}
          </div>
          <p className="text-2xs text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={handleGoToCustomer}
              className="font-semibold text-brand-700 hover:underline dark:text-brand-300"
            >
              {billToDisplayName}
            </button>
            {branchDepartmentName ? ` · ${branchDepartmentName}` : ''}
            {branchAccountCode ? ` (${branchAccountCode})` : ''}
            {` · Created by ${inv.createdByUsername || inv.createdBy || 'System'}`}
            {inv.updatedAt ? ` · Updated ${shortDate(inv.updatedAt)}` : ''}
            {originQuotes.length > 0 && (
              <>
                {' · Quote: '}
                {originQuotes.map((q: any, idx: number) => (
                  <React.Fragment key={q.id}>
                    {idx > 0 && ', '}
                    <RecordNumberLink
                      number={q.number}
                      onClick={() => {
                        openQuoteRecord({ recordId: q.id, recordNumber: q.number });
                        setCurrentView('quotes');
                      }}
                    />
                  </React.Fragment>
                ))}
              </>
            )}
            {originSalesOrders.length > 0 && (
              <>
                {' · SO: '}
                {originSalesOrders.map((s: any, idx: number) => (
                  <React.Fragment key={s.id}>
                    {idx > 0 && ', '}
                    <RecordNumberLink
                      number={s.number}
                      onClick={() => {
                        openSalesOrderRecord({ recordId: s.id, recordNumber: s.number });
                        setCurrentView('sales-orders');
                      }}
                    />
                  </React.Fragment>
                ))}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!inv.isSalesReceipt && outstandingBalance > 0 && inv.status !== 'voided' && (
            <Button
              variant="emerald"
              size="sm"
              onClick={() => setIsReceivePaymentOpen(true)}
              icon={<CreditCard className="h-3.5 w-3.5" />}
            >
              Receive Payment
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={() => setSendOpen(true)}
            icon={<Send className="h-3.5 w-3.5" />}
          >
            Send
          </Button>
          {onCreateCreditNote && !inv.isSalesReceipt && inv.status !== 'voided' && inv.status !== 'draft' && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onCreateCreditNote}
              icon={<FileMinus className="h-3.5 w-3.5" />}
            >
              Credit Note
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={handlePrint}
            loading={previewBusy === 'invoice'}
            loadingLabel="Loading…"
            icon={<Printer className="h-3.5 w-3.5" />}
          >
            Print
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleDownloadPdf()}
            loading={previewBusy === 'download'}
            loadingLabel="Downloading…"
            icon={<Download className="h-3.5 w-3.5" />}
          >
            Download
          </Button>
          {actionsSlot}
        </div>
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: inv.isSalesReceipt ? 'Sales Receipt' : 'Invoice',
          documentNumber: inv.invoiceNumber || `#${inv.id || ''}`,
          documentKind: inv.isSalesReceipt ? 'sales_receipt' : 'invoice',
          documentId: inv.id,
          customerId: customer.id || inv.customerId,
          sourceModule: 'invoice_details_workspace',
          recipientName: customer.companyName || customer.name || inv.customerName || undefined,
          recipientEmail: customer.email || inv.customerEmail || '',
          recipientPhone: customer.phone || inv.customerPhone || '',
          amountLabel: fmt(totalAmount),
          statusLabel: paymentBadge.label,
          dateLabel: shortDate(inv.invoiceDate || inv.issueDate),
          summaryText:
            outstandingBalance > 0 && !inv.isSalesReceipt
              ? `Balance due: ${fmt(outstandingBalance)} (Due ${shortDate(inv.dueDate)})`
              : `Total settled: ${fmt(totalSettled)}`,
        }}
      />

      {/* Contextual Alerts */}
      {previewError && (
        <InlineAlert tone="error" onDismiss={() => setPreviewError(null)}>
          {previewError}
        </InlineAlert>
      )}

      {inv.disputedAt && (
        <InlineAlert tone="warning">
          <span className="font-semibold">Invoice Disputed ({shortDate(inv.disputedAt)}):</span>{' '}
          {inv.disputeReason || 'Marked under customer dispute review.'}
        </InlineAlert>
      )}

      {inv.isOverdue && !inv.disputedAt && outstandingBalance > 0 && (
        <InlineAlert tone="error">
          <span className="font-semibold">Payment Overdue ({inv.daysOverdue} days):</span>{' '}
          Due on <span className="font-mono">{shortDate(inv.dueDate)}</span> with{' '}
          <span className="font-mono font-bold tabular-nums">{fmt(outstandingBalance)}</span> remaining.
        </InlineAlert>
      )}

      {applyError && (
        <InlineAlert tone="error" onDismiss={() => setApplyError(null)}>
          {applyError}
        </InlineAlert>
      )}

      {(linkedAdvances.length > 0 || allocatedAdvances.length > 0) && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-100"
          role="region"
          aria-label="Customer advance payments summary"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-600/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300">
              <Wallet className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-0.5">
              <div className="font-semibold text-emerald-900 dark:text-emerald-100">
                {allocatedAdvances.length > 0 && linkedAdvances.length > 0
                  ? 'Customer Advances Applied & Available'
                  : linkedAdvances.length > 0
                    ? `${linkedAdvances.length} Unallocated Advance Payment${linkedAdvances.length === 1 ? '' : 's'} Found on Quote / Sales Order`
                    : `${allocatedAdvances.length} Customer Advance${allocatedAdvances.length === 1 ? '' : 's'} Applied to This Invoice`}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-emerald-800 dark:text-emerald-200/90">
                {allocatedAdvancesTotal > 0 && (
                  <span>
                    Applied: <strong className="font-mono tabular-nums">{fmt(allocatedAdvancesTotal)}</strong>
                  </span>
                )}
                {availableLinkedAdvancesTotal > 0 && (
                  <span>
                    Available from Origin: <strong className="font-mono tabular-nums">{fmt(availableLinkedAdvancesTotal)}</strong>
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canAllocateAdvance &&
              linkedAdvances.length === 1 &&
              outstandingBalance > 0 &&
              inv.status !== 'voided' && (
                <Button
                  size="sm"
                  variant="emerald"
                  loading={applyingAdvanceId === resolveAdvanceId(linkedAdvances[0])}
                  loadingLabel="Applying…"
                  onClick={() => void handleApplyAdvance(linkedAdvances[0])}
                >
                  Apply {fmt(Math.min(toNum(linkedAdvances[0].availableBalance), outstandingBalance))}
                </Button>
              )}
            <Button size="sm" variant="secondary" onClick={() => setActiveTab('settlements')}>
              View in Payments &amp; Credits
            </Button>
          </div>
        </div>
      )}

      {/* Two-Column Workspace */}
      <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-12">
        {/* LEFT COLUMN: Metadata + Customer Account + Settlement Breakdown */}
        <div className="space-y-4 min-[900px]:col-span-4">
          {/* Card 1: Invoice Information */}
          <section className="surface p-5">
            <div className="flex items-center justify-between gap-2 pb-3.5 border-b border-slate-100 dark:border-white/[0.06]">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
                  <FileText className="h-3.5 w-3.5" />
                </span>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Invoice Details</h2>
              </div>
              {inv.journalTxnId && (
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-2xs font-semibold text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                  JE #{inv.journalTxnId}
                </span>
              )}
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Invoice Date</dt>
                <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-white">
                  {shortDate(inv.invoiceDate)}
                </dd>
              </div>
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Due Date</dt>
                <dd
                  className={`mt-0.5 font-mono font-semibold ${
                    inv.isOverdue ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'
                  }`}
                >
                  {shortDate(inv.dueDate)}
                </dd>
              </div>
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Payment Terms</dt>
                <dd className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200">
                  {inv.terms || customer.terms || 'Net 30'}
                </dd>
              </div>
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Currency</dt>
                <dd className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200">
                  {currency}
                  {toNum(inv.exchangeRate) && toNum(inv.exchangeRate) !== 1
                    ? ` @ ${toNum(inv.exchangeRate).toFixed(4)}`
                    : ''}
                </dd>
              </div>
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Created By</dt>
                <dd className="mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200">
                  {inv.createdByUsername || inv.createdBy || 'System'}
                </dd>
              </div>
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Tax Rate</dt>
                <dd className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200">
                  {toNum(inv.taxRate).toFixed(1)}%
                </dd>
              </div>
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Production</dt>
                <dd className="mt-1">
                  <StatusBadge tone={inv.productionStatus === 'in_production' ? 'info' : 'neutral'}>
                    {inv.productionStatus === 'in_production' ? 'Linked Jobs' : 'None'}
                  </StatusBadge>
                </dd>
              </div>
              <div>
                <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">Delivery</dt>
                <dd className="mt-1">
                  <StatusBadge tone={inv.deliveryStatus === 'has_delivery' ? 'success' : 'neutral'}>
                    {inv.deliveryStatus === 'has_delivery' ? 'Dispatched' : 'None'}
                  </StatusBadge>
                </dd>
              </div>
            </dl>

            {toNum(inv.writeOffAmount) > 0 && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-2xs text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
                <div className="font-semibold">
                  Write-off Applied: <span className="font-mono tabular-nums">{fmt(inv.writeOffAmount)}</span>
                </div>
                {inv.writeOffReason && <div className="mt-0.5 opacity-90">{inv.writeOffReason}</div>}
              </div>
            )}
          </section>

          {/* Card 2: Customer Account Card */}
          <section className="surface p-5">
            <div className="flex items-center justify-between gap-2 pb-3.5 border-b border-slate-100 dark:border-white/[0.06]">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-100 text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                  <Building2 className="h-3.5 w-3.5" />
                </span>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Bill To Customer</h2>
              </div>
              {inv.customerId && (
                <button
                  type="button"
                  onClick={handleGoToCustomer}
                  className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  Open Profile
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="mt-4 flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-xs font-bold text-white shadow-xs">
                {initialsFor(billToDisplayName)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-slate-900 dark:text-white">
                  {billToDisplayName}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-2xs text-slate-500 dark:text-slate-400">
                  {customer.customerCode && <span className="font-mono">{customer.customerCode}</span>}
                  {customer.accountRole && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 capitalize text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                      {String(customer.accountRole).replace(/_/g, ' ')}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {hasBranchOrDepartment && (
              <div className="mt-3.5 grid gap-2.5 rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 text-xs dark:border-white/[0.08] dark:bg-white/[0.03] sm:grid-cols-2">
                <div>
                  <div className="text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Bill To
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {billToDisplayName}
                  </div>
                  {billToRegisteredAddress && (
                    <div className="mt-0.5 text-2xs text-slate-600 dark:text-slate-300">
                      {billToRegisteredAddress}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Department
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {branchDepartmentName}
                  </div>
                  {branchAccountCode && (
                    <div className="mt-0.5 font-mono text-2xs text-slate-600 dark:text-slate-300">
                      Branch Account: {branchAccountCode}
                    </div>
                  )}
                  {inv.branchAddress && inv.branchAddress !== billToRegisteredAddress && (
                    <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
                      {inv.branchAddress}
                    </div>
                  )}
                </div>
              </div>
            )}

            <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
              <div>
                <dt className="text-2xs text-slate-500 dark:text-slate-400">Contact</dt>
                <dd className="mt-0.5 truncate font-medium text-slate-800 dark:text-slate-200">
                  {customer.contactName || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-2xs text-slate-500 dark:text-slate-400">Account Balance</dt>
                <dd className="mt-0.5 font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatCurrency(toNum(customer.balance), customer.currencyCode || currency)}
                </dd>
              </div>
              <div className="col-span-2 flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate">{customer.email || 'No email on file'}</span>
              </div>
              <div className="col-span-2 flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <Phone className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="font-mono">{inv.branchPhone || customer.phone || 'No phone on file'}</span>
              </div>
            </dl>

            <div className="mt-4 space-y-2">
              <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                <div className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <MapPin className="h-3 w-3" />
                  {parentSchoolDisplayName ? 'Registered Parent Address' : 'Billing Address'}
                </div>
                <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  {billToRegisteredAddress || 'No billing address recorded.'}
                </p>
              </div>
              {customer.shippingAddress && (
                <div className="rounded-lg border border-brand-200 bg-brand-50/50 p-3 dark:border-brand-500/30 dark:bg-brand-500/10">
                  <div className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-brand-700 dark:text-brand-300">
                    <Truck className="h-3 w-3" />
                    Shipping Address
                  </div>
                  <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                    {customer.shippingAddress}
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* Card 3: Financial Settlement Breakdown */}
          <section className="surface p-5">
            <div className="flex items-center gap-2 pb-3.5 border-b border-slate-100 dark:border-white/[0.06]">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300">
                <Receipt className="h-3.5 w-3.5" />
              </span>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Settlement Breakdown</h2>
            </div>

            <div className="mt-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                <span>Subtotal</span>
                <span className="font-mono font-medium tabular-nums">{fmt(subtotalAmount)}</span>
              </div>
              <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                <span>
                  {discountsAmount > 0 && discountType === 'percent' && toNum(discountValue) > 0
                    ? `Discount (${toNum(discountValue)}%)`
                    : 'Discounts'}
                </span>
                <span className="font-mono font-medium tabular-nums">
                  {discountsAmount > 0 ? `-${fmt(discountsAmount)}` : fmt(0)}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                <span>Tax ({toNum(inv.taxRate).toFixed(1)}%)</span>
                <span className="font-mono font-medium tabular-nums">{fmt(taxAmount)}</span>
              </div>
              <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                <span>Additional Charges</span>
                <span className="font-mono font-medium tabular-nums">{fmt(additionalChargesAmount)}</span>
              </div>
              <div className="flex items-center justify-between border-t border-slate-200/80 pt-2 font-bold text-slate-900 dark:border-white/[0.08] dark:text-white">
                <span>Invoice Total</span>
                <span className="font-mono tabular-nums">{fmt(totalAmount)}</span>
              </div>

              <div className="pt-1 space-y-1.5">
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>Posted Payments</span>
                  <span className="font-mono font-medium tabular-nums text-emerald-700 dark:text-emerald-300">
                    -{fmt(postedPayments)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>Customer Advances</span>
                  <span className="font-mono font-medium tabular-nums text-emerald-700 dark:text-emerald-300">
                    -{fmt(allocatedAdvancesTotal)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>Allocated Deposits</span>
                  <span className="font-mono font-medium tabular-nums">-{fmt(allocatedDeposits)}</span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>Wallet Credits</span>
                  <span className="font-mono font-medium tabular-nums">-{fmt(allocatedWallet)}</span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>Credit Notes</span>
                  <span className="font-mono font-medium tabular-nums">-{fmt(creditNotesTotal)}</span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>Adjustments / Write-offs</span>
                  <span className="font-mono font-medium tabular-nums">-{fmt(adjustmentsTotal)}</span>
                </div>
              </div>

              <div
                className={`mt-2 flex items-center justify-between rounded-lg border px-3 py-2.5 font-bold ${
                  outstandingBalance <= 0
                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-200'
                    : inv.isOverdue
                    ? 'border-rose-200 bg-rose-50/70 text-rose-800 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-200'
                    : 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200'
                }`}
              >
                <span>Outstanding Balance</span>
                <span className="font-mono text-sm tabular-nums">{fmt(outstandingBalance)}</span>
              </div>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Payment Progress Overview + Main Tabbed Workspace */}
        <div className="space-y-4 min-[900px]:col-span-8">
          {/* Payment & Fulfillment Overview Card */}
          <section className="surface p-4 min-[600px]:p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Invoice Value & Collection Progress
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-3">
                  <span className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                    {fmt(totalAmount)}
                  </span>
                  {perms.costDetailsIncluded && inv.grossProfit !== null && inv.grossProfit !== undefined && (
                    <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-mono text-2xs font-semibold tabular-nums text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                      Gross Profit {fmt(inv.grossProfit)}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 text-left min-[600px]:text-right">
                <div>
                  <div className="text-2xs font-medium text-slate-500 dark:text-slate-400">Collected</div>
                  <div className="font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                    {fmt(totalSettled)}
                  </div>
                </div>
                <div>
                  <div className="text-2xs font-medium text-slate-500 dark:text-slate-400">Balance Due</div>
                  <div
                    className={`font-mono text-base font-bold tabular-nums ${
                      outstandingBalance <= 0
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : inv.isOverdue
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {fmt(outstandingBalance)}
                  </div>
                </div>
              </div>
            </div>

            {/* Segmented Progress Bar */}
            <div
              className="mt-4 flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]"
              role="img"
              aria-label={`Collection progress: ${paidPct.toFixed(0)}% paid, ${offsetPct.toFixed(0)}% credits/deposits, ${duePct.toFixed(0)}% remaining due`}
            >
              {paidPct > 0 && (
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${paidPct}%` }}
                />
              )}
              {offsetPct > 0 && (
                <div
                  className="h-full bg-brand-500 transition-all"
                  style={{ width: `${offsetPct}%` }}
                />
              )}
              {duePct > 0 && outstandingBalance > 0 && (
                <div
                  className={`h-full transition-all ${inv.isOverdue ? 'bg-rose-500' : 'bg-amber-400'}`}
                  style={{ width: `${duePct}%` }}
                />
              )}
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
              <div className="flex flex-wrap items-center gap-4">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <span>Paid</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {fmt(postedPayments)}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-brand-500" />
                  <span>Credits & Deposits</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {fmt(nonCashOffsets)}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-full ${inv.isOverdue ? 'bg-rose-500' : 'bg-amber-400'}`} />
                  <span>{inv.isOverdue ? 'Overdue' : 'Remaining'}</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {fmt(outstandingBalance)}
                  </span>
                </span>
              </div>

              <div className="flex items-center gap-3 text-2xs text-slate-500 dark:text-slate-400">
                <span>
                  <strong className="font-mono text-slate-700 dark:text-slate-200">{lines.length}</strong> lines
                </span>
                <span>·</span>
                <span>
                  <strong className="font-mono text-slate-700 dark:text-slate-200">{payments.length}</strong> payments
                </span>
                {perms.costDetailsIncluded && inv.totalCost !== null && inv.totalCost !== undefined && (
                  <>
                    <span>·</span>
                    <span>
                      Cost <strong className="font-mono text-slate-700 dark:text-slate-200">{fmt(inv.totalCost)}</strong>
                    </span>
                  </>
                )}
              </div>
            </div>
          </section>

          {/* Main Tabbed Surface */}
          <section className="surface overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.06]">
              <Tabs
                tabs={tabOptions}
                value={activeTab}
                onChange={setActiveTab}
                ariaLabel="Invoice workspace sections"
              />

              {activeTab === 'lines' && lines.length > 4 && (
                <div className="relative w-full sm:w-56">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={lineQuery}
                    onChange={(e) => setLineQuery(e.target.value)}
                    placeholder="Filter line items…"
                    aria-label="Filter invoice line items"
                    className="app-input pl-8 text-xs"
                  />
                </div>
              )}
            </div>

            {/* Panel 1: Line Items */}
            {activeTab === 'lines' && (
              <div id="panel-lines" role="tabpanel" aria-labelledby="tab-lines">
                {filteredLines.length === 0 ? (
                  <EmptyState
                    title="No matching line items"
                    description={
                      lineQuery
                        ? 'Try clearing your line-item filter.'
                        : 'This invoice currently has no itemized line rows.'
                    }
                    icon={<FileText className="h-5 w-5" />}
                  />
                ) : isMobileLayout ? (
                  <div className="record-card-list p-3">
                    {filteredLines.map((l: any, idx: number) => (
                      <MobileRecordCard
                        key={l.id || idx}
                        title={
                          <span className="font-semibold text-slate-900 dark:text-white">
                            #{l.lineOrder ?? idx + 1} · {l.description}
                          </span>
                        }
                        subtitle={
                          (l.variantName || l.taxable) ? (
                            <span className="inline-flex flex-wrap items-center gap-1.5">
                              {l.variantName && (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-white/[0.06]">
                                  {l.variantName}
                                </span>
                              )}
                              {l.taxable && (
                                <span className="rounded bg-brand-50 px-1.5 py-0.5 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                                  Taxable
                                </span>
                              )}
                            </span>
                          ) : undefined
                        }
                        amount={fmt(l.amount)}
                        amountLabel="Amount"
                        fields={[
                          { label: 'Qty', value: toNum(l.quantity).toLocaleString('en-US', { maximumFractionDigits: 2 }), mono: true },
                          { label: 'Rate', value: fmt(l.rate), mono: true },
                          ...(perms.costDetailsIncluded
                            ? [
                                { label: 'Unit Cost', value: fmt(l.unitCost), mono: true },
                                { label: 'Total Cost', value: fmt(l.totalCost), mono: true },
                              ]
                            : []),
                        ]}
                      />
                    ))}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs font-semibold dark:border-white/[0.08] dark:bg-white/[0.03]">
                      <span>Subtotal {taxAmount > 0 ? `+ Tax (${fmt(taxAmount)})` : ''}</span>
                      <span className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                        {fmt(totalAmount)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th className="w-10 text-center">#</th>
                          <th>Description</th>
                          <th className="text-right">Qty</th>
                          <th className="text-right">Rate</th>
                          <th className="text-right">Amount</th>
                          {perms.costDetailsIncluded && (
                            <>
                              <th className="text-right">Unit Cost</th>
                              <th className="text-right">Total Cost</th>
                            </>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredLines.map((l: any, idx: number) => (
                          <tr key={l.id || idx}>
                            <td className="text-center font-mono text-2xs text-slate-400">
                              {l.lineOrder ?? idx + 1}
                            </td>
                            <td>
                              <div className="font-medium text-slate-900 dark:text-white">{l.description}</div>
                              {(l.variantName || l.taxable) && (
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-2xs text-slate-500 dark:text-slate-400">
                                  {l.variantName && (
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-white/[0.06]">
                                      {l.variantName}
                                    </span>
                                  )}
                                  {l.taxable && (
                                    <span className="rounded bg-brand-50 px-1.5 py-0.5 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                                      Taxable
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="text-right font-mono tabular-nums">
                              {toNum(l.quantity).toLocaleString('en-US', { maximumFractionDigits: 2 })}
                            </td>
                            <td className="text-right font-mono tabular-nums">{fmt(l.rate)}</td>
                            <td className="text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                              {fmt(l.amount)}
                            </td>
                            {perms.costDetailsIncluded && (
                              <>
                                <td className="text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                  {fmt(l.unitCost)}
                                </td>
                                <td className="text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                  {fmt(l.totalCost)}
                                </td>
                              </>
                            )}
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="border-t border-slate-200 bg-slate-50/70 font-semibold dark:border-white/[0.08] dark:bg-white/[0.02]">
                          <td colSpan={4} className="px-3 py-2.5 text-right text-xs text-slate-600 dark:text-slate-300">
                            Subtotal {taxAmount > 0 ? `+ Tax (${fmt(taxAmount)})` : ''}
                          </td>
                          <td className="text-right font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                            {fmt(totalAmount)}
                          </td>
                          {perms.costDetailsIncluded && (
                            <>
                              <td className="text-right text-2xs text-slate-400">Total Cost</td>
                              <td className="text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-200">
                                {fmt(inv.totalCost ?? lines.reduce((s: number, x: any) => s + toNum(x.totalCost), 0))}
                              </td>
                            </>
                          )}
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Panel 2: Payments, Credits & Deposits */}
            {activeTab === 'settlements' && (
              <div id="panel-settlements" role="tabpanel" aria-labelledby="tab-settlements" className="divide-y divide-slate-200/80 dark:divide-white/[0.06]">
                {settlementCount === 0 ? (
                  <EmptyState
                    title="No payments or credits recorded"
                    description="Receipts, credit memos, and customer wallet allocations applied to this invoice will appear here."
                    icon={<CreditCard className="h-5 w-5" />}
                  />
                ) : (
                  <>
                    {/* Posted Payments */}
                    <div className="p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Payment Receipts ({payments.length})
                        </h3>
                        <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {fmt(postedPayments)} posted
                        </span>
                      </div>
                      {payments.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">No direct payments posted yet.</p>
                      ) : isMobileLayout ? (
                        <div className="record-card-list">
                          {payments.map((p: any) => (
                            <MobileRecordCard
                              key={p.id}
                              title={
                                <RecordNumberLink
                                  number={p.referenceNumber || p.paymentNumber}
                                  showIcon
                                  onClick={() => {
                                    openInvoiceRecord({
                                      paymentId: p.id,
                                      paymentNumber: p.paymentNumber,
                                      tab: 'payments',
                                      mode: 'highlight',
                                    });
                                    onBack();
                                  }}
                                />
                              }
                              subtitle={`${shortDate(p.paymentDate)} · ${p.paymentMethod || '—'}`}
                              badge={
                                <StatusBadge tone={p.status === 'voided' ? 'neutral' : 'success'} showIcon>
                                  {p.status || 'posted'}
                                </StatusBadge>
                              }
                              amount={
                                <span className="text-emerald-700 dark:text-emerald-300">
                                  {fmt(p.allocatedAmount)}
                                </span>
                              }
                              amountLabel="Allocated"
                              fields={[
                                { label: 'Received', value: fmt(p.amount), mono: true },
                                { label: 'Unallocated', value: fmt(p.unallocatedAmount), mono: true },
                              ]}
                              actions={
                                <button
                                  type="button"
                                  onClick={() => void handleOpenReceipt(p.id)}
                                  disabled={previewBusy === `receipt-${p.id}`}
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-2xs font-semibold text-brand-700 transition-colors hover:bg-brand-50 disabled:opacity-50 dark:text-brand-300 dark:hover:bg-brand-500/15"
                                >
                                  {previewBusy === `receipt-${p.id}` ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Receipt className="h-3 w-3" />
                                  )}
                                  {p.receiptNumber || `#${p.id}`}
                                </button>
                              }
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Date</th>
                                <th>Reference</th>
                                <th>Method</th>
                                <th className="text-right">Received</th>
                                <th className="text-right">Allocated</th>
                                <th className="text-right">Unallocated</th>
                                <th>Status</th>
                                <th className="text-right">Receipt</th>
                              </tr>
                            </thead>
                            <tbody>
                              {payments.map((p: any) => (
                                <tr key={p.id}>
                                  <td className="font-mono text-xs">{shortDate(p.paymentDate)}</td>
                                  <td className="font-medium text-slate-900 dark:text-white">
                                    <RecordNumberLink
                                      number={p.referenceNumber || p.paymentNumber}
                                      showIcon
                                      onClick={() => {
                                        openInvoiceRecord({
                                          paymentId: p.id,
                                          paymentNumber: p.paymentNumber,
                                          tab: 'payments',
                                          mode: 'highlight',
                                        });
                                        onBack();
                                      }}
                                    />
                                  </td>
                                  <td>{p.paymentMethod || '—'}</td>
                                  <td className="text-right font-mono tabular-nums">{fmt(p.amount)}</td>
                                  <td className="text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                                    {fmt(p.allocatedAmount)}
                                  </td>
                                  <td className="text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                    {fmt(p.unallocatedAmount)}
                                  </td>
                                  <td>
                                    <StatusBadge tone={p.status === 'voided' ? 'neutral' : 'success'} showIcon>
                                      {p.status || 'posted'}
                                    </StatusBadge>
                                  </td>
                                  <td className="text-right">
                                    <button
                                      type="button"
                                      onClick={() => void handleOpenReceipt(p.id)}
                                      disabled={previewBusy === `receipt-${p.id}`}
                                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-2xs font-semibold text-brand-700 transition-colors hover:bg-brand-50 disabled:opacity-50 dark:text-brand-300 dark:hover:bg-brand-500/15"
                                    >
                                      {previewBusy === `receipt-${p.id}` ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Receipt className="h-3 w-3" />
                                      )}
                                      {p.receiptNumber || `#${p.id}`}
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* Credit Memos */}
                    {credits.length > 0 && (
                      <div className="p-4">
                        <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Credit Memos & Adjustments ({credits.length})
                        </h3>
                        {isMobileLayout ? (
                          <div className="record-card-list">
                            {credits.map((c: any) => (
                              <MobileRecordCard
                                key={c.creditMemoId}
                                title={
                                  <RecordNumberLink
                                    number={c.creditNumber}
                                    showIcon
                                    onClick={() => {
                                      openInvoiceRecord({
                                        creditMemoId: c.creditMemoId,
                                        creditNumber: c.creditNumber,
                                        tab: 'creditMemos',
                                        mode: 'highlight',
                                      });
                                      onBack();
                                    }}
                                  />
                                }
                                subtitle={c.memo || shortDate(c.creditDate)}
                                badge={<StatusBadge tone={jobStatusTone(c.status)}>{c.status}</StatusBadge>}
                                amount={
                                  <span className="text-brand-700 dark:text-brand-300">{fmt(c.appliedAmount)}</span>
                                }
                                amountLabel="Applied"
                                fields={[
                                  { label: 'Date', value: shortDate(c.creditDate), mono: true },
                                  { label: 'Credit Total', value: fmt(c.total), mono: true },
                                ]}
                              />
                            ))}
                          </div>
                        ) : (
                        <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Credit #</th>
                                <th>Date</th>
                                <th>Memo</th>
                                <th>Status</th>
                                <th className="text-right">Credit Total</th>
                                <th className="text-right">Applied</th>
                              </tr>
                            </thead>
                            <tbody>
                              {credits.map((c: any) => (
                                <tr key={c.creditMemoId}>
                                  <td className="font-mono font-semibold text-slate-900 dark:text-white">
                                    <RecordNumberLink
                                      number={c.creditNumber}
                                      showIcon
                                      onClick={() => {
                                        openInvoiceRecord({
                                          creditMemoId: c.creditMemoId,
                                          creditNumber: c.creditNumber,
                                          tab: 'creditMemos',
                                          mode: 'highlight',
                                        });
                                        onBack();
                                      }}
                                    />
                                  </td>
                                  <td className="font-mono text-xs">{shortDate(c.creditDate)}</td>
                                  <td className="max-w-xs truncate text-slate-600 dark:text-slate-300">
                                    {c.memo || '—'}
                                  </td>
                                  <td>
                                    <StatusBadge tone={jobStatusTone(c.status)}>{c.status}</StatusBadge>
                                  </td>
                                  <td className="text-right font-mono tabular-nums">{fmt(c.total)}</td>
                                  <td className="text-right font-mono font-semibold tabular-nums text-brand-700 dark:text-brand-300">
                                    {fmt(c.appliedAmount)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        )}
                      </div>
                    )}

                    {/* Allocated Customer Advances */}
                    {allocatedAdvances.length > 0 && (
                      <div className="p-4">
                        <div className="mb-3 flex items-center justify-between">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Applied Customer Advances ({allocatedAdvances.length})
                          </h3>
                          <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                            {fmt(allocatedAdvancesTotal)} applied
                          </span>
                        </div>
                        <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Advance #</th>
                                <th>Source</th>
                                <th>Receipt Date</th>
                                <th>Method</th>
                                <th className="text-right">Applied</th>
                                <th className="text-right">Remaining</th>
                                <th className="text-right">Receipt</th>
                              </tr>
                            </thead>
                            <tbody>
                              {allocatedAdvances.map((adv: any) => (
                                <tr key={adv.allocationId}>
                                  <td className="font-mono font-semibold text-slate-900 dark:text-white">
                                    <RecordNumberLink
                                      number={adv.advanceNumber}
                                      showIcon
                                      onClick={() => {
                                        openAdvanceRecord({ recordId: adv.advanceId, recordNumber: adv.advanceNumber });
                                        setCurrentView('customer-advances');
                                      }}
                                    />
                                  </td>
                                  <td className="text-xs text-slate-600 dark:text-slate-300">
                                    {adv.sourceDocType === 'quote'
                                      ? `Quote ${adv.sourceDocNumber || ''}`
                                      : adv.sourceDocType === 'sales_order'
                                        ? `SO ${adv.sourceDocNumber || ''}`
                                        : 'Unallocated'}
                                  </td>
                                  <td className="font-mono text-xs">{shortDate(adv.paymentDate)}</td>
                                  <td className="capitalize">{String(adv.paymentMethod || '').replace(/_/g, ' ')}</td>
                                  <td className="text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                                    {fmt(adv.appliedAmount)}
                                  </td>
                                  <td className="text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                    {fmt(adv.availableBalance)}
                                  </td>
                                  <td className="text-right">
                                    <button
                                      type="button"
                                      onClick={() => void handlePrintAdvanceReceipt(adv.advanceId)}
                                      disabled={previewBusy === `advance-${adv.advanceId}`}
                                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-2xs font-semibold text-brand-700 transition-colors hover:bg-brand-50 disabled:opacity-50 dark:text-brand-300 dark:hover:bg-brand-500/15"
                                    >
                                      {previewBusy === `advance-${adv.advanceId}` ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Printer className="h-3 w-3" />
                                      )}
                                      Print
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Available Unallocated Customer Advances from Quote / SO */}
                    {linkedAdvances.length > 0 && (
                      <div className="p-4 bg-emerald-50/35 dark:bg-emerald-500/[0.04]">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                            Available Advances from Quote / Sales Order ({linkedAdvances.length})
                          </h3>
                          <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                            {fmt(availableLinkedAdvancesTotal)} available
                          </span>
                        </div>
                        <div className="overflow-x-auto rounded-lg border border-emerald-200/80 bg-white dark:border-emerald-500/25 dark:bg-slate-900/60">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Advance #</th>
                                <th>Source</th>
                                <th>Date</th>
                                <th className="text-right">Received</th>
                                <th className="text-right">Available</th>
                                <th className="text-right">Action</th>
                              </tr>
                            </thead>
                            <tbody>
                              {linkedAdvances.map((adv: any, idx: number) => {
                                const advId = resolveAdvanceId(adv);
                                const rowKey = advId > 0 ? advId : (adv.advanceNumber || `linked-adv-${idx}`);
                                const avail = toNum(adv.availableBalance);
                                const cap = Math.min(avail, outstandingBalance);
                                const inputVal = (advId > 0 ? applyAmounts[advId] : undefined) ?? (cap > 0 ? cap.toFixed(2) : '');
                                return (
                                  <tr key={rowKey}>
                                    <td className="font-mono font-semibold text-slate-900 dark:text-white">
                                      <RecordNumberLink
                                        number={adv.advanceNumber}
                                        showIcon
                                        onClick={() => {
                                          if (advId > 0) {
                                            openAdvanceRecord({ recordId: advId, recordNumber: adv.advanceNumber });
                                          }
                                          setCurrentView('customer-advances');
                                        }}
                                      />
                                    </td>
                                    <td className="text-xs text-slate-600 dark:text-slate-300">
                                      {adv.sourceType === 'quote'
                                        ? `Quote ${adv.sourceNumber || ''}`
                                        : adv.sourceType === 'sales_order'
                                          ? `SO ${adv.sourceNumber || ''}`
                                          : 'Unallocated'}
                                      {adv.transferredIn ? ' (Transferred)' : ''}
                                    </td>
                                    <td className="font-mono text-xs">{shortDate(adv.paymentDate)}</td>
                                    <td className="text-right font-mono tabular-nums">{fmt(adv.amount)}</td>
                                    <td className="text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                                      {fmt(avail)}
                                    </td>
                                    <td className="text-right">
                                      <div className="inline-flex items-center justify-end gap-1.5">
                                        {canAllocateAdvance && outstandingBalance > 0 && inv.status !== 'voided' && (
                                          <>
                                            <input
                                              type="number"
                                              step="0.01"
                                              min="0.01"
                                              max={cap > 0 ? cap.toFixed(2) : undefined}
                                              aria-label={`Amount to apply from advance ${adv.advanceNumber}`}
                                              value={inputVal}
                                              onChange={(e) => {
                                                if (advId <= 0) return;
                                                setApplyAmounts((prev) => ({
                                                  ...prev,
                                                  [advId]: e.target.value,
                                                }));
                                              }}
                                              className="app-input app-input-mono w-28 py-1 text-right text-xs"
                                            />
                                            <Button
                                              size="sm"
                                              variant="emerald"
                                              disabled={advId <= 0}
                                              loading={advId > 0 && applyingAdvanceId === advId}
                                              loadingLabel="Applying…"
                                              onClick={() => void handleApplyAdvance(adv)}
                                            >
                                              Apply
                                            </Button>
                                          </>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => void handlePrintAdvanceReceipt(advId)}
                                          disabled={advId <= 0 || previewBusy === `advance-${advId}`}
                                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-2xs font-semibold text-brand-700 transition-colors hover:bg-brand-50 disabled:opacity-50 dark:text-brand-300 dark:hover:bg-brand-500/15"
                                          title="Print advance receipt"
                                        >
                                          <Printer className="h-3 w-3" />
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Deposits & Wallet Allocations */}
                    {deposits.length > 0 && (
                      <div className="p-4">
                        <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Deposits & Wallet Allocations ({deposits.length})
                        </h3>
                        {isMobileLayout ? (
                          <div className="record-card-list">
                            {deposits.map((d: any) => (
                              <MobileRecordCard
                                key={d.id}
                                title={`Allocation #${d.id}`}
                                subtitle={<span className="capitalize">{String(d.sourceType || '').replace(/_/g, ' ')}</span>}
                                amount={<span className="text-brand-700 dark:text-brand-300">{fmt(d.amount)}</span>}
                                amountLabel="Allocated"
                                fields={[{ label: 'Date', value: shortDate(d.allocatedAt), mono: true }]}
                              />
                            ))}
                          </div>
                        ) : (
                        <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Allocation ID</th>
                                <th>Source</th>
                                <th>Allocated Date</th>
                                <th className="text-right">Amount</th>
                              </tr>
                            </thead>
                            <tbody>
                              {deposits.map((d: any) => (
                                <tr key={d.id}>
                                  <td className="font-mono text-xs">#{d.id}</td>
                                  <td className="capitalize">{String(d.sourceType || '').replace(/_/g, ' ')}</td>
                                  <td className="font-mono text-xs">{shortDate(d.allocatedAt)}</td>
                                  <td className="text-right font-mono font-semibold tabular-nums text-brand-700 dark:text-brand-300">
                                    {fmt(d.amount)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Panel 3: Delivery Notes */}
            {activeTab === 'delivery' && perms.canReadDelivery && (
              <div id="panel-delivery" role="tabpanel" aria-labelledby="tab-delivery" className="p-4 space-y-3">
                {deliveryNotes.length === 0 ? (
                  <EmptyState
                    title="No delivery notes recorded"
                    description="Dispatched delivery notes linked to this invoice will appear here."
                    icon={<Truck className="h-5 w-5" />}
                  />
                ) : (
                  deliveryNotes.map((dn: any) => (
                    <div
                      key={dn.id}
                      className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 dark:border-white/[0.08] dark:bg-white/[0.02]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <PackageCheck className="h-4 w-4 text-brand-600 dark:text-brand-300" />
                          <RecordNumberLink
                            number={dn.deliveryNumber}
                            showIcon
                            onClick={() => handleOpenDeliveryNote(dn)}
                          />
                          <StatusBadge tone={jobStatusTone(dn.status)} showIcon>
                            {dn.status}
                          </StatusBadge>
                        </div>
                        <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                          Dispatched {shortDate(dn.dispatchDate)}
                          {dn.deliveredAt ? ` · Delivered ${shortDate(dn.deliveredAt)}` : ''}
                        </span>
                      </div>

                      <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs text-slate-600 sm:grid-cols-4 dark:text-slate-300">
                        <div>
                          <span className="text-2xs text-slate-400 block">Recipient</span>
                          <span className="font-medium">{dn.recipientName || '—'}</span>
                        </div>
                        <div>
                          <span className="text-2xs text-slate-400 block">Driver</span>
                          <span className="font-medium">{dn.driverName || '—'}</span>
                        </div>
                        <div>
                          <span className="text-2xs text-slate-400 block">Vehicle</span>
                          <span className="font-mono font-medium">{dn.vehicleReg || '—'}</span>
                        </div>
                        <div>
                          <span className="text-2xs text-slate-400 block">Recorded By</span>
                          <span className="font-medium">{dn.deliveredBy || '—'}</span>
                        </div>
                      </div>

                      {Array.isArray(dn.lines) && dn.lines.length > 0 && (
                        <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200/80 bg-white dark:border-white/[0.06] dark:bg-slate-900/40">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Dispatched Item</th>
                                <th className="text-right">Qty Dispatched</th>
                              </tr>
                            </thead>
                            <tbody>
                              {dn.lines.map((l: any) => (
                                <tr key={l.id}>
                                  <td>{l.description}</td>
                                  <td className="text-right font-mono font-semibold tabular-nums">
                                    {toNum(l.quantityDispatched).toLocaleString('en-US', { maximumFractionDigits: 2 })}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Panel 4: Production Jobs */}
            {activeTab === 'production' && perms.canReadProduction && (
              <div id="panel-production" role="tabpanel" aria-labelledby="tab-production" className="p-4 space-y-3">
                {production.length === 0 ? (
                  <EmptyState
                    title="No linked production jobs"
                    description="Printing or exam production jobs billed on this invoice will appear here."
                    icon={<Layers className="h-5 w-5" />}
                  />
                ) : (
                  production.map((p: any) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 dark:border-white/[0.08] dark:bg-white/[0.02]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <RecordNumberLink
                              number={p.jobNumber}
                              onClick={() =>
                                navigateByRecordReference({
                                  number: p.jobNumber,
                                  recordId: p.id,
                                  recordType: 'exam',
                                  setCurrentView,
                                })
                              }
                            />
                            <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                              {p.title}
                            </span>
                            <StatusBadge tone={jobStatusTone(p.status)} showIcon>
                              {p.status}
                            </StatusBadge>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-slate-500 dark:text-slate-400">
                            <span className="capitalize">{String(p.jobType || 'print').replace(/_/g, ' ')}</span>
                            <span>·</span>
                            <span className="font-mono">{p.pages} pp × {p.copies} copies ({p.printSide})</span>
                            {p.machineName && (
                              <>
                                <span>·</span>
                                <span>Press: {p.machineName}</span>
                              </>
                            )}
                          </div>
                        </div>
                        {p.qcStatus && (
                          <StatusBadge tone={jobStatusTone(p.qcStatus)} icon={<CheckCircle2 className="h-3 w-3" />}>
                            QC {p.qcStatus}
                          </StatusBadge>
                        )}
                      </div>

                      {p.paperSpec && (
                        <div className="mt-2.5 text-xs text-slate-600 dark:text-slate-300">
                          <span className="font-semibold">Paper Spec:</span> {p.paperSpec}
                        </div>
                      )}

                      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                        <div className="rounded-lg border border-slate-200/70 bg-white px-3 py-2 dark:border-white/[0.06] dark:bg-white/[0.03]">
                          <div className="text-2xs text-slate-400">Ordered</div>
                          <div className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
                            {toNum(p.orderedQty).toLocaleString()}
                          </div>
                        </div>
                        <div className="rounded-lg border border-slate-200/70 bg-white px-3 py-2 dark:border-white/[0.06] dark:bg-white/[0.03]">
                          <div className="text-2xs text-slate-400">QC Approved</div>
                          <div className="font-mono text-xs font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                            {toNum(p.qcApprovedQty).toLocaleString()}
                          </div>
                        </div>
                        <div className="rounded-lg border border-slate-200/70 bg-white px-3 py-2 dark:border-white/[0.06] dark:bg-white/[0.03]">
                          <div className="text-2xs text-slate-400">Delivered</div>
                          <div className="font-mono text-xs font-bold tabular-nums text-brand-700 dark:text-brand-300">
                            {toNum(p.deliveredQty).toLocaleString()}
                          </div>
                        </div>
                        <div className="rounded-lg border border-slate-200/70 bg-white px-3 py-2 dark:border-white/[0.06] dark:bg-white/[0.03]">
                          <div className="text-2xs text-slate-400">Outstanding</div>
                          <div className="font-mono text-xs font-bold tabular-nums text-amber-700 dark:text-amber-300">
                            {Math.max(0, toNum(p.orderedQty) - toNum(p.deliveredQty)).toLocaleString()}
                          </div>
                        </div>
                        <div className="rounded-lg border border-slate-200/70 bg-white px-3 py-2 dark:border-white/[0.06] dark:bg-white/[0.03]">
                          <div className="text-2xs text-slate-400">Invoiced</div>
                          <div className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
                            {toNum(p.invoicedQty).toLocaleString()}
                          </div>
                        </div>
                      </div>

                      {p.notes && (
                        <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400">{p.notes}</p>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Panel 5: Notes & Activity */}
            {activeTab === 'notes' && (
              <div id="panel-notes" role="tabpanel" aria-labelledby="tab-notes" className="p-5 space-y-4">
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Invoice Memo & Customer Notes
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                    {inv.notes || 'No notes or special instructions were recorded on this invoice.'}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200/80 p-4 dark:border-white/[0.08]">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Audit & Posting Metadata
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
                    <div>
                      <dt className="text-2xs text-slate-500 dark:text-slate-400">Created At</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-white">
                        {shortDate(inv.createdAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-2xs text-slate-500 dark:text-slate-400">Last Updated</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-white">
                        {shortDate(inv.updatedAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-2xs text-slate-500 dark:text-slate-400">Created By</dt>
                      <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                        {inv.createdByUsername || inv.createdBy || 'System'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-2xs text-slate-500 dark:text-slate-400">Journal Entry</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-white">
                        {inv.journalTxnId ? (
                          <RecordNumberLink
                            number={`JE-${inv.journalTxnId}`}
                            showIcon
                            onClick={() => {
                              openJournalRecord({ recordId: inv.journalTxnId });
                              setCurrentView('accounts');
                            }}
                          />
                        ) : (
                          '—'
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="rounded-xl border border-slate-200/80 p-4 dark:border-white/[0.08]">
                  <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <History className="h-3.5 w-3.5" />
                    Activity Timeline
                  </div>
                  <TransactionAuditTimeline
                    entries={audit.entries}
                    loading={audit.loading}
                    error={audit.error}
                    notice={auditNotice}
                    emptyMessage="No audit activity has been recorded for this invoice yet."
                  />
                </div>
              </div>
            )}
          </section>
          <div className="mt-4">
            <AiAssistPanel
              title="Prime Intelligence — Invoice Analysis"
              moduleName="invoices"
              entityType={inv?.id ? 'invoice' : undefined}
              entityId={inv?.id}
              context={`Invoice ${inv?.invoiceNumber || `#${inv?.id ?? ''}`} · Customer: ${customer?.name || 'N/A'}`}
              suggestions={[
                'Check if this customer has other overdue invoices',
                'Summarize payment history and credit exposure',
                'Explain production and billing status for this invoice',
              ]}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default InvoiceDetailsWorkspace;
