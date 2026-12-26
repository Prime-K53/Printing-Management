import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, Request, Response, NextFunction } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { hasPermission } from '../permissions.ts';
import { assertStorageQuota, createEntitlementMiddleware } from '../services/entitlements.ts';
import { writeAuditLog } from '../audit.ts';
import { loadCompanyFileBuffer, storeCompanyFile } from '../services/fileVault.ts';
import { AccountingError, type ActorContext } from '../services/accountingEngine.ts';
import { logger } from '../logger.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import {
  adjustInventoryStock,
  duplicateInventoryItem,
  replaceItemBom,
  replaceItemVariants,
  replaceVariantBom,
  updateInventoryItem,
  updateInventoryLot,
  voidInventoryLot,
} from '../services/inventoryService.ts';
import {
  validateConversionFactorOrThrow,
  validateNonNegativeCostOrThrow,
} from '../services/costingService.ts';
import {
  calcInventoryUnitCostFromPurchase6,
  calcPurchaseUnitCostFromInventory6,
  convertPurchaseToInventoryQty6,
  formatDecimal6,
  mulRound6,
  parseDecimal6,
  round6To4,
} from '../../shared/costingMath.ts';
import { formatDecimal4 } from '../lib/decimal.ts';
import { isStockManagedItem } from '../../shared/itemCapabilities.ts';
import { normalizeItemImageUrl } from '../../shared/itemPicture.ts';
import {
  applyLandedCostAdjustment,
  createLotOnReceipt,
  getFifoSubledgerValuation,
  getItemFifoLotsAndLedger,
  migrateOpeningStockToFifoLots,
} from '../services/fifoLotService.ts';
import {
  getBom,
  getInventoryItemDetail,
  getInventoryItemWorkspace,
  getInventoryLedger,
  getInventoryTransactions,
  getMaterialConsumption,
  getReorderLevels,
  getSupplierHistory,
  listInventoryMovements,
} from '../services/inventoryReadService.ts';
import {
  createInventoryLot,
  createStockCount,
  deactivateInventoryItem,
  getStockCountDetail,
  listBlindCountCatalog,
  listInventoryLots,
  listStockCountLocations,
  listStockCounts,
  postStockCount,
  receiveStockTransfer,
  recordScrapWriteOff,
  recordStockDamage,
  requestStockCountRecount,
  reviewStockCount,
  submitStockCount,
  transferStock,
  updateStockCountDraft,
} from '../services/inventoryOpsService.ts';
import { runPayroll, listPayslips } from '../services/payrollService.ts';
import {
  checkRouteIdempotency,
  generateSkuCode,
  previewNextDocNumber,
  previewSkuCode,
  saveRouteIdempotency,
} from '../services/commercialHelpers.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleProtectedError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  logger.error('protected_route_error', { error: err instanceof Error ? err.message : String(err) });
  return res.status(500).json({ error: 'Internal server error' });
}

export function createProtectedBusinessRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  // Every route below enforces session auth + cross-company parameter guard + role RBAC + PostgreSQL RLS!
  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  // Gold: variants, variant BOMs, full workspace, supplier history, damage/scrap,
  // inter-warehouse transfers, physical stock counts, and read-only FIFO valuation/lot listing.
  router.use(
    [
      '/inventory/:id/variants',
      '/inventory/:id/supplier-history',
      '/inventory/:id/workspace',
      '/inventory/:id/lots',
      '/inventory/:id/damage',
      '/inventory/:id/scrap',
      '/inventory/transfer',
      '/inventory/transfers',
      '/inventory/fifo-valuation',
      '/stock-counts',
    ],
    requireEntitlement('inventory.advanced')
  );
  router.get('/inventory/lots', requireEntitlement('inventory.advanced'));
  router.use('/payroll/runs', requireEntitlement('payroll.malawi'));
  // Diamond: FIFO landed-cost capitalization, opening-lot migration, and lot creation/override/void.
  router.post('/inventory/lots', requireEntitlement('inventory.landed_cost'));
  router.use(
    ['/inventory/migrate-opening-lots', '/inventory/lots/:id/landed-cost'],
    requireEntitlement('inventory.landed_cost')
  );

  // Read-only preview of the next auto-generated document number. Does NOT
  // consume a number, so opening a create form can show the real value.
  router.get('/next-number', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const scope = String(req.query.scope || '').trim();
      const itemType = String(req.query.itemType || '').trim() || 'raw_material';
      const number = await db.withCompanyDb(auth.companyId, async tx => {
        switch (scope) {
          case 'invoice':
            return previewNextDocNumber(tx, auth.companyId, 'invoices', 'invoice_number', 'INV');
          case 'sales_receipt':
            return previewNextDocNumber(tx, auth.companyId, 'invoices', 'invoice_number', 'SR');
          case 'receipt':
          case 'payment':
            return previewNextDocNumber(tx, auth.companyId, 'payments', 'payment_number', 'RCP');
          case 'estimate':
            return previewNextDocNumber(tx, auth.companyId, 'estimates', 'estimate_number', 'EST');
          case 'quote':
            return previewNextDocNumber(tx, auth.companyId, 'quotes', 'quote_number', 'EST');
          case 'credit_memo':
            return previewNextDocNumber(tx, auth.companyId, 'credit_memos', 'credit_number', 'CM');
          case 'delivery_note':
            return previewNextDocNumber(tx, auth.companyId, 'delivery_notes', 'delivery_number', 'DN');
          case 'purchase_order':
            return previewNextDocNumber(tx, auth.companyId, 'purchase_orders', 'po_number', 'PO');
          case 'bill':
            return previewNextDocNumber(tx, auth.companyId, 'bills', 'bill_number', 'BILL');
          case 'vendor_credit':
            return previewNextDocNumber(tx, auth.companyId, 'vendor_credits', 'credit_number', 'VC');
          case 'job':
            return previewNextDocNumber(tx, auth.companyId, 'printing_jobs', 'job_number', 'JOB');
          case 'pos':
            return previewNextDocNumber(tx, auth.companyId, 'pos_orders', 'receipt_number', 'POS');
          case 'expense':
            return previewNextDocNumber(tx, auth.companyId, 'expense_claims', 'claim_number', 'EXP');
          case 'journal':
            return previewNextDocNumber(tx, auth.companyId, 'journal_transactions', 'entry_number', 'JE');
          case 'sku':
            return previewSkuCode(tx, auth.companyId, itemType);
          default:
            throw new AccountingError(400, `Unknown numbering scope '${scope}'`, 'UNKNOWN_NUMBERING_SCOPE');
        }
      });
      return res.json({ scope, number });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Inventory Catalog (Isolated & RBAC)
  router.get('/inventory', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const rows = await db.withCompanyDb(auth.companyId, async tx => {
      const r = await tx.query(
        `WITH item_base AS (
           SELECT i.id, i.company_id, i.sku, i.name, i.item_type,
                  COALESCE(i.is_stock_managed, FALSE) AS is_stock_managed, i.description, i.image_url,
                  COALESCE(i.purchase_unit_cost, 0)::text AS purchase_unit_cost,
                  i.unit_cost::text, i.avg_cost::text, i.sales_price::text,
                  i.on_hand::text, COALESCE(i.reserved_qty, 0)::text AS reserved_qty,
                  i.reorder_point::text, i.purchase_unit, i.usage_unit, i.conversion_factor::text,
                  COALESCE(i.costing_method, 'weighted_average') AS costing_method,
                  i.paper_spec_id,
                  CASE
                    WHEN i.avg_cost > 0 THEN ROUND(i.avg_cost, 6)
                    WHEN i.purchase_unit_cost > 0 AND i.conversion_factor > 0
                      THEN ROUND(i.purchase_unit_cost / i.conversion_factor, 6)
                    ELSE ROUND(i.unit_cost, 6)
                  END AS calc_usage_unit_cost,
                  (SELECT COUNT(*)::int FROM item_bom_components b
                    WHERE b.company_id = i.company_id AND b.parent_item_id = i.id AND b.parent_variant_id IS NULL) AS bom_component_count,
                  CASE
                    WHEN EXISTS (
                      SELECT 1 FROM item_bom_components b
                       WHERE b.company_id = i.company_id AND b.parent_item_id = i.id AND b.parent_variant_id IS NULL
                    ) THEN (
                      SELECT COALESCE(ROUND(SUM(
                        (CASE
                          WHEN r.avg_cost > 0 THEN r.avg_cost
                          WHEN r.purchase_unit_cost > 0 AND r.conversion_factor > 0
                            THEN r.purchase_unit_cost / r.conversion_factor
                          ELSE r.unit_cost
                        END) * b.quantity_per_unit
                      ), 4), 0)
                        FROM item_bom_components b
                        JOIN inventory_items r
                          ON r.company_id = b.company_id AND r.id = b.raw_material_item_id
                       WHERE b.company_id = i.company_id AND b.parent_item_id = i.id AND b.parent_variant_id IS NULL
                    )
                    WHEN i.item_type = 'printed_product' THEN COALESCE((
                      SELECT MIN(vc.var_bom_cost)
                        FROM (
                          SELECT ROUND(SUM(
                            (CASE
                              WHEN vr.avg_cost > 0 THEN vr.avg_cost
                              WHEN vr.purchase_unit_cost > 0 AND vr.conversion_factor > 0
                                THEN vr.purchase_unit_cost / vr.conversion_factor
                              ELSE vr.unit_cost
                            END) * vb.quantity_per_unit
                          ), 4) AS var_bom_cost
                            FROM item_variants iv
                            JOIN item_bom_components vb
                              ON vb.company_id = iv.company_id AND vb.parent_item_id = iv.item_id AND vb.parent_variant_id = iv.id
                            JOIN inventory_items vr
                              ON vr.company_id = vb.company_id AND vr.id = vb.raw_material_item_id
                           WHERE iv.company_id = i.company_id AND iv.item_id = i.id AND iv.is_active = TRUE
                           GROUP BY iv.id
                        ) vc
                    ), 0)
                    ELSE 0
                  END AS calc_bom_unit_cost,
                  (SELECT COALESCE(json_agg(json_build_object(
                      'id', v.id,
                      'sku', v.sku,
                      'name', v.variant_name,
                      'cost', CASE
                        WHEN EXISTS (
                          SELECT 1 FROM item_bom_components vb
                           WHERE vb.company_id = v.company_id AND vb.parent_item_id = v.item_id AND vb.parent_variant_id = v.id
                        ) THEN (
                          SELECT COALESCE(ROUND(SUM(
                            (CASE
                              WHEN vr.avg_cost > 0 THEN vr.avg_cost
                              WHEN vr.purchase_unit_cost > 0 AND vr.conversion_factor > 0
                                THEN vr.purchase_unit_cost / vr.conversion_factor
                              ELSE vr.unit_cost
                            END) * vb.quantity_per_unit
                          ), 4), 0)::text
                          FROM item_bom_components vb
                          JOIN inventory_items vr
                            ON vr.company_id = vb.company_id AND vr.id = vb.raw_material_item_id
                          WHERE vb.company_id = v.company_id AND vb.parent_item_id = v.item_id AND vb.parent_variant_id = v.id
                        )
                        WHEN i.item_type = 'printed_product' AND EXISTS (
                          SELECT 1 FROM item_bom_components pb
                           WHERE pb.company_id = v.company_id AND pb.parent_item_id = v.item_id AND pb.parent_variant_id IS NULL
                        ) THEN (
                          SELECT COALESCE(ROUND(SUM(
                            (CASE
                              WHEN pr.avg_cost > 0 THEN pr.avg_cost
                              WHEN pr.purchase_unit_cost > 0 AND pr.conversion_factor > 0
                                THEN pr.purchase_unit_cost / pr.conversion_factor
                              ELSE pr.unit_cost
                            END) * pb.quantity_per_unit
                          ), 4), 0)::text
                          FROM item_bom_components pb
                          JOIN inventory_items pr
                            ON pr.company_id = pb.company_id AND pr.id = pb.raw_material_item_id
                          WHERE pb.company_id = v.company_id AND pb.parent_item_id = v.item_id AND pb.parent_variant_id IS NULL
                        )
                        ELSE v.unit_cost::text
                      END,
                      'salesPrice', v.sales_price::text,
                      'onHand', v.on_hand::text,
                      'reorderPoint', v.reorder_point::text,
                      'bomComponentCount', (
                        SELECT COUNT(*)::int FROM item_bom_components vb
                         WHERE vb.company_id = v.company_id AND vb.parent_item_id = v.item_id AND vb.parent_variant_id = v.id
                      ),
                      'bomLines', (
                        SELECT COALESCE(json_agg(json_build_object(
                          'rawMaterialId', vb.raw_material_item_id::text,
                          'quantityPerUnit', vb.quantity_per_unit::numeric::float8,
                          'notes', COALESCE(vb.notes, '')
                        ) ORDER BY vb.id), '[]'::json)
                          FROM item_bom_components vb
                         WHERE vb.company_id = v.company_id AND vb.parent_item_id = v.item_id AND vb.parent_variant_id = v.id
                      )) ORDER BY v.id), '[]'::json)
                     FROM item_variants v
                    WHERE v.company_id = i.company_id AND v.item_id = i.id AND v.is_active) AS variants
             FROM inventory_items i
            WHERE i.is_active = TRUE
         )
         SELECT id, company_id, sku, name, item_type, is_stock_managed, description, image_url,
                purchase_unit_cost, unit_cost, avg_cost, sales_price,
                on_hand, reserved_qty, reorder_point, purchase_unit, usage_unit,
                conversion_factor, costing_method, paper_spec_id,
                bom_component_count,
                calc_usage_unit_cost::text AS usage_unit_cost,
                ROUND(calc_usage_unit_cost * COALESCE(NULLIF(conversion_factor::numeric, 0), 1), 6)::text AS avg_purchase_unit_cost,
                ROUND(on_hand::numeric / COALESCE(NULLIF(conversion_factor::numeric, 0), 1), 6)::text AS on_hand_purchase_equiv,
                calc_bom_unit_cost::text AS bom_unit_cost,
                CASE
                  WHEN item_type = 'printed_product' OR (item_type = 'printing_service' AND bom_component_count > 0)
                    THEN ROUND(calc_bom_unit_cost, 4)::text
                  ELSE ROUND(calc_usage_unit_cost, 4)::text
                END AS effective_unit_cost,
                variants
           FROM item_base
          ORDER BY id ASC`
      );
      return r.rows;
    });
    return res.json({ companyId: auth.companyId, items: rows });
  });

  router.post('/inventory', requirePermission('inventory:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const b = req.body || {};
    const autoGenerateSku = Boolean(b.autoGenerateSku);
    let sku = autoGenerateSku ? '' : String(b.sku || '').trim();
    const name = String(b.name || '').trim();
    const itemType = String(b.itemType || 'raw_material');
    if (!name) return res.status(400).json({ error: 'name is required' });
    if (!['raw_material', 'printed_product', 'stationery', 'printing_service'].includes(itemType)) {
      return res.status(400).json({ error: `Invalid itemType '${itemType}'` });
    }
    try {
      const item = await db.withCompanyDb(auth.companyId, async tx => {
        if (!sku) sku = await generateSkuCode(tx, auth.companyId, itemType);
        const accts = await tx.query<{ id: number; code: string | null; account_type: string }>(
          `SELECT id, code, account_type FROM accounts WHERE company_id = $1 AND is_active = TRUE`,
          [auth.companyId]
        );
        const byCode = new Map<string, number>();
        const byType = new Map<string, number>();
        for (const a of accts.rows) {
          if (a.code) byCode.set(a.code, Number(a.id));
          if (!byType.has(a.account_type)) byType.set(a.account_type, Number(a.id));
        }
        const assetAcct = Number(b.assetAccountId || byCode.get('1200') || byType.get('Inventory'));
        const cogsAcct = Number(b.cogsAccountId || byCode.get('5000') || byType.get('CostOfGoodsSold'));
        const incomeAcct = Number(b.incomeAccountId || byCode.get('4000') || byType.get('Income'));

        let paperSpecId: number | null = b.paperSpecId ? Number(b.paperSpecId) : null;
        if (b.paperSpec && !paperSpecId) {
          const ps = b.paperSpec;
          const psIns = await tx.query<{ id: number }>(
            `INSERT INTO paper_specifications (
               company_id, spec_code, name, size_code, width_mm, height_mm, gsm, finish, grain_direction,
               sheets_per_ream, measured_caliper_mm, sheets_per_pack
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
            [
              auth.companyId,
              String(ps.specCode || `${sku}-SPEC`),
              String(ps.name || name),
              ps.sizeCode || 'A4',
              Number(ps.widthMm || 210),
              Number(ps.heightMm || 297),
              Number(ps.gsm || 80),
              ps.finish || 'uncoated',
              ps.grainDirection || 'long',
              Number(ps.sheetsPerReam || b.conversionFactor || 500),
              ps.measuredCaliperMm != null ? Number(ps.measuredCaliperMm) : null,
              ps.sheetsPerPack != null ? Number(ps.sheetsPerPack) : null,
            ]
          );
          paperSpecId = Number(psIns.rows[0].id);
        }

        const cf6 = validateConversionFactorOrThrow(b.conversionFactor ?? 1, 'conversionFactor');
        const isRawMaterial = itemType === 'raw_material';
        const supportsUnitConversion = isRawMaterial || itemType === 'stationery';
        const isStockManaged =
          b.isStockManaged !== undefined
            ? Boolean(b.isStockManaged)
            : ['raw_material', 'stationery'].includes(itemType);
        const isNonStock = !isStockManaged;

        let purchaseUnitCost6 = 0n;
        let usageUnitCost6 = 0n;
        if (supportsUnitConversion) {
          if (b.purchaseUnitCost !== undefined && b.purchaseUnitCost !== null) {
            purchaseUnitCost6 = validateNonNegativeCostOrThrow(b.purchaseUnitCost, 'purchaseUnitCost');
            usageUnitCost6 = calcInventoryUnitCostFromPurchase6(purchaseUnitCost6, cf6);
          } else {
            const rawCost6 = validateNonNegativeCostOrThrow(b.unitCost ?? 0, 'unitCost');
            const useUsageBasis = isRawMaterial
              ? b.costBasis === 'usage'
              : b.costBasis !== 'purchase';
            if (useUsageBasis) {
              usageUnitCost6 = rawCost6;
              purchaseUnitCost6 = calcPurchaseUnitCostFromInventory6(usageUnitCost6, cf6);
            } else {
              purchaseUnitCost6 = rawCost6;
              usageUnitCost6 = calcInventoryUnitCostFromPurchase6(purchaseUnitCost6, cf6);
            }
          }
        } else {
          usageUnitCost6 = validateNonNegativeCostOrThrow(b.unitCost ?? 0, 'unitCost');
          purchaseUnitCost6 =
            b.purchaseUnitCost !== undefined && b.purchaseUnitCost !== null
              ? validateNonNegativeCostOrThrow(b.purchaseUnitCost, 'purchaseUnitCost')
              : calcPurchaseUnitCostFromInventory6(usageUnitCost6, cf6);
        }

        const rawOnHand6 = isNonStock ? 0n : parseDecimal6(b.onHand ?? 0);
        const onHand6 =
          !isNonStock && b.quantityUnit === 'purchase'
            ? convertPurchaseToInventoryQty6(rawOnHand6, cf6)
            : rawOnHand6;

        const rawReorder6 = parseDecimal6(b.reorderPoint ?? 0);
        const reorder6 =
          !isNonStock && b.reorderPointUnit === 'purchase'
            ? convertPurchaseToInventoryQty6(rawReorder6, cf6)
            : rawReorder6;

        let avgCost6: bigint;
        if (b.avgCost !== undefined && b.avgCost !== null) {
          const rawAvg6 = validateNonNegativeCostOrThrow(b.avgCost, 'avgCost');
          const treatAvgAsPurchase = isRawMaterial ? b.costBasis !== 'usage' : b.costBasis === 'purchase';
          avgCost6 =
            supportsUnitConversion && treatAvgAsPurchase && rawAvg6 > 0n
              ? calcInventoryUnitCostFromPurchase6(rawAvg6, cf6)
              : rawAvg6;
        } else {
          avgCost6 = onHand6 > 0n ? usageUnitCost6 : isRawMaterial ? 0n : usageUnitCost6;
        }

        const costingMethod =
          itemType === 'printed_product'
            ? 'bom_rollup'
            : itemType === 'printing_service' && Array.isArray(b.bomLines) && b.bomLines.length > 0
            ? 'bom_rollup'
            : itemType === 'printing_service'
            ? 'standard_cost'
            : 'weighted_average';

        let imageUrl: string | null = null;
        if (b.imageUrl !== undefined || b.image_url !== undefined) {
          try {
            imageUrl = normalizeItemImageUrl(b.imageUrl !== undefined ? b.imageUrl : b.image_url);
          } catch (imgErr: any) {
            throw new AccountingError(400, imgErr?.message || 'Invalid item picture', 'INVALID_ITEM_IMAGE');
          }
        }

        const ins = await tx.query<any>(
          `INSERT INTO inventory_items (
             company_id, sku, name, item_type, description, image_url, purchase_unit_cost, unit_cost, avg_cost, sales_price,
             on_hand, reorder_point, purchase_unit, usage_unit, conversion_factor, costing_method, paper_spec_id,
             is_stock_managed, asset_account_id, cogs_account_id, income_account_id
           ) VALUES (
             $1, $2, $3, $4, $5, $21, $6::NUMERIC(19,6), $7::NUMERIC(19,6), $8::NUMERIC(19,6), $9::NUMERIC(19,4),
             $10::NUMERIC(19,6), $11::NUMERIC(19,6), $12, $13, $14::NUMERIC(19,6), $15, $16,
             $20, $17, $18, $19
           ) RETURNING id, company_id, sku, name, item_type, image_url, purchase_unit_cost::text, unit_cost::text, avg_cost::text, sales_price::text, on_hand::text, purchase_unit, usage_unit, conversion_factor::text, costing_method, paper_spec_id`,
          [
            auth.companyId,
            sku,
            name,
            itemType,
            b.description || null,
            formatDecimal6(purchaseUnitCost6),
            formatDecimal6(usageUnitCost6),
            formatDecimal6(avgCost6),
            itemType === 'raw_material' ? 0 : Number(b.salesPrice ?? 0),
            formatDecimal6(onHand6),
            formatDecimal6(reorder6),
            String(b.purchaseUnit || 'Unit').trim() || 'Unit',
            String(b.usageUnit || 'Unit').trim() || 'Unit',
            formatDecimal6(cf6),
            costingMethod,
            paperSpecId,
            assetAcct,
            cogsAcct,
            incomeAcct,
            isStockManaged,
            imageUrl,
          ]
        );
        const created = ins.rows[0];
        if (isStockManaged && onHand6 > 0n) {
          await createLotOnReceipt(tx, auth.companyId, toActor(req), {
            itemId: Number(created.id),
            quantityBase: formatDecimal6(onHand6),
            unitCostBase: formatDecimal6(avgCost6 > 0n ? avgCost6 : usageUnitCost6),
            sourceType: 'opening_balance',
            sourceId: Number(created.id),
            location: b.location || 'Main',
            lotNumber: `OPEN-${String(sku).slice(0, 32)}`,
            isOpeningMigration: true,
            notes: 'Opening stock entered with the item master',
          });
        }
        if (b.materialSpec) {
          const ms = b.materialSpec;
          await tx.query(
            `INSERT INTO material_specifications (
               company_id, inventory_item_id, material_category, yield_per_purchase_unit, coverage_basis_pct,
               color_channel, cartridge_toner_mass_grams
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              auth.companyId,
              Number(created.id),
              ms.materialCategory || 'toner',
              ms.yieldPerPurchaseUnit ?? Number(formatDecimal6(cf6)),
              ms.coverageBasisPct ?? 5,
              ms.colorChannel || 'K',
              ms.cartridgeTonerMassGrams != null ? Number(ms.cartridgeTonerMassGrams) : null,
             ]
           );
         }
         if (Array.isArray(b.bomLines) && b.bomLines.length > 0) {
           await replaceItemBom(tx, auth.companyId, toActor(req), Number(created.id), b.bomLines);
         }
         if (Array.isArray(b.variants) && b.variants.length > 0) {
           await replaceItemVariants(tx, auth.companyId, toActor(req), Number(created.id), b.variants);
         }
         const refreshed = await tx.query<any>(
           `SELECT id, company_id, sku, name, item_type, image_url, purchase_unit_cost::text, unit_cost::text, avg_cost::text, sales_price::text, on_hand::text, purchase_unit, usage_unit, conversion_factor::text, costing_method, paper_spec_id
              FROM inventory_items WHERE company_id = $1 AND id = $2`,
           [auth.companyId, Number(created.id)]
         );
         return refreshed.rows[0] || created;
       });
       return res.status(201).json({ item });
    } catch (err: any) {
      if (err instanceof AccountingError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      if (err?.code === '23505') return res.status(409).json({ error: `SKU '${sku}' already exists` });
      return handleProtectedError(res, err);
    }
  });

  // Update inventory item master data (costs, reorder point, conversion, naming).
  router.patch('/inventory/:id', requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const item = await db.withCompanyDb(auth.companyId, tx =>
        updateInventoryItem(tx, auth.companyId, toActor(req), id, req.body || {})
      );
      return res.json({ item });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Replace the bill of materials for a printed_product / printing_service item.
  router.put('/inventory/:id/bom', requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const lines = Array.isArray(req.body?.bomLines) ? req.body.bomLines : [];
      const result = await db.withCompanyDb(auth.companyId, tx =>
        replaceItemBom(tx, auth.companyId, toActor(req), id, lines)
      );
      return res.json(result);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Duplicate an existing inventory item with a freshly generated SKU,
  // preserving master attributes, specs, BOMs, and variants (with new variant SKUs).
  router.post('/inventory/:id/duplicate', requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = parsePositiveIntParam(req.params.id, 'inventory item id');
      const result = await db.withCompanyDb(auth.companyId, tx =>
        duplicateInventoryItem(tx, auth.companyId, toActor(req), id, {
          name: req.body?.name ?? null,
          sku: req.body?.sku ?? null,
          description: req.body?.description,
        })
      );
      return res.status(201).json(result);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Replace the variant set for a stationery / printed_product item.
  router.put('/inventory/:id/variants', requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const variants = Array.isArray(req.body?.variants) ? req.body.variants : [];
      const result = await db.withCompanyDb(auth.companyId, tx =>
        replaceItemVariants(tx, auth.companyId, toActor(req), id, variants)
      );
      return res.json(result);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Replace the bill of materials for a specific variant of a printed_product / printing_service item.
  router.put('/inventory/:id/variants/:variantId/bom', requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      const variantId = Number(req.params.variantId);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      if (!Number.isInteger(variantId) || variantId <= 0) return res.status(400).json({ error: 'Invalid variant id' });
      const lines = Array.isArray(req.body?.bomLines) ? req.body.bomLines : [];
      const result = await db.withCompanyDb(auth.companyId, tx =>
        replaceVariantBom(tx, auth.companyId, toActor(req), id, variantId, lines)
      );
      return res.json(result);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.put('/inventory/lots/:id', requireEntitlement('inventory.landed_cost'), requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const lotId = parsePositiveIntParam(req.params.id, 'lot id');
      const result = await db.withCompanyDb(auth.companyId, tx =>
        updateInventoryLot(tx, auth.companyId, toActor(req), lotId, req.body || {})
      );
      return res.json({ lot: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.delete('/inventory/lots/:id', requireEntitlement('inventory.landed_cost'), requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const lotId = parsePositiveIntParam(req.params.id, 'lot id');
      const result = await db.withCompanyDb(auth.companyId, tx =>
        voidInventoryLot(tx, auth.companyId, toActor(req), lotId)
      );
      return res.json(result);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Perpetual-inventory stock adjustment. Updates on_hand, writes the movement
  // ledger row and posts the matching general-ledger entry in one transaction.
  router.post('/inventory/:id/adjust', requirePermission('inventory:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const idemKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      // Manual FIFO override is a separately permissioned, reason-required action.
      if (Array.isArray(req.body?.manualLotAllocations) && req.body.manualLotAllocations.length > 0) {
        if (!hasPermission(auth.role, 'inventory:override_lot')) {
          return res.status(403).json({ error: 'Overriding FIFO lot allocation requires the inventory:override_lot permission' });
        }
        if (!String(req.body?.overrideReason || '').trim()) {
          return res.status(400).json({ error: 'overrideReason is required when overriding FIFO lot allocation' });
        }
      }
      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const idem = await checkRouteIdempotency(tx, auth.companyId, 'inventory-adjust', idemKey, req.body);
        if (idem.hit) return { replay: true as const, statusCode: idem.statusCode, body: idem.response };
        const result = await adjustInventoryStock(tx, auth.companyId, toActor(req), id, {
          adjustmentQty: req.body?.adjustmentQty ?? req.body?.quantity ?? 0,
          quantityUnit: req.body?.quantityUnit ?? null,
          reason: req.body?.reason ?? null,
          adjustmentDate: req.body?.adjustmentDate ?? req.body?.date ?? null,
          counterAccountId: req.body?.counterAccountId ?? null,
          unitCost: req.body?.unitCost ?? null,
          idempotencyKey: idemKey,
          location: req.body?.location ?? null,
          manualLotAllocations: Array.isArray(req.body?.manualLotAllocations) ? req.body.manualLotAllocations : null,
          overrideReason: req.body?.overrideReason ?? null,
          approvalRequestId: req.body?.approvalRequestId ?? null,
        });
        if (result.approvalRequired) {
          const body = {
            approvalRequired: true,
            approvalRequest: result.approvalRequest,
            message:
              'This inventory write-off requires approval before it is committed. An approver must approve the request, then re-submit with the approvalRequestId.',
          };
          await saveRouteIdempotency(tx, auth.companyId, 'inventory-adjust', idemKey, idem.payloadHash, 202, body, auth.userId);
          return { replay: false as const, statusCode: 202, body };
        }
        const body = { adjustment: result };
        await saveRouteIdempotency(tx, auth.companyId, 'inventory-adjust', idemKey, idem.payloadHash, 201, body, auth.userId);
        return { replay: false as const, statusCode: 201, body };
      });
      return res.status(outcome.statusCode).json(outcome.body);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // --- Inventory read models (advanced operations) -----------------------------
  // All read-only. Each returns exact fixed-point strings (::text -> decimal4)
  // so the browser never re-derives a monetary figure from a float.

  // NOTE: the static /inventory/reorder-levels path MUST be registered before
  // the dynamic /inventory/:id routes, otherwise Express matches "reorder-levels"
  // as an :id and the request 400s.

  // Authoritative FIFO Subledger Valuation & GL 1200 Reconciliation
  router.get('/inventory/fifo-valuation', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const itemId = req.query.itemId ? Number(req.query.itemId) : null;
      const location = req.query.location ? String(req.query.location) : null;
      const includeCosts =
        hasPermission(auth.role, 'reports:read') ||
        hasPermission(auth.role, 'estimates:read_costs') ||
        hasPermission(auth.role, 'inventory:write');
      const val = await db.withCompanyDb(auth.companyId, tx =>
        getFifoSubledgerValuation(tx, auth.companyId, { itemId, location })
      );
      if (!includeCosts) {
        return res.json({
          valuationMethod: val.valuationMethod,
          totalSubledgerValue: null,
          glInventoryBalance: null,
          varianceAmount: null,
          isReconciled: val.isReconciled,
          items: val.items.map(i => ({
            ...i,
            fifoTotalValue: null,
            fifoWeightedAvgUnitCostBase: null,
            oldestOpenLotCostBase: null,
            latestLandedUnitCostBase: null,
          })),
          lots: val.lots.map(l => ({
            ...l,
            purchaseUnitPrice: null,
            discountAmount: null,
            freightAllocated: null,
            taxAllocated: null,
            otherLandedCost: null,
            landedTotalCost: null,
            landedUnitCostBase: null,
            remainingLedgerValue: null,
          })),
        });
      }
      return res.json(val);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.post('/inventory/migrate-opening-lots', requirePermission('inventory:approve_valuation'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, tx =>
        migrateOpeningStockToFifoLots(tx, auth.companyId, toActor(req), {
          notes: req.body?.notes ?? null,
        })
      );
      return res.status(201).json(result);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.post('/inventory/lots/:id/landed-cost', requirePermission('inventory:approve_valuation'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const lotId = Number(req.params.id);
      if (!Number.isInteger(lotId) || lotId <= 0) {
        return res.status(400).json({ error: 'Invalid inventory lot id' });
      }
      const adjustment = await db.withCompanyDb(auth.companyId, tx =>
        applyLandedCostAdjustment(tx, auth.companyId, toActor(req), {
          lotId,
          adjustmentType: req.body?.adjustmentType || 'other_landed',
          sourceType: String(req.body?.sourceType || 'manual'),
          sourceId: Number(req.body?.sourceId || lotId),
          totalAdjustmentAmount: req.body?.totalAdjustmentAmount ?? 0,
          reason: String(req.body?.reason || ''),
          offsetAccountId: req.body?.offsetAccountId ? Number(req.body.offsetAccountId) : null,
          txnDate: req.body?.txnDate ?? null,
        })
      );
      return res.status(201).json({ adjustment });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Company-wide reorder levels and shortfall summary.
  router.get('/inventory/reorder-levels', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const levels = await db.withCompanyDb(auth.companyId, tx =>
        getReorderLevels(tx, auth.companyId)
      );
      return res.json(levels);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Per-item FIFO cost layers, allocations & cost adjustment ledger.
  router.get('/inventory/:id/lots', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid inventory item id' });
      }
      const includeCosts =
        hasPermission(auth.role, 'reports:read') ||
        hasPermission(auth.role, 'estimates:read_costs') ||
        hasPermission(auth.role, 'inventory:write');
      const raw = await db.withCompanyDb(auth.companyId, tx =>
        getItemFifoLotsAndLedger(tx, auth.companyId, id)
      );
      if (includeCosts) return res.json(raw);
      const redactLot = (l: any) => ({
        ...l,
        purchaseUnitPrice: null,
        discountAmount: null,
        freightAllocated: null,
        taxAllocated: null,
        otherLandedCost: null,
        landedTotalCost: null,
        landedUnitCostBase: null,
        remainingLedgerValue: null,
      });
      return res.json({
        lots: raw.lots.map(redactLot),
        allocations: raw.allocations.map(a => ({
          ...a,
          lotUnitCostBase: null,
          extendedCost: null,
        })),
        costAdjustments: raw.costAdjustments.map(ca => ({
          ...ca,
          totalAdjustmentAmount: null,
          remainingQtyPortion: null,
          consumedQtyPortion: null,
          prevUnitCostBase: null,
          newUnitCostBase: null,
        })),
        oldestOpenLot: raw.oldestOpenLot ? redactLot(raw.oldestOpenLot) : null,
        latestLot: raw.latestLot ? redactLot(raw.latestLot) : null,
        valuationTotal: null,
      });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Unified item details workspace (type-aware, permission-gated).
  router.get('/inventory/:id/workspace', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid inventory item id' });
      }
      const role = auth.role;
      const includeCosts =
        hasPermission(role, 'reports:read') ||
        hasPermission(role, 'estimates:read_costs') ||
        hasPermission(role, 'inventory:write');
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getInventoryItemWorkspace(tx, auth.companyId, id, {
          includeCosts,
          canWrite: hasPermission(role, 'inventory:write'),
          canAdjust: hasPermission(role, 'inventory:adjust'),
          canTransfer: hasPermission(role, 'inventory:transfer'),
          canDamage: hasPermission(role, 'inventory:damage'),
          canOverrideLot: hasPermission(role, 'inventory:override_lot'),
          canApproveValuation: hasPermission(role, 'inventory:approve_valuation'),
          canReadAudit: hasPermission(role, 'audit:read'),
          canReadPurchasing: hasPermission(role, 'bills:read'),
          canReadSales: hasPermission(role, 'invoices:read'),
          canReadProduction: hasPermission(role, 'printing:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Item detail: master record + variants + BOM components + valuation.
  router.get('/inventory/:id', requirePermission('inventory:read'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      // Non-numeric ids (e.g. /inventory/valuation) belong to another router.
      if (!Number.isInteger(id) || id <= 0) return next();
      const detail = await db.withCompanyDb(auth.companyId, tx =>
        getInventoryItemDetail(tx, auth.companyId, id)
      );
      return res.json(detail);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Raw movement audit stream, newest first, paginated.
  router.get('/inventory/:id/movements', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const result = await db.withCompanyDb(auth.companyId, tx =>
        listInventoryMovements(tx, auth.companyId, id, {
          limit: req.query.limit,
          offset: req.query.offset,
          movementType: req.query.movementType as string | undefined,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Running-balance stock ledger using the stored balance_qty/balance_avg_cost.
  router.get('/inventory/:id/ledger', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const ledger = await db.withCompanyDb(auth.companyId, tx =>
        getInventoryLedger(tx, auth.companyId, id)
      );
      return res.json(ledger);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Bill of materials for an item (or optional ?variantId=), with rolled-up unit cost at moving average.
  router.get('/inventory/:id/bom', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const rawVarId = req.query.variantId;
      const variantId =
        rawVarId != null && String(rawVarId).trim() !== ''
          ? Number(rawVarId)
          : null;
      if (variantId !== null && (!Number.isInteger(variantId) || variantId <= 0)) {
        return res.status(400).json({ error: 'Invalid variantId query parameter' });
      }
      const bom = await db.withCompanyDb(auth.companyId, tx =>
        getBom(tx, auth.companyId, id, variantId)
      );
      return res.json(bom);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Actual material consumption across printing jobs.
  router.get('/inventory/:id/consumption', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const consumption = await db.withCompanyDb(auth.companyId, tx =>
        getMaterialConsumption(tx, auth.companyId, id)
      );
      return res.json(consumption);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Journal transactions + damage register tied to this item.
  router.get('/inventory/:id/transactions', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const transactions = await db.withCompanyDb(auth.companyId, tx =>
        getInventoryTransactions(tx, auth.companyId, id)
      );
      return res.json(transactions);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Supplier/purchase history for this item, aggregated per vendor.
  router.get('/inventory/:id/supplier-history', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const history = await db.withCompanyDb(auth.companyId, tx =>
        getSupplierHistory(tx, auth.companyId, id)
      );
      return res.json(history);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // --- Inventory advanced write operations ------------------------------------
  // Each is gated by its own permission so a role can read the catalog and
  // adjust quantities without being able to move stock between locations.

  // Damage / spoilage write-off. Decrements stock and posts the expense.
  router.post('/inventory/:id/damage', requirePermission('inventory:damage'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const idemKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      if (Array.isArray(req.body?.manualLotAllocations) && req.body.manualLotAllocations.length > 0) {
        if (!hasPermission(auth.role, 'inventory:override_lot')) {
          return res.status(403).json({ error: 'Overriding FIFO lot allocation requires the inventory:override_lot permission' });
        }
        if (!String(req.body?.overrideReason || '').trim()) {
          return res.status(400).json({ error: 'overrideReason is required when overriding FIFO lot allocation' });
        }
      }
      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const idem = await checkRouteIdempotency(tx, auth.companyId, 'inventory-damage', idemKey, req.body);
        if (idem.hit) return { replay: true as const, statusCode: idem.statusCode, body: idem.response };
        const result = await recordStockDamage(tx, auth.companyId, toActor(req), id, {
          quantity: req.body?.quantity ?? 0,
          reason: req.body?.reason ?? null,
          reasonCode: req.body?.reasonCode ?? null,
          damageDate: req.body?.damageDate ?? req.body?.date ?? null,
          counterAccountId: req.body?.counterAccountId ?? null,
          unitCost: req.body?.unitCost ?? null,
          idempotencyKey: idemKey,
          jobReference: req.body?.jobReference ?? null,
          scrapType: req.body?.scrapType ?? null,
          location: req.body?.location ?? null,
          manualLotAllocations: Array.isArray(req.body?.manualLotAllocations) ? req.body.manualLotAllocations : null,
          overrideReason: req.body?.overrideReason ?? null,
          approvalRequestId: req.body?.approvalRequestId ?? null,
        });
        if ((result as any).approvalRequired) {
          const body = {
            approvalRequired: true,
            approvalRequest: (result as any).approvalRequest,
            message: 'This damage write-off requires maker-checker approval before it is committed.',
          };
          await saveRouteIdempotency(tx, auth.companyId, 'inventory-damage', idemKey, idem.payloadHash, 202, body, auth.userId);
          return { replay: false as const, statusCode: 202, body };
        }
        const body = { damage: result };
        await saveRouteIdempotency(tx, auth.companyId, 'inventory-damage', idemKey, idem.payloadHash, 201, body, auth.userId);
        return { replay: false as const, statusCode: 201, body };
      });
      return res.status(outcome.statusCode).json(outcome.body);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.post('/inventory/:id/scrap', requirePermission('inventory:damage'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      if (Array.isArray(req.body?.manualLotAllocations) && req.body.manualLotAllocations.length > 0) {
        if (!hasPermission(auth.role, 'inventory:override_lot')) {
          return res.status(403).json({ error: 'Overriding FIFO lot allocation requires the inventory:override_lot permission' });
        }
        if (!String(req.body?.overrideReason || '').trim()) {
          return res.status(400).json({ error: 'overrideReason is required when overriding FIFO lot allocation' });
        }
      }
      const result = await db.withCompanyDb(auth.companyId, tx =>
        recordScrapWriteOff(tx, auth.companyId, toActor(req), {
          itemId: id,
          quantity: req.body?.quantity ?? 0,
          reason: req.body?.reason ?? null,
          reasonCode: req.body?.reasonCode ?? 'scrap',
          jobReference: req.body?.jobReference ?? null,
          damageDate: req.body?.damageDate ?? req.body?.date ?? null,
          location: req.body?.location ?? null,
          manualLotAllocations: Array.isArray(req.body?.manualLotAllocations) ? req.body.manualLotAllocations : null,
          overrideReason: req.body?.overrideReason ?? null,
        })
      );
      return res.status(201).json({ scrap: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Deactivate an item (only when it has no stock and no historical references).
  router.post('/inventory/:id/deactivate', requirePermission('inventory:deactivate'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid inventory item id' });
      const result = await db.withCompanyDb(auth.companyId, tx =>
        deactivateInventoryItem(tx, auth.companyId, toActor(req), id)
      );
      return res.json({ item: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Internal stock transfer between storage locations (stock- and GL-neutral).
  router.post('/inventory/transfer', requirePermission('inventory:transfer'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const idemKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const idem = await checkRouteIdempotency(tx, auth.companyId, 'inventory-transfer', idemKey, req.body);
        if (idem.hit) return { replay: true as const, statusCode: idem.statusCode, body: idem.response };
        const result = await transferStock(tx, auth.companyId, toActor(req), {
          fromLocation: req.body?.fromLocation ?? null,
          toLocation: req.body?.toLocation ?? null,
          transferDate: req.body?.transferDate ?? req.body?.date ?? null,
          notes: req.body?.notes ?? null,
          transferMode: req.body?.transferMode ?? 'direct',
          lines: Array.isArray(req.body?.lines) ? req.body.lines : [],
        });
        const body = { transfer: result };
        await saveRouteIdempotency(tx, auth.companyId, 'inventory-transfer', idemKey, idem.payloadHash, 201, body, auth.userId);
        return { replay: false as const, statusCode: 201, body };
      });
      return res.status(outcome.statusCode).json(outcome.body);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.get('/inventory/transfers', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const status = String(req.query.status || '').trim();
      const rows = await db.withCompanyDb(auth.companyId, async tx => {
        const where = status ? `AND t.status = $2` : '';
        const params: any[] = [auth.companyId];
        if (status) params.push(status);
        const r = await tx.query<any>(
          `SELECT t.id, t.transfer_number, t.transfer_date::text AS transfer_date, t.from_location, t.to_location,
                  t.status, t.transfer_mode, t.dispatched_at, t.received_at, t.notes,
                  t.dispatch_journal_txn_id, t.receive_journal_txn_id,
                  COALESCE((SELECT COUNT(*)::int FROM stock_transfer_lines l WHERE l.company_id = t.company_id AND l.transfer_id = t.id), 0) AS line_count,
                  COALESCE((SELECT SUM(l.quantity)::text FROM stock_transfer_lines l WHERE l.company_id = t.company_id AND l.transfer_id = t.id), '0') AS total_qty,
                  COALESCE((SELECT SUM(COALESCE(l.received_qty,0))::text FROM stock_transfer_lines l WHERE l.company_id = t.company_id AND l.transfer_id = t.id), '0') AS received_qty
             FROM stock_transfers t
            WHERE t.company_id = $1 ${where}
            ORDER BY t.transfer_date DESC, t.id DESC
            LIMIT 200`,
          params
        );
        return r.rows;
      });
      return res.json({ transfers: rows });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.get('/inventory/transfers/:id', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid transfer id' });
      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const tRes = await tx.query<any>(
          `SELECT id, transfer_number, transfer_date::text AS transfer_date, from_location, to_location, status, transfer_mode, dispatched_at, received_at, notes,
                  dispatch_journal_txn_id, receive_journal_txn_id
             FROM stock_transfers WHERE company_id = $1 AND id = $2`,
          [auth.companyId, id]
        );
        if (tRes.rows.length === 0) return null;
        const lRes = await tx.query<any>(
          `SELECT l.id, l.item_id, l.variant_id, l.quantity::text AS quantity, COALESCE(l.received_qty,0)::text AS received_qty, l.unit_cost::text AS unit_cost, l.lot_id,
                  i.sku, i.name AS item_name
             FROM stock_transfer_lines l
             JOIN inventory_items i ON i.company_id = l.company_id AND i.id = l.item_id
            WHERE l.company_id = $1 AND l.transfer_id = $2 ORDER BY l.id ASC`,
          [auth.companyId, id]
        );
        return { ...tRes.rows[0], lines: lRes.rows.map((l: any) => ({ ...l, remaining_qty: String(Number(l.quantity) - Number(l.received_qty)) })) };
      });
      if (!result) return res.status(404).json({ error: 'Transfer not found' });
      return res.json({ transfer: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.post('/inventory/transfers/:id/receive', requirePermission('inventory:transfer'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid transfer id' });
      const result = await db.withCompanyDb(auth.companyId, tx =>
        receiveStockTransfer(tx, auth.companyId, toActor(req), id, req.body || {})
      );
      return res.json({ transfer: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.get('/inventory/lots', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const itemId = req.query.itemId ? Number(req.query.itemId) : undefined;
      const lots = await db.withCompanyDb(auth.companyId, tx => listInventoryLots(tx, auth.companyId, itemId));
      return res.json({ lots });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.post('/inventory/lots', requirePermission('inventory:adjust'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const lot = await db.withCompanyDb(auth.companyId, tx => createInventoryLot(tx, auth.companyId, toActor(req), req.body || {}));
      return res.status(201).json({ lot });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Physical stock counts. Static sub-paths (/locations, /catalog) MUST come before /:id.
  const requireAnyPermission =
    (...perms: Array<Parameters<typeof hasPermission>[1]>) =>
    (req: Request, res: Response, next: NextFunction) => {
      const auth = req.auth;
      if (!auth) return res.status(401).json({ error: 'Authentication required' });
      if (!perms.some(p => hasPermission(auth.role, p))) {
        return res.status(403).json({ error: `Forbidden: requires one of ${perms.join(', ')}` });
      }
      return next();
    };

  router.get(
    '/stock-counts/locations',
    requireAnyPermission('inventory:read', 'inventory:count'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const locations = await db.withCompanyDb(auth.companyId, tx =>
          listStockCountLocations(tx, auth.companyId)
        );
        return res.json({ locations });
      } catch (err) {
        return handleProtectedError(res, err);
      }
    }
  );

  router.get(
    '/stock-counts/catalog',
    requireAnyPermission('inventory:read', 'inventory:count'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const location = typeof req.query.location === 'string' ? req.query.location : null;
        const items = await db.withCompanyDb(auth.companyId, tx =>
          listBlindCountCatalog(tx, auth.companyId, location)
        );
        return res.json({ items });
      } catch (err) {
        return handleProtectedError(res, err);
      }
    }
  );

  router.get(
    '/stock-counts',
    requireAnyPermission('inventory:read', 'inventory:count'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const status = typeof req.query.status === 'string' ? req.query.status : undefined;
        const location = typeof req.query.location === 'string' ? req.query.location : undefined;
        const stockCounts = await db.withCompanyDb(auth.companyId, tx =>
          listStockCounts(tx, auth.companyId, toActor(req), { status, location })
        );
        return res.json({ stockCounts });
      } catch (err) {
        return handleProtectedError(res, err);
      }
    }
  );

  router.get(
    '/stock-counts/:id',
    requireAnyPermission('inventory:read', 'inventory:count'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid stock count id' });
        const stockCount = await db.withCompanyDb(auth.companyId, tx =>
          getStockCountDetail(tx, auth.companyId, toActor(req), id)
        );
        return res.json({ stockCount });
      } catch (err) {
        return handleProtectedError(res, err);
      }
    }
  );

  router.post('/stock-counts', requirePermission('inventory:count'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, tx =>
        createStockCount(tx, auth.companyId, toActor(req), {
          countDate: req.body?.countDate ?? req.body?.date ?? null,
          notes: req.body?.notes ?? null,
          location: req.body?.location ?? null,
          blindCount: Boolean(req.body?.blindCount),
          lines: Array.isArray(req.body?.lines) ? req.body.lines : [],
        })
      );
      return res.status(201).json({ stockCount: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.patch('/stock-counts/:id', requirePermission('inventory:count'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid stock count id' });
      const result = await db.withCompanyDb(auth.companyId, tx =>
        updateStockCountDraft(tx, auth.companyId, toActor(req), id, {
          notes: req.body?.notes,
          lines: Array.isArray(req.body?.lines) ? req.body.lines : undefined,
        })
      );
      return res.json({ stockCount: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.post('/stock-counts/:id/submit', requirePermission('inventory:count'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid stock count id' });
      const result = await db.withCompanyDb(auth.companyId, tx =>
        submitStockCount(tx, auth.companyId, toActor(req), id, req.body?.notes ?? null)
      );
      return res.json({ stockCount: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  router.post(
    '/stock-counts/:id/review',
    requireAnyPermission('approvals:decide', 'inventory:approve_valuation'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid stock count id' });
        const result = await db.withCompanyDb(auth.companyId, tx =>
          reviewStockCount(tx, auth.companyId, toActor(req), id, req.body?.reviewNote ?? req.body?.note ?? null)
        );
        return res.json({ stockCount: result });
      } catch (err) {
        return handleProtectedError(res, err);
      }
    }
  );

  router.post(
    '/stock-counts/:id/recount',
    requireAnyPermission('inventory:count', 'approvals:decide', 'inventory:approve_valuation'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid stock count id' });
        const result = await db.withCompanyDb(auth.companyId, tx =>
          requestStockCountRecount(tx, auth.companyId, toActor(req), id, req.body?.reason ?? null)
        );
        return res.json({ stockCount: result });
      } catch (err) {
        return handleProtectedError(res, err);
      }
    }
  );

  router.post('/stock-counts/:id/post', requirePermission('inventory:count'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid stock count id' });
      const idemKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const idem = await checkRouteIdempotency(tx, auth.companyId, 'stock-count-post', idemKey, req.body);
        if (idem.hit) return { replay: true as const, statusCode: idem.statusCode, body: idem.response };
        const result = await postStockCount(tx, auth.companyId, toActor(req), id, {
          counterAccountId: req.body?.counterAccountId ?? null,
          notes: req.body?.notes ?? null,
          idempotencyKey: idemKey,
          approvalRequestId: req.body?.approvalRequestId ?? null,
        });
        if ((result as any).approvalRequired) {
          const body = {
            approvalRequired: true,
            approvalRequest: (result as any).approvalRequest,
            message: 'This stock count write-off requires maker-checker approval before posting.',
          };
          await saveRouteIdempotency(tx, auth.companyId, 'stock-count-post', idemKey, idem.payloadHash, 202, body, auth.userId);
          return { replay: false as const, statusCode: 202, body };
        }
        const body = { stockCount: result };
        await saveRouteIdempotency(tx, auth.companyId, 'stock-count-post', idemKey, idem.payloadHash, 201, body, auth.userId);
        return { replay: false as const, statusCode: 201, body };
      });
      return res.status(outcome.statusCode).json(outcome.body);
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // 5. Employees (Sensitive fields redacted for Bookkeeper & Read-Only; completely blocked for Accountant & ProductionManager)
  router.get('/employees', requirePermission('employees:read'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const includeSensitive = hasPermission(auth.role, 'employees:read_sensitive');
    const employees = await db.withCompanyDb(auth.companyId, async tx => {
      const r = await tx.query<{
        id: number;
        first_name: string;
        last_name: string;
        job_title: string | null;
        department: string | null;
        email: string | null;
        ssn_last4_masked: string | null;
        hire_date: string | null;
        pay_type: string;
        pay_rate: string;
        pay_frequency: string;
      }>(
        `SELECT id, first_name, last_name, job_title, department, email,
                ssn_last4_masked, hire_date::text AS hire_date, pay_type, pay_rate::text, pay_frequency
           FROM employees
          WHERE is_active = TRUE
          ORDER BY id ASC`
      );
      return r.rows.map(e => {
        const pub = {
          id: Number(e.id),
          firstName: e.first_name,
          lastName: e.last_name,
          jobTitle: e.job_title,
          department: e.department,
          email: e.email,
          hireDate: e.hire_date ? String(e.hire_date).slice(0, 10) : null,
        };
        if (!includeSensitive) return pub;
        return {
          ...pub,
          ssnMasked: e.ssn_last4_masked,
          payType: e.pay_type,
          payRate: e.pay_rate,
          payFrequency: e.pay_frequency,
        };
      });
    });

    return res.json({ companyId: auth.companyId, sensitiveHrIncluded: includeSensitive, employees });
  });

  // Create an employee record (server-owned HR directory).
  router.post('/employees', requirePermission('employees:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const b = req.body || {};
      const firstName = String(b.firstName || b.first_name || '').trim();
      const lastName = String(b.lastName || b.last_name || '').trim();
      if (!firstName || !lastName) {
        return res.status(400).json({ error: 'firstName and lastName are required' });
      }
      const payType = String(b.payType || b.pay_type || 'hourly');
      if (!['hourly', 'salary'].includes(payType)) {
        return res.status(400).json({ error: `Invalid payType '${payType}'` });
      }
      const payFrequency = String(b.payFrequency || b.pay_frequency || 'biweekly');
      if (!['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(payFrequency)) {
        return res.status(400).json({ error: `Invalid payFrequency '${payFrequency}'` });
      }
      const filingStatus = String(b.filingStatus || b.filing_status || 'single');
      if (!['single', 'married', 'head_of_household'].includes(filingStatus)) {
        return res.status(400).json({ error: `Invalid filingStatus '${filingStatus}'` });
      }
      const hireDate = String(b.hireDate || b.hire_date || new Date().toISOString().slice(0, 10));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(hireDate)) {
        return res.status(400).json({ error: 'hireDate must be YYYY-MM-DD' });
      }

      const employee = await db.withCompanyDb(auth.companyId, async tx => {
        const ins = await tx.query<{ id: number }>(
          `INSERT INTO employees (
             company_id, first_name, last_name, job_title, department, email, phone,
             ssn_last4_masked, hire_date, pay_type, pay_rate, pay_frequency,
             filing_status, w4_allowances
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::DATE, $10, $11::NUMERIC(19,4),
                     $12, $13, $14::SMALLINT)
           RETURNING id`,
          [
            auth.companyId,
            firstName,
            lastName,
            b.jobTitle || b.job_title || null,
            b.department || null,
            b.email || null,
            b.phone || null,
            b.ssnLast4Masked || b.ssn_last4_masked || null,
            hireDate,
            payType,
            Number(b.payRate ?? b.pay_rate ?? 0),
            payFrequency,
            filingStatus,
            Number(b.w4Allowances ?? b.w4_allowances ?? 0),
          ]
        );
        const employeeId = Number(ins.rows[0].id);
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'EMPLOYEE_CREATED',
          tableName: 'employees',
          recordId: employeeId,
          newValues: { firstName, lastName, payType, payFrequency, hireDate },
        });
        return { id: employeeId, firstName, lastName };
      });

      return res.status(201).json({ employee });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // Execute a payroll run: recompute amounts server-side and post the journal.
  router.post('/payroll/runs', requirePermission('payroll:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, tx =>
        runPayroll(tx, auth.companyId, toActor(req), {
          payPeriodStart: req.body?.payPeriodStart,
          payPeriodEnd: req.body?.payPeriodEnd,
          payDate: req.body?.payDate,
          bankAccountId: Number(req.body?.bankAccountId),
          items: Array.isArray(req.body?.items) ? req.body.items : [],
          idempotencyKey:
            (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null,
        })
      );
      return res.status(201).json({ run: result });
    } catch (err) {
      return handleProtectedError(res, err);
    }
  });

  // 6. Payroll Runs (Administrator ONLY)
  router.get('/payroll/runs', requirePermission('payroll:read'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const runs = await db.withCompanyDb(auth.companyId, async tx => {
      const r = await tx.query<{
        id: number;
        run_number: string;
        pay_period_start: string;
        pay_period_end: string;
        pay_date: string;
        total_gross: string;
        total_net: string;
        total_employee_taxes: string;
        total_employer_taxes: string;
        status: string;
        journal_txn_id: number | null;
        entry_number: string | null;
        item_count: number;
      }>(
        `SELECT pr.id, pr.run_number,
                pr.pay_period_start::text AS pay_period_start,
                pr.pay_period_end::text   AS pay_period_end,
                pr.pay_date::text         AS pay_date,
                pr.total_gross::text      AS total_gross,
                pr.total_net::text        AS total_net,
                pr.total_employee_taxes::text AS total_employee_taxes,
                pr.total_employer_taxes::text AS total_employer_taxes,
                pr.status, pr.journal_txn_id, jt.entry_number,
                (SELECT COUNT(*) FROM pay_stubs ps
                  WHERE ps.company_id = pr.company_id AND ps.pay_run_id = pr.id)::int AS item_count
           FROM pay_runs pr
           LEFT JOIN journal_transactions jt
             ON jt.company_id = pr.company_id AND jt.id = pr.journal_txn_id
          ORDER BY pr.pay_date DESC`
      );
      const out: any[] = [];
      for (const row of r.rows) {
        const payslips = await listPayslips(tx, auth.companyId, Number(row.id));
        out.push({ ...row, items: payslips });
      }
      return out;
    });
    return res.json({ companyId: auth.companyId, runs });
  });

  // 7. Financial Reports & Audited Exports (Strictly isolated via RLS)
  router.get('/reports/financial', requirePermission('reports:read'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const summary = await db.withCompanyDb(auth.companyId, async tx => {
      const invTotals = await tx.query<{
        invoice_count: string;
        total_revenue: string;
        total_receivable: string;
        total_cost: string;
      }>(
        `SELECT COUNT(*)::text AS invoice_count,
                COALESCE(SUM(subtotal), 0)::NUMERIC(19,4)::text AS total_revenue,
                COALESCE(SUM(balance_due), 0)::NUMERIC(19,4)::text AS total_receivable,
                COALESCE(SUM(total_cost), 0)::NUMERIC(19,4)::text AS total_cost
           FROM invoices
          WHERE status <> 'voided'`
      );
      const acctCount = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM accounts`);
      return {
        ...invTotals.rows[0],
        accountCount: Number(acctCount.rows[0].cnt),
      };
    });

    return res.json({
      companyId: auth.companyId,
      companyName: auth.companyName,
      generatedBy: auth.username,
      summary,
    });
  });

  router.get('/reports/export', requirePermission('reports:export'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const data = await db.withCompanyDb(auth.companyId, async tx => {
      const invoices = await tx.query<{
        invoice_number: string;
        invoice_date: string;
        status: string;
        subtotal: string;
        tax_amount: string;
        total: string;
        balance_due: string;
      }>(
        `SELECT invoice_number, invoice_date::text, status, subtotal::text,
                tax_amount::text, total::text, balance_due::text
           FROM invoices
          ORDER BY id ASC`
      );
      await writeAuditLog(tx, {
        companyId: auth.companyId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'REPORT_EXPORTED',
        tableName: 'invoices',
        recordId: auth.companyId,
        newValues: { format: 'csv', rowCount: invoices.rows.length },
      });
      return invoices.rows;
    });

    const csvLines = [
      'invoice_number,invoice_date,status,subtotal,tax_amount,total,balance_due',
      ...data.map(
        r => `${r.invoice_number},${r.invoice_date},${r.status},${r.subtotal},${r.tax_amount},${r.total},${r.balance_due}`
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="company-${auth.companyId}-ledger-export.csv"`);
    return res.send(csvLines.join('\n'));
  });

  // 8. Protected Company-Isolated Attachments (Upload & IDOR-safe Download)
  router.post('/attachments', requirePermission('attachments:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const originalName = path.basename(String(req.body?.fileName || 'document.txt')).slice(0, 200);
    const contentType = String(req.body?.contentType || 'text/plain').slice(0, 100);
    const entityType = String(req.body?.entityType || 'invoice').slice(0, 60);
    const entityId = Number(req.body?.entityId || 1);
    const contentBase64 = String(req.body?.contentBase64 || '');
    const contentText = req.body?.contentText !== undefined ? String(req.body.contentText) : null;
    const notes = req.body?.notes ? String(req.body.notes).slice(0, 1000) : null;

    const buffer =
      contentText !== null
        ? Buffer.from(contentText, 'utf8')
        : Buffer.from(contentBase64, 'base64');

    if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: 'Attachment content must be between 1 byte and 5MB' });
    }

    // Reject content whose magic bytes do not match the declared type (defends
    // against content-sniffing / stored-XSS via mislabelled uploads).
    const declared = contentType.toLowerCase();
    const isPdf = buffer.length >= 4 && buffer.toString('ascii', 0, 4) === '%PDF';
    const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG';
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (declared === 'application/pdf' && !isPdf) {
      return res.status(400).json({ error: 'File content is not a valid PDF' });
    }
    if (declared === 'image/png' && !isPng) {
      return res.status(400).json({ error: 'File content is not a valid PNG' });
    }
    if ((declared === 'image/jpeg' || declared === 'image/jpg') && !isJpeg) {
      return res.status(400).json({ error: 'File content is not a valid JPEG' });
    }

    const sha = crypto.createHash('sha256').update(buffer).digest('hex');
    const storageKey = `company_${auth.companyId}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const runVersionedUpload = async () => {
      const stored = await storeCompanyFile({
        config: db.config,
        companyId: auth.companyId,
        storageKey,
        buffer,
        contentType,
      });

      try {
        return await db.withCompanyDb(auth.companyId, async tx => {
          await assertStorageQuota(tx, auth.companyId, buffer.length);
          const fRes = await tx.query<{ id: number }>(
            `INSERT INTO stored_files (
               company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id`,
            [auth.companyId, stored.storageKind, originalName, contentType, buffer.length, sha, storageKey, auth.userId]
          );
          const fileId = Number(fRes.rows[0].id);

          // Versioning: a new upload either starts a fresh version chain (v1) or
          // supersedes an existing attachment (v = parent + 1, parent no longer
          // current). This makes listDocumentVersions meaningful.
          const supersedesId = Number(req.body?.supersedesAttachmentId || 0);
          let versionNo = 1;
          let supersedesAttachmentId: number | null = null;
          if (Number.isInteger(supersedesId) && supersedesId > 0) {
            const parentRes = await tx.query<{ version_no: number }>(
              `SELECT version_no FROM attachments WHERE company_id = $1 AND id = $2`,
              [auth.companyId, supersedesId]
            );
            if (parentRes.rows.length > 0) {
              versionNo = Number(parentRes.rows[0].version_no || 1) + 1;
              supersedesAttachmentId = supersedesId;
              await tx.query(
                `UPDATE attachments SET is_current = FALSE WHERE company_id = $1 AND id = $2`,
                [auth.companyId, supersedesId]
              );
            }
          }

          const attRes = await tx.query<{ id: number }>(
            `INSERT INTO attachments (company_id, stored_file_id, entity_type, entity_id, notes, version_no, is_current, supersedes_attachment_id)
             VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7) RETURNING id`,
            [auth.companyId, fileId, entityType, entityId, notes, versionNo, supersedesAttachmentId]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'ATTACHMENT_UPLOADED',
            tableName: 'attachments',
            recordId: Number(attRes.rows[0].id),
            newValues: { originalName, entityType, entityId, sizeBytes: buffer.length, notes },
          });

          return { attachmentId: Number(attRes.rows[0].id), fileId, originalName, sha256: sha, notes };
        });
      } catch (dbErr) {
        if (stored.storageKind === 'local') {
          const { deleteCompanyFile } = await import('../services/fileVault.ts');
          await deleteCompanyFile({
            config: db.config,
            attachmentsDir: db.config.attachmentsDir,
            companyId: auth.companyId,
            storageKey,
            storageKind: 'local',
          }).catch(() => undefined);
        }
        throw dbErr;
      }
    };

    const record = db.runWithAttachmentBarrier
      ? await db.runWithAttachmentBarrier(runVersionedUpload)
      : await runVersionedUpload();

    return res.status(201).json({ attachment: record });
  });

  router.get(
    '/attachments/:id/download',
    requirePermission('attachments:read'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const attachmentId = Number(req.params.id);
      if (!Number.isInteger(attachmentId) || attachmentId <= 0) {
        return res.status(400).json({ error: 'Invalid attachment id' });
      }

      const fileRow = await db.withCompanyDb(auth.companyId, async tx => {
        const r = await tx.query<{
          id: number;
          company_id: number;
          original_name: string;
          content_type: string;
          storage_key: string;
          storage_kind: string;
        }>(
          `SELECT a.id, a.company_id, f.original_name, f.content_type, f.storage_key, f.storage_kind
             FROM attachments a
             JOIN stored_files f ON f.company_id = a.company_id AND f.id = a.stored_file_id
            WHERE a.id = $1
            LIMIT 1`,
          [attachmentId]
        );
        return r.rows[0] || null;
      });

      if (!fileRow) {
        return res.status(404).json({ error: 'Attachment not found in active company' });
      }

      const fileBuffer = await loadCompanyFileBuffer({
        config: db.config,
        companyId: auth.companyId,
        storageKey: fileRow.storage_key,
        storageKind: fileRow.storage_kind,
      });
      if (!fileBuffer) {
        return res.status(404).json({ error: 'Attachment payload missing from company vault' });
      }

      res.setHeader('Content-Type', fileRow.content_type);
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(fileRow.original_name)}"`);
      return res.send(fileBuffer);
    }
  );

  return router;
}
