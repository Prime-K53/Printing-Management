import type { Transaction } from '@electric-sql/pglite';
import crypto from 'node:crypto';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { approveApprovalRequest, rejectApprovalRequest } from './approvalService.ts';
import { divRoundBigInt, todayIsoDate } from './commercialHelpers.ts';
import {
  computeProfitMetrics4,
  computeRulePrice4,
  inferRuleClass,
  listCustomerSegments,
  listPriceLists,
  pctOf4,
  type PricingConflictNotice,
  type PricingPriceMode,
  type ProposedRuleInput,
  type Queryable,
  resolveItemPrice,
  VALID_PRICE_MODES,
} from './pricingEngineService.ts';
import { readMasterSettingsBundle } from './settingsService.ts';
import type { PricingRulesSettings } from '../../shared/settingsSchema.ts';

export interface PricingAuditLogRecord {
  id: number;
  eventType: string;
  entityType: string;
  entityId: number | null;
  customerId: number | null;
  itemId: number | null;
  priceListId: number | null;
  ruleId: number | null;
  branchId: number | null;
  warehouseId: number | null;
  previousPrice: number | null;
  newPrice: number | null;
  costAtEval: number | null;
  marginBeforePct: number | null;
  marginAfterPct: number | null;
  initiatedBy: number | null;
  initiatedByName: string | null;
  approvedBy: number | null;
  approvedByName: string | null;
  approvalRequestId: number | null;
  reason: string | null;
  status: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export async function recordPricingAudit(
  tx: Queryable,
  companyId: number,
  entry: {
    eventType: string;
    entityType: string;
    entityId?: number | null;
    customerId?: number | null;
    itemId?: number | null;
    priceListId?: number | null;
    ruleId?: number | null;
    branchId?: number | null;
    warehouseId?: number | null;
    previousPrice?: number | null;
    newPrice?: number | null;
    costAtEval?: number | null;
    marginBeforePct?: number | null;
    marginAfterPct?: number | null;
    initiatedBy?: number | null;
    initiatedByName?: string | null;
    approvedBy?: number | null;
    approvedByName?: string | null;
    approvalRequestId?: number | null;
    reason?: string | null;
    status?: string;
    metadata?: Record<string, unknown>;
  }
): Promise<number> {
  const res = await tx.query<{ id: number }>(
    `INSERT INTO pricing_audit_logs (
       company_id, event_type, entity_type, entity_id,
       customer_id, item_id, price_list_id, rule_id, branch_id, warehouse_id,
       previous_price, new_price, cost_at_eval, margin_before_pct, margin_after_pct,
       initiated_by, initiated_by_name, approved_by, approved_by_name,
       approval_request_id, reason, status, metadata
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::JSONB
     )
     RETURNING id`,
    [
      companyId,
      entry.eventType,
      entry.entityType,
      entry.entityId ?? null,
      entry.customerId ?? null,
      entry.itemId ?? null,
      entry.priceListId ?? null,
      entry.ruleId ?? null,
      entry.branchId ?? null,
      entry.warehouseId ?? null,
      entry.previousPrice ?? null,
      entry.newPrice ?? null,
      entry.costAtEval ?? null,
      entry.marginBeforePct ?? null,
      entry.marginAfterPct ?? null,
      entry.initiatedBy ?? null,
      entry.initiatedByName ?? null,
      entry.approvedBy ?? null,
      entry.approvedByName ?? null,
      entry.approvalRequestId ?? null,
      entry.reason ?? null,
      entry.status ?? 'recorded',
      JSON.stringify(entry.metadata ?? {}),
    ]
  );
  return Number(res.rows[0].id);
}

export async function listPricingAuditLogs(
  tx: Queryable,
  companyId: number,
  filters: {
    customerId?: number | null;
    priceListId?: number | null;
    itemId?: number | null;
    entityType?: string | null;
    limit?: number;
  } = {}
): Promise<PricingAuditLogRecord[]> {
  const clauses = ['company_id = $1'];
  const params: any[] = [companyId];
  if (filters.customerId) {
    params.push(Number(filters.customerId));
    clauses.push(`customer_id = $${params.length}`);
  }
  if (filters.priceListId) {
    params.push(Number(filters.priceListId));
    clauses.push(`price_list_id = $${params.length}`);
  }
  if (filters.itemId) {
    params.push(Number(filters.itemId));
    clauses.push(`item_id = $${params.length}`);
  }
  if (filters.entityType) {
    params.push(String(filters.entityType));
    clauses.push(`entity_type = $${params.length}`);
  }
  const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50));
  params.push(limit);

  const res = await tx.query<any>(
    `SELECT * FROM pricing_audit_logs
      WHERE ${clauses.join(' AND ')}
      ORDER BY created_at DESC, id DESC
      LIMIT $${params.length}`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    eventType: String(r.event_type),
    entityType: String(r.entity_type),
    entityId: r.entity_id != null ? Number(r.entity_id) : null,
    customerId: r.customer_id != null ? Number(r.customer_id) : null,
    itemId: r.item_id != null ? Number(r.item_id) : null,
    priceListId: r.price_list_id != null ? Number(r.price_list_id) : null,
    ruleId: r.rule_id != null ? Number(r.rule_id) : null,
    branchId: r.branch_id != null ? Number(r.branch_id) : null,
    warehouseId: r.warehouse_id != null ? Number(r.warehouse_id) : null,
    previousPrice: r.previous_price != null ? Number(r.previous_price) : null,
    newPrice: r.new_price != null ? Number(r.new_price) : null,
    costAtEval: r.cost_at_eval != null ? Number(r.cost_at_eval) : null,
    marginBeforePct: r.margin_before_pct != null ? Number(r.margin_before_pct) : null,
    marginAfterPct: r.margin_after_pct != null ? Number(r.margin_after_pct) : null,
    initiatedBy: r.initiated_by != null ? Number(r.initiated_by) : null,
    initiatedByName: r.initiated_by_name || null,
    approvedBy: r.approved_by != null ? Number(r.approved_by) : null,
    approvedByName: r.approved_by_name || null,
    approvalRequestId: r.approval_request_id != null ? Number(r.approval_request_id) : null,
    reason: r.reason || null,
    status: String(r.status || 'recorded'),
    metadata: r.metadata && typeof r.metadata === 'object' ? r.metadata : {},
    createdAt: String(r.created_at),
  }));
}

function datesOverlap(
  aFrom: string | null | undefined,
  aTo: string | null | undefined,
  bFrom: string | null | undefined,
  bTo: string | null | undefined
): boolean {
  const startA = aFrom ? String(aFrom).slice(0, 10) : '0001-01-01';
  const endA = aTo ? String(aTo).slice(0, 10) : '9999-12-31';
  const startB = bFrom ? String(bFrom).slice(0, 10) : '0001-01-01';
  const endB = bTo ? String(bTo).slice(0, 10) : '9999-12-31';
  return startA <= endB && startB <= endA;
}

export async function detectPricingRuleConflicts(
  tx: Queryable,
  companyId: number,
  candidate?: {
    id?: number | null;
    ruleType: string;
    customerId?: number | null;
    priceListId?: number | null;
    customerTier?: string | null;
    itemId?: number | null;
    itemType?: string | null;
    minQty?: number;
    maxQty?: number | null;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
    isPromotional?: boolean;
  }
): Promise<PricingConflictNotice[]> {
  const res = await tx.query<any>(
    `SELECT id, name, rule_type, customer_id, price_list_id, customer_tier,
            item_id, item_type, min_qty::text, max_qty::text,
            is_promotional, effective_from::text, effective_to::text, status, approval_status
       FROM pricing_rules
      WHERE company_id = $1
        AND is_active = TRUE
        AND status IN ('active', 'scheduled')
        AND approval_status <> 'rejected'`,
    [companyId]
  );

  const rows = res.rows;
  const conflicts: PricingConflictNotice[] = [];

  const checkPair = (a: any, b: any) => {
    if (a.id && b.id && Number(a.id) === Number(b.id)) return;
    if ((a.customer_id ?? null) !== (b.customer_id ?? null)) return;
    if ((a.price_list_id ?? null) !== (b.price_list_id ?? null)) return;
    if ((a.customer_tier ?? null) !== (b.customer_tier ?? null)) return;
    if ((a.item_id ?? null) !== (b.item_id ?? null)) return;
    if ((a.item_type ?? null) !== (b.item_type ?? null)) return;
    if (!datesOverlap(a.effective_from, a.effective_to, b.effective_from, b.effective_to)) return;

    const aMin = Number(a.min_qty ?? 1);
    const aMax = a.max_qty != null ? Number(a.max_qty) : Infinity;
    const bMin = Number(b.min_qty ?? 1);
    const bMax = b.max_qty != null ? Number(b.max_qty) : Infinity;
    if (aMin <= bMax && bMin <= aMax) {
      const bothPromo =
        (Boolean(a.is_promotional) || a.rule_type === 'promotional' || a.rule_type === 'customer_promotional') &&
        (Boolean(b.is_promotional) || b.rule_type === 'promotional' || b.rule_type === 'customer_promotional');
      if (bothPromo) {
        conflicts.push({
          code: 'PROMO_OVERLAP',
          severity: 'warning',
          message: `Promotions "${a.name}" and "${b.name}" overlap in scope, quantity, and dates.`,
          ruleIds: [Number(a.id || 0), Number(b.id || 0)].filter(Boolean),
        });
      } else if (a.rule_type === b.rule_type) {
        conflicts.push({
          code: 'QTY_TIER_OVERLAP',
          severity: 'error',
          message: `Quantity bracket overlap between "${a.name}" (${aMin}-${a.max_qty ?? '∞'}) and "${b.name}" (${bMin}-${b.max_qty ?? '∞'}).`,
          ruleIds: [Number(a.id || 0), Number(b.id || 0)].filter(Boolean),
        });
      }
    }
  };

  if (candidate) {
    const c = {
      id: candidate.id ?? 0,
      name: 'Proposed rule',
      rule_type: candidate.ruleType,
      customer_id: candidate.customerId ?? null,
      price_list_id: candidate.priceListId ?? null,
      customer_tier: candidate.customerTier ?? null,
      item_id: candidate.itemId ?? null,
      item_type: candidate.itemType ?? null,
      min_qty: candidate.minQty ?? 1,
      max_qty: candidate.maxQty ?? null,
      is_promotional: Boolean(candidate.isPromotional),
      effective_from: candidate.effectiveFrom ?? null,
      effective_to: candidate.effectiveTo ?? null,
    };
    for (const r of rows) checkPair(c, r);
  } else {
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        checkPair(rows[i], rows[j]);
      }
    }
  }
  return conflicts;
}

export async function simulatePricing(
  tx: Queryable,
  companyId: number,
  input: {
    customerId?: number | null;
    branchId?: number | null;
    warehouseId?: number | null;
    segmentCode?: string | null;
    itemId: number;
    variantId?: number | null;
    quantity: number;
    asOfDate?: string | null;
    proposedPriceListId?: number | null;
    proposedRule?: ProposedRuleInput | null;
    proposedPromo?: ProposedRuleInput | null;
    proposedAdjustment?: ProposedRuleInput | null;
    proposedPolicy?: Partial<PricingRulesSettings> | null;
  }
) {
  const current = await resolveItemPrice(tx, companyId, {
    customerId: input.customerId,
    branchId: input.branchId,
    warehouseId: input.warehouseId,
    segmentCode: input.segmentCode,
    itemId: input.itemId,
    variantId: input.variantId,
    quantity: input.quantity,
    asOfDate: input.asOfDate,
  });

  const proposed = await resolveItemPrice(tx, companyId, {
    customerId: input.customerId,
    branchId: input.branchId,
    warehouseId: input.warehouseId,
    segmentCode: input.segmentCode,
    priceListId: input.proposedPriceListId ?? undefined,
    itemId: input.itemId,
    variantId: input.variantId,
    quantity: input.quantity,
    asOfDate: input.asOfDate,
    proposedRule: input.proposedRule ?? null,
    proposedPromo: input.proposedPromo ?? null,
    proposedAdjustment: input.proposedAdjustment ?? null,
    policyOverride: input.proposedPolicy ?? undefined,
  });

  const cur4 = parseDecimal4(current.resolvedPrice);
  const prop4 = parseDecimal4(proposed.resolvedPrice);
  const delta4 = prop4 - cur4;
  const deltaPct4 = cur4 > 0n ? divRoundBigInt(delta4 * 1000000n, cur4, 'HALF_EVEN') : 0n;

  return {
    readOnly: true,
    current,
    proposed,
    comparison: {
      priceDelta: toMoneyNumber(delta4),
      priceDeltaPct: toMoneyNumber(deltaPct4),
      lineTotalDelta: toMoneyNumber(parseDecimal4(proposed.lineTotal) - parseDecimal4(current.lineTotal)),
      grossProfitDelta: toMoneyNumber(parseDecimal4(proposed.grossProfit) - parseDecimal4(current.grossProfit)),
      grossMarginDeltaPct: Number((proposed.grossMarginPct - current.grossMarginPct).toFixed(4)),
      markupDeltaPct: Number((proposed.markupPct - current.markupPct).toFixed(4)),
      approvalRequired: proposed.approvalRequired,
      approvalReasons: proposed.approvalReasons,
    },
  };
}

export async function analyzePriceChangeImpact(
  tx: Queryable,
  companyId: number,
  input: {
    priceListId?: number | null;
    segmentId?: number | null;
    itemId?: number | null;
    customerId?: number | null;
    asOfDate?: string | null;
  }
) {
  const asOfDate = input.asOfDate ? String(input.asOfDate).slice(0, 10) : todayIsoDate();

  const custClauses = ['company_id = $1', 'is_active = TRUE'];
  const custParams: any[] = [companyId];
  if (input.customerId) {
    custParams.push(Number(input.customerId));
    custClauses.push(`id = $${custParams.length}`);
  }
  if (input.priceListId) {
    custParams.push(Number(input.priceListId));
    custClauses.push(`price_list_id = $${custParams.length}`);
  }
  if (input.segmentId) {
    custParams.push(Number(input.segmentId));
    custClauses.push(`customer_segment_id = $${custParams.length}`);
  }

  const affectedCustomersRes = await tx.query<any>(
    `SELECT id, customer_code, company_name, customer_type
       FROM customers
      WHERE ${custClauses.join(' AND ')}
      ORDER BY company_name ASC`,
    custParams
  );
  const customerIds = affectedCustomersRes.rows.map(r => Number(r.id));

  const itemRes = input.itemId
    ? await tx.query<any>(
        `SELECT id, sku, name, item_type, sales_price::text FROM inventory_items WHERE company_id = $1 AND id = $2`,
        [companyId, Number(input.itemId)]
      )
    : input.priceListId
    ? await tx.query<any>(
        `SELECT DISTINCT i.id, i.sku, i.name, i.item_type, i.sales_price::text
           FROM pricing_rules pr
           JOIN inventory_items i ON i.company_id = pr.company_id AND i.id = pr.item_id
          WHERE pr.company_id = $1 AND pr.price_list_id = $2`,
        [companyId, Number(input.priceListId)]
      )
    : { rows: [] as any[] };

  const negRulesRes = await tx.query<any>(
    `SELECT pr.id, pr.name, pr.customer_id, c.company_name AS customer_name, pr.item_id, pr.effective_to::text
       FROM pricing_rules pr
       LEFT JOIN customers c ON c.company_id = pr.company_id AND c.id = pr.customer_id
      WHERE pr.company_id = $1
        AND pr.is_active = TRUE
        AND pr.status = 'active'
        AND pr.rule_type IN ('customer_specific', 'contract_specific')
        ${customerIds.length > 0 ? 'AND pr.customer_id = ANY($2::BIGINT[])' : ''}
        ${input.itemId ? `AND (pr.item_id = $${customerIds.length > 0 ? 3 : 2} OR pr.item_id IS NULL)` : ''}
      LIMIT 100`,
    [
      companyId,
      ...(customerIds.length > 0 ? [customerIds] : []),
      ...(input.itemId ? [Number(input.itemId)] : []),
    ]
  );

  const pendingQuotesRes = customerIds.length > 0
    ? await tx.query<any>(
        `SELECT id, quote_number, customer_id, status, total::text, valid_until::text
           FROM quotes
          WHERE company_id = $1
            AND customer_id = ANY($2::BIGINT[])
            AND status IN ('draft', 'sent')
          ORDER BY created_at DESC LIMIT 50`,
        [companyId, customerIds]
      )
    : { rows: [] as any[] };

  const pendingSoRes = customerIds.length > 0
    ? await tx.query<any>(
        `SELECT id, sales_order_number, customer_id, status, total::text
           FROM sales_orders
          WHERE company_id = $1
            AND customer_id = ANY($2::BIGINT[])
            AND status IN ('draft', 'confirmed', 'in_production', 'partially_delivered')
          ORDER BY created_at DESC LIMIT 50`,
        [companyId, customerIds]
      )
    : { rows: [] as any[] };

  const contractsRes = customerIds.length > 0
    ? await tx.query<any>(
        `SELECT id, contract_number, school_customer_id AS customer_id, title, status, remaining_balance::text, end_date::text
           FROM printing_contracts
          WHERE company_id = $1
            AND school_customer_id = ANY($2::BIGINT[])
            AND status = 'active'
          ORDER BY end_date ASC LIMIT 50`,
        [companyId, customerIds]
      )
    : { rows: [] as any[] };

  const upcomingPromosRes = await tx.query<any>(
    `SELECT id, name, rule_type, price_list_id, customer_id, item_id, effective_from::text, effective_to::text
       FROM pricing_rules
      WHERE company_id = $1
        AND is_active = TRUE
        AND (is_promotional = TRUE OR rule_type IN ('promotional', 'customer_promotional'))
        AND effective_from IS NOT NULL
        AND effective_from > $2::DATE
      ORDER BY effective_from ASC LIMIT 50`,
    [companyId, asOfDate]
  );

  return {
    asOfDate,
    historicalDocumentsImmutable: true,
    note: 'Issued quotations, invoices, sales receipts, and signed contracts retain their historical price snapshots and are never silently modified.',
    summary: {
      affectedCustomers: affectedCustomersRes.rows.length,
      affectedItems: itemRes.rows.length,
      activeNegotiatedRates: negRulesRes.rows.length,
      pendingQuotations: pendingQuotesRes.rows.length,
      pendingSalesOrders: pendingSoRes.rows.length,
      activePrintingContracts: contractsRes.rows.length,
      upcomingPromotions: upcomingPromosRes.rows.length,
    },
    customers: affectedCustomersRes.rows.slice(0, 25).map(r => ({
      id: Number(r.id),
      customerCode: r.customer_code,
      companyName: r.company_name,
      customerType: r.customer_type,
    })),
    items: itemRes.rows.slice(0, 25).map(r => ({
      id: Number(r.id),
      sku: r.sku,
      name: r.name,
      itemType: r.item_type,
      salesPrice: Number(r.sales_price ?? 0),
    })),
    negotiatedRates: negRulesRes.rows.map(r => ({
      id: Number(r.id),
      name: r.name,
      customerId: r.customer_id != null ? Number(r.customer_id) : null,
      customerName: r.customer_name || null,
      itemId: r.item_id != null ? Number(r.item_id) : null,
      effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
    })),
    pendingQuotations: pendingQuotesRes.rows.map(r => ({
      id: Number(r.id),
      quoteNumber: r.quote_number,
      customerId: Number(r.customer_id),
      status: r.status,
      total: Number(r.total ?? 0),
      validUntil: r.valid_until ? String(r.valid_until).slice(0, 10) : null,
    })),
    pendingSalesOrders: pendingSoRes.rows.map(r => ({
      id: Number(r.id),
      salesOrderNumber: r.sales_order_number,
      customerId: Number(r.customer_id),
      status: r.status,
      total: Number(r.total ?? 0),
    })),
    activePrintingContracts: contractsRes.rows.map(r => ({
      id: Number(r.id),
      contractNumber: r.contract_number,
      customerId: Number(r.customer_id),
      title: r.title,
      remainingBalance: Number(r.remaining_balance ?? 0),
      endDate: String(r.end_date).slice(0, 10),
    })),
    upcomingPromotions: upcomingPromosRes.rows.map(r => ({
      id: Number(r.id),
      name: r.name,
      ruleType: r.rule_type,
      effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
      effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
    })),
  };
}

export async function duplicatePriceList(
  tx: Queryable,
  companyId: number,
  actor: ActorContext,
  sourceId: number,
  input: { name?: string; code?: string; effectiveFrom?: string | null; effectiveTo?: string | null }
) {
  const srcRes = await tx.query<any>(
    `SELECT * FROM price_lists WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, sourceId]
  );
  if (srcRes.rows.length === 0) throw new AccountingError(404, 'Source price list not found');
  const src = srcRes.rows[0];
  const newName = String(input.name || `${src.name} (Copy)`).trim().slice(0, 140);
  const suffix = String(Date.now()).slice(-4);
  const newCode = String(input.code || `${src.code}_${suffix}`)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .slice(0, 40);

  const ins = await tx.query<any>(
    `INSERT INTO price_lists (
       company_id, code, name, description, segment_id, currency_code, priority,
       effective_from, effective_to, is_default, is_active, status,
       branch_id, warehouse_id, parent_price_list_id, owner_user_id, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,FALSE,'inactive',$10,$11,$12,$13,$13)
     RETURNING id`,
    [
      companyId,
      newCode,
      newName,
      src.description,
      src.segment_id,
      src.currency_code,
      Number(src.priority ?? 100) + 1,
      input.effectiveFrom || null,
      input.effectiveTo || null,
      src.branch_id,
      src.warehouse_id,
      sourceId,
      actor.userId,
    ]
  );
  const newId = Number(ins.rows[0].id);

  const rulesRes = await tx.query<any>(
    `SELECT * FROM pricing_rules WHERE company_id = $1 AND price_list_id = $2 AND status <> 'archived'`,
    [companyId, sourceId]
  );
  for (const r of rulesRes.rows) {
    await tx.query(
      `INSERT INTO pricing_rules (
         company_id, name, rule_type, customer_id, customer_tier, price_list_id,
         item_id, item_type, category_name, branch_id, warehouse_id,
         min_qty, max_qty, price_mode, rule_value, min_selling_price,
         priority, is_promotional, stacking_mode, status, approval_status,
         description, effective_from, effective_to, is_active, created_by, updated_by
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'active','approved',$20,$21,$22,TRUE,$23,$23
       )`,
      [
        companyId,
        r.name,
        r.rule_type,
        r.customer_id,
        r.customer_tier,
        newId,
        r.item_id,
        r.item_type,
        r.category_name,
        r.branch_id,
        r.warehouse_id,
        r.min_qty,
        r.max_qty,
        r.price_mode,
        r.rule_value,
        r.min_selling_price,
        r.priority,
        r.is_promotional,
        r.stacking_mode || 'exclusive',
        r.description,
        input.effectiveFrom || r.effective_from,
        input.effectiveTo || r.effective_to,
        actor.userId,
      ]
    );
  }

  await recordPricingAudit(tx, companyId, {
    eventType: 'PRICE_LIST_DUPLICATED',
    entityType: 'price_list',
    entityId: newId,
    priceListId: newId,
    initiatedBy: actor.userId,
    initiatedByName: actor.username,
    reason: `Duplicated from ${src.code} (${rulesRes.rows.length} rules copied)`,
    metadata: { sourcePriceListId: sourceId, copiedRules: rulesRes.rows.length },
  });

  const lists = await listPriceLists(tx, companyId, { includeInactive: true, includeArchived: true });
  return lists.find(pl => pl.id === newId)!;
}

export async function archivePriceList(
  tx: Queryable,
  companyId: number,
  actor: ActorContext,
  id: number,
  reason?: string | null
) {
  const res = await tx.query<any>(
    `SELECT * FROM price_lists WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, id]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Price list not found');
  const pl = res.rows[0];
  if (pl.is_default) {
    throw new AccountingError(409, 'Cannot archive the default price list. Assign another default first.', 'DEFAULT_PRICE_LIST');
  }
  await tx.query(
    `UPDATE price_lists
        SET status = 'archived', is_active = FALSE, archived_at = NOW(), archived_by = $3, updated_by = $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, id, actor.userId]
  );
  await recordPricingAudit(tx, companyId, {
    eventType: 'PRICE_LIST_ARCHIVED',
    entityType: 'price_list',
    entityId: id,
    priceListId: id,
    initiatedBy: actor.userId,
    initiatedByName: actor.username,
    reason: reason?.trim() || 'Archived without deleting historical references',
    status: 'archived',
  });
  const lists = await listPriceLists(tx, companyId, { includeInactive: true, includeArchived: true });
  return lists.find(l => l.id === id)!;
}

export async function comparePriceLists(
  tx: Queryable,
  companyId: number,
  leftPriceListId: number,
  rightPriceListId: number,
  opts: { quantity?: number; itemIds?: number[] } = {}
) {
  const qty = Math.max(1, Number(opts.quantity ?? 1) || 1);
  const itemRes = await tx.query<any>(
    `SELECT id, sku, name, item_type, sales_price::text
       FROM inventory_items
      WHERE company_id = $1 AND is_active = TRUE AND item_type <> 'raw_material'
        ${opts.itemIds && opts.itemIds.length > 0 ? 'AND id = ANY($2::BIGINT[])' : ''}
      ORDER BY name ASC
      LIMIT 100`,
    opts.itemIds && opts.itemIds.length > 0 ? [companyId, opts.itemIds] : [companyId]
  );

  const rows = [];
  for (const item of itemRes.rows) {
    const left = await resolveItemPrice(tx, companyId, {
      itemId: Number(item.id),
      priceListId: leftPriceListId,
      quantity: qty,
    });
    const right = await resolveItemPrice(tx, companyId, {
      itemId: Number(item.id),
      priceListId: rightPriceListId,
      quantity: qty,
    });
    const delta4 = parseDecimal4(right.resolvedPrice) - parseDecimal4(left.resolvedPrice);
    const left4 = parseDecimal4(left.resolvedPrice);
    const deltaPct4 = left4 > 0n ? divRoundBigInt(delta4 * 1000000n, left4, 'HALF_EVEN') : 0n;
    rows.push({
      itemId: Number(item.id),
      sku: item.sku,
      name: item.name,
      itemType: item.item_type,
      standardPrice: left.listPrice,
      leftPrice: left.resolvedPrice,
      leftMarginPct: left.grossMarginPct,
      leftSource: left.appliedRuleName || left.appliedSource,
      rightPrice: right.resolvedPrice,
      rightMarginPct: right.grossMarginPct,
      rightSource: right.appliedRuleName || right.appliedSource,
      delta: toMoneyNumber(delta4),
      deltaPct: toMoneyNumber(deltaPct4),
    });
  }
  return { leftPriceListId, rightPriceListId, quantity: qty, rows };
}

export async function bulkAssignCustomerSegment(
  tx: Queryable,
  companyId: number,
  actor: ActorContext,
  input: {
    customerIds: number[];
    segmentId: number;
    priceListId?: number | null;
    reason?: string;
  }
) {
  if (!Array.isArray(input.customerIds) || input.customerIds.length === 0) {
    throw new AccountingError(400, 'At least one customer ID is required');
  }
  const segRes = await tx.query<any>(
    `SELECT id, code, name, default_price_list_id FROM customer_segments WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, Number(input.segmentId)]
  );
  if (segRes.rows.length === 0) throw new AccountingError(404, 'Customer segment not found');
  const seg = segRes.rows[0];

  const allowedTypes = new Set(['individual', 'school', 'corporate', 'wholesale', 'government', 'nonprofit', 'reseller']);
  const nextType = allowedTypes.has(seg.code) ? seg.code : null;
  const targetPlId = input.priceListId !== undefined
    ? (input.priceListId ? Number(input.priceListId) : null)
    : (seg.default_price_list_id ? Number(seg.default_price_list_id) : null);

  if (targetPlId) {
    const plCheck = await tx.query<any>(
      `SELECT id, status FROM price_lists WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, targetPlId]
    );
    if (plCheck.rows.length === 0 || plCheck.rows[0].status === 'archived') {
      throw new AccountingError(400, 'Target price list is invalid or archived');
    }
  }

  let updated = 0;
  for (const cid of input.customerIds) {
    const r = await tx.query<any>(
      `UPDATE customers
          SET customer_segment_id = $3,
              price_list_id = COALESCE($4, price_list_id),
              customer_type = COALESCE($5, customer_type),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2
        RETURNING id`,
      [companyId, Number(cid), Number(seg.id), targetPlId, nextType]
    );
    if (r.rows.length > 0) updated += 1;
  }

  await recordPricingAudit(tx, companyId, {
    eventType: 'BULK_SEGMENT_ASSIGNED',
    entityType: 'customer_segment',
    entityId: Number(seg.id),
    priceListId: targetPlId,
    initiatedBy: actor.userId,
    initiatedByName: actor.username,
    reason: input.reason?.trim() || `Bulk assigned ${updated} customer(s) to ${seg.name}`,
    metadata: { customerIds: input.customerIds, segmentId: seg.id, updated },
  });

  return { updated, segmentId: Number(seg.id), segmentName: seg.name, priceListId: targetPlId };
}

export interface BulkPriceUpdateInput {
  scope: 'price_list' | 'category' | 'selected_items';
  priceListId?: number | null;
  category?: string | null;
  itemIds?: number[];
  adjustmentType: 'percent' | 'fixed';
  adjustmentValue: number;
  reason?: string;
}

export async function previewBulkPriceUpdate(
  tx: Queryable,
  companyId: number,
  input: BulkPriceUpdateInput
) {
  const { settings } = await readMasterSettingsBundle(tx, companyId);
  const policy = settings.pricingRules;
  const val = Number(input.adjustmentValue);
  if (!Number.isFinite(val)) throw new AccountingError(400, 'Adjustment value must be a valid number');

  const items: Array<{
    targetType: 'pricing_rule' | 'inventory_item';
    targetId: number;
    itemId: number;
    name: string;
    currentPrice: number;
    newPrice: number;
    unitCost: number;
    marginBeforePct: number;
    marginAfterPct: number;
    blocked: boolean;
    error: string | null;
  }> = [];

  const applyDelta4 = (base4: bigint): bigint => {
    if (input.adjustmentType === 'percent') {
      const pct4 = parseDecimal4(val);
      const next = base4 + pctOf4(base4, pct4);
      return next < 0n ? 0n : next;
    }
    const next = base4 + parseDecimal4(val);
    return next < 0n ? 0n : next;
  };

  if (input.scope === 'price_list' && input.priceListId) {
    const res = await tx.query<any>(
      `SELECT pr.id, pr.name, pr.item_id, pr.rule_value::text, pr.price_mode,
              COALESCE(i.avg_cost, i.unit_cost, 0)::text AS unit_cost
         FROM pricing_rules pr
         LEFT JOIN inventory_items i ON i.company_id = pr.company_id AND i.id = pr.item_id
        WHERE pr.company_id = $1 AND pr.price_list_id = $2
          AND pr.price_mode = 'fixed_price' AND pr.status <> 'archived'
        ORDER BY pr.id ASC`,
      [companyId, Number(input.priceListId)]
    );
    for (const r of res.rows) {
      const cur4 = parseDecimal4(r.rule_value ?? 0);
      const cost4 = parseDecimal4(r.unit_cost ?? 0);
      const next4 = applyDelta4(cur4);
      const before = computeProfitMetrics4(cur4, cost4);
      const after = computeProfitMetrics4(next4, cost4);
      const blocked = Boolean(policy.blockBelowCostSales && cost4 > 0n && next4 < cost4);
      items.push({
        targetType: 'pricing_rule',
        targetId: Number(r.id),
        itemId: Number(r.item_id ?? 0),
        name: r.name,
        currentPrice: toMoneyNumber(cur4),
        newPrice: toMoneyNumber(next4),
        unitCost: toMoneyNumber(cost4),
        marginBeforePct: before.grossMarginPct,
        marginAfterPct: after.grossMarginPct,
        blocked,
        error: blocked ? 'Below cost — blocked by global pricing policy' : null,
      });
    }
  } else {
    const clauses = ['company_id = $1', 'is_active = TRUE'];
    const params: any[] = [companyId];
    if (input.scope === 'category' && input.category) {
      params.push(String(input.category).trim());
      clauses.push(`LOWER(COALESCE(item_type, '')) = LOWER($${params.length})`);
    } else if (input.scope === 'selected_items' && Array.isArray(input.itemIds) && input.itemIds.length > 0) {
      params.push(input.itemIds.map(Number));
      clauses.push(`id = ANY($${params.length}::BIGINT[])`);
    } else {
      throw new AccountingError(400, 'Specify a valid price list, category, or selected items');
    }

    const res = await tx.query<any>(
      `SELECT id, name, sales_price::text, COALESCE(avg_cost, unit_cost, 0)::text AS unit_cost
         FROM inventory_items
        WHERE ${clauses.join(' AND ')}
        ORDER BY name ASC LIMIT 250`,
      params
    );
    for (const r of res.rows) {
      const cur4 = parseDecimal4(r.sales_price ?? 0);
      const cost4 = parseDecimal4(r.unit_cost ?? 0);
      const next4 = applyDelta4(cur4);
      const before = computeProfitMetrics4(cur4, cost4);
      const after = computeProfitMetrics4(next4, cost4);
      const blocked = Boolean(policy.blockBelowCostSales && cost4 > 0n && next4 < cost4);
      items.push({
        targetType: 'inventory_item',
        targetId: Number(r.id),
        itemId: Number(r.id),
        name: r.name,
        currentPrice: toMoneyNumber(cur4),
        newPrice: toMoneyNumber(next4),
        unitCost: toMoneyNumber(cost4),
        marginBeforePct: before.grossMarginPct,
        marginAfterPct: after.grossMarginPct,
        blocked,
        error: blocked ? 'Below cost — blocked by global pricing policy' : null,
      });
    }
  }

  return {
    totalRows: items.length,
    blockedCount: items.filter(i => i.blocked).length,
    items,
  };
}

export async function executeBulkPriceUpdate(
  tx: Queryable,
  companyId: number,
  actor: ActorContext,
  input: BulkPriceUpdateInput
) {
  const preview = await previewBulkPriceUpdate(tx, companyId, input);
  if (preview.blockedCount > 0) {
    throw new AccountingError(
      422,
      `Bulk update aborted atomically: ${preview.blockedCount} row(s) would fall below cost.`,
      'BULK_UPDATE_BELOW_COST'
    );
  }
  if (preview.items.length === 0) {
    throw new AccountingError(400, 'No matching prices found to update', 'BULK_UPDATE_EMPTY');
  }

  for (const row of preview.items) {
    if (row.targetType === 'pricing_rule') {
      await tx.query(
        `UPDATE pricing_rules SET rule_value = $3::NUMERIC(19,4), updated_by = $4, updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, row.targetId, formatDecimal4(parseDecimal4(row.newPrice)), actor.userId]
      );
    } else {
      await tx.query(
        `UPDATE inventory_items SET sales_price = $3::NUMERIC(19,4), updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, row.targetId, formatDecimal4(parseDecimal4(row.newPrice))]
      );
    }
    await recordPricingAudit(tx, companyId, {
      eventType: 'BULK_PRICE_UPDATED',
      entityType: row.targetType,
      entityId: row.targetId,
      itemId: row.itemId || null,
      priceListId: input.priceListId ?? null,
      previousPrice: row.currentPrice,
      newPrice: row.newPrice,
      costAtEval: row.unitCost,
      marginBeforePct: row.marginBeforePct,
      marginAfterPct: row.marginAfterPct,
      initiatedBy: actor.userId,
      initiatedByName: actor.username,
      reason: input.reason?.trim() || `Bulk ${input.adjustmentType} adjustment (${input.adjustmentValue})`,
    });
  }

  return {
    updatedCount: preview.items.length,
    atomic: true,
    items: preview.items,
  };
}

export interface PriceImportRowInput {
  sku?: string;
  itemId?: number | string;
  ruleName?: string;
  priceMode?: string;
  value?: number | string;
  minQty?: number | string;
  maxQty?: number | string;
  effectiveFrom?: string;
  effectiveTo?: string;
}

export async function validatePriceImportRows(
  tx: Queryable,
  companyId: number,
  priceListId: number,
  rows: PriceImportRowInput[]
) {
  const plCheck = await tx.query<any>(
    `SELECT id, name, status FROM price_lists WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, priceListId]
  );
  if (plCheck.rows.length === 0) throw new AccountingError(404, 'Price list not found');
  if (plCheck.rows[0].status === 'archived') {
    throw new AccountingError(409, 'Cannot import prices into an archived price list');
  }

  const seenKeys = new Set<string>();
  const validated: Array<{
    rowNumber: number;
    valid: boolean;
    error: string | null;
    itemId: number | null;
    itemName: string | null;
    sku: string | null;
    priceMode: PricingPriceMode;
    value: number;
    minQty: number;
    maxQty: number | null;
    ruleName: string;
    effectiveFrom: string | null;
    effectiveTo: string | null;
  }> = [];

  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i];
    const rowNumber = i + 1;
    let item: any = null;
    if (raw.itemId) {
      const r = await tx.query<any>(
        `SELECT id, sku, name FROM inventory_items WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, Number(raw.itemId)]
      );
      item = r.rows[0] ?? null;
    } else if (raw.sku) {
      const r = await tx.query<any>(
        `SELECT id, sku, name FROM inventory_items WHERE company_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1`,
        [companyId, String(raw.sku).trim()]
      );
      item = r.rows[0] ?? null;
    }
    if (!item) {
      validated.push({
        rowNumber,
        valid: false,
        error: `Item not found (sku: ${raw.sku || '—'}, id: ${raw.itemId || '—'})`,
        itemId: null,
        itemName: null,
        sku: raw.sku || null,
        priceMode: 'fixed_price',
        value: 0,
        minQty: 1,
        maxQty: null,
        ruleName: '',
        effectiveFrom: null,
        effectiveTo: null,
      });
      continue;
    }

    const modeRaw = String(raw.priceMode || 'fixed_price').trim();
    const priceMode: PricingPriceMode = VALID_PRICE_MODES.has(modeRaw)
      ? (modeRaw as PricingPriceMode)
      : 'fixed_price';
    const val = Number(raw.value);
    if (
      !Number.isFinite(val) ||
      val < 0 ||
      ((priceMode === 'percent_discount' || priceMode === 'percent_decrease') && val > 100)
    ) {
      validated.push({
        rowNumber,
        valid: false,
        error: `Invalid ${priceMode} value: ${raw.value}`,
        itemId: Number(item.id),
        itemName: item.name,
        sku: item.sku,
        priceMode,
        value: 0,
        minQty: 1,
        maxQty: null,
        ruleName: '',
        effectiveFrom: null,
        effectiveTo: null,
      });
      continue;
    }

    const minQty = Math.max(0.0001, Number(raw.minQty ?? 1) || 1);
    const maxQty = raw.maxQty !== undefined && raw.maxQty !== '' && raw.maxQty !== null ? Number(raw.maxQty) : null;
    if (maxQty !== null && (!Number.isFinite(maxQty) || maxQty < minQty)) {
      validated.push({
        rowNumber,
        valid: false,
        error: `maxQty (${raw.maxQty}) cannot be less than minQty (${minQty})`,
        itemId: Number(item.id),
        itemName: item.name,
        sku: item.sku,
        priceMode,
        value: val,
        minQty,
        maxQty: null,
        ruleName: '',
        effectiveFrom: null,
        effectiveTo: null,
      });
      continue;
    }

    const dupKey = `${item.id}:${minQty}:${maxQty ?? 'inf'}`;
    if (seenKeys.has(dupKey)) {
      validated.push({
        rowNumber,
        valid: false,
        error: `Duplicate row for ${item.sku} at qty ${minQty}-${maxQty ?? '∞'}`,
        itemId: Number(item.id),
        itemName: item.name,
        sku: item.sku,
        priceMode,
        value: val,
        minQty,
        maxQty,
        ruleName: '',
        effectiveFrom: null,
        effectiveTo: null,
      });
      continue;
    }
    seenKeys.add(dupKey);

    validated.push({
      rowNumber,
      valid: true,
      error: null,
      itemId: Number(item.id),
      itemName: item.name,
      sku: item.sku,
      priceMode,
      value: val,
      minQty,
      maxQty,
      ruleName: String(raw.ruleName || `${plCheck.rows[0].name} - ${item.name}`).slice(0, 140),
      effectiveFrom: raw.effectiveFrom ? String(raw.effectiveFrom).slice(0, 10) : null,
      effectiveTo: raw.effectiveTo ? String(raw.effectiveTo).slice(0, 10) : null,
    });
  }

  return {
    priceListId,
    priceListName: plCheck.rows[0].name,
    totalRows: validated.length,
    validCount: validated.filter(v => v.valid).length,
    failedCount: validated.filter(v => !v.valid).length,
    rows: validated,
  };
}

export async function importPriceListRows(
  tx: Queryable,
  companyId: number,
  actor: ActorContext,
  priceListId: number,
  rows: PriceImportRowInput[],
  reason?: string
) {
  const validation = await validatePriceImportRows(tx, companyId, priceListId, rows);
  let imported = 0;
  for (const r of validation.rows) {
    if (!r.valid || !r.itemId) continue;
    await tx.query(
      `INSERT INTO pricing_rules (
         company_id, name, rule_type, price_list_id, item_id,
         min_qty, max_qty, price_mode, rule_class, rule_value, priority,
         status, approval_status, effective_from, effective_to, is_active, created_by, updated_by
       ) VALUES ($1,$2,'customer_tier',$3,$4,$5,$6,$7,$8,$9,100,'active','approved',$10,$11,TRUE,$12,$12)`,
      [
        companyId,
        r.ruleName,
        priceListId,
        r.itemId,
        r.minQty,
        r.maxQty,
        r.priceMode,
        inferRuleClass(r.priceMode, 'customer_tier'),
        formatDecimal4(parseDecimal4(r.value)),
        r.effectiveFrom,
        r.effectiveTo,
        actor.userId,
      ]
    );
    imported += 1;
  }

  await recordPricingAudit(tx, companyId, {
    eventType: 'PRICE_LIST_IMPORTED',
    entityType: 'price_list',
    entityId: priceListId,
    priceListId,
    initiatedBy: actor.userId,
    initiatedByName: actor.username,
    reason: reason?.trim() || `Imported ${imported} row(s), ${validation.failedCount} failed`,
    metadata: { imported, failed: validation.failedCount },
  });

  return {
    imported,
    failedCount: validation.failedCount,
    failedRows: validation.rows.filter(r => !r.valid),
  };
}

export async function exportPriceListCsv(tx: Queryable, companyId: number, priceListId: number): Promise<string> {
  const res = await tx.query<any>(
    `SELECT pr.name, i.sku, i.name AS item_name, pr.price_mode, pr.rule_value::text,
            pr.min_qty::text, pr.max_qty::text, pr.effective_from::text, pr.effective_to::text, pr.status
       FROM pricing_rules pr
       LEFT JOIN inventory_items i ON i.company_id = pr.company_id AND i.id = pr.item_id
      WHERE pr.company_id = $1 AND pr.price_list_id = $2 AND pr.status <> 'archived'
      ORDER BY pr.item_id ASC NULLS LAST, pr.min_qty ASC, pr.id ASC`,
    [companyId, priceListId]
  );
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = 'sku,item_name,rule_name,price_mode,value,min_qty,max_qty,effective_from,effective_to,status';
  const lines = res.rows.map(r =>
    [r.sku, r.item_name, r.name, r.price_mode, r.rule_value, r.min_qty, r.max_qty, r.effective_from, r.effective_to, r.status]
      .map(esc)
      .join(',')
  );
  return [header, ...lines].join('\n');
}

export async function requestPricingRuleApproval(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    ruleId: number;
    reason: string;
    actionType?: 'pricing_exception' | 'pricing_rule_approval';
  }
) {
  const reason = String(input.reason || '').trim();
  if (!reason) throw new AccountingError(400, 'A reason is required for pricing approval requests', 'REASON_REQUIRED');

  const ruleRes = await tx.query<any>(
    `SELECT * FROM pricing_rules WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, input.ruleId]
  );
  if (ruleRes.rows.length === 0) throw new AccountingError(404, 'Pricing rule not found');
  const rule = ruleRes.rows[0];
  const actionType = input.actionType ?? 'pricing_rule_approval';
  const payload = {
    ruleId: Number(rule.id),
    name: rule.name,
    ruleType: rule.rule_type,
    priceMode: rule.price_mode,
    ruleValue: String(rule.rule_value),
    customerId: rule.customer_id != null ? Number(rule.customer_id) : null,
    itemId: rule.item_id != null ? Number(rule.item_id) : null,
    reason,
  };
  const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  const reqIns = await tx.query<any>(
    `INSERT INTO approval_requests (
       company_id, action_type, entity_type, entity_id, business_date,
       amount, status, requested_by, payload_json, payload_hash
     ) VALUES ($1,$2,'pricing_rule',$3,$4::DATE,$5::NUMERIC(19,4),'pending',$6,$7::JSONB,$8)
     RETURNING id`,
    [companyId, actionType, Number(rule.id), todayIsoDate(), String(rule.rule_value ?? '0.0000'), actor.userId, JSON.stringify(payload), hash]
  );
  const approvalRequestId = Number(reqIns.rows[0].id);

  await tx.query(
    `UPDATE pricing_rules
        SET approval_status = 'pending_approval', approval_request_id = $3, reason = $4, updated_by = $5
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(rule.id), approvalRequestId, reason, actor.userId]
  );

  await recordPricingAudit(tx, companyId, {
    eventType: 'PRICING_APPROVAL_REQUESTED',
    entityType: 'pricing_rule',
    entityId: Number(rule.id),
    ruleId: Number(rule.id),
    customerId: rule.customer_id != null ? Number(rule.customer_id) : null,
    itemId: rule.item_id != null ? Number(rule.item_id) : null,
    newPrice: Number(rule.rule_value ?? 0),
    initiatedBy: actor.userId,
    initiatedByName: actor.username,
    approvalRequestId,
    reason,
    status: 'pending_approval',
  });

  return { approvalRequestId, ruleId: Number(rule.id), status: 'pending_approval' };
}

export async function decidePricingApproval(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  approvalRequestId: number,
  decision: 'approve' | 'reject',
  note: string
) {
  // Reuses approvalService.ts strict maker-checker (throws 409 SELF_APPROVAL_FORBIDDEN if requester === decider!)
  const updated =
    decision === 'approve'
      ? await approveApprovalRequest(tx, companyId, actor, approvalRequestId, note)
      : await rejectApprovalRequest(tx, companyId, actor, approvalRequestId, note);

  if (updated.entity_type === 'pricing_rule' && updated.entity_id) {
    await tx.query(
      `UPDATE pricing_rules
          SET approval_status = $3,
              approved_by = $4,
              approved_at = NOW(),
              is_active = $5,
              status = $6,
              updated_by = $4
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        updated.entity_id,
        decision === 'approve' ? 'approved' : 'rejected',
        actor.userId,
        decision === 'approve',
        decision === 'approve' ? 'active' : 'suspended',
      ]
    );

    await recordPricingAudit(tx, companyId, {
      eventType: decision === 'approve' ? 'PRICING_APPROVAL_APPROVED' : 'PRICING_APPROVAL_REJECTED',
      entityType: 'pricing_rule',
      entityId: updated.entity_id,
      ruleId: updated.entity_id,
      initiatedBy: updated.requested_by,
      initiatedByName: updated.requested_by_name,
      approvedBy: actor.userId,
      approvedByName: actor.username,
      approvalRequestId,
      reason: note,
      status: decision === 'approve' ? 'approved' : 'rejected',
    });
  }

  return updated;
}

export async function getCustomerPricingProfile(
  tx: Queryable,
  companyId: number,
  customerId: number
) {
  const cRes = await tx.query<any>(
    `SELECT c.id, c.customer_code, c.company_name, c.customer_type,
            c.customer_segment_id, c.price_list_id,
            cs.code AS segment_code, cs.name AS segment_name,
            cs.default_discount_pct::text AS segment_discount_pct,
            cs.default_terms AS segment_terms,
            pl.code AS price_list_code, pl.name AS price_list_name,
            pl.effective_from::text AS pl_from, pl.effective_to::text AS pl_to
       FROM customers c
       LEFT JOIN customer_segments cs ON cs.company_id = c.company_id AND cs.id = c.customer_segment_id
       LEFT JOIN price_lists pl ON pl.company_id = c.company_id AND pl.id = c.price_list_id
      WHERE c.company_id = $1 AND c.id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  if (cRes.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  const c = cRes.rows[0];

  const rulesRes = await tx.query<any>(
    `SELECT pr.*, i.name AS item_name, i.sku AS item_sku, i.sales_price::text AS item_sales_price,
            pl.name AS price_list_name, pc.contract_number
       FROM pricing_rules pr
       LEFT JOIN inventory_items i ON i.company_id = pr.company_id AND i.id = pr.item_id
       LEFT JOIN price_lists pl ON pl.company_id = pr.company_id AND pl.id = pr.price_list_id
       LEFT JOIN printing_contracts pc ON pc.company_id = pr.company_id AND pc.id = pr.contract_id
      WHERE pr.company_id = $1
        AND pr.status <> 'archived'
        AND (
          pr.customer_id = $2
          OR ($3::BIGINT IS NOT NULL AND pr.price_list_id = $3::BIGINT)
          OR ($4::TEXT IS NOT NULL AND LOWER(pr.customer_tier) = LOWER($4::TEXT))
        )
      ORDER BY pr.priority ASC, pr.id DESC`,
    [companyId, customerId, c.price_list_id ?? null, c.segment_code ?? null]
  );

  const contractsRes = await tx.query<any>(
    `SELECT id, contract_number, title, academic_year, status,
            start_date::text, end_date::text, total_prepaid_amount::text, remaining_balance::text
       FROM printing_contracts
      WHERE company_id = $1 AND school_customer_id = $2
      ORDER BY end_date DESC`,
    [companyId, customerId]
  );

  const segments = await listCustomerSegments(tx, companyId, { includeInactive: false });
  const priceLists = await listPriceLists(tx, companyId, { includeInactive: false });
  const history = await listPricingAuditLogs(tx, companyId, { customerId, limit: 40 });

  const mapRule = (r: any) => ({
    id: Number(r.id),
    name: r.name,
    ruleType: r.rule_type,
    customerId: r.customer_id != null ? Number(r.customer_id) : null,
    priceListId: r.price_list_id != null ? Number(r.price_list_id) : null,
    priceListName: r.price_list_name || null,
    itemId: r.item_id != null ? Number(r.item_id) : null,
    itemName: r.item_name || null,
    itemSku: r.item_sku || null,
    itemSalesPrice: r.item_sales_price != null ? Number(r.item_sales_price) : null,
    contractId: r.contract_id != null ? Number(r.contract_id) : null,
    contractNumber: r.contract_number || r.contract_ref || null,
    minQty: Number(r.min_qty ?? 1),
    maxQty: r.max_qty != null ? Number(r.max_qty) : null,
    priceMode: r.price_mode,
    ruleValue: Number(r.rule_value ?? 0),
    minSellingPrice: r.min_selling_price != null ? Number(r.min_selling_price) : null,
    priority: Number(r.priority ?? 100),
    isPromotional: Boolean(r.is_promotional),
    stackingMode: r.stacking_mode || 'exclusive',
    status: r.status || (r.is_active ? 'active' : 'suspended'),
    approvalStatus: r.approval_status || 'approved',
    reason: r.reason || null,
    effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
    effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
    isActive: Boolean(r.is_active),
  });

  const allRules = rulesRes.rows.map(mapRule);
  return {
    customer: {
      id: Number(c.id),
      customerCode: c.customer_code,
      companyName: c.company_name,
      customerType: c.customer_type,
      segmentId: c.customer_segment_id != null ? Number(c.customer_segment_id) : null,
      segmentCode: c.segment_code || null,
      segmentName: c.segment_name || null,
      segmentDiscountPct: Number(c.segment_discount_pct ?? 0),
      segmentTerms: c.segment_terms || null,
      priceListId: c.price_list_id != null ? Number(c.price_list_id) : null,
      priceListCode: c.price_list_code || null,
      priceListName: c.price_list_name || null,
      priceListEffectiveFrom: c.pl_from ? String(c.pl_from).slice(0, 10) : null,
      priceListEffectiveTo: c.pl_to ? String(c.pl_to).slice(0, 10) : null,
    },
    contractRates: allRules.filter(r => r.ruleType === 'contract_specific' || r.contractId !== null),
    negotiatedRates: allRules.filter(r => r.ruleType === 'customer_specific' && r.customerId === customerId),
    promotions: allRules.filter(r => r.isPromotional || r.ruleType === 'promotional' || r.ruleType === 'customer_promotional'),
    applicablePriceListRules: allRules.filter(r => r.customerId !== customerId && !r.isPromotional && r.ruleType !== 'contract_specific'),
    contracts: contractsRes.rows.map(k => ({
      id: Number(k.id),
      contractNumber: k.contract_number,
      title: k.title,
      academicYear: k.academic_year,
      status: k.status,
      startDate: String(k.start_date).slice(0, 10),
      endDate: String(k.end_date).slice(0, 10),
      totalPrepaidAmount: Number(k.total_prepaid_amount ?? 0),
      remainingBalance: Number(k.remaining_balance ?? 0),
    })),
    segments,
    priceLists,
    history,
  };
}

export interface PricingAnalyticsReport {
  dateFrom: string | null;
  dateTo: string | null;
  branchId: number | null;
  dataCompleteness: {
    totalInvoiceLines: number;
    linesWithPriceSnapshot: number;
    linesWithCostSnapshot: number;
    incompleteHistoricalLines: number;
    note: string;
  };
  totals: {
    grossSalesBeforeDiscounts: number;
    totalDiscounts: number;
    netSalesAfterDiscounts: number;
    costOfGoodsAndServices: number;
    grossProfit: number;
    grossMarginPct: number | null;
    belowMinMarginTransactions: number;
  };
  byCustomer: Array<{ customerId: number; customerName: string; segmentName: string | null; grossSales: number; totalDiscounts: number; netSales: number; lineCount: number }>;
  bySegment: Array<{ segmentName: string; grossSales: number; totalDiscounts: number; netSales: number; lineCount: number }>;
  byBranch: Array<{ branchId: number | null; branchName: string; grossSales: number; totalDiscounts: number; netSales: number; lineCount: number }>;
  byProduct: Array<{ itemId: number; itemName: string; grossSales: number; totalDiscounts: number; netSales: number; costTotal: number; grossProfit: number; grossMarginPct: number | null; lineCount: number }>;
  byRuleSource: Array<{ appliedSource: string; lineCount: number; totalDiscounts: number; netSales: number }>;
  approvalsSummary: { pending: number; approved: number; rejected: number; expired: number; cancelled: number };
  adjustmentsSummary: { increasesCount: number; decreasesCount: number; netAdjustmentDelta: number; manualCorrectionsCount: number };
  belowMarginExceptions: Array<{
    invoiceId: number;
    invoiceNumber: string;
    invoiceDate: string;
    customerName: string;
    itemName: string;
    soldRate: number;
    unitCost: number;
    grossMarginPct: number;
    appliedRuleName: string | null;
  }>;
}

export async function getPricingAnalyticsReport(
  tx: Queryable,
  companyId: number,
  filters: { dateFrom?: string | null; dateTo?: string | null; branchId?: number | null } = {}
): Promise<PricingAnalyticsReport> {
  const { settings } = await readMasterSettingsBundle(tx, companyId);
  const minMarginPct = Number(settings.pricingRules.defaultMinimumMarginPct ?? 12);

  const clauses = ['i.company_id = $1', `i.status NOT IN ('void', 'cancelled', 'draft')`];
  const params: any[] = [companyId];
  if (filters.dateFrom) {
    params.push(String(filters.dateFrom).slice(0, 10));
    clauses.push(`i.invoice_date >= $${params.length}::DATE`);
  }
  if (filters.dateTo) {
    params.push(String(filters.dateTo).slice(0, 10));
    clauses.push(`i.invoice_date <= $${params.length}::DATE`);
  }
  if (filters.branchId) {
    params.push(Number(filters.branchId));
    clauses.push(`i.branch_id = $${params.length}`);
  }
  const whereSql = clauses.join(' AND ');

  const linesRes = await tx.query<any>(
    `SELECT il.id, il.invoice_id, i.invoice_number, i.invoice_date::text,
            i.customer_id, COALESCE(c.company_name, 'Walk-in') AS customer_name,
            COALESCE(cs.name, c.customer_type, 'Unassigned') AS segment_name,
            i.branch_id, COALESCE(cb.branch_name, 'Head Office / Unassigned') AS branch_name,
            il.item_id, COALESCE(ii.name, il.description) AS item_name,
            il.quantity::text, il.rate::text, il.amount::text,
            il.list_price::text, il.total_cost::text,
            il.unit_cost_at_sale::text, il.gross_profit_at_sale::text, il.gross_margin_at_sale::text,
            il.applied_price_source, il.applied_rule_name, il.applied_discount_pct::text,
            il.applied_adjustment_amount::text
       FROM invoice_lines il
       JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
       LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN customer_segments cs ON cs.company_id = c.company_id AND cs.id = c.customer_segment_id
       LEFT JOIN customer_branches cb ON cb.company_id = i.company_id AND cb.id = i.branch_id
       LEFT JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
      WHERE ${whereSql}
      ORDER BY i.invoice_date DESC, il.id DESC
      LIMIT 2000`,
    params
  );

  // Use invoice-level verified discounts (never invent discounts from list_price - rate when snapshot is missing!)
  const invDiscRes = await tx.query<any>(
    `SELECT COALESCE(SUM(COALESCE(i.gross_subtotal, i.subtotal)), 0)::text AS gross_sum,
            COALESCE(SUM(COALESCE(i.discount_amount, 0)), 0)::text AS disc_sum,
            COALESCE(SUM(i.subtotal), 0)::text AS net_sum
       FROM invoices i
      WHERE ${whereSql}`,
    params
  );

  let totalLines = 0;
  let linesWithPriceSnap = 0;
  let linesWithCostSnap = 0;
  let costSum4 = 0n;
  let grossFromSnap4 = 0n;
  let netFromLines4 = 0n;

  const custMap = new Map<number, { customerId: number; customerName: string; segmentName: string | null; gross4: bigint; disc4: bigint; net4: bigint; count: number }>();
  const segMap = new Map<string, { segmentName: string; gross4: bigint; disc4: bigint; net4: bigint; count: number }>();
  const branchMap = new Map<string, { branchId: number | null; branchName: string; gross4: bigint; disc4: bigint; net4: bigint; count: number }>();
  const prodMap = new Map<number, { itemId: number; itemName: string; gross4: bigint; disc4: bigint; net4: bigint; cost4: bigint; count: number }>();
  const srcMap = new Map<string, { appliedSource: string; count: number; disc4: bigint; net4: bigint }>();
  const belowMargin: PricingAnalyticsReport['belowMarginExceptions'] = [];

  for (const r of linesRes.rows) {
    totalLines += 1;
    const net4 = parseDecimal4(r.amount ?? 0);
    const qty4 = parseDecimal4(r.quantity ?? 0);
    const rate4 = parseDecimal4(r.rate ?? 0);
    const hasPriceSnap = r.applied_price_source !== null && r.applied_price_source !== undefined;
    const hasCostSnap = r.unit_cost_at_sale !== null || Number(r.total_cost ?? 0) > 0;
    if (hasPriceSnap) linesWithPriceSnap += 1;
    if (hasCostSnap) linesWithCostSnap += 1;

    // Only treat verified applied_discount_pct snapshot as line discount — never fabricate missing history
    let lineDisc4 = 0n;
    if (hasPriceSnap && r.applied_discount_pct !== null && Number(r.applied_discount_pct) > 0 && r.list_price !== null) {
      const list4 = parseDecimal4(r.list_price);
      const adj4 = r.applied_adjustment_amount !== null ? parseDecimal4(r.applied_adjustment_amount) : 0n;
      const baseGross4 = divRoundBigInt((list4 + adj4) * qty4, 10000n, 'HALF_EVEN');
      lineDisc4 = baseGross4 > net4 ? baseGross4 - net4 : 0n;
    }
    const lineGross4 = net4 + lineDisc4;
    const lineCost4 =
      r.total_cost !== null && Number(r.total_cost) > 0
        ? parseDecimal4(r.total_cost)
        : r.unit_cost_at_sale !== null
        ? divRoundBigInt(parseDecimal4(r.unit_cost_at_sale) * qty4, 10000n, 'HALF_EVEN')
        : 0n;

    grossFromSnap4 += lineGross4;
    netFromLines4 += net4;
    costSum4 += lineCost4;

    const cId = Number(r.customer_id ?? 0);
    if (!custMap.has(cId)) {
      custMap.set(cId, { customerId: cId, customerName: String(r.customer_name), segmentName: r.segment_name || null, gross4: 0n, disc4: 0n, net4: 0n, count: 0 });
    }
    const ce = custMap.get(cId)!;
    ce.gross4 += lineGross4; ce.disc4 += lineDisc4; ce.net4 += net4; ce.count += 1;

    const segKey = String(r.segment_name || 'Unassigned');
    if (!segMap.has(segKey)) {
      segMap.set(segKey, { segmentName: segKey, gross4: 0n, disc4: 0n, net4: 0n, count: 0 });
    }
    const se = segMap.get(segKey)!;
    se.gross4 += lineGross4; se.disc4 += lineDisc4; se.net4 += net4; se.count += 1;

    const brKey = String(r.branch_id ?? 'hq');
    if (!branchMap.has(brKey)) {
      branchMap.set(brKey, { branchId: r.branch_id != null ? Number(r.branch_id) : null, branchName: String(r.branch_name), gross4: 0n, disc4: 0n, net4: 0n, count: 0 });
    }
    const be = branchMap.get(brKey)!;
    be.gross4 += lineGross4; be.disc4 += lineDisc4; be.net4 += net4; be.count += 1;

    const pId = Number(r.item_id ?? 0);
    if (pId > 0) {
      if (!prodMap.has(pId)) {
        prodMap.set(pId, { itemId: pId, itemName: String(r.item_name), gross4: 0n, disc4: 0n, net4: 0n, cost4: 0n, count: 0 });
      }
      const pe = prodMap.get(pId)!;
      pe.gross4 += lineGross4; pe.disc4 += lineDisc4; pe.net4 += net4; pe.cost4 += lineCost4; pe.count += 1;
    }

    const srcKey = hasPriceSnap ? String(r.applied_price_source) : 'snapshot_unavailable';
    if (!srcMap.has(srcKey)) {
      srcMap.set(srcKey, { appliedSource: srcKey, count: 0, disc4: 0n, net4: 0n });
    }
    const sr = srcMap.get(srcKey)!;
    sr.count += 1; sr.disc4 += lineDisc4; sr.net4 += net4;

    if (hasCostSnap && net4 > 0n) {
      const mPct =
        r.gross_margin_at_sale !== null
          ? Number(r.gross_margin_at_sale)
          : computeProfitMetrics4(net4, lineCost4).grossMarginPct;
      if (mPct < minMarginPct - 0.0001) {
        belowMargin.push({
          invoiceId: Number(r.invoice_id),
          invoiceNumber: String(r.invoice_number),
          invoiceDate: String(r.invoice_date).slice(0, 10),
          customerName: String(r.customer_name),
          itemName: String(r.item_name),
          soldRate: toMoneyNumber(rate4),
          unitCost: qty4 > 0n ? toMoneyNumber(divRoundBigInt(lineCost4 * 10000n, qty4, 'HALF_EVEN')) : 0,
          grossMarginPct: mPct,
          appliedRuleName: r.applied_rule_name || null,
        });
      }
    }
  }

  // Approvals breakdown
  const apprRes = await tx.query<any>(
    `SELECT status, COUNT(*)::int AS cnt
       FROM approval_requests
      WHERE company_id = $1
        AND action_type IN ('pricing_exception', 'pricing_bulk_update', 'pricing_rule_approval')
      GROUP BY status`,
    [companyId]
  );
  const approvalsSummary = { pending: 0, approved: 0, rejected: 0, expired: 0, cancelled: 0 };
  for (const r of apprRes.rows) {
    const k = String(r.status) as keyof typeof approvalsSummary;
    if (k in approvalsSummary) approvalsSummary[k] = Number(r.cnt ?? 0);
  }

  // Price adjustment audit summary
  const auditRes = await tx.query<any>(
    `SELECT previous_price::text, new_price::text, event_type
       FROM pricing_audit_logs
      WHERE company_id = $1
        AND previous_price IS NOT NULL
        AND new_price IS NOT NULL`,
    [companyId]
  );
  let increasesCount = 0;
  let decreasesCount = 0;
  let manualCorrectionsCount = 0;
  let netAdj4 = 0n;
  for (const r of auditRes.rows) {
    const prev4 = parseDecimal4(r.previous_price);
    const next4 = parseDecimal4(r.new_price);
    const diff = next4 - prev4;
    if (diff > 0n) increasesCount += 1;
    else if (diff < 0n) decreasesCount += 1;
    netAdj4 += diff;
    if (String(r.event_type).includes('MANUAL') || String(r.event_type).includes('OVERRIDE')) {
      manualCorrectionsCount += 1;
    }
  }

  const hdrGross4 = parseDecimal4(invDiscRes.rows[0]?.gross_sum ?? 0);
  const hdrDisc4 = parseDecimal4(invDiscRes.rows[0]?.disc_sum ?? 0);
  const hdrNet4 = parseDecimal4(invDiscRes.rows[0]?.net_sum ?? 0);

  const grossProfit4 = hdrNet4 - costSum4;
  const grossMarginPct =
    linesWithCostSnap > 0 && hdrNet4 > 0n
      ? computeProfitMetrics4(hdrNet4, costSum4).grossMarginPct
      : null;

  const incompleteHistoricalLines = totalLines - linesWithPriceSnap;

  return {
    dateFrom: filters.dateFrom ? String(filters.dateFrom).slice(0, 10) : null,
    dateTo: filters.dateTo ? String(filters.dateTo).slice(0, 10) : null,
    branchId: filters.branchId ?? null,
    dataCompleteness: {
      totalInvoiceLines: totalLines,
      linesWithPriceSnapshot: linesWithPriceSnap,
      linesWithCostSnapshot: linesWithCostSnap,
      incompleteHistoricalLines,
      note:
        incompleteHistoricalLines > 0
          ? `${incompleteHistoricalLines} historical line(s) predate pricing snapshot capture and are labelled "snapshot_unavailable" rather than treated as zero discount.`
          : 'All evaluated invoice lines include pricing snapshot metadata.',
    },
    totals: {
      grossSalesBeforeDiscounts: toMoneyNumber(hdrGross4 > grossFromSnap4 ? hdrGross4 : grossFromSnap4),
      totalDiscounts: toMoneyNumber(hdrDisc4),
      netSalesAfterDiscounts: toMoneyNumber(hdrNet4 > 0n ? hdrNet4 : netFromLines4),
      costOfGoodsAndServices: toMoneyNumber(costSum4),
      grossProfit: toMoneyNumber(grossProfit4),
      grossMarginPct,
      belowMinMarginTransactions: belowMargin.length,
    },
    byCustomer: Array.from(custMap.values())
      .map(v => ({ customerId: v.customerId, customerName: v.customerName, segmentName: v.segmentName, grossSales: toMoneyNumber(v.gross4), totalDiscounts: toMoneyNumber(v.disc4), netSales: toMoneyNumber(v.net4), lineCount: v.count }))
      .sort((a, b) => b.totalDiscounts - a.totalDiscounts)
      .slice(0, 25),
    bySegment: Array.from(segMap.values())
      .map(v => ({ segmentName: v.segmentName, grossSales: toMoneyNumber(v.gross4), totalDiscounts: toMoneyNumber(v.disc4), netSales: toMoneyNumber(v.net4), lineCount: v.count }))
      .sort((a, b) => b.netSales - a.netSales),
    byBranch: Array.from(branchMap.values())
      .map(v => ({ branchId: v.branchId, branchName: v.branchName, grossSales: toMoneyNumber(v.gross4), totalDiscounts: toMoneyNumber(v.disc4), netSales: toMoneyNumber(v.net4), lineCount: v.count }))
      .sort((a, b) => b.netSales - a.netSales),
    byProduct: Array.from(prodMap.values())
      .map(v => ({
        itemId: v.itemId,
        itemName: v.itemName,
        grossSales: toMoneyNumber(v.gross4),
        totalDiscounts: toMoneyNumber(v.disc4),
        netSales: toMoneyNumber(v.net4),
        costTotal: toMoneyNumber(v.cost4),
        grossProfit: toMoneyNumber(v.net4 - v.cost4),
        grossMarginPct: v.cost4 > 0n && v.net4 > 0n ? computeProfitMetrics4(v.net4, v.cost4).grossMarginPct : null,
        lineCount: v.count,
      }))
      .sort((a, b) => b.netSales - a.netSales)
      .slice(0, 25),
    byRuleSource: Array.from(srcMap.values())
      .map(v => ({ appliedSource: v.appliedSource, lineCount: v.count, totalDiscounts: toMoneyNumber(v.disc4), netSales: toMoneyNumber(v.net4) }))
      .sort((a, b) => b.netSales - a.netSales),
    approvalsSummary,
    adjustmentsSummary: {
      increasesCount,
      decreasesCount,
      netAdjustmentDelta: toMoneyNumber(netAdj4),
      manualCorrectionsCount,
    },
    belowMarginExceptions: belowMargin.slice(0, 50),
  };
}

