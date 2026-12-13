/**
 * Automated Procurement & Replenishment Workflow Engine
 * ---------------------------------------------------------------------------
 * Connects inventory reorder/lead-time/shortage forecasting, supplier scoring,
 * requisition / draft purchase order generation, approval gating, and delivery
 * tracking into a cohesive end-to-end replenishment pipeline:
 *
 *   1. Detect future shortage (on-hand - reserved + incoming open POs - committed
 *      job/milestone demand vs 30-day burn rate * lead time + safety buffer).
 *   2. Calculate required replenishment quantity (cover target stock + committed
 *      demand, subtract open POs & unconverted requisitions, convert usage units
 *      to whole purchase units, enforce MOQ).
 *   3. Score & select the best eligible supplier (from BI supplier performance,
 *      preferred flags, item purchasing history & competitive unit pricing).
 *   4. Generate Purchase Requisition OR grouped Draft Purchase Order(s).
 *   5. Request & enforce approval (requisition workflow + approval_requests).
 *   6. Track resulting PO & physical delivery status (in-transit / overdue /
 *      partially delivered / received).
 */
import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import {
  addDaysToIso,
  assertIsoDate,
  divRoundBigInt,
  formatDecimal6,
  generateNextDocNumber,
  multiplyQty6ByRate4,
  parseDecimal6,
  todayIsoDate,
} from './commercialHelpers.ts';
import { getSupplierPerformance, type SupplierPerformanceRow } from './biForecastingService.ts';
import {
  approveApprovalRequest,
  consumeApprovalRequest,
} from './approvalService.ts';
import {
  approvePurchaseRequisition,
  createPurchaseRequisition,
} from './procurementService.ts';

export type ReplenishmentOutputMode = 'requisition' | 'draft_po';
export type ShortageUrgency = 'critical' | 'high' | 'medium' | 'low';
export type DeliveryHealth = 'awaiting_approval' | 'on_track' | 'due_soon' | 'overdue' | 'received' | 'cancelled';

export interface CandidateSupplierOption {
  vendorId: number;
  vendorCode: string;
  vendorName: string;
  status: string;
  tier: SupplierPerformanceRow['tier'];
  performanceScore: number | null;
  compositeScore: number;
  isPreferredVendor: boolean;
  isItemPreferred: boolean;
  defaultLeadTimeDays: number;
  historicalOrderCount: number;
  lastPurchaseUnitCost: number | null;
  estimatedPurchaseUnitCost: number;
  onTimeDeliveryPct: number | null;
  overduePoCount: number;
  reasonSummary: string;
}

export interface ReplenishmentRecommendation {
  itemId: number;
  sku: string;
  name: string;
  itemType: string;
  purchaseUnit: string;
  usageUnit: string;
  conversionFactor: number;
  onHandUsage: number;
  reservedUsage: number;
  availableUsage: number;
  incomingPoUsage: number;
  pendingRequisitionUsage: number;
  committedJobDemandUsage: number;
  committedMilestoneDemandUsage: number;
  totalCommittedDemandUsage: number;
  dailyBurnRateUsage: number;
  reorderPointUsage: number;
  leadTimeDays: number;
  safetyStockDays: number;
  targetCoverDays: number;
  minOrderPurchaseQty: number;
  leadTimeDemandUsage: number;
  safetyBufferUsage: number;
  netSupplyPositionUsage: number;
  projectedStockAtLeadTimeUsage: number;
  daysOfCover: number | null;
  projectedStockoutDate: string | null;
  earliestIncomingPoDate: string | null;
  shortageDetected: boolean;
  alreadyCoveredByRequisition: boolean;
  hasActiveReplenishmentRun: boolean;
  shortageReasons: string[];
  urgency: ShortageUrgency;
  targetStockUsage: number;
  netShortfallUsage: number;
  recommendedPurchaseQty: number;
  recommendedUsageQty: number;
  estimatedPurchaseUnitCost: number;
  estimatedTotalCost: number;
  selectedVendor: CandidateSupplierOption | null;
  candidateVendors: CandidateSupplierOption[];
}

export interface ReplenishmentTrackingItem {
  id: number;
  runId: number;
  runNumber: string;
  outputMode: ReplenishmentOutputMode;
  runStatus: string;
  approvalRequestId: number | null;
  approvalStatus: string | null;
  itemId: number;
  itemSku: string;
  itemName: string;
  purchaseUnit: string;
  usageUnit: string;
  conversionFactor: number;
  vendorId: number;
  vendorName: string;
  supplierScore: number;
  selectionReason: string;
  urgency: ShortageUrgency;
  recommendedPurchaseQty: number;
  approvedPurchaseQty: number;
  estimatedUnitCost: number;
  estimatedTotal: number;
  requisitionId: number | null;
  requisitionNumber: string | null;
  requisitionStatus: string | null;
  purchaseOrderId: number | null;
  purchaseOrderLineId: number | null;
  poNumber: string | null;
  poStatus: string | null;
  orderedPurchaseQty: number;
  receivedPurchaseQty: number;
  remainingPurchaseQty: number;
  receiptProgressPct: number;
  expectedDeliveryDate: string | null;
  lastReceiptDate: string | null;
  receiptCount: number;
  daysUntilExpected: number | null;
  deliveryHealth: DeliveryHealth;
  stage:
    | 'pending_approval'
    | 'requisition_approved'
    | 'draft_po_pending_approval'
    | 'po_ordered'
    | 'partially_delivered'
    | 'delivered'
    | 'rejected'
    | 'cancelled';
  createdAt: string;
}

export interface ReplenishmentPlanSummary {
  asOfDate: string;
  horizonDays: number;
  totalMonitoredItems: number;
  shortagesDetectedCount: number;
  criticalCount: number;
  highCount: number;
  uncoveredActionableCount: number;
  coveredByRequisitionCount: number;
  estimatedUncoveredOrderValue: number;
  pendingApprovalRunsCount: number;
  awaitingPoConversionCount: number;
  inTransitPoCount: number;
  overdueDeliveriesCount: number;
  deliveredRunsCount: number;
}

export interface ReplenishmentPlanResult {
  summary: ReplenishmentPlanSummary;
  recommendations: ReplenishmentRecommendation[];
  allItemsCount: number;
  trackingItems: ReplenishmentTrackingItem[];
  runs: any[];
}

function n(val: unknown, fallback = 0): number {
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function r2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function r4(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${toIso.slice(0, 10)}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

/**
 * Compute full automated procurement plan:
 *   - shortage forecast per stocked item
 *   - required replenishment quantity math
 *   - supplier performance & cost scoring
 *   - live end-to-end delivery tracking
 */
export async function getReplenishmentPlan(
  tx: Transaction,
  companyId: number,
  options: { horizonDays?: number; includeHealthy?: boolean } = {}
): Promise<ReplenishmentPlanResult> {
  const horizonDays = Math.min(90, Math.max(7, Math.round(options.horizonDays || 21)));
  const today = todayIsoDate();
  const horizonEnd = addDaysToIso(today, horizonDays);

  const [
    itemsRes,
    vendorsRes,
    perfSummary,
    vendorHistoryRes,
    burnJmrRes,
    burnMovRes,
    activeJmrDemandRes,
    activeJobFallbackRes,
    milestoneDemandRes,
    incomingPoRes,
    pendingReqRes,
    trackingData,
  ] = await Promise.all([
    tx.query<{
      id: number;
      sku: string;
      name: string;
      item_type: string;
      on_hand: string;
      reserved_qty: string;
      reorder_point: string;
      purchase_unit: string;
      usage_unit: string;
      conversion_factor: string;
      purchase_unit_cost: string;
      unit_cost: string;
      lead_time_days: number | null;
      preferred_vendor_id: number | null;
      safety_stock_days: number | null;
      target_cover_days: number | null;
      min_order_qty: string;
      auto_replenish_enabled: boolean;
    }>(
      `SELECT id, sku, name, item_type,
              on_hand::text,
              COALESCE(reserved_qty, 0)::text AS reserved_qty,
              COALESCE(reorder_point, 0)::text AS reorder_point,
              COALESCE(purchase_unit, 'Unit') AS purchase_unit,
              COALESCE(usage_unit, 'Unit') AS usage_unit,
              COALESCE(conversion_factor, 1)::text AS conversion_factor,
              COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
              COALESCE(unit_cost, 0)::text AS unit_cost,
              lead_time_days,
              preferred_vendor_id,
              COALESCE(safety_stock_days, 5) AS safety_stock_days,
              COALESCE(target_cover_days, 21) AS target_cover_days,
              COALESCE(min_order_qty, 0)::text AS min_order_qty,
              COALESCE(auto_replenish_enabled, TRUE) AS auto_replenish_enabled
         FROM inventory_items
        WHERE company_id = $1
          AND is_active = TRUE
          AND (item_type IN ('raw_material', 'stationery') OR COALESCE(is_stock_managed, FALSE) = TRUE)
        ORDER BY id ASC`,
      [companyId]
    ),
    tx.query<{
      id: number;
      vendor_code: string | null;
      company_name: string;
      status: string;
      vendor_category: string;
      is_preferred: boolean;
      default_lead_time_days: number | null;
    }>(
      `SELECT id, vendor_code, COALESCE(company_name, name) AS company_name,
              COALESCE(status, 'active') AS status,
              COALESCE(vendor_category, 'goods') AS vendor_category,
              COALESCE(is_preferred, FALSE) AS is_preferred,
              COALESCE(default_lead_time_days, 7) AS default_lead_time_days
         FROM vendors
        WHERE company_id = $1
          AND is_active = TRUE
          AND COALESCE(status, 'active') IN ('active', 'on_hold')
        ORDER BY is_preferred DESC, company_name ASC, id ASC`,
      [companyId]
    ),
    getSupplierPerformance(tx, companyId),
    tx.query<{
      item_id: number;
      vendor_id: number;
      order_count: string;
      last_rate: string;
      last_date: string;
    }>(
      `SELECT item_id, vendor_id, COUNT(*)::text AS order_count,
              (ARRAY_AGG(rate ORDER BY doc_date DESC, line_id DESC))[1]::text AS last_rate,
              MAX(doc_date)::text AS last_date
         FROM (
           SELECT pol.item_id, po.vendor_id, pol.rate, po.po_date AS doc_date, pol.id AS line_id
             FROM purchase_order_lines pol
             JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
            WHERE pol.company_id = $1 AND pol.item_id IS NOT NULL AND po.status <> 'cancelled'
           UNION ALL
           SELECT bl.item_id, b.vendor_id, bl.unit_cost AS rate, b.bill_date AS doc_date, bl.id AS line_id
             FROM bill_lines bl
             JOIN bills b ON b.company_id = bl.company_id AND b.id = bl.bill_id
            WHERE bl.company_id = $1 AND bl.item_id IS NOT NULL AND b.status <> 'voided'
         ) hist
        GROUP BY item_id, vendor_id`,
      [companyId]
    ),
    tx.query<{ item_id: number; consumed_30d: string }>(
      `SELECT raw_material_item_id AS item_id,
              COALESCE(SUM(actual_good_usage_qty + waste_usage_qty), 0)::text AS consumed_30d
         FROM job_material_requirements
        WHERE company_id = $1
          AND created_at >= NOW() - INTERVAL '30 days'
        GROUP BY raw_material_item_id`,
      [companyId]
    ),
    tx.query<{ item_id: number; consumed_30d: string }>(
      `SELECT item_id,
              COALESCE(SUM(ABS(quantity_delta)), 0)::text AS consumed_30d
         FROM inventory_movements
        WHERE company_id = $1
          AND movement_type IN ('production_consume', 'sale')
          AND movement_at >= NOW() - INTERVAL '30 days'
        GROUP BY item_id`,
      [companyId]
    ),
    tx.query<{ item_id: number; unissued_qty: string }>(
      `SELECT jmr.raw_material_item_id AS item_id,
              COALESCE(SUM(GREATEST(0, jmr.planned_usage_qty - jmr.issued_usage_qty)), 0)::text AS unissued_qty
         FROM job_material_requirements jmr
         JOIN printing_jobs pj ON pj.company_id = jmr.company_id AND pj.id = jmr.printing_job_id
        WHERE jmr.company_id = $1
          AND pj.status IN ('draft', 'budget_approved', 'queued', 'in_production', 'finishing')
        GROUP BY jmr.raw_material_item_id`,
      [companyId]
    ),
    tx.query<{
      raw_paper_item_id: number | null;
      raw_toner_item_id: number | null;
      sheets_used: string;
      impressions_used: string;
    }>(
      `SELECT pj.raw_paper_item_id, pj.raw_toner_item_id,
              COALESCE(pj.sheets_used, 0)::text AS sheets_used,
              COALESCE(pj.impressions_used, 0)::text AS impressions_used
         FROM printing_jobs pj
        WHERE pj.company_id = $1
          AND pj.status IN ('draft', 'budget_approved', 'queued', 'in_production', 'finishing')
          AND NOT EXISTS (
            SELECT 1 FROM job_material_requirements jmr
             WHERE jmr.company_id = pj.company_id AND jmr.printing_job_id = pj.id
          )`,
      [companyId]
    ),
    tx.query<{
      raw_paper_item_id: number | null;
      raw_toner_item_id: number | null;
      estimated_sheets: string;
      estimated_impressions: string;
    }>(
      `SELECT cam.raw_paper_item_id, cam.raw_toner_item_id,
              COALESCE(cam.estimated_sheets, 0)::text AS estimated_sheets,
              COALESCE(cam.estimated_impressions, 0)::text AS estimated_impressions
         FROM contract_assessment_milestones cam
         JOIN printing_contracts pc ON pc.company_id = cam.company_id AND pc.id = cam.contract_id
        WHERE cam.company_id = $1
          AND pc.status = 'active'
          AND cam.status = 'pending'
          AND cam.scheduled_date <= $2::DATE`,
      [companyId, horizonEnd]
    ),
    tx.query<{
      item_id: number;
      open_purchase_qty: string;
      earliest_expected_date: string | null;
    }>(
      `SELECT pol.item_id,
              COALESCE(SUM(GREATEST(0, pol.quantity - pol.received_qty)), 0)::text AS open_purchase_qty,
              MIN(po.expected_date)::text AS earliest_expected_date
         FROM purchase_order_lines pol
         JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
        WHERE pol.company_id = $1
          AND pol.item_id IS NOT NULL
          AND po.status IN ('draft', 'open', 'partially_received')
          AND pol.quantity > pol.received_qty
        GROUP BY pol.item_id`,
      [companyId]
    ),
    tx.query<{ item_id: number; pending_req_purchase_qty: string }>(
      `SELECT prl.item_id,
              COALESCE(SUM(prl.quantity), 0)::text AS pending_req_purchase_qty
         FROM purchase_requisition_lines prl
         JOIN purchase_requisitions pr ON pr.company_id = prl.company_id AND pr.id = prl.requisition_id
        WHERE prl.company_id = $1
          AND prl.item_id IS NOT NULL
          AND pr.status IN ('draft', 'submitted', 'approved')
        GROUP BY prl.item_id`,
      [companyId]
    ),
    listReplenishmentTracking(tx, companyId),
  ]);

  const perfMap = new Map<number, SupplierPerformanceRow>(
    perfSummary.suppliers.map(s => [s.vendorId, s])
  );

  // Build item->vendor history lookup
  const historyByItem = new Map<
    number,
    Map<number, { orderCount: number; lastRate: number; lastDate: string }>
  >();
  for (const row of vendorHistoryRes.rows) {
    const itemId = Number(row.item_id);
    const vendorId = Number(row.vendor_id);
    const map = historyByItem.get(itemId) ?? new Map();
    map.set(vendorId, {
      orderCount: Number(row.order_count),
      lastRate: n(row.last_rate),
      lastDate: String(row.last_date || '').slice(0, 10),
    });
    historyByItem.set(itemId, map);
  }

  const jmrBurnMap = new Map<number, number>(burnJmrRes.rows.map(r => [Number(r.item_id), n(r.consumed_30d)]));
  const movBurnMap = new Map<number, number>(burnMovRes.rows.map(r => [Number(r.item_id), n(r.consumed_30d)]));

  const jobDemandMap = new Map<number, number>();
  for (const r of activeJmrDemandRes.rows) {
    const id = Number(r.item_id);
    jobDemandMap.set(id, (jobDemandMap.get(id) ?? 0) + n(r.unissued_qty));
  }
  for (const r of activeJobFallbackRes.rows) {
    if (r.raw_paper_item_id) {
      const id = Number(r.raw_paper_item_id);
      jobDemandMap.set(id, (jobDemandMap.get(id) ?? 0) + n(r.sheets_used));
    }
    if (r.raw_toner_item_id) {
      const id = Number(r.raw_toner_item_id);
      jobDemandMap.set(id, (jobDemandMap.get(id) ?? 0) + n(r.impressions_used));
    }
  }

  const milestoneDemandMap = new Map<number, number>();
  for (const r of milestoneDemandRes.rows) {
    if (r.raw_paper_item_id) {
      const id = Number(r.raw_paper_item_id);
      milestoneDemandMap.set(id, (milestoneDemandMap.get(id) ?? 0) + n(r.estimated_sheets));
    }
    if (r.raw_toner_item_id) {
      const id = Number(r.raw_toner_item_id);
      milestoneDemandMap.set(id, (milestoneDemandMap.get(id) ?? 0) + n(r.estimated_impressions));
    }
  }

  const incomingPoMap = new Map<number, { openPurchaseQty: number; earliestDate: string | null }>(
    incomingPoRes.rows.map(r => [
      Number(r.item_id),
      {
        openPurchaseQty: n(r.open_purchase_qty),
        earliestDate: r.earliest_expected_date ? String(r.earliest_expected_date).slice(0, 10) : null,
      },
    ])
  );
  const pendingReqMap = new Map<number, number>(
    pendingReqRes.rows.map(r => [Number(r.item_id), n(r.pending_req_purchase_qty)])
  );

  const activeRunItemsByItem = new Set<number>(
    trackingData.trackingItems
      .filter(t => ['pending_approval', 'requisition_approved', 'draft_po_pending_approval'].includes(t.stage))
      .map(t => t.itemId)
  );

  const recommendations: ReplenishmentRecommendation[] = [];

  for (const item of itemsRes.rows) {
    const itemId = Number(item.id);
    const convFactor = Math.max(1, n(item.conversion_factor, 1));
    const onHandUsage = n(item.on_hand);
    const reservedUsage = n(item.reserved_qty);
    const availableUsage = Math.max(0, onHandUsage - reservedUsage);
    const reorderPointUsage = n(item.reorder_point);

    const incomingPo = incomingPoMap.get(itemId);
    const incomingPoUsage = (incomingPo?.openPurchaseQty ?? 0) * convFactor;
    const pendingRequisitionUsage = (pendingReqMap.get(itemId) ?? 0) * convFactor;

    const committedJobDemandUsage = jobDemandMap.get(itemId) ?? 0;
    const committedMilestoneDemandUsage = milestoneDemandMap.get(itemId) ?? 0;
    const totalCommittedDemandUsage = committedJobDemandUsage + committedMilestoneDemandUsage;

    const consumed30d = Math.max(jmrBurnMap.get(itemId) ?? 0, movBurnMap.get(itemId) ?? 0);
    const dailyBurnRateUsage = consumed30d / 30;

    // Base purchase unit cost fallback for item
    const basePurchaseUnitCost =
      n(item.purchase_unit_cost) > 0
        ? n(item.purchase_unit_cost)
        : r4(n(item.unit_cost) * convFactor);

    // Score eligible candidate suppliers for this item
    const itemHist = historyByItem.get(itemId);
    let minKnownPrice = Infinity;
    if (itemHist) {
      for (const h of itemHist.values()) {
        if (h.lastRate > 0 && h.lastRate < minKnownPrice) minKnownPrice = h.lastRate;
      }
    }

    const candidates: CandidateSupplierOption[] = vendorsRes.rows.map(v => {
      const vid = Number(v.id);
      const perf = perfMap.get(vid);
      const hist = itemHist?.get(vid);
      const isItemPreferred = item.preferred_vendor_id !== null && Number(item.preferred_vendor_id) === vid;
      const isPref = Boolean(v.is_preferred);
      const basePerf = perf?.overallScore ?? 72;

      let score = basePerf * 0.45;
      if (isItemPreferred) score += 25;
      else if (isPref) score += 10;

      if (hist) {
        score += 18 + (hist.orderCount >= 2 ? 4 : 0);
      }
      if (v.vendor_category === 'goods') score += 5;

      if (hist && hist.lastRate > 0 && minKnownPrice < Infinity) {
        const priceRatio = minKnownPrice / hist.lastRate;
        score += Math.min(12, Math.max(0, priceRatio * 12));
      } else {
        score += 4;
      }

      if (v.status === 'on_hold') score -= 35;
      if (perf?.tier === 'D') score -= 20;
      if (perf && perf.overduePoCount > 0) score -= Math.min(20, perf.overduePoCount * 8);

      const compositeScore = Math.max(0, Math.min(100, Math.round(score * 10) / 10));
      const estCost = hist && hist.lastRate > 0 ? hist.lastRate : basePurchaseUnitCost;

      const reasons: string[] = [];
      if (isItemPreferred) reasons.push('Designated item supplier');
      else if (isPref) reasons.push('Preferred company vendor');
      if (perf?.tier && perf.tier !== 'Unrated') {
        reasons.push(`Tier ${perf.tier} (${perf.overallScore}/100)`);
      } else {
        reasons.push('Active qualified supplier');
      }
      if (hist) {
        reasons.push(`${hist.orderCount} prior order(s) for item`);
      }
      if (perf?.onTimeDeliveryPct !== null && perf?.onTimeDeliveryPct !== undefined) {
        reasons.push(`${perf.onTimeDeliveryPct}% on-time`);
      }
      if (v.status === 'on_hold') reasons.push('On hold penalty');
      if (perf && perf.overduePoCount > 0) reasons.push(`${perf.overduePoCount} overdue PO(s)`);

      return {
        vendorId: vid,
        vendorCode: v.vendor_code || '',
        vendorName: v.company_name,
        status: v.status,
        tier: perf?.tier ?? 'Unrated',
        performanceScore: perf?.overallScore ?? null,
        compositeScore,
        isPreferredVendor: isPref,
        isItemPreferred,
        defaultLeadTimeDays: Math.max(1, Number(v.default_lead_time_days ?? 7)),
        historicalOrderCount: hist?.orderCount ?? 0,
        lastPurchaseUnitCost: hist && hist.lastRate > 0 ? hist.lastRate : null,
        estimatedPurchaseUnitCost: r4(estCost),
        onTimeDeliveryPct: perf?.onTimeDeliveryPct ?? null,
        overduePoCount: perf?.overduePoCount ?? 0,
        reasonSummary: reasons.join(' · '),
      };
    });

    candidates.sort((a, b) => {
      if (b.compositeScore !== a.compositeScore) return b.compositeScore - a.compositeScore;
      if (a.isItemPreferred !== b.isItemPreferred) return a.isItemPreferred ? -1 : 1;
      return a.estimatedPurchaseUnitCost - b.estimatedPurchaseUnitCost;
    });

    const selectedVendor = candidates[0] ?? null;
    const leadTimeDays = Math.max(
      1,
      Number(item.lead_time_days ?? selectedVendor?.defaultLeadTimeDays ?? 7)
    );
    const safetyStockDays = Math.max(0, Number(item.safety_stock_days ?? 5));
    const targetCoverDays = Math.max(leadTimeDays + safetyStockDays, Number(item.target_cover_days ?? horizonDays));
    const minOrderPurchaseQty = n(item.min_order_qty);

    const leadTimeDemandUsage = dailyBurnRateUsage * leadTimeDays;
    const safetyBufferUsage = Math.max(reorderPointUsage, dailyBurnRateUsage * safetyStockDays);
    const netSupplyPositionUsage = availableUsage + incomingPoUsage - totalCommittedDemandUsage;
    const projectedStockAtLeadTimeUsage = netSupplyPositionUsage - leadTimeDemandUsage;

    const netAvailableBeforeHorizon = availableUsage + incomingPoUsage - totalCommittedDemandUsage;
    const daysOfCover =
      dailyBurnRateUsage > 0
        ? Math.max(0, Math.round((Math.max(0, netAvailableBeforeHorizon) / dailyBurnRateUsage) * 10) / 10)
        : null;
    const projectedStockoutDate =
      daysOfCover !== null ? addDaysToIso(today, Math.floor(daysOfCover)) : null;

    const shortageReasons: string[] = [];
    if (totalCommittedDemandUsage > availableUsage + incomingPoUsage) {
      shortageReasons.push(
        `Committed production/milestone demand (${Math.round(totalCommittedDemandUsage)} ${item.usage_unit}) exceeds available + incoming stock`
      );
    }
    if (reorderPointUsage > 0 && netSupplyPositionUsage <= reorderPointUsage) {
      shortageReasons.push(
        `Net stock (${Math.round(netSupplyPositionUsage)} ${item.usage_unit}) is at/below reorder point (${Math.round(reorderPointUsage)})`
      );
    }
    if (dailyBurnRateUsage > 0 && projectedStockAtLeadTimeUsage < safetyBufferUsage) {
      shortageReasons.push(
        `Projected stock after ${leadTimeDays}d lead time (${Math.round(projectedStockAtLeadTimeUsage)} ${item.usage_unit}) falls below safety buffer (${Math.round(safetyBufferUsage)})`
      );
    }

    const shortageDetected = Boolean(item.auto_replenish_enabled) && shortageReasons.length > 0;

    // Target stock covers committed demand + lead time + safety + target cover window, or >= 2x reorder point
    const demandDrivenTargetUsage =
      totalCommittedDemandUsage +
      leadTimeDemandUsage +
      safetyBufferUsage +
      dailyBurnRateUsage * Math.max(0, targetCoverDays - leadTimeDays);
    const targetStockUsage = Math.max(reorderPointUsage * 2, demandDrivenTargetUsage);
    const totalSupplyAndPipelineUsage = availableUsage + incomingPoUsage + pendingRequisitionUsage;
    const netShortfallUsage = Math.max(0, targetStockUsage - totalSupplyAndPipelineUsage);

    let recommendedPurchaseQty = 0;
    if (shortageDetected && netShortfallUsage > 0) {
      const rawPurchase = netShortfallUsage / convFactor;
      recommendedPurchaseQty = convFactor > 1 ? Math.ceil(rawPurchase) : Math.ceil(rawPurchase * 100) / 100;
      if (recommendedPurchaseQty < 1 && convFactor >= 1) recommendedPurchaseQty = Math.ceil(rawPurchase);
      if (minOrderPurchaseQty > 0 && recommendedPurchaseQty < minOrderPurchaseQty) {
        recommendedPurchaseQty = minOrderPurchaseQty;
      }
    }

    const alreadyCoveredByRequisition =
      shortageDetected && netShortfallUsage <= 0 && pendingRequisitionUsage > 0;

    let urgency: ShortageUrgency = 'low';
    if (shortageDetected) {
      if (
        netSupplyPositionUsage <= 0 ||
        totalCommittedDemandUsage > availableUsage + incomingPoUsage ||
        (daysOfCover !== null && daysOfCover <= leadTimeDays * 0.5)
      ) {
        urgency = 'critical';
      } else if (
        projectedStockAtLeadTimeUsage <= 0 ||
        (daysOfCover !== null && daysOfCover <= leadTimeDays)
      ) {
        urgency = 'high';
      } else {
        urgency = 'medium';
      }
    }

    const estUnitCost = selectedVendor?.estimatedPurchaseUnitCost ?? basePurchaseUnitCost;
    const estimatedTotalCost = r2(recommendedPurchaseQty * estUnitCost);

    if (shortageDetected || options.includeHealthy) {
      recommendations.push({
        itemId,
        sku: item.sku,
        name: item.name,
        itemType: item.item_type,
        purchaseUnit: item.purchase_unit,
        usageUnit: item.usage_unit,
        conversionFactor: convFactor,
        onHandUsage: r2(onHandUsage),
        reservedUsage: r2(reservedUsage),
        availableUsage: r2(availableUsage),
        incomingPoUsage: r2(incomingPoUsage),
        pendingRequisitionUsage: r2(pendingRequisitionUsage),
        committedJobDemandUsage: r2(committedJobDemandUsage),
        committedMilestoneDemandUsage: r2(committedMilestoneDemandUsage),
        totalCommittedDemandUsage: r2(totalCommittedDemandUsage),
        dailyBurnRateUsage: r2(dailyBurnRateUsage),
        reorderPointUsage: r2(reorderPointUsage),
        leadTimeDays,
        safetyStockDays,
        targetCoverDays,
        minOrderPurchaseQty,
        leadTimeDemandUsage: r2(leadTimeDemandUsage),
        safetyBufferUsage: r2(safetyBufferUsage),
        netSupplyPositionUsage: r2(netSupplyPositionUsage),
        projectedStockAtLeadTimeUsage: r2(projectedStockAtLeadTimeUsage),
        daysOfCover,
        projectedStockoutDate,
        earliestIncomingPoDate: incomingPo?.earliestDate ?? null,
        shortageDetected,
        alreadyCoveredByRequisition,
        hasActiveReplenishmentRun: activeRunItemsByItem.has(itemId),
        shortageReasons,
        urgency,
        targetStockUsage: r2(targetStockUsage),
        netShortfallUsage: r2(netShortfallUsage),
        recommendedPurchaseQty,
        recommendedUsageQty: r2(recommendedPurchaseQty * convFactor),
        estimatedPurchaseUnitCost: estUnitCost,
        estimatedTotalCost,
        selectedVendor,
        candidateVendors: candidates.slice(0, 5),
      });
    }
  }

  const urgencyOrder: Record<ShortageUrgency, number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
  };
  recommendations.sort((a, b) => {
    if (a.shortageDetected !== b.shortageDetected) return a.shortageDetected ? -1 : 1;
    const ua = urgencyOrder[a.urgency];
    const ub = urgencyOrder[b.urgency];
    if (ua !== ub) return ua - ub;
    return b.estimatedTotalCost - a.estimatedTotalCost;
  });

  const shortageItems = recommendations.filter(r => r.shortageDetected);
  const uncovered = shortageItems.filter(r => r.recommendedPurchaseQty > 0 && !r.alreadyCoveredByRequisition);

  const summary: ReplenishmentPlanSummary = {
    asOfDate: today,
    horizonDays,
    totalMonitoredItems: itemsRes.rows.length,
    shortagesDetectedCount: shortageItems.length,
    criticalCount: shortageItems.filter(r => r.urgency === 'critical').length,
    highCount: shortageItems.filter(r => r.urgency === 'high').length,
    uncoveredActionableCount: uncovered.length,
    coveredByRequisitionCount: shortageItems.filter(r => r.alreadyCoveredByRequisition).length,
    estimatedUncoveredOrderValue: r2(uncovered.reduce((s, r) => s + r.estimatedTotalCost, 0)),
    pendingApprovalRunsCount: trackingData.runs.filter(r => r.status === 'pending_approval').length,
    awaitingPoConversionCount: trackingData.trackingItems.filter(
      t => t.stage === 'requisition_approved'
    ).length,
    inTransitPoCount: trackingData.trackingItems.filter(
      t => t.stage === 'po_ordered' || t.stage === 'partially_delivered'
    ).length,
    overdueDeliveriesCount: trackingData.trackingItems.filter(t => t.deliveryHealth === 'overdue').length,
    deliveredRunsCount: trackingData.runs.filter(r => r.status === 'delivered').length,
  };

  return {
    summary,
    recommendations,
    allItemsCount: itemsRes.rows.length,
    trackingItems: trackingData.trackingItems,
    runs: trackingData.runs,
  };
}

/**
 * Execute automated procurement for detected shortages (or a specific selection of items).
 * Groups by selected supplier so each supplier receives clean 1:1 requisitions or draft POs,
 * submits an approval request, and records full audit traceability in replenishment tables.
 */
export async function executeAutomatedReplenishment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    outputMode?: ReplenishmentOutputMode;
    triggerMode?: 'manual' | 'scheduled' | 'job_demand';
    requestApproval?: boolean;
    horizonDays?: number;
    forceDuplicate?: boolean;
    notes?: string | null;
    items?: Array<{
      itemId: number;
      vendorId?: number | null;
      purchaseQty?: string | number | null;
      unitCost?: string | number | null;
    }>;
  } = {}
) {
  const outputMode: ReplenishmentOutputMode =
    input.outputMode === 'draft_po' ? 'draft_po' : 'requisition';
  const triggerMode = input.triggerMode || 'manual';
  const requestApproval = input.requestApproval !== false;
  const today = todayIsoDate();

  const plan = await getReplenishmentPlan(tx, companyId, {
    horizonDays: input.horizonDays,
    includeHealthy: Array.isArray(input.items) && input.items.length > 0,
  });

  const recByItemId = new Map<number, ReplenishmentRecommendation>(
    plan.recommendations.map(r => [r.itemId, r])
  );

  const requestedList =
    Array.isArray(input.items) && input.items.length > 0
      ? input.items
      : plan.recommendations
          .filter(r => r.shortageDetected && r.recommendedPurchaseQty > 0 && !r.alreadyCoveredByRequisition)
          .map(r => ({
            itemId: r.itemId,
            vendorId: r.selectedVendor?.vendorId ?? null,
            purchaseQty: r.recommendedPurchaseQty,
            unitCost: r.estimatedPurchaseUnitCost,
          }));

  if (requestedList.length === 0) {
    return {
      executed: false,
      message: 'No uncovered material shortages require replenishment right now.',
      run: null,
      requisitions: [],
      purchaseOrders: [],
      approvalRequest: null,
    };
  }

  // Validate active vendors lookup
  const vendorRes = await tx.query<{
    id: number;
    company_name: string;
    status: string;
    default_expense_account_id: number | null;
    default_lead_time_days: number | null;
  }>(
    `SELECT id, COALESCE(company_name, name) AS company_name,
            COALESCE(status, 'active') AS status,
            default_expense_account_id,
            COALESCE(default_lead_time_days, 7) AS default_lead_time_days
       FROM vendors
      WHERE company_id = $1 AND is_active = TRUE`,
    [companyId]
  );
  const vendorById = new Map(vendorRes.rows.map(v => [Number(v.id), v]));

  // Prevent duplicate active replenishment runs for the same item unless explicitly forced
  const activeRunCheck = await tx.query<{ item_id: number }>(
    `SELECT item_id
       FROM procurement_replenishment_items
      WHERE company_id = $1
        AND status IN ('pending_approval', 'approved')`,
    [companyId]
  );
  const itemsWithActiveRun = new Set(activeRunCheck.rows.map(r => Number(r.item_id)));

  interface PreparedReplItem {
    itemId: number;
    rec: ReplenishmentRecommendation;
    vendorId: number;
    vendorName: string;
    vendorScore: number;
    selectionReason: string;
    leadTimeDays: number;
    expectedDeliveryDate: string;
    qty6: bigint;
    rate4: bigint;
    total4: bigint;
    urgency: ShortageUrgency;
  }

  const prepared: PreparedReplItem[] = [];

  for (const raw of requestedList) {
    const itemId = Number(raw.itemId);
    const rec = recByItemId.get(itemId);
    if (!rec) {
      throw new AccountingError(404, `Stocked inventory item ${itemId} not found`, 'ITEM_NOT_FOUND');
    }
    if (!input.forceDuplicate && itemsWithActiveRun.has(itemId)) {
      continue;
    }

    const chosenVendorId = Number(raw.vendorId ?? rec.selectedVendor?.vendorId ?? 0);
    if (!chosenVendorId) {
      throw new AccountingError(
        409,
        `No eligible active supplier found for "${rec.name}". Create or activate a supplier first.`,
        'NO_ELIGIBLE_VENDOR'
      );
    }
    const vendorRow = vendorById.get(chosenVendorId);
    if (!vendorRow) {
      throw new AccountingError(404, `Supplier ${chosenVendorId} not found`, 'VENDOR_NOT_FOUND');
    }
    if (['inactive', 'blocked'].includes(vendorRow.status)) {
      throw new AccountingError(
        409,
        `Supplier ${vendorRow.company_name} is ${vendorRow.status} and cannot receive replenishment orders`,
        'VENDOR_NOT_ORDERABLE'
      );
    }

    const candidateMatch = rec.candidateVendors.find(c => c.vendorId === chosenVendorId);
    const qty6 = parseDecimal6(raw.purchaseQty ?? rec.recommendedPurchaseQty);
    if (qty6 <= 0n) {
      throw new AccountingError(400, `Purchase quantity for ${rec.name} must be > 0`);
    }
    const rate4 = parseDecimal4(
      raw.unitCost ?? candidateMatch?.estimatedPurchaseUnitCost ?? rec.estimatedPurchaseUnitCost
    );
    const total4 = multiplyQty6ByRate4(qty6, rate4, 'HALF_EVEN');

    const leadTimeDays = Math.max(
      1,
      rec.leadTimeDays || Number(vendorRow.default_lead_time_days ?? 7)
    );
    const expectedDeliveryDate = addDaysToIso(today, leadTimeDays);

    prepared.push({
      itemId,
      rec,
      vendorId: chosenVendorId,
      vendorName: vendorRow.company_name,
      vendorScore: candidateMatch?.compositeScore ?? 70,
      selectionReason:
        candidateMatch?.reasonSummary ||
        `Selected active supplier ${vendorRow.company_name}`,
      leadTimeDays,
      expectedDeliveryDate,
      qty6,
      rate4,
      total4,
      urgency: rec.shortageDetected ? rec.urgency : 'medium',
    });
  }

  if (prepared.length === 0) {
    return {
      executed: false,
      message: 'Selected shortage items already have an active replenishment run awaiting approval or PO conversion.',
      run: null,
      requisitions: [],
      purchaseOrders: [],
      approvalRequest: null,
    };
  }

  const runNumber = await generateNextDocNumber(
    tx,
    companyId,
    'procurement_replenishment_runs',
    'run_number',
    'REPL'
  );

  const runIns = await tx.query<{ id: number }>(
    `INSERT INTO procurement_replenishment_runs (
       company_id, run_number, trigger_mode, output_mode, status, requested_by, notes
     ) VALUES ($1, $2, $3, $4, 'pending_approval', $5, $6)
     RETURNING id`,
    [
      companyId,
      runNumber,
      triggerMode,
      outputMode,
      actor.userId,
      input.notes?.trim() || `Automated replenishment run (${prepared.length} item(s))`,
    ]
  );
  const runId = Number(runIns.rows[0].id);

  // Group prepared items by supplier
  const byVendor = new Map<number, PreparedReplItem[]>();
  for (const p of prepared) {
    const arr = byVendor.get(p.vendorId) ?? [];
    arr.push(p);
    byVendor.set(p.vendorId, arr);
  }

  const createdRequisitions: any[] = [];
  const createdDraftPos: any[] = [];
  let grandTotal4 = 0n;
  for (const p of prepared) grandTotal4 += p.total4;

  // Map item_id -> created doc references
  const itemDocLink = new Map<
    number,
    { requisitionId: number | null; poId: number | null; poLineId: number | null }
  >();

  if (outputMode === 'requisition') {
    for (const [vendorId, items] of byVendor.entries()) {
      const earliestNeeded = items
        .map(it => it.expectedDeliveryDate)
        .sort()[0];
      const vendorName = items[0].vendorName;

      const req = await createPurchaseRequisition(tx, companyId, actor, {
        reqDate: today,
        neededByDate: earliestNeeded,
        demandSource: 'auto_replenishment',
        submitImmediately: true,
        notes: `${runNumber} auto-replenishment for ${vendorName}`,
        lines: items.map(it => ({
          itemId: it.itemId,
          preferredVendorId: vendorId,
          description: `${it.rec.name} (${it.rec.shortageReasons[0] || 'Projected replenishment'})`,
          quantity: formatDecimal6(it.qty6),
          estimatedUnitCost: formatDecimal4(it.rate4),
        })),
      });
      createdRequisitions.push(req);
      for (const it of items) {
        itemDocLink.set(it.itemId, {
          requisitionId: Number(req.id),
          poId: null,
          poLineId: null,
        });
      }
    }
  } else {
    // Draft PO mode: create one draft PO per supplier
    const itemAssetsRes = await tx.query<{ id: number; asset_account_id: number }>(
      `SELECT id, asset_account_id FROM inventory_items WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, prepared.map(p => p.itemId)]
    );
    const assetAcctByItem = new Map(itemAssetsRes.rows.map(r => [Number(r.id), Number(r.asset_account_id)]));

    for (const [vendorId, items] of byVendor.entries()) {
      const poNumber = await generateNextDocNumber(tx, companyId, 'purchase_orders', 'po_number', 'PO');
      const expectedDate = items
        .map(it => it.expectedDeliveryDate)
        .sort()
        .slice(-1)[0];
      let poTotal4 = 0n;
      for (const it of items) poTotal4 += it.total4;

      const poIns = await tx.query<{ id: number }>(
        `INSERT INTO purchase_orders (
           company_id, po_number, vendor_id, po_date, expected_date, status, total, notes
         ) VALUES ($1, $2, $3, $4::DATE, $5::DATE, 'draft', $6::NUMERIC(19,4), $7)
         RETURNING id`,
        [
          companyId,
          poNumber,
          vendorId,
          today,
          expectedDate,
          formatDecimal4(poTotal4),
          `${runNumber} auto-generated draft PO awaiting approval`,
        ]
      );
      const poId = Number(poIns.rows[0].id);
      const linesOut: any[] = [];

      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        const acctId = assetAcctByItem.get(it.itemId) || vendorById.get(vendorId)?.default_expense_account_id || null;
        const polIns = await tx.query<{ id: number }>(
          `INSERT INTO purchase_order_lines (
             company_id, purchase_order_id, line_order, item_id, account_id, description,
             quantity, received_qty, rate, amount, billed_amount
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::NUMERIC(19,6), 0.000000, $8::NUMERIC(19,4), $9::NUMERIC(19,4), 0.0000)
           RETURNING id`,
          [
            companyId,
            poId,
            idx + 1,
            it.itemId,
            acctId,
            it.rec.name,
            formatDecimal6(it.qty6),
            formatDecimal4(it.rate4),
            formatDecimal4(it.total4),
          ]
        );
        const poLineId = Number(polIns.rows[0].id);
        itemDocLink.set(it.itemId, {
          requisitionId: null,
          poId,
          poLineId,
        });
        linesOut.push({
          id: poLineId,
          itemId: it.itemId,
          description: it.rec.name,
          quantity: Number(formatDecimal6(it.qty6)),
          rate: toMoneyNumber(it.rate4),
          amount: toMoneyNumber(it.total4),
        });
      }

      createdDraftPos.push({
        id: poId,
        poNumber,
        vendorId,
        vendorName: items[0].vendorName,
        poDate: today,
        expectedDate,
        status: 'draft',
        total: toMoneyNumber(poTotal4),
        lines: linesOut,
      });
    }
  }

  // Create approval request record in central approvals queue
  let approvalRequest: any = null;
  if (requestApproval) {
    const payloadJson = {
      runId,
      runNumber,
      outputMode,
      itemCount: prepared.length,
      requisitionIds: createdRequisitions.map(r => r.id),
      purchaseOrderIds: createdDraftPos.map(p => p.id),
      estimatedTotal: formatDecimal4(grandTotal4),
    };
    const payloadHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(payloadJson))
      .digest('hex');

    const appIns = await tx.query<any>(
      `INSERT INTO approval_requests (
         company_id, action_type, entity_type, entity_id, business_date, amount, status,
         requested_by, payload_json, payload_hash, idempotency_key
       ) VALUES (
         $1, 'procurement_replenishment', 'procurement_replenishment_run', $2, $3::DATE,
         $4::NUMERIC(19,4), 'pending', $5, $6::JSONB, $7, $8
       )
       RETURNING id, action_type, entity_type, entity_id, business_date::text, amount::text, status, requested_at::text`,
      [
        companyId,
        runId,
        today,
        formatDecimal4(grandTotal4),
        actor.userId,
        JSON.stringify(payloadJson),
        payloadHash,
        `auto-proc-run-${runId}`,
      ]
    );
    approvalRequest = appIns.rows[0];
    await tx.query(
      `UPDATE procurement_replenishment_runs
          SET approval_request_id = $3
        WHERE company_id = $1 AND id = $2`,
      [companyId, runId, Number(approvalRequest.id)]
    );
  }

  // Persist replenishment items
  for (const it of prepared) {
    const link = itemDocLink.get(it.itemId);
    await tx.query(
      `INSERT INTO procurement_replenishment_items (
         company_id, run_id, item_id, selected_vendor_id, supplier_score, selection_reason,
         on_hand_usage, incoming_po_usage, committed_demand_usage, daily_burn_rate, lead_time_days,
         recommended_purchase_qty, approved_purchase_qty, estimated_unit_cost, estimated_total,
         urgency, requisition_id, purchase_order_id, purchase_order_line_id, expected_delivery_date, status
       ) VALUES (
         $1, $2, $3, $4, $5::NUMERIC(6,2), $6,
         $7::NUMERIC(19,6), $8::NUMERIC(19,6), $9::NUMERIC(19,6), $10::NUMERIC(19,6), $11,
         $12::NUMERIC(19,6), $12::NUMERIC(19,6), $13::NUMERIC(19,6), $14::NUMERIC(19,4),
         $15, $16, $17, $18, $19::DATE, 'pending_approval'
       )`,
      [
        companyId,
        runId,
        it.itemId,
        it.vendorId,
        it.vendorScore.toFixed(2),
        it.selectionReason,
        it.rec.availableUsage.toFixed(6),
        it.rec.incomingPoUsage.toFixed(6),
        it.rec.totalCommittedDemandUsage.toFixed(6),
        it.rec.dailyBurnRateUsage.toFixed(6),
        it.leadTimeDays,
        formatDecimal6(it.qty6),
        formatDecimal4(it.rate4),
        formatDecimal4(it.total4),
        it.urgency,
        link?.requisitionId ?? null,
        link?.poId ?? null,
        link?.poLineId ?? null,
        it.expectedDeliveryDate,
      ]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'AUTO_PROCUREMENT_RUN_EXECUTED',
    tableName: 'procurement_replenishment_runs',
    recordId: runId,
    newValues: {
      runNumber,
      outputMode,
      itemCount: prepared.length,
      estimatedTotal: formatDecimal4(grandTotal4),
      requisitionCount: createdRequisitions.length,
      draftPoCount: createdDraftPos.length,
      approvalRequestId: approvalRequest?.id ?? null,
    },
  });

  const tracking = await listReplenishmentTracking(tx, companyId, { runId });
  return {
    executed: true,
    run: tracking.runs[0] ?? { id: runId, runNumber, outputMode, status: 'pending_approval' },
    items: tracking.trackingItems,
    requisitions: createdRequisitions,
    purchaseOrders: createdDraftPos,
    approvalRequest,
  };
}

/**
 * Approve a pending automated replenishment run:
 *   - Approves the linked approval_requests record (honouring maker-checker if policy enabled).
 *   - For requisition runs: approves the linked purchase_requisitions and optionally auto-converts to open POs.
 *   - For draft_po runs: promotes draft POs to 'open' status so they are released to suppliers and tracked.
 */
export async function approveReplenishmentRun(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number,
  options: { note?: string | null; convertToPo?: boolean } = {}
) {
  const runRes = await tx.query<{
    id: number;
    run_number: string;
    output_mode: ReplenishmentOutputMode;
    status: string;
    approval_request_id: number | null;
    requested_by: number | null;
  }>(
    `SELECT id, run_number, output_mode, status, approval_request_id, requested_by
       FROM procurement_replenishment_runs
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, runId]
  );
  if (runRes.rows.length === 0) {
    throw new AccountingError(404, 'Replenishment run not found');
  }
  const run = runRes.rows[0];
  if (!['pending_approval', 'approved'].includes(run.status)) {
    throw new AccountingError(
      409,
      `Replenishment run ${run.run_number} cannot be approved from status '${run.status}'`,
      'INVALID_REPLENISHMENT_STATUS'
    );
  }

  // Handle approval_requests record if present
  if (run.approval_request_id) {
    const arRes = await tx.query<{
      id: number;
      status: string;
      requested_by: number;
      consumed_at: string | null;
    }>(
      `SELECT id, status, requested_by, consumed_at::text
         FROM approval_requests
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [companyId, Number(run.approval_request_id)]
    );
    const ar = arRes.rows[0];
    if (ar && ar.status === 'pending') {
      const policyRes = await tx.query<{ is_enabled: boolean }>(
        `SELECT is_enabled FROM approval_policies WHERE company_id = $1 AND action_type = 'procurement_replenishment' LIMIT 1`,
        [companyId]
      );
      const strictMakerChecker = Boolean(policyRes.rows[0]?.is_enabled);
      if (Number(ar.requested_by) !== actor.userId) {
        await approveApprovalRequest(tx, companyId, actor, Number(ar.id), options.note);
        await consumeApprovalRequest(
          tx,
          companyId,
          actor,
          Number(ar.id),
          'procurement_replenishment_run',
          runId
        );
      } else if (strictMakerChecker) {
        throw new AccountingError(
          409,
          'Maker-checker policy is enabled for procurement replenishment: a second approver must approve this request.',
          'SELF_APPROVAL_FORBIDDEN'
        );
      } else {
        await tx.query(
          `UPDATE approval_requests
              SET status = 'approved',
                  decided_by = $3,
                  decided_at = NOW(),
                  decision_note = COALESCE($4, 'Approved in automated replenishment workflow'),
                  consumed_at = NOW(),
                  consumed_by = $3
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(ar.id), actor.userId, options.note?.trim() || null]
        );
      }
    }
  }

  const itemsRes = await tx.query<{
    id: number;
    item_id: number;
    selected_vendor_id: number;
    requisition_id: number | null;
    purchase_order_id: number | null;
    expected_delivery_date: string | null;
  }>(
    `SELECT id, item_id, selected_vendor_id, requisition_id, purchase_order_id, expected_delivery_date::text
       FROM procurement_replenishment_items
      WHERE company_id = $1 AND run_id = $2
      FOR UPDATE`,
    [companyId, runId]
  );

  const convertToPo = options.convertToPo !== false;
  const releasedPos: any[] = [];

  if (run.output_mode === 'requisition') {
    const reqIds = Array.from(
      new Set(itemsRes.rows.map(r => r.requisition_id).filter((id): id is number => id !== null))
    );
    for (const reqId of reqIds) {
      const reqCheck = await tx.query<{ status: string }>(
        `SELECT status FROM purchase_requisitions WHERE company_id = $1 AND id = $2`,
        [companyId, Number(reqId)]
      );
      const status = reqCheck.rows[0]?.status;
      if (status && ['draft', 'submitted'].includes(status)) {
        await approvePurchaseRequisition(
          tx,
          companyId,
          actor,
          Number(reqId),
          options.note?.trim() || `Approved via ${run.run_number}`
        );
      }

      if (convertToPo) {
        // Convert each requisition to a live PO for its primary vendor
        const reqFirstItem = itemsRes.rows.find(r => Number(r.requisition_id) === Number(reqId));
        if (reqFirstItem) {
          const { convertRequisitionToPurchaseOrder } = await import('./procurementService.ts');
          const reqNow = await tx.query<{ status: string }>(
            `SELECT status FROM purchase_requisitions WHERE company_id = $1 AND id = $2`,
            [companyId, Number(reqId)]
          );
          if (reqNow.rows[0]?.status === 'approved') {
            const conv = await convertRequisitionToPurchaseOrder(tx, companyId, actor, Number(reqId), {
              vendorId: Number(reqFirstItem.selected_vendor_id),
              expectedDate: reqFirstItem.expected_delivery_date,
              notes: `Auto-converted from ${run.run_number}`,
            });
            releasedPos.push(conv.purchaseOrder);
            for (const poLine of conv.purchaseOrder.lines || []) {
              await tx.query(
                `UPDATE procurement_replenishment_items
                    SET purchase_order_id = $3,
                        purchase_order_line_id = $4,
                        status = 'po_created'
                  WHERE company_id = $1 AND run_id = $2 AND requisition_id = $5 AND item_id = $6`,
                [
                  companyId,
                  runId,
                  Number(conv.purchaseOrder.id),
                  Number(poLine.id),
                  Number(reqId),
                  Number(poLine.itemId),
                ]
              );
            }
          }
        }
      } else {
        await tx.query(
          `UPDATE procurement_replenishment_items
              SET status = 'approved'
            WHERE company_id = $1 AND run_id = $2 AND requisition_id = $3 AND status = 'pending_approval'`,
          [companyId, runId, Number(reqId)]
        );
      }
    }

    const nextRunStatus = convertToPo ? 'ordered' : 'approved';
    await tx.query(
      `UPDATE procurement_replenishment_runs
          SET status = $3, approved_by = $4, approved_at = COALESCE(approved_at, NOW())
        WHERE company_id = $1 AND id = $2`,
      [companyId, runId, nextRunStatus, actor.userId]
    );
  } else {
    // draft_po mode: release draft POs -> 'open'
    const poIds = Array.from(
      new Set(itemsRes.rows.map(r => r.purchase_order_id).filter((id): id is number => id !== null))
    );
    for (const poId of poIds) {
      const poUpd = await tx.query<{ id: number; po_number: string; status: string }>(
        `UPDATE purchase_orders
            SET status = 'open',
                notes = COALESCE(notes || ' | ', '') || 'Approved & released to supplier'
          WHERE company_id = $1 AND id = $2 AND status = 'draft'
          RETURNING id, po_number, status`,
        [companyId, Number(poId)]
      );
      if (poUpd.rows.length > 0) {
        releasedPos.push({
          id: Number(poUpd.rows[0].id),
          poNumber: poUpd.rows[0].po_number,
          status: poUpd.rows[0].status,
        });
      }
    }

    await tx.query(
      `UPDATE procurement_replenishment_items
          SET status = 'po_created'
        WHERE company_id = $1 AND run_id = $2 AND status IN ('pending_approval', 'approved')`,
      [companyId, runId]
    );
    await tx.query(
      `UPDATE procurement_replenishment_runs
          SET status = 'ordered', approved_by = $3, approved_at = COALESCE(approved_at, NOW())
        WHERE company_id = $1 AND id = $2`,
      [companyId, runId, actor.userId]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'AUTO_PROCUREMENT_RUN_APPROVED',
    tableName: 'procurement_replenishment_runs',
    recordId: runId,
    newValues: {
      runNumber: run.run_number,
      convertToPo,
      releasedPoCount: releasedPos.length,
    },
  });

  const tracking = await listReplenishmentTracking(tx, companyId, { runId });
  return {
    run: tracking.runs[0] ?? null,
    items: tracking.trackingItems,
    releasedPurchaseOrders: releasedPos,
  };
}

/**
 * Release a standalone draft Purchase Order to 'open' status so it can be ordered
 * and received, and synchronize any linked replenishment tracking records.
 */
export async function releaseDraftPurchaseOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  poId: number,
  note?: string | null
) {
  const res = await tx.query<{ id: number; po_number: string; status: string }>(
    `SELECT id, po_number, status
       FROM purchase_orders
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, poId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Purchase order not found');
  }
  const po = res.rows[0];
  if (po.status !== 'draft') {
    throw new AccountingError(
      409,
      `Purchase order ${po.po_number} cannot be released from status '${po.status}'`,
      'PO_NOT_DRAFT'
    );
  }

  await tx.query(
    `UPDATE purchase_orders
        SET status = 'open',
            notes = CASE WHEN $3::TEXT IS NOT NULL THEN COALESCE(notes || ' | ', '') || $3 ELSE COALESCE(notes || ' | ', '') || 'Approved & released to supplier' END
      WHERE company_id = $1 AND id = $2`,
    [companyId, poId, note?.trim() || null]
  );

  await syncReplenishmentForPurchaseOrder(tx, companyId, poId);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PURCHASE_ORDER_RELEASED',
    tableName: 'purchase_orders',
    recordId: poId,
    oldValues: { status: 'draft' },
    newValues: { status: 'open', note: note || null },
  });

  return { id: poId, poNumber: po.po_number, status: 'open' };
}

export async function rejectReplenishmentRun(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number,
  reason?: string | null
) {
  const res = await tx.query<{
    id: number;
    run_number: string;
    status: string;
    approval_request_id: number | null;
  }>(
    `SELECT id, run_number, status, approval_request_id
       FROM procurement_replenishment_runs
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, runId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Replenishment run not found');
  const run = res.rows[0];
  if (!['pending_approval', 'approved'].includes(run.status)) {
    throw new AccountingError(
      409,
      `Replenishment run ${run.run_number} cannot be rejected in status '${run.status}'`
    );
  }

  const trimmed = reason?.trim() || 'Rejected in automated procurement review';

  // Cancel any draft POs or pending requisitions linked to this run
  const itemsRes = await tx.query<{ requisition_id: number | null; purchase_order_id: number | null }>(
    `SELECT requisition_id, purchase_order_id FROM procurement_replenishment_items WHERE company_id = $1 AND run_id = $2`,
    [companyId, runId]
  );
  for (const row of itemsRes.rows) {
    if (row.requisition_id) {
      await tx.query(
        `UPDATE purchase_requisitions
            SET status = 'rejected'
          WHERE company_id = $1 AND id = $2 AND status IN ('draft', 'submitted', 'approved')`,
        [companyId, Number(row.requisition_id)]
      );
    }
    if (row.purchase_order_id) {
      await tx.query(
        `UPDATE purchase_orders
            SET status = 'cancelled'
          WHERE company_id = $1 AND id = $2 AND status = 'draft'`,
        [companyId, Number(row.purchase_order_id)]
      );
    }
  }

  if (run.approval_request_id) {
    await tx.query(
      `UPDATE approval_requests
          SET status = 'rejected', decided_by = $3, decided_at = NOW(), decision_note = $4
        WHERE company_id = $1 AND id = $2 AND status = 'pending'`,
      [companyId, Number(run.approval_request_id), actor.userId, trimmed]
    );
  }

  await tx.query(
    `UPDATE procurement_replenishment_items SET status = 'rejected' WHERE company_id = $1 AND run_id = $2`,
    [companyId, runId]
  );
  await tx.query(
    `UPDATE procurement_replenishment_runs
        SET status = 'rejected', notes = COALESCE(notes || ' | ', '') || $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, runId, trimmed]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'AUTO_PROCUREMENT_RUN_REJECTED',
    tableName: 'procurement_replenishment_runs',
    recordId: runId,
    newValues: { reason: trimmed },
  });

  const tracking = await listReplenishmentTracking(tx, companyId, { runId });
  return { run: tracking.runs[0] ?? null, items: tracking.trackingItems };
}

/**
 * Called automatically when a requisition converts to a PO or a Goods Receipt updates PO progress
 * so replenishment run and item statuses stay synchronized in the database.
 */
export async function syncReplenishmentForPurchaseOrder(
  tx: Transaction,
  companyId: number,
  poId: number
): Promise<void> {
  const poRes = await tx.query<{ id: number; requisition_id: number | null; status: string }>(
    `SELECT id, requisition_id, status FROM purchase_orders WHERE company_id = $1 AND id = $2`,
    [companyId, poId]
  );
  if (poRes.rows.length === 0) return;
  const po = poRes.rows[0];

  const poLines = await tx.query<{
    id: number;
    item_id: number | null;
    quantity: string;
    received_qty: string;
  }>(
    `SELECT id, item_id, quantity::text, received_qty::text
       FROM purchase_order_lines
      WHERE company_id = $1 AND purchase_order_id = $2`,
    [companyId, poId]
  );

  if (po.requisition_id) {
    for (const pl of poLines.rows) {
      if (!pl.item_id) continue;
      await tx.query(
        `UPDATE procurement_replenishment_items
            SET purchase_order_id = $3,
                purchase_order_line_id = $4
          WHERE company_id = $1 AND requisition_id = $2 AND item_id = $5
            AND purchase_order_id IS NULL`,
        [companyId, Number(po.requisition_id), poId, Number(pl.id), Number(pl.item_id)]
      );
    }
  }

  for (const pl of poLines.rows) {
    const qty = n(pl.quantity);
    const recQty = n(pl.received_qty);
    let nextItemStatus = 'po_created';
    if (po.status === 'cancelled') nextItemStatus = 'cancelled';
    else if (qty > 0 && recQty >= qty) nextItemStatus = 'received';
    else if (recQty > 0) nextItemStatus = 'partially_received';
    else if (po.status === 'draft') nextItemStatus = 'pending_approval';

    await tx.query(
      `UPDATE procurement_replenishment_items
          SET status = $3
        WHERE company_id = $1
          AND (purchase_order_line_id = $2 OR (purchase_order_id = $4 AND item_id = $5))
          AND status NOT IN ('rejected', 'cancelled')`,
      [companyId, Number(pl.id), nextItemStatus, poId, pl.item_id ?? 0]
    );
  }

  // Recompute parent run statuses for any affected runs
  const affectedRuns = await tx.query<{ run_id: number }>(
    `SELECT DISTINCT run_id FROM procurement_replenishment_items WHERE company_id = $1 AND purchase_order_id = $2`,
    [companyId, poId]
  );
  for (const r of affectedRuns.rows) {
    const runId = Number(r.run_id);
    const statesRes = await tx.query<{ status: string }>(
      `SELECT status FROM procurement_replenishment_items WHERE company_id = $1 AND run_id = $2`,
      [companyId, runId]
    );
    const statuses = statesRes.rows.map(s => s.status);
    if (statuses.length === 0) continue;
    let runStatus = 'ordered';
    if (statuses.every(s => s === 'received')) runStatus = 'delivered';
    else if (statuses.some(s => s === 'received' || s === 'partially_received')) runStatus = 'partially_delivered';
    else if (statuses.every(s => s === 'cancelled')) runStatus = 'cancelled';
    else if (statuses.every(s => s === 'rejected')) runStatus = 'rejected';
    else if (statuses.some(s => s === 'pending_approval')) runStatus = 'pending_approval';
    else if (statuses.every(s => s === 'approved')) runStatus = 'approved';

    await tx.query(
      `UPDATE procurement_replenishment_runs SET status = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, runId, runStatus]
    );
  }
}

export async function listReplenishmentTracking(
  tx: Transaction,
  companyId: number,
  filters: { runId?: number } = {}
): Promise<{ runs: any[]; trackingItems: ReplenishmentTrackingItem[] }> {
  const today = todayIsoDate();

  const runsRes = await tx.query<any>(
    `SELECT r.id, r.run_number, r.trigger_mode, r.output_mode, r.status,
            r.requested_by, u.display_name AS requested_by_name,
            r.approved_by, au.display_name AS approved_by_name,
            r.approved_at::text, r.approval_request_id, ar.status AS approval_status,
            r.notes, r.created_at::text
       FROM procurement_replenishment_runs r
       LEFT JOIN users u ON u.id = r.requested_by
       LEFT JOIN users au ON au.id = r.approved_by
       LEFT JOIN approval_requests ar ON ar.company_id = r.company_id AND ar.id = r.approval_request_id
      WHERE r.company_id = $1
        AND ($2::BIGINT IS NULL OR r.id = $2)
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 40`,
    [companyId, filters.runId ?? null]
  );

  if (runsRes.rows.length === 0) {
    return { runs: [], trackingItems: [] };
  }

  const runIds = runsRes.rows.map((r: any) => Number(r.id));
  const itemsRes = await tx.query<any>(
    `SELECT pri.*,
            r.run_number, r.output_mode, r.status AS run_status, r.approval_request_id,
            ar.status AS approval_status,
            ii.sku AS item_sku, ii.name AS item_name,
            COALESCE(ii.purchase_unit, 'Unit') AS purchase_unit,
            COALESCE(ii.usage_unit, 'Unit') AS usage_unit,
            COALESCE(ii.conversion_factor, 1)::text AS conversion_factor,
            COALESCE(v.company_name, v.name) AS vendor_name,
            pr.requisition_number, pr.status AS requisition_status,
            po.po_number, po.status AS po_status, po.expected_date::text AS po_expected_date,
            pol.quantity::text AS po_ordered_qty,
            pol.received_qty::text AS po_received_qty,
            gr_agg.last_receipt_date::text AS last_receipt_date,
            COALESCE(gr_agg.receipt_count, 0) AS receipt_count
       FROM procurement_replenishment_items pri
       JOIN procurement_replenishment_runs r
         ON r.company_id = pri.company_id AND r.id = pri.run_id
       JOIN inventory_items ii
         ON ii.company_id = pri.company_id AND ii.id = pri.item_id
       JOIN vendors v
         ON v.company_id = pri.company_id AND v.id = pri.selected_vendor_id
       LEFT JOIN approval_requests ar
         ON ar.company_id = r.company_id AND ar.id = r.approval_request_id
       LEFT JOIN purchase_requisitions pr
         ON pr.company_id = pri.company_id AND pr.id = pri.requisition_id
       LEFT JOIN purchase_orders po
         ON po.company_id = pri.company_id AND po.id = pri.purchase_order_id
       LEFT JOIN purchase_order_lines pol
         ON pol.company_id = pri.company_id AND pol.id = pri.purchase_order_line_id
       LEFT JOIN (
         SELECT company_id, purchase_order_id, MAX(receipt_date) AS last_receipt_date, COUNT(*)::int AS receipt_count
           FROM goods_receipts
          WHERE status <> 'voided'
          GROUP BY company_id, purchase_order_id
       ) gr_agg
         ON gr_agg.company_id = pri.company_id AND gr_agg.purchase_order_id = pri.purchase_order_id
      WHERE pri.company_id = $1 AND pri.run_id = ANY($2::BIGINT[])
      ORDER BY pri.run_id DESC, pri.id ASC`,
    [companyId, runIds]
  );

  const trackingItems: ReplenishmentTrackingItem[] = itemsRes.rows.map((row: any) => {
    const approvedQty = n(row.approved_purchase_qty);
    const orderedQty = row.po_ordered_qty !== null ? n(row.po_ordered_qty) : approvedQty;
    const receivedQty = row.po_received_qty !== null ? n(row.po_received_qty) : 0;
    const remainingQty = Math.max(0, r4(orderedQty - receivedQty));
    const progressPct = orderedQty > 0 ? Math.min(100, Math.round((receivedQty / orderedQty) * 100)) : 0;
    const expectedDate = (row.po_expected_date || row.expected_delivery_date || null)
      ? String(row.po_expected_date || row.expected_delivery_date).slice(0, 10)
      : null;

    let stage: ReplenishmentTrackingItem['stage'] = 'pending_approval';
    if (row.status === 'rejected' || row.requisition_status === 'rejected') stage = 'rejected';
    else if (row.status === 'cancelled' || row.po_status === 'cancelled') stage = 'cancelled';
    else if (row.po_status === 'closed' || (orderedQty > 0 && receivedQty >= orderedQty)) stage = 'delivered';
    else if (receivedQty > 0 || row.po_status === 'partially_received') stage = 'partially_delivered';
    else if (row.po_status === 'open') stage = 'po_ordered';
    else if (row.po_status === 'draft') stage = 'draft_po_pending_approval';
    else if (row.requisition_status === 'approved') stage = 'requisition_approved';
    else stage = 'pending_approval';

    const daysUntilExpected = expectedDate ? daysBetweenIso(today, expectedDate) : null;
    let deliveryHealth: DeliveryHealth = 'on_track';
    if (stage === 'delivered') deliveryHealth = 'received';
    else if (stage === 'cancelled' || stage === 'rejected') deliveryHealth = 'cancelled';
    else if (stage === 'pending_approval' || stage === 'draft_po_pending_approval' || stage === 'requisition_approved') {
      deliveryHealth = 'awaiting_approval';
    } else if (daysUntilExpected !== null && daysUntilExpected < 0) {
      deliveryHealth = 'overdue';
    } else if (daysUntilExpected !== null && daysUntilExpected <= 2) {
      deliveryHealth = 'due_soon';
    }

    return {
      id: Number(row.id),
      runId: Number(row.run_id),
      runNumber: row.run_number,
      outputMode: row.output_mode,
      runStatus: row.run_status,
      approvalRequestId: row.approval_request_id !== null ? Number(row.approval_request_id) : null,
      approvalStatus: row.approval_status || null,
      itemId: Number(row.item_id),
      itemSku: row.item_sku,
      itemName: row.item_name,
      purchaseUnit: row.purchase_unit,
      usageUnit: row.usage_unit,
      conversionFactor: n(row.conversion_factor, 1),
      vendorId: Number(row.selected_vendor_id),
      vendorName: row.vendor_name,
      supplierScore: n(row.supplier_score),
      selectionReason: row.selection_reason || '',
      urgency: row.urgency,
      recommendedPurchaseQty: n(row.recommended_purchase_qty),
      approvedPurchaseQty: approvedQty,
      estimatedUnitCost: n(row.estimated_unit_cost),
      estimatedTotal: n(row.estimated_total),
      requisitionId: row.requisition_id !== null ? Number(row.requisition_id) : null,
      requisitionNumber: row.requisition_number || null,
      requisitionStatus: row.requisition_status || null,
      purchaseOrderId: row.purchase_order_id !== null ? Number(row.purchase_order_id) : null,
      purchaseOrderLineId: row.purchase_order_line_id !== null ? Number(row.purchase_order_line_id) : null,
      poNumber: row.po_number || null,
      poStatus: row.po_status || null,
      orderedPurchaseQty: orderedQty,
      receivedPurchaseQty: receivedQty,
      remainingPurchaseQty: remainingQty,
      receiptProgressPct: progressPct,
      expectedDeliveryDate: expectedDate,
      lastReceiptDate: row.last_receipt_date ? String(row.last_receipt_date).slice(0, 10) : null,
      receiptCount: Number(row.receipt_count || 0),
      daysUntilExpected,
      deliveryHealth,
      stage,
      createdAt: String(row.created_at),
    };
  });

  const itemsByRun = new Map<number, ReplenishmentTrackingItem[]>();
  for (const item of trackingItems) {
    const arr = itemsByRun.get(item.runId) ?? [];
    arr.push(item);
    itemsByRun.set(item.runId, arr);
  }

  const runs = runsRes.rows.map((r: any) => {
    const runItems = itemsByRun.get(Number(r.id)) ?? [];
    const totalEstimated = r2(runItems.reduce((s, it) => s + it.estimatedTotal, 0));
    let liveStatus = r.status;
    if (runItems.length > 0 && r.status !== 'rejected' && r.status !== 'cancelled') {
      if (runItems.every(it => it.stage === 'delivered')) liveStatus = 'delivered';
      else if (runItems.some(it => it.stage === 'delivered' || it.stage === 'partially_delivered')) {
        liveStatus = 'partially_delivered';
      } else if (runItems.some(it => it.stage === 'po_ordered')) liveStatus = 'ordered';
      else if (runItems.every(it => it.stage === 'requisition_approved')) liveStatus = 'approved';
    }
    return {
      id: Number(r.id),
      runNumber: r.run_number,
      triggerMode: r.trigger_mode,
      outputMode: r.output_mode,
      status: liveStatus,
      requestedBy: r.requested_by !== null ? Number(r.requested_by) : null,
      requestedByName: r.requested_by_name || null,
      approvedBy: r.approved_by !== null ? Number(r.approved_by) : null,
      approvedByName: r.approved_by_name || null,
      approvedAt: r.approved_at || null,
      approvalRequestId: r.approval_request_id !== null ? Number(r.approval_request_id) : null,
      approvalStatus: r.approval_status || null,
      notes: r.notes || '',
      createdAt: String(r.created_at),
      itemCount: runItems.length,
      totalEstimated,
      items: runItems,
    };
  });

  return { runs, trackingItems };
}

/**
 * Update per-item replenishment policy parameters (lead time, safety stock, target cover, MOQ, preferred vendor).
 */
export async function updateItemReplenishmentPolicy(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  input: {
    leadTimeDays?: number | null;
    preferredVendorId?: number | null;
    safetyStockDays?: number | null;
    targetCoverDays?: number | null;
    minOrderQty?: string | number | null;
    reorderPoint?: string | number | null;
    autoReplenishEnabled?: boolean;
  }
) {
  const existing = await tx.query<{ id: number; name: string }>(
    `SELECT id, name FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, itemId]
  );
  if (existing.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found');
  }

  if (input.preferredVendorId) {
    const vChk = await tx.query<{ id: number }>(
      `SELECT id FROM vendors WHERE company_id = $1 AND id = $2`,
      [companyId, Number(input.preferredVendorId)]
    );
    if (vChk.rows.length === 0) {
      throw new AccountingError(404, 'Preferred vendor not found in company');
    }
  }

  const leadTimeDays =
    input.leadTimeDays === undefined ? undefined : input.leadTimeDays === null ? null : Math.max(0, Math.round(Number(input.leadTimeDays)));
  const safetyStockDays =
    input.safetyStockDays === undefined || input.safetyStockDays === null ? undefined : Math.max(0, Math.round(Number(input.safetyStockDays)));
  const targetCoverDays =
    input.targetCoverDays === undefined || input.targetCoverDays === null ? undefined : Math.max(1, Math.round(Number(input.targetCoverDays)));
  const minOrderQty =
    input.minOrderQty === undefined || input.minOrderQty === null ? undefined : formatDecimal6(parseDecimal6(input.minOrderQty));
  const reorderPoint =
    input.reorderPoint === undefined || input.reorderPoint === null ? undefined : formatDecimal6(parseDecimal6(input.reorderPoint));

  await tx.query(
    `UPDATE inventory_items
        SET lead_time_days = CASE WHEN $3::BOOLEAN THEN $4::INTEGER ELSE lead_time_days END,
            preferred_vendor_id = CASE WHEN $5::BOOLEAN THEN $6::BIGINT ELSE preferred_vendor_id END,
            safety_stock_days = COALESCE($7::INTEGER, safety_stock_days),
            target_cover_days = COALESCE($8::INTEGER, target_cover_days),
            min_order_qty = COALESCE($9::NUMERIC(19,6), min_order_qty),
            reorder_point = COALESCE($10::NUMERIC(19,6), reorder_point),
            auto_replenish_enabled = COALESCE($11::BOOLEAN, auto_replenish_enabled)
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      itemId,
      leadTimeDays !== undefined,
      leadTimeDays ?? null,
      input.preferredVendorId !== undefined,
      input.preferredVendorId ?? null,
      safetyStockDays ?? null,
      targetCoverDays ?? null,
      minOrderQty ?? null,
      reorderPoint ?? null,
      input.autoReplenishEnabled ?? null,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVENTORY_REPLENISHMENT_POLICY_UPDATED',
    tableName: 'inventory_items',
    recordId: itemId,
    newValues: input,
  });

  return { itemId, updated: true };
}
