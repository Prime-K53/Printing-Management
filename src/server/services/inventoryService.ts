import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, postJournalEntry, type ActorContext } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { formatDecimal6, generateSkuCode, parseDecimal6 } from './commercialHelpers.ts';
import {
  calcInventoryUnitCostFromPurchase6,
  calcPurchaseUnitCostFromInventory6,
  calcWeightedAvgInventoryUnitCost6,
  convertPurchaseToInventoryQty6,
  mulRound6,
  resolveRawMaterialUsageUnitCost6,
  round6To4,
  scale4To6,
} from '../../shared/costingMath.ts';
import {
  refreshAffectedBomParentsForMaterial,
  syncBomParentUnitCost,
  syncVariantBomUnitCost,
  validateConversionFactorOrThrow,
  validateNonNegativeCostOrThrow,
} from './costingService.ts';
import { writeAuditLog } from '../audit.ts';
import {
  consumeApprovalRequest,
  evaluateApprovalGate,
  type ApprovalRequestRow,
} from './approvalService.ts';
import { allocateFifoForIssue, createLotOnReceipt } from './fifoLotService.ts';
import { normalizeItemImageUrl } from '../../shared/itemPicture.ts';

/**
 * Server-side inventory master data and perpetual-inventory adjustments.
 *
 * The browser used to mutate `on_hand` locally and fake the corresponding
 * balance-sheet entry. Both now happen here, inside one transaction, so the
 * stock ledger and the general ledger can never disagree.
 */

export interface AdjustInventoryInput {
  adjustmentQty: string | number;
  quantityUnit?: 'inventory' | 'purchase' | null;
  reason?: string | null;
  adjustmentDate?: string | null;
  /** Optional counter account for the value of the adjustment. */
  counterAccountId?: number | null;
  unitCost?: string | number | null;
  idempotencyKey?: string | null;
  /**
   * For shrinkage write-offs: an approved maker-checker request that authorises
   * this write-off. Required when the company's `inventory_writeoff` approval
   * policy is enabled and the write-off value meets its threshold.
   */
  approvalRequestId?: number | null;
  /** Storage location the adjustment applies to (defaults to the item's). */
  location?: string | null;
  /** Permission-controlled manual FIFO lot override; requires overrideReason. */
  manualLotAllocations?: Array<{ lotId: number; qty?: string | number; quantityBase?: string | number }> | null;
  overrideReason?: string | null;
}

/**
 * Result of an inventory adjustment.
 *
 * A shrinkage write-off that requires maker-checker approval returns
 * `approvalRequired: true` WITHOUT posting the journal or changing stock; the
 * pending approval request is committed and the caller answers 202. Once the
 * request is approved, the caller re-submits with `approvalRequestId` and the
 * adjustment completes normally.
 */
export type AdjustInventoryResult =
  | {
      approvalRequired: true;
      approvalRequest: ApprovalRequestRow | null;
      itemId: number;
      sku: string;
    }
  | {
      approvalRequired?: false;
      adjustmentId: number;
      itemId: number;
      sku: string;
      name: string;
      quantityDelta: string;
      onHandBefore: string;
      onHandAfter: string;
      unitCost: string;
      value: string;
      counterAccountId: number;
      journalTransactionId: number;
      entryNumber: string;
      idempotentReplay: boolean;
    };

function parseQuantity(value: string | number): bigint {
  const scaled = parseDecimal4(value);
  if (scaled === 0n) {
    throw new AccountingError(400, 'Adjustment quantity must not be zero', 'INVALID_ADJUSTMENT_QTY');
  }
  return scaled;
}

function assertIsoDate(value: string | null | undefined, fallback: string): string {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new AccountingError(400, 'adjustmentDate must be YYYY-MM-DD', 'INVALID_DATE');
  }
  return raw;
}

/**
 * Resolve the account that absorbs the value of a stock adjustment.
 *
 * A decrease (shrinkage / write-off) is an expense; an increase (found stock /
 * correction) is other income. An explicit `counterAccountId` always wins.
 */
export async function resolveCounterAccountId(
  tx: Transaction,
  companyId: number,
  direction: 1 | -1,
  explicitAccountId?: number | null
): Promise<number> {
  if (explicitAccountId) {
    const acc = await tx.query<{ id: number; account_type: string }>(
      `SELECT id, account_type FROM accounts
        WHERE company_id = $1 AND id = $2 AND is_active = TRUE`,
      [companyId, Number(explicitAccountId)]
    );
    if (acc.rows.length === 0) {
      throw new AccountingError(400, 'Counter account not found in active company', 'COUNTER_ACCOUNT_NOT_FOUND');
    }
    return Number(acc.rows[0].id);
  }

  const preferred =
    direction === -1
      ? `code IN ('5900', '5990', '5910') OR code LIKE '59%'`
      : `code IN ('4900', '4990', '4950') OR code LIKE '49%'`;

  const preferredTypes =
    direction === -1
      ? `account_type IN ('Expense', 'OtherExpense')`
      : `account_type IN ('OtherIncome')`;

  const first = await tx.query<{ id: number }>(
    `SELECT id FROM accounts
      WHERE company_id = $1 AND is_active = TRUE AND (${preferredTypes})
      ORDER BY CASE WHEN ${preferred} THEN 0 ELSE 1 END, code NULLS LAST, id
      LIMIT 1`,
    [companyId]
  );
  if (first.rows.length > 0) return Number(first.rows[0].id);

  const fallback = await tx.query<{ id: number }>(
    `SELECT id FROM accounts
      WHERE company_id = $1 AND is_active = TRUE AND account_type IN ('Expense', 'OtherExpense', 'OtherIncome')
      ORDER BY id LIMIT 1`,
    [companyId]
  );
  if (fallback.rows.length > 0) return Number(fallback.rows[0].id);

  throw new AccountingError(
    400,
    'No counter account is available to record the inventory adjustment. Set up an expense or other-income account first, or pass counterAccountId.',
    'NO_COUNTER_ACCOUNT'
  );
}

export async function adjustInventoryStock(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  input: AdjustInventoryInput
): Promise<AdjustInventoryResult> {
  const id = Number(itemId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(400, 'Invalid inventory item id', 'INVALID_ITEM_ID');
  }

  const today = new Date().toISOString().slice(0, 10);
  const adjDate = assertIsoDate(input.adjustmentDate, today);

  const itemRes = await tx.query<{
    id: number;
    sku: string;
    name: string;
    item_type: string;
    purchase_unit_cost: string;
    unit_cost: string;
    avg_cost: string;
    conversion_factor: string;
    on_hand: string;
    asset_account_id: number;
    location: string | null;
  }>(
    `SELECT id, sku, name, item_type,
            COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
            unit_cost::text, avg_cost::text,
            COALESCE(conversion_factor, 1)::text AS conversion_factor,
            on_hand::text, asset_account_id, location
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, id]
  );
  if (itemRes.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found in active company', 'ITEM_NOT_FOUND');
  }
  const item = itemRes.rows[0];

  if (!['raw_material', 'stationery'].includes(item.item_type)) {
    throw new AccountingError(
      400,
      `Only stocked items (raw material or stationery) can be adjusted. "${item.name}" is not a stocked item.`,
      'ITEM_NOT_STOCKED'
    );
  }

  const cf6 = parseDecimal6(item.conversion_factor || '1');
  const safeCf6 = cf6 > 0n ? cf6 : 1_000_000n;
  const rawInputQty6 = parseDecimal6(input.adjustmentQty);
  if (rawInputQty6 === 0n) {
    throw new AccountingError(400, 'Adjustment quantity must not be zero', 'INVALID_ADJUSTMENT_QTY');
  }
  const isPurchaseUnit = input.quantityUnit === 'purchase';
  const delta6 = isPurchaseUnit ? convertPurchaseToInventoryQty6(rawInputQty6, safeCf6) : rawInputQty6;
  const delta4 = round6To4(delta6);
  if (delta6 === 0n) {
    throw new AccountingError(400, 'Adjustment quantity must not be zero', 'INVALID_ADJUSTMENT_QTY');
  }

  const prevOnHand6 = parseDecimal6(item.on_hand);
  const nextOnHand6 = prevOnHand6 + delta6;
  const nextOnHand4 = round6To4(nextOnHand6);
  if (nextOnHand6 < 0n) {
    throw new AccountingError(
      409,
      `Adjustment would take "${item.name}" below zero on hand (current ${item.on_hand})`,
      'NEGATIVE_STOCK'
    );
  }

  const currentAuthoritativeUsageCost6 = resolveRawMaterialUsageUnitCost6({
    avgCost6: parseDecimal6(item.avg_cost || '0'),
    purchaseUnitCost6: parseDecimal6(item.purchase_unit_cost || '0'),
    unitCost6: parseDecimal6(item.unit_cost || '0'),
    conversionFactor6: safeCf6,
  });

  // Unit cost: if caller passes unitCost alongside quantityUnit === 'purchase', divide by conversionFactor
  let unitCost6: bigint;
  if (input.unitCost !== undefined && input.unitCost !== null) {
    const rawCost6 = validateNonNegativeCostOrThrow(input.unitCost, 'unitCost');
    unitCost6 = isPurchaseUnit ? calcInventoryUnitCostFromPurchase6(rawCost6, safeCf6) : rawCost6;
  } else {
    unitCost6 = currentAuthoritativeUsageCost6;
  }

  const value4 = round6To4(mulRound6(delta6, unitCost6));
  if (value4 === 0n) {
    throw new AccountingError(400, 'Adjustment has no monetary value', 'ZERO_VALUE_ADJUSTMENT');
  }
  // Journal lines must carry positive debit/credit magnitudes regardless of the
  // adjustment direction; `value4` itself is signed (negative for a write-off).
  const absValue4 = value4 < 0n ? -value4 : value4;

  const direction: 1 | -1 = delta6 > 0n ? 1 : -1;
  const counterAccountId = await resolveCounterAccountId(
    tx,
    companyId,
    direction,
    input.counterAccountId
  );

  const reason = String(input.reason || '').trim() || 'Manual stock adjustment';
  const description = `Inventory adjustment — ${item.sku} ${item.name} (${delta6 > 0n ? '+' : ''}${formatDecimal4(delta4)})`;

  // Maker-checker gate for shrinkage write-offs (D-2).
  let approvalRequestId: number | null = input.approvalRequestId ?? null;
  if (direction === -1) {
    const gate = await evaluateApprovalGate(tx, companyId, actor, {
      actionType: 'inventory_writeoff',
      entityType: 'inventory_item',
      amount: value4 < 0n ? -value4 : value4,
      businessDate: adjDate,
      payload: {
        itemId: id,
        sku: item.sku,
        quantityDelta: formatDecimal4(delta4),
        unitCost: formatDecimal4(round6To4(unitCost6)),
        reason,
      },
      approvalRequestId: input.approvalRequestId ?? null,
      idempotencyKey: input.idempotencyKey || null,
    });
    if (gate.requiresApproval) {
      return {
        approvalRequired: true,
        approvalRequest: gate.request,
        itemId: id,
        sku: item.sku,
      };
    }
    approvalRequestId = gate.request?.id ?? approvalRequestId;
  }

  // A decrease is a FIFO stock issue: the authoritative cost comes from the
  // oldest open lots, not from the item's current average cost.
  let effectiveUnitCost6 = unitCost6;
  let effectiveValue4 = value4;
  let fifoAllocations: Array<{ lotId: number; qty: string }> = [];
  if (direction === -1) {
    const allocation = await allocateFifoForIssue(tx, companyId, actor, {
      itemId: id,
      quantityBase: formatDecimal6(-delta6),
      sourceType: 'inventory_adjustment',
      sourceId: id,
      location: input.location || item.location,
      manualLotAllocations: input.manualLotAllocations,
      overrideReason: input.overrideReason,
    });
    effectiveUnitCost6 = parseDecimal6(allocation.unitCostBase);
    effectiveValue4 = round6To4(mulRound6(delta6, effectiveUnitCost6));
    fifoAllocations = allocation.allocations.map(a => ({ lotId: a.lotId, qty: a.qtyBase }));
  }
  const effectiveAbsValue4 = effectiveValue4 < 0n ? -effectiveValue4 : effectiveValue4;

  const posted = await postJournalEntry(tx, companyId, actor, {
    txnDate: adjDate,
    description,
    memo: reason,
    reference: item.sku,
    sourceType: 'inventory_adjustment',
    sourceId: id,
    idempotencyKey: input.idempotencyKey || null,
    lines:
      direction === 1
        ? [
            { accountId: Number(item.asset_account_id), debit: formatDecimal4(effectiveAbsValue4), description },
            { accountId: counterAccountId, credit: formatDecimal4(effectiveAbsValue4), description: 'Inventory gain (found stock)' },
          ]
        : [
            { accountId: Number(item.asset_account_id), credit: formatDecimal4(effectiveAbsValue4), description },
            { accountId: counterAccountId, debit: formatDecimal4(effectiveAbsValue4), description: 'Inventory shrinkage / write-off' },
          ],
  });

  const nextAvg6 =
    direction === 1
      ? calcWeightedAvgInventoryUnitCost6({
          currentQty6: prevOnHand6,
          currentAvgCost6: currentAuthoritativeUsageCost6,
          receivedQty6: delta6,
          receivedTotalCost6: scale4To6(effectiveAbsValue4),
        })
      : parseDecimal6(item.avg_cost || '0') > 0n
        ? parseDecimal6(item.avg_cost)
        : effectiveUnitCost6;

  await tx.query(
    `UPDATE inventory_items
        SET on_hand = $3::NUMERIC(19,6),
            avg_cost = $4::NUMERIC(19,6),
            unit_cost = CASE WHEN $5::NUMERIC(19,6) > 0 AND unit_cost = 0 THEN $5::NUMERIC(19,6) ELSE unit_cost END
      WHERE company_id = $1 AND id = $2`,
    [companyId, id, formatDecimal6(nextOnHand6), formatDecimal6(nextAvg6), formatDecimal6(effectiveUnitCost6)]
  );

  // Keep the per-location balance in sync with on_hand (G1): apply the same
  // delta to the item's home location, creating the row if it does not exist.
  {
    const loc = item.location || 'Main';
    const balRes = await tx.query<{ id: number; qty: string }>(
      `SELECT id, qty::text FROM stock_balances
        WHERE company_id = $1 AND item_id = $2 AND variant_id IS NULL AND lower(location) = lower($3)
        FOR UPDATE`,
      [companyId, id, loc]
    );
    if (balRes.rows.length > 0) {
      const newBal = parseDecimal4(balRes.rows[0].qty) + delta4;
      await tx.query(
        `UPDATE stock_balances SET qty = $3::NUMERIC(19,6), updated_at = now()
          WHERE company_id = $1 AND id = $2`,
        [companyId, balRes.rows[0].id, formatDecimal4(newBal < 0n ? 0n : newBal)]
      );
    } else {
      const newBal = nextOnHand4 < 0n ? 0n : nextOnHand4;
      await tx.query(
        `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty, updated_at)
         VALUES ($1, $2, NULL, $3, $4::NUMERIC(19,6), now())`,
        [companyId, id, loc, formatDecimal4(newBal)]
      );
    }
  }

  await tx.query(
    `INSERT INTO inventory_movements (
       company_id, item_id, movement_type, quantity_delta, unit_cost,
       balance_qty, balance_avg_cost, source_type, source_id
     ) VALUES ($1, $2, 'adjustment', $3::NUMERIC(19,6), $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,6), 'inventory_adjustment', $7)`,
    [
      companyId,
      id,
      formatDecimal6(delta6),
      formatDecimal6(effectiveUnitCost6),
      formatDecimal6(nextOnHand6),
      formatDecimal6(nextAvg6),
      posted.transaction.id,
    ]
  );

  await refreshAffectedBomParentsForMaterial(tx, companyId, id);

  const adjIns = await tx.query<{ id: number }>(
    `INSERT INTO inventory_adjustments (company_id, adj_date, memo, journal_txn_id, created_by)
     VALUES ($1, $2::DATE, $3, $4, $5)
     RETURNING id`,
    [companyId, adjDate, reason, posted.transaction.id, actor.userId]
  );

  // An increase creates a new costed adjustment lot; its original cost is the
  // staff-approved adjustment unit cost, never a later replacement price.
  if (direction === 1) {
    await createLotOnReceipt(tx, companyId, actor, {
      itemId: id,
      quantityBase: formatDecimal6(delta6),
      landedTotalCost: formatDecimal4(effectiveValue4),
      unitCostBase: formatDecimal6(effectiveUnitCost6),
      sourceType: 'inventory_adjustment',
      sourceId: Number(adjIns.rows[0].id),
      location: input.location || item.location || 'Main',
      notes: reason,
    });
  }

  if (approvalRequestId) {
    await consumeApprovalRequest(
      tx,
      companyId,
      actor,
      approvalRequestId,
      'inventory_adjustment',
      Number(adjIns.rows[0].id)
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVENTORY_ADJUSTED',
    tableName: 'inventory_items',
    recordId: id,
    newValues: {
      sku: item.sku,
      quantityDelta: formatDecimal4(delta4),
      onHandBefore: item.on_hand,
      onHandAfter: formatDecimal4(nextOnHand4),
      value: formatDecimal4(effectiveValue4),
      reason,
      journalTransactionId: posted.transaction.id,
      fifoAllocations,
    },
  });

  return {
    adjustmentId: Number(adjIns.rows[0].id),
    itemId: id,
    sku: item.sku,
    name: item.name,
    quantityDelta: formatDecimal4(delta4),
    onHandBefore: item.on_hand,
    onHandAfter: formatDecimal4(nextOnHand4),
    unitCost: formatDecimal4(round6To4(effectiveUnitCost6)),
    value: formatDecimal4(effectiveValue4),
    counterAccountId,
    journalTransactionId: posted.transaction.id,
    entryNumber: posted.transaction.entryNumber,
    idempotentReplay: posted.idempotentReplay,
  };
}

export interface UpdateInventoryItemInput {
  sku?: string | null;
  name?: string;
  description?: string | null;
  reorderPoint?: string | number | null;
  purchaseUnitCost?: string | number | null;
  unitCost?: string | number | null;
  costBasis?: 'purchase' | 'usage' | null;
  salesPrice?: string | number | null;
  purchaseUnit?: string | null;
  usageUnit?: string | null;
  conversionFactor?: string | number | null;
  barcode?: string | null;
  cogsAccountId?: number | null;
  incomeAccountId?: number | null;
  assetAccountId?: number | null;
  isStockManaged?: boolean;
  imageUrl?: string | null;
}

export async function updateInventoryItem(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  input: UpdateInventoryItemInput
) {
  const id = Number(itemId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(400, 'Invalid inventory item id', 'INVALID_ITEM_ID');
  }

  const current = await tx.query<Record<string, any>>(
    `SELECT id, sku, name, description, image_url,
            COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
            unit_cost::text, avg_cost::text, sales_price::text,
            on_hand::text, reorder_point::text, purchase_unit, usage_unit,
            conversion_factor::text, item_type, barcode,
            cogs_account_id, income_account_id, asset_account_id
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, id]
  );
  if (current.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found in active company', 'ITEM_NOT_FOUND');
  }
  const item = current.rows[0];

  const name = input.name === undefined ? item.name : String(input.name).trim();
  if (!name) throw new AccountingError(400, 'Item name is required', 'NAME_REQUIRED');

  // SKU is the item's business identifier, so it is renameable but must stay
  // unique within the company (enforced by uq_inventory_items_company_sku_lower).
  const sku =
    input.sku === undefined || input.sku === null ? item.sku : String(input.sku).trim();
  if (!sku) throw new AccountingError(400, 'SKU is required', 'SKU_REQUIRED');
  if (sku.length > 64) {
    throw new AccountingError(400, 'SKU must be 64 characters or fewer', 'INVALID_SKU');
  }
  if (sku.toLowerCase() !== String(item.sku).toLowerCase()) {
    const clash = await tx.query<{ id: number }>(
      `SELECT id FROM inventory_items
        WHERE company_id = $1 AND LOWER(sku) = LOWER($2) AND id <> $3
        LIMIT 1`,
      [companyId, sku, id]
    );
    if (clash.rows.length > 0) {
      throw new AccountingError(
        409,
        `SKU "${sku}" is already used by another item in this company`,
        'DUPLICATE_SKU'
      );
    }
  }

  const description = input.description === undefined ? item.description : input.description;
  const reorderPoint =
    input.reorderPoint === undefined || input.reorderPoint === null
      ? item.reorder_point
      : formatDecimal6(parseDecimal6(input.reorderPoint));
  const purchaseUnit = input.purchaseUnit === undefined ? item.purchase_unit : String(input.purchaseUnit || '').trim() || item.purchase_unit;
  const usageUnit = input.usageUnit === undefined ? item.usage_unit : String(input.usageUnit || '').trim() || item.usage_unit;
  const cf6 =
    input.conversionFactor === undefined || input.conversionFactor === null
      ? validateConversionFactorOrThrow(item.conversion_factor, 'conversionFactor')
      : validateConversionFactorOrThrow(input.conversionFactor, 'conversionFactor');
  const conversionFactor = formatDecimal6(cf6);

  const isRawMaterial = item.item_type === 'raw_material';
  const supportsUnitConversion = isRawMaterial || item.item_type === 'stationery';
  let purchaseUnitCost6 = parseDecimal6(item.purchase_unit_cost || '0');
  let usageUnitCost6 = parseDecimal6(item.unit_cost || '0');
  const prevAvgCost6 = parseDecimal6(item.avg_cost || '0');
  const hasPurchaseCostInput = input.purchaseUnitCost !== undefined && input.purchaseUnitCost !== null;
  const hasUnitCostInput = input.unitCost !== undefined && input.unitCost !== null;

  if (supportsUnitConversion) {
    if (hasPurchaseCostInput) {
      purchaseUnitCost6 = validateNonNegativeCostOrThrow(input.purchaseUnitCost, 'purchaseUnitCost');
      usageUnitCost6 = calcInventoryUnitCostFromPurchase6(purchaseUnitCost6, cf6);
    } else if (hasUnitCostInput) {
      const provided6 = validateNonNegativeCostOrThrow(input.unitCost, 'unitCost');
      const useUsageBasis = isRawMaterial
        ? input.costBasis === 'usage'
        : input.costBasis !== 'purchase';
      if (useUsageBasis) {
        usageUnitCost6 = provided6;
        purchaseUnitCost6 = calcPurchaseUnitCostFromInventory6(provided6, cf6);
      } else {
        purchaseUnitCost6 = provided6;
        usageUnitCost6 = calcInventoryUnitCostFromPurchase6(purchaseUnitCost6, cf6);
      }
    } else if (input.conversionFactor !== undefined && input.conversionFactor !== null) {
      // Recalculate usage/retail cost whenever conversionFactor changes
      if (purchaseUnitCost6 > 0n) {
        usageUnitCost6 = calcInventoryUnitCostFromPurchase6(purchaseUnitCost6, cf6);
      }
    }
  } else {
    if (hasPurchaseCostInput) {
      purchaseUnitCost6 = validateNonNegativeCostOrThrow(input.purchaseUnitCost, 'purchaseUnitCost');
    }
    if (hasUnitCostInput) {
      usageUnitCost6 = validateNonNegativeCostOrThrow(input.unitCost, 'unitCost');
      if (!hasPurchaseCostInput) {
        purchaseUnitCost6 = calcPurchaseUnitCostFromInventory6(usageUnitCost6, cf6);
      }
    } else if (hasPurchaseCostInput) {
      usageUnitCost6 = calcInventoryUnitCostFromPurchase6(purchaseUnitCost6, cf6);
    }
  }

  // Only sync avg_cost from master edit when no weighted-average stock ledger receipts exist
  // (or stock on hand is 0), so real warehouse moving-average valuation & GL 1200 remain exact.
  let nextAvgCost6 = prevAvgCost6;
  if (supportsUnitConversion && (hasPurchaseCostInput || hasUnitCostInput || input.conversionFactor !== undefined)) {
    const movCnt = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM inventory_movements
        WHERE company_id = $1
          AND item_id = $2
          AND movement_type IN ('purchase', 'adjustment', 'initial', 'opening')`,
      [companyId, id]
    );
    const hasLedgerReceipts = Number(movCnt.rows[0]?.cnt || '0') > 0;
    const onHand6 = parseDecimal6(item.on_hand || '0');
    if (onHand6 === 0n || !hasLedgerReceipts) {
      nextAvgCost6 = usageUnitCost6;
    }
  }

  const unitCost = formatDecimal6(usageUnitCost6);
  const purchaseUnitCost = formatDecimal6(purchaseUnitCost6);
  const avgCost = formatDecimal6(nextAvgCost6);

  const salesPrice =
    input.salesPrice === undefined || input.salesPrice === null
      ? item.sales_price
      : formatDecimal4(parseDecimal4(input.salesPrice));

  if (isRawMaterial && parseDecimal4(salesPrice) !== 0n) {
    throw new AccountingError(
      400,
      'Raw materials cannot carry a customer selling price',
      'RAW_MATERIAL_NOT_FOR_SALE'
    );
  }

  // Barcode handling
  let barcode: string | null = null;
  if (input.barcode === undefined) {
    barcode = item.barcode;
  } else if (input.barcode === null || input.barcode === '') {
    barcode = null;
  } else {
    barcode = String(input.barcode).trim();
    if (barcode) {
      const barcodeRes = await tx.query<{ id: number }>(
        `SELECT id FROM inventory_items WHERE company_id = $1 AND barcode = $2 AND id <> $3 LIMIT 1`,
        [companyId, barcode, id]
      );
      if (barcodeRes.rows.length > 0) {
        throw new AccountingError(
          409,
          `Barcode "${barcode}" is already used by another item in this company`,
          'DUPLICATE_BARCODE'
        );
      }
    }
  }

  const resolveAccount = async (
    provided: number | null | undefined,
    current: number | null,
    label: string
  ): Promise<number | null> => {
    if (provided === undefined || provided === null) return current ?? null;
    const aid = Number(provided);
    if (!Number.isInteger(aid) || aid <= 0) {
      throw new AccountingError(400, `${label} is invalid`, 'INVALID_ACCOUNT');
    }
    const r = await tx.query<{ id: number }>(
      `SELECT id FROM accounts WHERE company_id = $1 AND id = $2 AND is_active = TRUE LIMIT 1`,
      [companyId, aid]
    );
    if (r.rows.length === 0) {
      throw new AccountingError(400, `${label} not found in active company`, 'ACCOUNT_NOT_FOUND');
    }
    return aid;
  };
  const cogsAccountId = await resolveAccount(input.cogsAccountId, item.cogs_account_id ?? null, 'COGS account');
  const incomeAccountId = await resolveAccount(input.incomeAccountId, item.income_account_id ?? null, 'Income account');
  const assetAccountId = await resolveAccount(input.assetAccountId, item.asset_account_id ?? null, 'Asset account');

  const isStockManaged =
    input.isStockManaged === undefined
      ? Boolean(item.is_stock_managed ?? ['raw_material', 'stationery'].includes(item.item_type))
      : Boolean(input.isStockManaged);

  let nextImageUrl: string | null = item.image_url ?? null;
  if (input.imageUrl !== undefined) {
    try {
      nextImageUrl = normalizeItemImageUrl(input.imageUrl);
    } catch (imgErr: any) {
      throw new AccountingError(400, imgErr?.message || 'Invalid item picture', 'INVALID_ITEM_IMAGE');
    }
  }

  const updated = await tx.query<Record<string, any>>(
    `UPDATE inventory_items
        SET is_stock_managed = $18,
            image_url = $19,
            sku = $11,
            name = $3,
            description = $4,
            reorder_point = $5::NUMERIC(19,6),
            purchase_unit_cost = $16::NUMERIC(19,6),
            unit_cost = $6::NUMERIC(19,6),
            avg_cost = $17::NUMERIC(19,6),
            sales_price = $7::NUMERIC(19,4),
            purchase_unit = $8,
            usage_unit = $9,
            conversion_factor = $10::NUMERIC(19,6),
            barcode = $12,
            cogs_account_id = $13,
            income_account_id = $14,
            asset_account_id = $15,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING id, sku, name, description, image_url, purchase_unit_cost::text, unit_cost::text, avg_cost::text, sales_price::text,
                on_hand::text, reorder_point::text, purchase_unit, usage_unit, conversion_factor::text, barcode,
                cogs_account_id, income_account_id, asset_account_id`,
    [
      companyId,
      id,
      name,
      description,
      reorderPoint,
      unitCost,
      salesPrice,
      purchaseUnit,
      usageUnit,
      conversionFactor,
      sku,
      barcode,
      cogsAccountId,
      incomeAccountId,
      assetAccountId,
      purchaseUnitCost,
      avgCost,
      isStockManaged,
      nextImageUrl,
    ]
  );

  // Sync toner/paper specification yields when conversion_factor changes so press calculators match inventory
  if (isRawMaterial && input.conversionFactor !== undefined && input.conversionFactor !== null) {
    await tx.query(
      `UPDATE material_specifications
          SET yield_per_purchase_unit = $3::NUMERIC(19,4)
        WHERE company_id = $1 AND inventory_item_id = $2 AND material_category = 'toner'`,
      [companyId, id, formatDecimal4(round6To4(cf6))]
    );
    if (updated.rows[0] && item.item_type === 'raw_material') {
      await tx.query(
        `UPDATE paper_specifications ps
            SET sheets_per_ream = GREATEST(1, ROUND($3::NUMERIC))::int
           FROM inventory_items ii
          WHERE ii.company_id = $1 AND ii.id = $2 AND ps.company_id = ii.company_id AND ps.id = ii.paper_spec_id`,
        [companyId, id, conversionFactor]
      );
    }
  }

  // Re-roll BOM cost for any printed products using this raw material (preserving sales_price)
  if (isRawMaterial) {
    await refreshAffectedBomParentsForMaterial(tx, companyId, id);
  } else if (['printed_product', 'printing_service'].includes(item.item_type)) {
    const bomChk = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM item_bom_components WHERE company_id = $1 AND parent_item_id = $2 AND parent_variant_id IS NULL`,
      [companyId, id]
    );
    if (Number(bomChk.rows[0]?.cnt || '0') > 0) {
      await syncBomParentUnitCost(tx, companyId, id);
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVENTORY_ITEM_UPDATED',
    tableName: 'inventory_items',
    recordId: id,
    oldValues: { sku: item.sku, name: item.name, hasImage: Boolean(item.image_url) },
    newValues: {
      sku,
      name,
      reorderPoint,
      purchaseUnitCost,
      unitCost,
      avgCost,
      salesPrice,
      conversionFactor,
      hasImage: Boolean(nextImageUrl),
    },
  });

  const finalRes = await tx.query<Record<string, any>>(
    `SELECT id, sku, name, item_type, description, image_url, purchase_unit_cost::text, unit_cost::text, avg_cost::text,
            sales_price::text, on_hand::text, reorder_point::text, purchase_unit, usage_unit,
            conversion_factor::text, costing_method, barcode, cogs_account_id, income_account_id, asset_account_id
       FROM inventory_items WHERE company_id = $1 AND id = $2`,
    [companyId, id]
  );
  return finalRes.rows[0];
}

export interface BomLineInput {
  rawMaterialItemId: number;
  quantityPerUnit: string | number;
  notes?: string | null;
}

async function parseAndValidateBomLines(
  tx: Transaction,
  companyId: number,
  parentItemId: number,
  lines: BomLineInput[]
): Promise<{ raw: number; qty: string; notes: string | null }[]> {
  const seen = new Set<number>();
  const parsed: { raw: number; qty: string; notes: string | null }[] = [];
  for (const line of lines) {
    const raw = Number(line.rawMaterialItemId);
    if (!Number.isInteger(raw) || raw <= 0) {
      throw new AccountingError(400, 'Invalid raw material id', 'INVALID_RAW_MATERIAL');
    }
    if (raw === parentItemId) {
      throw new AccountingError(400, 'A BOM component cannot reference its parent item', 'BOM_SELF_REFERENCE');
    }
    const qty6 = parseDecimal6(line.quantityPerUnit);
    if (qty6 <= 0n) {
      throw new AccountingError(400, 'BOM quantity per unit must be greater than zero', 'INVALID_BOM_QUANTITY');
    }
    if (seen.has(raw)) {
      throw new AccountingError(400, 'Duplicate raw material in BOM', 'DUPLICATE_BOM_COMPONENT');
    }
    seen.add(raw);
    parsed.push({ raw, qty: formatDecimal6(qty6), notes: line.notes ?? null });
  }

  for (const p of parsed) {
    const rm = await tx.query<{ item_type: string }>(
      `SELECT item_type FROM inventory_items WHERE company_id = $1 AND id = $2`,
      [companyId, p.raw]
    );
    if (rm.rows.length === 0) {
      throw new AccountingError(400, `Raw material ${p.raw} not found`, 'RAW_MATERIAL_NOT_FOUND');
    }
    if (rm.rows[0].item_type !== 'raw_material') {
      throw new AccountingError(400, `Component ${p.raw} is not a raw material`, 'BOM_COMPONENT_NOT_RAW');
    }
  }
  return parsed;
}

/**
 * Replace the base (parent-level) bill-of-materials component set for a
 * printed_product / printing_service item in one transaction. Leaves
 * variant-specific BOMs (`parent_variant_id IS NOT NULL`) intact.
 */
export async function replaceItemBom(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  lines: BomLineInput[]
): Promise<{ itemId: number; componentCount: number; bomUnitCost: string }> {
  const id = Number(itemId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(400, 'Invalid inventory item id', 'INVALID_ITEM_ID');
  }

  const itemRes = await tx.query<{ id: number; item_type: string; sku: string }>(
    `SELECT id, item_type, sku FROM inventory_items
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, id]
  );
  if (itemRes.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found', 'ITEM_NOT_FOUND');
  }
  const item = itemRes.rows[0];
  if (!['printed_product', 'printing_service'].includes(item.item_type)) {
    throw new AccountingError(
      400,
      'A bill of materials is only valid for printed_product or printing_service items',
      'BOM_PARENT_TYPE_INVALID'
    );
  }

  const parsed = await parseAndValidateBomLines(tx, companyId, id, lines);

  await tx.query(
    `DELETE FROM item_bom_components WHERE company_id = $1 AND parent_item_id = $2 AND parent_variant_id IS NULL`,
    [companyId, id]
  );
  for (const p of parsed) {
    await tx.query(
      `INSERT INTO item_bom_components (
         company_id, parent_item_id, parent_variant_id, raw_material_item_id, quantity_per_unit, notes, created_by
       ) VALUES ($1, $2, NULL, $3, $4::NUMERIC(19,6), $5, $6)`,
      [companyId, id, p.raw, p.qty, p.notes, actor.userId]
    );
  }

  const bomUnitCost = await syncBomParentUnitCost(tx, companyId, id);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ITEM_BOM_UPDATED',
    tableName: 'item_bom_components',
    recordId: id,
    newValues: { itemId: id, sku: item.sku, componentCount: parsed.length, bomUnitCost },
  });

  return { itemId: id, componentCount: parsed.length, bomUnitCost };
}

/**
 * Replace the variant-specific bill of materials for a single variant of a
 * printed_product / printing_service item and sync that variant's rolled-up unit_cost.
 */
export async function replaceVariantBom(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  variantId: number,
  lines: BomLineInput[]
): Promise<{ itemId: number; variantId: number; componentCount: number; bomUnitCost: string }> {
  const id = Number(itemId);
  const vid = Number(variantId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(400, 'Invalid inventory item id', 'INVALID_ITEM_ID');
  }
  if (!Number.isInteger(vid) || vid <= 0) {
    throw new AccountingError(400, 'Invalid item variant id', 'INVALID_VARIANT_ID');
  }

  const itemRes = await tx.query<{ id: number; item_type: string; sku: string }>(
    `SELECT id, item_type, sku FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, id]
  );
  if (itemRes.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found', 'ITEM_NOT_FOUND');
  }
  const item = itemRes.rows[0];
  if (!['printed_product', 'printing_service'].includes(item.item_type)) {
    throw new AccountingError(
      400,
      'A bill of materials is only valid for printed_product or printing_service items',
      'BOM_PARENT_TYPE_INVALID'
    );
  }

  const varRes = await tx.query<{ id: number; sku: string }>(
    `SELECT id, sku FROM item_variants WHERE company_id = $1 AND item_id = $2 AND id = $3 FOR UPDATE`,
    [companyId, id, vid]
  );
  if (varRes.rows.length === 0) {
    throw new AccountingError(404, 'Item variant not found', 'VARIANT_NOT_FOUND');
  }

  const parsed = await parseAndValidateBomLines(tx, companyId, id, lines);

  await tx.query(
    `DELETE FROM item_bom_components WHERE company_id = $1 AND parent_item_id = $2 AND parent_variant_id = $3`,
    [companyId, id, vid]
  );
  for (const p of parsed) {
    await tx.query(
      `INSERT INTO item_bom_components (
         company_id, parent_item_id, parent_variant_id, raw_material_item_id, quantity_per_unit, notes, created_by
       ) VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6), $6, $7)`,
      [companyId, id, vid, p.raw, p.qty, p.notes, actor.userId]
    );
  }

  const bomUnitCost = await syncVariantBomUnitCost(tx, companyId, id, vid);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ITEM_VARIANT_BOM_UPDATED',
    tableName: 'item_bom_components',
    recordId: vid,
    newValues: {
      itemId: id,
      variantId: vid,
      variantSku: varRes.rows[0].sku,
      componentCount: parsed.length,
      bomUnitCost,
    },
  });

  return { itemId: id, variantId: vid, componentCount: parsed.length, bomUnitCost };
}

export interface VariantInput {
  id?: number | string | null;
  sku: string;
  name?: string | null;
  unitCost?: number | string | null;
  salesPrice?: number | string | null;
  onHand?: number | string | null;
  reorderPoint?: number | string | null;
  bomLines?: BomLineInput[] | null;
}

/**
 * Sync/replace an item's variant set (stationery / printed_product) atomically
 * while preserving existing variant IDs, safely deactivating referenced variants,
 * and persisting optional per-variant BOMs with automatic roll-up unit costs.
 */
export async function replaceItemVariants(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  variants: VariantInput[]
): Promise<{
  itemId: number;
  variantCount: number;
  variants: Array<{ id: number; sku: string; name: string; unitCost: string; salesPrice: string; onHand: string; reorderPoint: string; bomComponentCount: number }>;
}> {
  const id = Number(itemId);
  if (!Number.isInteger(id) || id <= 0) throw new AccountingError(400, 'Invalid inventory item id', 'INVALID_ITEM_ID');
  const itemRes = await tx.query<{ id: number; item_type: string; sku: string }>(
    `SELECT id, item_type, sku FROM inventory_items WHERE company_id=$1 AND id=$2 FOR UPDATE`,
    [companyId, id]
  );
  if (!itemRes.rows.length) throw new AccountingError(404, 'Inventory item not found', 'ITEM_NOT_FOUND');
  const parentType = itemRes.rows[0].item_type;
  if (!['stationery', 'printed_product'].includes(parentType)) {
    throw new AccountingError(400, 'Variants are only valid for stationery or printed_product items', 'VARIANTS_PARENT_TYPE_INVALID');
  }

  const isPrintedProduct = parentType === 'printed_product';
  const existingRes = await tx.query<{ id: number; sku: string; is_active: boolean; on_hand: string }>(
    `SELECT id, sku, is_active, on_hand::text FROM item_variants WHERE company_id = $1 AND item_id = $2 FOR UPDATE`,
    [companyId, id]
  );
  const existingById = new Map<number, { id: number; sku: string; is_active: boolean; on_hand: string }>();
  const existingBySku = new Map<string, { id: number; sku: string; is_active: boolean; on_hand: string }>();
  for (const row of existingRes.rows) {
    existingById.set(Number(row.id), row);
    existingBySku.set(String(row.sku).trim().toLowerCase(), row);
  }

  const seen = new Set<string>();
  const matchedExistingIds = new Set<number>();
  const parsed: Array<{
    existingId: number | null;
    sku: string;
    name: string;
    unitCost: string;
    salesPrice: string;
    onHand: string;
    reorderPoint: string;
    hasBomInput: boolean;
    parsedBomLines: { raw: number; qty: string; notes: string | null }[];
  }> = [];

  for (const v of variants) {
    const sku = String(v.sku || '').trim();
    if (!sku) throw new AccountingError(400, 'Variant SKU is required', 'INVALID_VARIANT_SKU');
    const key = sku.toLowerCase();
    if (seen.has(key)) throw new AccountingError(400, `Duplicate variant SKU ${sku}`, 'DUPLICATE_VARIANT_SKU');
    seen.add(key);

    const rawId = v.id != null && v.id !== '' ? Number(v.id) : null;
    let existingId: number | null = null;
    if (rawId != null && Number.isInteger(rawId) && rawId > 0 && existingById.has(rawId) && !matchedExistingIds.has(rawId)) {
      existingId = rawId;
    } else {
      const bySku = existingBySku.get(key);
      if (bySku && !matchedExistingIds.has(Number(bySku.id))) {
        existingId = Number(bySku.id);
      }
    }
    if (existingId != null) matchedExistingIds.add(existingId);

    const hasBomInput = Array.isArray(v.bomLines);
    if (hasBomInput && v.bomLines!.length > 0 && !isPrintedProduct) {
      throw new AccountingError(
        400,
        'Variant bills of materials are only valid for printed_product items',
        'BOM_PARENT_TYPE_INVALID'
      );
    }
    const parsedBomLines = hasBomInput
      ? await parseAndValidateBomLines(tx, companyId, id, v.bomLines!)
      : [];

    let resolvedOnHand = isPrintedProduct ? '0.0000' : formatDecimal4(parseDecimal4(v.onHand ?? 0));
    if (existingId != null) {
      const currentVar = existingById.get(existingId)!;
      const currentOnHand4 = parseDecimal4(currentVar.on_hand);
      if (!isPrintedProduct && v.onHand !== undefined && v.onHand !== null && String(v.onHand).trim() !== '') {
        const requestedOnHand4 = parseDecimal4(v.onHand);
        if (requestedOnHand4 !== currentOnHand4) {
          throw new AccountingError(
            400,
            `Cannot modify variant "${sku}" on-hand quantity directly (${formatDecimal4(currentOnHand4)} -> ${formatDecimal4(requestedOnHand4)}); use stock adjustments or goods receipts.`,
            'DIRECT_STOCK_EDIT_BLOCKED'
          );
        }
      }
      resolvedOnHand = formatDecimal4(currentOnHand4);
    }

    parsed.push({
      existingId,
      sku,
      name: String(v.name || sku).trim(),
      unitCost: formatDecimal4(parseDecimal4(v.unitCost ?? 0)),
      salesPrice: formatDecimal4(parseDecimal4(v.salesPrice ?? 0)),
      onHand: resolvedOnHand,
      reorderPoint: isPrintedProduct ? '0.0000' : formatDecimal4(parseDecimal4(v.reorderPoint ?? 0)),
      hasBomInput,
      parsedBomLines,
    });
  }

  // Delete unreferenced removed variants or deactivate referenced ones BEFORE upserting to avoid SKU collisions.
  for (const existing of existingRes.rows) {
    const eid = Number(existing.id);
    if (matchedExistingIds.has(eid)) continue;
    try {
      await tx.query('SAVEPOINT sp_del_variant');
      await tx.query(`DELETE FROM item_variants WHERE company_id = $1 AND id = $2`, [companyId, eid]);
      await tx.query('RELEASE SAVEPOINT sp_del_variant');
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT sp_del_variant');
      await tx.query(
        `UPDATE item_variants SET is_active = FALSE, updated_at = NOW() WHERE company_id = $1 AND id = $2`,
        [companyId, eid]
      );
    }
  }

  // Avoid temporary UNIQUE (company_id, item_id, LOWER(sku)) conflicts during SKU renames
  for (const p of parsed) {
    if (p.existingId != null) {
      const current = existingById.get(p.existingId);
      if (current && current.sku.toLowerCase() !== p.sku.toLowerCase()) {
        await tx.query(
          `UPDATE item_variants SET sku = $3 WHERE company_id = $1 AND id = $2`,
          [companyId, p.existingId, `__RENAME_${p.existingId}_${p.sku.slice(0, 40)}`]
        );
      }
    }
  }

  const savedVariants: Array<{
    id: number;
    sku: string;
    name: string;
    unitCost: string;
    salesPrice: string;
    onHand: string;
    reorderPoint: string;
    bomComponentCount: number;
  }> = [];

  for (const v of parsed) {
    let vid: number;
    if (v.existingId != null) {
      await tx.query(
        `UPDATE item_variants
            SET variant_name = $3,
                sku = $4,
                unit_cost = $5::NUMERIC(19,6),
                sales_price = $6::NUMERIC(19,4),
                reorder_point = $7::NUMERIC(19,6),
                is_active = TRUE,
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2 AND item_id = $8`,
        [companyId, v.existingId, v.name, v.sku, v.unitCost, v.salesPrice, v.reorderPoint, id]
      );
      vid = v.existingId;
    } else {
      const ins = await tx.query<{ id: number }>(
        `INSERT INTO item_variants (company_id, item_id, variant_name, sku, unit_cost, sales_price, on_hand, reorder_point)
         VALUES ($1,$2,$3,$4,$5::NUMERIC(19,6),$6::NUMERIC(19,4),$7::NUMERIC(19,6),$8::NUMERIC(19,6))
         RETURNING id`,
        [companyId, id, v.name, v.sku, v.unitCost, v.salesPrice, v.onHand, v.reorderPoint]
      );
      vid = Number(ins.rows[0].id);
    }

    let finalUnitCost = v.unitCost;
    let bomComponentCount = 0;

    if (v.hasBomInput) {
      await tx.query(
        `DELETE FROM item_bom_components WHERE company_id = $1 AND parent_item_id = $2 AND parent_variant_id = $3`,
        [companyId, id, vid]
      );
      for (const line of v.parsedBomLines) {
        await tx.query(
          `INSERT INTO item_bom_components (
             company_id, parent_item_id, parent_variant_id, raw_material_item_id, quantity_per_unit, notes, created_by
           ) VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6), $6, $7)`,
          [companyId, id, vid, line.raw, line.qty, line.notes, actor.userId]
        );
      }
      bomComponentCount = v.parsedBomLines.length;
      finalUnitCost = await syncVariantBomUnitCost(tx, companyId, id, vid);
    } else if (isPrintedProduct) {
      const existingBomCnt = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM item_bom_components WHERE company_id = $1 AND parent_item_id = $2 AND parent_variant_id = $3`,
        [companyId, id, vid]
      );
      bomComponentCount = Number(existingBomCnt.rows[0]?.cnt || '0');
      if (bomComponentCount > 0) {
        finalUnitCost = await syncVariantBomUnitCost(tx, companyId, id, vid);
      }
    }

    savedVariants.push({
      id: vid,
      sku: v.sku,
      name: v.name,
      unitCost: finalUnitCost,
      salesPrice: v.salesPrice,
      onHand: v.onHand,
      reorderPoint: v.reorderPoint,
      bomComponentCount,
    });
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ITEM_VARIANTS_UPDATED',
    tableName: 'item_variants',
    recordId: id,
    newValues: { itemId: id, variantCount: savedVariants.length },
  });
  return { itemId: id, variantCount: savedVariants.length, variants: savedVariants };
}

export async function updateInventoryLot(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  lotId: number,
  input: { lotNumber?: string; quantityOnHand?: string | number | null; expiryDate?: string | null }
): Promise<any> {
  const id = Number(lotId);
  if (!Number.isInteger(id) || id <= 0) throw new AccountingError(400, 'Invalid lot id', 'INVALID_LOT_ID');
  const lotRes = await tx.query<{
    id: number;
    lot_number: string;
    source_type: string | null;
    received_qty_base: string | null;
    remaining_qty_base: string | null;
  }>(
    `SELECT id, lot_number, source_type, received_qty_base::text, remaining_qty_base::text
       FROM inventory_lots WHERE company_id=$1 AND id=$2 FOR UPDATE`,
    [companyId, id]
  );
  if (!lotRes.rows.length) throw new AccountingError(404, 'Lot not found', 'LOT_NOT_FOUND');
  const existing = lotRes.rows[0];
  const lotNumber = input.lotNumber != null ? String(input.lotNumber).trim() : existing.lot_number;
  if (!lotNumber) throw new AccountingError(400, 'Lot number is required', 'LOT_NUMBER_REQUIRED');
  const qty = input.quantityOnHand != null ? parseDecimal4(input.quantityOnHand) : null;
  if (qty != null && qty < 0n) throw new AccountingError(400, 'Quantity on hand cannot be negative', 'NEGATIVE_LOT_QTY');
  const isPostedLot =
    Boolean(existing.source_type && existing.source_type !== 'manual_lot') ||
    parseDecimal4(existing.received_qty_base ?? '0') > 0n;
  if (qty != null && isPostedLot && qty !== parseDecimal4(existing.remaining_qty_base ?? '0')) {
    throw new AccountingError(
      409,
      'Posted lot quantities cannot be edited directly; use stock adjustments, transfers, or landed-cost adjustments.',
      'LOT_QTY_IMMUTABLE'
    );
  }
  const r = await tx.query(
    `UPDATE inventory_lots
        SET lot_number = $3,
            quantity_on_hand = COALESCE($4::NUMERIC(19,6), quantity_on_hand),
            remaining_qty_base = COALESCE($4::NUMERIC(19,6), remaining_qty_base),
            expiry_date = $5::DATE,
            updated_at = now()
      WHERE company_id=$1 AND id=$2
      RETURNING id, lot_number, quantity_on_hand::text, expiry_date::text`,
    [companyId, id, lotNumber, qty != null && !isPostedLot ? formatDecimal4(qty) : null, input.expiryDate ?? null]
  );
  await writeAuditLog(tx, { companyId, actorUserId: actor.userId, actorUsername: actor.username, action: 'INVENTORY_LOT_UPDATED', tableName: 'inventory_lots', recordId: id, newValues: { lotNumber } });
  return r.rows[0];
}

export async function voidInventoryLot(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  lotId: number
): Promise<{ id: number }> {
  const id = Number(lotId);
  if (!Number.isInteger(id) || id <= 0) throw new AccountingError(400, 'Invalid lot id', 'INVALID_LOT_ID');
  const del = await tx.query<{ id: number }>(
    `UPDATE inventory_lots
        SET lot_status = 'voided', remaining_qty_base = 0, quantity_on_hand = 0
      WHERE company_id=$1 AND id=$2 AND remaining_qty_base = 0
      RETURNING id`,
    [companyId, id]
  );
  if (!del.rows.length) throw new AccountingError(409, 'Only empty lots (quantity 0) can be voided', 'LOT_NOT_EMPTY');
  await writeAuditLog(tx, { companyId, actorUserId: actor.userId, actorUsername: actor.username, action: 'INVENTORY_LOT_VOIDED', tableName: 'inventory_lots', recordId: id });
  return { id };
}

export interface DuplicateInventoryItemInput {
  name?: string | null;
  sku?: string | null;
  description?: string | null;
}

export async function duplicateInventoryItem(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  input: DuplicateInventoryItemInput = {}
): Promise<{
  item: any;
  sourceItemId: number;
  sourceSku: string;
  copiedBomCount: number;
  copiedVariantCount: number;
  copiedVariantBomCount: number;
}> {
  const srcId = Number(itemId);
  if (!Number.isInteger(srcId) || srcId <= 0) {
    throw new AccountingError(400, 'Invalid inventory item id', 'INVALID_ITEM_ID');
  }

  const srcRes = await tx.query<any>(
    `SELECT *
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, srcId]
  );
  if (!srcRes.rows.length) {
    throw new AccountingError(404, `Inventory item #${srcId} not found`, 'ITEM_NOT_FOUND');
  }
  const src = srcRes.rows[0];
  const itemType = String(src.item_type);

  const requestedSku = typeof input.sku === 'string' ? input.sku.trim() : '';
  let newSku: string;
  if (requestedSku) {
    if (requestedSku.toLowerCase() === String(src.sku).trim().toLowerCase()) {
      throw new AccountingError(400, 'Duplicate item must have a new SKU distinct from the source item', 'DUPLICATE_SKU_REQUIRED');
    }
    if (requestedSku.length > 64) {
      throw new AccountingError(400, 'SKU cannot exceed 64 characters', 'INVALID_SKU');
    }
    const existingSku = await tx.query<{ id: number }>(
      `SELECT id FROM inventory_items WHERE company_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1`,
      [companyId, requestedSku]
    );
    if (existingSku.rows.length > 0) {
      throw new AccountingError(409, `SKU '${requestedSku}' is already in use`, 'SKU_ALREADY_EXISTS');
    }
    newSku = requestedSku;
  } else {
    newSku = await generateSkuCode(tx, companyId, itemType);
  }

  const newNameRaw = typeof input.name === 'string' && input.name.trim()
    ? input.name.trim()
    : `${String(src.name)} (New)`;
  const newName = newNameRaw.slice(0, 200);
  const newDescription =
    input.description !== undefined ? input.description : src.description ?? null;

  const isRawMaterial = itemType === 'raw_material';
  const newAvgCost = isRawMaterial ? '0.000000' : String(src.avg_cost ?? '0.000000');
  const newSalesPrice = isRawMaterial ? '0.0000' : String(src.sales_price ?? '0.0000');

  const insRes = await tx.query<any>(
    `INSERT INTO inventory_items (
       company_id, sku, name, item_type, description, image_url,
       purchase_unit_cost, unit_cost, avg_cost, sales_price,
       on_hand, reserved_qty, reorder_point, lead_time_days,
       purchase_unit, usage_unit, conversion_factor, costing_method,
       paper_spec_id, is_stock_managed, is_taxable, allows_negative_price,
       asset_account_id, cogs_account_id, income_account_id,
       location, preferred_vendor_id, safety_stock_days, target_cover_days,
       min_order_qty, auto_replenish_enabled, barcode, is_active
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7::NUMERIC(19,6), $8::NUMERIC(19,6), $9::NUMERIC(19,6), $10::NUMERIC(19,4),
       0.000000, 0.000000, $11::NUMERIC(19,6), $12,
       $13, $14, $15::NUMERIC(19,6), $16,
       $17, $18, $19, $20,
       $21, $22, $23,
       $24, $25, $26, $27,
       $28::NUMERIC(19,6), $29, NULL, TRUE
     )
     RETURNING id, company_id, sku, name, item_type, description, image_url,
               purchase_unit_cost::text, unit_cost::text, avg_cost::text, sales_price::text,
               on_hand::text, reserved_qty::text, reorder_point::text, lead_time_days,
               purchase_unit, usage_unit, conversion_factor::text, costing_method,
               paper_spec_id, is_stock_managed, is_taxable, allows_negative_price,
               asset_account_id, cogs_account_id, income_account_id,
               location, preferred_vendor_id, safety_stock_days, target_cover_days,
               min_order_qty::text, auto_replenish_enabled, barcode, is_active`,
    [
      companyId,
      newSku,
      newName,
      itemType,
      newDescription,
      src.image_url ?? null,
      String(src.purchase_unit_cost ?? '0.000000'),
      String(src.unit_cost ?? '0.000000'),
      newAvgCost,
      newSalesPrice,
      String(src.reorder_point ?? '0.000000'),
      src.lead_time_days ?? null,
      src.purchase_unit ?? 'Unit',
      src.usage_unit ?? 'Unit',
      String(src.conversion_factor ?? '1.000000'),
      src.costing_method ?? 'weighted_average',
      src.paper_spec_id ?? null,
      Boolean(src.is_stock_managed),
      Boolean(src.is_taxable),
      Boolean(src.allows_negative_price),
      src.asset_account_id,
      src.cogs_account_id,
      src.income_account_id,
      src.location ?? null,
      src.preferred_vendor_id ?? null,
      Number(src.safety_stock_days ?? 5),
      Number(src.target_cover_days ?? 21),
      String(src.min_order_qty ?? '0.000000'),
      src.auto_replenish_enabled !== undefined ? Boolean(src.auto_replenish_enabled) : true,
    ]
  );
  const newItem = insRes.rows[0];
  const newItemId = Number(newItem.id);

  // Copy material specification if present
  const specRes = await tx.query<any>(
    `SELECT material_category, yield_per_purchase_unit, coverage_basis_pct,
            compatible_models, color_channel, cartridge_toner_mass_grams
       FROM material_specifications
      WHERE company_id = $1 AND inventory_item_id = $2
      LIMIT 1`,
    [companyId, srcId]
  );
  if (specRes.rows.length > 0) {
    const sp = specRes.rows[0];
    await tx.query(
      `INSERT INTO material_specifications (
         company_id, inventory_item_id, material_category, yield_per_purchase_unit,
         coverage_basis_pct, compatible_models, color_channel, cartridge_toner_mass_grams
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        companyId,
        newItemId,
        sp.material_category,
        sp.yield_per_purchase_unit ?? null,
        sp.coverage_basis_pct ?? '5.0000',
        sp.compatible_models ?? null,
        sp.color_channel ?? null,
        sp.cartridge_toner_mass_grams ?? null,
      ]
    );
  }

  // Copy base BOM components (parent_variant_id IS NULL)
  const baseBomRes = await tx.query<{
    raw_material_item_id: number;
    quantity_per_unit: string;
    notes: string | null;
  }>(
    `SELECT raw_material_item_id, quantity_per_unit::text, notes
       FROM item_bom_components
      WHERE company_id = $1 AND parent_item_id = $2 AND parent_variant_id IS NULL
      ORDER BY id ASC`,
    [companyId, srcId]
  );
  for (const b of baseBomRes.rows) {
    await tx.query(
      `INSERT INTO item_bom_components (
         company_id, parent_item_id, parent_variant_id, raw_material_item_id,
         quantity_per_unit, notes, created_by
       ) VALUES ($1, $2, NULL, $3, $4::NUMERIC(19,6), $5, $6)`,
      [companyId, newItemId, Number(b.raw_material_item_id), b.quantity_per_unit, b.notes ?? null, actor.userId ?? null]
    );
  }
  const copiedBomCount = baseBomRes.rows.length;
  if (copiedBomCount > 0 && ['printed_product', 'printing_service'].includes(itemType)) {
    await syncBomParentUnitCost(tx, companyId, newItemId);
  }

  // Copy active variants and variant-specific BOMs with fresh company-wide unique variant SKUs
  const varRes = await tx.query<any>(
    `SELECT id, variant_name, sku, unit_cost::text, sales_price::text, reorder_point::text
       FROM item_variants
      WHERE company_id = $1 AND item_id = $2 AND is_active = TRUE
      ORDER BY id ASC`,
    [companyId, srcId]
  );

  let copiedVariantCount = 0;
  let copiedVariantBomCount = 0;

  for (let idx = 0; idx < varRes.rows.length; idx++) {
    const sv = varRes.rows[idx];
    const vNum = idx + 1;
    let candidateVarSku = `${newSku.slice(0, 54)}-V${vNum}`;
    for (let attempt = 0; attempt < 50; attempt++) {
      const probe = attempt === 0 ? candidateVarSku : `${newSku.slice(0, 48)}-V${vNum}-${attempt}`;
      const taken = await tx.query<{ id: number }>(
        `SELECT id FROM item_variants WHERE company_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1`,
        [companyId, probe]
      );
      if (taken.rows.length === 0) {
        candidateVarSku = probe;
        break;
      }
      if (attempt === 49) {
        candidateVarSku = `${newSku.slice(0, 40)}-V${vNum}-${Date.now() % 100000}`;
      }
    }

    const insVar = await tx.query<{ id: number }>(
      `INSERT INTO item_variants (
         company_id, item_id, variant_name, sku, unit_cost, sales_price,
         on_hand, reserved_qty, reorder_point, is_active
       ) VALUES (
         $1, $2, $3, $4, $5::NUMERIC(19,6), $6::NUMERIC(19,4),
         0.000000, 0.000000, $7::NUMERIC(19,6), TRUE
       )
       RETURNING id`,
      [
        companyId,
        newItemId,
        sv.variant_name,
        candidateVarSku,
        sv.unit_cost ?? '0.000000',
        isRawMaterial ? '0.0000' : (sv.sales_price ?? '0.0000'),
        sv.reorder_point ?? '0.000000',
      ]
    );
    const newVarId = Number(insVar.rows[0].id);
    copiedVariantCount += 1;

    const vBomRes = await tx.query<{
      raw_material_item_id: number;
      quantity_per_unit: string;
      notes: string | null;
    }>(
      `SELECT raw_material_item_id, quantity_per_unit::text, notes
         FROM item_bom_components
        WHERE company_id = $1 AND parent_item_id = $2 AND parent_variant_id = $3
        ORDER BY id ASC`,
      [companyId, srcId, Number(sv.id)]
    );
    for (const vb of vBomRes.rows) {
      await tx.query(
        `INSERT INTO item_bom_components (
           company_id, parent_item_id, parent_variant_id, raw_material_item_id,
           quantity_per_unit, notes, created_by
         ) VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6), $6, $7)`,
        [companyId, newItemId, newVarId, Number(vb.raw_material_item_id), vb.quantity_per_unit, vb.notes ?? null, actor.userId ?? null]
      );
      copiedVariantBomCount += 1;
    }
    if (vBomRes.rows.length > 0 && ['printed_product', 'printing_service'].includes(itemType)) {
      await syncVariantBomUnitCost(tx, companyId, newItemId, newVarId);
    }
  }

  // Reload newItem so effective unit_cost reflects any synced BOM rollup
  const reloadedRes = await tx.query<any>(
    `SELECT id, company_id, sku, name, item_type, description, image_url,
            purchase_unit_cost::text, unit_cost::text, avg_cost::text, sales_price::text,
            on_hand::text, reserved_qty::text, reorder_point::text, lead_time_days,
            purchase_unit, usage_unit, conversion_factor::text, costing_method,
            paper_spec_id, is_stock_managed, is_taxable, allows_negative_price,
            asset_account_id, cogs_account_id, income_account_id,
            location, preferred_vendor_id, safety_stock_days, target_cover_days,
            min_order_qty::text, auto_replenish_enabled, barcode, is_active
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, newItemId]
  );
  const finalItem = reloadedRes.rows[0] || newItem;

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVENTORY_ITEM_DUPLICATED',
    tableName: 'inventory_items',
    recordId: newItemId,
    newValues: {
      sourceItemId: srcId,
      sourceSku: src.sku,
      newSku,
      newName,
      copiedBomCount,
      copiedVariantCount,
      copiedVariantBomCount,
    },
  });

  return {
    item: finalItem,
    sourceItemId: srcId,
    sourceSku: String(src.sku),
    copiedBomCount,
    copiedVariantCount,
    copiedVariantBomCount,
  };
}

