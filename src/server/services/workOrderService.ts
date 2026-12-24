import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { AccountingError, getCompanyAccountingPrefs, postJournalEntry, type ActorContext } from './accountingEngine.ts';
import {
  divRoundBigInt,
  formatDecimal6,
  generateNextDocNumber,
  parseDecimal6,
} from './commercialHelpers.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { createLotOnReceipt } from './fifoLotService.ts';

export async function createWorkOrderForSalesOrderLine(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    salesOrderId: number;
    salesOrderLineId: number;
    customerId: number;
    itemId?: number | null;
    quantityOrdered: number;
    dueDate?: string | null;
    bomSnapshotJson?: any;
    specJson?: any;
    notes?: string | null;
  }
) {
  const existing = await tx.query<any>(
    `SELECT * FROM work_orders WHERE company_id = $1 AND sales_order_line_id = $2 LIMIT 1`,
    [companyId, input.salesOrderLineId]
  );
  if (existing.rows.length > 0) return { workOrder: existing.rows[0], idempotentReplay: true };

  const woNumber = await generateNextDocNumber(tx, companyId, 'work_orders', 'work_order_number', 'WO');
  const ins = await tx.query<any>(
    `INSERT INTO work_orders (
       company_id, work_order_number, sales_order_id, sales_order_line_id, customer_id, item_id,
       bom_snapshot_json, spec_json, quantity_ordered, due_date, status, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::JSONB,$8::JSONB,$9::NUMERIC(19,6),$10::DATE,'pending',$11,$12)
     RETURNING *`,
    [
      companyId, woNumber, input.salesOrderId, input.salesOrderLineId, input.customerId, input.itemId ?? null,
      input.bomSnapshotJson == null ? null : JSON.stringify(input.bomSnapshotJson),
      input.specJson == null ? null : JSON.stringify(input.specJson),
      Number(input.quantityOrdered).toFixed(6), input.dueDate || null, input.notes || null, actor.userId
    ]
  );
  const wo = ins.rows[0];

  await tx.query(
    `UPDATE sales_order_lines SET qty_in_production = $3::NUMERIC(19,6), status = 'in_production', updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, input.salesOrderLineId, Number(input.quantityOrdered).toFixed(6)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'WORK_ORDER_CREATED',
    tableName: 'work_orders',
    recordId: Number(wo.id),
    newValues: { workOrderNumber: woNumber, salesOrderId: input.salesOrderId, salesOrderLineId: input.salesOrderLineId, quantityOrdered: input.quantityOrdered },
  });

  return { workOrder: wo, idempotentReplay: false };
}

const WO_TRANSITIONS: Record<string, string[]> = {
  pending: ['scheduled', 'in_production', 'cancelled'],
  scheduled: ['in_production', 'cancelled'],
  in_production: ['qc', 'ready', 'partially_delivered', 'cancelled'],
  qc: ['ready', 'in_production', 'cancelled'],
  ready: ['partially_delivered', 'delivered', 'cancelled'],
  partially_delivered: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

export async function updateWorkOrderStatus(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  workOrderId: number,
  status: string
) {
  const allowed = new Set(['pending','scheduled','in_production','qc','ready','partially_delivered','delivered','cancelled']);
  if (!allowed.has(status)) throw new AccountingError(400, 'Invalid work order status', 'INVALID_WO_STATUS');
  const res = await tx.query<any>(`SELECT * FROM work_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`, [companyId, workOrderId]);
  if (res.rows.length === 0) throw new AccountingError(404, 'Work order not found', 'WO_NOT_FOUND');
  const wo = res.rows[0];
  const from = String(wo.status);
  if (from === status) return { workOrder: wo, idempotentReplay: true };
  const nexts = WO_TRANSITIONS[from] || [];
  if (!nexts.includes(status)) throw new AccountingError(409, `Cannot transition work order from ${from} to ${status}`, 'INVALID_WO_TRANSITION');
  const upd = await tx.query<any>(
    `UPDATE work_orders SET status = $3, updated_at = NOW() WHERE company_id = $1 AND id = $2 RETURNING *`,
    [companyId, workOrderId, status]
  );
  await writeAuditLog(tx, { companyId, actorUserId: actor.userId, actorUsername: actor.username, action: 'WORK_ORDER_STATUS_CHANGED', tableName: 'work_orders', recordId: workOrderId, oldValues: { status: from }, newValues: { status } });
  return { workOrder: upd.rows[0] };
}

export async function listWorkOrders(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT wo.*, so.sales_order_number, c.company_name AS customer_name
       FROM work_orders wo
       LEFT JOIN sales_orders so ON so.company_id = wo.company_id AND so.id = wo.sales_order_id
       LEFT JOIN customers c ON c.company_id = wo.company_id AND c.id = wo.customer_id
      WHERE wo.company_id = $1 ORDER BY wo.id DESC`,
    [companyId]
  );
  return res.rows;
}
export async function completeWorkOrderFinishedGoods(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  workOrderId: number,
  payload: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const woRes = await tx.query<any>(
    `SELECT * FROM work_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(workOrderId)]
  );
  if (woRes.rows.length === 0) throw new AccountingError(404, 'Work order not found', 'WO_NOT_FOUND');
  const wo = woRes.rows[0];
  if (['cancelled', 'delivered'].includes(String(wo.status))) {
    throw new AccountingError(409, `Cannot complete a ${wo.status} work order`, 'INVALID_WO_STATUS');
  }

  const finishedItemId = Number(payload.finishedItemId ?? payload.itemId ?? wo.item_id ?? 0);
  if (!Number.isInteger(finishedItemId) || finishedItemId <= 0) {
    return {
      workOrderId: Number(wo.id),
      stocked: false,
      message: 'Work order has no finished-good inventory item; job cost is retained without a stock balance.',
    };
  }

  const itemRes = await tx.query<any>(
    `SELECT id, sku, name, item_type, COALESCE(is_stock_managed, FALSE) AS is_stock_managed,
            on_hand::text, avg_cost::text, unit_cost::text, location, asset_account_id
       FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, finishedItemId]
  );
  if (itemRes.rows.length === 0) throw new AccountingError(404, 'Finished-goods item not found');
  const item = itemRes.rows[0];
  const stockManaged =
    ['raw_material', 'stationery'].includes(String(item.item_type)) || Boolean(item.is_stock_managed);
  if (!stockManaged) {
    return {
      workOrderId: Number(wo.id),
      stocked: false,
      message: `Item ${item.sku} is made-to-order; no finished-goods stock lot was created.`,
    };
  }

  const existing = await tx.query<any>(
    `SELECT id, lot_number FROM inventory_lots
      WHERE company_id = $1 AND source_type = 'work_order_completion' AND source_id = $2
      LIMIT 1`,
    [companyId, Number(wo.id)]
  );
  if (existing.rows.length > 0) {
    return {
      workOrderId: Number(wo.id),
      stocked: true,
      lotId: Number(existing.rows[0].id),
      lotNumber: existing.rows[0].lot_number,
      alreadyCompleted: true,
    };
  }

  const outstanding6 = parseDecimal6(wo.quantity_ordered) - parseDecimal6(wo.quantity_completed);
  const qty6 = parseDecimal6(
    (payload.quantity ?? payload.quantityProduced ?? formatDecimal6(outstanding6)) as
      | string
      | number
      | undefined
  );
  if (qty6 <= 0n) {
    throw new AccountingError(400, 'No outstanding work-order quantity to complete', 'NO_OUTSTANDING_QTY');
  }
  if (qty6 > outstanding6) {
    throw new AccountingError(
      409,
      `Cannot complete ${formatDecimal6(qty6)}; only ${formatDecimal6(outstanding6)} remains on the work order`,
      'QUANTITY_EXCEEDS_ORDERED'
    );
  }

  let totalCost4: bigint;
  if (payload.totalCost !== undefined && payload.totalCost !== null) {
    totalCost4 = parseDecimal4(payload.totalCost as string | number);
  } else if (payload.unitCost !== undefined && payload.unitCost !== null) {
    const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
    totalCost4 = divRoundBigInt(
      qty6 * parseDecimal6(payload.unitCost as string | number),
      100000000n,
      roundingMode
    );
  } else {
    totalCost4 = 0n;
  }
  if (totalCost4 < 0n) throw new AccountingError(400, 'Production output cost cannot be negative', 'NEGATIVE_OUTPUT_COST');

  const lot = await createLotOnReceipt(tx, companyId, actor, {
    itemId: finishedItemId,
    quantityBase: formatDecimal6(qty6),
    landedTotalCost: formatDecimal4(totalCost4),
    sourceType: 'work_order_completion',
    sourceId: Number(wo.id),
    location: item.location || 'Main',
    lotNumber: `FG-${wo.work_order_number}-${Date.now()}`,
    notes: `Production output lot for work order ${wo.work_order_number}`,
  });
  if (!lot) {
    throw new AccountingError(400, 'Finished-goods item is not lot-tracked', 'FINISHED_ITEM_NOT_STOCK_MANAGED');
  }

  const nextOnHand6 = parseDecimal6(item.on_hand) + qty6;
  await tx.query(
    `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
    [companyId, finishedItemId, formatDecimal6(nextOnHand6)]
  );
  const loc = item.location || 'Main';
  const balRes = await tx.query<{ id: number; qty: string }>(
    `SELECT id, qty::text AS qty FROM stock_balances
      WHERE company_id = $1 AND item_id = $2 AND variant_id IS NULL AND lower(location) = lower($3)
      FOR UPDATE`,
    [companyId, finishedItemId, loc]
  );
  if (balRes.rows.length > 0) {
    await tx.query(
      `UPDATE stock_balances SET qty = $3::NUMERIC(19,6), updated_at = NOW() WHERE company_id = $1 AND id = $2`,
      [companyId, balRes.rows[0].id, formatDecimal6(parseDecimal6(balRes.rows[0].qty) + qty6)]
    );
  } else {
    await tx.query(
      `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty)
       VALUES ($1, $2, NULL, $3, $4::NUMERIC(19,6))`,
      [companyId, finishedItemId, loc, formatDecimal6(qty6)]
    );
  }

  const avgRes = await tx.query<{ avg: string }>(
    `SELECT avg_cost::text AS avg FROM inventory_items WHERE company_id = $1 AND id = $2`,
    [companyId, finishedItemId]
  );
  await tx.query(
    `INSERT INTO inventory_movements (
       company_id, item_id, movement_type, quantity_delta, unit_cost,
       balance_qty, balance_avg_cost, source_type, source_id, location, lot_id
     ) VALUES ($1, $2, 'return_in', $3::NUMERIC(19,6), $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,6), 'work_order_completion', $7, $8, $9)`,
    [
      companyId,
      finishedItemId,
      formatDecimal6(qty6),
      lot.landedUnitCostBase,
      formatDecimal6(nextOnHand6),
      avgRes.rows[0]?.avg ?? lot.landedUnitCostBase,
      Number(wo.id),
      loc,
      lot.id,
    ]
  );

  let journalTxnId: number | null = null;
  if (totalCost4 > 0n) {
    const wipRes = await tx.query<{ id: number }>(
      `SELECT id FROM accounts
        WHERE company_id = $1 AND is_active = TRUE
          AND (code = '1250' OR LOWER(COALESCE(name, '')) LIKE '%work in progress%')
        ORDER BY CASE WHEN code = '1250' THEN 0 ELSE 1 END, id ASC LIMIT 1`,
      [companyId]
    );
    const wipAccountId = wipRes.rows[0]?.id;
    if (!wipAccountId) {
      throw new AccountingError(400, 'Work-in-progress account not found (code 1250)', 'MISSING_WIP_ACCOUNT');
    }
    const posted = await postJournalEntry(tx, companyId, actor, {
      txnDate: new Date().toISOString().slice(0, 10),
      description: `Finished goods completed — ${wo.work_order_number}`,
      reference: wo.work_order_number,
      sourceType: 'production_wip',
      sourceId: Number(wo.id),
      idempotencyKey: `work-order-completion:${companyId}:${wo.id}`,
      lines: [
        {
          accountId: Number(item.asset_account_id),
          debit: formatDecimal4(totalCost4),
          credit: '0.0000',
          description: `Finished-goods inventory — ${wo.work_order_number}`,
        },
        {
          accountId: wipAccountId,
          debit: '0.0000',
          credit: formatDecimal4(totalCost4),
          description: `WIP relieved — ${wo.work_order_number}`,
        },
      ],
    });
    journalTxnId = posted.transaction.id;
  }

  await tx.query(
    `UPDATE work_orders
        SET quantity_completed = quantity_completed + $3::NUMERIC(19,6),
            status = 'ready',
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(wo.id), formatDecimal6(qty6)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'WORK_ORDER_FINISHED_GOODS_LOT_CREATED',
    tableName: 'inventory_lots',
    recordId: Number(lot.id),
    newValues: {
      workOrderId: Number(wo.id),
      workOrderNumber: wo.work_order_number,
      itemId: finishedItemId,
      quantity: formatDecimal6(qty6),
      totalCost: formatDecimal4(totalCost4),
      journalTxnId,
    },
  });

  return {
    workOrderId: Number(wo.id),
    stocked: true,
    status: 'ready',
    lotId: lot.id,
    lotNumber: lot.lotNumber,
    quantity: formatDecimal6(qty6),
    totalCost: formatDecimal4(totalCost4),
    unitCostBase: lot.landedUnitCostBase,
    journalTxnId,
  };
}
