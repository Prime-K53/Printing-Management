import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { formatDecimal6, parseDecimal6 } from './commercialHelpers.ts';

export interface ReserveStockInput {
  companyId: number;
  actor: ActorContext;
  salesOrderId: number;
  salesOrderLineId: number;
  itemId: number;
  variantId?: number | null;
  quantity: number | string;
  idempotencyKey?: string | null;
}

export async function reserveStockForSalesOrderLine(tx: Transaction, input: ReserveStockInput) {
  const qty6 = parseDecimal6(input.quantity);
  if (qty6 <= 0n) {
    throw new AccountingError(400, 'Reservation quantity must be > 0', 'INVALID_RESERVATION_QTY');
  }

  if (input.idempotencyKey) {
    const existing = await tx.query<any>(
      `SELECT * FROM stock_reservations WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [input.companyId, input.idempotencyKey]
    );
    if (existing.rows.length > 0) {
      return { reservation: existing.rows[0], idempotentReplay: true };
    }
  }

  // Lock SO line
  const solRes = await tx.query<any>(
    `SELECT id, quantity::text, qty_reserved::text, qty_cancelled::text, fulfillment_type, status
       FROM sales_order_lines
      WHERE company_id = $1 AND id = $2 AND sales_order_id = $3
      FOR UPDATE`,
    [input.companyId, input.salesOrderLineId, input.salesOrderId]
  );
  if (solRes.rows.length === 0) throw new AccountingError(404, 'Sales order line not found', 'SO_LINE_NOT_FOUND');
  const sol = solRes.rows[0];
  if (sol.fulfillment_type !== 'stock') {
    throw new AccountingError(409, 'Only stock fulfillment lines can be reserved', 'NOT_STOCK_LINE');
  }
  if (['cancelled', 'delivered'].includes(sol.status)) {
    throw new AccountingError(409, `Cannot reserve stock for line in status ${sol.status}`, 'INVALID_LINE_STATUS');
  }

  const ordered6 = parseDecimal6(sol.quantity);
  const reserved6 = parseDecimal6(sol.qty_reserved);
  const cancelled6 = parseDecimal6(sol.qty_cancelled);
  const remaining6 = ordered6 - reserved6 - cancelled6;
  if (qty6 > remaining6) {
    throw new AccountingError(
      409,
      `Reservation exceeds remaining order quantity (remaining ${formatDecimal6(remaining6)})`,
      'OVER_RESERVATION'
    );
  }

  // Lock inventory item
  const itemRes = await tx.query<any>(
    `SELECT id, name, item_type, on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty
       FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [input.companyId, input.itemId]
  );
  if (itemRes.rows.length === 0) throw new AccountingError(404, 'Inventory item not found', 'ITEM_NOT_FOUND');
  const item = itemRes.rows[0];
  if (item.item_type !== 'stationery') {
    throw new AccountingError(409, `Item ${item.name} is not a stock/stationery item`, 'ITEM_NOT_STOCK');
  }

  let variantRow: any = null;
  if (input.variantId != null) {
    const vRes = await tx.query<any>(
      `SELECT id, on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty
         FROM item_variants WHERE company_id = $1 AND id = $2 AND item_id = $3 FOR UPDATE`,
      [input.companyId, input.variantId, input.itemId]
    );
    if (vRes.rows.length === 0) throw new AccountingError(404, 'Item variant not found', 'VARIANT_NOT_FOUND');
    variantRow = vRes.rows[0];
  }

  const onHand6 = parseDecimal6(variantRow ? variantRow.on_hand : item.on_hand);
  const itemReserved6 = parseDecimal6(variantRow ? variantRow.reserved_qty : item.reserved_qty);
  const available6 = onHand6 - itemReserved6;
  if (qty6 > available6) {
    throw new AccountingError(
      409,
      `Insufficient available stock for ${item.name}. Available ${formatDecimal6(available6)}, requested ${formatDecimal6(qty6)}`,
      'INSUFFICIENT_AVAILABLE_STOCK'
    );
  }

  const ins = await tx.query<any>(
    `INSERT INTO stock_reservations (
       company_id, sales_order_id, sales_order_line_id, item_id, variant_id,
       quantity_reserved, status, idempotency_key, notes
     ) VALUES ($1,$2,$3,$4,$5,$6::NUMERIC(19,6),'active',$7,$8)
     RETURNING *`,
    [
      input.companyId,
      input.salesOrderId,
      input.salesOrderLineId,
      input.itemId,
      input.variantId ?? null,
      formatDecimal6(qty6),
      input.idempotencyKey ?? null,
      null,
    ]
  );

  const nextReserved6 = itemReserved6 + qty6;
  if (variantRow) {
    await tx.query(
      `UPDATE item_variants SET reserved_qty = $4::NUMERIC(19,6)
        WHERE company_id = $1 AND item_id = $2 AND id = $3`,
      [input.companyId, input.itemId, input.variantId, formatDecimal6(nextReserved6)]
    );
  }
  // Always keep item-level reserved_qty in sync for simple reporting/guards
  const itemLevelReserved6 = parseDecimal6(item.reserved_qty) + qty6;
  await tx.query(
    `UPDATE inventory_items SET reserved_qty = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
    [input.companyId, input.itemId, formatDecimal6(itemLevelReserved6)]
  );

  const newSolReserved6 = reserved6 + qty6;
  await tx.query(
    `UPDATE sales_order_lines SET qty_reserved = $3::NUMERIC(19,6), status = CASE WHEN status = 'pending' THEN 'reserved' ELSE status END, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [input.companyId, input.salesOrderLineId, formatDecimal6(newSolReserved6)]
  );

  await writeAuditLog(tx, {
    companyId: input.companyId,
    actorUserId: input.actor.userId,
    actorUsername: input.actor.username,
    action: 'STOCK_RESERVED_FOR_SALES_ORDER',
    tableName: 'stock_reservations',
    recordId: Number(ins.rows[0].id),
    newValues: {
      salesOrderId: input.salesOrderId,
      salesOrderLineId: input.salesOrderLineId,
      itemId: input.itemId,
      variantId: input.variantId ?? null,
      quantity: formatDecimal6(qty6),
    },
  });

  return { reservation: ins.rows[0], idempotentReplay: false };
}

export async function releaseActiveReservationsForLine(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  salesOrderLineId: number,
  reason: string
) {
  const res = await tx.query<any>(
    `SELECT * FROM stock_reservations
      WHERE company_id = $1 AND sales_order_line_id = $2 AND status IN ('active','partially_consumed')
      FOR UPDATE`,
    [companyId, salesOrderLineId]
  );
  let releasedTotal6 = 0n;
  for (const r of res.rows) {
    const reserved6 = parseDecimal6(r.quantity_reserved);
    const released6 = parseDecimal6(r.quantity_released);
    const consumed6 = parseDecimal6(r.quantity_consumed);
    const releasable6 = reserved6 - released6 - consumed6;
    if (releasable6 <= 0n) continue;

    const itemRes = await tx.query<any>(
      `SELECT id, COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, Number(r.item_id)]
    );
    if (itemRes.rows.length === 0) continue;
    const item = itemRes.rows[0];
    const currentItemReserved6 = parseDecimal6(item.reserved_qty);
    const nextItemReserved6 = currentItemReserved6 > releasable6 ? currentItemReserved6 - releasable6 : 0n;
    await tx.query(
      `UPDATE inventory_items SET reserved_qty = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
      [companyId, Number(r.item_id), formatDecimal6(nextItemReserved6)]
    );

    if (r.variant_id != null) {
      const vRes = await tx.query<any>(
        `SELECT id, COALESCE(reserved_qty,0)::text AS reserved_qty FROM item_variants WHERE company_id = $1 AND id = $2 AND item_id = $3 FOR UPDATE`,
        [companyId, Number(r.variant_id), Number(r.item_id)]
      );
      if (vRes.rows.length > 0) {
        const currentVarReserved6 = parseDecimal6(vRes.rows[0].reserved_qty);
        const nextVarReserved6 = currentVarReserved6 > releasable6 ? currentVarReserved6 - releasable6 : 0n;
        await tx.query(
          `UPDATE item_variants SET reserved_qty = $4::NUMERIC(19,6) WHERE company_id = $1 AND item_id = $2 AND id = $3`,
          [companyId, Number(r.item_id), Number(r.variant_id), formatDecimal6(nextVarReserved6)]
        );
      }
    }

    const newReleased6 = released6 + releasable6;
    const newStatus = consumed6 > 0n ? 'partially_consumed' : 'released';
    await tx.query(
      `UPDATE stock_reservations
          SET quantity_released = $3::NUMERIC(19,6), status = $4, released_at = NOW(), notes = COALESCE(notes,'') || $5, updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(r.id), formatDecimal6(newReleased6), newStatus, reason ? `\nRelease: ${reason}` : '']
    );
    releasedTotal6 += releasable6;

    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'STOCK_RESERVATION_RELEASED',
      tableName: 'stock_reservations',
      recordId: Number(r.id),
      newValues: { salesOrderLineId, releasedQty: formatDecimal6(releasable6), reason },
    });
  }

  if (releasedTotal6 > 0n) {
    await tx.query(
      `UPDATE sales_order_lines
          SET qty_reserved = GREATEST(0, qty_reserved - $3::NUMERIC(19,6)), updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, salesOrderLineId, formatDecimal6(releasedTotal6)]
    );
  }
  return { releasedQty: Number(formatDecimal6(releasedTotal6)) };
}