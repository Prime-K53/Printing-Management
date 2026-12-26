import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import {
  analyzePriceChangeImpact,
  archivePriceList,
  bulkAssignCustomerSegment,
  comparePriceLists,
  decidePricingApproval,
  detectPricingRuleConflicts,
  duplicatePriceList,
  executeBulkPriceUpdate,
  exportPriceListCsv,
  getCustomerPricingProfile,
  getPricingAnalyticsReport,
  importPriceListRows,
  listPricingAuditLogs,
  previewBulkPriceUpdate,
  recordPricingAudit,
  requestPricingRuleApproval,
  simulatePricing,
  validatePriceImportRows,
} from '../services/advancedPricingService.ts';
import {
  computeProfitMetrics4,
  computeRulePrice4,
  inferRuleClass,
  isPriceAdjustmentMode,
  listCustomerSegments,
  listPriceLists,
  resolveItemPrice,
  upsertCustomerSegment,
  upsertPriceList,
  VALID_PRICE_MODES,
} from '../services/pricingEngineService.ts';
import { readMasterSettingsBundle } from '../services/settingsService.ts';
import { listApprovalRequests } from '../services/approvalService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const msg = (err as any)?.message || 'Pricing operation failed';
  if (pgCode === '23505') return res.status(409).json({ error: 'Duplicate code or record already exists', code: pgCode });
  if (pgCode === '23503' || pgCode === '23514' || pgCode === '22P02') {
    return res.status(400).json({ error: msg, code: pgCode });
  }
  console.error('[Pricing Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function parseId(raw: unknown, label = 'id'): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AccountingError(400, `Invalid ${label}`, 'INVALID_ID');
  }
  return n;
}

const VALID_RULE_TYPES = new Set([
  'contract_specific',
  'customer_specific',
  'customer_promotional',
  'customer_tier',
  'volume_discount',
  'product_pricing',
  'service_pricing',
  'promotional',
]);

function inferRuleStatus(isActive: boolean, effectiveFrom: string | null, effectiveTo: string | null): string {
  if (!isActive) return 'suspended';
  const today = new Date().toISOString().slice(0, 10);
  if (effectiveTo && effectiveTo < today) return 'expired';
  if (effectiveFrom && effectiveFrom > today) return 'scheduled';
  return 'active';
}

export function createPricingRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use(['/pricing/segments', '/pricing/price-lists'], requireEntitlement('sales.catalogue'));
  router.use(
    [
      '/pricing/rules',
      '/pricing/conflicts',
      '/pricing/simulate',
      '/pricing/analytics',
      '/pricing/impact-analysis',
      '/pricing/bulk-update',
      '/pricing/approvals',
      '/pricing/audit',
      '/pricing/customers',
      '/pricing/resolve-explained',
    ],
    requireEntitlement('pricing.advanced')
  );

  // ---- Segments (unlimited, CRUD, bulk assignment) ----
  router.get('/pricing/segments', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const includeInactive = req.query.includeInactive === 'true' || req.query.includeInactive === '1';
      const segments = await db.withCompanyDb(req.auth!.companyId, tx =>
        listCustomerSegments(tx, req.auth!.companyId, { includeInactive })
      );
      return res.json({ segments });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/segments', requirePermission('pricing:segments:manage'), async (req: Request, res: Response) => {
    try {
      const segment = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const s = await upsertCustomerSegment(tx, req.auth!.companyId, toActor(req), null, req.body || {});
        await recordPricingAudit(tx, req.auth!.companyId, {
          eventType: 'SEGMENT_CREATED',
          entityType: 'customer_segment',
          entityId: s.id,
          initiatedBy: req.auth!.userId,
          initiatedByName: req.auth!.username,
          reason: `Created segment "${s.name}" (${s.code})`,
        });
        return s;
      });
      return res.status(201).json({ segment });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/pricing/segments/:id', requirePermission('pricing:segments:manage'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'segment id');
      const segment = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const s = await upsertCustomerSegment(tx, req.auth!.companyId, toActor(req), id, req.body || {});
        await recordPricingAudit(tx, req.auth!.companyId, {
          eventType: 'SEGMENT_UPDATED',
          entityType: 'customer_segment',
          entityId: s.id,
          initiatedBy: req.auth!.userId,
          initiatedByName: req.auth!.username,
          reason: req.body?.reason || `Updated segment "${s.name}"`,
        });
        return s;
      });
      return res.json({ segment });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/segments/bulk-assign', requirePermission('pricing:segments:manage'), async (req: Request, res: Response) => {
    try {
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        bulkAssignCustomerSegment(tx, req.auth!.companyId, toActor(req), {
          customerIds: Array.isArray(req.body?.customerIds) ? req.body.customerIds.map(Number) : [],
          segmentId: parseId(req.body?.segmentId, 'segmentId'),
          priceListId: req.body?.priceListId !== undefined ? (req.body.priceListId ? Number(req.body.priceListId) : null) : undefined,
          reason: req.body?.reason,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Price Lists (unlimited, CRUD, duplicate, archive, compare, import/export) ----
  router.get('/pricing/price-lists', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const includeInactive = req.query.includeInactive === 'true' || req.query.includeInactive === '1';
      const includeArchived = req.query.includeArchived === 'true' || req.query.includeArchived === '1';
      const priceLists = await db.withCompanyDb(req.auth!.companyId, tx =>
        listPriceLists(tx, req.auth!.companyId, { includeInactive, includeArchived })
      );
      return res.json({ priceLists });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/price-lists', requirePermission('pricing:price_lists:manage'), async (req: Request, res: Response) => {
    try {
      const priceList = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const pl = await upsertPriceList(tx, req.auth!.companyId, toActor(req), null, req.body || {});
        await recordPricingAudit(tx, req.auth!.companyId, {
          eventType: 'PRICE_LIST_CREATED',
          entityType: 'price_list',
          entityId: pl.id,
          priceListId: pl.id,
          initiatedBy: req.auth!.userId,
          initiatedByName: req.auth!.username,
          reason: req.body?.reason || `Created price list "${pl.name}" (${pl.code})`,
        });
        return pl;
      });
      return res.status(201).json({ priceList });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/pricing/price-lists/:id', requirePermission('pricing:price_lists:manage'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'price list id');
      const priceList = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const pl = await upsertPriceList(tx, req.auth!.companyId, toActor(req), id, req.body || {});
        await recordPricingAudit(tx, req.auth!.companyId, {
          eventType: 'PRICE_LIST_UPDATED',
          entityType: 'price_list',
          entityId: pl.id,
          priceListId: pl.id,
          initiatedBy: req.auth!.userId,
          initiatedByName: req.auth!.username,
          reason: req.body?.reason || `Updated price list "${pl.name}"`,
        });
        return pl;
      });
      return res.json({ priceList });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/price-lists/:id/duplicate', requirePermission('pricing:price_lists:manage'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'price list id');
      const priceList = await db.withCompanyDb(req.auth!.companyId, tx =>
        duplicatePriceList(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.status(201).json({ priceList });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/price-lists/:id/archive', requirePermission('pricing:price_lists:manage'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'price list id');
      const priceList = await db.withCompanyDb(req.auth!.companyId, tx =>
        archivePriceList(tx, req.auth!.companyId, toActor(req), id, req.body?.reason)
      );
      return res.json({ priceList });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/pricing/price-lists/compare', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const leftId = parseId(req.query.leftId, 'leftId');
      const rightId = parseId(req.query.rightId, 'rightId');
      const quantity = req.query.quantity ? Number(req.query.quantity) : 1;
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        comparePriceLists(tx, req.auth!.companyId, leftId, rightId, { quantity })
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/pricing/price-lists/:id/export', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'price list id');
      const csv = await db.withCompanyDb(req.auth!.companyId, tx =>
        exportPriceListCsv(tx, req.auth!.companyId, id)
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="price-list-${id}.csv"`);
      return res.send(csv);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/price-lists/:id/import/preview', requirePermission('pricing:bulk_update'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'price list id');
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        validatePriceImportRows(tx, req.auth!.companyId, id, rows)
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/price-lists/:id/import', requirePermission('pricing:bulk_update'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'price list id');
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        importPriceListRows(tx, req.auth!.companyId, toActor(req), id, rows, req.body?.reason)
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Rules (contract, negotiated, promo, volume tiers, price-list items) ----
  router.get('/pricing/rules', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const priceListId = req.query.priceListId ? Number(req.query.priceListId) : null;
      const customerId = req.query.customerId ? Number(req.query.customerId) : null;
      const onlyPromos = req.query.onlyPromos === 'true';
      const ruleClassFilter = req.query.ruleClass ? String(req.query.ruleClass).trim() : null;
      const data = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const clauses = ['pr.company_id = $1', `pr.status <> 'archived'`];
        const params: any[] = [req.auth!.companyId];
        if (priceListId) {
          params.push(priceListId);
          clauses.push(`pr.price_list_id = $${params.length}`);
        }
        if (customerId) {
          params.push(customerId);
          clauses.push(`pr.customer_id = $${params.length}`);
        }
        if (onlyPromos) {
          clauses.push(`(pr.is_promotional = TRUE OR pr.rule_type IN ('promotional', 'customer_promotional'))`);
        }
        if (ruleClassFilter && ['base_rate', 'discount', 'price_adjustment'].includes(ruleClassFilter)) {
          params.push(ruleClassFilter);
          clauses.push(`pr.rule_class = $${params.length}`);
        }
        const rows = await tx.query<any>(
          `SELECT pr.*, c.company_name AS customer_name, i.name AS item_name, i.sku AS item_sku,
                  i.sales_price::text AS item_sales_price, COALESCE(i.avg_cost, i.unit_cost, 0)::text AS item_cost,
                  pl.name AS price_list_name
             FROM pricing_rules pr
             LEFT JOIN customers c ON c.company_id = pr.company_id AND c.id = pr.customer_id
             LEFT JOIN inventory_items i ON i.company_id = pr.company_id AND i.id = pr.item_id
             LEFT JOIN price_lists pl ON pl.company_id = pr.company_id AND pl.id = pr.price_list_id
            WHERE ${clauses.join(' AND ')}
            ORDER BY pr.priority ASC, pr.id DESC`,
          params
        );
        const conflicts = await detectPricingRuleConflicts(tx, req.auth!.companyId);
        return {
          rules: rows.rows.map(r => ({
            id: Number(r.id),
            name: r.name,
            ruleType: r.rule_type,
            customerId: r.customer_id != null ? Number(r.customer_id) : null,
            customerName: r.customer_name || null,
            customerTier: r.customer_tier || null,
            priceListId: r.price_list_id != null ? Number(r.price_list_id) : null,
            priceListName: r.price_list_name || null,
            itemId: r.item_id != null ? Number(r.item_id) : null,
            itemName: r.item_name || null,
            itemSku: r.item_sku || null,
            itemSalesPrice: r.item_sales_price != null ? Number(r.item_sales_price) : null,
            itemCost: r.item_cost != null ? Number(r.item_cost) : null,
            itemType: r.item_type || null,
            categoryName: r.category_name || null,
            branchId: r.branch_id != null ? Number(r.branch_id) : null,
            warehouseId: r.warehouse_id != null ? Number(r.warehouse_id) : null,
            contractId: r.contract_id != null ? Number(r.contract_id) : null,
            contractRef: r.contract_ref || null,
            minQty: Number(r.min_qty ?? 1),
            maxQty: r.max_qty != null ? Number(r.max_qty) : null,
            priceMode: r.price_mode,
            ruleClass: r.rule_class || inferRuleClass(r.price_mode, r.rule_type),
            ruleValue: Number(r.rule_value ?? 0),
            minSellingPrice: r.min_selling_price != null ? Number(r.min_selling_price) : null,
            priority: Number(r.priority ?? 100),
            isPromotional: Boolean(r.is_promotional),
            stackingMode: r.stacking_mode || 'exclusive',
            status: r.status || inferRuleStatus(Boolean(r.is_active), r.effective_from, r.effective_to),
            approvalStatus: r.approval_status || 'approved',
            description: r.description || null,
            reason: r.reason || null,
            effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
            effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
            isActive: Boolean(r.is_active),
          })),
          conflicts,
        };
      });
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/rules', async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const ruleType = String(b.ruleType || 'customer_tier');
      if (!VALID_RULE_TYPES.has(ruleType)) {
        return res.status(400).json({ error: `Invalid rule type: ${ruleType}` });
      }
      // Enforce granular permission based on rule type
      const isPromo = Boolean(b.isPromotional) || ruleType === 'promotional' || ruleType === 'customer_promotional';
      const isCustomerRate = ruleType === 'customer_specific' || ruleType === 'contract_specific' || ruleType === 'customer_promotional';
      const requiredPerm = isPromo
        ? 'pricing:promotions:manage'
        : isCustomerRate
        ? 'pricing:negotiated_rates:manage'
        : 'pricing:price_lists:manage';
      return requirePermission(requiredPerm)(req, res, async () => {
        try {
          const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
            const name = String(b.name || '').trim();
            if (!name) throw new AccountingError(400, 'Rule name is required');
            const minQty = Math.max(0.0001, Number(b.minQty ?? 1) || 1);
            const maxQty = b.maxQty !== undefined && b.maxQty !== '' && b.maxQty !== null ? Number(b.maxQty) : null;
            if (maxQty !== null && maxQty < minQty) {
              throw new AccountingError(400, 'maxQty cannot be less than minQty', 'INVALID_QTY_RANGE');
            }
            const effFrom = b.effectiveFrom ? String(b.effectiveFrom).slice(0, 10) : null;
            const effTo = b.effectiveTo ? String(b.effectiveTo).slice(0, 10) : null;
            if (effFrom && effTo && effTo < effFrom) {
              throw new AccountingError(400, 'effectiveTo cannot precede effectiveFrom', 'INVALID_DATE_RANGE');
            }
            const priceMode = VALID_PRICE_MODES.has(String(b.priceMode || ''))
              ? String(b.priceMode)
              : 'percent_discount';
            const ruleClass = inferRuleClass(priceMode, ruleType, b.ruleClass);
            const ruleValue = Number(b.ruleValue ?? 0);
            if (
              !Number.isFinite(ruleValue) ||
              ruleValue < 0 ||
              ((priceMode === 'percent_discount' || priceMode === 'percent_decrease') && ruleValue > 100)
            ) {
              throw new AccountingError(400, 'Invalid rule value', 'INVALID_RULE_VALUE');
            }

            // Financial control & approval threshold evaluation
            const { settings } = await readMasterSettingsBundle(tx, req.auth!.companyId);
            const policy = settings.pricingRules;
            let cost4 = 0n;
            let base4 = 0n;
            let evalPrice4 = 0n;
            let needsApproval = false;
            const approvalReasons: string[] = [];

            if (b.itemId) {
              const iRes = await tx.query<any>(
                `SELECT sales_price::text, COALESCE(avg_cost, unit_cost, 0)::text AS cost FROM inventory_items WHERE company_id = $1 AND id = $2`,
                [req.auth!.companyId, Number(b.itemId)]
              );
              if (iRes.rows.length > 0) {
                base4 = parseDecimal4(iRes.rows[0].sales_price ?? 0);
                cost4 = parseDecimal4(iRes.rows[0].cost ?? 0);
                evalPrice4 = computeRulePrice4({ price_mode: priceMode, rule_value: ruleValue }, base4, cost4);
                const metrics = computeProfitMetrics4(evalPrice4, cost4);
                if (cost4 > 0n && evalPrice4 < cost4) {
                  if (policy.blockBelowCostSales && !policy.allowBelowCostWithApproval) {
                    throw new AccountingError(422, 'Rule price is below item cost and blocked by global pricing policy', 'BELOW_COST_BLOCKED');
                  }
                  needsApproval = true;
                  approvalReasons.push('Below-cost pricing exception');
                } else if (cost4 > 0n && metrics.grossMarginPct < policy.approvalThresholdBelowMarginPct) {
                  needsApproval = true;
                  approvalReasons.push(`Gross margin ${metrics.grossMarginPct.toFixed(1)}% below threshold (${policy.approvalThresholdBelowMarginPct}%)`);
                }
                if (base4 > 0n && evalPrice4 < base4 && policy.approvalThresholdPriceReductionPct > 0) {
                  const reductionPct = ((toMoneyNumber(base4) - toMoneyNumber(evalPrice4)) / toMoneyNumber(base4)) * 100;
                  if (reductionPct >= policy.approvalThresholdPriceReductionPct - 0.0001) {
                    needsApproval = true;
                    approvalReasons.push(
                      `Price reduction ${reductionPct.toFixed(1)}% meets/exceeds approval threshold (${policy.approvalThresholdPriceReductionPct}%)`
                    );
                  }
                }
              }
            }
            if (priceMode === 'percent_discount' && ruleValue >= policy.approvalThresholdDiscountPct && policy.approvalThresholdDiscountPct > 0) {
              needsApproval = true;
              approvalReasons.push(`Discount ${ruleValue}% meets/exceeds approval threshold (${policy.approvalThresholdDiscountPct}%)`);
            }
            if (priceMode === 'percent_decrease' && ruleValue >= policy.approvalThresholdPriceReductionPct && policy.approvalThresholdPriceReductionPct > 0) {
              needsApproval = true;
              approvalReasons.push(`Price adjustment decrease ${ruleValue}% meets/exceeds approval threshold (${policy.approvalThresholdPriceReductionPct}%)`);
            }

            const conflicts = await detectPricingRuleConflicts(tx, req.auth!.companyId, {
              ruleType,
              customerId: b.customerId ? Number(b.customerId) : null,
              priceListId: b.priceListId ? Number(b.priceListId) : null,
              customerTier: b.customerTier || null,
              itemId: b.itemId ? Number(b.itemId) : null,
              itemType: b.itemType || null,
              minQty,
              maxQty,
              effectiveFrom: effFrom,
              effectiveTo: effTo,
              isPromotional: isPromo,
            });
            const blockingConflict = conflicts.find(c => c.severity === 'error');
            if (blockingConflict && !b.allowOverlap) {
              throw new AccountingError(409, blockingConflict.message, 'PRICING_RULE_OVERLAP');
            }

            const initialActive = needsApproval ? false : b.isActive !== false;
            const initialStatus = needsApproval ? 'suspended' : inferRuleStatus(initialActive, effFrom, effTo);
            const approvalStatus = needsApproval ? 'pending_approval' : 'approved';

            const ins = await tx.query<any>(
              `INSERT INTO pricing_rules (
                 company_id, name, rule_type, customer_id, customer_tier, price_list_id,
                 item_id, item_type, category_name, branch_id, warehouse_id, contract_id, contract_ref,
                 min_qty, max_qty, price_mode, rule_class, rule_value, min_selling_price, priority,
                 is_promotional, stacking_mode, status, approval_status, description, reason,
                 effective_from, effective_to, is_active, created_by, updated_by
               ) VALUES (
                 $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$30
               )
               RETURNING *`,
              [
                req.auth!.companyId,
                name,
                ruleType,
                b.customerId ? Number(b.customerId) : null,
                b.customerTier ? String(b.customerTier).trim() : null,
                b.priceListId ? Number(b.priceListId) : null,
                b.itemId ? Number(b.itemId) : null,
                b.itemType ? String(b.itemType).trim() : null,
                b.categoryName ? String(b.categoryName).trim() : null,
                b.branchId ? Number(b.branchId) : null,
                b.warehouseId ? Number(b.warehouseId) : null,
                b.contractId ? Number(b.contractId) : null,
                b.contractRef ? String(b.contractRef).trim() : null,
                minQty,
                maxQty,
                priceMode,
                ruleClass,
                formatDecimal4(parseDecimal4(ruleValue)),
                b.minSellingPrice !== undefined && b.minSellingPrice !== '' && b.minSellingPrice !== null
                  ? formatDecimal4(parseDecimal4(b.minSellingPrice))
                  : null,
                Math.trunc(Number(b.priority ?? 100)),
                isPromo,
                ['exclusive', 'stackable', 'best_price'].includes(b.stackingMode) ? b.stackingMode : 'exclusive',
                initialStatus,
                approvalStatus,
                b.description ? String(b.description).trim() : null,
                b.reason ? String(b.reason).trim() : null,
                effFrom,
                effTo,
                initialActive,
                req.auth!.userId,
              ]
            );
            const row = ins.rows[0];
            let approvalRequestId: number | null = null;
            if (needsApproval) {
              const reqRes = await requestPricingRuleApproval(tx, req.auth!.companyId, toActor(req), {
                ruleId: Number(row.id),
                reason: String(b.reason || approvalReasons.join('; ')),
                actionType: evalPrice4 < cost4 && cost4 > 0n ? 'pricing_exception' : 'pricing_rule_approval',
              });
              approvalRequestId = reqRes.approvalRequestId;
            }

            const metricsAfter = cost4 > 0n ? computeProfitMetrics4(evalPrice4, cost4) : null;
            await recordPricingAudit(tx, req.auth!.companyId, {
              eventType: 'PRICING_RULE_CREATED',
              entityType: 'pricing_rule',
              entityId: Number(row.id),
              ruleId: Number(row.id),
              customerId: b.customerId ? Number(b.customerId) : null,
              itemId: b.itemId ? Number(b.itemId) : null,
              priceListId: b.priceListId ? Number(b.priceListId) : null,
              previousPrice: base4 > 0n ? toMoneyNumber(base4) : null,
              newPrice: evalPrice4 > 0n ? toMoneyNumber(evalPrice4) : ruleValue,
              costAtEval: cost4 > 0n ? toMoneyNumber(cost4) : null,
              marginAfterPct: metricsAfter ? metricsAfter.grossMarginPct : null,
              initiatedBy: req.auth!.userId,
              initiatedByName: req.auth!.username,
              approvalRequestId,
              reason: b.reason || (needsApproval ? approvalReasons.join('; ') : `Created ${ruleType} rule "${name}"`),
              status: approvalStatus,
            });

            return {
              id: Number(row.id),
              approvalStatus,
              approvalRequestId,
              approvalReasons,
              conflicts,
            };
          });
          return res.status(201).json(result);
        } catch (err) {
          return handleError(res, err);
        }
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/pricing/rules/:id', async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'rule id');
      const b = req.body || {};
      // Resolve rule type first to enforce the matching granular permission
      const existingMeta = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const r = await tx.query<any>(
          `SELECT rule_type, is_promotional FROM pricing_rules WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [req.auth!.companyId, id]
        );
        return r.rows[0] ?? null;
      });
      if (!existingMeta) {
        return res.status(404).json({ error: 'Pricing rule not found' });
      }
      const isPromo =
        Boolean(existingMeta.is_promotional) ||
        existingMeta.rule_type === 'promotional' ||
        existingMeta.rule_type === 'customer_promotional';
      const isCustomerRate =
        existingMeta.rule_type === 'customer_specific' ||
        existingMeta.rule_type === 'contract_specific' ||
        existingMeta.rule_type === 'customer_promotional';
      const requiredPerm = isPromo
        ? 'pricing:promotions:manage'
        : isCustomerRate
        ? 'pricing:negotiated_rates:manage'
        : 'pricing:price_lists:manage';

      return requirePermission(requiredPerm)(req, res, async () => {
        try {
          const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
            const prevRes = await tx.query<any>(
              `SELECT * FROM pricing_rules WHERE company_id = $1 AND id = $2 LIMIT 1`,
              [req.auth!.companyId, id]
            );
            if (prevRes.rows.length === 0) throw new AccountingError(404, 'Pricing rule not found');
            const prev = prevRes.rows[0];

            const nextPriceMode =
              b.priceMode !== undefined && VALID_PRICE_MODES.has(String(b.priceMode))
                ? String(b.priceMode)
                : String(prev.price_mode);
            const nextRuleClass = inferRuleClass(nextPriceMode, prev.rule_type, b.ruleClass ?? prev.rule_class);
            const nextVal = b.ruleValue !== undefined ? Number(b.ruleValue) : Number(prev.rule_value ?? 0);
            if (
              !Number.isFinite(nextVal) ||
              nextVal < 0 ||
              ((nextPriceMode === 'percent_discount' || nextPriceMode === 'percent_decrease') && nextVal > 100)
            ) {
              throw new AccountingError(400, 'Invalid rule value', 'INVALID_RULE_VALUE');
            }
            const nextMinQty = b.minQty !== undefined ? Math.max(0.0001, Number(b.minQty)) : Number(prev.min_qty ?? 1);
            const nextMaxQty =
              b.maxQty !== undefined
                ? b.maxQty === '' || b.maxQty === null
                  ? null
                  : Number(b.maxQty)
                : prev.max_qty != null
                ? Number(prev.max_qty)
                : null;
            if (nextMaxQty !== null && nextMaxQty < nextMinQty) {
              throw new AccountingError(400, 'maxQty cannot be less than minQty', 'INVALID_QTY_RANGE');
            }
            const nextFrom =
              b.effectiveFrom !== undefined
                ? b.effectiveFrom
                  ? String(b.effectiveFrom).slice(0, 10)
                  : null
                : prev.effective_from
                ? String(prev.effective_from).slice(0, 10)
                : null;
            const nextTo =
              b.effectiveTo !== undefined
                ? b.effectiveTo
                  ? String(b.effectiveTo).slice(0, 10)
                  : null
                : prev.effective_to
                ? String(prev.effective_to).slice(0, 10)
                : null;
            if (nextFrom && nextTo && nextTo < nextFrom) {
              throw new AccountingError(400, 'effectiveTo cannot precede effectiveFrom', 'INVALID_DATE_RANGE');
            }

            const isArchiving = b.status === 'archived';
            const nextPriceListId =
              b.priceListId !== undefined ? (b.priceListId ? Number(b.priceListId) : null) : prev.price_list_id;
            const nextBranchId =
              b.branchId !== undefined ? (b.branchId ? Number(b.branchId) : null) : prev.branch_id;
            const nextWarehouseId =
              b.warehouseId !== undefined ? (b.warehouseId ? Number(b.warehouseId) : null) : prev.warehouse_id;
            const nextCategoryName =
              b.categoryName !== undefined
                ? b.categoryName
                  ? String(b.categoryName).trim()
                  : null
                : prev.category_name;
            const nextStackingMode =
              b.stackingMode !== undefined && ['exclusive', 'stackable', 'best_price'].includes(b.stackingMode)
                ? b.stackingMode
                : prev.stacking_mode || 'exclusive';
            const nextMinSelling =
              b.minSellingPrice !== undefined
                ? b.minSellingPrice === '' || b.minSellingPrice === null
                  ? null
                  : formatDecimal4(parseDecimal4(b.minSellingPrice))
                : prev.min_selling_price;
            const nextDescription =
              b.description !== undefined
                ? b.description
                  ? String(b.description).trim()
                  : null
                : prev.description;

            // Validate financial controls & approval thresholds when updating a non-archived rule
            let needsApproval = false;
            const approvalReasons: string[] = [];
            let cost4 = 0n;
            let evalPrice4 = 0n;
            let base4 = 0n;

            if (!isArchiving) {
              const { settings } = await readMasterSettingsBundle(tx, req.auth!.companyId);
              const policy = settings.pricingRules;
              const valueOrModeChanged =
                nextVal !== Number(prev.rule_value ?? 0) || nextPriceMode !== String(prev.price_mode);

              if (prev.item_id) {
                const iRes = await tx.query<any>(
                  `SELECT sales_price::text, COALESCE(avg_cost, unit_cost, 0)::text AS cost
                     FROM inventory_items WHERE company_id = $1 AND id = $2`,
                  [req.auth!.companyId, Number(prev.item_id)]
                );
                if (iRes.rows.length > 0) {
                  base4 = parseDecimal4(iRes.rows[0].sales_price ?? 0);
                  cost4 = parseDecimal4(iRes.rows[0].cost ?? 0);
                  evalPrice4 = computeRulePrice4({ price_mode: nextPriceMode, rule_value: nextVal }, base4, cost4);
                  const metrics = computeProfitMetrics4(evalPrice4, cost4);
                  if (cost4 > 0n && evalPrice4 < cost4) {
                    if (policy.blockBelowCostSales && !policy.allowBelowCostWithApproval) {
                      throw new AccountingError(
                        422,
                        'Updated rule price is below item cost and blocked by global pricing policy',
                        'BELOW_COST_BLOCKED'
                      );
                    }
                    if (valueOrModeChanged) {
                      needsApproval = true;
                      approvalReasons.push('Below-cost pricing exception');
                    }
                  } else if (
                    valueOrModeChanged &&
                    cost4 > 0n &&
                    metrics.grossMarginPct < policy.approvalThresholdBelowMarginPct
                  ) {
                    needsApproval = true;
                    approvalReasons.push(
                      `Gross margin ${metrics.grossMarginPct.toFixed(1)}% below threshold (${policy.approvalThresholdBelowMarginPct}%)`
                    );
                  }
                  if (valueOrModeChanged && base4 > 0n && evalPrice4 < base4 && policy.approvalThresholdPriceReductionPct > 0) {
                    const reductionPct = ((toMoneyNumber(base4) - toMoneyNumber(evalPrice4)) / toMoneyNumber(base4)) * 100;
                    if (reductionPct >= policy.approvalThresholdPriceReductionPct - 0.0001) {
                      needsApproval = true;
                      approvalReasons.push(
                        `Price reduction ${reductionPct.toFixed(1)}% meets/exceeds approval threshold (${policy.approvalThresholdPriceReductionPct}%)`
                      );
                    }
                  }
                }
              }
              if (
                valueOrModeChanged &&
                nextPriceMode === 'percent_discount' &&
                nextVal >= policy.approvalThresholdDiscountPct &&
                policy.approvalThresholdDiscountPct > 0
              ) {
                needsApproval = true;
                approvalReasons.push(
                  `Discount ${nextVal}% meets/exceeds approval threshold (${policy.approvalThresholdDiscountPct}%)`
                );
              }
              if (
                valueOrModeChanged &&
                nextPriceMode === 'percent_decrease' &&
                nextVal >= policy.approvalThresholdPriceReductionPct &&
                policy.approvalThresholdPriceReductionPct > 0
              ) {
                needsApproval = true;
                approvalReasons.push(
                  `Price adjustment decrease ${nextVal}% meets/exceeds approval threshold (${policy.approvalThresholdPriceReductionPct}%)`
                );
              }

              // Conflict detection excluding self
              const conflicts = await detectPricingRuleConflicts(tx, req.auth!.companyId, {
                id,
                ruleType: prev.rule_type,
                customerId: prev.customer_id != null ? Number(prev.customer_id) : null,
                priceListId: nextPriceListId != null ? Number(nextPriceListId) : null,
                customerTier: prev.customer_tier || null,
                itemId: prev.item_id != null ? Number(prev.item_id) : null,
                itemType: prev.item_type || null,
                minQty: nextMinQty,
                maxQty: nextMaxQty,
                effectiveFrom: nextFrom,
                effectiveTo: nextTo,
                isPromotional: Boolean(prev.is_promotional),
              });
              const blockingConflict = conflicts.find(c => c.severity === 'error');
              if (blockingConflict && !b.allowOverlap) {
                throw new AccountingError(409, blockingConflict.message, 'PRICING_RULE_OVERLAP');
              }
            }

            const requestedActive = b.isActive !== undefined ? Boolean(b.isActive) : Boolean(prev.is_active);
            const nextActive = isArchiving || needsApproval ? false : requestedActive;
            const nextStatus = isArchiving
              ? 'archived'
              : needsApproval
              ? 'suspended'
              : inferRuleStatus(nextActive, nextFrom, nextTo);
            const nextApprovalStatus = needsApproval ? 'pending_approval' : String(prev.approval_status || 'approved');

            await tx.query(
              `UPDATE pricing_rules
                  SET name = $3, price_mode = $4, rule_class = $5, rule_value = $6::NUMERIC(19,4),
                      min_qty = $7, max_qty = $8, priority = $9,
                      price_list_id = $10, branch_id = $11, warehouse_id = $12,
                      category_name = $13, stacking_mode = $14,
                      min_selling_price = $15, description = $16,
                      effective_from = $17, effective_to = $18,
                      is_active = $19, status = $20, approval_status = $21,
                      reason = COALESCE($22, reason), updated_by = $23, updated_at = NOW()
                WHERE company_id = $1 AND id = $2`,
              [
                req.auth!.companyId,
                id,
                b.name !== undefined ? String(b.name).trim() || prev.name : prev.name,
                nextPriceMode,
                nextRuleClass,
                formatDecimal4(parseDecimal4(nextVal)),
                nextMinQty,
                nextMaxQty,
                b.priority !== undefined ? Math.trunc(Number(b.priority)) : Number(prev.priority ?? 100),
                nextPriceListId,
                nextBranchId,
                nextWarehouseId,
                nextCategoryName,
                nextStackingMode,
                nextMinSelling,
                nextDescription,
                nextFrom,
                nextTo,
                nextActive,
                nextStatus,
                nextApprovalStatus,
                b.reason ? String(b.reason).trim() : null,
                req.auth!.userId,
              ]
            );

            let approvalRequestId: number | null = null;
            if (needsApproval) {
              const reqRes = await requestPricingRuleApproval(tx, req.auth!.companyId, toActor(req), {
                ruleId: id,
                reason: String(b.reason || approvalReasons.join('; ')),
                actionType: evalPrice4 < cost4 && cost4 > 0n ? 'pricing_exception' : 'pricing_rule_approval',
              });
              approvalRequestId = reqRes.approvalRequestId;
            }

            await recordPricingAudit(tx, req.auth!.companyId, {
              eventType: isArchiving
                ? 'PRICING_RULE_ARCHIVED'
                : isPriceAdjustmentMode(nextPriceMode)
                ? 'PRICE_ADJUSTMENT_UPDATED'
                : 'PRICING_RULE_UPDATED',
              entityType: 'pricing_rule',
              entityId: id,
              ruleId: id,
              customerId: prev.customer_id != null ? Number(prev.customer_id) : null,
              itemId: prev.item_id != null ? Number(prev.item_id) : null,
              priceListId: nextPriceListId != null ? Number(nextPriceListId) : null,
              previousPrice: Number(prev.rule_value ?? 0),
              newPrice: nextVal,
              costAtEval: cost4 > 0n ? toMoneyNumber(cost4) : null,
              initiatedBy: req.auth!.userId,
              initiatedByName: req.auth!.username,
              approvalRequestId,
              reason: b.reason || (needsApproval ? approvalReasons.join('; ') : `Updated pricing rule "${prev.name}"`),
              status: nextApprovalStatus,
            });
            return {
              id,
              status: nextStatus,
              isActive: nextActive,
              approvalStatus: nextApprovalStatus,
              approvalRequestId,
              approvalReasons,
              ruleClass: nextRuleClass,
            };
          });
          return res.json(result);
        } catch (err) {
          return handleError(res, err);
        }
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Conflicts, Simulator, Impact Analysis ----
  router.get('/pricing/conflicts', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const conflicts = await db.withCompanyDb(req.auth!.companyId, tx =>
        detectPricingRuleConflicts(tx, req.auth!.companyId)
      );
      return res.json({ conflicts });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/simulate', requirePermission('pricing:simulate'), async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        simulatePricing(tx, req.auth!.companyId, {
          customerId: b.customerId ? Number(b.customerId) : null,
          branchId: b.branchId ? Number(b.branchId) : null,
          warehouseId: b.warehouseId ? Number(b.warehouseId) : null,
          segmentCode: b.segmentCode || null,
          itemId: parseId(b.itemId, 'itemId'),
          variantId: b.variantId ? Number(b.variantId) : null,
          quantity: Math.max(0.0001, Number(b.quantity ?? 1) || 1),
          asOfDate: b.asOfDate || null,
          proposedPriceListId: b.proposedPriceListId ? Number(b.proposedPriceListId) : null,
          proposedRule: b.proposedRule || null,
          proposedPromo: b.proposedPromo || null,
          proposedAdjustment: b.proposedAdjustment || null,
          proposedPolicy: b.proposedPolicy || null,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Pricing & Profitability Analytics ----
  router.get('/pricing/analytics', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const report = await db.withCompanyDb(req.auth!.companyId, tx =>
        getPricingAnalyticsReport(tx, req.auth!.companyId, {
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : null,
          dateTo: req.query.dateTo ? String(req.query.dateTo) : null,
          branchId: req.query.branchId ? Number(req.query.branchId) : null,
        })
      );
      return res.json({ analytics: report });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/impact-analysis', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        analyzePriceChangeImpact(tx, req.auth!.companyId, {
          priceListId: b.priceListId ? Number(b.priceListId) : null,
          segmentId: b.segmentId ? Number(b.segmentId) : null,
          itemId: b.itemId ? Number(b.itemId) : null,
          customerId: b.customerId ? Number(b.customerId) : null,
          asOfDate: b.asOfDate || null,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Bulk Price Updates ----
  router.post('/pricing/bulk-update/preview', requirePermission('pricing:bulk_update'), async (req: Request, res: Response) => {
    try {
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        previewBulkPriceUpdate(tx, req.auth!.companyId, req.body || {})
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/bulk-update/execute', requirePermission('pricing:bulk_update'), async (req: Request, res: Response) => {
    try {
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        executeBulkPriceUpdate(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Approvals Queue (maker-checker) ----
  router.get('/pricing/approvals', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const rows = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const all = await listApprovalRequests(
          tx,
          req.auth!.companyId,
          (req.query.status as any) || undefined
        );
        return all.filter(
          a =>
            a.action_type === 'pricing_exception' ||
            a.action_type === 'pricing_rule_approval' ||
            a.action_type === 'pricing_bulk_update'
        );
      });
      return res.json({ approvals: rows });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/pricing/approvals/:id/decide', requirePermission('pricing:approve'), async (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id, 'approval id');
      const decision = req.body?.decision === 'reject' ? 'reject' : 'approve';
      const note = String(req.body?.note || '').trim();
      const updated = await db.withCompanyDb(req.auth!.companyId, tx =>
        decidePricingApproval(tx, req.auth!.companyId, toActor(req), id, decision, note || (decision === 'approve' ? 'Approved' : ''))
      );
      return res.json({ approval: updated });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Immutable Audit History ----
  router.get('/pricing/audit', requirePermission('pricing:audit:read'), async (req: Request, res: Response) => {
    try {
      const logs = await db.withCompanyDb(req.auth!.companyId, tx =>
        listPricingAuditLogs(tx, req.auth!.companyId, {
          customerId: req.query.customerId ? Number(req.query.customerId) : null,
          priceListId: req.query.priceListId ? Number(req.query.priceListId) : null,
          itemId: req.query.itemId ? Number(req.query.itemId) : null,
          entityType: req.query.entityType ? String(req.query.entityType) : null,
          limit: req.query.limit ? Number(req.query.limit) : 50,
        })
      );
      return res.json({ logs });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ---- Customer Detail → Pricing Profile ----
  router.get('/pricing/customers/:customerId', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const customerId = parseId(req.params.customerId, 'customerId');
      const profile = await db.withCompanyDb(req.auth!.companyId, tx =>
        getCustomerPricingProfile(tx, req.auth!.companyId, customerId)
      );
      return res.json(profile);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Resolve price with full explanation (reused by UI & POS/Quotes)
  router.post('/pricing/resolve-explained', requirePermission('pricing:read'), async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        resolveItemPrice(tx, req.auth!.companyId, {
          customerId: b.customerId ? Number(b.customerId) : null,
          branchId: b.branchId ? Number(b.branchId) : null,
          warehouseId: b.warehouseId ? Number(b.warehouseId) : null,
          contractId: b.contractId ? Number(b.contractId) : null,
          segmentCode: b.segmentCode || null,
          priceListId: b.priceListId ? Number(b.priceListId) : null,
          itemId: parseId(b.itemId, 'itemId'),
          variantId: b.variantId ? Number(b.variantId) : null,
          quantity: b.quantity ?? 1,
          asOfDate: b.asOfDate || null,
        })
      );
      return res.json({ resolved: result });
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}
