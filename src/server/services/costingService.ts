/**
 * Authoritative Costing Service
 *
 * Single backend source of truth for:
 *  - Raw material purchase-to-inventory unit conversion & effective usage unit cost
 *  - Printed product & BOM service roll-up costing
 *  - Inventory item valuation, expected unit profit, and gross margin
 *
 * Never hardcodes individual SKUs. All conversion factors and unit costs flow
 * uniformly through shared BigInt fixed-point arithmetic (`costingMath.ts`).
 */

import type { Transaction } from '@electric-sql/pglite';
import { formatDecimal2, formatDecimal4, parseDecimal4, type RoundingMode } from '../../shared/decimal.ts';
import {
  calcGrossMarginMetrics,
  calcInventoryUnitCostFromPurchase6,
  calcPurchaseUnitCostFromInventory6,
  convertInventoryToPurchaseQty6,
  formatDecimal6,
  mulRound6,
  parseDecimal6,
  resolveRawMaterialUsageUnitCost6,
  round6To4,
  scale4To6,
} from '../../shared/costingMath.ts';
import { getItemCapabilities, normalizeItemType, type CanonicalItemType as ItemType } from '../../shared/itemCapabilities.ts';
import { AccountingError } from './accountingEngine.ts';

export interface AuthoritativeBomComponent {
  id: number;
  parentItemId: number;
  parentVariantId: number | null;
  rawMaterialItemId: number;
  rawMaterialSku: string;
  rawMaterialName: string;
  rawMaterialPurchaseUnit: string;
  rawMaterialUsageUnit: string;
  rawMaterialConversionFactor: string;
  rawMaterialPurchaseUnitCost: string;
  rawMaterialAvgCost: string;
  rawMaterialUsageUnitCost: string;
  rawMaterialOnHand: string;
  quantityPerUnit: string;
  extendedUnitCost: string;
  notes: string;
}

/**
 * Selects BOM rows strictly by priority:
 * 1) If `variantId` is supplied and variant-specific rows (`parent_variant_id === variantId`) exist,
 *    return ONLY those variant-specific rows (never merge/double-count with parent rows).
 * 2) Otherwise fall back to parent-level base rows (`parent_variant_id == null`).
 */
export function selectEffectiveBomRows<
  T extends { parent_variant_id?: number | string | null }
>(rows: T[], variantId: number | string | null | undefined): T[] {
  const vid = variantId != null && variantId !== '' ? Number(variantId) : null;
  if (vid != null && Number.isInteger(vid) && vid > 0) {
    const variantRows = rows.filter(
      r => r.parent_variant_id != null && Number(r.parent_variant_id) === vid
    );
    if (variantRows.length > 0) return variantRows;
  }
  return rows.filter(r => r.parent_variant_id == null);
}

export interface AuthoritativeItemCostSummary {
  itemId: number;
  sku: string;
  name: string;
  itemType: ItemType;
  costingMethod: 'weighted_average' | 'bom_rollup' | 'standard_cost';
  purchaseUnit: string;
  usageUnit: string;
  conversionFactor: string;
  purchaseUnitCost: string;
  avgPurchaseUnitCost: string;
  avgCost: string;
  configuredUsageUnitCost: string;
  authoritativeUsageUnitCost: string;
  bomUnitCost: string | null;
  effectiveUnitCost: string;
  onHand: string;
  onHandPurchaseEquivalent: string;
  reservedQty: string;
  availableQty: string;
  stockValuation: string;
  salesPrice: string | null;
  expectedUnitProfit: string | null;
  grossMarginPct: number | null;
  grossMarginPctExact: number | null;
  grossMarginDisplay: string | null;
  bomComponents: AuthoritativeBomComponent[];
}

export function validateConversionFactorOrThrow(value: unknown, label = 'conversionFactor'): bigint {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new AccountingError(
      400,
      `${label} must be a positive number greater than 0`,
      'INVALID_CONVERSION_FACTOR'
    );
  }
  const scaled = parseDecimal6(typeof value === 'string' ? value.trim() : num);
  if (scaled <= 0n) {
    throw new AccountingError(
      400,
      `${label} must be greater than zero`,
      'INVALID_CONVERSION_FACTOR'
    );
  }
  return scaled;
}

export function validateNonNegativeCostOrThrow(value: unknown, label = 'unitCost'): bigint {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || num < 0) {
    throw new AccountingError(400, `${label} cannot be negative`, 'INVALID_UNIT_COST');
  }
  return parseDecimal6(typeof value === 'string' ? value.trim() : num);
}

export async function resolveAuthoritativeBom(
  tx: Transaction,
  companyId: number,
  parentItemId: number,
  roundingMode: RoundingMode = 'HALF_EVEN',
  parentVariantId: number | null = null
): Promise<{
  components: AuthoritativeBomComponent[];
  totalBomCost6: bigint;
  totalBomCost4: bigint;
  totalBomCost: string;
}> {
  const variantClause =
    parentVariantId != null && Number.isInteger(Number(parentVariantId)) && Number(parentVariantId) > 0
      ? 'AND b.parent_variant_id = $3'
      : 'AND b.parent_variant_id IS NULL';
  const params =
    parentVariantId != null && Number.isInteger(Number(parentVariantId)) && Number(parentVariantId) > 0
      ? [companyId, parentItemId, Number(parentVariantId)]
      : [companyId, parentItemId];

  const res = await tx.query<any>(
    `SELECT b.id, b.parent_item_id, b.parent_variant_id, b.raw_material_item_id, b.quantity_per_unit::text, COALESCE(b.notes, '') AS notes,
            r.sku AS raw_sku, r.name AS raw_name,
            COALESCE(NULLIF(BTRIM(r.purchase_unit), ''), 'Each') AS raw_purchase_unit,
            COALESCE(NULLIF(BTRIM(r.usage_unit), ''), 'Each') AS raw_usage_unit,
            COALESCE(r.conversion_factor, 1)::text AS raw_conversion_factor,
            COALESCE(r.purchase_unit_cost, 0)::text AS raw_purchase_unit_cost,
            COALESCE(r.unit_cost, 0)::text AS raw_unit_cost,
            COALESCE(r.avg_cost, 0)::text AS raw_avg_cost,
            COALESCE(r.on_hand, 0)::text AS raw_on_hand
       FROM item_bom_components b
       JOIN inventory_items r
         ON r.company_id = b.company_id AND r.id = b.raw_material_item_id
      WHERE b.company_id = $1 AND b.parent_item_id = $2 ${variantClause}
      ORDER BY b.id ASC`,
    params
  );

  let totalBomCost6 = 0n;
  const components: AuthoritativeBomComponent[] = res.rows.map((row: any) => {
    const cf6 = parseDecimal6(row.raw_conversion_factor || '1');
    const safeCf6 = cf6 > 0n ? cf6 : 1_000_000n;
    const rawAvg6 = parseDecimal6(row.raw_avg_cost || '0');
    const rawPurchase6 = parseDecimal6(row.raw_purchase_unit_cost || '0');
    const rawUnit6 = parseDecimal6(row.raw_unit_cost || '0');

    const usageUnitCost6 = resolveRawMaterialUsageUnitCost6({
      avgCost6: rawAvg6,
      purchaseUnitCost6: rawPurchase6,
      unitCost6: rawUnit6,
      conversionFactor6: safeCf6,
      mode: roundingMode,
    });
    const effectivePurchaseCost6 =
      rawPurchase6 > 0n
        ? rawPurchase6
        : calcPurchaseUnitCostFromInventory6(usageUnitCost6, safeCf6, roundingMode);

    const qtyPerUnit6 = parseDecimal6(row.quantity_per_unit || '0');
    const lineExt6 = mulRound6(qtyPerUnit6, usageUnitCost6, roundingMode);
    totalBomCost6 += lineExt6;

    return {
      id: Number(row.id),
      parentItemId: Number(row.parent_item_id),
      parentVariantId: row.parent_variant_id != null ? Number(row.parent_variant_id) : null,
      rawMaterialItemId: Number(row.raw_material_item_id),
      rawMaterialSku: String(row.raw_sku || ''),
      rawMaterialName: String(row.raw_name || ''),
      rawMaterialPurchaseUnit: String(row.raw_purchase_unit || 'Each'),
      rawMaterialUsageUnit: String(row.raw_usage_unit || 'Each'),
      rawMaterialConversionFactor: formatDecimal6(safeCf6),
      rawMaterialPurchaseUnitCost: formatDecimal4(round6To4(effectivePurchaseCost6, roundingMode)),
      rawMaterialAvgCost: formatDecimal6(usageUnitCost6),
      rawMaterialUsageUnitCost: formatDecimal6(usageUnitCost6),
      rawMaterialOnHand: formatDecimal6(parseDecimal6(row.raw_on_hand || '0')),
      quantityPerUnit: formatDecimal6(qtyPerUnit6),
      extendedUnitCost: formatDecimal4(round6To4(lineExt6, roundingMode)),
      notes: String(row.notes || ''),
    };
  });

  const totalBomCost4 = round6To4(totalBomCost6, roundingMode);
  return {
    components,
    totalBomCost6,
    totalBomCost4,
    totalBomCost: formatDecimal4(totalBomCost4),
  };
}

/**
 * Resolves the effective BOM for a product/variant: variant-specific BOM if defined,
 * falling back to the parent item's base BOM when the variant has no custom BOM rows.
 */
export async function resolveEffectiveBom(
  tx: Transaction,
  companyId: number,
  parentItemId: number,
  parentVariantId: number | null = null,
  roundingMode: RoundingMode = 'HALF_EVEN'
) {
  if (parentVariantId != null && Number.isInteger(Number(parentVariantId)) && Number(parentVariantId) > 0) {
    const variantBom = await resolveAuthoritativeBom(tx, companyId, parentItemId, roundingMode, Number(parentVariantId));
    if (variantBom.components.length > 0) {
      return variantBom;
    }
  }
  return resolveAuthoritativeBom(tx, companyId, parentItemId, roundingMode, null);
}

export async function resolveAuthoritativeItemCost(
  tx: Transaction,
  companyId: number,
  itemId: number,
  roundingMode: RoundingMode = 'HALF_EVEN',
  variantId: number | null = null
): Promise<AuthoritativeItemCostSummary> {
  const res = await tx.query<any>(
    `SELECT id, sku, name, item_type,
            COALESCE(NULLIF(BTRIM(purchase_unit), ''), 'Each') AS purchase_unit,
            COALESCE(NULLIF(BTRIM(usage_unit), ''), 'Each') AS usage_unit,
            COALESCE(conversion_factor, 1)::text AS conversion_factor,
            COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
            COALESCE(unit_cost, 0)::text AS unit_cost,
            COALESCE(avg_cost, 0)::text AS avg_cost,
            COALESCE(sales_price, 0)::text AS sales_price,
            COALESCE(on_hand, 0)::text AS on_hand,
            COALESCE(reserved_qty, 0)::text AS reserved_qty,
            COALESCE(costing_method, '') AS costing_method
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, itemId]
  );

  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found', 'ITEM_NOT_FOUND');
  }

  const row = res.rows[0];
  const itemType = normalizeItemType(row.item_type);
  const caps = getItemCapabilities(itemType);
  const cf6 = parseDecimal6(row.conversion_factor || '1');
  const safeCf6 = cf6 > 0n ? cf6 : 1_000_000n;

  const avgCost6 = parseDecimal6(row.avg_cost || '0');
  const storedPurchaseCost6 = parseDecimal6(row.purchase_unit_cost || '0');
  const storedUnitCost6 = parseDecimal6(row.unit_cost || '0');

  const configuredUsageCost6 =
    storedPurchaseCost6 > 0n
      ? calcInventoryUnitCostFromPurchase6(storedPurchaseCost6, safeCf6, roundingMode)
      : storedUnitCost6;

  const authoritativeUsageUnitCost6 = resolveRawMaterialUsageUnitCost6({
    avgCost6,
    purchaseUnitCost6: storedPurchaseCost6,
    unitCost6: storedUnitCost6,
    conversionFactor6: safeCf6,
    mode: roundingMode,
  });

  const effectivePurchaseCost6 =
    storedPurchaseCost6 > 0n
      ? storedPurchaseCost6
      : calcPurchaseUnitCostFromInventory6(authoritativeUsageUnitCost6, safeCf6, roundingMode);
  const avgPurchaseUnitCost6 = calcPurchaseUnitCostFromInventory6(
    authoritativeUsageUnitCost6,
    safeCf6,
    roundingMode
  );

  const bom = caps.bomEligible
    ? await resolveEffectiveBom(tx, companyId, itemId, variantId, roundingMode)
    : { components: [], totalBomCost6: 0n, totalBomCost4: 0n, totalBomCost: '0.0000' };

  const hasBomCost = itemType === 'printed_product' || (caps.bomEligible && bom.components.length > 0);
  const costingMethod: 'weighted_average' | 'bom_rollup' | 'standard_cost' = hasBomCost
    ? 'bom_rollup'
    : caps.tracksInventory
    ? 'weighted_average'
    : 'standard_cost';

  let effectiveUnitCost4 = hasBomCost
    ? bom.totalBomCost4
    : round6To4(authoritativeUsageUnitCost6, roundingMode);

  if (!hasBomCost && variantId != null && Number(variantId) > 0) {
    const varRes = await tx.query<{ unit_cost: string }>(
      `SELECT COALESCE(unit_cost, 0)::text AS unit_cost
         FROM item_variants
        WHERE company_id = $1 AND item_id = $2 AND id = $3 LIMIT 1`,
      [companyId, itemId, Number(variantId)]
    );
    const varCost4 = varRes.rows.length > 0 ? parseDecimal4(varRes.rows[0].unit_cost || '0') : 0n;
    if (varCost4 > 0n) effectiveUnitCost4 = varCost4;
  }

  const onHand6 = parseDecimal6(row.on_hand || '0');
  const reserved6 = parseDecimal6(row.reserved_qty || '0');
  const available6 = onHand6 - reserved6;
  const onHandPurchaseEq6 = convertInventoryToPurchaseQty6(onHand6, safeCf6, roundingMode);
  const stockValuation4 = caps.tracksInventory
    ? round6To4(mulRound6(onHand6, authoritativeUsageUnitCost6, roundingMode), roundingMode)
    : 0n;

  const salesPriceStr = caps.directSaleEligible ? formatDecimal4(parseDecimal4(row.sales_price || '0')) : null;
  const margin =
    caps.directSaleEligible && salesPriceStr !== null
      ? calcGrossMarginMetrics({
          sellingPrice: salesPriceStr,
          unitCost: formatDecimal4(effectiveUnitCost4),
          mode: roundingMode,
        })
      : null;

  return {
    itemId: Number(row.id),
    sku: String(row.sku || ''),
    name: String(row.name || ''),
    itemType,
    costingMethod,
    purchaseUnit: String(row.purchase_unit || 'Each'),
    usageUnit: String(row.usage_unit || 'Each'),
    conversionFactor: formatDecimal6(safeCf6),
    purchaseUnitCost: formatDecimal6(effectivePurchaseCost6),
    avgPurchaseUnitCost: formatDecimal6(avgPurchaseUnitCost6),
    avgCost: formatDecimal6(avgCost6 > 0n ? avgCost6 : authoritativeUsageUnitCost6),
    configuredUsageUnitCost: formatDecimal6(configuredUsageCost6),
    authoritativeUsageUnitCost: formatDecimal6(authoritativeUsageUnitCost6),
    bomUnitCost: hasBomCost ? formatDecimal4(bom.totalBomCost4) : null,
    effectiveUnitCost: formatDecimal4(effectiveUnitCost4),
    onHand: formatDecimal6(onHand6),
    onHandPurchaseEquivalent: formatDecimal6(onHandPurchaseEq6),
    reservedQty: formatDecimal6(reserved6),
    availableQty: formatDecimal6(available6),
    stockValuation: formatDecimal4(stockValuation4),
    salesPrice: salesPriceStr,
    expectedUnitProfit: margin ? formatDecimal4(margin.unitProfit4) : null,
    grossMarginPct: margin ? margin.grossMarginPct2 : null,
    grossMarginPctExact: margin ? margin.grossMarginPctExact : null,
    grossMarginDisplay: margin ? margin.grossMarginDisplay : null,
    bomComponents: bom.components,
  };
}

/**
 * Syncs stored BOM parent's cached `unit_cost`/`avg_cost` ONLY to match its authoritative BOM roll-up
 * without ever altering its `sales_price`. For non-stock BOM items (`printed_product`, BOM service),
 * updates `unit_cost` & `avg_cost` to `bomUnitCost` so any direct table read never holds stale values.
 */
export async function syncBomParentUnitCost(
  tx: Transaction,
  companyId: number,
  parentItemId: number,
  roundingMode: RoundingMode = 'HALF_EVEN'
): Promise<string> {
  const bom = await resolveAuthoritativeBom(tx, companyId, parentItemId, roundingMode);
  const bomCost6 = scale4To6(bom.totalBomCost4);
  await tx.query(
    `UPDATE inventory_items
        SET unit_cost = $3::numeric,
            avg_cost = $3::numeric,
            costing_method = CASE
              WHEN item_type = 'printed_product' THEN 'bom_rollup'
              WHEN $4::int > 0 THEN 'bom_rollup'
              ELSE costing_method
            END,
            updated_at = NOW()
      WHERE company_id = $1
        AND id = $2
        AND item_type IN ('printed_product', 'printing_service')`,
    [companyId, parentItemId, formatDecimal6(bomCost6), bom.components.length]
  );
  return bom.totalBomCost;
}

export async function syncVariantBomUnitCost(
  tx: Transaction,
  companyId: number,
  parentItemId: number,
  parentVariantId: number,
  roundingMode: RoundingMode = 'HALF_EVEN'
): Promise<string> {
  const bom = await resolveAuthoritativeBom(tx, companyId, parentItemId, roundingMode, parentVariantId);
  const bomCost6 = scale4To6(bom.totalBomCost4);
  await tx.query(
    `UPDATE item_variants
        SET unit_cost = $4::numeric,
            updated_at = NOW()
      WHERE company_id = $1
        AND item_id = $2
        AND id = $3`,
    [companyId, parentItemId, parentVariantId, formatDecimal6(bomCost6)]
  );
  return bom.totalBomCost;
}

/**
 * Whenever a raw material's effective cost changes, refreshes cached `unit_cost`/`avg_cost`
 * on any parent BOM items (`printed_product` / `printing_service`) AND affected variants that
 * reference it, while strictly leaving `sales_price` untouched.
 */
export async function refreshAffectedBomParentsForMaterial(
  tx: Transaction,
  companyId: number,
  rawMaterialItemId: number,
  roundingMode: RoundingMode = 'HALF_EVEN'
): Promise<void> {
  const parents = await tx.query<{ parent_item_id: number; parent_variant_id: number | null }>(
    `SELECT DISTINCT parent_item_id, parent_variant_id
       FROM item_bom_components
      WHERE company_id = $1 AND raw_material_item_id = $2`,
    [companyId, rawMaterialItemId]
  );
  for (const row of parents.rows) {
    if (row.parent_variant_id != null) {
      await syncVariantBomUnitCost(
        tx,
        companyId,
        Number(row.parent_item_id),
        Number(row.parent_variant_id),
        roundingMode
      );
    } else {
      await syncBomParentUnitCost(tx, companyId, Number(row.parent_item_id), roundingMode);
    }
  }
}

export { formatDecimal2 };
