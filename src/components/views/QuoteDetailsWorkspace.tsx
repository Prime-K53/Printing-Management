import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import { quoteApi, ApiQuoteDetail, ApiQuoteVersion } from '../../services/quoteApi';
import { requestJson } from '../../services/http';
import {
  openAdvanceRecord,
  openCustomerRecord,
  openInvoiceRecord,
  openSalesOrderRecord,
} from '../../services/recordNavigation';
import { RecordCustomerAdvanceModal } from '../modals/RecordCustomerAdvanceModal';
import { appDialog } from '../../design-system';
import { MobileRecordCard, Panel } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  TransactionAuditTimeline,
  useTransactionAudit,
} from '../../transaction-interaction';
import type { TransactionRef } from '../../transaction-interaction';
import { openQuotationPreview, downloadQuotationPdf } from './quotationDocument';
import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import {
  LineEditor,
  emptyLine,
  STATUS_TONE,
  statusLabel,
  shortDate,
  LineDraft,
} from './quoteEditorParts';
import {
  ArrowLeft,
  Ban,
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  History,
  Link2,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Printer,
  Receipt,
  RefreshCw,
  Send,
  ShoppingCart,
  Trash2,
  User,
  Wallet,
} from 'lucide-react';

/**
 * Quotation Details Workspace — the dedicated, single-record experience opened
 * by clicking a quotation row. It replaces the old inline detail modal:
 * document header, authoritative customer/commercial data, versioned line items
 * with the exact-money breakdown, status-aware lifecycle actions (enforced
 * backend-side), revision history, the shared audit timeline, and links to the
 * customer / converted invoice / sales order.
 */

export interface QuoteDetailsWorkspaceProps {
  detail: ApiQuoteDetail;
  /** Open straight into the revision editor (Edit action from the list menu). */
  initialEdit?: boolean;
  onBack: () => void;
  /** Receive the refreshed detail after any successful mutation. */
  onUpdated: (detail: ApiQuoteDetail) => Promise<void> | void;
  /** Reload the list view (parent owns list state). */
  reloadList: () => Promise<void>;
  /** Parent-owned delete (confirm + clear selection + reload). */
  onDelete: (id: number) => Promise<void>;
  /** Open the creation modal pre-filled from this quotation (Duplicate). */
  onDuplicate?: (detail: ApiQuoteDetail) => void;
  /** Inventory catalogue for the revision editor (stock/print/BOM picking). */
  catalogItems?: any[];
}

/** Friendly labels for the audit actions this module writes. */
const AUDIT_LABELS: Record<string, string> = {
  'quote.create': 'Created',
  'quote.add_version': 'Revised',
  'quote.status_change': 'Status changed',
  'quote.approve': 'Accepted',
  'quote.reject': 'Declined',
  'quote.convert': 'Converted to invoice',
  'quote.resend': 'Resent',
  'quote.renew': 'Renewed',
  'quote.duplicate': 'Duplicated',
  'quote.update_commercial': 'Commercial terms updated',
  QUOTE_DELETED: 'Deleted',
};

function formatAuditAction(log: any): string {
  const label = AUDIT_LABELS[log.action] || log.action;
  const nv = log.newValues || {};
  if (log.action === 'quote.status_change' && nv.status) {
    return `Status changed to ${statusLabel(String(nv.status))}`;
  }
  if (log.action === 'quote.add_version' && (nv.version ?? nv.versionNo)) {
    return `Revised to v${nv.version ?? nv.versionNo}`;
  }
  if (log.action === 'quote.convert' && nv.invoiceId) {
    return `Converted to invoice #${nv.invoiceId}`;
  }
  if (log.action === 'quote.duplicate' && nv.quoteNumber) {
    return `Duplicated as ${nv.quoteNumber}`;
  }
  return label;
}

const EDITABLE_STATUSES = ['draft', 'sent', 'accepted'];
const DELETEABLE_STATUSES = ['draft', 'sent', 'declined', 'expired'];

export const QuoteDetailsWorkspace: React.FC<QuoteDetailsWorkspaceProps> = ({
  detail,
  initialEdit = false,
  onBack,
  onUpdated,
  reloadList,
  onDelete,
  onDuplicate,
  catalogItems = [],
}) => {
  const { companyProfile, triggerShortcutNotice, openPrimePreview, setCurrentView } = useAccounting();
  const { hasPermission } = useAuth();
  const { width: viewportWidth } = useResponsiveHeader();
  const isMobileView = viewportWidth < 768;
  const currency = companyProfile.currency || 'K';

  const q = detail.quote;
  const canWrite = hasPermission('estimates:write');
  const canConvertInvoice = hasPermission('invoices:write');
  const canCreateAdvance = hasPermission('customer_advances:create');
  const canReadAudit = hasPermission('audit:read');
  const canReadTransportReserve = hasPermission('transport_reserve:read');
  const [advanceModalOpen, setAdvanceModalOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [versionNo, setVersionNo] = useState<number>(q.current_version);
  const [showRevisionForm, setShowRevisionForm] = useState(initialEdit && canWrite);
  const [sendMode, setSendMode] = useState<'send' | 'resend' | null>(null);
  const [newVersionLines, setNewVersionLines] = useState<LineDraft[]>([emptyLine()]);
  const [revDiscountMode, setRevDiscountMode] = useState<'K' | '%'>('K');
  const [revDiscountValue, setRevDiscountValue] = useState('');
  const [revOtherCharges, setRevOtherCharges] = useState('');
  const [showCommercialForm, setShowCommercialForm] = useState(false);
  const [commercialForm, setCommercialForm] = useState({
    paymentTerms: '',
    deliveryTerms: '',
    internalNotes: '',
  });

  const seedRevisionDraft = (ver: ApiQuoteVersion | null) => {
    const vLines = ver?.lines || [];
    setNewVersionLines(
      vLines.length > 0
        ? vLines.map(l => ({
            description: l.description || '',
            quantity: String(l.quantity ?? '1'),
            rate: String(l.rate ?? '0'),
            taxable: l.taxable !== false,
            unitCost: l.unitCost != null ? String(l.unitCost) : '',
            itemId: l.itemId ?? null,
            variantId: l.variantId ?? null,
            variantName: l.variantName ?? null,
            fulfillmentType: l.fulfillmentType,
            bomComponentCount: l.bomComponentCount,
            depositPercent: l.depositPercent != null ? String(l.depositPercent) : '0',
            preDeliveryInvoiceAllowed: Boolean(l.preDeliveryInvoiceAllowed),
            printSpec: (l.printSpec as any) || {},
          }))
        : [emptyLine()]
    );
    const vDiscType = ver?.discount_type ?? null;
    const vDiscVal =
      vDiscType === 'percent'
        ? Number(ver?.discount_value ?? 0)
        : Number(ver?.discount_value ?? ver?.discount_amount ?? 0);
    setRevDiscountMode(vDiscType === 'percent' ? '%' : 'K');
    setRevDiscountValue(vDiscVal > 0 ? String(vDiscVal) : '');
    const vOther = Number(ver?.other_charges ?? 0);
    setRevOtherCharges(vOther > 0 ? String(vOther) : '');
  };

  // Reset per-record UI state when a different quotation is opened (action
  // refreshes reuse the same id and must keep the selected version).
  useEffect(() => {
    const initialVer =
      detail.versions.find(v => v.version_no === detail.quote.current_version) ||
      detail.versions[detail.versions.length - 1] ||
      null;
    setVersionNo(detail.quote.current_version);
    setShowRevisionForm(Boolean(initialEdit));
    setSendMode(null);
    if (initialEdit && initialVer) {
      seedRevisionDraft(initialVer);
    } else {
      setNewVersionLines([emptyLine()]);
      setRevDiscountMode('K');
      setRevDiscountValue('');
      setRevOtherCharges('');
    }
    setShowCommercialForm(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.quote.id]);

  useEffect(() => {
    setCommercialForm({
      paymentTerms: q.payment_terms || '',
      deliveryTerms: q.delivery_terms || '',
      internalNotes: q.internal_notes || '',
    });
  }, [q.id, q.payment_terms, q.delivery_terms, q.internal_notes]);

  const selectedVersion: ApiQuoteVersion | null =
    detail.versions.find(v => v.version_no === versionNo) ||
    detail.versions.find(v => v.version_no === q.current_version) ||
    detail.versions[detail.versions.length - 1] ||
    null;

  const today = new Date().toISOString().slice(0, 10);
  const validityExpired = Boolean(
    q.valid_until && q.valid_until < today && !['accepted', 'converted', 'converted_to_sales_order'].includes(q.status)
  );

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err: any) {
      setError(err?.message || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  // ── Lifecycle actions (backend enforces the transition matrix) ──────────

  const handleStatus = (status: string) =>
    run(async () => {
      if (status === 'declined') {
        const ok = await appDialog.confirm({
          title: 'Decline quotation',
          message: `Decline ${q.quote_number}? The customer will no longer be able to accept it.`,
          confirmLabel: 'Decline',
          destructive: true,
        });
        if (!ok) return;
      }
      const updated = await quoteApi.setStatus(q.id, status);
      await onUpdated(updated);
      await reloadList();
      triggerShortcutNotice(`Quotation ${q.quote_number} marked ${statusLabel(status)}`);
    });

  const handleSendViaModal = async () => {
    if (sendMode === 'resend') {
      const updated = await quoteApi.resend(q.id);
      await onUpdated(updated);
      await reloadList();
      triggerShortcutNotice(`Quotation ${q.quote_number} resent`);
      return;
    }
    const updated = await quoteApi.setStatus(q.id, 'sent');
    await onUpdated(updated);
    await reloadList();
    triggerShortcutNotice(`Quotation ${q.quote_number} marked ${statusLabel('sent')}`);
  };

  const handleRenew = () =>
    run(async () => {
      const updated = await quoteApi.renew(q.id);
      await onUpdated(updated);
      await reloadList();
      triggerShortcutNotice(`Quotation ${q.quote_number} renewed — new validity window`);
    });

  // Duplicate does not create anything yet: the parent opens the creation
  // modal pre-filled from this quotation so lines/customer can be adjusted.
  const handleDuplicate = () => onDuplicate?.(detail);

  // Conversion is only offered once the quotation has been sent — never from
  // draft. The backend only converts `accepted` quotes, so a merely-sent
  // quote is marked accepted first; the audit trail records both steps.
  const ensureAcceptedForConvert = async () => {
    if (q.status === 'sent') {
      await quoteApi.setStatus(q.id, 'accepted');
    }
  };

  const handleConvert = () =>
    run(async () => {
      const ok = await appDialog.confirm({
        title: 'Convert to invoice',
        message: q.status === 'sent'
          ? `Create an invoice from ${q.quote_number}? The quotation will be marked accepted and locked against further edits.`
          : `Create an invoice from ${q.quote_number}? The quotation will be locked against further edits.`,
        confirmLabel: 'Convert',
      });
      if (!ok) return;
      await ensureAcceptedForConvert();
      const res = await quoteApi.convert(q.id);
      const refreshed = await quoteApi.get(q.id);
      await onUpdated(refreshed);
      await reloadList();
      triggerShortcutNotice(
        res?.idempotentReplay
          ? `Already converted — linked to invoice ${(res.invoice as any)?.invoiceNumber || ''}`
          : `Quotation ${q.quote_number} converted to invoice ${(res.invoice as any)?.invoiceNumber || ''}`
      );
      if (res?.invoice?.id) {
        // Preview through the backend document model: the convert response
        // is the raw ApiInvoice shape (lines, invoiceDate), which the PDF
        // validator/renderer reject (they require mapped `items`).
        try {
          const raw = await documentsApi.getDocumentPreview('invoice', Number(res.invoice.id));
          const mapped = mapPreviewModelToPrimeDoc(mapApiPreviewToModel(raw, currency));
          if (mapped) {
            openPrimePreview(mapped.type, mapped.data, `Invoice ${(res.invoice as any)?.invoiceNumber || ''}`);
          }
        } catch {
          triggerShortcutNotice('Invoice created, but its preview could not be loaded. Open it from Invoices to preview or print.', 'error');
        }
      }
    });

  const handleConvertToSalesOrder = () =>
    run(async () => {
      const ok = await appDialog.confirm({
        title: 'Convert to sales order',
        message: q.status === 'sent'
          ? `Create a sales order from ${q.quote_number}? The quotation will be marked accepted and locked against further edits.`
          : `Create a sales order from ${q.quote_number}? The quotation will be locked against further edits.`,
        confirmLabel: 'Convert',
      });
      if (!ok) return;
      await ensureAcceptedForConvert();
      const res = await quoteApi.convertToSalesOrder(q.id);
      const so = (res as any)?.salesOrder;
      const refreshed = await quoteApi.get(q.id);
      await onUpdated(refreshed);
      await reloadList();
      triggerShortcutNotice(`Converted to Sales Order ${so?.salesOrderNumber || ''}`);
      if (so?.id) {
        openSalesOrderRecord(Number(so.id));
        setCurrentView('sales-orders');
      }
    });

  const handleConvertAndComplete = () =>
    run(async () => {
      const ok = await appDialog.confirm({
        title: 'Convert & complete sale',
        message:
          q.status === 'sent'
            ? `Convert ${q.quote_number} into a confirmed Sales Order, prepared Delivery Note, and Invoice in one step? The quotation will be marked accepted and locked.`
            : `Convert ${q.quote_number} into a confirmed Sales Order, prepared Delivery Note, and Invoice in one step?`,
        confirmLabel: 'Convert & Complete Sale',
      });
      if (!ok) return;
      const res = await quoteApi.convertAndComplete(q.id);
      const so = (res as any)?.salesOrder;
      const inv = (res as any)?.invoice;
      const dn = (res as any)?.deliveryNote;
      const refreshed = await quoteApi.get(q.id);
      await onUpdated(refreshed);
      await reloadList();
      const parts = [
        so?.salesOrderNumber ? `SO ${so.salesOrderNumber}` : null,
        dn?.deliveryNumber ? `DN ${dn.deliveryNumber} (Prepared)` : null,
        inv?.invoiceNumber ? `Invoice ${inv.invoiceNumber}` : null,
      ].filter(Boolean);
      triggerShortcutNotice(
        parts.length > 0 ? `Sale completed — ${parts.join(' · ')}` : `Sale completed for ${q.quote_number}`
      );
      if (inv?.id) {
        try {
          const raw = await documentsApi.getDocumentPreview('invoice', Number(inv.id));
          const mapped = mapPreviewModelToPrimeDoc(mapApiPreviewToModel(raw, currency));
          if (mapped) {
            openPrimePreview(mapped.type, mapped.data, `Invoice ${inv.invoiceNumber || ''}`);
          }
        } catch {
          if (so?.id) {
            openSalesOrderRecord(Number(so.id));
            setCurrentView('sales-orders');
          }
        }
      } else if (so?.id) {
        openSalesOrderRecord(Number(so.id));
        setCurrentView('sales-orders');
      }
    });

  // ── Revision editing ─────────────────────────────────────────────────────

  const updateVersionLine = (idx: number, patch: Partial<LineDraft>) =>
    setNewVersionLines(prev => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));

  const draftTotal = (ls: LineDraft[]) => {
    const gross = ls.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.rate) || 0), 0);
    const taxableGross = ls.reduce(
      (s, l) => s + (l.taxable === false ? 0 : (Number(l.quantity) || 0) * (Number(l.rate) || 0)),
      0
    );
    const rawDisc = Math.max(0, Number(revDiscountValue) || 0);
    const disc =
      rawDisc <= 0
        ? 0
        : Math.min(gross, revDiscountMode === '%' ? (gross * Math.min(100, rawDisc)) / 100 : rawDisc);
    const other = Math.max(0, Number(revOtherCharges) || 0);
    const net = Math.max(0, gross - disc + other);
    // Discount (and other charges) apply pro-rata; only the taxable share is taxed.
    const taxableNet = gross > 0 ? Math.max(0, (net * taxableGross) / gross) : 0;
    const taxRate = Number(q.tax_rate || 0) / 100;
    return net + taxableNet * Math.max(0, taxRate);
  };

  const draftGross = newVersionLines.reduce(
    (s, l) => s + (Number(l.quantity) || 0) * (Number(l.rate) || 0),
    0
  );
  const revDiscountExceedsSubtotal =
    revDiscountMode === 'K' && (Number(revDiscountValue) || 0) > draftGross && draftGross > 0;

  const handleAddVersion = (e: React.FormEvent) => {
    e.preventDefault();
    if (revDiscountExceedsSubtotal) {
      setError('Revision discount cannot exceed the subtotal.');
      return;
    }
    run(async () => {
      const rawDisc = Math.max(0, Number(revDiscountValue) || 0);
      const other = Math.max(0, Number(revOtherCharges) || 0);
      const updated = await quoteApi.addVersion(q.id, {
        discountType: rawDisc > 0 ? (revDiscountMode === '%' ? 'percent' : 'amount') : null,
        discountValue: rawDisc > 0 ? String(revDiscountMode === '%' ? Math.min(100, rawDisc) : rawDisc) : 0,
        otherCharges: other,
        lines: newVersionLines.map(l => ({
          description: l.description,
          quantity: l.quantity,
          rate: l.rate,
          taxable: l.taxable !== false,
          unitCost: l.unitCost !== undefined && String(l.unitCost).trim() !== '' ? l.unitCost : undefined,
          itemId: l.itemId ?? null,
          variantId: l.variantId ?? null,
          variantName: l.variantName ?? null,
          depositPercent: l.depositPercent || 0,
          preDeliveryInvoiceAllowed: Boolean(l.preDeliveryInvoiceAllowed) || Number(l.depositPercent || 0) > 0,
          printSpec: l.printSpec || null,
        })),
      });
      await onUpdated(updated);
      setVersionNo(updated.quote.current_version);
      setShowRevisionForm(false);
      setNewVersionLines([emptyLine()]);
      setRevDiscountMode('K');
      setRevDiscountValue('');
      setRevOtherCharges('');
      await reloadList();
      triggerShortcutNotice(`Quote revised to v${updated.quote.current_version}`);
    });
  };

  // ── Commercial information ───────────────────────────────────────────────

  const handleCommercialSave = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      const updated = await quoteApi.updateCommercial(q.id, {
        paymentTerms: commercialForm.paymentTerms,
        deliveryTerms: commercialForm.deliveryTerms,
        internalNotes: commercialForm.internalNotes,
      });
      await onUpdated(updated);
      setShowCommercialForm(false);
      triggerShortcutNotice('Commercial information updated');
    });
  };

  // ── Print / download (authoritative server snapshot) ────────────────────

  const docDeps = { openPrimePreview, currency, companyProfile };
  const handlePrint = () => run(() => openQuotationPreview(docDeps, q.id));
  const handleDownload = () =>
    run(async () => {
      const fileName = await downloadQuotationPdf(docDeps, q.id);
      triggerShortcutNotice(`Downloaded ${fileName}`);
    });

  // ── Activity timeline (existing audit infrastructure) ────────────────────

  const auditRef = useMemo<TransactionRef>(
    () => ({ id: q.id, number: q.quote_number, moduleKey: 'quotes', entityType: 'quotation', status: q.status }),
    [q.id, q.quote_number, q.status]
  );

  const auditLoader = useCallback(async (ref: TransactionRef) => {
    const data = await requestJson<any>(`/api/audit/logs?limit=200`);
    const rows = (data.logs || []).filter(
      (l: any) => l.tableName === 'quotes' && String(l.recordId) === String(ref.id)
    );
    return rows.map((l: any) => ({
      id: l.id,
      occurredAt: l.occurredAt,
      actorUsername: l.actorUsername,
      action: formatAuditAction(l),
      tableName: l.tableName,
      recordId: l.recordId,
      source: l.source,
      newValues: l.newValues,
    }));
  }, []);

  const audit = useTransactionAudit(canReadAudit ? auditLoader : undefined, auditRef);
  const auditNotice = canReadAudit
    ? audit.notice
    : 'Viewing the activity timeline requires permission to read audit logs.';

  // ── Navigation helpers ───────────────────────────────────────────────────

  const gotoCustomer = () => {
    openCustomerRecord(q.customer?.id ?? q.customer_id);
    setCurrentView('customers');
  };
  const gotoInvoice = () => {
    if (!q.invoice_id) return;
    openInvoiceRecord(q.invoice_id);
    setCurrentView('invoices');
  };

  const handlePrintAdvanceReceipt = (advanceId: number, advanceNumber: string) =>
    run(async () => {
      const raw = await documentsApi.getDocumentPreview('advance_payment_receipt', advanceId);
      const model = mapApiPreviewToModel(raw);
      const mapped = mapPreviewModelToPrimeDoc(model);
      if (!mapped) {
        triggerShortcutNotice('Advance receipt template could not be mapped.', 'error');
        return;
      }
      openPrimePreview(mapped.type, mapped.data, `Advance Payment Receipt ${advanceNumber}`);
    });

  const customer = q.customer;
  const customerName = customer?.name || q.customer_name || '—';
  const customerAdvances = detail.customerAdvances || [];
  const isAdvanceEligible = ['accepted', 'converted_to_sales_order'].includes(q.status);

  const statusActions = (
    <div className="flex min-w-0 flex-wrap items-center justify-start gap-2 min-[768px]:justify-end">
      {canWrite && q.status === 'draft' && (
        <button type="button" onClick={() => setSendMode('send')} disabled={busy} className="btn btn-primary">
          <Send className="w-4 h-4" /> Send
        </button>
      )}
      {canWrite && q.status === 'sent' && (
        <>
          <button type="button" onClick={() => handleStatus('accepted')} disabled={busy} className="btn btn-primary">
            <Check className="w-4 h-4" /> Accept
          </button>
          <button type="button" onClick={() => handleStatus('declined')} disabled={busy} className="btn btn-secondary">
            <Ban className="w-4 h-4" /> Decline
          </button>
          <button type="button" onClick={() => setSendMode('resend')} disabled={busy} className="btn btn-secondary">
            <Send className="w-4 h-4" /> Resend
          </button>
        </>
      )}
      {canWrite && EDITABLE_STATUSES.includes(q.status) && (
        <button
          type="button"
          onClick={() => {
            seedRevisionDraft(selectedVersion);
            setShowRevisionForm(true);
          }}
          disabled={busy || showRevisionForm}
          className="btn btn-secondary"
        >
          <Pencil className="w-4 h-4" /> Edit
        </button>
      )}
      {canWrite && ['sent', 'accepted'].includes(q.status) && (
        <>
          {canConvertInvoice && (
            <button type="button" onClick={handleConvert} disabled={busy} className="btn btn-primary">
              <Receipt className="w-4 h-4" /> Convert to Invoice
            </button>
          )}
          <button type="button" onClick={handleConvertToSalesOrder} disabled={busy} className="btn btn-secondary">
            <ShoppingCart className="w-4 h-4" /> Convert to Sales Order
          </button>
          {canConvertInvoice && (
            <button type="button" onClick={handleConvertAndComplete} disabled={busy} className="btn btn-emerald">
              <Check className="w-4 h-4" /> Convert & Complete Sale
            </button>
          )}
        </>
      )}
      {canWrite && q.status === 'expired' && (
        <button type="button" onClick={handleRenew} disabled={busy} className="btn btn-primary">
          <RefreshCw className="w-4 h-4" /> Renew
        </button>
      )}
      {canWrite && onDuplicate && (
        <button type="button" onClick={handleDuplicate} disabled={busy} className="btn btn-secondary">
          <Copy className="w-4 h-4" /> Duplicate
        </button>
      )}
      {q.status === 'converted' && q.invoice_id != null && (
        <button type="button" onClick={gotoInvoice} className="btn btn-secondary">
          <Receipt className="w-4 h-4" /> View linked invoice
        </button>
      )}
      {q.status === 'converted_to_sales_order' && (
        <button
          type="button"
          onClick={() => {
            if (q.sales_order_id) openSalesOrderRecord(Number(q.sales_order_id));
            setCurrentView('sales-orders');
          }}
          className="btn btn-secondary"
        >
          <ShoppingCart className="w-4 h-4" /> Open sales order
        </button>
      )}
      {canWrite && DELETEABLE_STATUSES.includes(q.status) && (
        <button type="button" onClick={() => onDelete(q.id)} disabled={busy} className="btn btn-danger">
          <Trash2 className="w-4 h-4" /> Delete
        </button>
      )}
      {canCreateAdvance && isAdvanceEligible && (
        <button type="button" onClick={() => setAdvanceModalOpen(true)} disabled={busy} className="btn btn-secondary">
          <Wallet className="w-4 h-4" /> Record Advance Payment
        </button>
      )}
      <button type="button" onClick={handlePrint} disabled={busy} className="btn btn-secondary">
        <Printer className="w-4 h-4" /> Print
      </button>
      <button type="button" onClick={handleDownload} disabled={busy} className="btn btn-secondary">
        <Download className="w-4 h-4" /> Download
      </button>
    </div>
  );

  return (
    <div className="flex flex-col gap-3" data-testid="quote-details-workspace">
      {/* ── Document header ─────────────────────────────────────────────── */}
      <div className="surface p-4">
        <div className="flex flex-wrap items-start gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to quotations"
            className="btn btn-secondary shrink-0"
          >
            <ArrowLeft className="w-4 h-4" /> Quotations
          </button>
          {/* Basis + min-width keep the meta readable: with plain flex-1
              (basis 0%) the actions row claims its one-line width first and
              this block is crushed into a narrow wrapping column. */}
          <div className="min-w-0 flex-1 min-[600px]:min-w-[240px]">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[17px] font-semibold leading-tight whitespace-nowrap text-slate-900 dark:text-white">
                {q.quote_number}
              </h1>
              <span className={`rounded-full px-2 py-0.5 text-2xs font-bold capitalize ${STATUS_TONE[q.status] || ''}`}>
                {statusLabel(q.status)}
              </span>
              {q.status === 'converted_to_sales_order' && q.sales_order_id != null && (
                <span className="rounded-full bg-teal-50 px-2 py-0.5 text-2xs font-bold text-teal-700 dark:bg-teal-900/20 dark:text-teal-300">
                  SO #{q.sales_order_id}
                </span>
              )}
              {q.status === 'converted' && q.invoice_number && (
                <span className="rounded-full bg-violet-50 px-2 py-0.5 text-2xs font-bold text-violet-700 dark:bg-violet-900/20 dark:text-violet-300">
                  Invoice {q.invoice_number}
                </span>
              )}
              {validityExpired && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-2xs font-bold text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                  <Clock className="h-3 w-3" /> Validity lapsed
                </span>
              )}
            </div>
            <p className="mt-0.5 text-caption text-slate-600 dark:text-slate-400">
              {q.title} ·{' '}
              <button
                type="button"
                onClick={gotoCustomer}
                className="font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
              >
                {customerName}
              </button>{' '}
              · Valid until {shortDate(q.valid_until)}
            </p>
            <p className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
              Created {shortDate(q.created_at)} by {q.created_by || '—'}
              {q.updated_at ? ` · Last modified ${String(q.updated_at).slice(0, 16).replace('T', ' ')}` : ''}
            </p>
          </div>
          {statusActions}
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-3">
        {/* ── Left column: items, revisions, activity ──────────────────── */}
        <div className="flex flex-col gap-3 min-[900px]:col-span-2">
          <Panel
            title="Quotation items"
            description={`${detail.versions.length} version${detail.versions.length === 1 ? '' : 's'} · viewing v${selectedVersion?.version_no ?? q.current_version}`}
            icon={<FileText className="h-4 w-4" />}
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.versions.map(v => {
                  const active = v.version_no === (selectedVersion?.version_no ?? q.current_version);
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setVersionNo(v.version_no)}
                      aria-pressed={active}
                      aria-label={`View version ${v.version_no}`}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-2xs font-semibold transition-colors ${
                        active
                          ? 'border-brand-600 bg-brand-50 text-brand-700 dark:border-brand-500/50 dark:bg-brand-500/10 dark:text-brand-300'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      v{v.version_no}
                      {v.version_no === q.current_version && (
                        <span className="rounded bg-brand-600 px-1 text-[9px] uppercase tracking-wide text-white">Current</span>
                      )}
                    </button>
                  );
                })}
              </div>
            }
            bodyClassName=""
          >
            {selectedVersion ? (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                  <div className="flex flex-wrap items-center gap-2 text-2xs text-slate-500 dark:text-slate-400">
                    <span className="font-semibold text-slate-600 dark:text-slate-300">Version {selectedVersion.version_no}</span>
                    <span>·</span>
                    <span>{shortDate(selectedVersion.created_at)}</span>
                    <span>·</span>
                    <span>{selectedVersion.lines?.length || 0} line{(selectedVersion.lines?.length || 0) === 1 ? '' : 's'}</span>
                    {selectedVersion.created_by_username && (
                      <>
                        <span>·</span>
                        <span>by {selectedVersion.created_by_username}</span>
                      </>
                    )}
                  </div>
                  <span className="font-mono text-body font-semibold tabular-nums text-slate-900 dark:text-white">
                    {formatCurrency(Number(selectedVersion.total), currency)}
                  </span>
                </div>

                {(() => {
                  const vLines = selectedVersion.lines || [];
                  const showCosts = vLines.some(l => l.unitCost != null);
                  const versionSubtotal = Number(selectedVersion.subtotal || 0);
                  const versionTotalCost = showCosts
                    ? vLines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0)
                    : null;
                  const versionGrossProfit = versionTotalCost != null ? versionSubtotal - versionTotalCost : null;
                  const versionGrossMarginPct =
                    versionGrossProfit != null && versionSubtotal > 0
                      ? (versionGrossProfit / versionSubtotal) * 100
                      : null;
                  return (
                    <>
                      {isMobileView ? (
                        <div className="record-card-list">
                          {vLines.map((l, i) => {
                            const fulfillment = l.fulfillmentType || (l.itemId ? 'stock' : 'custom_print');
                            const spec = l.printSpec as any;
                            const specText = spec
                              ? [spec.paper, spec.substrate, spec.dimensions, spec.sidesOrColors, spec.finishing, spec.artworkProofStatus]
                                  .filter((v: any) => String(v ?? '').trim().length > 0)
                                  .join(' · ')
                              : '';
                            const deposit = Number(l.depositPercent || 0);
                            const bomCount = Number(l.bomComponentCount || 0);
                            const lineUnitCost = l.unitCost != null ? Number(l.unitCost) : null;
                            const lineRate = Number(l.rate || 0);
                            const lineMarginPct =
                              lineUnitCost != null && lineRate > 0 ? ((lineRate - lineUnitCost) / lineRate) * 100 : null;
                            return (
                              <MobileRecordCard
                                key={i}
                                title={`#${i + 1} · ${l.description}`}
                                badge={
                                  <span className={`rounded px-1.5 py-0.5 text-2xs font-semibold ${fulfillment === 'stock' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' : 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300'}`}>
                                    {fulfillment === 'stock' ? 'Stock' : 'Custom Print'}
                                  </span>
                                }
                                amount={formatCurrency(Number(l.amount), currency)}
                                fields={[
                                  { label: 'Qty', value: Number(l.quantity), mono: true },
                                  { label: 'Price', value: formatCurrency(Number(l.rate), currency), mono: true },
                                  ...(showCosts
                                    ? [{ label: 'Unit Cost', value: lineUnitCost != null ? formatCurrency(lineUnitCost, currency) : '—', mono: true }]
                                    : []),
                                  ...(lineMarginPct != null
                                    ? [{ label: 'Margin', value: `${lineMarginPct.toFixed(2)}%`, mono: true }]
                                    : []),
                                ]}
                                details={
                                  specText || deposit > 0 || fulfillment !== 'stock' ? (
                                    <div className="space-y-1 text-2xs">
                                      <div>
                                        {fulfillment === 'stock'
                                          ? 'No BOM required'
                                          : bomCount > 0
                                            ? 'BOM configured'
                                            : 'No BOM defined'}
                                        {deposit > 0 ? ` · Deposit ${deposit}%` : ''}
                                        {l.preDeliveryInvoiceAllowed && deposit <= 0 ? ' · Milestone billing' : ''}
                                      </div>
                                      {specText && <div className="text-slate-500 dark:text-slate-400">{specText}</div>}
                                    </div>
                                  ) : undefined
                                }
                              />
                            );
                          })}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="data-table w-full">
                            <thead>
                              <tr>
                                <th className="w-11">SN</th>
                                <th>Description</th>
                                <th className="text-right">Qty</th>
                                {showCosts && <th className="text-right">Unit Cost</th>}
                                <th className="text-right">Price</th>
                                <th className="text-right">Amount</th>
                              </tr>
                            </thead>
                            <tbody>
                              {vLines.map((l, i) => {
                                const fulfillment = l.fulfillmentType || (l.itemId ? 'stock' : 'custom_print');
                                const spec = l.printSpec as any;
                                const specText = spec
                                  ? [spec.paper, spec.substrate, spec.dimensions, spec.sidesOrColors, spec.finishing, spec.artworkProofStatus]
                                      .filter((v: any) => String(v ?? '').trim().length > 0)
                                      .join(' · ')
                                  : '';
                                const deposit = Number(l.depositPercent || 0);
                                const bomCount = Number(l.bomComponentCount || 0);
                                const lineUnitCost = l.unitCost != null ? Number(l.unitCost) : null;
                                const lineRate = Number(l.rate || 0);
                                const lineMarginPct =
                                  lineUnitCost != null && lineRate > 0 ? ((lineRate - lineUnitCost) / lineRate) * 100 : null;
                                return (
                                  <tr key={i}>
                                    <td className="font-mono text-slate-500">{i + 1}</td>
                                    <td>
                                      <div className="py-0.5 font-medium text-slate-900 dark:text-white">{l.description}</div>
                                      <div className="mt-1 flex flex-wrap items-center gap-1 text-2xs">
                                        <span className={`rounded px-1.5 py-0.5 font-semibold ${fulfillment === 'stock' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' : 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300'}`}>
                                          {fulfillment === 'stock' ? 'Stock' : 'Custom Print'}
                                        </span>
                                        {fulfillment === 'stock' ? (
                                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">No BOM required</span>
                                        ) : (
                                          <span className={`rounded px-1.5 py-0.5 ${bomCount > 0 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'}`}>
                                            {bomCount > 0 ? 'BOM configured' : 'No BOM defined'}
                                          </span>
                                        )}
                                        {lineMarginPct != null && (
                                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono tabular-nums text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                            GM {lineMarginPct.toFixed(2)}%
                                          </span>
                                        )}
                                        {deposit > 0 && (
                                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">Deposit {deposit}%</span>
                                        )}
                                        {l.preDeliveryInvoiceAllowed && deposit <= 0 && (
                                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">Milestone billing</span>
                                        )}
                                        {l.taxable === false && (
                                          <span className="rounded bg-slate-200 px-1.5 py-0.5 font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200">Tax-exempt line</span>
                                        )}
                                      </div>
                                      {specText && <div className="mt-1 text-2xs text-slate-500 dark:text-slate-400">{specText}</div>}
                                    </td>
                                    <td className="text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">{Number(l.quantity)}</td>
                                    {showCosts && (
                                      <td className="text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                        {lineUnitCost != null ? formatCurrency(lineUnitCost, currency) : '—'}
                                      </td>
                                    )}
                                    <td className="text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">{formatCurrency(Number(l.rate), currency)}</td>
                                    <td className="text-right font-mono font-medium tabular-nums text-slate-900 dark:text-white">{formatCurrency(Number(l.amount), currency)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {(selectedVersion.notes || q.notes) && (
                        <div className="border-t border-slate-200 px-4 py-2.5 text-caption text-slate-600 dark:border-white/10 dark:text-slate-300">
                          {selectedVersion.notes || q.notes}
                        </div>
                      )}

                      {/* Exact-money financial breakdown — figures come from the
                          server's immutable version snapshot, never recomputed. */}
                      {(() => {
                        const vGrossSubtotal = Number(selectedVersion.gross_subtotal ?? selectedVersion.subtotal ?? 0);
                        const vDiscountAmount = Number(selectedVersion.discount_amount ?? 0);
                        const vDiscountType = selectedVersion.discount_type ?? null;
                        const vDiscountValue =
                          selectedVersion.discount_value != null ? Number(selectedVersion.discount_value) : null;
                        const vOtherCharges = Number(selectedVersion.other_charges ?? 0);
                        const hasAdjustments = vDiscountAmount > 0 || vOtherCharges > 0;
                        const vDiscountLabel =
                          vDiscountType === 'percent' && vDiscountValue != null && vDiscountValue > 0
                            ? `Discount (${vDiscountValue}%)`
                            : 'Discount';
                        return (
                          <div className="flex justify-end border-t border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
                            <div className="w-full max-w-[320px] space-y-1">
                              <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                                <span>Subtotal</span>
                                <span className="font-mono tabular-nums text-slate-900 dark:text-white">
                                  {formatCurrency(hasAdjustments ? vGrossSubtotal : Number(selectedVersion.subtotal), currency)}
                                </span>
                              </div>
                              {vDiscountAmount > 0 && (
                                <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                                  <span>{vDiscountLabel}</span>
                                  <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                                    -{formatCurrency(vDiscountAmount, currency)}
                                  </span>
                                </div>
                              )}
                              {vOtherCharges > 0 && (
                                <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                                  <span>Other Charges</span>
                                  <span className="font-mono tabular-nums text-slate-900 dark:text-white">
                                    {formatCurrency(vOtherCharges, currency)}
                                  </span>
                                </div>
                              )}
                              {showCosts && versionTotalCost != null && versionGrossProfit != null && (
                                <>
                                  <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                                    <span>Cost of Sales</span>
                                    <span className="font-mono tabular-nums text-slate-900 dark:text-white">{formatCurrency(versionTotalCost, currency)}</span>
                                  </div>
                                  <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                                    <span>Gross Profit</span>
                                    <span className={`font-mono font-semibold tabular-nums ${versionGrossProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                                      {formatCurrency(versionGrossProfit, currency)}
                                      {versionGrossMarginPct != null ? ` (${versionGrossMarginPct.toFixed(2)}%)` : ''}
                                    </span>
                                  </div>
                                </>
                              )}
                              <div className="flex justify-between text-caption text-slate-600 dark:text-slate-400">
                                <span>Tax{selectedVersion.tax_rate != null ? ` (${Number(selectedVersion.tax_rate)}%)` : ''}</span>
                                <span className="font-mono tabular-nums text-slate-900 dark:text-white">{formatCurrency(Number(selectedVersion.tax_amount), currency)}</span>
                              </div>
                              <div className="flex items-center justify-between border-t border-dashed border-slate-200 pt-1.5 dark:border-white/10">
                                <span className="text-2xs font-semibold text-brand-700 dark:text-brand-300">Grand total</span>
                                <span className="font-mono text-[17px] font-semibold tabular-nums text-brand-700 dark:text-white">{formatCurrency(Number(selectedVersion.total), currency)}</span>
                              </div>
                              {canReadTransportReserve && detail.transportReserveEstimate && (() => {
                                const verEst =
                                  detail.transportReserveEstimate.versionEstimates?.[selectedVersion.version_no] ??
                                  detail.transportReserveEstimate;
                                return (
                                  <div
                                    data-testid="quote-workspace-transport-reserve-estimate"
                                    className="mt-2 rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-2.5 py-2 dark:border-indigo-500/25 dark:bg-indigo-500/10"
                                  >
                                    <div className="flex items-center justify-between gap-2 text-2xs font-semibold text-indigo-900 dark:text-indigo-200">
                                      <span>Logistics ({verEst.reservePercentage}%)</span>
                                      <span className="font-mono tabular-nums">
                                        {formatCurrency(verEst.estimatedContribution, verEst.currency || currency)}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })()}
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  );
                })()}
              </div>
            ) : (
              <div className="p-4 text-xs text-slate-500">No versions recorded for this quotation.</div>
            )}
          </Panel>

          {showRevisionForm && canWrite && (
            <Panel title="New revision" description={`Creates version ${q.current_version + 1}`} icon={<Pencil className="h-4 w-4" />}>
              <form onSubmit={handleAddVersion} className="space-y-3">
                <LineEditor
                  lines={newVersionLines}
                  onChange={updateVersionLine}
                  onAdd={() => setNewVersionLines(p => [...p, emptyLine()])}
                  onRemove={i => setNewVersionLines(p => p.filter((_, j) => j !== i))}
                  catalogItems={catalogItems}
                />
                <div className="flex flex-wrap items-center gap-4 border-t border-slate-100 pt-2.5 dark:border-white/[0.06]">
                  <div className="flex items-center gap-2">
                    <span className="text-caption text-slate-500 dark:text-slate-400">Discount</span>
                    <div className="seg" role="group" aria-label="Revision discount type">
                      {(['K', '%'] as const).map(m => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={revDiscountMode === m}
                          onClick={() => setRevDiscountMode(m)}
                          className={revDiscountMode === m ? 'on' : ''}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min={0}
                      max={revDiscountMode === '%' ? 100 : undefined}
                      step="any"
                      value={revDiscountValue}
                      onChange={e => setRevDiscountValue(e.target.value)}
                      placeholder={revDiscountMode === '%' ? '0%' : '0.00'}
                      className="app-input !w-24 text-right font-mono tabular-nums"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-caption text-slate-500 dark:text-slate-400">Other charges</span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={revOtherCharges}
                      onChange={e => setRevOtherCharges(e.target.value)}
                      placeholder="0.00"
                      className="app-input !w-24 text-right font-mono tabular-nums"
                    />
                  </div>
                </div>
                {revDiscountExceedsSubtotal && (
                  <p className="text-2xs font-medium text-rose-600 dark:text-rose-400">
                    Discount cannot exceed the revision subtotal.
                  </p>
                )}
                <div className="flex items-center justify-between border-t border-slate-200 pt-3 dark:border-white/10">
                  <span className="font-mono text-body font-semibold tabular-nums text-slate-900 dark:text-white">
                    Total {formatCurrency(draftTotal(newVersionLines), currency)}
                  </span>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setShowRevisionForm(false)} className="btn btn-secondary">Cancel</button>
                    <button type="submit" disabled={busy || revDiscountExceedsSubtotal} className="btn btn-primary disabled:opacity-50">
                      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save Revision
                    </button>
                  </div>
                </div>
              </form>
            </Panel>
          )}

          <Panel title="Revision history" description="Immutable versions — select one to view it above." icon={<History className="h-4 w-4" />} bodyClassName="">
            {isMobileView ? (
              <div className="record-card-list">
                {[...detail.versions].reverse().map(v => (
                  <MobileRecordCard
                    key={v.id}
                    onClick={() => setVersionNo(v.version_no)}
                    className={v.version_no === (selectedVersion?.version_no ?? q.current_version) ? 'ring-2 ring-brand-500/70' : ''}
                    title={`Version v${v.version_no}`}
                    subtitle={shortDate(v.created_at)}
                    badge={
                      v.version_no === q.current_version ? (
                        <span className="rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Current</span>
                      ) : (
                        <span className="text-2xs text-slate-400">Superseded</span>
                      )
                    }
                    amount={formatCurrency(Number(v.total), currency)}
                    fields={[
                      { label: 'Author', value: v.created_by_username || '—' },
                    ]}
                  />
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table w-full">
                  <thead>
                    <tr>
                      <th className="w-16">Version</th>
                      <th>Date</th>
                      <th>Author</th>
                      <th className="text-right">Total</th>
                      <th className="w-24">State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...detail.versions].reverse().map(v => (
                      <tr
                        key={v.id}
                        className={`cursor-pointer ${v.version_no === (selectedVersion?.version_no ?? q.current_version) ? 'bg-brand-50/60 dark:bg-brand-500/10' : ''}`}
                        onClick={() => setVersionNo(v.version_no)}
                      >
                        <td className="font-mono font-semibold">v{v.version_no}</td>
                        <td className="text-slate-600 dark:text-slate-300">{shortDate(v.created_at)}</td>
                        <td className="text-slate-600 dark:text-slate-300">{v.created_by_username || '—'}</td>
                        <td className="text-right font-mono tabular-nums">{formatCurrency(Number(v.total), currency)}</td>
                        <td>
                          {v.version_no === q.current_version ? (
                            <span className="rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Current</span>
                          ) : (
                            <span className="text-2xs text-slate-400">Superseded</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel title="Activity" description="Audit history recorded for this quotation." icon={<History className="h-4 w-4" />}>
            <TransactionAuditTimeline
              entries={audit.entries}
              loading={audit.loading}
              error={audit.error}
              notice={auditNotice}
              emptyMessage="No activity has been recorded for this quotation yet."
            />
          </Panel>
        </div>

        {/* ── Right column: customer, commercial, linked documents ─────── */}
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
                  <button type="button" onClick={gotoCustomer} className="font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300">
                    {customerName}
                  </button>
                  {customer?.code && <span className="ml-1.5 font-mono text-2xs text-slate-500">{customer.code}</span>}
                </dd>
              </div>
              {customer?.contactName && (
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Contact person</dt>
                  <dd className="text-slate-700 dark:text-slate-300">{customer.contactName}</dd>
                </div>
              )}
              {customer?.phone && (
                <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <Phone className="h-3.5 w-3.5 text-slate-400" /> {customer.phone}
                </div>
              )}
              {customer?.email && (
                <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <Mail className="h-3.5 w-3.5 text-slate-400" /> {customer.email}
                </div>
              )}
              {customer?.billingAddress && (
                <div className="flex items-start gap-1.5 text-slate-700 dark:text-slate-300">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" /> <span>{customer.billingAddress}</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Terms</dt>
                  <dd className="text-slate-700 dark:text-slate-300">{customer?.terms || '—'}</dd>
                </div>
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Currency</dt>
                  <dd className="text-slate-700 dark:text-slate-300">{customer?.currency || currency}</dd>
                </div>
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Credit limit</dt>
                  <dd className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {customer?.creditLimit != null ? formatCurrency(Number(customer.creditLimit), customer.currency || currency) : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Balance</dt>
                  <dd className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {customer?.balance != null ? formatCurrency(Number(customer.balance), customer.currency || currency) : '—'}
                  </dd>
                </div>
              </div>
            </dl>
          </Panel>

          <Panel
            title="Commercial information"
            icon={<FileText className="h-4 w-4" />}
            actions={
              canWrite && !['converted', 'converted_to_sales_order'].includes(q.status) ? (
                <button type="button" onClick={() => setShowCommercialForm(v => !v)} className="btn btn-secondary">
                  <Pencil className="w-4 h-4" /> {showCommercialForm ? 'Close' : 'Edit terms'}
                </button>
              ) : null
            }
          >
            {showCommercialForm && canWrite ? (
              <form onSubmit={handleCommercialSave} className="space-y-2.5">
                <label className="block text-2xs font-semibold text-slate-500 dark:text-slate-400">
                  Payment terms
                  <input
                    value={commercialForm.paymentTerms}
                    onChange={e => setCommercialForm(p => ({ ...p, paymentTerms: e.target.value }))}
                    placeholder="e.g. 50% deposit, balance on delivery"
                    className="app-input mt-1"
                  />
                </label>
                <label className="block text-2xs font-semibold text-slate-500 dark:text-slate-400">
                  Delivery terms
                  <input
                    value={commercialForm.deliveryTerms}
                    onChange={e => setCommercialForm(p => ({ ...p, deliveryTerms: e.target.value }))}
                    placeholder="e.g. 5–7 working days after proof approval"
                    className="app-input mt-1"
                  />
                </label>
                <label className="block text-2xs font-semibold text-slate-500 dark:text-slate-400">
                  Internal notes <span className="font-normal text-slate-400">(never shown on printed/PDF output)</span>
                  <textarea
                    value={commercialForm.internalNotes}
                    onChange={e => setCommercialForm(p => ({ ...p, internalNotes: e.target.value }))}
                    rows={3}
                    placeholder="Internal-only commentary"
                    className="app-input mt-1"
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowCommercialForm(false)} className="btn btn-secondary">Cancel</button>
                  <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">Save</button>
                </div>
              </form>
            ) : (
              <dl className="space-y-2 text-xs">
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Payment terms</dt>
                  <dd className="text-slate-700 dark:text-slate-300">{q.payment_terms || customer?.terms || '—'}</dd>
                </div>
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Delivery terms</dt>
                  <dd className="text-slate-700 dark:text-slate-300">{q.delivery_terms || '—'}</dd>
                </div>
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Validity period</dt>
                  <dd className={`font-mono ${validityExpired ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700 dark:text-slate-300'}`}>
                    {shortDate(q.valid_until)}{validityExpired ? ' (lapsed)' : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Customer-facing notes</dt>
                  <dd className="whitespace-pre-wrap text-slate-700 dark:text-slate-300">{selectedVersion?.notes || q.notes || '—'}</dd>
                </div>
                {canWrite && (
                  <div className="border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                    <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Internal notes</dt>
                    <dd className="whitespace-pre-wrap text-slate-700 dark:text-slate-300">{q.internal_notes || '—'}</dd>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                  <div>
                    <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Prepared by</dt>
                    <dd className="text-slate-700 dark:text-slate-300">{q.created_by || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-2xs font-semibold text-slate-500 dark:text-slate-400">Approval</dt>
                    <dd className="text-slate-700 dark:text-slate-300">
                      {q.decided_at
                        ? `${statusLabel(q.status)} · ${shortDate(q.decided_at)}`
                        : ['accepted', 'declined'].includes(q.status)
                          ? statusLabel(q.status)
                          : 'Pending'}
                    </dd>
                  </div>
                </div>
              </dl>
            )}
          </Panel>

          <Panel title="Advance payments" icon={<Wallet className="h-4 w-4" />}>
            {customerAdvances.length === 0 ? (
              <div className="space-y-2 text-xs">
                <p className="text-slate-500 dark:text-slate-400">
                  No advance payments recorded against this quotation yet.
                </p>
                {canCreateAdvance && isAdvanceEligible && (
                  <button
                    type="button"
                    onClick={() => setAdvanceModalOpen(true)}
                    className="btn btn-secondary"
                  >
                    <Wallet className="h-3.5 w-3.5" /> Record Advance Payment
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 dark:bg-white/[0.03]">
                  <span className="text-slate-500 dark:text-slate-400">Total Advance Received</span>
                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                    {formatCurrency(
                      customerAdvances
                        .filter(a => a.status !== 'reversed')
                        .reduce((sum, a) => sum + Number(a.amount || 0), 0),
                      currency
                    )}
                  </span>
                </div>
                {customerAdvances.map(adv => (
                  <div
                    key={adv.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 dark:border-white/10"
                  >
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          openAdvanceRecord({ recordId: adv.id, recordNumber: adv.advanceNumber });
                          setCurrentView('customer-advances');
                        }}
                        className="font-mono font-semibold text-brand-700 hover:underline dark:text-brand-300"
                      >
                        {adv.advanceNumber}
                      </button>
                      <div className="text-2xs text-slate-500 dark:text-slate-400">
                        {adv.paymentDate} · {adv.paymentMethod} · {statusLabel(adv.status)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <div className="font-mono font-semibold text-slate-900 dark:text-white">
                          {formatCurrency(adv.amount, adv.currencyCode || currency)}
                        </div>
                        <div className="text-2xs font-mono text-slate-500">
                          Avail: {formatCurrency(adv.availableBalance, adv.currencyCode || currency)}
                        </div>
                      </div>
                      <button
                        type="button"
                        title="Print Advance Payment Receipt PDF"
                        onClick={() => handlePrintAdvanceReceipt(adv.id, adv.advanceNumber)}
                        className="btn btn-secondary px-2 py-1"
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="Linked documents" icon={<Link2 className="h-4 w-4" />}>
            <div className="space-y-2 text-xs">
              {q.invoice_id != null ? (
                <button
                  type="button"
                  onClick={gotoInvoice}
                  className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left font-semibold text-brand-700 hover:bg-slate-50 dark:border-white/10 dark:text-brand-300 dark:hover:bg-white/[0.04]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Receipt className="h-4 w-4" /> Invoice {q.invoice_number || `#${q.invoice_id}`}
                  </span>
                  <span className="text-2xs font-normal">Open →</span>
                </button>
              ) : (
                q.status === 'converted' && (
                  <div className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                    Converted to invoice (no direct link recorded).
                  </div>
                )
              )}
              {q.sales_order_id != null && (
                <button
                  type="button"
                  onClick={() => setCurrentView('sales-orders')}
                  className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left font-semibold text-teal-700 hover:bg-slate-50 dark:border-white/10 dark:text-teal-300 dark:hover:bg-white/[0.04]"
                >
                  <span className="inline-flex items-center gap-2">
                    <ShoppingCart className="h-4 w-4" /> Sales Order #{q.sales_order_id}
                  </span>
                  <span className="text-2xs font-normal">Open →</span>
                </button>
              )}
              {q.status === 'converted' && q.invoice_id == null && q.sales_order_id == null && null}
              {q.status === 'converted_to_sales_order' && q.sales_order_id == null && (
                <div className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                  Converted to sales order.
                </div>
              )}
              {!['converted', 'converted_to_sales_order'].includes(q.status) && (
                <div className="text-2xs text-slate-400">
                  Not yet converted — send the quotation first, then convert it to an invoice or a sales order.
                </div>
              )}
            </div>
          </Panel>
        </div>
      </div>

      <SendDocumentModal
        open={Boolean(sendMode)}
        onClose={() => setSendMode(null)}
        document={
          sendMode
            ? {
                sourceModule: 'quote_workspace',
                documentType: 'Quotation',
                documentKind: 'quote',
                documentId: q.id,
                documentNumber: q.quote_number,
                title: q.title,
                customerId: customer?.id ?? q.customer_id ?? undefined,
                recipientName: customerName === '—' ? undefined : customerName,
                recipientEmail: customer?.email || undefined,
                recipientPhone: customer?.phone || undefined,
                amountLabel: formatCurrency(Number(selectedVersion?.total ?? q.total ?? 0), currency),
                statusLabel: statusLabel(q.status),
                dateLabel: shortDate(q.valid_until || q.created_at),
                summaryText: [
                  `Quotation ${q.quote_number} (${q.title})`,
                  selectedVersion ? `Version: v${selectedVersion.version_no}` : null,
                  q.valid_until ? `Valid until: ${shortDate(q.valid_until)}` : null,
                  q.payment_terms ? `Payment terms: ${q.payment_terms}` : null,
                ]
                  .filter(Boolean)
                  .join('\n'),
                onCustomSend: async () => {
                  await handleSendViaModal();
                },
              }
            : null
        }
      />

      <RecordCustomerAdvanceModal
        open={advanceModalOpen}
        onClose={() => setAdvanceModalOpen(false)}
        customerId={Number(customer?.id ?? q.customer_id)}
        customerName={customerName}
        sourceType="quote"
        sourceId={q.id}
        sourceNumber={q.quote_number}
        sourceTotal={selectedVersion ? Number(selectedVersion.total || 0) : q.total ? Number(q.total) : null}
        currencyCode={currency}
        onSuccess={async (adv) => {
          const fresh = await quoteApi.get(q.id);
          await onUpdated(fresh);
          await reloadList();
          triggerShortcutNotice(`Recorded advance payment ${adv.advanceNumber}`);
        }}
      />
    </div>
  );
};

export default QuoteDetailsWorkspace;
