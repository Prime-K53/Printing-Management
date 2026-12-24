import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, getCompanyAccountingPrefs, postJournalEntry, type ActorContext } from './accountingEngine.ts';
import { parseDecimal4, formatDecimal4, type RoundingMode } from '../lib/decimal.ts';
import { parseDecimal6, formatDecimal6, divRoundBigInt } from './commercialHelpers.ts';
import { writeAuditLog } from '../audit.ts';

/**
 * Authoritative perpetual FIFO lot costing engine.
 *
 * Every authorized stock receipt creates one costed layer (`inventory_lots`).
 * Every stock issue is allocated against open layers oldest-first, ordered by
 * the immutable receipt timestamp and lot id, and the allocation is persisted
 * in the append-only `inventory_lot_allocations` ledger. A lot's original
 * received quantity and original landed cost are immutable (enforced by a DB
 * trigger); landed-cost corrections are recorded in
 * `inventory_lot_cost_adjustments`.
 *
 * All arithmetic is fixed-point BigInt: quantities and unit costs are 6dp,
 * monetary totals are 4dp. No JavaScript floats are used for money.
 */

const SCALE_QTY_COST = 100_000_000n; // 6dp * 6dp -> 4dp
const SCALE_TOTAL_TO_UNIT = 100_000_000n; // 4dp / 6dp qty -> 6dp unit cost

export interface FifoLotRow {
  id: number;
  itemId: number;
  lotNumber: string;
  sourceType: string;
  sourceId: number;
  goodsReceiptId: number | null;
  purchaseOrderId: number | null;
  supplierId: number | null;
  receiptAt: string;
  /** Immutable posting sequence; the authoritative FIFO ordering key. */
  receiptSeq: number;
  receivedQtyBase: string;
  remainingQtyBase: string;
  reservedQtyBase: string;
  baseUnit: string;
  purchaseUnit: string | null;
  conversionFactor: string;
  purchaseUnitPrice: string;
  discountAmount: string;
  freightAllocated: string;
  taxAllocated: string;
  otherLandedCost: string;
  landedTotalCost: string;
  landedUnitCostBase: string;
  costAdjustmentTotal: string;
  effectiveUnitCostBase: string;
  remainingLedgerValue: string;
  currencyCode: string | null;
  fxRate: string | null;
  location: string | null;
  status: string;
  isOpeningMigration: boolean;
  parentLotId: number | null;
  createdAt: string;
}

export interface LotAllocationRow {
  id: number;
  lotId: number;
  itemId: number;
  lotNumber: string;
  allocatedAt: string;
  qtyBase: string;
  lotUnitCostBase: string;
  extendedCost: string;
  sourceType: string;
  sourceId: number;
  manualOverride: boolean;
  overrideReason: string | null;
  reversalOfAllocationId: number | null;
}

export interface LotCostAdjustmentRow {
  id: number;
  lotId: number;
  itemId: number;
  adjustmentType: string;
  sourceType: string;
  sourceId: number;
  totalAdjustmentAmount: string;
  remainingQtyPortion: string;
  consumedQtyPortion: string;
  prevUnitCostBase: string;
  newUnitCostBase: string;
  reason: string | null;
  journalTxnId: number | null;
  createdAt: string;
}

export interface LotAllocationRequest {
  itemId: number;
  quantityBase: string | number;
  sourceType: string;
  sourceId: number;
  location?: string | null;
  manualAllocations?: Array<{ lotId: number; qty?: string | number; quantityBase?: string | number }> | null;
  /** Alias accepted from route payloads. */
  manualLotAllocations?: Array<{ lotId: number; qty?: string | number; quantityBase?: string | number }> | null;
  overrideReason?: string | null;
}

export interface LotAllocationResult {
  itemId: number;
  quantityBase: string;
  totalCost: string;
  unitCostBase: string;
  allocations: LotAllocationRow[];
}

function num(row: any, key: string, fallback = 0): number {
  const raw = row?.[key];
  if (raw === null || raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function str(row: any, key: string): string {
  return row?.[key] === null || row?.[key] === undefined ? '' : String(row[key]);
}

async function getRoundingMode(tx: Transaction, companyId: number): Promise<RoundingMode> {
  return (await getCompanyAccountingPrefs(tx, companyId)).roundingMode;
}

function effectiveUnitCost6(
  row: {
    landed_unit_cost_base: string;
    landed_total_cost: string;
    cost_adjustment_total: string;
    received_qty_base: string;
  },
  roundingMode: RoundingMode = 'HALF_UP'
): bigint {
  const received6 = parseDecimal6(row.received_qty_base);
  if (received6 <= 0n) return parseDecimal6(row.landed_unit_cost_base);
  const total4 = parseDecimal4(row.landed_total_cost) + parseDecimal4(row.cost_adjustment_total);
  // 4dp total * 10^8 / 6dp qty = 6dp unit cost
  return divRoundBigInt(total4 * SCALE_TOTAL_TO_UNIT, received6, roundingMode);
}

function mapLot(row: any, roundingMode: RoundingMode = 'HALF_UP'): FifoLotRow {
  const remaining6 = parseDecimal6(str(row, 'remaining_qty_base'));
  const unit6 = effectiveUnitCost6(row, roundingMode);
  const value4 = divRoundBigInt(remaining6 * unit6, SCALE_QTY_COST, roundingMode);
  return {
    id: num(row, 'id'),
    itemId: num(row, 'item_id'),
    lotNumber: str(row, 'lot_number'),
    sourceType: str(row, 'source_type'),
    sourceId: num(row, 'source_id'),
    goodsReceiptId: row.goods_receipt_id == null ? null : num(row, 'goods_receipt_id'),
    purchaseOrderId: row.purchase_order_id == null ? null : num(row, 'purchase_order_id'),
    supplierId: row.supplier_id == null ? null : num(row, 'supplier_id'),
    receiptAt: str(row, 'receipt_at'),
    receiptSeq: num(row, 'receipt_seq'),
    receivedQtyBase: formatDecimal6(parseDecimal6(str(row, 'received_qty_base'))),
    remainingQtyBase: formatDecimal6(remaining6),
    reservedQtyBase: formatDecimal6(parseDecimal6(str(row, 'reserved_qty_base'))),
    baseUnit: str(row, 'base_unit'),
    purchaseUnit: row.purchase_unit == null ? null : str(row, 'purchase_unit'),
    conversionFactor: str(row, 'conversion_factor'),
    purchaseUnitPrice: str(row, 'purchase_unit_price'),
    discountAmount: str(row, 'discount_amount'),
    freightAllocated: str(row, 'freight_allocated'),
    taxAllocated: str(row, 'tax_allocated'),
    otherLandedCost: str(row, 'other_landed_cost'),
    landedTotalCost: str(row, 'landed_total_cost'),
    landedUnitCostBase: str(row, 'landed_unit_cost_base'),
    costAdjustmentTotal: str(row, 'cost_adjustment_total'),
    effectiveUnitCostBase: formatDecimal6(unit6),
    remainingLedgerValue: formatDecimal4(value4),
    currencyCode: row.currency_code == null ? null : str(row, 'currency_code'),
    fxRate: row.fx_rate == null ? null : str(row, 'fx_rate'),
    location: row.location == null ? null : str(row, 'location'),
    status: str(row, 'lot_status'),
    isOpeningMigration: Boolean(row.is_opening_migration),
    parentLotId: row.parent_lot_id == null ? null : num(row, 'parent_lot_id'),
    createdAt: str(row, 'created_at'),
  };
}

function mapAllocation(row: any): LotAllocationRow {
  return {
    id: num(row, 'id'),
    lotId: num(row, 'lot_id'),
    itemId: num(row, 'item_id'),
    lotNumber: str(row, 'lot_number'),
    allocatedAt: str(row, 'allocated_at'),
    qtyBase: str(row, 'qty_base'),
    lotUnitCostBase: str(row, 'lot_unit_cost_base'),
    extendedCost: str(row, 'extended_cost'),
    sourceType: str(row, 'source_type'),
    sourceId: num(row, 'source_id'),
    manualOverride: Boolean(row.manual_override),
    overrideReason: row.override_reason == null ? null : str(row, 'override_reason'),
    reversalOfAllocationId:
      row.reversal_of_allocation_id == null ? null : num(row, 'reversal_of_allocation_id'),
  };
}

function mapAdjustment(row: any): LotCostAdjustmentRow {
  return {
    id: num(row, 'id'),
    lotId: num(row, 'lot_id'),
    itemId: num(row, 'item_id'),
    adjustmentType: str(row, 'adjustment_type'),
    sourceType: str(row, 'source_type'),
    sourceId: num(row, 'source_id'),
    totalAdjustmentAmount: str(row, 'total_adjustment_amount'),
    remainingQtyPortion: str(row, 'remaining_qty_portion'),
    consumedQtyPortion: str(row, 'consumed_qty_portion'),
    prevUnitCostBase: str(row, 'prev_unit_cost_base'),
    newUnitCostBase: str(row, 'new_unit_cost_base'),
    reason: row.reason == null ? null : str(row, 'reason'),
    journalTxnId: row.journal_txn_id == null ? null : num(row, 'journal_txn_id'),
    createdAt: str(row, 'created_at'),
  };
}

async function requireItem(tx: Transaction, companyId: number, itemId: number) {
  const res = await tx.query<any>(
    `SELECT id, sku, name, item_type, COALESCE(is_stock_managed, FALSE) AS is_stock_managed,
            on_hand::text, avg_cost::text, unit_cost::text,
            COALESCE(conversion_factor, 1)::text AS conversion_factor,
            usage_unit, purchase_unit, location, asset_account_id, cogs_account_id, is_active
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, itemId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found', 'ITEM_NOT_FOUND');
  }
  return res.rows[0];
}

export function isStockManagedCategory(itemType: string, isStockManaged: unknown): boolean {
  const t = String(itemType || '').toLowerCase();
  if (t === 'raw_material' || t === 'stationery') return true;
  return Boolean(isStockManaged);
}

async function nextLotNumber(
  tx: Transaction,
  companyId: number,
  itemId: number,
  prefix = 'LOT'
): Promise<string> {
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM inventory_lots WHERE company_id = $1 AND item_id = $2`,
    [companyId, itemId]
  );
  let n = Number(res.rows[0]?.cnt || '0') + 1;
  for (let attempt = 0; attempt < 1000; attempt++) {
    const candidate = `${prefix}-${itemId}-${String(n).padStart(5, '0')}`;
    const clash = await tx.query<{ id: number }>(
      `SELECT id FROM inventory_lots WHERE company_id = $1 AND item_id = $2 AND lot_number = $3`,
      [companyId, itemId, candidate]
    );
    if (clash.rows.length === 0) return candidate;
    n += 1;
  }
  return `${prefix}-${itemId}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

/**
 * Ensure every on-hand unit has a cost layer. Stock that predates lot tracking
 * (or was loaded directly by item master edits) gets an explicitly flagged
 * opening-balance lot at its carrying cost — never a fabricated purchase.
 */
export async function ensureOpeningLotsForItem(
  tx: Transaction,
  companyId: number,
  itemId: number,
  actor: ActorContext | null,
  reason = 'Opening-balance lot reconciled to on-hand quantity'
): Promise<FifoLotRow | null> {
  const item = await requireItem(tx, companyId, itemId);
  if (!isStockManagedCategory(item.item_type, item.is_stock_managed)) return null;
  const agg = await tx.query<{ qty: string }>(
    `SELECT COALESCE(SUM(remaining_qty_base), 0)::text AS qty
       FROM inventory_lots
      WHERE company_id = $1 AND item_id = $2 AND lot_status = 'open'`,
    [companyId, itemId]
  );
  const covered6 = parseDecimal6(agg.rows[0]?.qty ?? '0');
  const onHand6 = parseDecimal6(item.on_hand ?? '0');
  const gap6 = onHand6 - covered6;
  if (gap6 <= 0n) return null;

  const roundingMode = await getRoundingMode(tx, companyId);
  const unit6 =
    parseDecimal6(item.avg_cost ?? '0') > 0n
      ? parseDecimal6(item.avg_cost)
      : parseDecimal6(item.unit_cost ?? '0');
  const total4 = divRoundBigInt(gap6 * unit6, SCALE_QTY_COST, roundingMode);
  const lotNumber = await nextLotNumber(tx, companyId, itemId, 'OPEN');
  const ins = await tx.query<any>(
    `INSERT INTO inventory_lots (
       company_id, item_id, lot_number, receipt_date, quantity_on_hand,
       received_qty_base, remaining_qty_base, base_unit, purchase_unit, conversion_factor,
       purchase_unit_price, landed_unit_cost_base, landed_total_cost,
       location, lot_status, source_type, source_id, receipt_at,
       is_opening_migration, notes, created_by
     ) VALUES (
       $1, $2, $3, CURRENT_DATE, $4::NUMERIC(19,6),
       $4::NUMERIC(19,6), $4::NUMERIC(19,6), $5, $6, $7::NUMERIC(19,6),
       $8::NUMERIC(19,6), $9::NUMERIC(19,6), $10::NUMERIC(19,4),
       $11, 'open', 'opening_balance', $2, NOW(),
       TRUE, $12, $13
     ) RETURNING *`,
    [
      companyId,
      itemId,
      lotNumber,
      formatDecimal6(gap6),
      item.usage_unit || 'Unit',
      item.purchase_unit || 'Unit',
      formatDecimal6(parseDecimal6(item.conversion_factor || '1') || 1_000_000n),
      formatDecimal6(unit6),
      formatDecimal6(unit6),
      formatDecimal4(total4),
      item.location || 'Main',
      reason,
      actor?.userId ?? null,
    ]
  );
  return mapLot(ins.rows[0], roundingMode);
}

/**
 * Insert a new costed layer for an authorized stock receipt.
 *
 * Returns the created lot, or null when the item is not stock-managed (a
 * genuine service never creates an artificial inventory lot).
 */
export async function createLotOnReceipt(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  payload: {
    itemId: number;
    quantityBase: string | number;
    unitCostBase?: string | number | null;
    landedTotalCost?: string | number | null;
    purchaseUnitPrice?: string | number | null;
    discountAmount?: string | number | null;
    freightAllocated?: string | number | null;
    taxAllocated?: string | number | null;
    otherLandedCost?: string | number | null;
    lotNumber?: string | null;
    location?: string | null;
    sourceType: string;
    sourceId: number;
    goodsReceiptId?: number | null;
    purchaseOrderId?: number | null;
    supplierId?: number | null;
    receiptAt?: string | null;
    currencyCode?: string | null;
    fxRate?: string | number | null;
    isOpeningMigration?: boolean;
    skipMovement?: boolean;
    notes?: string | null;
    purchaseUnit?: string | null;
    baseUnit?: string | null;
    conversionFactor?: string | number | null;
  }
): Promise<FifoLotRow | null> {
  const item = await requireItem(tx, companyId, Number(payload.itemId));
  if (!isStockManagedCategory(item.item_type, item.is_stock_managed)) return null;

  const qty6 = parseDecimal6(payload.quantityBase);
  if (qty6 <= 0n) {
    throw new AccountingError(400, 'A lot receipt quantity must be greater than zero', 'INVALID_LOT_QTY');
  }

  const cf6 = parseDecimal6(payload.conversionFactor ?? item.conversion_factor ?? '1');
  const safeCf6 = cf6 > 0n ? cf6 : 1_000_000n;
  const purchasePrice6 = parseDecimal6(payload.purchaseUnitPrice ?? 0);

  const roundingMode = await getRoundingMode(tx, companyId);
  let landedTotal4: bigint;
  if (payload.landedTotalCost !== undefined && payload.landedTotalCost !== null) {
    landedTotal4 = parseDecimal4(payload.landedTotalCost);
  } else {
    let unitBase6 =
      payload.unitCostBase !== undefined && payload.unitCostBase !== null
        ? parseDecimal6(payload.unitCostBase)
        : 0n;
    if (unitBase6 === 0n && purchasePrice6 > 0n) {
      // purchase price per purchase unit -> cost per base inventory unit
      unitBase6 = divRoundBigInt(purchasePrice6 * 1_000_000n, safeCf6, roundingMode);
    }
    landedTotal4 = divRoundBigInt(qty6 * unitBase6, SCALE_QTY_COST, roundingMode);
    landedTotal4 += parseDecimal4(payload.freightAllocated ?? 0);
    landedTotal4 += parseDecimal4(payload.taxAllocated ?? 0);
    landedTotal4 += parseDecimal4(payload.otherLandedCost ?? 0);
    landedTotal4 -= parseDecimal4(payload.discountAmount ?? 0);
  }
  if (landedTotal4 < 0n) {
    throw new AccountingError(400, 'Landed lot cost cannot be negative', 'NEGATIVE_LANDED_COST');
  }
  const landedUnit6 = divRoundBigInt(landedTotal4 * SCALE_TOTAL_TO_UNIT, qty6, roundingMode);

  const lotNumber =
    (payload.lotNumber || '').trim() ||
    (await nextLotNumber(tx, companyId, Number(payload.itemId)));

  const ins = await tx.query<any>(
    `INSERT INTO inventory_lots (
       company_id, item_id, lot_number, receipt_date, quantity_on_hand,
       received_qty_base, remaining_qty_base, base_unit, purchase_unit, conversion_factor,
       purchase_unit_price, discount_amount, freight_allocated, tax_allocated,
       other_landed_cost, landed_total_cost, landed_unit_cost_base,
       currency_code, fx_rate, location, lot_status, source_type, source_id,
       goods_receipt_id, purchase_order_id, supplier_id, receipt_at,
       is_opening_migration, notes, created_by
     ) VALUES (
       $1, $2, $3, COALESCE($4::TIMESTAMPTZ, NOW())::date, $5::NUMERIC(19,6),
       $5::NUMERIC(19,6), $5::NUMERIC(19,6), $6, $7, $8::NUMERIC(19,6),
       $9::NUMERIC(19,6), $10::NUMERIC(19,4), $11::NUMERIC(19,4), $12::NUMERIC(19,4),
       $13::NUMERIC(19,4), $14::NUMERIC(19,4), $15::NUMERIC(19,6),
       $16, $17::NUMERIC(19,8), $18, 'open', $19, $20,
       $21, $22, $23, COALESCE($4::TIMESTAMPTZ, NOW()),
       $24, $25, $26
     ) RETURNING *`,
    [
      companyId,
      Number(payload.itemId),
      lotNumber,
      payload.receiptAt || null,
      formatDecimal6(qty6),
      payload.baseUnit || item.usage_unit || 'Unit',
      payload.purchaseUnit || item.purchase_unit || 'Unit',
      formatDecimal6(safeCf6),
      formatDecimal6(purchasePrice6 || landedUnit6),
      formatDecimal4(parseDecimal4(payload.discountAmount ?? 0)),
      formatDecimal4(parseDecimal4(payload.freightAllocated ?? 0)),
      formatDecimal4(parseDecimal4(payload.taxAllocated ?? 0)),
      formatDecimal4(parseDecimal4(payload.otherLandedCost ?? 0)),
      formatDecimal4(landedTotal4),
      formatDecimal6(landedUnit6),
      payload.currencyCode ? String(payload.currencyCode).slice(0, 3) : null,
      payload.fxRate === undefined || payload.fxRate === null ? null : String(payload.fxRate),
      payload.location || item.location || 'Main',
      payload.sourceType,
      Number(payload.sourceId) || 0,
      payload.goodsReceiptId ?? null,
      payload.purchaseOrderId ?? null,
      payload.supplierId ?? null,
      Boolean(payload.isOpeningMigration),
      payload.notes ?? null,
      actor.userId ?? null,
    ]
  );

  await syncItemValuationFromLots(tx, companyId, Number(payload.itemId));
  return mapLot(ins.rows[0], roundingMode);
}

/**
 * Allocate a stock issue against open lots in deterministic FIFO order.
 *
 * Ordering is by the immutable posting sequence `receipt_seq` (assigned once
 * by the database identity sequence), then lot id — never by receipt timestamp,
 * supplier, price, or alphabet. Using the sequence means a backdated receipt
 * cannot silently reorder already-posted lots. Row locks (`FOR UPDATE`) make
 * concurrent issues serialise on the same lots so a lot can never be
 * over-consumed.
 */
export async function allocateFifoForIssue(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  input: LotAllocationRequest
): Promise<LotAllocationResult> {
  const itemId = Number(input.itemId);
  const qty6 = parseDecimal6(input.quantityBase);
  if (qty6 <= 0n) {
    throw new AccountingError(400, 'Issue quantity must be greater than zero', 'INVALID_ISSUE_QTY');
  }

  const item = await requireItem(tx, companyId, itemId);
  // Transaction-scoped per-item lock. Row locks alone are not enough on every
  // driver; the advisory lock serialises concurrent issues for the same item
  // across connections and is released automatically on commit/rollback.
  await tx.query(`SELECT pg_advisory_xact_lock($1::int, $2::int)`, [companyId, itemId]);
  const manual = Array.isArray(input.manualAllocations)
    ? input.manualAllocations
    : Array.isArray(input.manualLotAllocations)
      ? input.manualLotAllocations
      : null;
  await ensureOpeningLotsForItem(tx, companyId, itemId, actor);

  const lotParams: any[] = [companyId, itemId];
  let locClause = '';
  if (input.location) {
    lotParams.push(String(input.location));
    locClause = ` AND (location IS NULL OR lower(location) = lower($${lotParams.length}))`;
  }
  const lotsRes = await tx.query<any>(
    `SELECT * FROM inventory_lots
      WHERE company_id = $1 AND item_id = $2
        AND lot_status = 'open' AND remaining_qty_base > 0${locClause}
      ORDER BY receipt_seq ASC, id ASC
      FOR UPDATE`,
    lotParams
  );
  const lots = lotsRes.rows;

  const picks: Array<{ lot: any; qty6: bigint; manual: boolean }> = [];
  if (manual && manual.length > 0) {
    if (!String(input.overrideReason || '').trim()) {
      throw new AccountingError(
        400,
        'A manual FIFO lot override requires a reason',
        'LOT_OVERRIDE_REASON_REQUIRED'
      );
    }
    const byId = new Map(lots.map(l => [Number(l.id), l]));
    let manualTotal6 = 0n;
    for (const pick of manual) {
      const lot = byId.get(Number(pick.lotId));
      if (!lot) {
        throw new AccountingError(400, `Lot ${pick.lotId} is not an open lot for this item`, 'LOT_NOT_AVAILABLE');
      }
      const pickQty6 = parseDecimal6(pick.qty ?? pick.quantityBase ?? 0);
      if (pickQty6 <= 0n) continue;
      const available6 = parseDecimal6(lot.remaining_qty_base);
      if (pickQty6 > available6) {
        throw new AccountingError(
          409,
          `Lot ${lot.lot_number} has only ${formatDecimal6(available6)} available`,
          'LOT_INSUFFICIENT_QTY'
        );
      }
      picks.push({ lot, qty6: pickQty6, manual: true });
      manualTotal6 += pickQty6;
    }
    if (manualTotal6 !== qty6) {
      throw new AccountingError(
        400,
        `Manual lot allocations total ${formatDecimal6(manualTotal6)} but the issue is ${formatDecimal6(qty6)}`,
        'LOT_ALLOCATION_TOTAL_MISMATCH'
      );
    }
  } else {
    let remaining6 = qty6;
    for (const lot of lots) {
      if (remaining6 <= 0n) break;
      const available6 = parseDecimal6(lot.remaining_qty_base);
      if (available6 <= 0n) continue;
      const take6 = available6 < remaining6 ? available6 : remaining6;
      picks.push({ lot, qty6: take6, manual: false });
      remaining6 -= take6;
    }
    if (remaining6 > 0n) {
      const shortage6 = remaining6;
      const onHand6 = parseDecimal6(item.on_hand ?? '0');
      throw new AccountingError(
        409,
        `Insufficient lot-tracked stock for "${item.name}": shortage ${formatDecimal6(shortage6)} ${item.usage_unit || 'units'} (on hand ${formatDecimal6(onHand6)}). Post an authorized receipt or opening-balance migration first.`,
        'INSUFFICIENT_LOT_STOCK'
      );
    }
  }

  const roundingMode = await getRoundingMode(tx, companyId);
  const allocations: LotAllocationRow[] = [];
  let totalCost4 = 0n;
  for (const pick of picks) {
    const unit6 = effectiveUnitCost6(pick.lot, roundingMode);
    const extended4 = divRoundBigInt(pick.qty6 * unit6, SCALE_QTY_COST, roundingMode);
    const available6 = parseDecimal6(pick.lot.remaining_qty_base);
    const next6 = available6 - pick.qty6;
    await tx.query(
      `UPDATE inventory_lots
          SET remaining_qty_base = $3::NUMERIC(19,6),
              quantity_on_hand = $3::NUMERIC(19,6),
              lot_status = CASE WHEN $3::NUMERIC(19,6) = 0 THEN 'closed' ELSE lot_status END
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(pick.lot.id), formatDecimal6(next6)]
    );
    const ins = await tx.query<any>(
      `INSERT INTO inventory_lot_allocations (
         company_id, lot_id, item_id, qty_base, lot_unit_cost_base, extended_cost,
         source_type, source_id, manual_override, override_reason, override_by, created_by
       ) VALUES ($1, $2, $3, $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,4),
                 $7, $8, $9, $10, $11, $11)
       RETURNING *`,
      [
        companyId,
        Number(pick.lot.id),
        itemId,
        formatDecimal6(-pick.qty6),
        formatDecimal6(unit6),
        formatDecimal4(-extended4),
        input.sourceType,
        Number(input.sourceId) || 0,
        pick.manual,
        pick.manual ? String(input.overrideReason || '').trim() : null,
        pick.manual ? actor?.userId ?? null : null,
      ]
    );
    allocations.push(mapAllocation({ ...ins.rows[0], lot_number: pick.lot.lot_number }));
    totalCost4 += extended4;
  }

  await syncItemValuationFromLots(tx, companyId, itemId);

  return {
    itemId,
    quantityBase: formatDecimal6(qty6),
    totalCost: formatDecimal4(totalCost4),
    unitCostBase:
      qty6 > 0n ? formatDecimal6(divRoundBigInt(totalCost4 * SCALE_TOTAL_TO_UNIT, qty6, roundingMode)) : '0.000000',
    allocations,
  };
}

/**
 * Return quantity to a specific lot (unused material, customer return with
 * traceable origin). The lot cost is the original allocation cost, not the
 * current replacement cost.
 */
export async function returnQtyToLot(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    lotId: number;
    quantityBase: string | number;
    sourceType: string;
    sourceId: number;
    reversalOfAllocationId?: number | null;
    location?: string | null;
  }
): Promise<LotAllocationRow> {
  const qty6 = parseDecimal6(input.quantityBase);
  if (qty6 <= 0n) {
    throw new AccountingError(400, 'Return quantity must be greater than zero', 'INVALID_RETURN_QTY');
  }
  const lotRes = await tx.query<any>(
    `SELECT * FROM inventory_lots WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(input.lotId)]
  );
  if (lotRes.rows.length === 0) {
    throw new AccountingError(404, 'Inventory lot not found', 'LOT_NOT_FOUND');
  }
  const roundingMode = await getRoundingMode(tx, companyId);
  const lot = lotRes.rows[0];
  const unit6 = effectiveUnitCost6(lot, roundingMode);
  const extended4 = divRoundBigInt(qty6 * unit6, SCALE_QTY_COST, roundingMode);
  const next6 = parseDecimal6(lot.remaining_qty_base) + qty6;
  if (next6 > parseDecimal6(lot.received_qty_base)) {
    throw new AccountingError(
      409,
      `Return would exceed the original received quantity of lot ${lot.lot_number}`,
      'LOT_RETURN_EXCEEDS_RECEIPT'
    );
  }
  await tx.query(
    `UPDATE inventory_lots
        SET remaining_qty_base = $3::NUMERIC(19,6),
            quantity_on_hand = $3::NUMERIC(19,6),
            lot_status = 'open'
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(lot.id), formatDecimal6(next6)]
  );
  const ins = await tx.query<any>(
    `INSERT INTO inventory_lot_allocations (
       company_id, lot_id, item_id, qty_base, lot_unit_cost_base, extended_cost,
       source_type, source_id, reversal_of_allocation_id, created_by
     ) VALUES ($1, $2, $3, $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,4),
               $7, $8, $9, $10)
     RETURNING *`,
    [
      companyId,
      Number(lot.id),
      Number(lot.item_id),
      formatDecimal6(qty6),
      formatDecimal6(unit6),
      formatDecimal4(extended4),
      input.sourceType,
      Number(input.sourceId) || 0,
      input.reversalOfAllocationId ?? null,
      actor.userId ?? null,
    ]
  );
  await syncItemValuationFromLots(tx, companyId, Number(lot.item_id));
  return mapAllocation({ ...ins.rows[0], lot_number: lot.lot_number });
}

/**
 * Allocate a return to the lots that originally supplied the issue. Falls back
 * to a controlled return lot when the original allocations cannot receive it.
 */
export async function returnQtyToOriginatingLots(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    itemId: number;
    quantityBase: string | number;
    sourceType: string;
    sourceId: number;
    originalSourceType?: string | null;
    originalSourceId?: number | null;
    /**
     * Cost to use for a controlled return lot when the originating lot cannot
     * receive the goods. Callers pass the original issue cost, never a
     * current replacement/weighted-average price.
     */
    fallbackUnitCostBase?: string | number | null;
  }
): Promise<{ totalCost: string; allocations: LotAllocationRow[] }> {
  let remaining6 = parseDecimal6(input.quantityBase);
  if (remaining6 <= 0n) {
    throw new AccountingError(400, 'Return quantity must be greater than zero', 'INVALID_RETURN_QTY');
  }
  const allocations: LotAllocationRow[] = [];
  let total4 = 0n;

  if (input.originalSourceType && input.originalSourceId != null) {
    const orig = await tx.query<any>(
      `SELECT a.*, l.lot_number, l.lot_status, l.received_qty_base::text, l.remaining_qty_base::text
         FROM inventory_lot_allocations a
         JOIN inventory_lots l ON l.company_id = a.company_id AND l.id = a.lot_id
        WHERE a.company_id = $1 AND a.item_id = $2
          AND a.source_type = $3 AND a.source_id = $4
          AND a.qty_base < 0 AND a.reversal_of_allocation_id IS NULL
        ORDER BY a.id DESC
        FOR UPDATE OF a`,
      [companyId, Number(input.itemId), input.originalSourceType, Number(input.originalSourceId)]
    );
    for (const alloc of orig.rows) {
      if (remaining6 <= 0n) break;
      if (alloc.lot_status === 'voided') continue;
      const issued6 = -parseDecimal6(alloc.qty_base);
      const alreadyReturned = await tx.query<{ qty: string }>(
        `SELECT COALESCE(SUM(qty_base), 0)::text AS qty
           FROM inventory_lot_allocations
          WHERE company_id = $1 AND reversal_of_allocation_id = $2`,
        [companyId, Number(alloc.id)]
      );
      const returned6 = parseDecimal6(alreadyReturned.rows[0]?.qty ?? '0');
      const openToReturn6 = issued6 - returned6;
      if (openToReturn6 <= 0n) continue;
      const lotCapacity6 =
        parseDecimal6(alloc.received_qty_base ?? '0') - parseDecimal6(alloc.remaining_qty_base ?? '0');
      if (lotCapacity6 <= 0n) continue;
      let take6 = openToReturn6 < remaining6 ? openToReturn6 : remaining6;
      if (take6 > lotCapacity6) take6 = lotCapacity6;
      const returned = await returnQtyToLot(tx, companyId, actor, {
        lotId: Number(alloc.lot_id),
        quantityBase: formatDecimal6(take6),
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        reversalOfAllocationId: Number(alloc.id),
      });
      allocations.push(returned);
      total4 += parseDecimal4(returned.extendedCost);
      remaining6 -= take6;
    }
  }

  if (remaining6 > 0n) {
    // Controlled return lot: preserves the original issue cost basis when the
    // original lot cannot legitimately receive the goods.
    const item = await requireItem(tx, companyId, Number(input.itemId));
    const fallback6 = parseDecimal6(input.fallbackUnitCostBase ?? '0');
    const unit6 =
      fallback6 > 0n
        ? fallback6
        : parseDecimal6(item.avg_cost ?? '0') > 0n
          ? parseDecimal6(item.avg_cost)
          : parseDecimal6(item.unit_cost ?? '0');
    const retLotNumber = await nextLotNumber(tx, companyId, Number(input.itemId), 'RET');
    const lot = await createLotOnReceipt(tx, companyId, actor, {
      itemId: Number(input.itemId),
      quantityBase: formatDecimal6(remaining6),
      unitCostBase: formatDecimal6(unit6),
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      lotNumber: retLotNumber,
      location: item.location || 'Main',
      notes: 'Controlled return lot (original lot unavailable)',
    });
    if (lot) {
      const roundingMode = await getRoundingMode(tx, companyId);
      const value4 = divRoundBigInt(remaining6 * unit6, SCALE_QTY_COST, roundingMode);
      total4 += value4;
      allocations.push({
        id: 0,
        lotId: lot.id,
        itemId: lot.itemId,
        lotNumber: lot.lotNumber,
        allocatedAt: lot.createdAt,
        qtyBase: formatDecimal6(remaining6),
        lotUnitCostBase: formatDecimal6(unit6),
        extendedCost: formatDecimal4(value4),
        sourceType: input.sourceType,
        sourceId: Number(input.sourceId) || 0,
        manualOverride: false,
        overrideReason: null,
        reversalOfAllocationId: null,
      });
    }
  }

  return { totalCost: formatDecimal4(total4), allocations };
}

/**
 * Restock returned customer goods and record their inspection disposition.
 *
 * The cost always comes from the original issue allocations (or the explicit
 * original issue cost supplied by the caller). A return is never valued at the
 * current purchase or replacement price. Quantities are applied to item and
 * variant on-hand balances and written to the inventory movement ledger exactly
 * once per return.
 */
export async function restockReturnedGoods(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    itemId: number;
    quantityBase: string | number;
    variantId?: number | null;
    sourceType: string;
    sourceId: number;
    originalSourceType: string;
    originalSourceId: number;
    fallbackUnitCostBase?: string | number | null;
    conditionNotes?: string | null;
    location?: string | null;
    journalTxnId?: number | null;
  }
): Promise<{ allocations: LotAllocationRow[]; totalCost: string; movementId: number; unitCostBase: string }> {
  const qty6 = parseDecimal6(input.quantityBase);
  if (qty6 <= 0n) {
    throw new AccountingError(400, 'Return quantity must be greater than zero', 'INVALID_RETURN_QTY');
  }
  const item = await requireItem(tx, companyId, Number(input.itemId));
  const returned = await returnQtyToOriginatingLots(tx, companyId, actor, {
    itemId: Number(input.itemId),
    quantityBase: formatDecimal6(qty6),
    sourceType: input.sourceType,
    sourceId: Number(input.sourceId),
    originalSourceType: input.originalSourceType,
    originalSourceId: Number(input.originalSourceId),
    fallbackUnitCostBase: input.fallbackUnitCostBase ?? null,
  });

  let restored6 = 0n;
  for (const a of returned.allocations) restored6 += parseDecimal6(a.qtyBase);
  if (restored6 !== qty6) {
    throw new AccountingError(
      409,
      `Return restocked ${formatDecimal6(restored6)} of the requested ${formatDecimal6(qty6)} base units`,
      'RETURN_RESTOCK_INCOMPLETE'
    );
  }

  const roundingMode = await getRoundingMode(tx, companyId);
  const total4 = parseDecimal4(returned.totalCost);
  const unit6 = divRoundBigInt(total4 * SCALE_TOTAL_TO_UNIT, qty6, roundingMode);
  const nextOnHand6 = parseDecimal6(item.on_hand) + qty6;
  await tx.query(
    `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
    [companyId, Number(input.itemId), formatDecimal6(nextOnHand6)]
  );
  let nextVarOnHand6: bigint | null = null;
  if (input.variantId) {
    const vUpd = await tx.query<{ on_hand: string }>(
      `UPDATE item_variants
          SET on_hand = on_hand + $4::NUMERIC(19,6)
        WHERE company_id = $1 AND id = $2 AND item_id = $3
        RETURNING on_hand::text`,
      [companyId, Number(input.variantId), Number(input.itemId), formatDecimal6(qty6)]
    );
    if (vUpd.rows.length > 0) nextVarOnHand6 = parseDecimal6(vUpd.rows[0].on_hand);
  }

  const targetLoc = (input.location || item.location || 'Main').trim() || 'Main';
  const existingBalCheck = await tx.query<{ id: number }>(
    `SELECT id
       FROM stock_balances
      WHERE company_id = $1 AND item_id = $2 AND COALESCE(variant_id, 0) = COALESCE($3, 0)
      LIMIT 1`,
    [companyId, Number(input.itemId), input.variantId ?? null]
  );
  if (existingBalCheck.rows.length === 0) {
    const seedQty6 = nextVarOnHand6 !== null ? nextVarOnHand6 : nextOnHand6;
    await tx.query(
      `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty)
       VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6))`,
      [companyId, Number(input.itemId), input.variantId ?? null, targetLoc, formatDecimal6(seedQty6)]
    );
  } else {
    const locUpd = await tx.query(
      `UPDATE stock_balances
          SET qty = qty + $4::NUMERIC(19,6), updated_at = NOW()
        WHERE company_id = $1 AND item_id = $2
          AND COALESCE(variant_id, 0) = COALESCE($3, 0)
          AND LOWER(location) = LOWER($5)`,
      [companyId, Number(input.itemId), input.variantId ?? null, formatDecimal6(qty6), targetLoc]
    );
    if ((locUpd.rowCount ?? 0) === 0) {
      await tx.query(
        `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty)
         VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6))`,
        [companyId, Number(input.itemId), input.variantId ?? null, targetLoc, formatDecimal6(qty6)]
      );
    }
  }

  const mov = await tx.query<{ id: number }>(
    `INSERT INTO inventory_movements (
       company_id, item_id, variant_id, movement_type, quantity_delta, unit_cost,
       balance_qty, balance_avg_cost, source_type, source_id, location
     ) VALUES ($1, $2, $3, 'return_in', $4::NUMERIC(19,6), $5::NUMERIC(19,6),
               $6::NUMERIC(19,6), $5::NUMERIC(19,6), $7, $8, $9)
     RETURNING id`,
    [
      companyId,
      Number(input.itemId),
      input.variantId ?? null,
      formatDecimal6(qty6),
      formatDecimal6(unit6),
      formatDecimal6(nextOnHand6),
      input.sourceType,
      Number(input.sourceId),
      input.location || item.location || 'Main',
    ]
  );

  for (const a of returned.allocations) {
    await tx.query(
      `INSERT INTO customer_return_dispositions (
         company_id, source_type, source_id, item_id, variant_id, quantity,
         disposition, condition_notes, original_source_type, original_source_id,
         lot_id, unit_cost_base, total_value, journal_txn_id, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6::NUMERIC(19,6), 'restock', $7, $8, $9,
                 $10, $11::NUMERIC(19,6), $12::NUMERIC(19,4), $13, $14)`,
      [
        companyId,
        input.sourceType,
        Number(input.sourceId),
        Number(input.itemId),
        input.variantId ?? null,
        a.qtyBase,
        input.conditionNotes?.trim() || null,
        input.originalSourceType,
        Number(input.originalSourceId),
        a.lotId || null,
        a.lotUnitCostBase,
        a.extendedCost,
        input.journalTxnId ?? null,
        actor.userId ?? null,
      ]
    );
  }

  return {
    allocations: returned.allocations,
    totalCost: formatDecimal4(total4),
    movementId: Number(mov.rows[0].id),
    unitCostBase: formatDecimal6(unit6),
  };
}

/**
 * Record a non-restocking inspection disposition (scrap / quarantine / return
 * to supplier) without touching inventory or its valuation.
 */
export async function recordReturnDisposition(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    itemId: number;
    variantId?: number | null;
    quantityBase: string | number;
    disposition: 'scrap' | 'quarantine' | 'return_to_supplier';
    sourceType: string;
    sourceId: number;
    originalSourceType?: string | null;
    originalSourceId?: number | null;
    conditionNotes?: string | null;
    unitCostBase?: string | number | null;
    journalTxnId?: number | null;
  }
): Promise<void> {
  const qty6 = parseDecimal6(input.quantityBase);
  if (qty6 <= 0n) {
    throw new AccountingError(400, 'Disposition quantity must be greater than zero', 'INVALID_RETURN_QTY');
  }
  await tx.query(
    `INSERT INTO customer_return_dispositions (
       company_id, source_type, source_id, item_id, variant_id, quantity,
       disposition, condition_notes, original_source_type, original_source_id,
       unit_cost_base, total_value, journal_txn_id, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6::NUMERIC(19,6), $7, $8, $9, $10,
               $11::NUMERIC(19,6), 0.0000, $12, $13)`,
    [
      companyId,
      input.sourceType,
      Number(input.sourceId),
      Number(input.itemId),
      input.variantId ?? null,
      formatDecimal6(qty6),
      input.disposition,
      input.conditionNotes?.trim() || null,
      input.originalSourceType ?? null,
      input.originalSourceId ?? null,
      formatDecimal6(parseDecimal6(input.unitCostBase ?? 0)),
      input.journalTxnId ?? null,
      actor.userId ?? null,
    ]
  );
}

/**
 * Reverse every issue allocation for a source document (void / reversal).
 * Restores quantity to the originating lots at their original cost.
 */
export async function reverseLotAllocationsForSource(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { sourceType: string; sourceId: number; reason?: string | null }
): Promise<{ restoredCost: string; count: number }> {
  const rows = await tx.query<any>(
    `SELECT a.*, l.lot_number
       FROM inventory_lot_allocations a
       JOIN inventory_lots l ON l.company_id = a.company_id AND l.id = a.lot_id
      WHERE a.company_id = $1 AND a.source_type = $2 AND a.source_id = $3
        AND a.qty_base < 0 AND a.reversal_of_allocation_id IS NULL
      ORDER BY a.id DESC
      FOR UPDATE OF a`,
    [companyId, input.sourceType, Number(input.sourceId)]
  );
  let restored4 = 0n;
  let count = 0;
  for (const alloc of rows.rows) {
    const already = await tx.query<{ qty: string }>(
      `SELECT COALESCE(SUM(qty_base), 0)::text AS qty
         FROM inventory_lot_allocations
        WHERE company_id = $1 AND reversal_of_allocation_id = $2`,
      [companyId, Number(alloc.id)]
    );
    const issued6 = -parseDecimal6(alloc.qty_base);
    const returned6 = parseDecimal6(already.rows[0]?.qty ?? '0');
    const outstanding6 = issued6 - returned6;
    if (outstanding6 <= 0n) continue;
    const returned = await returnQtyToLot(tx, companyId, actor, {
      lotId: Number(alloc.lot_id),
      quantityBase: formatDecimal6(outstanding6),
      sourceType: input.sourceType,
      sourceId: Number(input.sourceId),
      reversalOfAllocationId: Number(alloc.id),
    });
    restored4 += parseDecimal4(returned.extendedCost);
    count += 1;
  }
  return { restoredCost: formatDecimal4(restored4), count };
}

/**
 * Move lot quantity between locations. A partial transfer splits the layer
 * into a child lot with an identical cost basis and original receipt date, so
 * FIFO ordering and cost identity survive the move.
 */
export async function transferLotsFifo(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    itemId: number;
    quantityBase: string | number;
    fromLocation: string;
    toLocation: string;
    sourceId: number;
    lotId?: number | null;
  }
): Promise<{ transferred: string; childLotIds: number[] }> {
  let remaining6 = parseDecimal6(input.quantityBase);
  if (remaining6 <= 0n) return { transferred: '0.000000', childLotIds: [] };
  await ensureOpeningLotsForItem(tx, companyId, Number(input.itemId), actor);

  const params: any[] = [companyId, Number(input.itemId), input.fromLocation];
  let lotClause = '';
  if (input.lotId) {
    params.push(Number(input.lotId));
    lotClause = ` AND id = $${params.length}`;
  }
  const reseq = await tx.query<any>(
    `SELECT * FROM inventory_lots
      WHERE company_id = $1 AND item_id = $2
        AND lot_status = 'open' AND remaining_qty_base > 0
        AND (location IS NULL OR lower(location) = lower($3))${lotClause}
      ORDER BY receipt_seq ASC, id ASC
      FOR UPDATE`,
    params
  );

  const roundingMode = await getRoundingMode(tx, companyId);
  const childLotIds: number[] = [];
  for (const lot of reseq.rows) {
    if (remaining6 <= 0n) break;
    const available6 = parseDecimal6(lot.remaining_qty_base);
    if (available6 <= 0n) continue;
    const take6 = available6 < remaining6 ? available6 : remaining6;
    if (available6 === take6) {
      await tx.query(
        `UPDATE inventory_lots SET location = $3 WHERE company_id = $1 AND id = $2`,
        [companyId, Number(lot.id), input.toLocation]
      );
    } else {
      const next6 = available6 - take6;
      await tx.query(
        `UPDATE inventory_lots
            SET remaining_qty_base = $3::NUMERIC(19,6), quantity_on_hand = $3::NUMERIC(19,6)
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(lot.id), formatDecimal6(next6)]
      );
      const child = await tx.query<any>(
        `INSERT INTO inventory_lots (
           company_id, item_id, lot_number, receipt_date, quantity_on_hand,
           received_qty_base, remaining_qty_base, base_unit, purchase_unit, conversion_factor,
           purchase_unit_price, landed_unit_cost_base, landed_total_cost,
           currency_code, fx_rate, location, lot_status, source_type, source_id,
           receipt_at, parent_lot_id, notes, created_by
         ) VALUES (
           $1, $2, $3, $4::date, $5::NUMERIC(19,6),
           $5::NUMERIC(19,6), $5::NUMERIC(19,6), $6, $7, $8::NUMERIC(19,6),
           $9::NUMERIC(19,6), $10::NUMERIC(19,6), $11::NUMERIC(19,4),
           $12, $13::NUMERIC(19,8), $14, 'open', 'transfer', $15,
           $16, $17, $18, $19
         ) RETURNING id`,
        [
          companyId,
          Number(lot.item_id),
          await nextLotNumber(tx, companyId, Number(lot.item_id), `${lot.lot_number}-T`),
          lot.receipt_at,
          formatDecimal6(take6),
          lot.base_unit,
          lot.purchase_unit,
          lot.conversion_factor,
          lot.purchase_unit_price,
          lot.landed_unit_cost_base,
          formatDecimal4(divRoundBigInt(take6 * effectiveUnitCost6(lot, roundingMode), SCALE_QTY_COST, roundingMode)),
          lot.currency_code,
          lot.fx_rate,
          input.toLocation,
          Number(input.sourceId) || 0,
          lot.receipt_at,
          Number(lot.id),
          `Transfer split from ${lot.lot_number}`,
          actor.userId ?? null,
        ]
      );
      childLotIds.push(Number(child.rows[0].id));
    }
    remaining6 -= take6;
  }
  await syncItemValuationFromLots(tx, companyId, Number(input.itemId));
  return { transferred: formatDecimal6(parseDecimal6(input.quantityBase) - remaining6), childLotIds };
}

/**
 * Void the cost layers created by a reversed receipt (e.g. voided bill). The
 * reversal is refused when any received quantity has already been consumed, so
 * a posted issue can never be silently un-costed.
 */
export async function reverseReceiptLotsForSource(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { sourceType: string; sourceId: number }
): Promise<{ voidedLots: number }> {
  const lotsRes = await tx.query<any>(
    `SELECT id, item_id, lot_number, received_qty_base::text, remaining_qty_base::text
       FROM inventory_lots
      WHERE company_id = $1 AND source_type = $2 AND source_id = $3 AND lot_status <> 'voided'
      FOR UPDATE`,
    [companyId, input.sourceType, Number(input.sourceId)]
  );
  const itemIds = new Set<number>();
  for (const lot of lotsRes.rows) {
    const received6 = parseDecimal6(lot.received_qty_base);
    const remaining6 = parseDecimal6(lot.remaining_qty_base);
    if (remaining6 < received6) {
      throw new AccountingError(
        409,
        `Cannot reverse receipt: lot ${lot.lot_number} has already had stock consumed`,
        'LOT_ALREADY_CONSUMED'
      );
    }
    await tx.query(
      `UPDATE inventory_lots
          SET remaining_qty_base = 0, quantity_on_hand = 0, lot_status = 'voided'
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(lot.id)]
    );
    itemIds.add(Number(lot.item_id));
  }
  for (const itemId of itemIds) {
    await syncItemValuationFromLots(tx, companyId, itemId);
  }
  if (lotsRes.rows.length > 0) {
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'INVENTORY_RECEIPT_LOTS_REVERSED',
      tableName: 'inventory_lots',
      recordId: Number(input.sourceId),
      newValues: { sourceType: input.sourceType, sourceId: Number(input.sourceId), lots: lotsRes.rows.length },
    });
  }
  return { voidedLots: lotsRes.rows.length };
}

/**
 * Recompute the item's carrying value/avg cost from its open lots so legacy
 * readers (reports, BOM roll-ups) and the FIFO subledger never disagree.
 */
export async function syncItemValuationFromLots(
  tx: Transaction,
  companyId: number,
  itemId: number
): Promise<{ quantity: string; value: string; unitCost: string }> {
  const res = await tx.query<any>(
    `SELECT remaining_qty_base, landed_unit_cost_base, landed_total_cost, cost_adjustment_total, received_qty_base
       FROM inventory_lots
      WHERE company_id = $1 AND item_id = $2 AND lot_status = 'open'`,
    [companyId, itemId]
  );
  const roundingMode = await getRoundingMode(tx, companyId);
  let qty6 = 0n;
  let value4 = 0n;
  for (const row of res.rows) {
    const r6 = parseDecimal6(row.remaining_qty_base);
    qty6 += r6;
    value4 += divRoundBigInt(r6 * effectiveUnitCost6(row, roundingMode), SCALE_QTY_COST, roundingMode);
  }
  const avg6 = qty6 > 0n ? divRoundBigInt(value4 * SCALE_TOTAL_TO_UNIT, qty6, roundingMode) : 0n;
  await tx.query(
    `UPDATE inventory_items
        SET avg_cost = $3::NUMERIC(19,6)
      WHERE company_id = $1 AND id = $2`,
    [companyId, itemId, formatDecimal6(avg6)]
  );
  return { quantity: formatDecimal6(qty6), value: formatDecimal4(value4), unitCost: formatDecimal6(avg6) };
}

/**
 * Controlled late landed-cost adjustment. The original lot cost stays
 * immutable; the adjustment is split between remaining stock and already
 * consumed value and written to the adjustment ledger. When an offset account
 * is supplied the corresponding GL entry is posted.
 */
export async function applyLandedCostAdjustment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  payload: {
    lotId: number;
    adjustmentType?: string | null;
    sourceType?: string | null;
    sourceId?: number | null;
    totalAdjustmentAmount: string | number;
    reason?: string | null;
    offsetAccountId?: number | null;
    txnDate?: string | null;
  }
): Promise<Record<string, unknown>> {
  const amount4 = parseDecimal4(payload.totalAdjustmentAmount);
  if (amount4 === 0n) {
    throw new AccountingError(400, 'Landed-cost adjustment must not be zero', 'ZERO_ADJUSTMENT');
  }
  const lotRes = await tx.query<any>(
    `SELECT * FROM inventory_lots WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(payload.lotId)]
  );
  if (lotRes.rows.length === 0) {
    throw new AccountingError(404, 'Inventory lot not found', 'LOT_NOT_FOUND');
  }
  const lot = lotRes.rows[0];
  const received6 = parseDecimal6(lot.received_qty_base);
  if (received6 <= 0n) {
    throw new AccountingError(409, 'Landed-cost adjustments require a realised receipt quantity', 'LOT_EMPTY');
  }
  const remaining6 = parseDecimal6(lot.remaining_qty_base);

  const roundingMode = await getRoundingMode(tx, companyId);
  const prevUnit6 = effectiveUnitCost6(lot, roundingMode);
  // Split the adjustment pro-rata: the portion attached to remaining stock
  // restates carrying value; the consumed portion is a COGS/production variance.
  const remainingPortion4 = divRoundBigInt(amount4 * remaining6, received6, roundingMode);
  const consumedPortion4 = amount4 - remainingPortion4;
  const nextAdjustmentTotal4 = parseDecimal4(lot.cost_adjustment_total) + amount4;
  const newUnit6 = divRoundBigInt(
    (parseDecimal4(lot.landed_total_cost) + nextAdjustmentTotal4) * SCALE_TOTAL_TO_UNIT,
    received6,
    roundingMode
  );

  await tx.query(
    `UPDATE inventory_lots
        SET cost_adjustment_total = $3::NUMERIC(19,4)
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(lot.id), formatDecimal4(nextAdjustmentTotal4)]
  );

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO inventory_lot_cost_adjustments (
       company_id, lot_id, item_id, adjustment_type, source_type, source_id,
       total_adjustment_amount, remaining_qty_portion, consumed_qty_portion,
       prev_unit_cost_base, new_unit_cost_base, reason, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::NUMERIC(19,4), $8::NUMERIC(19,4), $9::NUMERIC(19,4),
               $10::NUMERIC(19,6), $11::NUMERIC(19,6), $12, $13)
     RETURNING id`,
    [
      companyId,
      Number(lot.id),
      Number(lot.item_id),
      String(payload.adjustmentType || 'other_landed'),
      String(payload.sourceType || 'manual'),
      Number(payload.sourceId || lot.id) || 0,
      formatDecimal4(amount4),
      formatDecimal4(remainingPortion4),
      formatDecimal4(consumedPortion4),
      formatDecimal6(prevUnit6),
      formatDecimal6(newUnit6),
      payload.reason || null,
      actor.userId ?? null,
    ]
  );
  const adjustmentId = Number(ins.rows[0].id);

  let journalTxnId: number | null = null;
  if (payload.offsetAccountId) {
    const item = await requireItem(tx, companyId, Number(lot.item_id));
    const abs4 = amount4 < 0n ? -amount4 : amount4;
    const remAbs4 = remainingPortion4 < 0n ? -remainingPortion4 : remainingPortion4;
    const consAbs4 = consumedPortion4 < 0n ? -consumedPortion4 : consumedPortion4;
    const txnDate =
      payload.txnDate && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.txnDate))
        ? String(payload.txnDate)
        : new Date().toISOString().slice(0, 10);
    const positive = amount4 > 0n;
    const jeLines: Array<{ accountId: number; debit: string; credit: string; description: string }> = [];
    if (remAbs4 > 0n) {
      jeLines.push({
        accountId: Number(item.asset_account_id),
        debit: positive ? formatDecimal4(remAbs4) : '0.0000',
        credit: positive ? '0.0000' : formatDecimal4(remAbs4),
        description: positive ? 'Inventory landed cost (remaining stock)' : 'Inventory landed cost reversal (remaining stock)',
      });
    }
    if (consAbs4 > 0n) {
      jeLines.push({
        accountId: Number(item.cogs_account_id),
        debit: positive ? formatDecimal4(consAbs4) : '0.0000',
        credit: positive ? '0.0000' : formatDecimal4(consAbs4),
        description: positive ? 'Landed-cost variance (consumed stock)' : 'Landed-cost variance reversal (consumed stock)',
      });
    }
    jeLines.push({
      accountId: Number(payload.offsetAccountId),
      debit: positive ? '0.0000' : formatDecimal4(abs4),
      credit: positive ? formatDecimal4(abs4) : '0.0000',
      description: 'Landed-cost offset',
    });
    const posted = await postJournalEntry(tx, companyId, actor, {
      txnDate,
      description: `Landed-cost adjustment — lot ${lot.lot_number}`,
      memo: payload.reason || null,
      sourceType: 'inventory_adjustment',
      sourceId: adjustmentId,
      idempotencyKey: `fifo-landed-cost:${adjustmentId}`,
      lines: jeLines,
    });
    journalTxnId = posted.transaction.id;
    await tx.query(
      `UPDATE inventory_lot_cost_adjustments SET journal_txn_id = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, adjustmentId, journalTxnId]
    );
  }

  await syncItemValuationFromLots(tx, companyId, Number(lot.item_id));

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVENTORY_LOT_LANDED_COST_ADJUSTED',
    tableName: 'inventory_lot_cost_adjustments',
    recordId: adjustmentId,
    newValues: {
      lotId: Number(lot.id),
      lotNumber: lot.lot_number,
      amount: formatDecimal4(amount4),
      remainingPortion: formatDecimal4(remainingPortion4),
      consumedPortion: formatDecimal4(consumedPortion4),
      journalTxnId,
    },
  });

  return {
    adjustmentId,
    lotId: Number(lot.id),
    lotNumber: lot.lot_number,
    totalAdjustmentAmount: formatDecimal4(amount4),
    remainingQtyPortion: formatDecimal4(remainingPortion4),
    consumedQtyPortion: formatDecimal4(consumedPortion4),
    prevUnitCostBase: formatDecimal6(prevUnit6),
    newUnitCostBase: formatDecimal6(newUnit6),
    journalTxnId,
  };
}

/**
 * Create opening-balance lots for every stock-managed item whose on-hand
 * quantity is not covered by an existing layer. Marked
 * `is_opening_migration` and carrying no fabricated supplier / receipt data.
 */
export async function migrateOpeningStockToFifoLots(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  payload?: { notes?: string | null }
): Promise<Record<string, unknown>> {
  const items = await tx.query<any>(
    `SELECT i.id, i.sku, i.name, i.item_type, COALESCE(i.is_stock_managed, FALSE) AS is_stock_managed,
            i.on_hand::text, i.avg_cost::text, i.unit_cost::text,
            COALESCE(SUM(l.remaining_qty_base), 0)::text AS covered_qty
       FROM inventory_items i
       LEFT JOIN inventory_lots l
         ON l.company_id = i.company_id AND l.item_id = i.id AND l.lot_status = 'open'
      WHERE i.company_id = $1 AND i.on_hand > 0
      GROUP BY i.id, i.sku, i.name, i.item_type, i.is_stock_managed, i.on_hand, i.avg_cost, i.unit_cost
      ORDER BY i.id`,
    [companyId]
  );

  const migrated: Array<Record<string, unknown>> = [];
  const skipped: Array<Record<string, unknown>> = [];
  let totalValue4 = 0n;

  for (const item of items.rows) {
    if (!isStockManagedCategory(item.item_type, item.is_stock_managed)) {
      skipped.push({ itemId: Number(item.id), sku: item.sku, reason: 'not_stock_managed' });
      continue;
    }
    const gap6 = parseDecimal6(item.on_hand) - parseDecimal6(item.covered_qty);
    if (gap6 <= 0n) {
      skipped.push({ itemId: Number(item.id), sku: item.sku, reason: 'already_costed' });
      continue;
    }
    const lot = await ensureOpeningLotsForItem(
      tx,
      companyId,
      Number(item.id),
      actor,
      payload?.notes || 'Approved opening-balance migration lot'
    );
    if (lot) {
      migrated.push({
        itemId: Number(item.id),
        sku: item.sku,
        lotId: lot.id,
        lotNumber: lot.lotNumber,
        quantityBase: lot.receivedQtyBase,
        unitCostBase: lot.landedUnitCostBase,
        value: lot.remainingLedgerValue,
      });
      totalValue4 += parseDecimal4(lot.remainingLedgerValue);
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVENTORY_OPENING_LOTS_MIGRATED',
    tableName: 'inventory_lots',
    recordId: companyId,
    newValues: {
      lotsCreated: migrated.length,
      totalValue: formatDecimal4(totalValue4),
      notes: payload?.notes || null,
    },
  });

  return {
    lotsCreated: migrated.length,
    totalValue: formatDecimal4(totalValue4),
    migrated,
    skipped,
    notes: payload?.notes || null,
  };
}

async function loadLots(
  tx: Transaction,
  companyId: number,
  options: { itemId?: number | null; location?: string | null } = {}
): Promise<any[]> {
  const params: any[] = [companyId];
  let clause = '';
  if (options.itemId) {
    params.push(Number(options.itemId));
    clause += ` AND item_id = $${params.length}`;
  }
  if (options.location) {
    params.push(String(options.location));
    clause += ` AND (location IS NULL OR lower(location) = lower($${params.length}))`;
  }
  const res = await tx.query<any>(
    `SELECT * FROM inventory_lots WHERE company_id = $1${clause} ORDER BY receipt_seq ASC, id ASC`,
    params
  );
  return res.rows;
}

export async function getFifoSubledgerValuation(
  tx: Transaction,
  companyId: number,
  options: { itemId?: number | null; location?: string | null } = {}
): Promise<{
  valuationMethod: 'fifo';
  totalSubledgerValue: string;
  glInventoryBalance: string;
  varianceAmount: string;
  isReconciled: boolean;
  /** Auditable split of the subledger-vs-GL difference. Never auto-posted. */
  reconciliation: {
    status:
      | 'reconciled'
      | 'opening_or_history_difference'
      | 'timing_difference_only'
      | 'unresolved_posting_difference';
    openingMigrationLotValue: string;
    uncoveredHistoricalOnHandValue: string;
    legitimateTimingDifferenceValue: string;
    newFifoLayerValue: string;
    newFifoTransactionDifference: string;
    unresolvedFifoPostingDifference: string;
    unrestrictedPostingAllowed: boolean;
    classifications: Array<{
      code:
        | 'opening_migration_difference'
        | 'historical_transactions_without_lot_layers'
        | 'new_fifo_transactions'
        | 'legitimate_timing_differences'
        | 'posting_errors_unresolved';
      amount: string;
      itemIds: number[];
      description: string;
    }>;
    proposedCorrections: Array<{
      code: string;
      autoPosted: false;
      amount: string;
      itemIds: number[];
      action: string;
    }>;
  };
  items: Array<{
    itemId: number;
    fifoTotalValue: string;
    fifoWeightedAvgUnitCostBase: string;
    oldestOpenLotCostBase: string | null;
    latestLandedUnitCostBase: string | null;
    openLotCount: number;
  }>;
  lots: FifoLotRow[];
}> {
  const roundingMode = await getRoundingMode(tx, companyId);
  const rows = await loadLots(tx, companyId, options);
  const lots = rows.map(row => mapLot(row, roundingMode));

  const byItem = new Map<
    number,
    {
      value4: bigint;
      qty6: bigint;
      openLots: FifoLotRow[];
    }
  >();
  for (const lot of lots) {
    const entry = byItem.get(lot.itemId) ?? { value4: 0n, qty6: 0n, openLots: [] };
    const remaining6 = parseDecimal6(lot.remainingQtyBase);
    if (remaining6 > 0n) {
      entry.qty6 += remaining6;
      entry.value4 += parseDecimal4(lot.remainingLedgerValue);
      entry.openLots.push(lot);
    }
    byItem.set(lot.itemId, entry);
  }

  let totalSubledger4 = 0n;
  const items = Array.from(byItem.entries()).map(([itemId, entry]) => {
    totalSubledger4 += entry.value4;
    const open = entry.openLots.slice().sort((a, b) =>
      a.receiptSeq === b.receiptSeq ? a.id - b.id : a.receiptSeq - b.receiptSeq
    );
    return {
      itemId,
      fifoTotalValue: formatDecimal4(entry.value4),
      fifoWeightedAvgUnitCostBase:
        entry.qty6 > 0n
          ? formatDecimal6(divRoundBigInt(entry.value4 * SCALE_TOTAL_TO_UNIT, entry.qty6, roundingMode))
          : '0.000000',
      oldestOpenLotCostBase: open.length > 0 ? open[0].effectiveUnitCostBase : null,
      latestLandedUnitCostBase: open.length > 0 ? open[open.length - 1].landedUnitCostBase : null,
      openLotCount: open.length,
    };
  });

  const glRes = await tx.query<{ bal: string }>(
    `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS bal
       FROM journal_lines jl
       JOIN journal_transactions jt
         ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts a
         ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1
        AND (a.code = '1200' OR a.account_type = 'Inventory')`,
    [companyId]
  );
  const gl4 = parseDecimal4(glRes.rows[0]?.bal ?? '0');
  const variance4 = totalSubledger4 - gl4;

  // Classify every subledger-vs-GL difference. No balancing journal is ever auto-posted.
  let openingValue4 = 0n;
  const openingItemIds = new Set<number>();
  let inTransitLots4 = 0n;
  const inTransitItemIds = new Set<number>();
  for (const lot of lots) {
    const rem6 = parseDecimal6(lot.remainingQtyBase);
    if (rem6 <= 0n) continue;
    if (lot.isOpeningMigration) {
      openingValue4 += parseDecimal4(lot.remainingLedgerValue);
      openingItemIds.add(lot.itemId);
    }
    if ((lot.location || '').toUpperCase().startsWith('IN_TRANSIT::')) {
      inTransitLots4 += parseDecimal4(lot.remainingLedgerValue);
      inTransitItemIds.add(lot.itemId);
    }
  }

  const itemFilterClause = options.itemId ? ` AND id = $2` : '';
  const itemParams: any[] = options.itemId ? [companyId, Number(options.itemId)] : [companyId];
  const itemRes = await tx.query<any>(
    `SELECT id, on_hand::text, avg_cost::text, unit_cost::text
       FROM inventory_items
      WHERE company_id = $1 AND (is_stock_managed = TRUE OR item_type IN ('raw_material','stationery'))${itemFilterClause}`,
    itemParams
  );
  const coveredByItem = new Map<number, bigint>();
  for (const [itemId, entry] of byItem.entries()) coveredByItem.set(itemId, entry.qty6);
  let uncoveredValue4 = 0n;
  const uncoveredItemIds: number[] = [];
  for (const it of itemRes.rows) {
    const itemId = Number(it.id);
    const onHand6 = parseDecimal6(it.on_hand ?? '0');
    const covered6 = coveredByItem.get(itemId) ?? 0n;
    const gap6 = onHand6 - covered6;
    if (gap6 <= 0n) continue;
    const unit6 = parseDecimal6(it.avg_cost ?? '0') > 0n
      ? parseDecimal6(it.avg_cost)
      : parseDecimal6(it.unit_cost ?? '0');
    uncoveredValue4 += divRoundBigInt(gap6 * unit6, SCALE_QTY_COST, roundingMode);
    uncoveredItemIds.push(itemId);
  }

  // Operational FIFO GL movements vs new FIFO lot layers (company-wide when unfiltered).
  const newFifoLayerValue4 = totalSubledger4 - openingValue4 - inTransitLots4;
  const newFifoGlRes = await tx.query<{ bal: string }>(
    `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS bal
       FROM journal_lines jl
       JOIN journal_transactions jt
         ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts a
         ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1
        AND (a.code = '1200' OR a.account_type = 'Inventory')
        AND jt.source_type IN (
          'goods_receipt', 'production_issue', 'production_return', 'production_wip',
          'inventory_adjustment', 'stock_count', 'inventory_damage', 'invoice',
          'sales_receipt', 'pos_sale', 'pos_refund', 'credit_memo', 'inventory_transfer', 'bill'
        )`,
    [companyId]
  );
  const newFifoGl4 = parseDecimal4(newFifoGlRes.rows[0]?.bal ?? '0');
  const newFifoDifference4 = options.itemId ? 0n : newFifoLayerValue4 - newFifoGl4 + inTransitLots4;

  // Timing difference accounts (e.g. 1320 Stock in Transit from two-step transfers, 1210 Purchases in Transit)
  const transitAcctRes = await tx.query<{ code: string; bal: string }>(
    `SELECT a.code, COALESCE(SUM(jl.debit - jl.credit), 0)::text AS bal
       FROM journal_lines jl
       JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1 AND a.code IN ('1210', '1320')
      GROUP BY a.code`,
    [companyId]
  );
  let gl1320_4 = 0n;
  let gl1210_4 = 0n;
  for (const r of transitAcctRes.rows) {
    if (r.code === '1320') gl1320_4 = parseDecimal4(r.bal);
    if (r.code === '1210') gl1210_4 = parseDecimal4(r.bal);
  }
  const timingDifference4 = inTransitLots4 > 0n ? inTransitLots4 : gl1320_4;

  const unexplained4 =
    variance4 === 0n ? 0n : variance4 - openingValue4 + uncoveredValue4 - timingDifference4;
  const newFifoItemIds = Array.from(new Set(lots.filter(l => !l.isOpeningMigration).map(l => l.itemId)));

  const classifications: Array<{
    code:
      | 'opening_migration_difference'
      | 'historical_transactions_without_lot_layers'
      | 'new_fifo_transactions'
      | 'legitimate_timing_differences'
      | 'posting_errors_unresolved';
    amount: string;
    itemIds: number[];
    description: string;
  }> = [
    {
      code: 'opening_migration_difference',
      amount: formatDecimal4(openingValue4),
      itemIds: Array.from(openingItemIds),
      description:
        'Value held in explicitly flagged opening/migration lots; these layers are not a fabricated purchase history.',
    },
    {
      code: 'historical_transactions_without_lot_layers',
      amount: formatDecimal4(-uncoveredValue4),
      itemIds: uncoveredItemIds,
      description:
        'On-hand quantity not yet covered by any cost layer, valued at the item carrying cost for reconciliation only.',
    },
    {
      code: 'new_fifo_transactions',
      amount: formatDecimal4(options.itemId ? newFifoLayerValue4 : newFifoDifference4),
      itemIds: newFifoItemIds,
      description:
        options.itemId
          ? 'Posted FIFO layer value created by the new lot engine for this item.'
          : 'Subledger-vs-GL delta on new FIFO transactions (0.0000 when new FIFO movements and GL 1200 reconcile).',
    },
    {
      code: 'legitimate_timing_differences',
      amount: formatDecimal4(timingDifference4),
      itemIds: Array.from(inTransitItemIds),
      description:
        `Two-step transfers in transit (lots at IN_TRANSIT:: vs GL 1320 balance ${formatDecimal4(gl1320_4)}) and pre-billed purchases in transit (GL 1210 ${formatDecimal4(gl1210_4)}).`,
    },
    {
      code: 'posting_errors_unresolved',
      amount: formatDecimal4(unexplained4),
      itemIds: [],
      description:
        'Residual not explained by opening lots, uncovered historical on-hand, or transit timing; investigate inventory/GL postings before allowing unrestricted production use.',
    },
  ];

  const proposedCorrections: Array<{
    code: string;
    autoPosted: false;
    amount: string;
    itemIds: number[];
    action: string;
  }> = [];
  if (uncoveredValue4 > 0n) {
    proposedCorrections.push({
      code: 'MIGRATE_UNCOVERED_OPENING_STOCK',
      autoPosted: false,
      amount: formatDecimal4(uncoveredValue4),
      itemIds: uncoveredItemIds,
      action:
        'Run POST /api/inventory/migrate-opening-lots to create explicitly flagged opening layers at carrying cost without fabricating purchase history.',
    });
  }
  if (openingValue4 > 0n && variance4 !== 0n) {
    proposedCorrections.push({
      code: 'REVIEW_OPENING_EQUITY_JOURNAL',
      autoPosted: false,
      amount: formatDecimal4(openingValue4),
      itemIds: Array.from(openingItemIds),
      action:
        'Accountant review: verify opening GL 1200 against Opening Balance Equity (3900) and post a controlled opening balance journal if opening lots lack an initial GL debit.',
    });
  }
  if (unexplained4 !== 0n) {
    proposedCorrections.push({
      code: 'RESOLVE_POSTING_ERRORS_BEFORE_CUTOVER',
      autoPosted: false,
      amount: formatDecimal4(unexplained4),
      itemIds: newFifoItemIds,
      action:
        'Do not activate unrestricted production posting while unexplained FIFO/GL discrepancies remain; audit item movements against journal_lines.',
    });
  }

  const status:
    | 'reconciled'
    | 'opening_or_history_difference'
    | 'timing_difference_only'
    | 'unresolved_posting_difference' =
    variance4 === 0n
      ? 'reconciled'
      : unexplained4 === 0n
        ? openingValue4 === 0n && uncoveredValue4 === 0n && timingDifference4 !== 0n
          ? 'timing_difference_only'
          : 'opening_or_history_difference'
        : 'unresolved_posting_difference';

  return {
    valuationMethod: 'fifo',
    totalSubledgerValue: formatDecimal4(totalSubledger4),
    glInventoryBalance: formatDecimal4(gl4),
    varianceAmount: formatDecimal4(variance4),
    isReconciled: variance4 === 0n,
    reconciliation: {
      status,
      openingMigrationLotValue: formatDecimal4(openingValue4),
      uncoveredHistoricalOnHandValue: formatDecimal4(uncoveredValue4),
      legitimateTimingDifferenceValue: formatDecimal4(timingDifference4),
      newFifoLayerValue: formatDecimal4(newFifoLayerValue4),
      newFifoTransactionDifference: formatDecimal4(newFifoDifference4),
      unresolvedFifoPostingDifference: formatDecimal4(unexplained4),
      unrestrictedPostingAllowed: unexplained4 === 0n && (options.itemId != null || newFifoDifference4 === 0n),
      classifications,
      proposedCorrections,
    },
    items,
    lots,
  };
}

export async function getItemFifoLotsAndLedger(
  tx: Transaction,
  companyId: number,
  itemId: number
): Promise<{
  lots: FifoLotRow[];
  allocations: LotAllocationRow[];
  costAdjustments: LotCostAdjustmentRow[];
  oldestOpenLot: FifoLotRow | null;
  latestLot: FifoLotRow | null;
  valuationTotal: string;
}> {
  const roundingMode = await getRoundingMode(tx, companyId);
  const rows = await loadLots(tx, companyId, { itemId: Number(itemId) });
  const lots = rows.map(row => mapLot(row, roundingMode));

  const allocRes = await tx.query<any>(
    `SELECT a.*, l.lot_number
       FROM inventory_lot_allocations a
       JOIN inventory_lots l ON l.company_id = a.company_id AND l.id = a.lot_id
      WHERE a.company_id = $1 AND a.item_id = $2
      ORDER BY a.allocated_at DESC, a.id DESC`,
    [companyId, Number(itemId)]
  );
  const adjRes = await tx.query<any>(
    `SELECT * FROM inventory_lot_cost_adjustments
      WHERE company_id = $1 AND item_id = $2
      ORDER BY created_at DESC, id DESC`,
    [companyId, Number(itemId)]
  );

  const open = lots.filter(l => parseDecimal6(l.remainingQtyBase) > 0n);
  const oldestOpenLot = open.length > 0 ? open[0] : null;
  const latestLot = lots.length > 0 ? lots[lots.length - 1] : null;
  const valuation4 = open.reduce((sum, lot) => sum + parseDecimal4(lot.remainingLedgerValue), 0n);

  return {
    lots,
    allocations: allocRes.rows.map(mapAllocation),
    costAdjustments: adjRes.rows.map(mapAdjustment),
    oldestOpenLot,
    latestLot,
    valuationTotal: formatDecimal4(valuation4),
  };
}

/** Open FIFO layers for an item, oldest first (read-only helper). */
export async function listOpenLotsForItem(
  tx: Transaction,
  companyId: number,
  itemId: number,
  location?: string | null
): Promise<FifoLotRow[]> {
  const roundingMode = await getRoundingMode(tx, companyId);
  const rows = await loadLots(tx, companyId, { itemId, location });
  return rows.map(row => mapLot(row, roundingMode)).filter(lot => parseDecimal6(lot.remainingQtyBase) > 0n);
}

export interface HistoricalValuationMissingEvidence {
  code:
    | 'voided_lot_missing_void_date'
    | 'negative_reconstructed_lot_balance'
    | 'stock_item_without_lot_layers'
    | 'allocation_without_accounting_date'
    | 'opening_migration_lots'
    | 'unexplained_gl_variance';
  severity: 'blocking' | 'warning' | 'info';
  count: number;
  amount: string;
  itemIds: number[];
  lotIds: number[];
  description: string;
}

export interface HistoricalFifoValuationResult {
  valuationMethod: 'fifo';
  valuationScope: 'historical_reconstructed' | 'historical_reconstructed_incomplete';
  asOfDate: string;
  totalSubledgerValue: string;
  glInventoryBalance: string;
  varianceAmount: string;
  isReconciled: boolean;
  hasBlockingGaps: boolean;
  openingMigrationLotValue: string;
  lotCount: number;
  includedAllocationsCount: number;
  includedAdjustmentsCount: number;
  excludedFutureLotsCount: number;
  excludedFutureAllocationsCount: number;
  excludedFutureAdjustmentsCount: number;
  wallClockFallbackAllocationCount: number;
  missingEvidence: HistoricalValuationMissingEvidence[];
  items: Array<{
    itemId: number;
    reconstructedQtyBase: string;
    fifoTotalValue: string;
    fifoWeightedAvgUnitCostBase: string;
    openLotCount: number;
  }>;
  lots: Array<{
    id: number;
    itemId: number;
    lotNumber: string;
    receiptDate: string;
    sourceType: string;
    isOpeningMigration: boolean;
    receivedQtyBase: string;
    reconstructedRemainingQtyBase: string;
    effectiveUnitCostBase: string;
    reconstructedValue: string;
    landedTotalCost: string;
    costAdjustmentTotalAsOf: string;
  }>;
}

/**
 * Reconstruct historical FIFO inventory valuation as of an accounting cutoff
 * date (`YYYY-MM-DD`) directly from the existing append-only lot, allocation,
 * landed-cost adjustment, and inventory movement tables (no snapshot tables).
 *
 * Key integrity properties:
 *  - Excludes receipts, allocations, and cost adjustments effective after `asOfDate`.
 *  - Rolls transfer-split child lots (`source_type = 'transfer'`, `parent_lot_id`)
 *    back up to their root ancestor lot so splits are never double-counted.
 *  - Resolves accounting effective dates from linked source documents
 *    (invoices, credit memos, POS orders, bills, stock damages/counts, journal
 *    entries) or `inventory_movements.movement_at` before falling back to
 *    wall-clock `allocated_at`, explicitly reporting any fallbacks.
 *  - Never silently estimates or clamps missing evidence: voided lots lacking
 *    `voided_at`, negative reconstructed lot balances, and stock-managed items
 *    with historical movements lacking lot layers are returned as explicit
 *    blocking gaps.
 */
export async function getHistoricalFifoSubledgerValuation(
  tx: Transaction,
  companyId: number,
  asOfDate: string,
  options: { itemId?: number | null } = {}
): Promise<HistoricalFifoValuationResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || ''))) {
    throw new AccountingError(
      400,
      `Invalid asOfDate "${asOfDate}" — expected YYYY-MM-DD`,
      'INVALID_AS_OF_DATE'
    );
  }
  const cutoff = String(asOfDate);
  const itemFilterClause = options.itemId ? ' AND l.item_id = $2' : '';
  const itemParams: unknown[] = options.itemId ? [companyId, Number(options.itemId)] : [companyId];

  const lotsRes = await tx.query<any>(
    `SELECT l.id, l.item_id, l.lot_number, l.source_type, l.source_id,
            l.parent_lot_id, l.lot_status, l.is_opening_migration,
            l.receipt_seq, l.location,
            COALESCE(l.receipt_date::text, TO_CHAR(l.receipt_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')) AS eff_receipt_date,
            l.received_qty_base::text AS received_qty_base,
            l.landed_total_cost::text AS landed_total_cost,
            l.landed_unit_cost_base::text AS landed_unit_cost_base
       FROM inventory_lots l
      WHERE l.company_id = $1${itemFilterClause}
      ORDER BY l.receipt_seq ASC, l.id ASC`,
    itemParams
  );

  const lotById = new Map<number, any>();
  for (const r of lotsRes.rows) {
    lotById.set(Number(r.id), r);
  }

  // Resolve transfer-split child lots up to their root receipt lot (cycle-safe).
  const rootLotIdCache = new Map<number, number>();
  const resolveRootLotId = (lotId: number): number => {
    const cached = rootLotIdCache.get(lotId);
    if (cached !== undefined) return cached;
    const seen = new Set<number>();
    let cur = lotId;
    while (true) {
      if (seen.has(cur)) break;
      seen.add(cur);
      const row = lotById.get(cur);
      if (!row || row.parent_lot_id == null || String(row.source_type) !== 'transfer') break;
      const parentId = Number(row.parent_lot_id);
      if (!lotById.has(parentId)) break;
      cur = parentId;
    }
    rootLotIdCache.set(lotId, cur);
    return cur;
  };

  const allocFilterClause = options.itemId ? ' AND a.item_id = $2' : '';
  const allocRes = await tx.query<any>(
    `SELECT a.id, a.lot_id, a.item_id, a.qty_base::text AS qty_base,
            a.source_type, a.source_id, a.movement_id,
            COALESCE(
              inv.invoice_date::text,
              cm.credit_date::text,
              po.order_date::text,
              b.bill_date::text,
              sd.damage_date::text,
              sc.count_date::text,
              TO_CHAR(m.movement_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
            ) AS doc_date,
            TO_CHAR(a.allocated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS allocated_date
       FROM inventory_lot_allocations a
       LEFT JOIN inventory_movements m
         ON m.company_id = a.company_id AND m.id = a.movement_id
       LEFT JOIN invoices inv
         ON a.source_type IN ('invoice', 'sales_receipt')
        AND inv.company_id = a.company_id AND inv.id = a.source_id
       LEFT JOIN credit_memos cm
         ON a.source_type = 'credit_memo'
        AND cm.company_id = a.company_id AND cm.id = a.source_id
       LEFT JOIN pos_orders po
         ON a.source_type = 'pos_sale'
        AND po.company_id = a.company_id AND po.id = a.source_id
       LEFT JOIN bills b
         ON a.source_type = 'bill'
        AND b.company_id = a.company_id AND b.id = a.source_id
       LEFT JOIN stock_damages sd
         ON a.source_type = 'stock_damage'
        AND sd.company_id = a.company_id AND sd.id = a.source_id
       LEFT JOIN stock_counts sc
         ON a.source_type = 'stock_count'
        AND sc.company_id = a.company_id AND sc.id = a.source_id
      WHERE a.company_id = $1${allocFilterClause}
      ORDER BY a.id ASC`,
    itemParams
  );

  const adjFilterClause = options.itemId ? ' AND adj.item_id = $2' : '';
  const adjRes = await tx.query<any>(
    `SELECT adj.id, adj.lot_id, adj.item_id,
            adj.total_adjustment_amount::text AS total_adjustment_amount,
            COALESCE(
              jt.txn_date::text,
              TO_CHAR(adj.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
            ) AS eff_adj_date
       FROM inventory_lot_cost_adjustments adj
       LEFT JOIN journal_transactions jt
         ON jt.company_id = adj.company_id AND jt.id = adj.journal_txn_id
      WHERE adj.company_id = $1${adjFilterClause}
      ORDER BY adj.id ASC`,
    itemParams
  );

  // Aggregate allocations & cost adjustments by root lot up to cutoff.
  const allocDeltaByRoot = new Map<number, bigint>();
  let includedAllocationsCount = 0;
  let excludedFutureAllocationsCount = 0;
  let wallClockFallbackAllocationCount = 0;
  const fallbackItemIds = new Set<number>();
  const fallbackLotIds = new Set<number>();
  for (const a of allocRes.rows) {
    const docDate = a.doc_date ? String(a.doc_date) : null;
    const effDate = docDate || String(a.allocated_date);
    if (effDate > cutoff) {
      excludedFutureAllocationsCount += 1;
      continue;
    }
    includedAllocationsCount += 1;
    const lotId = Number(a.lot_id);
    const rootId = resolveRootLotId(lotId);
    const prev = allocDeltaByRoot.get(rootId) ?? 0n;
    allocDeltaByRoot.set(rootId, prev + parseDecimal6(a.qty_base));
    if (!docDate) {
      wallClockFallbackAllocationCount += 1;
      fallbackItemIds.add(Number(a.item_id));
      fallbackLotIds.add(rootId);
    }
  }

  const adjTotalByRoot = new Map<number, bigint>();
  let includedAdjustmentsCount = 0;
  let excludedFutureAdjustmentsCount = 0;
  for (const adj of adjRes.rows) {
    const effDate = String(adj.eff_adj_date);
    if (effDate > cutoff) {
      excludedFutureAdjustmentsCount += 1;
      continue;
    }
    includedAdjustmentsCount += 1;
    const rootId = resolveRootLotId(Number(adj.lot_id));
    const prev = adjTotalByRoot.get(rootId) ?? 0n;
    adjTotalByRoot.set(rootId, prev + parseDecimal4(adj.total_adjustment_amount));
  }

  const roundingMode = await getRoundingMode(tx, companyId);
  const voidedLotIds: number[] = [];
  const voidedItemIds = new Set<number>();
  let voidedLandedTotal4 = 0n;
  const negativeLotIds: number[] = [];
  const negativeItemIds = new Set<number>();
  let negativeExcess4 = 0n;
  const openingItemIds = new Set<number>();
  const openingLotIds: number[] = [];
  let openingValue4 = 0n;

  let excludedFutureLotsCount = 0;
  let totalSubledger4 = 0n;
  const byItem = new Map<number, { qty6: bigint; value4: bigint; openLotCount: number }>();
  const reconstructedLots: HistoricalFifoValuationResult['lots'] = [];

  for (const lot of lotsRes.rows) {
    const lotId = Number(lot.id);
    const isTransferChild = lot.parent_lot_id != null && String(lot.source_type) === 'transfer';
    if (isTransferChild) continue; // Rolled into its root receipt lot above.

    const receiptDate = String(lot.eff_receipt_date);
    if (receiptDate > cutoff) {
      excludedFutureLotsCount += 1;
      continue;
    }

    const itemId = Number(lot.item_id);
    const landedTotal4 = parseDecimal4(lot.landed_total_cost);
    const received6 = parseDecimal6(lot.received_qty_base);

    if (String(lot.lot_status) === 'voided') {
      voidedLotIds.push(lotId);
      voidedItemIds.add(itemId);
      voidedLandedTotal4 += landedTotal4;
      continue;
    }

    const delta6 = allocDeltaByRoot.get(lotId) ?? 0n;
    const adj4 = adjTotalByRoot.get(lotId) ?? 0n;
    const remaining6 = received6 + delta6;
    const effectiveUnit6 =
      received6 > 0n
        ? divRoundBigInt((landedTotal4 + adj4) * SCALE_TOTAL_TO_UNIT, received6, roundingMode)
        : 0n;

    if (remaining6 < 0n) {
      negativeLotIds.push(lotId);
      negativeItemIds.add(itemId);
      negativeExcess4 += divRoundBigInt(-remaining6 * effectiveUnit6, SCALE_QTY_COST, roundingMode);
    }

    const value4 =
      remaining6 > 0n
        ? divRoundBigInt(remaining6 * effectiveUnit6, SCALE_QTY_COST, roundingMode)
        : 0n;

    if (lot.is_opening_migration && remaining6 > 0n) {
      openingValue4 += value4;
      openingItemIds.add(itemId);
      openingLotIds.push(lotId);
    }

    totalSubledger4 += value4;
    const agg = byItem.get(itemId) ?? { qty6: 0n, value4: 0n, openLotCount: 0 };
    if (remaining6 > 0n) {
      agg.qty6 += remaining6;
      agg.value4 += value4;
      agg.openLotCount += 1;
    }
    byItem.set(itemId, agg);

    reconstructedLots.push({
      id: lotId,
      itemId,
      lotNumber: String(lot.lot_number),
      receiptDate,
      sourceType: String(lot.source_type),
      isOpeningMigration: Boolean(lot.is_opening_migration),
      receivedQtyBase: formatDecimal6(received6),
      reconstructedRemainingQtyBase: formatDecimal6(remaining6),
      effectiveUnitCostBase: formatDecimal6(effectiveUnit6),
      reconstructedValue: formatDecimal4(value4),
      landedTotalCost: formatDecimal4(landedTotal4),
      costAdjustmentTotalAsOf: formatDecimal4(adj4),
    });
  }

  // Check for stock-managed items with historical movements <= cutoff lacking covering lot layers.
  const movItemFilter = options.itemId ? ' AND m.item_id = $3' : '';
  const movParams: unknown[] = options.itemId
    ? [companyId, cutoff, Number(options.itemId)]
    : [companyId, cutoff];
  const movRes = await tx.query<{ item_id: number; net_qty: string; avg_cost: string }>(
    `SELECT m.item_id,
            COALESCE(SUM(m.quantity_delta), 0)::text AS net_qty,
            COALESCE(NULLIF(i.avg_cost, 0), i.unit_cost, 0)::text AS avg_cost
       FROM inventory_movements m
       JOIN inventory_items i
         ON i.company_id = m.company_id AND i.id = m.item_id
      WHERE m.company_id = $1
        AND (i.is_stock_managed = TRUE OR i.item_type IN ('raw_material', 'stationery'))
        AND TO_CHAR(m.movement_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') <= $2${movItemFilter}
      GROUP BY m.item_id, i.avg_cost, i.unit_cost`,
    movParams
  );

  const uncoveredItemIds: number[] = [];
  let uncoveredEst4 = 0n;
  for (const r of movRes.rows) {
    const itemId = Number(r.item_id);
    const movQty6 = parseDecimal6(r.net_qty);
    const coveredQty6 = byItem.get(itemId)?.qty6 ?? 0n;
    if (movQty6 > 0n && coveredQty6 === 0n) {
      uncoveredItemIds.push(itemId);
      uncoveredEst4 += divRoundBigInt(movQty6 * parseDecimal6(r.avg_cost), SCALE_QTY_COST, roundingMode);
    }
  }

  // Reconcile against Inventory GL control balance as of cutoff (accrual/both, posted).
  const glRes = await tx.query<{ bal: string }>(
    `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::NUMERIC(19,4)::text AS bal
       FROM journal_lines jl
       JOIN journal_transactions jt
         ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts a
         ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1
        AND jt.is_posted = TRUE
        AND jl.basis IN ('both', 'accrual')
        AND (a.code = '1200' OR a.account_type = 'Inventory')
        AND jt.txn_date <= $2::DATE`,
    [companyId, cutoff]
  );
  const gl4 = parseDecimal4(glRes.rows[0]?.bal ?? '0');
  const variance4 = totalSubledger4 - gl4;

  const missingEvidence: HistoricalValuationMissingEvidence[] = [];
  if (voidedLotIds.length > 0) {
    missingEvidence.push({
      code: 'voided_lot_missing_void_date',
      severity: 'blocking',
      count: voidedLotIds.length,
      amount: formatDecimal4(voidedLandedTotal4),
      itemIds: Array.from(voidedItemIds),
      lotIds: voidedLotIds,
      description:
        'Voided receipt lot(s) exist with receipt_date <= asOfDate, but inventory_lots has no voided_at timestamp to prove whether voiding occurred before or after the cutoff.',
    });
  }
  if (negativeLotIds.length > 0) {
    missingEvidence.push({
      code: 'negative_reconstructed_lot_balance',
      severity: 'blocking',
      count: negativeLotIds.length,
      amount: formatDecimal4(-negativeExcess4),
      itemIds: Array.from(negativeItemIds),
      lotIds: negativeLotIds,
      description:
        'One or more lots reconstruct to a negative balance as of the cutoff date; inspect backdated allocations vs receipt dates before relying on this valuation.',
    });
  }
  if (uncoveredItemIds.length > 0) {
    missingEvidence.push({
      code: 'stock_item_without_lot_layers',
      severity: 'blocking',
      count: uncoveredItemIds.length,
      amount: formatDecimal4(uncoveredEst4),
      itemIds: uncoveredItemIds,
      lotIds: [],
      description:
        'Stock-managed item(s) have positive historical inventory movements on or before the cutoff without any covering FIFO lot layer. Not silently added to subledger value.',
    });
  }
  if (wallClockFallbackAllocationCount > 0) {
    missingEvidence.push({
      code: 'allocation_without_accounting_date',
      severity: 'warning',
      count: wallClockFallbackAllocationCount,
      amount: '0.0000',
      itemIds: Array.from(fallbackItemIds),
      lotIds: Array.from(fallbackLotIds),
      description:
        'Some lot allocation(s) lack a linked accounting document date or movement_id, so cutoff filtering used allocated_at (UTC wall-clock timestamp).',
    });
  }
  if (openingLotIds.length > 0) {
    missingEvidence.push({
      code: 'opening_migration_lots',
      severity: 'info',
      count: openingLotIds.length,
      amount: formatDecimal4(openingValue4),
      itemIds: Array.from(openingItemIds),
      lotIds: openingLotIds,
      description:
        'Value held in explicitly flagged opening/migration lots with receipt_date <= asOfDate; these represent opening carrying balances rather than purchase history.',
    });
  }
  if (variance4 !== 0n) {
    missingEvidence.push({
      code: 'unexplained_gl_variance',
      severity: 'warning',
      count: 1,
      amount: formatDecimal4(variance4),
      itemIds: [],
      lotIds: [],
      description:
        'Reconstructed historical FIFO subledger value differs from posted accrual-basis GL Inventory balance (1200 / Inventory) as of the cutoff date.',
    });
  }

  const hasBlockingGaps = missingEvidence.some(m => m.severity === 'blocking');

  const items: HistoricalFifoValuationResult['items'] = Array.from(byItem.entries()).map(
    ([itemId, agg]) => ({
      itemId,
      reconstructedQtyBase: formatDecimal6(agg.qty6),
      fifoTotalValue: formatDecimal4(agg.value4),
      fifoWeightedAvgUnitCostBase:
        agg.qty6 > 0n
          ? formatDecimal6(divRoundBigInt(agg.value4 * SCALE_TOTAL_TO_UNIT, agg.qty6, roundingMode))
          : '0.000000',
      openLotCount: agg.openLotCount,
    })
  );

  return {
    valuationMethod: 'fifo',
    valuationScope: hasBlockingGaps
      ? 'historical_reconstructed_incomplete'
      : 'historical_reconstructed',
    asOfDate: cutoff,
    totalSubledgerValue: formatDecimal4(totalSubledger4),
    glInventoryBalance: formatDecimal4(gl4),
    varianceAmount: formatDecimal4(variance4),
    isReconciled: variance4 === 0n && !hasBlockingGaps,
    hasBlockingGaps,
    openingMigrationLotValue: formatDecimal4(openingValue4),
    lotCount: reconstructedLots.length,
    includedAllocationsCount,
    includedAdjustmentsCount,
    excludedFutureLotsCount,
    excludedFutureAllocationsCount,
    excludedFutureAdjustmentsCount,
    wallClockFallbackAllocationCount,
    missingEvidence,
    items,
    lots: reconstructedLots,
  };
}
