import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Package,
  PackageCheck,
  RefreshCw,
  Settings2,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Truck,
  XCircle,
} from 'lucide-react';
import {
  commercialApi,
  type ApiReplenishmentPlan,
  type ApiReplenishmentRecommendation,
  type ApiReplenishmentTrackingItem,
  type ApiVendor,
} from '../../services/commercialApi';
import { formatCurrency } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  Button,
  EmptyState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  MobileRecordCard,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Panel,
  Select,
  StatCard,
  StatusBadge,
  type Tone,
} from '../common/ui';

export interface AutoProcurementPanelProps {
  currency: string;
  canWrite: boolean;
  vendors: ApiVendor[];
  onOpenRequisition?: (requisitionId: number) => void;
  onOpenPurchaseOrder?: (poId: number) => void;
  onNotify?: (message: string, tone?: 'success' | 'error' | 'warning' | 'info') => void;
  onChanged?: () => void | Promise<void>;
  onPlanSummaryChange?: (summary: ApiReplenishmentPlan['summary']) => void;
}

const URGENCY_TONE: Record<string, Tone> = {
  critical: 'danger',
  high: 'warning',
  medium: 'info',
  low: 'neutral',
};

const STAGE_LABEL: Record<ApiReplenishmentTrackingItem['stage'], string> = {
  pending_approval: 'Pending Approval',
  requisition_approved: 'Req Approved',
  draft_po_pending_approval: 'Draft PO Pending',
  po_ordered: 'PO Ordered',
  partially_delivered: 'Partially Delivered',
  delivered: 'Delivered',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

const STAGE_TONE: Record<ApiReplenishmentTrackingItem['stage'], Tone> = {
  pending_approval: 'warning',
  requisition_approved: 'info',
  draft_po_pending_approval: 'purple',
  po_ordered: 'info',
  partially_delivered: 'warning',
  delivered: 'success',
  rejected: 'danger',
  cancelled: 'neutral',
};

const DELIVERY_HEALTH_LABEL: Record<ApiReplenishmentTrackingItem['deliveryHealth'], string> = {
  awaiting_approval: 'Awaiting Approval',
  on_track: 'On Track',
  due_soon: 'Due Soon',
  overdue: 'Overdue',
  received: 'Received',
  cancelled: 'Closed',
};

const DELIVERY_HEALTH_TONE: Record<ApiReplenishmentTrackingItem['deliveryHealth'], Tone> = {
  awaiting_approval: 'warning',
  on_track: 'info',
  due_soon: 'warning',
  overdue: 'danger',
  received: 'success',
  cancelled: 'neutral',
};

export const AutoProcurementPanel: React.FC<AutoProcurementPanelProps> = ({
  currency,
  canWrite,
  vendors,
  onOpenRequisition,
  onOpenPurchaseOrder,
  onNotify,
  onChanged,
  onPlanSummaryChange,
}) => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200; // card breakpoint matches invoice lists (rich cards: editable forecast controls)
  const [horizonDays, setHorizonDays] = useState<number>(21);
  const [includeHealthy, setIncludeHealthy] = useState<boolean>(false);
  const [outputMode, setOutputMode] = useState<'requisition' | 'draft_po'>('requisition');
  const [plan, setPlan] = useState<ApiReplenishmentPlan | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Per-item overrides (selected vendor, purchase quantity) and checkbox selection
  const [selectedIds, setSelectedIds] = useState<Record<number, boolean>>({});
  const [vendorOverrides, setVendorOverrides] = useState<Record<number, number>>({});
  const [qtyOverrides, setQtyOverrides] = useState<Record<number, string>>({});

  // Policy edit modal
  const [policyTarget, setPolicyTarget] = useState<ApiReplenishmentRecommendation | null>(null);
  const [policyLeadTime, setPolicyLeadTime] = useState<string>('7');
  const [policyVendorId, setPolicyVendorId] = useState<string>('');
  const [policySafetyDays, setPolicySafetyDays] = useState<string>('5');
  const [policyCoverDays, setPolicyCoverDays] = useState<string>('21');
  const [policyMinOrderQty, setPolicyMinOrderQty] = useState<string>('0');
  const [policyReorderPoint, setPolicyReorderPoint] = useState<string>('0');
  const [policyAutoEnabled, setPolicyAutoEnabled] = useState<boolean>(true);

  // Quick physical delivery receipt modal
  const [receiptTarget, setReceiptTarget] = useState<ApiReplenishmentTrackingItem | null>(null);
  const [receiptQty, setReceiptQty] = useState<string>('');
  const [receiptDate, setReceiptDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [receiptNotes, setReceiptNotes] = useState<string>('');

  const loadPlan = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const next = await commercialApi.getReplenishmentPlan({ horizonDays, includeHealthy });
      setPlan(next);
      onPlanSummaryChange?.(next.summary);

      const nextSelected: Record<number, boolean> = {};
      const nextVendors: Record<number, number> = {};
      const nextQty: Record<number, string> = {};
      for (const rec of next.recommendations) {
        const actionable =
          rec.shortageDetected &&
          rec.recommendedPurchaseQty > 0 &&
          !rec.alreadyCoveredByRequisition &&
          !rec.hasActiveReplenishmentRun;
        nextSelected[rec.itemId] = actionable;
        if (rec.selectedVendor?.vendorId) {
          nextVendors[rec.itemId] = rec.selectedVendor.vendorId;
        }
        nextQty[rec.itemId] = String(rec.recommendedPurchaseQty > 0 ? rec.recommendedPurchaseQty : rec.minOrderPurchaseQty || 1);
      }
      setSelectedIds(nextSelected);
      setVendorOverrides(nextVendors);
      setQtyOverrides(nextQty);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to compute replenishment forecast.');
    } finally {
      setLoading(false);
    }
  }, [horizonDays, includeHealthy, onPlanSummaryChange]);

  useEffect(() => {
    void loadPlan();
  }, [loadPlan]);

  const notify = useCallback(
    (msg: string, tone: 'success' | 'error' | 'warning' | 'info' = 'success') => {
      if (tone === 'error') setErrorMsg(msg);
      else setStatusMsg(msg);
      onNotify?.(msg, tone);
    },
    [onNotify]
  );

  const recommendations = plan?.recommendations ?? [];
  const trackingItems = plan?.trackingItems ?? [];
  const runs = plan?.runs ?? [];

  const chosenItemPayloads = useMemo(() => {
    return recommendations
      .filter(r => selectedIds[r.itemId])
      .map(r => {
        const chosenVendorId = vendorOverrides[r.itemId] ?? r.selectedVendor?.vendorId ?? null;
        const candidate = r.candidateVendors.find(v => v.vendorId === chosenVendorId);
        const qtyNum = Number(qtyOverrides[r.itemId] ?? r.recommendedPurchaseQty);
        return {
          itemId: r.itemId,
          vendorId: chosenVendorId,
          purchaseQty: Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : r.recommendedPurchaseQty || 1,
          unitCost: candidate?.estimatedPurchaseUnitCost ?? r.estimatedPurchaseUnitCost,
        };
      });
  }, [recommendations, selectedIds, vendorOverrides, qtyOverrides]);

  const handleExecuteReplenishment = async () => {
    if (!canWrite || chosenItemPayloads.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await commercialApi.executeReplenishment({
        outputMode,
        triggerMode: 'manual',
        requestApproval: true,
        horizonDays,
        forceDuplicate: chosenItemPayloads.some(p => {
          const rec = recommendations.find(r => r.itemId === p.itemId);
          return rec?.hasActiveReplenishmentRun;
        }),
        items: chosenItemPayloads,
      });
      if (!res.executed) {
        notify(res.message || 'No new replenishment items required execution.', 'info');
      } else {
        const docCount =
          outputMode === 'draft_po'
            ? `${res.purchaseOrders?.length || 0} draft PO(s)`
            : `${res.requisitions?.length || 0} requisition(s)`;
        notify(
          `Executed ${res.run?.runNumber || 'replenishment run'}: generated ${docCount} and submitted approval request.`,
          'success'
        );
      }
      await loadPlan();
      await onChanged?.();
    } catch (err: any) {
      notify(err?.message || 'Failed to execute automated replenishment.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveRun = async (run: any, convertToPo = true) => {
    if (!canWrite) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await commercialApi.approveReplenishmentRun(Number(run.id), {
        convertToPo,
        note: convertToPo ? 'Approved and released to supplier' : 'Requisition approved in replenishment workflow',
      });
      const poCount = res.releasedPurchaseOrders?.length ?? 0;
      notify(
        poCount > 0
          ? `Approved ${run.runNumber} and issued ${poCount} open Purchase Order(s) for delivery tracking.`
          : `Approved ${run.runNumber}.`,
        'success'
      );
      await loadPlan();
      await onChanged?.();
    } catch (err: any) {
      notify(err?.message || 'Approval action failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRejectRun = async (run: any) => {
    if (!canWrite) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.rejectReplenishmentRun(Number(run.id), 'Rejected by procurement reviewer');
      notify(`Rejected ${run.runNumber} and cancelled linked draft requests.`, 'info');
      await loadPlan();
      await onChanged?.();
    } catch (err: any) {
      notify(err?.message || 'Rejection failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReleaseDraftPo = async (poId: number, poNumber: string) => {
    if (!canWrite) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.releaseDraftPurchaseOrder(poId, 'Released from automated procurement queue');
      notify(`Released ${poNumber} to supplier for delivery tracking.`, 'success');
      await loadPlan();
      await onChanged?.();
    } catch (err: any) {
      notify(err?.message || 'Could not release draft PO.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const openPolicyModal = (rec: ApiReplenishmentRecommendation) => {
    setPolicyTarget(rec);
    setPolicyLeadTime(String(rec.leadTimeDays));
    setPolicyVendorId(rec.selectedVendor?.isItemPreferred ? String(rec.selectedVendor.vendorId) : '');
    setPolicySafetyDays(String(rec.safetyStockDays));
    setPolicyCoverDays(String(rec.targetCoverDays));
    setPolicyMinOrderQty(String(rec.minOrderPurchaseQty));
    setPolicyReorderPoint(String(rec.reorderPointUsage));
    setPolicyAutoEnabled(true);
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policyTarget || !canWrite) return;
    setBusy(true);
    try {
      await commercialApi.updateItemReplenishmentPolicy(policyTarget.itemId, {
        leadTimeDays: Number(policyLeadTime || 7),
        preferredVendorId: policyVendorId ? Number(policyVendorId) : null,
        safetyStockDays: Number(policySafetyDays || 0),
        targetCoverDays: Number(policyCoverDays || 21),
        minOrderQty: policyMinOrderQty || '0',
        reorderPoint: policyReorderPoint || '0',
        autoReplenishEnabled: policyAutoEnabled,
      });
      notify(`Updated replenishment policy for ${policyTarget.name}.`, 'success');
      setPolicyTarget(null);
      await loadPlan();
    } catch (err: any) {
      notify(err?.message || 'Failed to update replenishment policy.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const openReceiptModal = (item: ApiReplenishmentTrackingItem) => {
    setReceiptTarget(item);
    setReceiptQty(String(item.remainingPurchaseQty > 0 ? item.remainingPurchaseQty : item.orderedPurchaseQty));
    setReceiptDate(new Date().toISOString().slice(0, 10));
    setReceiptNotes(`Delivery against ${item.runNumber} (${item.poNumber || 'PO'})`);
  };

  const handleRecordReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiptTarget || !receiptTarget.purchaseOrderId || !receiptTarget.purchaseOrderLineId) return;
    setBusy(true);
    try {
      const res = await commercialApi.recordGoodsReceipt({
        purchaseOrderId: receiptTarget.purchaseOrderId,
        receiptDate,
        notes: receiptNotes || null,
        lines: [
          {
            poLineId: receiptTarget.purchaseOrderLineId,
            receiveQty: receiptQty,
          },
        ],
      });
      notify(
        `Recorded ${res.goodsReceipt?.receiptNumber || 'goods receipt'} for ${receiptTarget.itemName} (PO status: ${res.poStatus}).`,
        'success'
      );
      setReceiptTarget(null);
      await loadPlan();
      await onChanged?.();
    } catch (err: any) {
      notify(err?.message || 'Failed to record goods receipt.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !plan) {
    return <LoadingState label="Computing shortage forecast, supplier scores & delivery pipeline…" rows={5} />;
  }

  const summary = plan?.summary;
  const allChecked =
    recommendations.length > 0 && recommendations.every(r => Boolean(selectedIds[r.itemId]));

  return (
    <div className="space-y-6">
      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}
      {statusMsg && (
        <InlineAlert tone="success" onDismiss={() => setStatusMsg(null)}>
          {statusMsg}
        </InlineAlert>
      )}

      {/* KPI Summary Strip — PrimeERPsystem Rounding Analytics card design (shared StatCard) */}
      {summary && (
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[1200px]:grid-cols-4">
          <StatCard
            label="Detected Shortages"
            value={summary.shortagesDetectedCount}
            tone={summary.criticalCount > 0 ? 'rose' : summary.shortagesDetectedCount > 0 ? 'amber' : 'emerald'}
            icon={<AlertTriangle className="h-4 w-4" />}
            hint={`${summary.criticalCount} critical · ${summary.highCount} high · ${summary.totalMonitoredItems} monitored`}
          />
          <StatCard
            label="Uncovered Replenishment Value"
            value={formatCurrency(summary.estimatedUncoveredOrderValue, currency)}
            tone="blue"
            icon={<ShoppingCart className="h-4 w-4" />}
            hint={`${summary.uncoveredActionableCount} actionable · ${summary.coveredByRequisitionCount} covered by req`}
          />
          <StatCard
            label="Approval Queue"
            value={summary.pendingApprovalRunsCount}
            tone={summary.pendingApprovalRunsCount > 0 ? 'amber' : 'neutral'}
            icon={<ShieldCheck className="h-4 w-4" />}
            hint={`${summary.awaitingPoConversionCount} approved awaiting PO issue`}
          />
          <StatCard
            label="Active & Overdue Deliveries"
            value={summary.inTransitPoCount}
            tone={summary.overdueDeliveriesCount > 0 ? 'rose' : 'emerald'}
            icon={<Truck className="h-4 w-4" />}
            hint={`${summary.overdueDeliveriesCount} overdue · ${summary.deliveredRunsCount} completed runs`}
          />
        </div>
      )}

      {/* Step 1-4: Shortage Forecast, Qty Calculation, Supplier Selection & Execution */}
      <Panel bodyClassName="p-0">
        <div className="register-toolbar flex-col items-stretch justify-between gap-3 min-[900px]:flex-row min-[900px]:items-center">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden="true" />
            <span
              className="section-title min-w-0 truncate"
              title="Automated Shortage Forecast & Supplier Selection"
            >
              Automated Shortage Forecast &amp; Supplier Selection
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeHealthy}
                onChange={e => setIncludeHealthy(e.target.checked)}
                className="rounded border-slate-300 dark:border-white/20"
              />
              <span>Show healthy stock</span>
            </label>
            <Select
              aria-label="Forecast horizon"
              value={String(horizonDays)}
              onChange={e => setHorizonDays(Number(e.target.value))}
              className="w-full min-[600px]:w-36 shrink-0"
            >
              <option value="14">14-day horizon</option>
              <option value="21">21-day horizon</option>
              <option value="30">30-day horizon</option>
              <option value="60">60-day horizon</option>
            </Select>
            <Select
              aria-label="Replenishment document mode"
              value={outputMode}
              onChange={e => setOutputMode(e.target.value as 'requisition' | 'draft_po')}
              className="w-full min-[600px]:w-48 shrink-0"
            >
              <option value="requisition">Generate Purchase Requisitions</option>
              <option value="draft_po">Generate Draft POs (Per Supplier)</option>
            </Select>
            <Button
              variant="secondary"
              size="sm"
              className="shrink-0"
              onClick={() => void loadPlan()}
              loading={loading}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Refresh
            </Button>
            {canWrite && (
              <Button
                variant="primary"
                size="sm"
                className="shrink-0"
                loading={busy}
                loadingLabel="Submitting…"
                disabled={chosenItemPayloads.length === 0}
                onClick={handleExecuteReplenishment}
                icon={<ShoppingCart className="h-3.5 w-3.5" />}
              >
                Run Auto-Replenishment ({chosenItemPayloads.length})
              </Button>
            )}
          </div>
        </div>
        <p className="px-4 pt-3 text-caption leading-relaxed text-slate-500 dark:text-slate-400">
          Projects lead-time depletion from 30-day consumption and committed press/contract demand, calculates purchase-unit replenishment quantities, and ranks suppliers.
        </p>
        {recommendations.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3 px-4 py-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
            <span className="shrink-0 font-semibold text-slate-900 dark:text-white">
              All stocked raw materials are healthy
            </span>
            <span className="min-w-0 flex-1 text-xs text-slate-500 dark:text-slate-400">
              No stocked items fall below their reorder point, committed job demand, or lead-time safety buffer over the selected horizon.
            </span>
            <Button variant="secondary" size="sm" className="shrink-0" onClick={() => setIncludeHealthy(true)}>
              Inspect all stocked materials
            </Button>
          </div>
        ) : isMobileLayout ? (
          <div className="p-3 space-y-3">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                aria-label="Select all forecast items"
                checked={allChecked}
                onChange={() => {
                  const next: Record<number, boolean> = {};
                  for (const r of recommendations) next[r.itemId] = !allChecked;
                  setSelectedIds(next);
                }}
              />
              <span>Select all forecast items ({recommendations.length})</span>
            </label>
            <div className="record-card-list">
              {recommendations.map(rec => {
                const chosenVendorId = vendorOverrides[rec.itemId] ?? rec.selectedVendor?.vendorId ?? 0;
                const chosenVendor =
                  rec.candidateVendors.find(c => c.vendorId === chosenVendorId) ?? rec.selectedVendor;
                const qtyNum = Number(qtyOverrides[rec.itemId] ?? rec.recommendedPurchaseQty);
                const unitPrice = chosenVendor?.estimatedPurchaseUnitCost ?? rec.estimatedPurchaseUnitCost;
                const rowTotal = Math.max(0, (Number.isFinite(qtyNum) ? qtyNum : 0) * unitPrice);

                return (
                  <MobileRecordCard
                    key={rec.itemId}
                    recordId={`forecast-${rec.itemId}`}
                    title={rec.name}
                    subtitle={`${rec.sku} · 1 ${rec.purchaseUnit} = ${rec.conversionFactor} ${rec.usageUnit}`}
                    selected={Boolean(selectedIds[rec.itemId])}
                    selectLabel={`Select ${rec.name}`}
                    onToggleSelect={() =>
                      setSelectedIds(prev => ({ ...prev, [rec.itemId]: !prev[rec.itemId] }))
                    }
                    badge={
                      <div className="flex flex-wrap items-center gap-1">
                        <StatusBadge tone={rec.shortageDetected ? URGENCY_TONE[rec.urgency] : 'success'}>
                          {rec.shortageDetected ? rec.urgency.toUpperCase() : 'HEALTHY'}
                        </StatusBadge>
                        {rec.hasActiveReplenishmentRun && (
                          <StatusBadge tone="purple">Active Run</StatusBadge>
                        )}
                        {rec.alreadyCoveredByRequisition && (
                          <StatusBadge tone="info">Covered by Req</StatusBadge>
                        )}
                      </div>
                    }
                    amount={formatCurrency(rowTotal, currency)}
                    amountLabel="Est. cost"
                    fields={[
                      {
                        label: 'Supply Position',
                        value: `Avail ${rec.availableUsage.toLocaleString()} · Net ${rec.netSupplyPositionUsage.toLocaleString()} ${rec.usageUnit}`,
                        mono: true,
                      },
                      {
                        label: 'Burn & Cover',
                        value: `${rec.dailyBurnRateUsage}/day · ${rec.daysOfCover !== null ? `${rec.daysOfCover}d` : '—'}`,
                        mono: true,
                      },
                      ...(rec.shortageReasons[0]
                        ? [{ label: 'Alert', value: rec.shortageReasons[0], fullWidth: true }]
                        : []),
                    ]}
                    detailsLabel="Order Qty & Supplier"
                    details={
                      <div className="space-y-3 pt-1">
                        <div>
                          <label className="app-label">Order Qty ({rec.purchaseUnit})</label>
                          <div className="flex items-center gap-2">
                            <Input
                              type="number"
                              min="0.01"
                              step="any"
                              mono
                              disabled={!canWrite}
                              aria-label={`Order quantity for ${rec.name}`}
                              value={qtyOverrides[rec.itemId] ?? String(rec.recommendedPurchaseQty)}
                              onChange={e =>
                                setQtyOverrides(prev => ({ ...prev, [rec.itemId]: e.target.value }))
                              }
                              className="flex-1 text-right tabular-nums"
                            />
                            <span className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                              = {Math.round((Number.isFinite(qtyNum) ? qtyNum : 0) * rec.conversionFactor).toLocaleString()} {rec.usageUnit}
                            </span>
                          </div>
                        </div>
                        <div>
                          <label className="app-label">Selected Supplier</label>
                          {rec.candidateVendors.length === 0 ? (
                            <span className="text-xs font-medium text-rose-600 dark:text-rose-400">
                              No active supplier configured
                            </span>
                          ) : (
                            <>
                              <Select
                                aria-label={`Supplier for ${rec.name}`}
                                disabled={!canWrite}
                                value={String(chosenVendorId)}
                                onChange={e =>
                                  setVendorOverrides(prev => ({
                                    ...prev,
                                    [rec.itemId]: Number(e.target.value),
                                  }))
                                }
                              >
                                {rec.candidateVendors.map(v => (
                                  <option key={v.vendorId} value={String(v.vendorId)}>
                                    {v.vendorName} — {v.compositeScore}/100 ({v.tier})
                                  </option>
                                ))}
                              </Select>
                              {chosenVendor && (
                                <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                                  {chosenVendor.reasonSummary} · Est {formatCurrency(unitPrice, currency)}/{rec.purchaseUnit}
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    }
                    actions={
                      canWrite ? (
                        <button
                          type="button"
                          onClick={() => openPolicyModal(rec)}
                          title="Configure lead time, MOQ, safety days & preferred supplier"
                          className="inline-flex items-center gap-1 rounded px-2 py-1 text-2xs font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.08]"
                        >
                          <Settings2 className="h-3.5 w-3.5" /> Policy
                        </button>
                      ) : undefined
                    }
                  />
                );
              })}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
                <tr>
                  <th className="px-3 py-3 w-9">
                    <input
                      type="checkbox"
                      aria-label="Select all forecast items"
                      checked={allChecked}
                      onChange={() => {
                        const next: Record<number, boolean> = {};
                        for (const r of recommendations) next[r.itemId] = !allChecked;
                        setSelectedIds(next);
                      }}
                    />
                  </th>
                  <th className="px-4 py-3">MATERIAL &amp; POLICY</th>
                  <th className="px-4 py-3">NET SUPPLY POSITION</th>
                  <th className="px-4 py-3">BURN &amp; STOCKOUT RISK</th>
                  <th className="px-4 py-3 w-36">ORDER QTY</th>
                  <th className="px-4 py-3 min-w-[230px]">SELECTED SUPPLIER</th>
                  <th className="px-4 py-3 text-right">EST. COST</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {recommendations.map(rec => {
                  const chosenVendorId = vendorOverrides[rec.itemId] ?? rec.selectedVendor?.vendorId ?? 0;
                  const chosenVendor =
                    rec.candidateVendors.find(c => c.vendorId === chosenVendorId) ?? rec.selectedVendor;
                  const qtyNum = Number(qtyOverrides[rec.itemId] ?? rec.recommendedPurchaseQty);
                  const unitPrice = chosenVendor?.estimatedPurchaseUnitCost ?? rec.estimatedPurchaseUnitCost;
                  const rowTotal = Math.max(0, (Number.isFinite(qtyNum) ? qtyNum : 0) * unitPrice);

                  return (
                    <tr key={rec.itemId} className="align-top transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50">
                      <td className="px-3 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${rec.name}`}
                          checked={Boolean(selectedIds[rec.itemId])}
                          onChange={e =>
                            setSelectedIds(prev => ({ ...prev, [rec.itemId]: e.target.checked }))
                          }
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-semibold text-slate-900 dark:text-white">{rec.name}</div>
                            <div className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                              {rec.sku} · 1 {rec.purchaseUnit} = {rec.conversionFactor} {rec.usageUnit}
                            </div>
                          </div>
                          {canWrite && (
                            <button
                              type="button"
                              onClick={() => openPolicyModal(rec)}
                              title="Configure lead time, MOQ, safety days & preferred supplier"
                              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.08] dark:hover:text-white"
                            >
                              <Settings2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5 text-2xs text-slate-500 dark:text-slate-400">
                          <span>Lead: {rec.leadTimeDays}d</span>
                          <span>· Safety: {rec.safetyStockDays}d</span>
                          <span>· ROP: {rec.reorderPointUsage}</span>
                          {rec.minOrderPurchaseQty > 0 && <span>· MOQ: {rec.minOrderPurchaseQty}</span>}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          Avail: {rec.availableUsage.toLocaleString()} {rec.usageUnit}
                        </div>
                        <div className="text-2xs text-emerald-700 dark:text-emerald-400">
                          + Open PO: {rec.incomingPoUsage.toLocaleString()}
                          {rec.pendingRequisitionUsage > 0 && ` · Req: ${rec.pendingRequisitionUsage.toLocaleString()}`}
                        </div>
                        <div className="text-2xs text-amber-700 dark:text-amber-400">
                          - Committed: {rec.totalCommittedDemandUsage.toLocaleString()}
                        </div>
                        <div className="text-2xs text-slate-500 dark:text-slate-400">
                          = Net: {rec.netSupplyPositionUsage.toLocaleString()}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={rec.shortageDetected ? URGENCY_TONE[rec.urgency] : 'success'}>
                            {rec.shortageDetected ? rec.urgency.toUpperCase() : 'HEALTHY'}
                          </StatusBadge>
                          {rec.hasActiveReplenishmentRun && (
                            <StatusBadge tone="purple">Active Run</StatusBadge>
                          )}
                          {rec.alreadyCoveredByRequisition && (
                            <StatusBadge tone="info">Covered by Req</StatusBadge>
                          )}
                        </div>
                        <div className="mt-1 font-mono text-2xs text-slate-700 dark:text-slate-300 tabular-nums">
                          Burn: {rec.dailyBurnRateUsage}/day · Cover:{' '}
                          {rec.daysOfCover !== null ? `${rec.daysOfCover}d` : '—'}
                          {rec.projectedStockoutDate && ` (${rec.projectedStockoutDate})`}
                        </div>
                        {rec.shortageReasons[0] && (
                          <p className="mt-1 max-w-xs text-2xs leading-snug text-slate-600 dark:text-slate-400">
                            {rec.shortageReasons[0]}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <Input
                            type="number"
                            min="0.01"
                            step="any"
                            mono
                            disabled={!canWrite}
                            aria-label={`Order quantity for ${rec.name}`}
                            value={qtyOverrides[rec.itemId] ?? String(rec.recommendedPurchaseQty)}
                            onChange={e =>
                              setQtyOverrides(prev => ({ ...prev, [rec.itemId]: e.target.value }))
                            }
                            className="w-24 text-right tabular-nums"
                          />
                          <span className="text-2xs text-slate-500 dark:text-slate-400">
                            {rec.purchaseUnit}
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-2xs text-slate-500 dark:text-slate-400 tabular-nums">
                          = {Math.round((Number.isFinite(qtyNum) ? qtyNum : 0) * rec.conversionFactor).toLocaleString()}{' '}
                          {rec.usageUnit}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {rec.candidateVendors.length === 0 ? (
                          <span className="text-xs font-medium text-rose-600 dark:text-rose-400">
                            No active supplier configured
                          </span>
                        ) : (
                          <>
                            <Select
                              aria-label={`Supplier for ${rec.name}`}
                              disabled={!canWrite}
                              value={String(chosenVendorId)}
                              onChange={e =>
                                setVendorOverrides(prev => ({
                                  ...prev,
                                  [rec.itemId]: Number(e.target.value),
                                }))
                              }
                            >
                              {rec.candidateVendors.map(v => (
                                <option key={v.vendorId} value={String(v.vendorId)}>
                                  {v.vendorName} — {v.compositeScore}/100 ({v.tier})
                                </option>
                              ))}
                            </Select>
                            {chosenVendor && (
                              <div className="mt-1 text-2xs leading-snug text-slate-500 dark:text-slate-400">
                                {chosenVendor.reasonSummary} · Est {formatCurrency(unitPrice, currency)}/{rec.purchaseUnit}
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        {formatCurrency(rowTotal, currency)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Step 5-6: Approval Queue & End-to-End Delivery Tracking */}
      <Panel
        title="Replenishment Runs, Approvals & Delivery Tracking"
        description="Tracks every replenishment batch through approval, PO issuance, expected arrival window, and physical goods receipt into inventory."
        icon={<Truck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
        bodyClassName="space-y-4"
      >
        {runs.length === 0 ? (
          <EmptyState
            title="No automated replenishment runs yet"
            description="Select uncovered shortage materials above and click Run Auto-Replenishment to generate supplier orders and start approval + delivery tracking."
            icon={<Package className="h-6 w-6" />}
          />
        ) : (
          <>
            {/* Pending / Active Run Action Bar */}
            <div className="space-y-2.5">
              {runs
                .filter(r => ['pending_approval', 'approved'].includes(r.status))
                .map(run => (
                  <div
                    key={run.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200/80 bg-amber-50/70 px-4 py-3 dark:border-amber-500/25 dark:bg-amber-500/10"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                          {run.runNumber}
                        </span>
                        <StatusBadge tone="warning">
                          {run.status === 'pending_approval' ? 'Pending Approval' : 'Approved · Ready for PO'}
                        </StatusBadge>
                        <StatusBadge tone="neutral">
                          {run.outputMode === 'draft_po' ? 'Draft POs' : 'Purchase Requisitions'}
                        </StatusBadge>
                        {run.approvalRequestId && (
                          <span className="font-mono text-2xs text-slate-600 dark:text-slate-300">
                            Approval #{run.approvalRequestId} ({run.approvalStatus || 'pending'})
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-2xs text-slate-600 dark:text-slate-300">
                        {run.itemCount} item(s) · Est. total{' '}
                        <strong className="font-mono">{formatCurrency(run.totalEstimated, currency)}</strong> ·{' '}
                        {run.notes}
                      </p>
                    </div>
                    {canWrite && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="emerald"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleApproveRun(run, true)}
                          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                        >
                          {run.outputMode === 'draft_po'
                            ? 'Approve & Release POs'
                            : 'Approve & Issue POs'}
                        </Button>
                        {run.outputMode === 'requisition' && run.status === 'pending_approval' && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => void handleApproveRun(run, false)}
                          >
                            Approve Req Only
                          </Button>
                        )}
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleRejectRun(run)}
                          icon={<XCircle className="h-3.5 w-3.5" />}
                        >
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
            </div>

            <div className="surface overflow-hidden">
              {isMobileLayout ? (
                <div className="record-card-list p-3">
                  {trackingItems.map(item => (
                    <MobileRecordCard
                      key={item.id}
                      recordId={`track-${item.id}`}
                      title={item.itemName}
                      subtitle={`${item.runNumber} · ${item.vendorName} (${item.supplierScore}/100)`}
                      badge={
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusBadge tone={STAGE_TONE[item.stage]}>
                            {STAGE_LABEL[item.stage]}
                          </StatusBadge>
                          <StatusBadge tone={DELIVERY_HEALTH_TONE[item.deliveryHealth]}>
                            {DELIVERY_HEALTH_LABEL[item.deliveryHealth]}
                          </StatusBadge>
                        </div>
                      }
                      amount={formatCurrency(item.estimatedTotal, currency)}
                      amountLabel="Est. total"
                      fields={[
                        {
                          label: 'Progress',
                          value: `${item.receivedPurchaseQty} / ${item.orderedPurchaseQty} ${item.purchaseUnit} (${item.receiptProgressPct}%)`,
                          mono: true,
                        },
                        {
                          label: 'Expected ETA',
                          value: item.expectedDeliveryDate || '—',
                          mono: true,
                        },
                        ...(item.requisitionId && item.requisitionNumber
                          ? [{
                              label: 'Requisition',
                              value: (
                                <button
                                  type="button"
                                  onClick={() => onOpenRequisition?.(item.requisitionId!)}
                                  className="font-mono font-semibold text-brand-600 hover:underline dark:text-brand-400"
                                >
                                  {item.requisitionNumber} ({item.requisitionStatus})
                                </button>
                              ),
                            }]
                          : []),
                        ...(item.purchaseOrderId && item.poNumber
                          ? [{
                              label: 'Purchase Order',
                              value: (
                                <button
                                  type="button"
                                  onClick={() => onOpenPurchaseOrder?.(item.purchaseOrderId!)}
                                  className="font-mono font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                                >
                                  {item.poNumber} ({item.poStatus})
                                </button>
                              ),
                            }]
                          : []),
                      ]}
                      actions={
                        <>
                          {canWrite && item.stage === 'draft_po_pending_approval' && item.purchaseOrderId && (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleReleaseDraftPo(item.purchaseOrderId!, item.poNumber || 'PO')}
                              icon={<ArrowRight className="h-3.5 w-3.5" />}
                            >
                              Release PO
                            </Button>
                          )}
                          {canWrite &&
                            (item.stage === 'po_ordered' || item.stage === 'partially_delivered') &&
                            item.purchaseOrderId &&
                            item.purchaseOrderLineId && (
                              <Button
                                variant="emerald"
                                size="sm"
                                disabled={busy}
                                onClick={() => openReceiptModal(item)}
                                icon={<PackageCheck className="h-3.5 w-3.5" />}
                              >
                                Record Delivery
                              </Button>
                            )}
                          {item.stage === 'delivered' && (
                            <span className="inline-flex items-center gap-1 text-2xs font-semibold text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="h-3.5 w-3.5" /> Fulfilled
                            </span>
                          )}
                        </>
                      }
                    />
                  ))}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
                      <tr>
                        <th className="px-4 py-3">RUN &amp; ITEM</th>
                        <th className="px-4 py-3">SUPPLIER &amp; SCORE</th>
                        <th className="px-4 py-3">LINKED DOCUMENTS</th>
                        <th className="px-4 py-3">PIPELINE STAGE</th>
                        <th className="px-4 py-3">DELIVERY PROGRESS</th>
                        <th className="px-4 py-3">EXPECTED ETA &amp; HEALTH</th>
                        <th className="px-4 py-3 text-right">NEXT ACTION</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {trackingItems.map(item => (
                        <tr key={item.id} className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50">
                          <td className="px-4 py-3">
                            <div className="font-mono text-2xs font-bold text-slate-500 dark:text-slate-400">
                              {item.runNumber}
                            </div>
                            <div className="font-semibold text-slate-900 dark:text-white">{item.itemName}</div>
                            <div className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                              {item.itemSku} · {formatCurrency(item.estimatedTotal, currency)}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-slate-800 dark:text-slate-200">{item.vendorName}</div>
                            <div className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                              Score: {item.supplierScore}/100
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs">
                            <div className="flex flex-col items-start gap-1">
                              {item.requisitionId && item.requisitionNumber && (
                                <button
                                  type="button"
                                  onClick={() => onOpenRequisition?.(item.requisitionId!)}
                                  className="text-brand-600 hover:underline dark:text-brand-400 font-semibold"
                                >
                                  {item.requisitionNumber} ({item.requisitionStatus})
                                </button>
                              )}
                              {item.purchaseOrderId && item.poNumber && (
                                <button
                                  type="button"
                                  onClick={() => onOpenPurchaseOrder?.(item.purchaseOrderId!)}
                                  className="text-emerald-700 hover:underline dark:text-emerald-400 font-semibold"
                                >
                                  {item.poNumber} ({item.poStatus})
                                </button>
                              )}
                              {!item.requisitionId && !item.purchaseOrderId && (
                                <span className="text-2xs text-slate-400">—</span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge tone={STAGE_TONE[item.stage]}>
                              {STAGE_LABEL[item.stage]}
                            </StatusBadge>
                          </td>
                          <td className="px-4 py-3 min-w-[160px]">
                            <div className="flex items-center justify-between font-mono text-2xs tabular-nums text-slate-700 dark:text-slate-300">
                              <span>
                                {item.receivedPurchaseQty} / {item.orderedPurchaseQty} {item.purchaseUnit}
                              </span>
                              <span>{item.receiptProgressPct}%</span>
                            </div>
                            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  item.receiptProgressPct >= 100
                                    ? 'bg-emerald-500'
                                    : item.receiptProgressPct > 0
                                    ? 'bg-amber-500'
                                    : 'bg-brand-500'
                                }`}
                                style={{ width: `${Math.max(item.receiptProgressPct, item.stage === 'po_ordered' ? 6 : 0)}%` }}
                              />
                            </div>
                            {item.lastReceiptDate && (
                              <div className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                                Last GR: {item.lastReceiptDate} ({item.receiptCount})
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-mono text-xs text-slate-700 dark:text-slate-300">
                              {item.expectedDeliveryDate || '—'}
                            </div>
                            <div className="mt-1 flex items-center gap-1.5">
                              <StatusBadge tone={DELIVERY_HEALTH_TONE[item.deliveryHealth]}>
                                {DELIVERY_HEALTH_LABEL[item.deliveryHealth]}
                              </StatusBadge>
                              {item.daysUntilExpected !== null &&
                                ['on_track', 'due_soon', 'overdue'].includes(item.deliveryHealth) && (
                                  <span className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                                    {item.daysUntilExpected < 0
                                      ? `${Math.abs(item.daysUntilExpected)}d late`
                                      : `${item.daysUntilExpected}d left`}
                                  </span>
                                )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {canWrite && item.stage === 'draft_po_pending_approval' && item.purchaseOrderId && (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleReleaseDraftPo(item.purchaseOrderId!, item.poNumber || 'PO')}
                                icon={<ArrowRight className="h-3.5 w-3.5" />}
                              >
                                Release PO
                              </Button>
                            )}
                            {canWrite &&
                              (item.stage === 'po_ordered' || item.stage === 'partially_delivered') &&
                              item.purchaseOrderId &&
                              item.purchaseOrderLineId && (
                                <Button
                                  variant="emerald"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => openReceiptModal(item)}
                                  icon={<PackageCheck className="h-3.5 w-3.5" />}
                                >
                                  Record Delivery
                                </Button>
                              )}
                            {item.stage === 'delivered' && (
                              <span className="inline-flex items-center gap-1 text-2xs font-semibold text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Fulfilled
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </Panel>

      {/* Item Replenishment Policy Modal */}
      <ModalShell open={Boolean(policyTarget)} onClose={() => setPolicyTarget(null)} size="md">
        <ModalHeader
          title={`Replenishment Policy — ${policyTarget?.name || ''}`}
          subtitle="Configure supplier lead time, buffer days, minimum order qty & preferred vendor"
          icon={<Settings2 className="h-4 w-4" />}
          onClose={() => setPolicyTarget(null)}
        />
        <form onSubmit={handleSavePolicy}>
          <ModalBody columns={1}>
            <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-2">
              <FormField label="Supplier Lead Time (days)" required>
                <Input
                  type="number"
                  min="1"
                  max="180"
                  value={policyLeadTime}
                  onChange={e => setPolicyLeadTime(e.target.value)}
                />
              </FormField>
              <FormField label="Safety Stock Buffer (days)" required>
                <Input
                  type="number"
                  min="0"
                  max="90"
                  value={policySafetyDays}
                  onChange={e => setPolicySafetyDays(e.target.value)}
                />
              </FormField>
              <FormField label="Target Stock Cover (days)" required>
                <Input
                  type="number"
                  min="1"
                  max="180"
                  value={policyCoverDays}
                  onChange={e => setPolicyCoverDays(e.target.value)}
                />
              </FormField>
              <FormField
                label={`Min Order Qty (${policyTarget?.purchaseUnit || 'Unit'})`}
              >
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={policyMinOrderQty}
                  onChange={e => setPolicyMinOrderQty(e.target.value)}
                />
              </FormField>
              <FormField
                label={`Reorder Point (${policyTarget?.usageUnit || 'Unit'})`}
              >
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={policyReorderPoint}
                  onChange={e => setPolicyReorderPoint(e.target.value)}
                />
              </FormField>
              <FormField label="Designated Preferred Supplier">
                <Select
                  value={policyVendorId}
                  onChange={e => setPolicyVendorId(e.target.value)}
                >
                  <option value="">Auto-rank all active suppliers</option>
                  {vendors.map(v => (
                    <option key={v.id} value={String(v.id)}>
                      {v.companyName || v.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={policyAutoEnabled}
                onChange={e => setPolicyAutoEnabled(e.target.checked)}
              />
              <span>Include item in automated replenishment shortage scans</span>
            </label>
          </ModalBody>
          <ModalFooter
            onCancel={() => setPolicyTarget(null)}
            submitLabel="Save Policy"
            busy={busy}
          />
        </form>
      </ModalShell>

      {/* Quick Goods Receipt Modal */}
      <ModalShell open={Boolean(receiptTarget)} onClose={() => setReceiptTarget(null)} size="md">
        <ModalHeader
          title={`Record Delivery — ${receiptTarget?.poNumber || ''}`}
          subtitle={`${receiptTarget?.itemName || ''} from ${receiptTarget?.vendorName || ''}`}
          icon={<PackageCheck className="h-4 w-4" />}
          tone="emerald"
          onClose={() => setReceiptTarget(null)}
        />
        <form onSubmit={handleRecordReceipt}>
          <ModalBody columns={1}>
            <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-2">
              <FormField
                label={`Quantity Received (${receiptTarget?.purchaseUnit || 'Unit'})`}
                hint={`Remaining open: ${receiptTarget?.remainingPurchaseQty ?? 0} ${receiptTarget?.purchaseUnit || ''}`}
                required
              >
                <Input
                  type="number"
                  min="0.01"
                  max={receiptTarget?.remainingPurchaseQty || undefined}
                  step="any"
                  mono
                  value={receiptQty}
                  onChange={e => setReceiptQty(e.target.value)}
                />
              </FormField>
              <FormField label="Receipt Date" required>
                <Input
                  type="date"
                  value={receiptDate}
                  onChange={e => setReceiptDate(e.target.value)}
                />
              </FormField>
            </div>
            <FormField label="Receiving Notes">
              <Input
                value={receiptNotes}
                onChange={e => setReceiptNotes(e.target.value)}
                placeholder="Delivery note / waybill reference"
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setReceiptTarget(null)}
            submitLabel="Post Goods Receipt"
            tone="emerald"
            busy={busy}
          />
        </form>
      </ModalShell>
    </div>
  );
};
