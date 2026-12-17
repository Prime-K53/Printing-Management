import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FileText, Layers, Package, Truck } from 'lucide-react';
import {
  Button,
  FormField,
  FormSection,
  InlineAlert,
  Input,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSectionTitle,
  ModalShell,
  ModalStatus,
  StatusBadge,
  SummaryRow,
  Textarea,
} from '../common/ui';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

export interface SalesOrderCompleteInvoiceModalProps {
  open: boolean;
  salesOrderId: number | null;
  initialWorkspace?: any | null;
  onClose: () => void;
  onCompleted?: (result: {
    salesOrder: { id: number; salesOrderNumber: string; status: string };
    deliveryNote: { id: number; deliveryNumber: string; status: string } | null;
    invoice: any;
    wastage: { totalWasteCost: string; journalTxnId: number | null; lines: any[] };
    printingJobIds: number[];
  }) => void;
}

interface WastageEntryState {
  wasteQty: string;
  wasteReason: string;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `so-inv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function fmtQtyCompact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 10000) / 10000;
  return rounded.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

export const SalesOrderCompleteInvoiceModal: React.FC<SalesOrderCompleteInvoiceModalProps> = ({
  open,
  salesOrderId,
  initialWorkspace = null,
  onClose,
  onCompleted,
}) => {
  const titleId = useId();
  const formId = useId();
  const { companyProfile, refreshFinancialData, triggerShortcutNotice } = useAccounting();
  const { width: viewportWidth } = useResponsiveHeader();
  const isMobileView = viewportWidth < 768;

  const [workspace, setWorkspace] = useState<any | null>(initialWorkspace);
  const [loadingWs, setLoadingWs] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [completeDelivery, setCompleteDelivery] = useState(false);
  const [discountMode, setDiscountMode] = useState<'K' | '%'>('K');
  const [discountValue, setDiscountValue] = useState('');
  const [otherCharges, setOtherCharges] = useState('');
  const [notes, setNotes] = useState('');
  const [wastageMap, setWastageMap] = useState<Record<string, WastageEntryState>>({});

  // Stable idempotency key per modal session / input state (prevents duplicate post on double-click)
  const idempotencyKeyRef = useRef<string>(makeUuid());
  const resetIdempotency = () => {
    idempotencyKeyRef.current = makeUuid();
  };

  const seededSoIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open || salesOrderId == null) {
      seededSoIdRef.current = null;
      return;
    }
    resetIdempotency();
    setSubmitError(null);
    setLoadError(null);
    setWastageMap({});
    setNotes('');
    setCompleteDelivery(false);
    setDiscountMode('K');
    setDiscountValue('');
    setOtherCharges('');
    setInvoiceDate(new Date().toISOString().slice(0, 10));
    seededSoIdRef.current = null;

    const applyInitialDiscounts = (ws: any) => {
      const s = ws?.salesOrder;
      if (!s || seededSoIdRef.current === Number(s.id)) return;
      seededSoIdRef.current = Number(s.id);
      const hasPriorInvoice = (ws?.invoices || []).some(
        (inv: any) => String(inv.status || '').toLowerCase() !== 'voided'
      );
      if (hasPriorInvoice) return;
      const dType = s.discountType === 'percent' ? '%' : 'K';
      const dVal =
        s.discountType === 'percent'
          ? Number(s.discountValue ?? 0)
          : Number(s.discountValue ?? s.discountAmount ?? 0);
      if (dVal > 0) {
        setDiscountMode(dType);
        setDiscountValue(String(dVal));
      }
      const oc = Number(s.otherCharges ?? 0);
      if (oc > 0) {
        setOtherCharges(String(oc));
      }
    };

    const canReuseInitial =
      initialWorkspace &&
      Number(initialWorkspace?.salesOrder?.id) === Number(salesOrderId);

    if (canReuseInitial) {
      setWorkspace(initialWorkspace);
      setRecipientName(String(initialWorkspace?.customer?.name || ''));
      setDueDate(
        initialWorkspace?.salesOrder?.dueDate
          ? String(initialWorkspace.salesOrder.dueDate).slice(0, 10)
          : ''
      );
      applyInitialDiscounts(initialWorkspace);
      setLoadingWs(false);
      return;
    }

    let cancelled = false;
    setWorkspace(null);
    setLoadingWs(true);
    commercialApi
      .getSalesOrderWorkspace(salesOrderId)
      .then(ws => {
        if (cancelled) return;
        setWorkspace(ws);
        setRecipientName(String(ws?.customer?.name || ''));
        setDueDate(ws?.salesOrder?.dueDate ? String(ws.salesOrder.dueDate).slice(0, 10) : '');
        applyInitialDiscounts(ws);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setLoadError(err?.message || 'Failed to load sales order details.');
      })
      .finally(() => {
        if (!cancelled) setLoadingWs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, salesOrderId, initialWorkspace]);

  const so = workspace?.salesOrder ?? null;
  const customer = workspace?.customer ?? null;
  const totals = workspace?.totals ?? null;
  const permissions = workspace?.permissions ?? {};
  const deliveryNotes: any[] = workspace?.deliveryNotes ?? [];
  const allLines: any[] = workspace?.lines ?? [];
  const currency = so?.currencyCode || companyProfile.currency || 'K';
  const fmtMoney = (v: number) => formatCurrency(Number.isFinite(v) ? v : 0, currency);

  const billableLines = useMemo(() => {
    return allLines
      .map(l => {
        const activeQty = Math.max(0, Number(l.quantity || 0) - Number(l.qtyCancelled || 0));
        const invoicedQty = Math.max(0, Number(l.qtyInvoiced || 0));
        const deliveredQty = Math.max(0, Number(l.qtyDelivered || 0));
        const billableQty = Math.max(0, activeQty - invoicedQty);
        const remainingDeliverQty = Math.max(0, activeQty - deliveredQty);
        const bomComponents = Array.isArray(l.bomComponents) ? l.bomComponents : [];
        return {
          ...l,
          activeQty,
          billableQty,
          remainingDeliverQty,
          bomComponents,
        };
      })
      .filter(l => l.billableQty > 1e-6);
  }, [allLines]);

  const bomLines = useMemo(
    () =>
      billableLines.filter(
        l => l.fulfillmentType === 'custom_print' && l.bomComponents.length > 0
      ),
    [billableLines]
  );

  const stockOrServiceLines = useMemo(
    () =>
      billableLines.filter(
        l => l.fulfillmentType !== 'custom_print' || l.bomComponents.length === 0
      ),
    [billableLines]
  );

  const activePendingDn = useMemo(
    () =>
      deliveryNotes.find(d => ['prepared', 'in_transit'].includes(String(d.status))) ?? null,
    [deliveryNotes]
  );

  const hasRemainingDelivery = useMemo(
    () => billableLines.some(l => l.remainingDeliverQty > 1e-6),
    [billableLines]
  );

  // When every billable line is already delivered, completing delivery at
  // invoice time is the natural default (marks the DN Delivered with POD).
  useEffect(() => {
    if (!open || !so) return;
    if (!hasRemainingDelivery && billableLines.length > 0) {
      setCompleteDelivery(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, so?.id]);

  // Aggregate raw material usage (planned + waste) to validate stock upfront accurately
  const rawMaterialRollup = useMemo(() => {
    const map = new Map<
      number,
      {
        rawMaterialItemId: number;
        sku: string;
        name: string;
        usageUnit: string;
        plannedGoodQty: number;
        wasteQty: number;
        availableQty: number;
        usageUnitCost: number | null;
      }
    >();

    for (const line of bomLines) {
      const ratio = line.activeQty > 0 ? line.billableQty / line.activeQty : 1;
      for (const comp of line.bomComponents) {
        const rmId = Number(comp.rawMaterialItemId);
        const planned = Number(comp.plannedTotalQty || 0) * ratio;
        const key = `${line.id}:${rmId}`;
        const entered = wastageMap[key]?.wasteQty ?? '';
        const parsedWaste = entered.trim() === '' ? 0 : Number(entered);
        const waste = Number.isFinite(parsedWaste) && parsedWaste > 0 ? parsedWaste : 0;
        const avail = Number(comp.availableQty ?? comp.onHand ?? 0);
        const cost =
          comp.usageUnitCost != null && comp.usageUnitCost !== ''
            ? Number(comp.usageUnitCost)
            : null;

        const existing = map.get(rmId);
        if (existing) {
          existing.plannedGoodQty += planned;
          existing.wasteQty += waste;
        } else {
          map.set(rmId, {
            rawMaterialItemId: rmId,
            sku: String(comp.sku || ''),
            name: String(comp.name || ''),
            usageUnit: String(comp.usageUnit || 'Unit'),
            plannedGoodQty: planned,
            wasteQty: waste,
            availableQty: avail,
            usageUnitCost: cost,
          });
        }
      }
    }
    return Array.from(map.values());
  }, [bomLines, wastageMap]);

  const invalidWasteInput = useMemo(() => {
    for (const entry of Object.values(wastageMap)) {
      const raw = entry.wasteQty.trim();
      if (raw === '') continue;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) return true;
    }
    return false;
  }, [wastageMap]);

  const stockShortfalls = useMemo(
    () =>
      rawMaterialRollup.filter(
        r => r.plannedGoodQty + r.wasteQty > r.availableQty + 1e-6
      ),
    [rawMaterialRollup]
  );

  const costSummary = useMemo(() => {
    let costsVisible = false;
    let plannedMaterialCost = 0;
    let wastageCost = 0;
    for (const rm of rawMaterialRollup) {
      if (rm.usageUnitCost != null && Number.isFinite(rm.usageUnitCost)) {
        costsVisible = true;
        plannedMaterialCost += rm.plannedGoodQty * rm.usageUnitCost;
        wastageCost += rm.wasteQty * rm.usageUnitCost;
      }
    }
    const orderTotal = Number(totals?.total ?? 0);
    const remainingUninvoicedAmount = billableLines.reduce(
      (sum, l) => sum + (Number(l.amount || 0) * (l.activeQty > 0 ? l.billableQty / l.activeQty : 1)),
      0
    );
    const taxableRemainingAmount = billableLines.reduce(
      (sum, l) =>
        sum +
        (l.taxable === false
          ? 0
          : Number(l.amount || 0) * (l.activeQty > 0 ? l.billableQty / l.activeQty : 1)),
      0
    );
    return {
      costsVisible,
      plannedMaterialCost,
      wastageCost,
      orderTotal,
      remainingUninvoicedAmount,
      taxableRemainingAmount,
    };
  }, [rawMaterialRollup, totals, billableLines]);

  const rawDiscount = Math.max(0, Number(discountValue) || 0);
  const discountExceedsSubtotal =
    discountMode === 'K' &&
    rawDiscount > costSummary.remainingUninvoicedAmount &&
    costSummary.remainingUninvoicedAmount > 0;
  const discountAmt =
    discountMode === '%'
      ? (costSummary.remainingUninvoicedAmount * Math.min(100, rawDiscount)) / 100
      : Math.min(rawDiscount, costSummary.remainingUninvoicedAmount);
  const otherChargesAmt = Math.max(0, Number(otherCharges) || 0);
  const adjustedInvoiceTotal = useMemo(() => {
    const gross = costSummary.remainingUninvoicedAmount;
    const net = Math.max(0, gross - discountAmt + otherChargesAmt);
    const taxableNet = gross > 0 ? net * (costSummary.taxableRemainingAmount / gross) : 0;
    const taxRatePct = Math.max(0, Number(so?.taxRate || 0));
    const taxAmt = taxableNet * (taxRatePct / 100);
    return net + taxAmt;
  }, [costSummary.remainingUninvoicedAmount, costSummary.taxableRemainingAmount, discountAmt, otherChargesAmt, so?.taxRate]);

  const alreadyInvoiced =
    Boolean(so) &&
    (permissions.canInvoice === false || billableLines.length === 0 || so.invoicingStatus === 'invoiced');

  const updateWastage = (lineId: number, rmId: number, patch: Partial<WastageEntryState>) => {
    resetIdempotency();
    setSubmitError(null);
    const key = `${lineId}:${rmId}`;
    setWastageMap(prev => {
      const cur = prev[key] || { wasteQty: '', wasteReason: '' };
      return { ...prev, [key]: { ...cur, ...patch } };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!salesOrderId || !so || alreadyInvoiced || submitting) return;
    if (discountExceedsSubtotal) {
      setSubmitError('Discount cannot exceed the billable subtotal.');
      return;
    }
    if (invalidWasteInput) {
      setSubmitError('Wastage quantities must be zero or positive numbers.');
      return;
    }
    if (stockShortfalls.length > 0) {
      const first = stockShortfalls[0];
      setSubmitError(
        `Insufficient stock for ${first.name} (${first.sku}): needs ${fmtQtyCompact(first.plannedGoodQty + first.wasteQty)} ${first.usageUnit}, available ${fmtQtyCompact(first.availableQty)}.`
      );
      return;
    }

    const wastageLines: Array<{
      salesOrderLineId: number;
      rawMaterialItemId: number;
      wasteUsageQty: number;
      wasteReason?: string | null;
    }> = [];

    for (const line of bomLines) {
      for (const comp of line.bomComponents) {
        const rmId = Number(comp.rawMaterialItemId);
        const entry = wastageMap[`${line.id}:${rmId}`];
        const qty = entry?.wasteQty?.trim() ? Number(entry.wasteQty) : 0;
        if (qty > 0) {
          wastageLines.push({
            salesOrderLineId: Number(line.id),
            rawMaterialItemId: rmId,
            wasteUsageQty: qty,
            wasteReason: entry?.wasteReason?.trim() || null,
          });
        }
      }
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await commercialApi.completeAndInvoiceSalesOrder(salesOrderId, {
        invoiceDate,
        dueDate: dueDate || null,
        recipientName: recipientName.trim() || null,
        notes: notes.trim() || null,
        wastageLines,
        completeDelivery,
        discountType:
          rawDiscount > 0 ? ((discountMode === '%' ? 'percent' : 'amount') as 'amount' | 'percent') : undefined,
        discountValue: rawDiscount > 0 ? String(discountMode === '%' ? Math.min(100, rawDiscount) : rawDiscount) : 0,
        otherCharges: String(otherChargesAmt),
        idempotencyKey: idempotencyKeyRef.current,
      });

      const wasteNote =
        Number(res.wastage?.totalWasteCost || 0) > 0
          ? ` · Wastage posted (${fmtMoney(Number(res.wastage.totalWasteCost))})`
          : '';
      const dnStatusLabel =
        String(res.deliveryNote?.status || '').toLowerCase() === 'delivered'
          ? 'Delivered'
          : String(res.deliveryNote?.status || '').toLowerCase() === 'prepared'
            ? 'Prepared'
            : res.deliveryNote?.status
              ? String(res.deliveryNote.status).replace(/_/g, ' ')
              : completeDelivery
                ? 'Delivered'
                : 'Prepared';
      const dnNote = res.deliveryNote?.deliveryNumber
        ? ` · ${res.deliveryNote.deliveryNumber} created (${dnStatusLabel})`
        : '';
      triggerShortcutNotice(
        `Invoice ${res.invoice?.invoiceNumber || ''} created${dnNote}${wasteNote}.`,
        'success'
      );

      await refreshFinancialData();
      onCompleted?.(res);
      onClose();
    } catch (err: any) {
      setSubmitError(err?.message || 'Failed to complete order and create invoice.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      titleId={titleId}
      size="4xl"
      beforeClose={() => !submitting}
    >
      <ModalHeader
        titleId={titleId}
        title={
          so
            ? `Complete Fulfilment & Create Invoice — ${so.salesOrderNumber}`
            : 'Complete Fulfilment & Create Invoice'
        }
        subtitle={
          customer?.name
            ? `${customer.name} · Record BOM wastage, deduct stock, ${completeDelivery ? 'mark delivery Delivered (POD), and create' : 'generate a Prepared delivery note, and create'} the invoice in one step.`
            : `Record BOM raw material wastage, ${completeDelivery ? 'mark delivery Delivered (POD), and create' : 'generate a Prepared delivery note, and create'} the invoice in one step.`
        }
        icon={<FileText className="h-4 w-4" />}
        tone="emerald"
        onClose={() => {
          if (!submitting) onClose();
        }}
      />

      {loadingWs ? (
        <ModalBody columns={1}>
          <LoadingState label="Loading BOM materials and order fulfilment state…" rows={4} />
        </ModalBody>
      ) : loadError || !so ? (
        <ModalBody columns={1}>
          <InlineAlert tone="error">{loadError || 'Unable to load Sales Order details.'}</InlineAlert>
        </ModalBody>
      ) : (
        <ModalBody columns={2}>
          <form id={formId} onSubmit={handleSubmit} className="space-y-5">
            {alreadyInvoiced && (
              <InlineAlert tone="warning">
                Sales Order {so.salesOrderNumber} has already been fully invoiced. Generating a duplicate invoice is disabled.
              </InlineAlert>
            )}

            {submitError && (
              <InlineAlert tone="error" onDismiss={() => setSubmitError(null)}>
                {submitError}
              </InlineAlert>
            )}

            {stockShortfalls.length > 0 && (
              <InlineAlert tone="error">
                Insufficient raw material stock for:{' '}
                {stockShortfalls
                  .map(
                    s =>
                      `${s.name} (needs ${fmtQtyCompact(s.plannedGoodQty + s.wasteQty)} ${s.usageUnit}, available ${fmtQtyCompact(s.availableQty)})`
                  )
                  .join('; ')}
                .
              </InlineAlert>
            )}

            {bomLines.length > 0 && (
              <FormSection
                title="BOM Raw Material Wastage"
                icon={<Layers className="h-3.5 w-3.5" />}
              >
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Enter any extra spoilage or setup wastage consumed during printing. Planned BOM good quantities plus entered wastage will be deducted from inventory and synced to job costing, spoilage reports, and GL.
                </p>

                <div className="space-y-3">
                  {bomLines.map(line => {
                    const ratio = line.activeQty > 0 ? line.billableQty / line.activeQty : 1;
                    return (
                      <div
                        key={line.id}
                        className="overflow-hidden rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/50"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-3.5 py-2.5 dark:border-white/[0.06] dark:bg-white/[0.03]">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                              {line.description}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {line.itemSku ? `${line.itemSku} · ` : ''}
                              Completing Qty: <span className="font-mono font-semibold">{fmtQtyCompact(line.billableQty)}</span>
                            </div>
                          </div>
                          <StatusBadge tone="purple">Printed Product BOM</StatusBadge>
                        </div>

                        {isMobileView ? (
                          <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                            {line.bomComponents.map((comp: any) => {
                              const rmId = Number(comp.rawMaterialItemId);
                              const key = `${line.id}:${rmId}`;
                              const entry = wastageMap[key] || { wasteQty: '', wasteReason: '' };
                              const planned = Number(comp.plannedTotalQty || 0) * ratio;
                              const avail = Number(comp.availableQty ?? comp.onHand ?? 0);
                              const parsedWaste = entry.wasteQty.trim() === '' ? 0 : Number(entry.wasteQty);
                              const wasteVal = Number.isFinite(parsedWaste) && parsedWaste >= 0 ? parsedWaste : 0;
                              const totalUsed = planned + wasteVal;
                              const isShort = totalUsed > avail + 1e-6;
                              return (
                                <div key={key} className="space-y-2 p-3 text-xs">
                                  <div className="flex items-start justify-between gap-2">
                                    <div>
                                      <div className="font-semibold text-slate-900 dark:text-slate-100">{comp.name}</div>
                                      <div className="font-mono text-2xs text-slate-500">{comp.sku}</div>
                                    </div>
                                    <span className={`font-mono font-semibold ${isShort ? 'text-rose-600' : 'text-slate-900 dark:text-white'}`}>
                                      Total {fmtQtyCompact(totalUsed)} {comp.usageUnit}
                                    </span>
                                  </div>
                                  <div className="grid grid-cols-2 gap-2 text-2xs">
                                    <div>Planned: <strong className="font-mono">{fmtQtyCompact(planned)} {comp.usageUnit}</strong></div>
                                    <div className="text-right">Avail: <strong className={`font-mono ${isShort ? 'text-rose-600' : ''}`}>{fmtQtyCompact(avail)}</strong></div>
                                  </div>
                                  <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
                                    <Input
                                      type="number"
                                      min="0"
                                      step="any"
                                      mono
                                      disabled={alreadyInvoiced || submitting}
                                      placeholder="Wastage qty (0)"
                                      aria-label={`Wastage quantity for ${comp.name}`}
                                      value={entry.wasteQty}
                                      onChange={ev => updateWastage(line.id, rmId, { wasteQty: ev.target.value })}
                                    />
                                    <Input
                                      type="text"
                                      disabled={alreadyInvoiced || submitting}
                                      placeholder="Reason (optional)"
                                      aria-label={`Wastage reason for ${comp.name}`}
                                      value={entry.wasteReason}
                                      onChange={ev => updateWastage(line.id, rmId, { wasteReason: ev.target.value })}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="data-table data-table-compact">
                              <thead>
                                <tr>
                                  <th>Raw Material</th>
                                  <th className="text-right">Planned</th>
                                  <th className="text-right">Avail</th>
                                  <th className="w-28 text-right">Wastage Qty</th>
                                  <th className="w-40">Reason</th>
                                  <th className="text-right">Total Used</th>
                                </tr>
                              </thead>
                              <tbody>
                                {line.bomComponents.map((comp: any) => {
                                  const rmId = Number(comp.rawMaterialItemId);
                                  const key = `${line.id}:${rmId}`;
                                  const entry = wastageMap[key] || { wasteQty: '', wasteReason: '' };
                                  const planned = Number(comp.plannedTotalQty || 0) * ratio;
                                  const avail = Number(comp.availableQty ?? comp.onHand ?? 0);
                                  const parsedWaste =
                                    entry.wasteQty.trim() === '' ? 0 : Number(entry.wasteQty);
                                  const wasteVal =
                                    Number.isFinite(parsedWaste) && parsedWaste >= 0 ? parsedWaste : 0;
                                  const totalUsed = planned + wasteVal;
                                  const isShort = totalUsed > avail + 1e-6;
                                  const unitCost =
                                    comp.usageUnitCost != null && comp.usageUnitCost !== ''
                                      ? Number(comp.usageUnitCost)
                                      : null;

                                  return (
                                    <tr key={key}>
                                      <td>
                                        <div className="font-medium text-slate-900 dark:text-slate-100">
                                          {comp.name}
                                        </div>
                                        <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                          {comp.sku}
                                          {unitCost != null ? ` · ${fmtMoney(unitCost)}/${comp.usageUnit}` : ''}
                                        </div>
                                      </td>
                                      <td className="text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                        {fmtQtyCompact(planned)} {comp.usageUnit}
                                      </td>
                                      <td
                                        className={`px-3 py-2 text-right font-mono tabular-nums ${
                                          isShort
                                            ? 'font-bold text-rose-600 dark:text-rose-400'
                                            : 'text-slate-500 dark:text-slate-400'
                                        }`}
                                      >
                                        {fmtQtyCompact(avail)}
                                      </td>
                                      <td className="text-right">
                                        <Input
                                          type="number"
                                          min="0"
                                          step="any"
                                          mono
                                          disabled={alreadyInvoiced || submitting}
                                          placeholder="0"
                                          aria-label={`Wastage quantity for ${comp.name}`}
                                          value={entry.wasteQty}
                                          onChange={ev =>
                                            updateWastage(line.id, rmId, {
                                              wasteQty: ev.target.value,
                                            })
                                          }
                                          className="h-8 text-right text-xs"
                                        />
                                      </td>
                                      <td>
                                        <Input
                                          type="text"
                                          disabled={alreadyInvoiced || submitting}
                                          placeholder="Optional reason (e.g. jam)"
                                          aria-label={`Wastage reason for ${comp.name}`}
                                          value={entry.wasteReason}
                                          onChange={ev =>
                                            updateWastage(line.id, rmId, {
                                              wasteReason: ev.target.value,
                                            })
                                          }
                                          className="h-8 text-xs"
                                        />
                                      </td>
                                      <td className="text-right font-mono font-semibold tabular-nums">
                                        <span
                                          className={
                                            isShort
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-slate-900 dark:text-white'
                                          }
                                        >
                                          {fmtQtyCompact(totalUsed)}
                                        </span>
                                        {unitCost != null && wasteVal > 0 && (
                                          <div className="text-[10px] font-normal text-amber-700 dark:text-amber-300">
                                            +{fmtMoney(wasteVal * unitCost)} waste
                                          </div>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </FormSection>
            )}

            {stockOrServiceLines.length > 0 && (
              <FormSection
                title="Stock & Service Items to Fulfil"
                icon={<Package className="h-3.5 w-3.5" />}
              >
                <div className="surface overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="data-table data-table-compact">
                      <thead>
                        <tr>
                          <th>Item</th>
                          <th>Type</th>
                          <th className="text-right">To Deliver</th>
                          <th className="text-right">To Invoice</th>
                          <th className="text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stockOrServiceLines.map(line => (
                          <tr key={line.id}>
                            <td className="font-medium text-slate-900 dark:text-slate-100">
                              {line.description}
                            </td>
                            <td className="text-slate-500 dark:text-slate-400">
                              {line.fulfillmentType === 'stock'
                                ? 'Stock'
                                : line.fulfillmentType === 'custom_print'
                                  ? 'Custom Print'
                                  : 'Service'}
                            </td>
                            <td className="text-right font-mono tabular-nums">
                              {fmtQtyCompact(line.remainingDeliverQty)}
                            </td>
                            <td className="text-right font-mono tabular-nums font-semibold">
                              {fmtQtyCompact(line.billableQty)}
                            </td>
                            <td className="text-right font-mono tabular-nums">
                              {fmtMoney(Number(line.amount || 0))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </FormSection>
            )}

            <ModalSectionTitle>Invoice & Delivery Confirmation</ModalSectionTitle>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FormField label="Invoice & Completion Date" required>
                <Input
                  type="date"
                  required
                  disabled={alreadyInvoiced || submitting}
                  value={invoiceDate}
                  onChange={ev => {
                    resetIdempotency();
                    setInvoiceDate(ev.target.value);
                  }}
                />
              </FormField>
              <FormField label="Due Date">
                <Input
                  type="date"
                  disabled={alreadyInvoiced || submitting}
                  value={dueDate}
                  onChange={ev => {
                    resetIdempotency();
                    setDueDate(ev.target.value);
                  }}
                />
              </FormField>
              <FormField label="Delivery Recipient">
                <Input
                  type="text"
                  disabled={alreadyInvoiced || submitting}
                  placeholder={customer?.name || 'Recipient name'}
                  value={recipientName}
                  onChange={ev => {
                    resetIdempotency();
                    setRecipientName(ev.target.value);
                  }}
                />
              </FormField>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="Discount">
                <div className="flex items-center gap-2">
                  <div className="seg" role="group" aria-label="Discount type">
                    {(['K', '%'] as const).map(m => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={discountMode === m}
                        onClick={() => {
                          resetIdempotency();
                          setDiscountMode(m);
                        }}
                        className={discountMode === m ? 'on' : ''}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <Input
                    type="number"
                    min="0"
                    max={discountMode === '%' ? 100 : undefined}
                    step="any"
                    disabled={alreadyInvoiced || submitting}
                    placeholder={discountMode === '%' ? '0%' : '0.00'}
                    aria-label="Discount value"
                    value={discountValue}
                    onChange={ev => {
                      resetIdempotency();
                      setDiscountValue(ev.target.value);
                    }}
                  />
                  {discountAmt > 0 && (
                    <span className="whitespace-nowrap font-mono text-2xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                      -{fmtMoney(discountAmt)}
                    </span>
                  )}
                </div>
                {discountExceedsSubtotal && (
                  <p className="mt-1 text-2xs font-medium text-rose-600 dark:text-rose-400">
                    Discount cannot exceed the billable subtotal.
                  </p>
                )}
              </FormField>
              <FormField label="Other Charges">
                <Input
                  type="number"
                  min="0"
                  step="any"
                  disabled={alreadyInvoiced || submitting}
                  placeholder="0.00"
                  value={otherCharges}
                  onChange={ev => {
                    resetIdempotency();
                    setOtherCharges(ev.target.value);
                  }}
                />
              </FormField>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-white/[0.06] dark:bg-white/[0.03]">
              <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={completeDelivery}
                  disabled={alreadyInvoiced || submitting}
                  aria-label="Complete delivery at invoice time"
                  onChange={ev => {
                    resetIdempotency();
                    setCompleteDelivery(ev.target.checked);
                  }}
                />
                <span>
                  <span className="font-semibold">Complete delivery now (proof of delivery)</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Marks the delivery note <strong>Delivered</strong> with POD/status history at invoice time and
                    avoids double stock deduction. Leave unchecked to invoice before delivery (DN stays Prepared).
                  </span>
                </span>
              </label>
            </div>

            <FormField label="Notes (optional)">
              <Textarea
                rows={2}
                disabled={alreadyInvoiced || submitting}
                placeholder="Optional production or invoice note…"
                value={notes}
                onChange={ev => {
                  resetIdempotency();
                  setNotes(ev.target.value);
                }}
              />
            </FormField>
          </form>

          <FormSection
            aside
            title="Completion Summary"
            icon={<CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
            className="h-fit space-y-3"
          >
            <SummaryRow label="Sales Order" value={so.salesOrderNumber} />
            <SummaryRow
              label="Current Status"
              value={String(so.status || '').replace(/_/g, ' ')}
            />
            <SummaryRow
              label="Fulfilment Action"
              value={
                completeDelivery
                  ? !hasRemainingDelivery
                    ? 'Mark Delivered (POD) & Invoice'
                    : activePendingDn
                      ? `Deliver ${activePendingDn.deliveryNumber} & Invoice`
                      : 'Create, Deliver & Invoice'
                  : !hasRemainingDelivery
                    ? 'Already Delivered — Invoice (Prepared DN)'
                    : activePendingDn
                      ? `Complete ${activePendingDn.deliveryNumber} (Prepared) & Invoice`
                      : 'Create Prepared DN & Invoice'
              }
              tone={completeDelivery ? 'emerald' : hasRemainingDelivery ? 'emerald' : 'neutral'}
            />
            {costSummary.costsVisible && (
              <>
                <SummaryRow
                  label="Planned Material COGS"
                  value={fmtMoney(costSummary.plannedMaterialCost)}
                />
                <SummaryRow
                  label="Entered Wastage Cost"
                  value={fmtMoney(costSummary.wastageCost)}
                  tone={costSummary.wastageCost > 0 ? 'amber' : 'neutral'}
                />
              </>
            )}
            {discountAmt > 0 && (
              <SummaryRow
                label={discountMode === '%' ? `Discount (${rawDiscount}%)` : 'Discount'}
                value={`-${fmtMoney(discountAmt)}`}
                tone="emerald"
              />
            )}
            {otherChargesAmt > 0 && (
              <SummaryRow label="Other Charges" value={fmtMoney(otherChargesAmt)} tone="neutral" />
            )}
            <SummaryRow
              label="Invoice Total"
              value={fmtMoney(discountAmt > 0 || otherChargesAmt > 0 ? adjustedInvoiceTotal : costSummary.orderTotal)}
              emphasis
              tone="brand"
            />

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 text-[11px] leading-relaxed text-slate-600 dark:border-white/[0.06] dark:bg-white/[0.03] dark:text-slate-300">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <Truck className="h-3.5 w-3.5 text-emerald-600" />
                Single-Click Atomic Posting
              </div>
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  {completeDelivery
                    ? 'Marks fulfilment 100% delivered (POD) without creating duplicate DNs or double-deducting stock.'
                    : 'Invoices before delivery: the DN stays Prepared for later dispatch/POD.'}
                </li>
                <li>Deducts planned BOM usage + wastage once and logs spoilage GL & reports.</li>
                <li>Posts the final Invoice and blocks duplicate invoicing for this order.</li>
              </ul>
            </div>
          </FormSection>
        </ModalBody>
      )}

      <ModalFooter
        left={
          <ModalStatus>
            {alreadyInvoiced
              ? 'Order already invoiced — duplicate creation blocked.'
              : completeDelivery
                ? hasRemainingDelivery
                  ? activePendingDn
                    ? `Will mark ${activePendingDn.deliveryNumber} Delivered (POD), deduct wastage, and post invoice.`
                    : 'Will create 1 DN marked Delivered (POD), deduct BOM + wastage, and post invoice.'
                  : 'Will mark delivery Delivered (POD), deduct BOM + wastage, and post final invoice.'
                : hasRemainingDelivery
                  ? activePendingDn
                    ? `Will complete ${activePendingDn.deliveryNumber} (Prepared), deduct wastage, and post invoice before delivery.`
                    : 'Will create 1 Prepared DN, deduct BOM + wastage, and post invoice before delivery.'
                  : 'Will deduct BOM + wastage and post final invoice (DN remains Prepared).'}
          </ModalStatus>
        }
        right={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={onClose}
            >
              {alreadyInvoiced || loadError ? 'Close' : 'Cancel'}
            </Button>
            {!alreadyInvoiced && so && !loadError && !loadingWs && (
              <Button
                type="submit"
                form={formId}
                variant="emerald"
                loading={submitting}
                loadingLabel="Completing & Invoicing…"
                disabled={alreadyInvoiced || stockShortfalls.length > 0 || invalidWasteInput}
                icon={<CheckCircle2 className="h-3.5 w-3.5" />}
              >
                {completeDelivery ? 'Convert to Invoice & Mark Delivered' : 'Convert to Invoice'}
              </Button>
            )}
          </div>
        }
      />
    </ModalShell>
  );
};
