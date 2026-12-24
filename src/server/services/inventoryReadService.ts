import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, getCompanyAccountingPrefs } from './accountingEngine.ts';
import { formatDecimal2, formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { calcGrossMarginMetrics, divRoundBigInt } from '../../shared/costingMath.ts';
import { deriveItemCategoryRole, getItemCapabilities, isStockManagedItem } from '../../shared/itemCapabilities.ts';
import {
  resolveAuthoritativeBom,
  resolveAuthoritativeItemCost,
} from './costingService.ts';
import { getItemFifoLotsAndLedger } from './fifoLotService.ts';

/**
 * Read models for inventory.
 *
 * Every function here is read-only: it issues SELECTs inside the caller's
 * `db.withCompanyDb` transaction and returns plain JSON-safe rows. Nothing in
 * this module writes, so it cannot desynchronise the perpetual stock ledger
 * from the general ledger.
 *
 * Monetary and quantity columns are cast to ::text and re-emitted through
 * formatDecimal4 so the browser receives exact fixed-point strings instead of
 * IEEE-754 rounded numbers. The schema has no floating-point columns and the
 * migration suite asserts that, so the UI must never reintroduce float math.
 */

const STOCKED_TYPES = ['raw_material', 'stationery'];
const VALUED_TYPES = ['raw_material', 'stationery', 'printed_product'];

function toId(value: unknown, label: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(400, `Invalid ${label}`, `INVALID_${label.toUpperCase()}`);
  }
  return id;
}

function paging(limit: unknown, offset: unknown): { limit: number; offset: number } {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const off = Math.max(Number(offset) || 0, 0);
  return { limit: lim, offset: off };
}

async function requireItem(
  tx: Transaction,
  companyId: number,
  itemId: number
): Promise<Record<string, any>> {
  const res = await tx.query(
    `SELECT id, company_id, sku, name, item_type,
            COALESCE(is_stock_managed, FALSE) AS is_stock_managed, description, image_url,
            COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
            unit_cost::text  AS unit_cost,
            avg_cost::text   AS avg_cost,
            sales_price::text AS sales_price,
            on_hand::text    AS on_hand,
            COALESCE(reserved_qty, 0)::text AS reserved_qty,
            reorder_point::text AS reorder_point,
            purchase_unit, usage_unit,
            conversion_factor::text AS conversion_factor,
            COALESCE(costing_method, 'fifo') AS costing_method,
            location, is_active, is_taxable,
            asset_account_id, cogs_account_id, income_account_id,
            paper_spec_id
       FROM inventory_items
      WHERE company_id = $1 AND id = $2`,
    [companyId, itemId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found in active company', 'ITEM_NOT_FOUND');
  }
  return res.rows[0] as Record<string, any>;
}

/**
 * Single item plus its variants, BOM components and current valuation.
 * `unitCost` is the standard/purchase cost; `avgCost` is the moving average
 * that the server uses as the valuation basis. Do not conflate them.
 */
export async function getInventoryItemDetail(
  tx: Transaction,
  companyId: number,
  itemId: number
) {
  const id = toId(itemId, 'inventory item id');
  const item = await requireItem(tx, companyId, id);
  const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const authCost = await resolveAuthoritativeItemCost(tx, companyId, id, roundingMode);

  const variants = await tx.query(
    `SELECT id, variant_name, sku,
            unit_cost::text  AS unit_cost,
            sales_price::text AS sales_price,
            on_hand::text    AS on_hand,
            COALESCE(reserved_qty, 0)::text AS reserved_qty,
            reorder_point::text AS reorder_point,
            is_active
       FROM item_variants
      WHERE company_id = $1 AND item_id = $2
      ORDER BY variant_name ASC, id ASC`,
    [companyId, id]
  );

  const bom = await getBom(tx, companyId, id);

  const onHand4 = parseDecimal4(item.on_hand);
  const valuation4 = parseDecimal4(authCost.stockValuation);

  const lastMovement = await tx.query(
    `SELECT movement_at, movement_type, quantity_delta::text AS quantity_delta,
            balance_qty::text AS balance_qty,
            balance_avg_cost::text AS balance_avg_cost,
            unit_cost::text AS unit_cost
       FROM inventory_movements
      WHERE company_id = $1 AND item_id = $2
      ORDER BY movement_at DESC, id DESC
      LIMIT 1`,
    [companyId, id]
  );

  const variantList = await Promise.all(
    variants.rows.map(async (v: any) => {
      if (!['printed_product', 'printing_service'].includes(String(item.item_type))) {
        return { ...v, bom: [], bomLines: [], bom_component_count: 0, bomComponentCount: 0 };
      }
      const vBom = await resolveAuthoritativeBom(tx, companyId, id, roundingMode, Number(v.id));
      const hasVariantBom = vBom.components.length > 0;
      const fallbackCost =
        item.item_type === 'printed_product' && bom.components.length > 0
          ? bom.computedUnitCost
          : v.unit_cost;
      const formattedBomLines = vBom.components.map(c => ({
        id: c.id,
        parent_variant_id: c.parentVariantId ?? Number(v.id),
        raw_material_item_id: c.rawMaterialItemId,
        rawMaterialId: c.rawMaterialItemId,
        quantity_per_unit: c.quantityPerUnit,
        quantityPerUnit: c.quantityPerUnit,
        notes: c.notes,
        raw_material_sku: c.rawMaterialSku,
        rawMaterialSku: c.rawMaterialSku,
        raw_material_name: c.rawMaterialName,
        rawMaterialName: c.rawMaterialName,
        raw_material_usage_unit: c.rawMaterialUsageUnit,
        usageUnit: c.rawMaterialUsageUnit,
        raw_material_purchase_unit: c.rawMaterialPurchaseUnit,
        raw_material_conversion_factor: c.rawMaterialConversionFactor,
        raw_material_purchase_unit_cost: c.rawMaterialPurchaseUnitCost,
        raw_material_avg_cost: c.rawMaterialAvgCost,
        raw_material_unit_cost: c.rawMaterialUsageUnitCost,
        raw_material_usage_unit_cost: c.rawMaterialUsageUnitCost,
        usageUnitCost: c.rawMaterialUsageUnitCost,
        raw_material_on_hand: c.rawMaterialOnHand,
        extended_unit_cost: c.extendedUnitCost,
        extendedUnitCost: c.extendedUnitCost,
      }));
      return {
        ...v,
        unit_cost: hasVariantBom ? vBom.totalBomCost : fallbackCost,
        bom_unit_cost: hasVariantBom ? vBom.totalBomCost : null,
        bom_component_count: vBom.components.length,
        bomComponentCount: vBom.components.length,
        bom: formattedBomLines,
        bomLines: formattedBomLines,
      };
    })
  );

  const variantsWithBomDetail = variantList.filter(v => Number(v.bom_component_count || 0) > 0);
  const useVariantFallback =
    String(item.item_type) === 'printed_product' &&
    bom.components.length === 0 &&
    variantsWithBomDetail.length > 0;

  let effectiveDetailBomCost = authCost.bomUnitCost ?? '0.0000';
  let effectiveDetailUnitCost = authCost.effectiveUnitCost;
  let effectiveDetailProfit = authCost.expectedUnitProfit;
  let effectiveDetailMarginPct = authCost.grossMarginPct;
  let effectiveDetailMarginDisplay = authCost.grossMarginDisplay;

  if (useVariantFallback) {
    const repVariant = variantsWithBomDetail.reduce((best, cur) =>
      parseDecimal4(cur.bom_unit_cost ?? cur.unit_cost) < parseDecimal4(best.bom_unit_cost ?? best.unit_cost)
        ? cur
        : best
    );
    const repCostStr = String(repVariant.bom_unit_cost ?? repVariant.unit_cost ?? '0.0000');
    const repPrice4 = parseDecimal4(repVariant.sales_price);
    const itemPrice4 = parseDecimal4(item.sales_price);
    const repEffectivePriceStr = formatDecimal4(repPrice4 > 0n ? repPrice4 : itemPrice4);
    const repMargin = calcGrossMarginMetrics({
      sellingPrice: repEffectivePriceStr,
      unitCost: repCostStr,
      mode: roundingMode,
    });
    effectiveDetailBomCost = repCostStr;
    effectiveDetailUnitCost = repCostStr;
    effectiveDetailProfit = formatDecimal4(repMargin.unitProfit4);
    effectiveDetailMarginPct = repMargin.grossMarginPct2;
    effectiveDetailMarginDisplay = repMargin.grossMarginDisplay;
  }

  return {
    item: {
      ...item,
      on_hand: formatDecimal4(onHand4),
      on_hand_purchase_equiv: authCost.onHandPurchaseEquivalent,
      purchase_unit_cost: authCost.purchaseUnitCost,
      avg_cost: formatDecimal4(parseDecimal4(authCost.avgCost)),
      usage_unit_cost: authCost.authoritativeUsageUnitCost,
      valuation: formatDecimal4(valuation4),
      is_stocked: isStockManagedItem(String(item.item_type), item.is_stock_managed),
      is_valued: isStockManagedItem(String(item.item_type), item.is_stock_managed) || VALUED_TYPES.includes(String(item.item_type)),
      bom_unit_cost: effectiveDetailBomCost,
      effective_unit_cost: effectiveDetailUnitCost,
      expected_unit_profit: effectiveDetailProfit,
      gross_margin_pct: effectiveDetailMarginPct,
      gross_margin_display: effectiveDetailMarginDisplay,
    },
    variants: variantList,
    bom: bom.components,
    lastMovement: lastMovement.rows[0] ?? null,
  };
}

/**
 * Raw stock movement history, newest first, paginated. This is the audit
 * stream written by sales, purchasing, production and adjustment services.
 */
export async function listInventoryMovements(
  tx: Transaction,
  companyId: number,
  itemId: number,
  params: { limit?: unknown; offset?: unknown; movementType?: string | null } = {}
) {
  const id = toId(itemId, 'inventory item id');
  const { limit, offset } = paging(params.limit, params.offset);
  const movementType = String(params.movementType || '').trim();

  const clauses = ['company_id = $1', 'item_id = $2'];
  const values: unknown[] = [companyId, id];
  if (movementType) {
    values.push(movementType);
    clauses.push(`movement_type = $${values.length}`);
  }

  const rows = await tx.query(
    `SELECT id, variant_id, movement_at, movement_type,
            quantity_delta::text AS quantity_delta,
            unit_cost::text     AS unit_cost,
            balance_qty::text   AS balance_qty,
            balance_avg_cost::text AS balance_avg_cost,
            source_type, source_id, reverses_movement_id
       FROM inventory_movements
      WHERE ${clauses.join(' AND ')}
      ORDER BY movement_at DESC, id DESC
      LIMIT ${limit} OFFSET ${offset}`,
    values
  );

  const countRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM inventory_movements WHERE ${clauses.join(' AND ')}`,
    values
  );

  return { movements: rows.rows, total: Number(countRes.rows[0].cnt), limit, offset };
}

/**
 * Running-balance ledger. The movements table already stores balance_qty and
 * balance_avg_cost per row, so the ledger is read oldest-first and exposes
 * those stored balances rather than recomputing them. Recomputing in the
 * browser would risk float drift and would disagree with the stored audit row.
 */
export async function getInventoryLedger(
  tx: Transaction,
  companyId: number,
  itemId: number
) {
  const id = toId(itemId, 'inventory item id');
  const item = await requireItem(tx, companyId, id);

  const rows = await tx.query(
    `SELECT id, movement_at, movement_type, variant_id,
            quantity_delta::text AS quantity_delta,
            unit_cost::text     AS unit_cost,
            balance_qty::text   AS balance_qty,
            balance_avg_cost::text AS balance_avg_cost,
            source_type, source_id
       FROM inventory_movements
      WHERE company_id = $1 AND item_id = $2
      ORDER BY movement_at ASC, id ASC`,
    [companyId, id]
  );

  let receipts = 0n;
  let issues = 0n;
  const ledger = (rows.rows as Array<Record<string, any>>).map(row => {
    const delta4 = parseDecimal4(row.quantity_delta);
    if (delta4 >= 0n) receipts += delta4;
    else issues += -delta4;
    return {
      ...row,
      direction: delta4 >= 0n ? 'in' : 'out',
    };
  });

  return {
    item: {
      id: item.id,
      sku: item.sku,
      name: item.name,
      item_type: item.item_type,
      on_hand: formatDecimal4(parseDecimal4(item.on_hand)),
      avg_cost: formatDecimal4(parseDecimal4(item.avg_cost)),
    },
    ledger: ledger.slice(-200),
    summary: {
      movementCount: ledger.length,
      totalReceipts: formatDecimal4(receipts),
      totalIssues: formatDecimal4(issues),
      netMovement: formatDecimal4(receipts - issues),
    },
  };
}

/** BOM components for an item (or specific variant), with authoritative usage-unit cost. */
export async function getBom(
  tx: Transaction,
  companyId: number,
  itemId: number,
  variantId: number | null = null
) {
  const id = toId(itemId, 'inventory item id');
  await requireItem(tx, companyId, id);
  const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const bom = await resolveAuthoritativeBom(tx, companyId, id, roundingMode, variantId);

  const components = bom.components.map(c => ({
    id: c.id,
    parent_variant_id: c.parentVariantId ?? null,
    raw_material_item_id: c.rawMaterialItemId,
    quantity_per_unit: c.quantityPerUnit,
    notes: c.notes,
    raw_material_sku: c.rawMaterialSku,
    raw_material_name: c.rawMaterialName,
    raw_material_usage_unit: c.rawMaterialUsageUnit,
    raw_material_purchase_unit: c.rawMaterialPurchaseUnit,
    raw_material_conversion_factor: c.rawMaterialConversionFactor,
    raw_material_purchase_unit_cost: c.rawMaterialPurchaseUnitCost,
    raw_material_avg_cost: c.rawMaterialAvgCost,
    raw_material_unit_cost: c.rawMaterialUsageUnitCost,
    raw_material_usage_unit_cost: c.rawMaterialUsageUnitCost,
    raw_material_on_hand: c.rawMaterialOnHand,
    extended_unit_cost: c.extendedUnitCost,
  }));

  return { components, computedUnitCost: bom.totalBomCost, variantId: variantId ?? null };
}

/**
 * Actual material consumption for an item, aggregated across printing jobs.
 * Uses issued/actual/waste/returned quantities so the caller can see both the
 * good output and the spoilage without a second query.
 */
export async function getMaterialConsumption(
  tx: Transaction,
  companyId: number,
  itemId: number
) {
  const id = toId(itemId, 'inventory item id');
  await requireItem(tx, companyId, id);

  const rows = await tx.query(
    `SELECT m.id,
            m.printing_job_id,
            j.job_number,
            j.status AS job_status,
            m.material_role,
            m.usage_unit,
            m.planned_usage_qty::text AS planned_usage_qty,
            m.issued_usage_qty::text  AS issued_usage_qty,
            m.actual_good_usage_qty::text AS actual_good_usage_qty,
            m.waste_usage_qty::text  AS waste_usage_qty,
            m.returned_usage_qty::text AS returned_usage_qty,
            m.reserved_usage_qty::text AS reserved_usage_qty,
            m.issued_avg_unit_cost::text AS issued_avg_unit_cost,
            m.planned_total_cost::text AS planned_total_cost,
            m.waste_reason
       FROM job_material_requirements m
       JOIN printing_jobs j
         ON j.company_id = m.company_id AND j.id = m.printing_job_id
      WHERE m.company_id = $1 AND m.raw_material_item_id = $2
      ORDER BY m.printing_job_id DESC, m.id DESC`,
    [companyId, id]
  );

  let issued = 0n;
  let good = 0n;
  let waste = 0n;
  let returned = 0n;
  let issuedValue4 = 0n;
  let wasteValue4 = 0n;

  for (const row of rows.rows as Array<Record<string, any>>) {
    issued += parseDecimal4(row.issued_usage_qty);
    good += parseDecimal4(row.actual_good_usage_qty);
    waste += parseDecimal4(row.waste_usage_qty);
    returned += parseDecimal4(row.returned_usage_qty);
    const unit4 = parseDecimal4(row.issued_avg_unit_cost);
    issuedValue4 += (parseDecimal4(row.issued_usage_qty) * unit4) / 10000n;
    wasteValue4 += (parseDecimal4(row.waste_usage_qty) * unit4) / 10000n;
  }

  return {
    jobs: rows.rows,
    summary: {
      jobCount: (rows.rows as unknown[]).length,
      totalIssued: formatDecimal4(issued),
      totalIssuedQty: formatDecimal4(issued),
      totalGood: formatDecimal4(good),
      totalGoodQty: formatDecimal4(good),
      totalWaste: formatDecimal4(waste),
      totalWasteQty: formatDecimal4(waste),
      totalReturned: formatDecimal4(returned),
      totalReturnedQty: formatDecimal4(returned),
      wasteValue: formatDecimal4(wasteValue4),
      issuedValue: formatDecimal4(issuedValue4),
      wastePct: issued > 0n ? `${((Number(waste) / Number(issued)) * 100).toFixed(2)}%` : '0.00%',
    },
  };
}

/**
 * Journal transactions that touched this item (source_type =
 * 'inventory_adjustment' and source_id = item id), plus damage and count
 * postings once those write paths are used.
 */
export async function getInventoryTransactions(
  tx: Transaction,
  companyId: number,
  itemId: number
) {
  const id = toId(itemId, 'inventory item id');
  await requireItem(tx, companyId, id);

  const rows = await tx.query(
    `SELECT t.id, t.entry_number, t.txn_date, t.description, t.reference,
            t.source_type, t.source_id, t.is_adjusting, t.created_at
       FROM journal_transactions t
      WHERE t.company_id = $1
        AND ( (t.source_type = 'inventory_adjustment' AND t.source_id = $2)
              OR t.id IN (
                   SELECT d.journal_txn_id FROM stock_damages d
                    WHERE d.company_id = $1 AND d.item_id = $2 AND d.journal_txn_id IS NOT NULL
                   UNION
                   SELECT c.journal_txn_id FROM stock_counts c
                    WHERE c.company_id = $1 AND c.journal_txn_id IS NOT NULL
                      AND EXISTS (SELECT 1 FROM stock_count_lines l
                                   WHERE l.company_id = c.company_id AND l.count_id = c.id
                                     AND l.item_id = $2)
              ) )
      ORDER BY t.txn_date DESC, t.id DESC`,
    [companyId, id]
  );

  const damages = await tx.query(
    `SELECT id, damage_date, quantity::text AS quantity,
            unit_cost::text AS unit_cost, value::text AS value,
            reason_code, reason, journal_txn_id
       FROM stock_damages
      WHERE company_id = $1 AND item_id = $2
      ORDER BY damage_date DESC, id DESC`,
    [companyId, id]
  );

  return { transactions: rows.rows, damages: damages.rows };
}

/** Every stocked item with its reorder position and shortfall. */
export async function getReorderLevels(tx: Transaction, companyId: number) {
  const rows = await tx.query(
    `SELECT i.id, i.sku, i.name, i.item_type, COALESCE(i.is_stock_managed, FALSE) AS is_stock_managed,
            i.purchase_unit, i.usage_unit,
            i.on_hand::text      AS on_hand,
            COALESCE(i.reserved_qty, 0)::text AS reserved_qty,
            i.reorder_point::text AS reorder_point,
            i.avg_cost::text      AS avg_cost,
            i.location,
            COALESCE((
              SELECT SUM(v.on_hand)
                FROM item_variants v
               WHERE v.company_id = i.company_id AND v.item_id = i.id AND v.is_active = TRUE
            ), 0)::text AS variant_on_hand
       FROM inventory_items i
      WHERE i.company_id = $1
        AND i.is_active = TRUE
        AND (i.item_type = ANY($2::text[]) OR i.is_stock_managed = TRUE)
      ORDER BY i.name ASC, i.id ASC`,
    [companyId, STOCKED_TYPES]
  );

  const items = (rows.rows as Array<Record<string, any>>).map(row => {
    const onHand4 = parseDecimal4(row.on_hand);
    const reserved4 = parseDecimal4(row.reserved_qty);
    const reorder4 = parseDecimal4(row.reorder_point);
    const available4 = onHand4 - reserved4;
    const shortfall4 = reorder4 > available4 ? reorder4 - available4 : 0n;
    return {
      ...row,
      available: formatDecimal4(available4),
      shortfall: formatDecimal4(shortfall4),
      needsReorder: shortfall4 > 0n,
      reorderStatus:
        onHand4 <= 0n
          ? 'out_of_stock'
          : shortfall4 > 0n
          ? 'below_reorder'
          : 'healthy',
    };
  });

  return {
    items,
    summary: {
      total: items.length,
      belowReorder: items.filter(i => i.needsReorder).length,
      outOfStock: items.filter(i => i.reorderStatus === 'out_of_stock').length,
    },
  };
}

/**
 * Item-level supplier history: which vendors billed this SKU, at what unit
 * cost, and when. Joins bill lines to bills and vendors.
 */
export async function getSupplierHistory(
  tx: Transaction,
  companyId: number,
  itemId: number
) {
  const id = toId(itemId, 'inventory item id');
  await requireItem(tx, companyId, id);

  const rows = await tx.query(
    `SELECT v.id   AS vendor_id,
            v.company_name AS vendor_name,
            b.id   AS bill_id,
            b.bill_number,
            b.bill_date,
            b.status AS bill_status,
            bl.quantity::text  AS quantity,
            bl.unit_cost::text AS unit_cost,
            bl.amount::text    AS line_amount
       FROM bill_lines bl
       JOIN bills b   ON b.company_id = bl.company_id AND b.id = bl.bill_id
       JOIN vendors v ON v.company_id = bl.company_id AND v.id = b.vendor_id
      WHERE bl.company_id = $1 AND bl.item_id = $2
      ORDER BY b.bill_date DESC, b.id DESC`,
    [companyId, id]
  );

  const byVendor = new Map<string, { vendorId: any; vendorName: any; orders: number; quantity: bigint; value: bigint; lastDate: any }>();
  for (const row of rows.rows as Array<Record<string, any>>) {
    const key = String(row.vendor_id);
    const qty4 = parseDecimal4(row.quantity);
    const value4 = parseDecimal4(row.line_amount);
    const existing = byVendor.get(key);
    if (existing) {
      existing.orders += 1;
      existing.quantity += qty4;
      existing.value += value4;
    } else {
      byVendor.set(key, {
        vendorId: row.vendor_id,
        vendorName: row.vendor_name,
        orders: 1,
        quantity: qty4,
        value: value4,
        lastDate: row.bill_date,
      });
    }
  }

  return {
    purchases: rows.rows,
    vendors: Array.from(byVendor.values())
      .sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1))
      .map(v => ({
        vendorId: v.vendorId,
        vendorName: v.vendorName,
        orders: v.orders,
        totalQuantity: formatDecimal4(v.quantity),
        totalValue: formatDecimal4(v.value),
        lastPurchaseDate: v.lastDate,
      })),
  };
}

export interface InventoryWorkspaceOptions {
  includeCosts?: boolean;
  canWrite?: boolean;
  canAdjust?: boolean;
  canTransfer?: boolean;
  canDamage?: boolean;
  canOverrideLot?: boolean;
  canApproveValuation?: boolean;
  canReadAudit?: boolean;
  canReadPurchasing?: boolean;
  canReadSales?: boolean;
  canReadProduction?: boolean;
}

/**
 * Unified Item Details Workspace payload adapting dynamically to all four
 * canonical classifications: raw_material, printed_product, stationery,
 * printing_service.
 *
 * Monetary values are computed via BigInt (4 decimal places) and redacted to
 * null when `includeCosts` is false (enforced server-side from role perms).
 */
export async function getInventoryItemWorkspace(
  tx: Transaction,
  companyId: number,
  itemId: number,
  opts: InventoryWorkspaceOptions = {}
) {
  const id = toId(itemId, 'inventory item id');
  const includeCosts = Boolean(opts.includeCosts);
  const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const canReadPurchasing = opts.canReadPurchasing !== false;
  const canReadSales = opts.canReadSales !== false;
  const canReadProduction = opts.canReadProduction !== false;

  const itemRes = await tx.query<any>(
    `SELECT i.id, i.company_id, i.sku, i.name, i.item_type,
            COALESCE(i.is_stock_managed, FALSE) AS is_stock_managed,
            COALESCE(i.costing_method, 'fifo') AS costing_method,
            i.description,
            i.image_url,
            i.unit_cost::text AS unit_cost,
            i.avg_cost::text AS avg_cost,
            i.sales_price::text AS sales_price,
            i.on_hand::text AS on_hand,
            COALESCE(i.reserved_qty, 0)::text AS reserved_qty,
            i.reorder_point::text AS reorder_point,
            i.purchase_unit, i.usage_unit,
            i.conversion_factor::text AS conversion_factor,
            i.location, i.is_active, i.is_taxable,
            i.asset_account_id, i.cogs_account_id, i.income_account_id,
            i.paper_spec_id,
            i.created_at::text AS created_at,
            i.updated_at::text AS updated_at,
            aa.code AS asset_account_code, aa.name AS asset_account_name,
            ca.code AS cogs_account_code, ca.name AS cogs_account_name,
            ia.code AS income_account_code, ia.name AS income_account_name,
            ps.spec_code AS paper_spec_code, ps.name AS paper_spec_name,
            ps.size_code AS paper_size_code, ps.gsm AS paper_gsm, ps.finish AS paper_finish,
            (SELECT al.actor_username
               FROM audit_log al
              WHERE al.company_id = i.company_id
                AND al.table_name = 'inventory_items'
                AND al.record_id = i.id
              ORDER BY al.occurred_at ASC, al.id ASC
              LIMIT 1) AS created_by_username
       FROM inventory_items i
       LEFT JOIN accounts aa ON aa.company_id = i.company_id AND aa.id = i.asset_account_id
       LEFT JOIN accounts ca ON ca.company_id = i.company_id AND ca.id = i.cogs_account_id
       LEFT JOIN accounts ia ON ia.company_id = i.company_id AND ia.id = i.income_account_id
       LEFT JOIN paper_specifications ps ON ps.company_id = i.company_id AND ps.id = i.paper_spec_id
      WHERE i.company_id = $1 AND i.id = $2`,
    [companyId, id]
  );

  if (itemRes.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found in active company', 'ITEM_NOT_FOUND');
  }
  const raw = itemRes.rows[0];
  const stockManaged = isStockManagedItem(raw.item_type, raw.is_stock_managed);
  const categoryRole = deriveItemCategoryRole(raw.item_type, raw.is_stock_managed);
  const capabilities = getItemCapabilities(raw.item_type);

  const variantsRes = await tx.query<any>(
    `SELECT id, variant_name, sku,
            unit_cost::text AS unit_cost,
            sales_price::text AS sales_price,
            on_hand::text AS on_hand,
            COALESCE(reserved_qty, 0)::text AS reserved_qty,
            reorder_point::text AS reorder_point,
            is_active
       FROM item_variants
      WHERE company_id = $1 AND item_id = $2
      ORDER BY variant_name ASC, id ASC`,
    [companyId, id]
  );

  const authCost = await resolveAuthoritativeItemCost(tx, companyId, id);

  const onHand4 = capabilities.tracksInventory ? parseDecimal4(authCost.onHand) : 0n;
  const reserved4 = capabilities.tracksInventory ? parseDecimal4(authCost.reservedQty) : 0n;
  const available4 = capabilities.tracksInventory ? onHand4 - reserved4 : 0n;
  const reorder4 = capabilities.tracksInventory ? parseDecimal4(raw.reorder_point) : 0n;
  const shortfall4 = capabilities.tracksInventory && reorder4 > available4 ? reorder4 - available4 : 0n;
  const unitCost4 = parseDecimal4(raw.unit_cost);
  const avgCost4 = parseDecimal4(authCost.avgCost);
  const salesPrice4 = capabilities.directSaleEligible ? parseDecimal4(raw.sales_price) : 0n;
  const conversionFactor4 = parseDecimal4(authCost.conversionFactor) || 10000n;
  const usageUnitCost4 = parseDecimal4(authCost.authoritativeUsageUnitCost);
  const purchaseUnitCost4 = parseDecimal4(authCost.purchaseUnitCost);
  const valuation4 = capabilities.tracksInventory ? parseDecimal4(authCost.stockValuation) : 0n;

  // Stocked items: per-location balances, ledger, movements, damages, transfers
  let stock: {
    onHand: string;
    onHandPurchaseEquivalent: string;
    reserved: string;
    available: string;
    reorderPoint: string;
    shortfall: string;
    reorderStatus: 'healthy' | 'below_reorder' | 'out_of_stock';
    valuation: string | null;
    locations: Array<{ location: string; variantId: number | null; qty: string; updatedAt: string | null }>;
    ledgerSummary: { movementCount: number; totalReceipts: string; totalIssues: string; netMovement: string };
    ledger: any[];
    damages: any[];
  } | null = null;

  let fifoLots: {
    lots: any[];
    allocations: any[];
    costAdjustments: any[];
    oldestOpenLot: any | null;
    latestLot: any | null;
    valuationTotal: string | null;
  } | null = null;

  if (capabilities.tracksInventory) {
    const [locRes, ledgerData, txnData, fifoRaw] = await Promise.all([
      tx.query<any>(
        `SELECT location, variant_id, qty::text AS qty, updated_at::text AS updated_at
           FROM stock_balances
          WHERE company_id = $1 AND item_id = $2
          ORDER BY location ASC, id ASC`,
        [companyId, id]
      ),
      getInventoryLedger(tx, companyId, id),
      getInventoryTransactions(tx, companyId, id),
      getItemFifoLotsAndLedger(tx, companyId, id),
    ]);

    const redactLot = (l: any) =>
      includeCosts
        ? l
        : {
            ...l,
            purchaseUnitPrice: null,
            discountAmount: null,
            freightAllocated: null,
            taxAllocated: null,
            otherLandedCost: null,
            landedTotalCost: null,
            landedUnitCostBase: null,
            remainingLedgerValue: null,
          };

    fifoLots = {
      lots: fifoRaw.lots.map(redactLot),
      allocations: fifoRaw.allocations.map(a => ({
        ...a,
        lotUnitCostBase: includeCosts ? a.lotUnitCostBase : null,
        extendedCost: includeCosts ? a.extendedCost : null,
      })),
      costAdjustments: fifoRaw.costAdjustments.map(ca => ({
        ...ca,
        totalAdjustmentAmount: includeCosts ? ca.totalAdjustmentAmount : null,
        remainingQtyPortion: includeCosts ? ca.remainingQtyPortion : null,
        consumedQtyPortion: includeCosts ? ca.consumedQtyPortion : null,
        prevUnitCostBase: includeCosts ? ca.prevUnitCostBase : null,
        newUnitCostBase: includeCosts ? ca.newUnitCostBase : null,
      })),
      oldestOpenLot: fifoRaw.oldestOpenLot ? redactLot(fifoRaw.oldestOpenLot) : null,
      latestLot: fifoRaw.latestLot ? redactLot(fifoRaw.latestLot) : null,
      valuationTotal: includeCosts ? fifoRaw.valuationTotal : null,
    };

    const reorderStatus: 'healthy' | 'below_reorder' | 'out_of_stock' =
      onHand4 <= 0n ? 'out_of_stock' : shortfall4 > 0n ? 'below_reorder' : 'healthy';

    stock = {
      onHand: formatDecimal4(onHand4),
      onHandPurchaseEquivalent: authCost.onHandPurchaseEquivalent,
      reserved: formatDecimal4(reserved4),
      available: formatDecimal4(available4),
      reorderPoint: formatDecimal4(reorder4),
      shortfall: formatDecimal4(shortfall4),
      reorderStatus,
      valuation: includeCosts ? formatDecimal4(valuation4) : null,
      locations: locRes.rows.map((l: any) => ({
        location: l.location || 'Main',
        variantId: l.variant_id != null ? Number(l.variant_id) : null,
        qty: formatDecimal4(parseDecimal4(l.qty)),
        updatedAt: l.updated_at || null,
      })),
      ledgerSummary: ledgerData.summary,
      ledger: ledgerData.ledger.slice().reverse().slice(0, 100).map((m: any) => ({
        ...m,
        unit_cost: includeCosts ? m.unit_cost : null,
        balance_avg_cost: includeCosts ? m.balance_avg_cost : null,
      })),
      damages: (txnData.damages || []).map((d: any) => ({
        ...d,
        unit_cost: includeCosts ? d.unit_cost : null,
        value: includeCosts ? d.value : null,
      })),
    };
  }

  // Forward BOM (for printed_product and optional for printing_service)
  let bom: { components: any[]; computedUnitCost: string | null } | null = null;
  let bomUnitCost4 = 0n;
  if (capabilities.bomEligible) {
    const bomData = await getBom(tx, companyId, id);
    bomUnitCost4 = parseDecimal4(bomData.computedUnitCost);
    bom = {
      computedUnitCost: includeCosts ? bomData.computedUnitCost : null,
      components: bomData.components.map((c: any) => ({
        ...c,
        raw_material_purchase_unit_cost: includeCosts ? c.raw_material_purchase_unit_cost : null,
        raw_material_avg_cost: includeCosts ? c.raw_material_avg_cost : null,
        raw_material_unit_cost: includeCosts ? c.raw_material_usage_unit_cost : null,
        raw_material_usage_unit_cost: includeCosts ? c.raw_material_usage_unit_cost : null,
        extended_unit_cost: includeCosts ? c.extended_unit_cost : null,
      })),
    };
  }

  // Reverse BOM ("where used") for raw_material
  let bomWhereUsed: Array<{
    parentItemId: number;
    parentVariantId: number | null;
    parentSku: string;
    parentName: string;
    variantName: string | null;
    variantSku: string | null;
    parentType: string;
    quantityPerUnit: string;
    notes: string | null;
    isActive: boolean;
  }> = [];
  if (capabilities.bomMode === 'where_used') {
    const wuRes = await tx.query<any>(
      `SELECT p.id AS parent_item_id, p.sku AS parent_sku, p.name AS parent_name,
              p.item_type AS parent_type, p.is_active,
              b.parent_variant_id, v.variant_name, v.sku AS variant_sku,
              b.quantity_per_unit::text AS quantity_per_unit, b.notes
         FROM item_bom_components b
         JOIN inventory_items p
           ON p.company_id = b.company_id AND p.id = b.parent_item_id
         LEFT JOIN item_variants v
           ON v.company_id = b.company_id AND v.id = b.parent_variant_id
        WHERE b.company_id = $1 AND b.raw_material_item_id = $2
        ORDER BY p.name ASC, v.variant_name ASC NULLS FIRST, b.id ASC`,
      [companyId, id]
    );
    bomWhereUsed = wuRes.rows.map((r: any) => ({
      parentItemId: Number(r.parent_item_id),
      parentVariantId: r.parent_variant_id != null ? Number(r.parent_variant_id) : null,
      parentSku: r.parent_sku,
      parentName: r.parent_name,
      variantName: r.variant_name || null,
      variantSku: r.variant_sku || null,
      parentType: r.parent_type,
      quantityPerUnit: formatDecimal4(parseDecimal4(r.quantity_per_unit)),
      notes: r.notes || null,
      isActive: Boolean(r.is_active),
    }));
  }

  // Material consumption, waste & variance for raw_material
  let consumption: { jobs: any[]; summary: any } | null = null;
  if (capabilities.itemType === 'raw_material' && canReadProduction) {
    const rawCons = await getMaterialConsumption(tx, companyId, id);
    let planned4 = 0n;
    const jobsWithVariance = (rawCons.jobs as any[]).map((j: any) => {
      const planned = parseDecimal4(j.planned_usage_qty);
      const issued = parseDecimal4(j.issued_usage_qty);
      const returned = parseDecimal4(j.returned_usage_qty);
      planned4 += planned;
      const netUsed = issued - returned;
      const variance = netUsed - planned;
      return {
        ...j,
        variance_qty: formatDecimal4(variance),
        issued_avg_unit_cost: includeCosts ? j.issued_avg_unit_cost : null,
        planned_total_cost: includeCosts ? j.planned_total_cost : null,
      };
    });
    const totalIssued4 = parseDecimal4(rawCons.summary.totalIssued);
    const totalReturned4 = parseDecimal4(rawCons.summary.totalReturned);
    const totalVariance4 = totalIssued4 - totalReturned4 - planned4;
    consumption = {
      jobs: jobsWithVariance,
      summary: {
        ...rawCons.summary,
        totalPlanned: formatDecimal4(planned4),
        totalVariance: formatDecimal4(totalVariance4),
        wasteValue: includeCosts ? rawCons.summary.wasteValue : null,
        issuedValue: includeCosts ? rawCons.summary.issuedValue : null,
      },
    };
  }

  // Procurement: suppliers, bills, POs, goods receipts (for raw_material & stationery)
  let purchasing: {
    vendors: any[];
    bills: any[];
    purchaseOrders: any[];
    goodsReceipts: any[];
  } | null = null;
  if (capabilities.procurementEligible && canReadPurchasing) {
    const [supData, poRes, grRes] = await Promise.all([
      getSupplierHistory(tx, companyId, id),
      tx.query<any>(
        `SELECT po.id AS po_id, po.po_number, po.po_date::text AS po_date,
                po.expected_date::text AS expected_date, po.status,
                v.id AS vendor_id, v.company_name AS vendor_name,
                pol.quantity::text AS quantity, pol.received_qty::text AS received_qty,
                pol.rate::text AS rate, pol.amount::text AS amount
           FROM purchase_order_lines pol
           JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
           JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
          WHERE pol.company_id = $1 AND pol.item_id = $2
          ORDER BY po.po_date DESC, po.id DESC
          LIMIT 50`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT gr.id AS receipt_id, gr.receipt_number, gr.receipt_date::text AS receipt_date,
                gr.status, gr.purchase_order_id,
                v.id AS vendor_id, v.company_name AS vendor_name,
                grl.quantity_received::text AS quantity_received,
                grl.unit_cost::text AS unit_cost
           FROM goods_receipt_lines grl
           JOIN goods_receipts gr ON gr.company_id = grl.company_id AND gr.id = grl.goods_receipt_id
           JOIN vendors v ON v.company_id = gr.company_id AND v.id = gr.vendor_id
          WHERE grl.company_id = $1 AND grl.item_id = $2
          ORDER BY gr.receipt_date DESC, gr.id DESC
          LIMIT 50`,
        [companyId, id]
      ),
    ]);

    purchasing = {
      vendors: supData.vendors.map((v: any) => ({
        ...v,
        totalValue: includeCosts ? v.totalValue : null,
      })),
      bills: supData.purchases.map((b: any) => ({
        ...b,
        unit_cost: includeCosts ? b.unit_cost : null,
        line_amount: includeCosts ? b.line_amount : null,
      })),
      purchaseOrders: poRes.rows.map((p: any) => ({
        poId: Number(p.po_id),
        poNumber: p.po_number,
        poDate: p.po_date,
        expectedDate: p.expected_date,
        status: p.status,
        vendorId: Number(p.vendor_id),
        vendorName: p.vendor_name,
        quantity: formatDecimal4(parseDecimal4(p.quantity)),
        receivedQty: formatDecimal4(parseDecimal4(p.received_qty)),
        rate: includeCosts ? formatDecimal4(parseDecimal4(p.rate)) : null,
        amount: includeCosts ? formatDecimal4(parseDecimal4(p.amount)) : null,
      })),
      goodsReceipts: grRes.rows.map((g: any) => ({
        receiptId: Number(g.receipt_id),
        receiptNumber: g.receipt_number,
        receiptDate: g.receipt_date,
        status: g.status,
        purchaseOrderId: Number(g.purchase_order_id),
        vendorId: Number(g.vendor_id),
        vendorName: g.vendor_name,
        quantityReceived: formatDecimal4(parseDecimal4(g.quantity_received)),
        unitCost: includeCosts ? formatDecimal4(parseDecimal4(g.unit_cost)) : null,
      })),
    };
  }

  // Work orders / production history (for printed_product & printing_service)
  let productionHistory: any[] = [];
  if (
    (capabilities.itemType === 'printed_product' || capabilities.itemType === 'printing_service') &&
    canReadProduction
  ) {
    const woRes = await tx.query<any>(
      `SELECT wo.id, wo.work_order_number, wo.status, wo.due_date::text AS due_date,
              wo.quantity_ordered::text AS quantity_ordered,
              wo.quantity_completed::text AS quantity_completed,
              wo.quantity_delivered::text AS quantity_delivered,
              wo.bom_snapshot_json, wo.spec_json, wo.notes,
              wo.sales_order_id, wo.printing_job_id,
              c.id AS customer_id, c.company_name AS customer_name,
              pj.job_number AS printing_job_number, pj.status AS printing_job_status,
              pj.paper_cost::text AS paper_cost, pj.toner_cost::text AS toner_cost
         FROM work_orders wo
         LEFT JOIN customers c ON c.company_id = wo.company_id AND c.id = wo.customer_id
         LEFT JOIN printing_jobs pj ON pj.company_id = wo.company_id AND pj.id = wo.printing_job_id
        WHERE wo.company_id = $1 AND wo.item_id = $2
        ORDER BY wo.id DESC
        LIMIT 50`,
      [companyId, id]
    );
    productionHistory = woRes.rows.map((w: any) => {
      const ordered = parseDecimal4(w.quantity_ordered);
      const delivered = parseDecimal4(w.quantity_delivered);
      const outstanding = ordered > delivered ? ordered - delivered : 0n;
      const bomSnap = Array.isArray(w.bom_snapshot_json)
        ? w.bom_snapshot_json
        : Array.isArray(w.bom_snapshot_json?.components)
          ? w.bom_snapshot_json.components
          : [];
      return {
        id: Number(w.id),
        workOrderNumber: w.work_order_number,
        status: w.status,
        dueDate: w.due_date,
        customerId: w.customer_id != null ? Number(w.customer_id) : null,
        customerName: w.customer_name || '—',
        salesOrderId: Number(w.sales_order_id),
        printingJobId: w.printing_job_id != null ? Number(w.printing_job_id) : null,
        printingJobNumber: w.printing_job_number || null,
        printingJobStatus: w.printing_job_status || null,
        quantityOrdered: formatDecimal4(ordered),
        quantityCompleted: formatDecimal4(parseDecimal4(w.quantity_completed)),
        quantityDelivered: formatDecimal4(delivered),
        quantityOutstanding: formatDecimal4(outstanding),
        bomSnapshotCount: bomSnap.length,
        paperCost: includeCosts && w.paper_cost != null ? formatDecimal4(parseDecimal4(w.paper_cost)) : null,
        tonerCost: includeCosts && w.toner_cost != null ? formatDecimal4(parseDecimal4(w.toner_cost)) : null,
        notes: w.notes || null,
      };
    });
  }

  // Sales history, quotes, pricing rules & exact BigInt profitability (for direct-sale types)
  let salesHistory: any[] = [];
  let quoteHistory: any[] = [];
  let pricingRules: any[] = [];
  let realizedRevenue4 = 0n;
  let realizedCost4 = 0n;
  let realizedUnits4 = 0n;

  if (capabilities.directSaleEligible && canReadSales) {
    const [invRes, quoteRes, prRes] = await Promise.all([
      tx.query<any>(
        `SELECT i.id AS invoice_id, i.invoice_number, i.invoice_date::text AS invoice_date,
                i.status, i.is_sales_receipt, i.currency_code,
                c.id AS customer_id, c.company_name AS customer_name,
                il.quantity::text AS quantity, il.rate::text AS rate, il.amount::text AS amount,
                il.unit_cost::text AS unit_cost, il.total_cost::text AS total_cost
           FROM invoice_lines il
           JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
           JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
          WHERE il.company_id = $1 AND il.item_id = $2
          ORDER BY i.invoice_date DESC, i.id DESC
          LIMIT 50`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT q.id AS quote_id, q.quote_number, q.title, q.status,
                q.valid_until::text AS valid_until, q.current_version,
                q.created_at::text AS created_at,
                c.id AS customer_id, c.company_name AS customer_name,
                qv.total::text AS quote_total, qv.lines AS lines_json
           FROM quotes q
           JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
           JOIN quote_versions qv
             ON qv.company_id = q.company_id AND qv.quote_id = q.id AND qv.version_no = q.current_version
          WHERE q.company_id = $1
          ORDER BY q.created_at DESC, q.id DESC
          LIMIT 100`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT pr.id, pr.name, pr.rule_type, pr.customer_id, pr.customer_tier,
                pr.min_qty::text AS min_qty, pr.price_mode, pr.rule_value::text AS rule_value,
                pr.min_selling_price::text AS min_selling_price, pr.priority,
                pr.effective_from::text AS effective_from, pr.effective_to::text AS effective_to,
                c.company_name AS customer_name
           FROM pricing_rules pr
           LEFT JOIN customers c ON c.company_id = pr.company_id AND c.id = pr.customer_id
          WHERE pr.company_id = $1
            AND pr.is_active = TRUE
            AND (pr.item_id = $2 OR (pr.item_id IS NULL AND pr.item_type = $3))
          ORDER BY pr.priority ASC, pr.id ASC`,
        [companyId, id, raw.item_type]
      ),
    ]);

    salesHistory = invRes.rows.map((s: any) => {
      const qty4 = parseDecimal4(s.quantity);
      const amt4 = parseDecimal4(s.amount);
      const cost4 = parseDecimal4(s.total_cost);
      if (s.status !== 'voided') {
        realizedUnits4 += qty4;
        realizedRevenue4 += amt4;
        realizedCost4 += cost4;
      }
      return {
        invoiceId: Number(s.invoice_id),
        invoiceNumber: s.invoice_number,
        invoiceDate: s.invoice_date,
        status: s.status,
        isSalesReceipt: Boolean(s.is_sales_receipt),
        currencyCode: s.currency_code,
        customerId: Number(s.customer_id),
        customerName: s.customer_name,
        quantity: formatDecimal4(qty4),
        rate: formatDecimal4(parseDecimal4(s.rate)),
        amount: formatDecimal4(amt4),
        unitCost: includeCosts ? formatDecimal4(parseDecimal4(s.unit_cost)) : null,
        totalCost: includeCosts ? formatDecimal4(cost4) : null,
      };
    });

    for (const q of quoteRes.rows) {
      const lines = Array.isArray(q.lines_json) ? q.lines_json : [];
      const matching = lines.filter((l: any) => Number(l.itemId ?? l.item_id) === id);
      if (matching.length === 0) continue;
      let qQty4 = 0n;
      let qAmt4 = 0n;
      for (const ml of matching) {
        qQty4 += parseDecimal4(ml.quantity ?? 0);
        qAmt4 += parseDecimal4(ml.amount ?? 0);
      }
      quoteHistory.push({
        quoteId: Number(q.quote_id),
        quoteNumber: q.quote_number,
        title: q.title,
        status: q.status,
        validUntil: q.valid_until,
        versionNo: Number(q.current_version),
        createdAt: q.created_at,
        customerId: Number(q.customer_id),
        customerName: q.customer_name,
        quantity: formatDecimal4(qQty4),
        lineAmount: formatDecimal4(qAmt4),
        quoteTotal: formatDecimal4(parseDecimal4(q.quote_total)),
      });
    }

    pricingRules = prRes.rows.map((pr: any) => ({
      id: Number(pr.id),
      name: pr.name,
      ruleType: pr.rule_type,
      customerId: pr.customer_id != null ? Number(pr.customer_id) : null,
      customerName: pr.customer_name || null,
      customerTier: pr.customer_tier || null,
      minQty: formatDecimal4(parseDecimal4(pr.min_qty)),
      priceMode: pr.price_mode,
      ruleValue: formatDecimal4(parseDecimal4(pr.rule_value)),
      minSellingPrice: pr.min_selling_price != null ? formatDecimal4(parseDecimal4(pr.min_selling_price)) : null,
      effectiveFrom: pr.effective_from || null,
      effectiveTo: pr.effective_to || null,
    }));
  }

  const hasBaseBom = (bom?.components.length ?? 0) > 0;
  const resolvedVariantEntries = await Promise.all(
    variantsRes.rows.map(async (v: any) => {
      const vid = Number(v.id);
      let variantBom: Awaited<ReturnType<typeof resolveAuthoritativeBom>> | null = null;
      if (capabilities.bomEligible) {
        variantBom = await resolveAuthoritativeBom(tx, companyId, id, roundingMode, vid);
      }
      const hasVariantBom = (variantBom?.components.length ?? 0) > 0;
      const rawUnitCost4 = parseDecimal4(v.unit_cost);
      const effVarCostStr = hasVariantBom
        ? variantBom!.totalBomCost
        : capabilities.itemType === 'printed_product' && hasBaseBom
          ? formatDecimal4(bomUnitCost4)
          : formatDecimal4(rawUnitCost4);
      const effVarCost4 = parseDecimal4(effVarCostStr);
      const vSalesPriceRaw4 = parseDecimal4(v.sales_price);
      const vEffSalesPrice4 = vSalesPriceRaw4 > 0n ? vSalesPriceRaw4 : salesPrice4;
      const vMargin = capabilities.directSaleEligible
        ? calcGrossMarginMetrics({
            sellingPrice: formatDecimal4(vEffSalesPrice4),
            unitCost: effVarCostStr,
            mode: roundingMode,
          })
        : null;

      return {
        hasVariantBom,
        effVarCost4,
        vEffSalesPrice4,
        vMargin,
        variant: {
          id: vid,
          variantName: v.variant_name,
          sku: v.sku,
          unitCost: includeCosts ? effVarCostStr : null,
          bomUnitCost: includeCosts && hasVariantBom ? variantBom!.totalBomCost : null,
          bomComponentCount: variantBom?.components.length ?? 0,
          bomLines: (variantBom?.components ?? []).map(c => ({
            id: c.id,
            rawMaterialId: c.rawMaterialItemId,
            rawMaterialSku: c.rawMaterialSku,
            rawMaterialName: c.rawMaterialName,
            quantityPerUnit: c.quantityPerUnit,
            usageUnit: c.rawMaterialUsageUnit,
            usageUnitCost: includeCosts ? c.rawMaterialUsageUnitCost : null,
            extendedUnitCost: includeCosts ? c.extendedUnitCost : null,
            notes: c.notes || '',
          })),
          salesPrice: capabilities.directSaleEligible ? formatDecimal4(vSalesPriceRaw4) : null,
          effectiveSalesPrice: capabilities.directSaleEligible ? formatDecimal4(vEffSalesPrice4) : null,
          expectedUnitProfit: includeCosts && vMargin ? formatDecimal4(vMargin.unitProfit4) : null,
          expectedMarginPct: includeCosts && vMargin ? vMargin.grossMarginDisplay : null,
          onHand: capabilities.tracksInventory ? formatDecimal4(parseDecimal4(v.on_hand)) : null,
          reservedQty: capabilities.tracksInventory ? formatDecimal4(parseDecimal4(v.reserved_qty)) : null,
          reorderPoint: capabilities.tracksInventory ? formatDecimal4(parseDecimal4(v.reorder_point)) : null,
          isActive: Boolean(v.is_active),
        },
      };
    })
  );

  const variantsPayload = resolvedVariantEntries.map(e => e.variant);
  const variantsWithBomEntries = resolvedVariantEntries.filter(e => e.hasVariantBom);

  // Authoritative unit cost basis for margin/profitability.
  // When a printed_product defines variant-specific BOMs with zero base BOM rows,
  // derive representative economics from the lowest-cost variant BOM instead of 0.00 / 100.00%.
  let resolvedBomUnitCost4 = bomUnitCost4;
  let effectiveUnitCost4 = parseDecimal4(authCost.effectiveUnitCost);
  let expectedUnitProfit4 = parseDecimal4(authCost.expectedUnitProfit ?? '0');
  let expectedMarginPct = authCost.grossMarginDisplay;

  if (capabilities.itemType === 'printed_product' && !hasBaseBom && variantsWithBomEntries.length > 0) {
    const rep = variantsWithBomEntries.reduce((best, cur) =>
      cur.effVarCost4 < best.effVarCost4 ? cur : best
    );
    resolvedBomUnitCost4 = rep.effVarCost4;
    effectiveUnitCost4 = rep.effVarCost4;
    if (rep.vMargin) {
      expectedUnitProfit4 = rep.vMargin.unitProfit4;
      expectedMarginPct = rep.vMargin.grossMarginDisplay;
    }
  }

  let variantSummary: {
    editionCount: number;
    variantBomCount: number;
    hasBaseBom: boolean;
    minSalesPrice: string;
    maxSalesPrice: string;
    minUnitCost: string | null;
    maxUnitCost: string | null;
    minUnitProfit: string | null;
    maxUnitProfit: string | null;
    minMarginPct: string | null;
    maxMarginPct: string | null;
  } | null = null;

  if (capabilities.directSaleEligible && resolvedVariantEntries.length > 0) {
    const summaryPool =
      capabilities.itemType === 'printed_product' && !hasBaseBom && variantsWithBomEntries.length > 0
        ? variantsWithBomEntries
        : resolvedVariantEntries;

    let minPrice4 = summaryPool[0].vEffSalesPrice4;
    let maxPrice4 = summaryPool[0].vEffSalesPrice4;
    let minCost4 = summaryPool[0].effVarCost4;
    let maxCost4 = summaryPool[0].effVarCost4;
    let minProfit4 = summaryPool[0].vMargin?.unitProfit4 ?? 0n;
    let maxProfit4 = summaryPool[0].vMargin?.unitProfit4 ?? 0n;
    let minPctScaled4: bigint | null = null;
    let maxPctScaled4: bigint | null = null;

    for (const entry of summaryPool) {
      if (entry.vEffSalesPrice4 < minPrice4) minPrice4 = entry.vEffSalesPrice4;
      if (entry.vEffSalesPrice4 > maxPrice4) maxPrice4 = entry.vEffSalesPrice4;
      if (entry.effVarCost4 < minCost4) minCost4 = entry.effVarCost4;
      if (entry.effVarCost4 > maxCost4) maxCost4 = entry.effVarCost4;
      const prof4 = entry.vMargin?.unitProfit4 ?? 0n;
      if (prof4 < minProfit4) minProfit4 = prof4;
      if (prof4 > maxProfit4) maxProfit4 = prof4;
      if (entry.vEffSalesPrice4 > 0n) {
        const pctScaled4 = divRoundBigInt(prof4 * 100_0000n, entry.vEffSalesPrice4, roundingMode);
        if (minPctScaled4 === null || pctScaled4 < minPctScaled4) minPctScaled4 = pctScaled4;
        if (maxPctScaled4 === null || pctScaled4 > maxPctScaled4) maxPctScaled4 = pctScaled4;
      }
    }

    variantSummary = {
      editionCount: resolvedVariantEntries.length,
      variantBomCount: variantsWithBomEntries.length,
      hasBaseBom,
      minSalesPrice: formatDecimal4(minPrice4),
      maxSalesPrice: formatDecimal4(maxPrice4),
      minUnitCost: includeCosts ? formatDecimal4(minCost4) : null,
      maxUnitCost: includeCosts ? formatDecimal4(maxCost4) : null,
      minUnitProfit: includeCosts ? formatDecimal4(minProfit4) : null,
      maxUnitProfit: includeCosts ? formatDecimal4(maxProfit4) : null,
      minMarginPct: includeCosts && minPctScaled4 !== null ? `${formatDecimal2(minPctScaled4, roundingMode)}%` : null,
      maxMarginPct: includeCosts && maxPctScaled4 !== null ? `${formatDecimal2(maxPctScaled4, roundingMode)}%` : null,
    };
  }

  const realizedProfit4 = realizedRevenue4 - realizedCost4;
  const realizedMarginPct =
    realizedRevenue4 > 0n
      ? `${((Number(realizedProfit4) / Number(realizedRevenue4)) * 100).toFixed(2)}%`
      : null;

  return {
    item: {
      id: Number(raw.id),
      sku: raw.sku,
      name: raw.name,
      itemType: capabilities.itemType,
      isStockManaged: stockManaged,
      categoryRole,
      costingMethod: authCost.costingMethod,
      description: raw.description || '',
      imageUrl: raw.image_url || null,
      purchaseUnit: raw.purchase_unit || 'Unit',
      usageUnit: raw.usage_unit || 'Unit',
      conversionFactor: formatDecimal4(conversionFactor4),
      location: raw.location || 'Main',
      isActive: Boolean(raw.is_active),
      isTaxable: Boolean(raw.is_taxable),
      salesPrice: capabilities.directSaleEligible ? formatDecimal4(salesPrice4) : null,
      purchaseUnitCost: includeCosts ? formatDecimal4(purchaseUnitCost4) : null,
      avgPurchaseUnitCost: includeCosts ? formatDecimal4(parseDecimal4(authCost.avgPurchaseUnitCost)) : null,
      unitCost: includeCosts ? formatDecimal4(unitCost4) : null,
      avgCost: includeCosts ? formatDecimal4(avgCost4) : null,
      usageUnitCost: includeCosts ? formatDecimal4(usageUnitCost4) : null,
      effectiveUnitCost: includeCosts ? formatDecimal4(effectiveUnitCost4) : null,
      bomUnitCost: includeCosts && capabilities.bomEligible ? formatDecimal4(resolvedBomUnitCost4) : null,
      onHand: capabilities.tracksInventory ? formatDecimal4(onHand4) : null,
      onHandPurchaseEquivalent: capabilities.tracksInventory ? authCost.onHandPurchaseEquivalent : null,
      reservedQty: capabilities.tracksInventory ? formatDecimal4(reserved4) : null,
      availableQty: capabilities.tracksInventory ? formatDecimal4(available4) : null,
      reorderPoint: capabilities.tracksInventory ? formatDecimal4(reorder4) : null,
      valuation: includeCosts && capabilities.tracksInventory ? formatDecimal4(valuation4) : null,
      paperSpec: raw.paper_spec_code
        ? `${raw.paper_spec_code} — ${raw.paper_spec_name || ''} (${raw.paper_size_code || ''}, ${raw.paper_gsm || ''}gsm, ${raw.paper_finish || ''})`.trim()
        : null,
      accounts: {
        asset: raw.asset_account_code ? `${raw.asset_account_code} · ${raw.asset_account_name}` : null,
        cogs: raw.cogs_account_code ? `${raw.cogs_account_code} · ${raw.cogs_account_name}` : null,
        income: raw.income_account_code ? `${raw.income_account_code} · ${raw.income_account_name}` : null,
      },
      createdAt: raw.created_at || null,
      updatedAt: raw.updated_at || null,
      createdBy: raw.created_by_username || null,
    },
    capabilities,
    variants: variantsPayload,
    stock,
    fifoLots,
    bom,
    bomWhereUsed,
    consumption,
    purchasing,
    productionHistory,
    salesHistory,
    quoteHistory,
    pricingRules,
    profitability: capabilities.directSaleEligible
      ? {
          expectedUnitProfit: includeCosts ? formatDecimal4(expectedUnitProfit4) : null,
          expectedMarginPct: includeCosts ? expectedMarginPct : null,
          variantSummary,
          realizedUnits: formatDecimal4(realizedUnits4),
          realizedRevenue: formatDecimal4(realizedRevenue4),
          realizedCost: includeCosts ? formatDecimal4(realizedCost4) : null,
          realizedProfit: includeCosts ? formatDecimal4(realizedProfit4) : null,
          realizedMarginPct: includeCosts ? realizedMarginPct : null,
        }
      : null,
    permissions: {
      canReadCosts: includeCosts,
      canWrite: Boolean(opts.canWrite),
      canAdjust: Boolean(opts.canAdjust),
      canTransfer: Boolean(opts.canTransfer),
      canDamage: Boolean(opts.canDamage),
      canOverrideLot: Boolean(opts.canOverrideLot),
      canApproveValuation: Boolean(opts.canApproveValuation),
      canReadAudit: Boolean(opts.canReadAudit),
      canReadPurchasing,
      canReadSales,
      canReadProduction,
    },
  };
}
