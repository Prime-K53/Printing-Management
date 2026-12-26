import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { useAccounting } from '../../context/AccountingContext';
import { downloadSafeCsv } from '../../utils/csv';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import { quoteApi, ApiQuote, ApiQuoteDetail } from '../../services/quoteApi';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { commercialApi } from '../../services/commercialApi';
import {
  OPEN_QUOTE_EVENT,
  consumePendingQuoteTarget,
  openInvoiceRecord,
  openSalesOrderRecord,
  type GenericRecordOpenTarget,
} from '../../services/recordNavigation';
import { RecordNumberLink } from '../common/RecordNumberLink';
import {
  appDialog,
  ResponsiveCardSortBar,
  ResponsiveDetailSheet,
  ResponsiveTableCard,
  formatShortCardDate,
  type ResponsiveTableRowDetails,
} from '../../design-system';
import {
  Ban,
  Check,
  CheckCircle2,
  Loader2,
  Plus,
  FileText,
  AlertTriangle,
  Trash2,
  Eye,
  Pencil,
  Printer,
  Download,
  Copy,
  Receipt,
  Search,
  Send,
  ShoppingCart,
} from 'lucide-react';
import {
  Button,
  CompactSelectAllBar,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  EmptyState,
  InlineAlert,
  LoadingState,
  PageHeader,
  PageShell,
  StatusBadge,
  formatCompactTxnDate,
  type CompactAmountTone,
  type CompactStatusTone,
} from '../common/ui';
import { RowActionMenu, RowActionItem } from '../common/RowActionMenu';
import { TableSelectionBar } from '../common/TableSelectionBar';
import { NewInvoiceModal, type QuotePrefill } from '../modals/NewInvoiceModal';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { QuoteDetailsWorkspace } from './QuoteDetailsWorkspace';
import { QuotePipelinePanel } from './QuotePipelinePanel';
import { openQuotationPreview, downloadQuotationPdf } from './quotationDocument';
import { STATUS_TONE, statusLabel } from './quoteEditorParts';
import { BarChart3 } from 'lucide-react';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
/**
 * Quotations list view. A single click on a row opens the dedicated
 * Quotation Details Workspace (in place of the list, so filters, search and
 * sorting survive a trip there and back); the ⋯ menu carries contextual
 * actions; the existing editor is reached through Edit.
 */
const quoteCompactStatusTone = (status: string): CompactStatusTone => {
  switch (status) {
    case 'sent':
    case 'converted_to_sales_order':
      return 'info';
    case 'accepted':
    case 'converted':
      return 'paid';
    case 'declined':
      return 'danger';
    default:
      return 'open';
  }
};

/** Snapshot a quotation's current version as creation-modal prefill (Duplicate). */
const buildQuotePrefill = (detail: ApiQuoteDetail): QuotePrefill => {
  const q = detail.quote;
  const version =
    detail.versions?.find(v => v.version_no === q.current_version) ??
    detail.versions?.[detail.versions.length - 1] ??
    detail.versions?.[0];
  return {
    customerId: q.customer_id,
    branchId: q.branch_id ?? null,
    title: q.title,
    notes: version?.notes ?? q.notes ?? null,
    validUntil: q.valid_until,
    taxRate: version?.tax_rate ?? q.tax_rate ?? null,
    discountType: version?.discount_type ?? q.discount_type ?? null,
    discountValue: version?.discount_value ?? q.discount_value ?? null,
    otherCharges: version?.other_charges ?? q.other_charges ?? null,
    lines: (version?.lines ?? []).map(l => ({
      itemId: l.itemId ?? null,
      variantId: l.variantId ?? null,
      variantName: l.variantName ?? null,
      description: l.description,
      quantity: l.quantity,
      rate: l.rate,
      unitCost: l.unitCost ?? null,
      taxable: l.taxable,
      printSpec: l.printSpec ?? null,
      depositPercent: l.depositPercent,
      preDeliveryInvoiceAllowed: l.preDeliveryInvoiceAllowed,
    })),
  };
};

const quoteCompactAmountTone = (status: string): CompactAmountTone => {
  switch (status) {
    case 'accepted':
    case 'converted':
    case 'converted_to_sales_order':
    case 'declined':
      return 'paid';
    default:
      return 'open';
  }
};

export const QuotesView: React.FC = () => {
  const { companyProfile, triggerShortcutNotice, openPrimePreview, setCurrentView } = useAccounting();
  const { activeCompany, hasPermission } = useAuth();
  const { width: viewportWidth } = useResponsiveHeader();
  const isCompactCardLayout = viewportWidth < 1200;
  const currency = companyProfile.currency || 'K';
  const canWrite = hasPermission('estimates:write');
  const canConvertInvoice = hasPermission('invoices:write');

  const initialQuoteCache = useMemo(
    () => getViewCache<ApiQuote[]>('quotes:list', activeCompany?.id),
    [activeCompany?.id]
  );

  const [catalogItems, setCatalogItems] = useState<any[]>([]);
  const [quotes, setQuotes] = useState<ApiQuote[]>(() => initialQuoteCache ?? []);
  const [loading, setLoading] = useState(() => !initialQuoteCache);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  // Duplicate flow: the source quotation's snapshot the creation modal opens
  // with. Null for a blank New Quotation.
  const [quotePrefill, setQuotePrefill] = useState<QuotePrefill | null>(null);

  const [detail, setDetail] = useState<ApiQuoteDetail | null>(null);
  // Quotation targeted by the list-level Send/Resend dispatch modal. Drafts
  // dispatch as "Send"; once the quote is `sent` the same action is "Resend".
  const [sendTarget, setSendTarget] = useState<ApiQuote | null>(null);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editOnOpen, setEditOnOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'sent' | 'accepted' | 'rejected' | 'declined' | 'expired' | 'converted' | 'converted_to_sales_order'>('all');
  const [mixFilter, setMixFilter] = useState<'all' | 'stock' | 'custom_print' | 'deposit'>('all');
  const [sortKey, setSortKey] = useState<'date' | 'quote_number' | 'customer' | 'total' | 'status'>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [sheetDetails, setSheetDetails] = useState<ResponsiveTableRowDetails | null>(null);
  const sheetTriggerRef = useRef<HTMLElement | null>(null);
  const [showPipeline, setShowPipeline] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<number, boolean>>({});
  const [highlightedQuoteId, setHighlightedQuoteId] = useState<number | null>(null);
  const pendingQuoteTargetRef = useRef<GenericRecordOpenTarget | null>(null);

  // Guards a double-click from firing a second (conflicting) load.
  const openingRef = useRef(false);

  const load = useCallback(async () => {
    const cached = getViewCache<ApiQuote[]>('quotes:list', activeCompany?.id);
    if (!cached) setLoading(true);
    setError(null);
    try {
      const next = await quoteApi.list();
      setQuotes(next);
      setViewCache('quotes:list', next, activeCompany?.id);
    } catch (err: any) {
      const msg = err?.message || 'Failed to load quotes';
      setError(msg);
      triggerShortcutNotice(msg, 'error', { actionLabel: 'Retry', onAction: () => { void load(); } });
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, triggerShortcutNotice]);

  useEffect(() => {
    void load();
    const handler = () => { void load(); };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [load]);

  useEffect(() => {
    const applyQuoteTarget = (target: GenericRecordOpenTarget | null): boolean => {
      if (!target) return false;
      const match = quotes.find(
        (q) =>
          (target.recordId != null && q.id === target.recordId) ||
          (target.recordNumber &&
            String(q.quote_number || '').trim().toUpperCase() ===
              String(target.recordNumber).trim().toUpperCase())
      );
      if (!match) return false;
      setDetail(null);
      setSearch('');
      setStatusFilter('all');
      setMixFilter('all');
      setHighlightedQuoteId(match.id);
      window.requestAnimationFrame(() => {
        window.setTimeout(() => {
          document
            .querySelector<HTMLElement>(`[data-record-id="quote-${match.id}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 60);
      });
      return true;
    };

    const onOpen = (e: Event) => {
      const detailTarget = (e as CustomEvent<GenericRecordOpenTarget>).detail;
      if (!detailTarget) return;
      if (!applyQuoteTarget(detailTarget)) pendingQuoteTargetRef.current = detailTarget;
      else pendingQuoteTargetRef.current = null;
    };
    window.addEventListener(OPEN_QUOTE_EVENT, onOpen);
    const pending = consumePendingQuoteTarget() || pendingQuoteTargetRef.current;
    if (pending) {
      if (applyQuoteTarget(pending)) pendingQuoteTargetRef.current = null;
      else pendingQuoteTargetRef.current = pending;
    }
    return () => window.removeEventListener(OPEN_QUOTE_EVENT, onOpen);
  }, [quotes]);

  useEffect(() => {
    (async () => {
      try {
        const inv = await commercialApi.listInventory().catch(() => []);
        setCatalogItems((inv || []).filter((i: any) => ['printed_product', 'stationery', 'printing_service'].includes(String(i.item_type || i.itemType || '').toLowerCase())));
      } catch {
        // Non-fatal: the revision editor simply has no catalogue to choose from.
      }
    })();
  }, []);

  const openQuote = async (id: number, opts: { edit?: boolean } = {}) => {
    if (openingRef.current) return; // double-click guard
    if (detail?.quote.id === id) return;
    openingRef.current = true;
    setDetailLoading(true);
    setEditOnOpen(Boolean(opts.edit));
    setError(null);
    try {
      const loaded = await quoteApi.get(id);
      setDetail(loaded);
    } catch (err: any) {
      setError(err?.message || 'Failed to load quotation');
      setDetail(null);
    } finally {
      setDetailLoading(false);
      openingRef.current = false;
    }
  };

  const handleBack = () => {
    setDetail(null);
    setEditOnOpen(false);
  };

  const handleDetailUpdated = (updated: ApiQuoteDetail) => {
    setDetail(updated);
  };

  const handleDelete = async (id: number) => {
    const ok = await appDialog.confirm({
      title: 'Delete quotation',
      message: 'Delete this quotation? This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    try {
      await quoteApi.delete(id);
      triggerShortcutNotice('Quotation deleted');
      setDetail(null);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to delete quotation');
    }
  };

  const rowPrint = async (id: number) => {
    try {
      await openQuotationPreview({ openPrimePreview, currency }, id);
    } catch (e: any) {
      setError(e?.message || 'Failed to prepare quotation preview');
    }
  };

  const rowDownload = async (id: number) => {
    try {
      const fileName = await downloadQuotationPdf({ openPrimePreview, currency, companyProfile }, id);
      triggerShortcutNotice(`Downloaded ${fileName}`);
    } catch (e: any) {
      setError(e?.message || 'Failed to download quotation PDF');
    }
  };

  // Conversion is only offered once a quotation has been sent (never from
  // draft). The backend only converts `accepted` quotes, so a merely-sent
  // quote is marked accepted first — the audit trail records both steps.
  const ensureAcceptedForConvert = async (id: number) => {
    const current = quotes.find(q => q.id === id);
    if (current?.status === 'sent') {
      await quoteApi.setStatus(id, 'accepted');
    }
  };

  const rowAccept = async (id: number) => {
    setRowBusyId(id);
    setError(null);
    try {
      await quoteApi.setStatus(id, 'accepted');
      triggerShortcutNotice('Quotation marked Accepted');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to accept quotation');
    } finally {
      setRowBusyId(null);
    }
  };

  const rowDecline = async (q: ApiQuote) => {
    const ok = await appDialog.confirm({
      title: 'Decline quotation',
      message: `Decline ${q.quote_number}? The customer will no longer be able to accept it.`,
      confirmLabel: 'Decline',
      destructive: true,
    });
    if (!ok) return;
    setRowBusyId(q.id);
    setError(null);
    try {
      await quoteApi.setStatus(q.id, 'declined');
      triggerShortcutNotice(`Quotation ${q.quote_number} marked Declined`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to decline quotation');
    } finally {
      setRowBusyId(null);
    }
  };

  // Runs when the dispatch modal confirms the document was actually sent:
  // a draft flips to `sent` (its action then reads "Resend"), an already-sent
  // quote records a resend.
  const handleListSendDispatch = async (target: ApiQuote) => {
    if (target.status === 'sent') {
      await quoteApi.resend(target.id);
      triggerShortcutNotice(`Quotation ${target.quote_number} resent`);
    } else {
      await quoteApi.setStatus(target.id, 'sent');
      triggerShortcutNotice(`Quotation ${target.quote_number} marked ${statusLabel('sent')}`);
    }
    await load();
  };

  const rowConvertToInvoice = async (id: number) => {
    const quote = quotes.find(q => q.id === id);
    const ok = await appDialog.confirm({
      title: 'Convert to invoice',
      message: quote?.status === 'sent'
        ? 'Create an invoice from this quotation? It will be marked accepted and locked against further edits.'
        : 'Create an invoice from this quotation? It will be locked against further edits.',
      confirmLabel: 'Convert',
    });
    if (!ok) return;
    setRowBusyId(id);
    setError(null);
    try {
      await ensureAcceptedForConvert(id);
      const res = await quoteApi.convert(id);
      triggerShortcutNotice(
        res?.idempotentReplay ? 'Already converted — no duplicate invoice created' : 'Quotation converted to invoice'
      );
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to convert quotation');
      await load().catch(() => undefined);
    } finally {
      setRowBusyId(null);
    }
  };

  const rowConvertToSalesOrder = async (id: number) => {
    setRowBusyId(id);
    setError(null);
    try {
      await ensureAcceptedForConvert(id);
      const res = await quoteApi.convertToSalesOrder(id);
      const so = (res as any)?.salesOrder;
      triggerShortcutNotice(`Quotation #${id} converted to Sales Order ${so?.salesOrderNumber || ''}`);
      await load();
      if (so?.id) {
        openSalesOrderRecord(Number(so.id));
        setCurrentView('sales-orders');
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to convert quotation to sales order');
      await load().catch(() => undefined);
    } finally {
      setRowBusyId(null);
    }
  };

  const rowConvertAndComplete = async (id: number) => {
    const quote = quotes.find(q => q.id === id);
    const ok = await appDialog.confirm({
      title: 'Convert & complete sale',
      message: quote?.status === 'sent'
        ? `Convert ${quote?.quote_number || `#${id}`} into a confirmed Sales Order, prepared Delivery Note, and Invoice in one step?`
        : `Convert ${quote?.quote_number || `#${id}`} into a confirmed Sales Order, prepared Delivery Note, and Invoice in one step?`,
      confirmLabel: 'Convert & Complete Sale',
    });
    if (!ok) return;
    setRowBusyId(id);
    setError(null);
    try {
      const res = await quoteApi.convertAndComplete(id);
      const so = (res as any)?.salesOrder;
      const dn = (res as any)?.deliveryNote;
      const inv = (res as any)?.invoice;
      const parts = [
        so?.salesOrderNumber ? `SO ${so.salesOrderNumber}` : null,
        dn?.deliveryNumber ? `DN ${dn.deliveryNumber} (Prepared)` : null,
        inv?.invoiceNumber ? `Invoice ${inv.invoiceNumber}` : null,
      ].filter(Boolean);
      triggerShortcutNotice(parts.length > 0 ? `Sale completed — ${parts.join(' · ')}` : 'Quotation converted and sale completed');
      await load();
      if (so?.id) {
        openSalesOrderRecord(Number(so.id));
        setCurrentView('sales-orders');
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to convert and complete quotation');
      await load().catch(() => undefined);
    } finally {
      setRowBusyId(null);
    }
  };

  // Duplicate opens the creation modal pre-filled from the source quotation;
  // nothing is saved until the user confirms there (they may add lines or
  // change the customer first).
  const handleDuplicateRequest = (source: ApiQuoteDetail) => {
    setQuotePrefill(buildQuotePrefill(source));
    setShowForm(true);
  };

  const rowDuplicate = async (id: number) => {
    setRowBusyId(id);
    setError(null);
    try {
      const source = await quoteApi.get(id);
      handleDuplicateRequest(source);
    } catch (e: any) {
      setError(e?.message || 'Failed to load quotation for duplication');
    } finally {
      setRowBusyId(null);
    }
  };

  const rowMenuItems = (q: ApiQuote): RowActionItem[] => {
    const items: RowActionItem[] = [
      { id: 'view', label: 'View details', icon: <Eye className="w-3.5 h-3.5" />, onClick: () => void openQuote(q.id) },
    ];
    if (canWrite && ['draft', 'sent', 'accepted'].includes(q.status)) {
      items.push({ id: 'edit', label: 'Edit quotation', icon: <Pencil className="w-3.5 h-3.5" />, onClick: () => void openQuote(q.id, { edit: true }) });
    }
    items.push({ id: 'print', label: 'Print', icon: <Printer className="w-3.5 h-3.5" />, onClick: () => void rowPrint(q.id) });
    items.push({ id: 'download', label: 'Download PDF', icon: <Download className="w-3.5 h-3.5" />, onClick: () => void rowDownload(q.id) });
    // Send is shown only while the quotation is a draft; once sent, the same
    // action is offered as Resend (status stays `sent`, audit records resend).
    if (canWrite && q.status === 'draft') {
      items.push({ id: 'send', label: 'Send quotation', icon: <Send className="w-3.5 h-3.5" />, onClick: () => setSendTarget(q) });
    }
    if (canWrite && q.status === 'sent') {
      items.push({ id: 'resend', label: 'Resend quotation', icon: <Send className="w-3.5 h-3.5" />, onClick: () => setSendTarget(q) });
      items.push({ id: 'accept', label: 'Accept quotation', icon: <Check className="w-3.5 h-3.5" />, onClick: () => void rowAccept(q.id) });
      items.push({ id: 'decline', label: 'Decline quotation', icon: <Ban className="w-3.5 h-3.5" />, danger: true, onClick: () => void rowDecline(q) });
    }
    if (canWrite && ['sent', 'accepted'].includes(q.status)) {
      if (canConvertInvoice) {
        items.push({ id: 'convert-invoice', label: 'Convert to Invoice', icon: <Receipt className="w-3.5 h-3.5" />, onClick: () => void rowConvertToInvoice(q.id) });
      }
      items.push({ id: 'convert-so', label: 'Convert to Sales Order', icon: <ShoppingCart className="w-3.5 h-3.5" />, onClick: () => void rowConvertToSalesOrder(q.id) });
      if (canConvertInvoice) {
        items.push({ id: 'convert-complete', label: 'Convert & Complete Sale', icon: <CheckCircle2 className="w-3.5 h-3.5" />, onClick: () => void rowConvertAndComplete(q.id) });
      }
    }
    if (canWrite) {
      items.push({ id: 'duplicate', label: 'Duplicate', icon: <Copy className="w-3.5 h-3.5" />, onClick: () => void rowDuplicate(q.id) });
    }
    if (q.status === 'converted' && q.invoice_id != null) {
      items.push({
        id: 'open-invoice',
        label: `Open invoice ${q.invoice_number || ''}`.trim(),
        icon: <Receipt className="w-3.5 h-3.5" />,
        onClick: () => {
          openInvoiceRecord({
            invoiceId: q.invoice_id as number,
            invoiceNumber: q.invoice_number || undefined,
            tab: 'invoices',
            mode: 'highlight',
          });
          setCurrentView('invoices');
        },
      });
    }
    if (q.status === 'converted_to_sales_order') {
      items.push({
        id: 'open-so',
        label: 'Open sales order',
        icon: <ShoppingCart className="w-3.5 h-3.5" />,
        onClick: () => {
          if (q.sales_order_id) openSalesOrderRecord(Number(q.sales_order_id));
          setCurrentView('sales-orders');
        },
      });
    }
    if (canWrite && ['draft', 'sent', 'declined', 'expired'].includes(q.status)) {
      items.push({
        id: 'delete',
        label: 'Delete',
        icon: <Trash2 className="w-3.5 h-3.5" />,
        danger: true,
        dividerBefore: true,
        onClick: () => { void handleDelete(q.id).catch(() => undefined); },
      });
    }
    return items;
  };

  const visibleQuotes = React.useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = quotes.filter(q => {
      const statusOk = statusFilter === 'all'
        ? true
        : statusFilter === 'rejected'
          ? (q.status === 'declined' || String(q.status) === 'rejected')
          : q.status === statusFilter;
      const mixOk = mixFilter === 'all'
        ? true
        : mixFilter === 'stock'
          ? Boolean((q as any).has_stock)
          : mixFilter === 'custom_print'
            ? Boolean((q as any).has_custom_print)
            : Boolean((q as any).has_deposit);
      const termOk = !term || [q.quote_number, q.title, q.customer_name, q.status].some(v => String(v || '').toLowerCase().includes(term));
      return statusOk && mixOk && termOk;
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return filtered.sort((a, b) => {
      let av: any; let bv: any;
      if (sortKey === 'total') { av = Number(a.total || 0); bv = Number(b.total || 0); }
      else if (sortKey === 'customer') { av = String(a.customer_name || '').toLowerCase(); bv = String(b.customer_name || '').toLowerCase(); }
      else if (sortKey === 'status') { av = String(a.status || ''); bv = String(b.status || ''); }
      else if (sortKey === 'quote_number') { av = String(a.quote_number || ''); bv = String(b.quote_number || ''); }
      else { av = String((a as any).created_at || a.valid_until || a.quote_number || ''); bv = String((b as any).created_at || b.valid_until || b.quote_number || ''); }
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
  }, [quotes, search, statusFilter, mixFilter, sortKey, sortDir]);

  const allVisibleQuotesSelected =
    visibleQuotes.length > 0 && visibleQuotes.every(q => selectedIds[q.id]);

  return (
    <PageShell>
      <PageHeader title="Quotations" subtitle="Versioned commercial quotations (quotation → job)." icon={<FileText className="h-5 w-5" />} actions={
        !detail && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowPipeline(v => !v)}
              className="btn btn-secondary"
            >
              <BarChart3 className="w-4 h-4" /> {showPipeline ? 'Hide Pipeline' : 'Pipeline'}
            </button>
            <button onClick={() => { setQuotePrefill(null); setShowForm(true); }} className="btn btn-primary">
              <Plus className="w-4 h-4" /> New Quotation
            </button>
          </div>
        )
      } />
      {!detail && showPipeline && (
        <div className="mb-4">
          <QuotePipelinePanel
            currency={currency}
            onOpenQuote={id => {
              void openQuote(id);
            }}
          />
        </div>
      )}

      {detail ? (
        <QuoteDetailsWorkspace
          detail={detail}
          initialEdit={editOnOpen}
          onBack={handleBack}
          onUpdated={handleDetailUpdated}
          reloadList={load}
          onDelete={handleDelete}
          onDuplicate={handleDuplicateRequest}
          catalogItems={catalogItems}
        />
      ) : (
        <>
      <TableSelectionBar
        count={Object.values(selectedIds).filter(Boolean).length}
        onExportCsv={() => {
          const ids = Object.entries(selectedIds)
            .filter(([, v]) => v)
            .map(([k]) => Number(k));
          const rows = quotes.filter(q => ids.includes(q.id));
          downloadSafeCsv(
            'quotations.csv',
            ['Quote', 'Customer', 'Status', 'Total'],
            rows.map(r => [r.quote_number, r.customer_name || '', r.status, r.total])
          );
        }}
        onClear={() => setSelectedIds({})}
      />
      <div className="surface overflow-hidden">
        <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
          <div className="relative w-full min-[600px]:w-64 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search quote #, customer, title, status..." className="app-input pl-9" />
          </div>
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 min-[900px]:w-auto min-[900px]:flex-nowrap">
          <div className="w-full min-[600px]:w-44 min-[1200px]:w-48 min-w-0">
            <select aria-label="Filter by quote status" value={statusFilter} onChange={e => setStatusFilter(e.target.value as any)} className="app-input">
              <option value="all">All statuses</option><option value="draft">Draft</option><option value="sent">Sent</option><option value="accepted">Accepted</option><option value="rejected">Rejected</option><option value="expired">Expired</option><option value="converted">Converted to Invoice</option><option value="converted_to_sales_order">Converted to SO</option>
            </select>
          </div>
          <div className="w-full min-[600px]:w-40 min-[1200px]:w-44 min-w-0">
            <select aria-label="Filter by quote line mix" value={mixFilter} onChange={e => setMixFilter(e.target.value as any)} className="app-input">
              <option value="all">All line mixes</option><option value="stock">Has stock lines</option><option value="custom_print">Has custom print lines</option><option value="deposit">Has deposit terms</option>
            </select>
          </div>
          <div className="w-full min-[600px]:w-36 min-w-0">
            <select aria-label="Sort quotes" value={`${sortKey}:${sortDir}`} onChange={e => { const [k, d] = e.target.value.split(':'); setSortKey(k as any); setSortDir(d as any); }} className="app-input">
              <option value="date:desc">Newest</option><option value="date:asc">Oldest</option><option value="quote_number:asc">Quote # A-Z</option><option value="quote_number:desc">Quote # Z-A</option><option value="customer:asc">Customer A-Z</option><option value="total:desc">Total high-low</option><option value="total:asc">Total low-high</option><option value="status:asc">Status</option>
            </select>
          </div>
          {(search || statusFilter !== 'all' || mixFilter !== 'all') && (
            <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => { setSearch(''); setStatusFilter('all'); setMixFilter('all'); }}>
              Reset filters
            </Button>
          )}
        </div>
      </div>
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      <SendDocumentModal
        open={Boolean(sendTarget)}
        onClose={() => setSendTarget(null)}
        document={
          sendTarget
            ? {
                sourceModule: 'quote_list',
                documentType: 'Quotation',
                documentKind: 'quote',
                documentId: sendTarget.id,
                documentNumber: sendTarget.quote_number,
                title: sendTarget.title,
                customerId: sendTarget.customer_id,
                recipientName: sendTarget.customer_name || undefined,
                amountLabel: formatCurrency(Number(sendTarget.total || 0), currency),
                statusLabel: statusLabel(sendTarget.status),
                dateLabel: sendTarget.valid_until ? String(sendTarget.valid_until).slice(0, 10) : undefined,
                summaryText: [
                  `Quotation ${sendTarget.quote_number} (${sendTarget.title})`,
                  sendTarget.valid_until ? `Valid until: ${String(sendTarget.valid_until).slice(0, 10)}` : null,
                ]
                  .filter(Boolean)
                  .join('\n'),
                onCustomSend: async () => {
                  await handleListSendDispatch(sendTarget);
                },
              }
            : null
        }
      />

      <ContentReveal
        loading={detailLoading || (loading && quotes.length === 0)}
        fallback={
          detailLoading
            ? <LoadingState label="Opening quotation..." rows={3} />
            : <LoadingState label="Loading quotes..." />
        }
        revealKey={`${statusFilter}-${mixFilter}`}
      >
      {quotes.length === 0 ? (
          <EmptyState
            title="No quotes yet"
            description="Create a commercial quotation, send it to the customer, then convert it to a sales order or invoice."
            icon={<FileText className="h-5 w-5" />}
            action={<Button type="button" variant="primary" onClick={() => { setQuotePrefill(null); setShowForm(true); }} icon={<Plus className="h-3.5 w-3.5" />}>Create first quotation</Button>}
          />
      ) : visibleQuotes.length === 0 ? (
          <EmptyState
            title="No quotes match the active filters"
            description="Clear or adjust the search text, status, or line mix filter."
            icon={<FileText className="h-5 w-5" />}
            action={<Button type="button" variant="secondary" size="sm" onClick={() => { setSearch(''); setStatusFilter('all'); setMixFilter('all'); }}>Reset filters</Button>}
          />
      ) : (
        <div className="responsive-table-shell">
          <div className="rt-card-view" data-rt-view="cards">
            <ResponsiveCardSortBar
              sortOptions={[
                { value: 'date', label: 'Date', defaultDir: 'desc' },
                { value: 'total', label: 'Total', defaultDir: 'desc' },
                { value: 'customer', label: 'Customer', defaultDir: 'asc' },
                { value: 'quote_number', label: 'Quote #', defaultDir: 'asc' },
                { value: 'status', label: 'Status', defaultDir: 'asc' },
              ]}
              sortKey={sortKey}
              sortDir={sortDir}
              onSortChange={(k, d) => {
                setSortKey(k as any);
                setSortDir(d);
              }}
              sortLabel="Sort quotes"
              selectAll={{
                checked: allVisibleQuotesSelected,
                onToggle: () => {
                  const on = !allVisibleQuotesSelected;
                  setSelectedIds(prev => {
                    const n = { ...prev };
                    visibleQuotes.forEach(q => { n[q.id] = on; });
                    return n;
                  });
                },
                label: 'Select all quotes',
              }}
            />
            <div>
              {visibleQuotes.map(q => {
                const isHighlighted = highlightedQuoteId === q.id;
                const mixLabel = [q.has_stock ? 'stock' : null, q.has_custom_print ? 'custom' : null, q.has_deposit ? 'deposit' : null]
                  .filter(Boolean)
                  .join(', ');
                const validShort = formatShortCardDate(q.valid_until);
                const createdShort = formatShortCardDate(q.created_at);
                const dateLabel = validShort
                  ? `Valid until ${validShort}`
                  : createdShort
                    ? `Created ${createdShort}`
                    : null;
                const statusToneClass =
                  q.status === 'accepted' || q.status === 'converted' || q.status === 'converted_to_sales_order'
                    ? 'font-medium text-emerald-700 dark:text-emerald-400'
                    : q.status === 'declined' || q.status === 'expired'
                      ? 'font-medium text-rose-600 dark:text-rose-400'
                      : q.status === 'sent'
                        ? 'font-medium text-brand-700 dark:text-brand-400'
                        : 'font-medium text-slate-600 dark:text-slate-300';

                return (
                  <ResponsiveTableCard
                    key={q.id}
                    row={q}
                    rowKey={q.id}
                    recordId={`quote-card-${q.id}`}
                    highlighted={isHighlighted}
                    selected={!!selectedIds[q.id]}
                    onToggleSelect={() => setSelectedIds(p => ({ ...p, [q.id]: !p[q.id] }))}
                    selectLabel={`Select ${q.quote_number}`}
                    muted={q.status === 'declined'}
                    title={q.customer_name || '—'}
                    amount={formatCurrency(Number(q.total), currency)}
                    status={<span className={`capitalize ${statusToneClass}`}>{statusLabel(q.status)}</span>}
                    meta={dateLabel}
                    details={{
                      title: q.customer_name || '—',
                      subtitle: q.quote_number,
                      amount: formatCurrency(Number(q.total), currency),
                      status: <span className={`capitalize ${statusToneClass}`}>{statusLabel(q.status)}</span>,
                      fields: [
                        { label: 'Quote #', value: q.quote_number, mono: true },
                        ...(q.title ? [{ label: 'Title', value: q.title }] : []),
                        ...(createdShort ? [{ label: 'Created', value: createdShort }] : []),
                        ...(validShort ? [{ label: 'Valid until', value: validShort }] : []),
                        ...(mixLabel ? [{ label: 'Line mix', value: mixLabel }] : []),
                      ],
                      actions: (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canWrite && q.status === 'draft' && <button type="button" disabled={rowBusyId === q.id} onClick={() => { setSheetDetails(null); setSendTarget(q); }} className="px-2.5 py-1.5 rounded bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300 text-xs font-semibold">Send</button>}
                          {canWrite && q.status === 'sent' && <button type="button" disabled={rowBusyId === q.id} onClick={() => { setSheetDetails(null); setSendTarget(q); }} className="px-2.5 py-1.5 rounded bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300 text-xs font-semibold">Resend</button>}
                          {canWrite && ['sent', 'accepted'].includes(q.status) && canConvertInvoice && <button type="button" disabled={rowBusyId === q.id} onClick={() => { setSheetDetails(null); void rowConvertToInvoice(q.id); }} className="px-2.5 py-1.5 rounded bg-violet-50 text-violet-700 dark:bg-violet-900/20 dark:text-violet-300 text-xs font-semibold">Convert to Invoice</button>}
                          {canWrite && ['sent', 'accepted'].includes(q.status) && <button type="button" disabled={rowBusyId === q.id} onClick={() => { setSheetDetails(null); void rowConvertToSalesOrder(q.id); }} className="px-2.5 py-1.5 rounded bg-teal-50 text-teal-700 dark:bg-teal-900/20 dark:text-teal-300 text-xs font-semibold">Convert to SO</button>}
                          {q.status === 'converted_to_sales_order' && <button type="button" onClick={() => { setSheetDetails(null); if (q.sales_order_id) openSalesOrderRecord(Number(q.sales_order_id)); setCurrentView('sales-orders'); }} className="px-2.5 py-1.5 rounded bg-teal-50 text-teal-700 dark:bg-teal-900/20 dark:text-teal-300 text-xs font-semibold">Open SO</button>}
                          {canWrite && ['draft', 'sent', 'declined', 'expired'].includes(q.status) && <button type="button" onClick={() => { setSheetDetails(null); void handleDelete(q.id).catch(() => undefined); }} className="px-2.5 py-1.5 rounded text-rose-600 text-xs font-semibold">Delete</button>}
                        </div>
                      ),
                      onOpenFull: () => {
                        setHighlightedQuoteId(null);
                        void openQuote(q.id);
                      },
                      openFullLabel: 'Open quotation',
                    }}
                    onOpenSheet={(details, triggerEl) => {
                      sheetTriggerRef.current = triggerEl;
                      setSheetDetails(details);
                    }}
                  />
                );
              })}
            </div>
          </div>

          <div className="rt-desktop-view overflow-x-auto" data-rt-view="table">
            <table className="data-table">
              <thead>
              <tr>
                <th className="w-8"><input type="checkbox" checked={visibleQuotes.length > 0 && visibleQuotes.every(q => selectedIds[q.id])} onChange={e => { const on = e.target.checked; setSelectedIds(prev => { const n = { ...prev }; visibleQuotes.forEach(q => { n[q.id] = on; }); return n; }); }} /></th>
                {([['quote_number', 'Number'], ['date', 'Date'], ['customer', 'Customer'], ['total', 'Total'], ['status', 'Status']]).map(([k, label]) => (
                  <th key={k} className={k === 'total' ? 'text-right cursor-pointer' : 'text-left cursor-pointer'} onClick={() => { if (sortKey === k) setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortKey(k as any); setSortDir(k === 'total' || k === 'date' ? 'desc' : 'asc'); } }}>
                    {label}{sortKey === k ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </th>
                ))}
                <th className="hidden min-[900px]:table-cell text-left">Mix</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleQuotes.map(q => {
                const isHighlighted = highlightedQuoteId === q.id;
                return (
                <tr
                  key={q.id}
                  data-record-id={`quote-${q.id}`}
                  data-highlighted={isHighlighted ? 'true' : undefined}
                  className={`cursor-pointer ${
                    isHighlighted
                      ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80'
                      : ''
                  }`}
                  onClick={() => {
                    setHighlightedQuoteId(null);
                    void openQuote(q.id);
                  }}
                  onDoubleClick={e => e.stopPropagation()}
                  data-testid={`quote-row-${q.id}`}
                >
                  <td className="align-top" onClick={e => e.stopPropagation()}><input type="checkbox" checked={!!selectedIds[q.id]} onChange={e => setSelectedIds(p => ({ ...p, [q.id]: e.target.checked }))} /></td>
                  <td>
                    <RecordNumberLink
                      number={q.quote_number}
                      title={`Open quotation ${q.quote_number}`}
                      onClick={() => {
                        setHighlightedQuoteId(null);
                        void openQuote(q.id);
                      }}
                    />
                  </td>
                  <td className="text-slate-500">{q.created_at ? String(q.created_at).slice(0, 10) : (q.valid_until || '—')}</td>
                  <td>{q.customer_name || '—'}</td>
                  <td className="text-right tabular-nums font-mono">{formatCurrency(Number(q.total), currency)}</td>
                  <td><span className={`rounded-full px-2 py-0.5 text-2xs font-bold capitalize ${STATUS_TONE[q.status] || ''}`}>{statusLabel(q.status)}</span></td>
                  <td className="hidden min-[900px]:table-cell text-2xs text-slate-500">{[q.has_stock ? 'stock' : null, q.has_custom_print ? 'custom' : null, q.has_deposit ? 'deposit' : null].filter(Boolean).join(', ') || '—'}</td>
                  <td className="text-right">
                    <div className="flex flex-wrap items-center justify-end gap-1.5" onClick={e => e.stopPropagation()}>
                      <button type="button" onClick={() => void openQuote(q.id)} className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-2xs font-semibold">View</button>
                      {canWrite && q.status === 'draft' && <button type="button" disabled={rowBusyId === q.id} onClick={() => setSendTarget(q)} className="px-2 py-1 rounded bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300 text-2xs font-semibold">Send</button>}
                      {canWrite && q.status === 'sent' && <button type="button" disabled={rowBusyId === q.id} onClick={() => setSendTarget(q)} className="px-2 py-1 rounded bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300 text-2xs font-semibold">Resend</button>}
                      {canWrite && ['sent', 'accepted'].includes(q.status) && canConvertInvoice && <button type="button" disabled={rowBusyId === q.id} onClick={() => void rowConvertToInvoice(q.id)} className="px-2 py-1 rounded bg-violet-50 text-violet-700 dark:bg-violet-900/20 dark:text-violet-300 text-2xs font-semibold">Convert to Invoice</button>}
                      {canWrite && ['sent', 'accepted'].includes(q.status) && <button type="button" title="Convert to Sales Order" disabled={rowBusyId === q.id} onClick={() => void rowConvertToSalesOrder(q.id)} className="px-2 py-1 rounded bg-teal-50 text-teal-700 dark:bg-teal-900/20 dark:text-teal-300 text-2xs font-semibold">Convert to SO</button>}
                      {q.status === 'converted_to_sales_order' && <button type="button" onClick={() => { if (q.sales_order_id) openSalesOrderRecord(Number(q.sales_order_id)); setCurrentView('sales-orders'); }} className="px-2 py-1 rounded bg-teal-50 text-teal-700 dark:bg-teal-900/20 dark:text-teal-300 text-2xs font-semibold">Open SO</button>}
                      {canWrite && ['draft', 'sent', 'declined', 'expired'].includes(q.status) && <button type="button" onClick={() => void handleDelete(q.id).catch(() => undefined)} className="px-2 py-1 rounded text-rose-600 text-2xs font-semibold">Delete</button>}
                      <RowActionMenu items={rowMenuItems(q)} label={`Actions for ${q.quote_number}`} />
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
          </div>

          <ResponsiveDetailSheet
            open={Boolean(sheetDetails)}
            details={sheetDetails}
            onClose={() => {
              setSheetDetails(null);
              window.setTimeout(() => sheetTriggerRef.current?.focus(), 0);
            }}
          />
        </div>
      )}
      </ContentReveal>
      </div>
        </>
      )}

      {/* Mounted at view level so Duplicate can open it from both the list
          row menu and the details workspace. */}
      <NewInvoiceModal
        mode="quote"
        open={showForm}
        quotePrefill={quotePrefill}
        onClose={() => {
          setShowForm(false);
          setQuotePrefill(null);
          // Reload so a quotation just created via the shared New Invoice modal
          // appears in the quotation list.
          void load();
        }}
      />
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Quotations"
          moduleName="quotations"
          entityType={detail?.quote?.id ? 'quote' : undefined}
          entityId={detail?.quote?.id}
          context={detail?.quote?.id ? `Quote ${detail.quote.quote_number || `#${detail.quote.id}`}` : 'Quotations Workspace'}
          suggestions={[
            'Analyze sales profitability by customer',
            'Check paper inventory before quoting large print runs',
            'Compare quotation conversion and margin trends',
          ]}
        />
      </div>
    </PageShell>
  );
};
