import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import {
  AccountingError,
  type ActorContext,
  type JournalLineInput,
  postJournalEntry,
} from './accountingEngine.ts';
import {
  assertIsoDate,
  buildPaginationMeta,
  checkRouteIdempotency,
  divRoundBigInt,
  formatDecimal6,
  generateNextDocNumber,
  type PaginationMeta,
  type PaginationParams,
  parseDecimal6,
  resolveCommercialContext,
  resolveWorkflowAccounts,
  saveRouteIdempotency,
  todayIsoDate,
} from './commercialHelpers.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { resolveRawMaterialUsageUnitCost6 } from '../../shared/costingMath.ts';
import {
  applyCreditMemoToInvoice,
  createCreditMemo,
  createInvoiceOrSalesReceipt,
  type InvoiceLineInput,
} from './salesService.ts';
import { getConfiguredDefaultLocation } from './settingsService.ts';
import { releaseActiveReservationsForLine, reserveStockForSalesOrderLine } from './stockReservationService.ts';
import { createWorkOrderForSalesOrderLine } from './workOrderService.ts';
import { allocateFifoForIssue, restockReturnedGoods } from './fifoLotService.ts';
import { selectEffectiveBomRows } from './costingService.ts';
import { hasPermission } from '../permissions.ts';
import { checkCustomerContractCompliance } from './customerAgreementService.ts';

export async function confirmSalesOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  salesOrderId: number,
  options: { idempotencyKey?: string | null; contractOverrideReason?: string | null } = {}
) {
  const idem = await checkRouteIdempotency<{ salesOrder: any }>(
    tx, companyId, 'sales_order_confirm', options.idempotencyKey, { salesOrderId }
  );
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  const soRes = await tx.query<any>(
    `SELECT * FROM sales_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, salesOrderId]
  );
  if (soRes.rows.length === 0) throw new AccountingError(404, 'Sales order not found', 'SALES_ORDER_NOT_FOUND');
  const so = soRes.rows[0];
  if (so.status !== 'draft') {
    throw new AccountingError(409, `Only draft Sales Orders can be confirmed (current: ${so.status})`, 'INVALID_SO_STATUS');
  }

  const contractCheck = await checkCustomerContractCompliance(tx, companyId, Number(so.customer_id), {
    actionType: 'sales_order',
    branchId: so.branch_id ? Number(so.branch_id) : null,
    documentRef: so.sales_order_number || null,
    overrideReason: options.contractOverrideReason || null,
    actor,
    canOverride: hasPermission(actor.role, 'contracts:override_supply'),
  });
  if (!contractCheck.allowed) {
    throw new AccountingError(
      409,
      contractCheck.reason || 'An executed customer Payment Agreement Contract is required before confirming this sales order.',
      'CONTRACT_REQUIRED'
    );
  }

  const linesRes = await tx.query<any>(
    `SELECT * FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2 ORDER BY line_order ASC, id ASC FOR UPDATE`,
    [companyId, salesOrderId]
  );
  if (linesRes.rows.length === 0) throw new AccountingError(409, 'Sales order has no lines', 'SO_NO_LINES');

  const reservations: any[] = [];
  const workOrders: any[] = [];
  for (const line of linesRes.rows) {
    const lineId = Number(line.id);
    const qty = Number(line.quantity);
    const qtyCancelled = Number(line.qty_cancelled || 0);
    const effectiveQty = qty - qtyCancelled;
    if (effectiveQty <= 0) continue;

    if (line.fulfillment_type === 'stock') {
      if (line.item_id == null) throw new AccountingError(400, `Stock line ${lineId} missing item_id`, 'SO_LINE_INVALID');
      const r = await reserveStockForSalesOrderLine(tx, {
        companyId,
        actor,
        salesOrderId,
        salesOrderLineId: lineId,
        itemId: Number(line.item_id),
        variantId: line.variant_id == null ? null : Number(line.variant_id),
        quantity: effectiveQty,
        idempotencyKey: options.idempotencyKey ? `${options.idempotencyKey}:line:${lineId}` : null,
      });
      reservations.push(r.reservation);
      await tx.query(`UPDATE sales_order_lines SET status = 'reserved', updated_at = NOW() WHERE company_id = $1 AND id = $2`, [companyId, lineId]);
    } else if (line.fulfillment_type === 'custom_print') {
      const w = await createWorkOrderForSalesOrderLine(tx, companyId, actor, {
        salesOrderId,
        salesOrderLineId: lineId,
        customerId: Number(so.customer_id),
        itemId: line.item_id == null ? null : Number(line.item_id),
        quantityOrdered: effectiveQty,
        dueDate: so.due_date || null,
        bomSnapshotJson: line.bom_snapshot_json,
        specJson: { ...(line.spec_json && typeof line.spec_json === 'object' ? line.spec_json : {}), estimateLineId: line.estimate_line_id, description: line.description, depositPercent: line.deposit_percent ?? 0, preDeliveryInvoiceAllowed: Boolean(line.pre_delivery_invoice_allowed) },
        notes: so.notes || null,
      });
      workOrders.push(w.workOrder);
    } else {
      throw new AccountingError(400, `Unsupported fulfillment type ${line.fulfillment_type}`, 'UNSUPPORTED_FULFILLMENT');
    }
  }

  await tx.query(
    `UPDATE sales_orders SET status = 'confirmed', confirmed_at = NOW(), confirmed_by = $3, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, salesOrderId, actor.userId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SALES_ORDER_CONFIRMED',
    tableName: 'sales_orders',
    recordId: salesOrderId,
    newValues: { salesOrderId, reservationCount: reservations.length, workOrderCount: workOrders.length },
  });

  const response = { salesOrder: { id: salesOrderId, status: 'confirmed' }, reservations, workOrders };
  await saveRouteIdempotency(tx, companyId, 'sales_order_confirm', options.idempotencyKey, idem.payloadHash, 200, response, actor.userId ?? 0);
  return response;
}

export async function cancelSalesOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  salesOrderId: number,
  reason?: string | null
) {
  const soRes = await tx.query<any>(
    `SELECT * FROM sales_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, salesOrderId]
  );
  if (soRes.rows.length === 0) throw new AccountingError(404, 'Sales order not found', 'SALES_ORDER_NOT_FOUND');
  const so = soRes.rows[0];
  if (so.status === 'cancelled') return { salesOrder: { id: salesOrderId, status: 'cancelled' }, idempotentReplay: true };
  if (['fulfilled', 'closed'].includes(so.status)) {
    throw new AccountingError(409, `Cannot cancel Sales Order in status ${so.status}`, 'INVALID_SO_STATUS');
  }

  const linesRes = await tx.query<any>(
    `SELECT * FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2 FOR UPDATE`,
    [companyId, salesOrderId]
  );

  // Guard 1: block cancellation if any non-voided invoice exists or qty_invoiced > 0
  const invCheckRes = await tx.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM invoice_lines il
       JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
       JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
      WHERE il.company_id = $1
        AND sol.sales_order_id = $2
        AND i.status <> 'voided'`,
    [companyId, salesOrderId]
  );
  const hasInvoicedQty = linesRes.rows.some((l: any) => parseDecimal6(l.qty_invoiced) > 0n);
  if (Number(invCheckRes.rows[0]?.cnt ?? 0) > 0 || hasInvoicedQty) {
    throw new AccountingError(
      409,
      `Sales Order ${so.sales_order_number} has active invoices or invoiced quantities. Void linked invoices first or use Cancel with Credit/Return.`,
      'SO_HAS_INVOICES'
    );
  }

  // Guard 2: block cancellation if any goods have already been delivered
  const dnDeliveredRes = await tx.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM delivery_note_lines dnl
       JOIN delivery_notes dn ON dn.company_id = dnl.company_id AND dn.id = dnl.delivery_note_id
       JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
      WHERE dnl.company_id = $1
        AND sol.sales_order_id = $2
        AND dn.status = 'delivered'`,
    [companyId, salesOrderId]
  );
  const hasDeliveredQty = linesRes.rows.some((l: any) => parseDecimal6(l.qty_delivered) > 0n);
  if (Number(dnDeliveredRes.rows[0]?.cnt ?? 0) > 0 || hasDeliveredQty) {
    throw new AccountingError(
      409,
      `Sales Order ${so.sales_order_number} has delivered quantities. Reverse delivery or use Cancel with Credit/Return.`,
      'SO_HAS_DELIVERIES'
    );
  }

  // Cancel any non-delivered active delivery notes linked to this SO
  await tx.query(
    `UPDATE delivery_notes dn
        SET status = 'cancelled',
            cancelled_at = NOW(),
            cancelled_by = $3,
            cancellation_reason = COALESCE($4, 'Sales order cancelled')
      WHERE dn.company_id = $1
        AND dn.status IN ('prepared', 'in_transit')
        AND (
          dn.sales_order_id = $2
          OR EXISTS (
            SELECT 1
              FROM delivery_note_lines dnl
              JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
             WHERE dnl.company_id = dn.company_id
               AND dnl.delivery_note_id = dn.id
               AND sol.sales_order_id = $2
          )
        )`,
    [companyId, salesOrderId, actor.userId ?? null, reason || null]
  );

  let releasedReservations = 0;
  for (const line of linesRes.rows) {
    const lineId = Number(line.id);
    if (line.fulfillment_type === 'stock') {
      const rel = await releaseActiveReservationsForLine(tx, companyId, actor, lineId, reason || 'Sales order cancelled');
      releasedReservations += rel.releasedQty;
    }
    await tx.query(
      `UPDATE sales_order_lines SET status = 'cancelled', qty_cancelled = quantity, updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, lineId]
    );
    await tx.query(
      `UPDATE work_orders SET status = 'cancelled', updated_at = NOW()
        WHERE company_id = $1 AND sales_order_line_id = $2 AND status NOT IN ('delivered','cancelled')`,
      [companyId, lineId]
    );
  }

  await tx.query(
    `UPDATE sales_orders SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $3, cancel_reason = $4, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, salesOrderId, actor.userId, reason || null]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SALES_ORDER_CANCELLED',
    tableName: 'sales_orders',
    recordId: salesOrderId,
    newValues: { reason: reason || null, releasedReservations },
  });

  return { salesOrder: { id: salesOrderId, status: 'cancelled' }, releasedReservations };
}

export async function cancelSalesOrderWithCreditAndReturn(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  salesOrderId: number,
  options: { reason?: string | null; restockReturnedGoods?: boolean } = {}
) {
  const soRes = await tx.query<any>(
    `SELECT * FROM sales_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, salesOrderId]
  );
  if (soRes.rows.length === 0) throw new AccountingError(404, 'Sales order not found', 'SALES_ORDER_NOT_FOUND');
  const so = soRes.rows[0];
  if (so.status === 'cancelled') {
    return {
      salesOrder: { id: salesOrderId, status: 'cancelled' },
      creditMemos: [],
      releasedReservations: 0,
      restockedFromDeliveries: 0,
      idempotentReplay: true,
    };
  }
  if (so.status === 'closed') {
    throw new AccountingError(409, `Cannot cancel Sales Order in status ${so.status}`, 'INVALID_SO_STATUS');
  }

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const linesRes = await tx.query<any>(
    `SELECT * FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2 ORDER BY id ASC FOR UPDATE`,
    [companyId, salesOrderId]
  );
  const restockRequested = options.restockReturnedGoods !== false;
  const reasonText = options.reason?.trim() || `Sales order ${so.sales_order_number} cancelled with credit/return`;

  const linkedInvoicesRes = await tx.query<any>(
    `SELECT i.id, i.invoice_number, i.customer_id, i.branch_id, i.status,
            i.tax_rate::text, i.subtotal::text, i.tax_amount::text, i.total::text,
            i.balance_due::text, i.currency_code, i.exchange_rate::text
       FROM invoices i
      WHERE i.company_id = $1
        AND i.status <> 'voided'
        AND i.id IN (
          SELECT il.invoice_id
            FROM invoice_lines il
            JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
           WHERE il.company_id = $1 AND sol.sales_order_id = $2
        )
      ORDER BY i.id ASC
      FOR UPDATE OF i`,
    [companyId, salesOrderId]
  );

  const creditMemos: any[] = [];
  for (const inv of linkedInvoicesRes.rows) {
    const invId = Number(inv.id);
    const invLinesRes = await tx.query<any>(
      `SELECT il.id, il.item_id, il.variant_id, il.description, il.quantity::text,
              il.rate::text, il.amount::text, il.taxable, il.sales_order_line_id,
              sol.fulfillment_type, sol.qty_delivered::text
         FROM invoice_lines il
         LEFT JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
        WHERE il.company_id = $1 AND il.invoice_id = $2
        ORDER BY il.line_order ASC, il.id ASC`,
      [companyId, invId]
    );
    if (invLinesRes.rows.length === 0) continue;

    const invCurr = String(inv.currency_code || ctx.baseCurrency).trim().toUpperCase();
    const fxRate6 = parseDecimal6(inv.exchange_rate || '1');
    const cmLines: Array<{
      itemId?: number | null;
      description: string;
      quantity: string;
      rate: string;
    }> = [];
    const returns: Array<{
      itemId: number;
      quantity: string;
      variantId?: number | null;
      originalInvoiceId: number;
      disposition: 'restock';
      conditionNotes?: string | null;
    }> = [];

    for (const il of invLinesRes.rows) {
      const baseRate4 = parseDecimal4(il.rate);
      const foreignRate4 =
        invCurr === ctx.baseCurrency || fxRate6 <= 0n || fxRate6 === 1000000n
          ? baseRate4
          : divRoundBigInt(baseRate4 * 1000000n, fxRate6, ctx.roundingMode);
      cmLines.push({
        itemId: il.item_id != null ? Number(il.item_id) : null,
        description: il.description,
        quantity: il.quantity,
        rate: formatDecimal4(foreignRate4),
      });

      if (restockRequested && il.item_id != null) {
        const saleMovRes = await tx.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
             FROM inventory_movements
            WHERE company_id = $1
              AND source_type IN ('invoice', 'sales_receipt', 'pos_sale')
              AND source_id = $2
              AND item_id = $3
              AND movement_type = 'sale'
              AND reverses_movement_id IS NULL`,
          [companyId, invId, Number(il.item_id)]
        );
        const alreadyRetRes = await tx.query<{ qty: string }>(
          `SELECT COALESCE(SUM(quantity), 0)::text AS qty
             FROM customer_return_dispositions
            WHERE company_id = $1
              AND original_source_type IN ('invoice', 'sales_receipt', 'pos_sale')
              AND original_source_id = $2
              AND item_id = $3`,
          [companyId, invId, Number(il.item_id)]
        );
        const soldOrDelivered =
          Number(saleMovRes.rows[0]?.cnt ?? 0) > 0 ||
          (il.fulfillment_type === 'stock' && parseDecimal6(il.qty_delivered ?? '0') > 0n);
        const lineQty6 = parseDecimal6(il.quantity);
        const alreadyRet6 = parseDecimal6(alreadyRetRes.rows[0]?.qty ?? '0');
        const restockQty6 = lineQty6 > alreadyRet6 ? lineQty6 - alreadyRet6 : 0n;
        if (soldOrDelivered && restockQty6 > 0n) {
          returns.push({
            itemId: Number(il.item_id),
            quantity: formatDecimal6(restockQty6),
            variantId: il.variant_id != null ? Number(il.variant_id) : null,
            originalInvoiceId: invId,
            disposition: 'restock',
            conditionNotes: reasonText,
          });
        }
      }
    }

    const invTax4 = parseDecimal4(inv.tax_amount);
    const invSub4 = parseDecimal4(inv.subtotal);
    const allTaxable = invLinesRes.rows.every((il: any) => Boolean(il.taxable));
    const effectiveTaxRate =
      invTax4 === 0n
        ? 0
        : allTaxable
          ? Number(inv.tax_rate || 0)
          : invSub4 > 0n
            ? Number(((Number(invTax4) / Number(invSub4)) * 100).toFixed(4))
            : Number(inv.tax_rate || 0);

    const cmResult = await createCreditMemo(tx, companyId, actor, {
      customerId: Number(inv.customer_id),
      branchId: inv.branch_id != null ? Number(inv.branch_id) : null,
      creditDate: todayIsoDate(),
      taxRate: effectiveTaxRate,
      currencyCode: invCurr,
      exchangeRate: inv.exchange_rate,
      memo: `Cancel ${so.sales_order_number} / ${inv.invoice_number}: ${reasonText}`,
      lines: cmLines,
      returns: returns.length > 0 ? returns : undefined,
    });

    const invBal4 = parseDecimal4(inv.balance_due);
    const cmRem4 = parseDecimal4(cmResult.creditMemo.remainingCredit ?? cmResult.creditMemo.total ?? '0');
    const applyAmt4 = invBal4 < cmRem4 ? invBal4 : cmRem4;
    if (applyAmt4 > 0n) {
      await applyCreditMemoToInvoice(tx, companyId, actor, Number(cmResult.creditMemo.id), {
        invoiceId: invId,
        amount: formatDecimal4(applyAmt4),
        appliedDate: todayIsoDate(),
      });
    }
    creditMemos.push({
      id: Number(cmResult.creditMemo.id),
      creditNumber: cmResult.creditMemo.creditNumber,
      invoiceId: invId,
      invoiceNumber: inv.invoice_number,
      appliedAmount: formatDecimal4(applyAmt4),
      total: cmResult.creditMemo.total,
    });
  }

  // If goods were delivered on a delivery note WITHOUT an invoice, restock un-invoiced delivered stock lines
  let restockedFromDeliveries = 0;
  if (restockRequested && linkedInvoicesRes.rows.length === 0) {
    for (const line of linesRes.rows) {
      const delQty6 = parseDecimal6(line.qty_delivered);
      if (line.fulfillment_type === 'stock' && line.item_id != null && delQty6 > 0n) {
        const dnRes = await tx.query<{ delivery_note_id: number }>(
          `SELECT dnl.delivery_note_id
             FROM delivery_note_lines dnl
             JOIN delivery_notes dn ON dn.company_id = dnl.company_id AND dn.id = dnl.delivery_note_id
            WHERE dnl.company_id = $1 AND dnl.sales_order_line_id = $2 AND dn.status = 'delivered'
            ORDER BY dn.id DESC LIMIT 1`,
          [companyId, Number(line.id)]
        );
        const dnId = Number(dnRes.rows[0]?.delivery_note_id ?? salesOrderId);
        await restockReturnedGoods(tx, companyId, actor, {
          itemId: Number(line.item_id),
          variantId: line.variant_id != null ? Number(line.variant_id) : null,
          quantityBase: formatDecimal6(delQty6),
          sourceType: 'sales_order_cancel',
          sourceId: salesOrderId,
          originalSourceType: 'delivery_note',
          originalSourceId: dnId,
          fallbackUnitCostBase: line.unit_cost || '0',
          conditionNotes: reasonText,
        });
        restockedFromDeliveries += 1;
      }
    }
  }

  // Cancel all linked delivery notes that have not already been cancelled
  await tx.query(
    `UPDATE delivery_notes dn
        SET status = 'cancelled',
            cancelled_at = NOW(),
            cancelled_by = $3,
            cancellation_reason = $4
      WHERE dn.company_id = $1
        AND dn.status <> 'cancelled'
        AND (
          dn.sales_order_id = $2
          OR EXISTS (
            SELECT 1
              FROM delivery_note_lines dnl
              JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
             WHERE dnl.company_id = dn.company_id
               AND dnl.delivery_note_id = dn.id
               AND sol.sales_order_id = $2
          )
        )`,
    [companyId, salesOrderId, actor.userId ?? null, reasonText]
  );

  let releasedReservations = 0;
  for (const line of linesRes.rows) {
    const lineId = Number(line.id);
    if (line.fulfillment_type === 'stock') {
      const rel = await releaseActiveReservationsForLine(tx, companyId, actor, lineId, reasonText);
      releasedReservations += rel.releasedQty;
    }
    await tx.query(
      `UPDATE sales_order_lines
          SET status = 'cancelled',
              qty_cancelled = quantity,
              qty_invoiced = 0,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, lineId]
    );
    await tx.query(
      `UPDATE work_orders SET status = 'cancelled', updated_at = NOW()
        WHERE company_id = $1 AND sales_order_line_id = $2 AND status <> 'cancelled'`,
      [companyId, lineId]
    );
  }

  await tx.query(
    `UPDATE sales_orders
        SET status = 'cancelled',
            cancelled_at = NOW(),
            cancelled_by = $3,
            cancel_reason = $4,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, salesOrderId, actor.userId ?? null, reasonText]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SALES_ORDER_CANCELLED_WITH_CREDIT',
    tableName: 'sales_orders',
    recordId: salesOrderId,
    newValues: {
      reason: reasonText,
      creditMemoCount: creditMemos.length,
      creditMemos,
      releasedReservations,
      restockedFromDeliveries,
    },
  });

  return {
    salesOrder: { id: salesOrderId, status: 'cancelled' },
    creditMemos,
    releasedReservations,
    restockedFromDeliveries,
  };
}

export async function getSalesOrderById(tx: Transaction, companyId: number, salesOrderId: number) {
  const soRes = await tx.query<any>(
    `SELECT * FROM sales_orders WHERE company_id = $1 AND id = $2`,
    [companyId, salesOrderId]
  );
  if (soRes.rows.length === 0) throw new AccountingError(404, 'Sales order not found', 'SALES_ORDER_NOT_FOUND');
  const lines = await tx.query<any>(
    `SELECT * FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2 ORDER BY line_order ASC, id ASC`,
    [companyId, salesOrderId]
  );
  const reservations = await tx.query<any>(
    `SELECT * FROM stock_reservations WHERE company_id = $1 AND sales_order_id = $2 ORDER BY id ASC`,
    [companyId, salesOrderId]
  );
  const workOrders = await tx.query<any>(
    `SELECT * FROM work_orders WHERE company_id = $1 AND sales_order_id = $2 ORDER BY id ASC`,
    [companyId, salesOrderId]
  );
  return { ...soRes.rows[0], lines: lines.rows, reservations: reservations.rows, workOrders: workOrders.rows };
}

export async function listSalesOrders(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT so.*,
            c.company_name AS customer_name,
            COALESCE(line_agg.ordered_qty, 0)::text AS ordered_qty,
            COALESCE(line_agg.delivered_qty, 0)::text AS delivered_qty,
            COALESCE(line_agg.invoiced_qty, 0)::text AS invoiced_qty,
            COALESCE(line_agg.outstanding_qty, 0)::text AS outstanding_qty,
            COALESCE(line_agg.uninvoiced_qty, 0)::text AS uninvoiced_qty,
            COALESCE(line_agg.custom_print_lines, 0)::int AS custom_print_lines,
            COALESCE(dn_agg.pending_dn_qty, 0)::text AS pending_dn_qty,
            COALESCE(dn_agg.active_dn_count, 0)::int AS active_dn_count
       FROM sales_orders so
       LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
       LEFT JOIN LATERAL (
         SELECT SUM(GREATEST(0, sol.quantity - sol.qty_cancelled)) AS ordered_qty,
                SUM(sol.qty_delivered) AS delivered_qty,
                SUM(sol.qty_invoiced) AS invoiced_qty,
                SUM(GREATEST(0, (sol.quantity - sol.qty_cancelled) - sol.qty_delivered)) AS outstanding_qty,
                SUM(GREATEST(0, (sol.quantity - sol.qty_cancelled) - sol.qty_invoiced)) AS uninvoiced_qty,
                COUNT(*) FILTER (WHERE sol.fulfillment_type = 'custom_print')::int AS custom_print_lines
           FROM sales_order_lines sol
          WHERE sol.company_id = so.company_id AND sol.sales_order_id = so.id
       ) line_agg ON TRUE
       LEFT JOIN LATERAL (
         SELECT SUM(dnl.quantity_dispatched) FILTER (WHERE dn.status IN ('prepared', 'in_transit')) AS pending_dn_qty,
                COUNT(DISTINCT dn.id) FILTER (WHERE dn.status <> 'cancelled')::int AS active_dn_count
           FROM delivery_note_lines dnl
           JOIN delivery_notes dn ON dn.company_id = dnl.company_id AND dn.id = dnl.delivery_note_id
           JOIN sales_order_lines sol2 ON sol2.company_id = dnl.company_id AND sol2.id = dnl.sales_order_line_id
          WHERE dnl.company_id = so.company_id AND sol2.sales_order_id = so.id
       ) dn_agg ON TRUE
      WHERE so.company_id = $1
      ORDER BY so.order_date DESC, so.id DESC`,
    [companyId]
  );
  return res.rows.map((r: any) => {
    const ordered = Number(r.ordered_qty || 0);
    const delivered = Number(r.delivered_qty || 0);
    const invoiced = Number(r.invoiced_qty || 0);
    const outstanding = Number(r.outstanding_qty || 0);
    const uninvoiced = Number(r.uninvoiced_qty || 0);
    const pendingDn = Number(r.pending_dn_qty || 0);
    const canDeliverRow =
      !['draft', 'cancelled', 'closed', 'fulfilled'].includes(r.status) &&
      outstanding > 1e-9 &&
      pendingDn < outstanding - 1e-9;
    const canCompleteFulfilmentRow =
      !['cancelled', 'closed', 'fulfilled'].includes(r.status) && outstanding > 1e-9;
    const canInvoiceRow =
      !['cancelled', 'closed'].includes(r.status) && ordered > 1e-9 && uninvoiced > 1e-9;
    const invoicingStatus =
      invoiced <= 1e-9 ? 'uninvoiced' : uninvoiced <= 1e-9 ? 'invoiced' : 'partially_invoiced';
    const fulfilmentStatus =
      r.status === 'cancelled'
        ? 'cancelled'
        : ordered > 1e-9 && delivered >= ordered - 1e-9
          ? 'fulfilled'
          : delivered > 1e-9
            ? 'partially_fulfilled'
            : 'unfulfilled';
    return {
      ...r,
      can_deliver: canDeliverRow,
      can_complete_fulfilment: canCompleteFulfilmentRow,
      can_invoice: canInvoiceRow,
      invoicing_status: invoicingStatus,
      fulfilment_status: fulfilmentStatus,
    };
  });
}

export async function listSalesOrdersPaginated(
  tx: Transaction,
  companyId: number,
  options: {
    status?: string;
    customerId?: number;
    pagination?: PaginationParams;
  } = {}
): Promise<{ salesOrders: any[]; pagination: PaginationMeta }> {
  const conds = ['so.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (options.status) {
    conds.push(`so.status = $${idx++}`);
    params.push(options.status);
  }
  if (options.customerId) {
    conds.push(`so.customer_id = $${idx++}`);
    params.push(options.customerId);
  }
  const pg = options.pagination;
  if (pg?.search) {
    conds.push(`(so.sales_order_number ILIKE $${idx} OR COALESCE(c.company_name, '') ILIKE $${idx})`);
    params.push(`%${pg.search}%`);
    idx++;
  }
  const whereSql = conds.join(' AND ');
  const sortMap: Record<string, string> = {
    orderDate: 'so.order_date',
    salesOrderNumber: 'so.sales_order_number',
    total: 'so.total',
    status: 'so.status',
    customerName: 'LOWER(c.company_name)',
    id: 'so.id',
  };
  const sortCol = (pg?.sortBy && sortMap[pg.sortBy]) || 'so.order_date';
  const sortDir = pg?.sortDir === 'ASC' ? 'ASC' : 'DESC';

  const cntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM sales_orders so
       LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
      WHERE ${whereSql}`,
    params
  );
  const total = Number(cntRes.rows[0]?.cnt ?? 0);
  const limit = pg?.limit ?? 50;
  const offset = pg?.offset ?? 0;

  const res = await tx.query<any>(
    `SELECT so.*,
            c.company_name AS customer_name,
            COALESCE(line_agg.ordered_qty, 0)::text AS ordered_qty,
            COALESCE(line_agg.delivered_qty, 0)::text AS delivered_qty,
            COALESCE(line_agg.invoiced_qty, 0)::text AS invoiced_qty,
            COALESCE(line_agg.outstanding_qty, 0)::text AS outstanding_qty,
            COALESCE(line_agg.uninvoiced_qty, 0)::text AS uninvoiced_qty,
            COALESCE(line_agg.custom_print_lines, 0)::int AS custom_print_lines,
            COALESCE(dn_agg.pending_dn_qty, 0)::text AS pending_dn_qty,
            COALESCE(dn_agg.active_dn_count, 0)::int AS active_dn_count
       FROM sales_orders so
       LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
       LEFT JOIN LATERAL (
         SELECT SUM(GREATEST(0, sol.quantity - sol.qty_cancelled)) AS ordered_qty,
                SUM(sol.qty_delivered) AS delivered_qty,
                SUM(sol.qty_invoiced) AS invoiced_qty,
                SUM(GREATEST(0, (sol.quantity - sol.qty_cancelled) - sol.qty_delivered)) AS outstanding_qty,
                SUM(GREATEST(0, (sol.quantity - sol.qty_cancelled) - sol.qty_invoiced)) AS uninvoiced_qty,
                COUNT(*) FILTER (WHERE sol.fulfillment_type = 'custom_print')::int AS custom_print_lines
           FROM sales_order_lines sol
          WHERE sol.company_id = so.company_id AND sol.sales_order_id = so.id
       ) line_agg ON TRUE
       LEFT JOIN LATERAL (
         SELECT SUM(dnl.quantity_dispatched) FILTER (WHERE dn.status IN ('prepared', 'in_transit')) AS pending_dn_qty,
                COUNT(DISTINCT dn.id) FILTER (WHERE dn.status <> 'cancelled')::int AS active_dn_count
           FROM delivery_note_lines dnl
           JOIN delivery_notes dn ON dn.company_id = dnl.company_id AND dn.id = dnl.delivery_note_id
           JOIN sales_order_lines sol2 ON sol2.company_id = dnl.company_id AND sol2.id = dnl.sales_order_line_id
          WHERE dnl.company_id = so.company_id AND sol2.sales_order_id = so.id
       ) dn_agg ON TRUE
      WHERE ${whereSql}
      ORDER BY ${sortCol} ${sortDir}, so.id DESC
      LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  const salesOrders = res.rows.map((r: any) => {
    const ordered = Number(r.ordered_qty || 0);
    const delivered = Number(r.delivered_qty || 0);
    const invoiced = Number(r.invoiced_qty || 0);
    const outstanding = Number(r.outstanding_qty || 0);
    const uninvoiced = Number(r.uninvoiced_qty || 0);
    const pendingDn = Number(r.pending_dn_qty || 0);
    const canDeliverRow =
      !['draft', 'cancelled', 'closed', 'fulfilled'].includes(r.status) &&
      outstanding > 1e-9 &&
      pendingDn < outstanding - 1e-9;
    const canCompleteFulfilmentRow =
      !['cancelled', 'closed', 'fulfilled'].includes(r.status) && outstanding > 1e-9;
    const canInvoiceRow =
      !['cancelled', 'closed'].includes(r.status) && ordered > 1e-9 && uninvoiced > 1e-9;
    const invoicingStatus =
      invoiced <= 1e-9 ? 'uninvoiced' : uninvoiced <= 1e-9 ? 'invoiced' : 'partially_invoiced';
    const fulfilmentStatus =
      r.status === 'cancelled'
        ? 'cancelled'
        : ordered > 1e-9 && delivered >= ordered - 1e-9
          ? 'fulfilled'
          : delivered > 1e-9
            ? 'partially_fulfilled'
            : 'unfulfilled';
    return {
      ...r,
      can_deliver: canDeliverRow,
      can_complete_fulfilment: canCompleteFulfilmentRow,
      can_invoice: canInvoiceRow,
      invoicing_status: invoicingStatus,
      fulfilment_status: fulfilmentStatus,
    };
  });
  return {
    salesOrders,
    pagination: buildPaginationMeta(total, limit, offset),
  };
}

export async function setSalesOrderLinePreDeliveryAllowed(
  tx: Transaction, companyId: number, actor: ActorContext, salesOrderLineId: number, allowed: boolean
) {
  const res = await tx.query<any>(`SELECT id, pre_delivery_invoice_allowed FROM sales_order_lines WHERE company_id = $1 AND id = $2 FOR UPDATE`, [companyId, salesOrderLineId]);
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales order line not found', 'SO_LINE_NOT_FOUND');
  const before = Boolean(res.rows[0].pre_delivery_invoice_allowed);
  await tx.query(`UPDATE sales_order_lines SET pre_delivery_invoice_allowed = $3, updated_at = NOW() WHERE company_id = $1 AND id = $2`, [companyId, salesOrderLineId, Boolean(allowed)]);
  await writeAuditLog(tx, { companyId, actorUserId: actor.userId, actorUsername: actor.username, action: 'SO_LINE_PRE_DELIVERY_OVERRIDE_TOGGLED', tableName: 'sales_order_lines', recordId: salesOrderLineId, oldValues: { preDeliveryInvoiceAllowed: before }, newValues: { preDeliveryInvoiceAllowed: Boolean(allowed) } });
  return { salesOrderLineId, preDeliveryInvoiceAllowed: Boolean(allowed) };
}

export async function listFulfillmentInvoiceCandidates(tx: Transaction, companyId: number, customerId?: number) {
  const params: any[] = [companyId];
  let where = 'WHERE sol.company_id = $1';
  if (customerId) { params.push(customerId); where += ` AND so.customer_id = $${params.length}`; }
  const res = await tx.query<any>(
    `SELECT sol.id AS sales_order_line_id, sol.sales_order_id, so.sales_order_number, so.customer_id, c.company_name AS customer_name,
            sol.description, sol.quantity::text, sol.qty_delivered::text, sol.qty_invoiced::text, sol.qty_reserved::text,
            sol.qty_in_production::text, sol.qty_cancelled::text, sol.pre_delivery_invoice_allowed, sol.rate::text, sol.taxable, sol.item_id, sol.variant_id
       FROM sales_order_lines sol
       JOIN sales_orders so ON so.company_id = sol.company_id AND so.id = sol.sales_order_id
       LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
       ${where}
       ORDER BY so.id DESC, sol.line_order ASC, sol.id ASC`,
    params
  );
  return res.rows.map((r: any) => ({
    ...r,
    billableQty: Math.max(0, Number(r.qty_delivered) - Number(r.qty_invoiced)),
  }));
}

export interface SalesOrderWastageLineInput {
  salesOrderLineId?: number | null;
  rawMaterialItemId: number;
  wasteUsageQty: number | string;
  wasteReason?: string | null;
}

export interface CompleteAndInvoiceSalesOrderInput {
  invoiceDate?: string | null;
  dueDate?: string | null;
  notes?: string | null;
  deliveryNotes?: string | null;
  driverName?: string | null;
  vehicleReg?: string | null;
  recipientName?: string | null;
  completeDelivery?: boolean;
  discountType?: string | null;
  discountValue?: string | number | null;
  otherCharges?: string | number | null;
  wastageLines?: SalesOrderWastageLineInput[];
  idempotencyKey?: string | null;
}

function inferMaterialRole(item: { usage_unit?: string | null; name?: string | null }): 'paper' | 'toner' | 'finishing' | 'other' {
  const unit = String(item.usage_unit || '').toLowerCase();
  const name = String(item.name || '').toLowerCase();
  if (unit.includes('sheet') || name.includes('paper') || name.includes('gsm') || name.includes('bond') || name.includes('card')) {
    return 'paper';
  }
  if (unit.includes('imp') || name.includes('toner') || name.includes('ink') || name.includes('cartridge')) {
    return 'toner';
  }
  if (name.includes('spiral') || name.includes('bind') || name.includes('laminat') || name.includes('staple') || name.includes('glue')) {
    return 'finishing';
  }
  return 'other';
}

async function decrementLocationBalances(
  tx: Transaction,
  companyId: number,
  itemId: number,
  variantId: number | null,
  deducted6: bigint
) {
  if (deducted6 <= 0n) return;
  let remaining6 = deducted6;
  const balRes = await tx.query<{ id: number; qty: string }>(
    `SELECT id, qty::text
       FROM stock_balances
      WHERE company_id = $1
        AND item_id = $2
        AND COALESCE(variant_id, 0) = COALESCE($3, 0)
      ORDER BY qty DESC, id ASC
      FOR UPDATE`,
    [companyId, itemId, variantId]
  );
  if (balRes.rows.length === 0) return;
  for (let idx = 0; idx < balRes.rows.length && remaining6 > 0n; idx++) {
    const row = balRes.rows[idx];
    const rowQty6 = parseDecimal6(row.qty);
    const take6 = idx === balRes.rows.length - 1 ? remaining6 : rowQty6 >= remaining6 ? remaining6 : rowQty6;
    const next6 = rowQty6 > take6 ? rowQty6 - take6 : 0n;
    await tx.query(
      `UPDATE stock_balances SET qty = $3::NUMERIC(19,6), updated_at = NOW() WHERE company_id = $1 AND id = $2`,
      [companyId, Number(row.id), formatDecimal6(next6)]
    );
    remaining6 -= take6;
  }
}

export async function completeAndInvoiceSalesOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  salesOrderId: number,
  input: CompleteAndInvoiceSalesOrderInput = {}
) {
  const routeKey = `sales_order_complete_and_invoice_${salesOrderId}`;
  const idem = await checkRouteIdempotency<any>(
    tx,
    companyId,
    routeKey,
    input.idempotencyKey,
    {
      salesOrderId,
      invoiceDate: input.invoiceDate ?? null,
      dueDate: input.dueDate ?? null,
      notes: input.notes ?? null,
      completeDelivery: Boolean(input.completeDelivery),
      discountType: input.discountType ?? null,
      discountValue: input.discountValue ?? null,
      otherCharges: input.otherCharges ?? null,
      wastageLines: input.wastageLines ?? [],
    }
  );
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  let soRes = await tx.query<any>(
    `SELECT so.*, c.company_name AS customer_name,
            COALESCE(NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address
       FROM sales_orders so
       JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
      WHERE so.company_id = $1 AND so.id = $2
      FOR UPDATE OF so`,
    [companyId, salesOrderId]
  );
  if (soRes.rows.length === 0) {
    throw new AccountingError(404, 'Sales order not found', 'SALES_ORDER_NOT_FOUND');
  }
  let so = soRes.rows[0];
  if (so.status === 'cancelled' || so.status === 'closed') {
    throw new AccountingError(
      409,
      `Cannot invoice Sales Order ${so.sales_order_number} in status '${so.status}'`,
      'INVALID_SO_STATUS'
    );
  }

  // If still draft, confirm cleanly inside this same atomic transaction
  if (so.status === 'draft') {
    await confirmSalesOrder(tx, companyId, actor, salesOrderId, {
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:confirm` : null,
    });
    soRes = await tx.query<any>(
      `SELECT so.*, c.company_name AS customer_name,
              COALESCE(NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address
         FROM sales_orders so
         JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
        WHERE so.company_id = $1 AND so.id = $2
        FOR UPDATE OF so`,
      [companyId, salesOrderId]
    );
    so = soRes.rows[0];
  }

  const invoiceDate = input.invoiceDate ? assertIsoDate(input.invoiceDate, 'invoiceDate') : todayIsoDate();
  const dueDate = input.dueDate ? assertIsoDate(input.dueDate, 'dueDate') : undefined;

  const linesRes = await tx.query<any>(
    `SELECT *
       FROM sales_order_lines
      WHERE company_id = $1 AND sales_order_id = $2
      ORDER BY line_order ASC, id ASC
      FOR UPDATE`,
    [companyId, salesOrderId]
  );
  if (linesRes.rows.length === 0) {
    throw new AccountingError(409, 'Sales order has no lines', 'SO_NO_LINES');
  }

  // Duplicate invoice guard: check remaining uninvoiced active quantity
  type OrderLineState = {
    sol: any;
    activeQty6: bigint;
    preExistingDelivered6: bigint;
    remainingToDeliver6: bigint;
    billableQty6: bigint;
  };
  const activeLines: OrderLineState[] = [];
  const billableLines: OrderLineState[] = [];

  for (const sol of linesRes.rows) {
    const qty6 = parseDecimal6(sol.quantity);
    const canc6 = parseDecimal6(sol.qty_cancelled);
    const activeQty6 = qty6 > canc6 ? qty6 - canc6 : 0n;
    if (activeQty6 <= 0n || sol.status === 'cancelled') continue;
    const delivered6 = parseDecimal6(sol.qty_delivered);
    const invoiced6 = parseDecimal6(sol.qty_invoiced);
    const remainingToDeliver6 = activeQty6 > delivered6 ? activeQty6 - delivered6 : 0n;
    const billableQty6 = activeQty6 > invoiced6 ? activeQty6 - invoiced6 : 0n;
    const entry: OrderLineState = {
      sol,
      activeQty6,
      preExistingDelivered6: delivered6,
      remainingToDeliver6,
      billableQty6,
    };
    activeLines.push(entry);
    if (billableQty6 > 0n) {
      billableLines.push(entry);
    }
  }

  if (billableLines.length === 0) {
    throw new AccountingError(
      409,
      `Sales Order ${so.sales_order_number} has already been fully invoiced. Duplicate invoicing is blocked.`,
      'SALES_ORDER_ALREADY_INVOICED'
    );
  }

  // Resolve BOM requirements for custom_print lines and validate wastage inputs
  type BomNeed = {
    salesOrderLineId: number;
    rawMaterialItemId: number;
    materialName: string;
    usageUnit: string;
    plannedGoodQty6: bigint;
    wasteQty6: bigint;
    wasteReason: string | null;
    rmUsageCost6: bigint;
    assetAccountId: number;
    location: string;
  };
  const bomNeedsBySol = new Map<number, BomNeed[]>();
  const rawBomTotalsByRm = new Map<number, bigint>();

  const itemIds = Array.from(
    new Set(
      billableLines
        .filter(b => b.sol.fulfillment_type === 'custom_print' && b.sol.item_id != null)
        .map(b => Number(b.sol.item_id))
    )
  );
  const liveBomByParent = new Map<number, Array<{ parent_variant_id: number | null; raw_material_item_id: number; quantity_per_unit: string }>>();
  if (itemIds.length > 0) {
    const bRes = await tx.query<any>(
      `SELECT parent_item_id, parent_variant_id, raw_material_item_id, quantity_per_unit::text
         FROM item_bom_components
        WHERE company_id = $1 AND parent_item_id = ANY($2::BIGINT[])
        ORDER BY parent_item_id ASC, id ASC`,
      [companyId, itemIds]
    );
    for (const r of bRes.rows) {
      const pid = Number(r.parent_item_id);
      const arr = liveBomByParent.get(pid) ?? [];
      arr.push(r);
      liveBomByParent.set(pid, arr);
    }
  }

  // Parse requested wastage entries
  const rawWastageInputs = Array.isArray(input.wastageLines) ? input.wastageLines : [];
  const wastageByKey = new Map<string, { wasteQty6: bigint; reason: string | null }>();
  const unassignedWasteByRm = new Map<number, { wasteQty6: bigint; reason: string | null }>();

  for (const w of rawWastageInputs) {
    const rmId = Number(w.rawMaterialItemId);
    if (!Number.isInteger(rmId) || rmId <= 0) {
      throw new AccountingError(400, 'Invalid rawMaterialItemId in wastageLines', 'INVALID_WASTAGE_LINE');
    }
    const wQty6 = parseDecimal6(w.wasteUsageQty ?? 0);
    if (wQty6 < 0n) {
      throw new AccountingError(400, 'Wastage quantity cannot be negative', 'INVALID_WASTAGE_QTY');
    }
    if (wQty6 === 0n) continue;
    const reason = w.wasteReason?.trim() || null;
    if (w.salesOrderLineId != null && Number(w.salesOrderLineId) > 0) {
      const k = `${Number(w.salesOrderLineId)}:${rmId}`;
      const prev = wastageByKey.get(k);
      wastageByKey.set(k, {
        wasteQty6: (prev?.wasteQty6 ?? 0n) + wQty6,
        reason: reason || prev?.reason || null,
      });
    } else {
      const prev = unassignedWasteByRm.get(rmId);
      unassignedWasteByRm.set(rmId, {
        wasteQty6: (prev?.wasteQty6 ?? 0n) + wQty6,
        reason: reason || prev?.reason || null,
      });
    }
  }

  // Collect all referenced raw material IDs so we lock them in sorted ascending order
  const lineRawComps = new Map<number, Array<{ rmId: number; perUnit6: bigint }>>();
  const allRmIds = new Set<number>();
  for (const w of rawWastageInputs) {
    if (Number(w.rawMaterialItemId) > 0 && parseDecimal6(w.wasteUsageQty ?? 0) > 0n) {
      allRmIds.add(Number(w.rawMaterialItemId));
    }
  }
  for (const b of billableLines) {
    if (b.sol.fulfillment_type !== 'custom_print') continue;
    const solId = Number(b.sol.id);
    const parentId = b.sol.item_id != null ? Number(b.sol.item_id) : 0;
    const variantId = b.sol.variant_id != null ? Number(b.sol.variant_id) : null;
    const liveComps = selectEffectiveBomRows(
      parentId > 0 ? liveBomByParent.get(parentId) || [] : [],
      variantId
    );
    const snapComps = Array.isArray(b.sol.bom_snapshot_json)
      ? b.sol.bom_snapshot_json
      : Array.isArray(b.sol.bom_snapshot_json?.components)
        ? b.sol.bom_snapshot_json.components
        : [];
    const chosen =
      liveComps.length > 0
        ? liveComps.map(c => ({
            rmId: Number(c.raw_material_item_id),
            perUnit6: parseDecimal6(c.quantity_per_unit),
          }))
        : snapComps.map((c: any) => ({
            rmId: Number(c.raw_material_item_id ?? c.rawMaterialItemId ?? 0),
            perUnit6: parseDecimal6(c.quantity_per_unit ?? c.quantityPerUnit ?? 0),
          }));
    const validComps = chosen.filter((c: any) => c.rmId > 0 && c.perUnit6 > 0n);
    lineRawComps.set(solId, validComps);
    for (const c of validComps) allRmIds.add(c.rmId);
  }

  const ctx = await resolveWorkflowAccounts(tx, companyId, actor);
  const defaultLoc = await getConfiguredDefaultLocation(tx, companyId);
  const sortedRmIds = Array.from(allRmIds).sort((a, b) => a - b);
  const rmById = new Map<number, any>();
  if (sortedRmIds.length > 0) {
    for (const rmId of sortedRmIds) {
      const rmRes = await tx.query<any>(
        `SELECT id, sku, name, item_type, usage_unit,
                COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
                COALESCE(avg_cost, 0)::text AS avg_cost,
                unit_cost::text, on_hand::text,
                COALESCE(reserved_qty, 0)::text AS reserved_qty,
                conversion_factor::text, asset_account_id, location
           FROM inventory_items
          WHERE company_id = $1 AND id = $2
          FOR UPDATE`,
        [companyId, rmId]
      );
      if (rmRes.rows.length > 0) rmById.set(rmId, rmRes.rows[0]);
    }
  }

  // Map planned & wastage quantities per SO line
  const wasteTotalsByRm = new Map<number, { qty6: bigint; reason: string | null }>();
  const attributedUnassignedRms = new Set<number>();

  for (const b of billableLines) {
    const solId = Number(b.sol.id);
    const comps = lineRawComps.get(solId) || [];
    if (comps.length === 0) continue;

    // Merge duplicate raw material rows inside a single SO line BOM if any
    const mergedByRm = new Map<number, bigint>();
    for (const c of comps) {
      const plannedGood6 = divRoundBigInt(b.billableQty6 * c.perUnit6, 1000000n, 'HALF_EVEN');
      mergedByRm.set(c.rmId, (mergedByRm.get(c.rmId) ?? 0n) + plannedGood6);
    }

    const solNeeds: BomNeed[] = [];
    for (const [rmId, plannedGood6] of mergedByRm.entries()) {
      const rm = rmById.get(rmId);
      if (!rm) continue;
      const rmUsageCost6 = resolveRawMaterialUsageUnitCost6({
        purchaseUnitCost6: parseDecimal6(rm.purchase_unit_cost || '0'),
        avgCost6: parseDecimal6(rm.avg_cost || '0'),
        unitCost6: parseDecimal6(rm.unit_cost || '0'),
        conversionFactor6: parseDecimal6(rm.conversion_factor || '1'),
      });

      const directWaste = wastageByKey.get(`${solId}:${rmId}`);
      let wasteQty6 = directWaste?.wasteQty6 ?? 0n;
      let wasteReason = directWaste?.reason ?? null;
      if (!attributedUnassignedRms.has(rmId) && unassignedWasteByRm.has(rmId)) {
        const un = unassignedWasteByRm.get(rmId)!;
        wasteQty6 += un.wasteQty6;
        wasteReason = wasteReason || un.reason;
        attributedUnassignedRms.add(rmId);
      }

      rawBomTotalsByRm.set(rmId, (rawBomTotalsByRm.get(rmId) ?? 0n) + plannedGood6);
      if (wasteQty6 > 0n) {
        const prevW = wasteTotalsByRm.get(rmId);
        wasteTotalsByRm.set(rmId, {
          qty6: (prevW?.qty6 ?? 0n) + wasteQty6,
          reason: wasteReason || prevW?.reason || null,
        });
      }

      solNeeds.push({
        salesOrderLineId: solId,
        rawMaterialItemId: rmId,
        materialName: String(rm.name),
        usageUnit: String(rm.usage_unit || 'Unit'),
        plannedGoodQty6: plannedGood6,
        wasteQty6,
        wasteReason,
        rmUsageCost6,
        assetAccountId: Number(rm.asset_account_id) || ctx.inventory1200,
        location: String(rm.location || defaultLoc || 'Main'),
      });
    }
    if (solNeeds.length > 0) bomNeedsBySol.set(solId, solNeeds);
  }

  // Handle any wastage specified for a raw material not in BOM lines (e.g. if user passed direct raw material waste)
  for (const [rmId, un] of unassignedWasteByRm.entries()) {
    if (!attributedUnassignedRms.has(rmId) && un.wasteQty6 > 0n) {
      if (!rmById.has(rmId)) {
        throw new AccountingError(404, `Raw material ${rmId} not found`, 'ITEM_NOT_FOUND');
      }
      const prevW = wasteTotalsByRm.get(rmId);
      wasteTotalsByRm.set(rmId, {
        qty6: (prevW?.qty6 ?? 0n) + un.wasteQty6,
        reason: un.reason || prevW?.reason || null,
      });
    }
  }

  // Verify raw material stock suffices for planned consumption + entered wastage BEFORE mutating
  for (const [rmId, wasteInfo] of wasteTotalsByRm.entries()) {
    if (wasteInfo.qty6 <= 0n) continue;
    const rm = rmById.get(rmId);
    if (!rm) continue;
    const rmOnHand6 = parseDecimal6(rm.on_hand);
    const rmReserved6 = parseDecimal6(rm.reserved_qty);
    const rmAvail6 = rmOnHand6 - rmReserved6;
    const planned6 = rawBomTotalsByRm.get(rmId) ?? 0n;
    const needed6 = planned6 + wasteInfo.qty6;
    if (rmAvail6 < needed6) {
      throw new AccountingError(
        409,
        `Insufficient available stock for "${rm.name}" (${rm.sku}) to cover planned production (${formatDecimal6(planned6)}) + wastage (${formatDecimal6(wasteInfo.qty6)}). Available: ${formatDecimal6(rmAvail6)}.`,
        'INSUFFICIENT_STOCK'
      );
    }
  }

  // ── Step A: Prepare or Complete Fulfilment Progress (Single Delivery Note, no duplicates) ──
  const completeDelivery = Boolean(input.completeDelivery);
  const linesToDeliver = (completeDelivery ? activeLines : billableLines).filter(
    b => b.remainingToDeliver6 > 0n
  );
  let linkedDeliveryNoteId: number | null = null;
  let linkedDeliveryNumber: string | null = null;
  let linkedDeliveryStatus: string | null = null;

  // Check for existing non-cancelled DNs linked to this SO
  const existingDnsRes = await tx.query<any>(
    `SELECT dn.id, dn.delivery_number, dn.status
       FROM delivery_notes dn
      WHERE dn.company_id = $1
        AND dn.status <> 'cancelled'
        AND EXISTS (
          SELECT 1
            FROM delivery_note_lines dnl
            JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
           WHERE dnl.company_id = dn.company_id
             AND dnl.delivery_note_id = dn.id
             AND sol.sales_order_id = $2
        )
      ORDER BY dn.id DESC
      FOR UPDATE`,
    [companyId, salesOrderId]
  );

  const activePendingDn = existingDnsRes.rows.find((d: any) =>
    ['prepared', 'in_transit'].includes(String(d.status))
  );
  const latestExistingDn = existingDnsRes.rows[0] ?? null;

  if (linesToDeliver.length > 0) {
    const workOrderBySol = new Map<number, number>();
    const woRes = await tx.query<{ id: number; sales_order_line_id: number }>(
      `SELECT id, sales_order_line_id
         FROM work_orders
        WHERE company_id = $1 AND sales_order_id = $2 AND status <> 'cancelled'
        FOR UPDATE`,
      [companyId, salesOrderId]
    );
    for (const w of woRes.rows) {
      workOrderBySol.set(Number(w.sales_order_line_id), Number(w.id));
    }

    if (activePendingDn) {
      linkedDeliveryNoteId = Number(activePendingDn.id);
      linkedDeliveryNumber = String(activePendingDn.delivery_number);
      linkedDeliveryStatus = String(activePendingDn.status);

      // Ensure all remaining lines are represented on this existing active DN (prevent creating a 2nd DN)
      const existingDnlRes = await tx.query<{ sales_order_line_id: number; qty: string }>(
        `SELECT sales_order_line_id, COALESCE(SUM(quantity_dispatched), 0)::text AS qty
           FROM delivery_note_lines
          WHERE company_id = $1 AND delivery_note_id = $2 AND sales_order_line_id IS NOT NULL
          GROUP BY sales_order_line_id`,
        [companyId, linkedDeliveryNoteId]
      );
      const onDnBySol = new Map<number, bigint>();
      for (const r of existingDnlRes.rows) {
        onDnBySol.set(Number(r.sales_order_line_id), parseDecimal6(r.qty));
      }
      for (const b of linesToDeliver) {
        const solId = Number(b.sol.id);
        const alreadyOnDn6 = onDnBySol.get(solId) ?? 0n;
        const missingOnDn6 = b.remainingToDeliver6 > alreadyOnDn6 ? b.remainingToDeliver6 - alreadyOnDn6 : 0n;
        if (missingOnDn6 > 0n) {
          await tx.query(
            `INSERT INTO delivery_note_lines (
               company_id, delivery_note_id, description, quantity_dispatched, sales_order_line_id, work_order_id
             ) VALUES ($1, $2, $3, $4::NUMERIC(19,6), $5, $6)`,
            [
              companyId,
              linkedDeliveryNoteId,
              b.sol.description,
              formatDecimal6(missingOnDn6),
              solId,
              workOrderBySol.get(solId) ?? null,
            ]
          );
        }
      }

      await tx.query(
        `UPDATE delivery_notes
            SET sales_order_id = COALESCE(sales_order_id, $3),
                delivery_address = COALESCE(delivery_address, $4),
                driver_name = COALESCE($5, driver_name),
                vehicle_reg = COALESCE($6, vehicle_reg),
                notes = COALESCE($7, notes)
          WHERE company_id = $1 AND id = $2`,
        [
          companyId,
          linkedDeliveryNoteId,
          salesOrderId,
          so.customer_address || null,
          input.driverName?.trim() || null,
          input.vehicleReg?.trim() || null,
          input.deliveryNotes?.trim() || null,
        ]
      );
    } else {
      linkedDeliveryNumber = await generateNextDocNumber(
        tx,
        companyId,
        'delivery_notes',
        'delivery_number',
        'DN'
      );
      const dnIns = await tx.query<{ id: number }>(
        `INSERT INTO delivery_notes (
           company_id, delivery_number, customer_id, branch_id, sales_order_id, delivery_address,
           invoice_id, dispatch_date, delivered_at, driver_name, vehicle_reg, recipient_name,
           status, notes, delivery_cost, delivered_by
         ) VALUES ($1, $2, $3, $4, $5, $6, NULL, $7::DATE, NULL, $8, $9, NULL, 'prepared', $10, 0, NULL)
         RETURNING id`,
        [
          companyId,
          linkedDeliveryNumber,
          Number(so.customer_id),
          so.branch_id !== null && so.branch_id !== undefined ? Number(so.branch_id) : null,
          salesOrderId,
          so.customer_address || null,
          invoiceDate,
          input.driverName?.trim() || null,
          input.vehicleReg?.trim() || null,
          input.deliveryNotes?.trim() || `Generated with invoice for ${so.sales_order_number}`,
        ]
      );
      linkedDeliveryNoteId = Number(dnIns.rows[0].id);
      linkedDeliveryStatus = 'prepared';

      await tx.query(
        `INSERT INTO delivery_status_history (
           company_id, delivery_note_id, from_status, to_status, event_type,
           actor_user_id, actor_username, reason, metadata
         ) VALUES ($1, $2, NULL, 'prepared', 'created', $3, $4, 'Auto-generated from Sales Order', $5::jsonb)`,
        [
          companyId,
          linkedDeliveryNoteId,
          actor.userId ?? null,
          actor.username ?? null,
          JSON.stringify({ salesOrderId, salesOrderNumber: so.sales_order_number }),
        ]
      );

      for (const b of linesToDeliver) {
        const solId = Number(b.sol.id);
        await tx.query(
          `INSERT INTO delivery_note_lines (
             company_id, delivery_note_id, description, quantity_dispatched, sales_order_line_id, work_order_id
           ) VALUES ($1, $2, $3, $4::NUMERIC(19,6), $5, $6)`,
          [
            companyId,
            linkedDeliveryNoteId,
            b.sol.description,
            formatDecimal6(b.remainingToDeliver6),
            solId,
            workOrderBySol.get(solId) ?? null,
          ]
        );
      }
    }

    // Consume reservations (releasing reserved_qty cleanly; on_hand is deducted once in createInvoiceOrSalesReceipt!)
    for (const b of linesToDeliver) {
      const solId = Number(b.sol.id);
      if (b.sol.fulfillment_type === 'stock' && b.sol.item_id != null) {
        let remToConsume6 = b.remainingToDeliver6;
        const resRows = await tx.query<any>(
          `SELECT *
             FROM stock_reservations
            WHERE company_id = $1 AND sales_order_line_id = $2 AND status IN ('active', 'partially_consumed')
            ORDER BY id ASC
            FOR UPDATE`,
          [companyId, solId]
        );
        for (const r of resRows.rows) {
          if (remToConsume6 <= 0n) break;
          const reserved6 = parseDecimal6(r.quantity_reserved);
          const released6 = parseDecimal6(r.quantity_released);
          const consumed6 = parseDecimal6(r.quantity_consumed);
          const avail6 = reserved6 - released6 - consumed6;
          if (avail6 <= 0n) continue;
          const take6 = remToConsume6 >= avail6 ? avail6 : remToConsume6;

          await tx.query(
            `UPDATE inventory_items
                SET reserved_qty = GREATEST(0, COALESCE(reserved_qty, 0) - $3::NUMERIC(19,6))
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(r.item_id), formatDecimal6(take6)]
          );
          if (r.variant_id != null) {
            await tx.query(
              `UPDATE item_variants
                  SET reserved_qty = GREATEST(0, COALESCE(reserved_qty, 0) - $4::NUMERIC(19,6))
                WHERE company_id = $1 AND item_id = $2 AND id = $3`,
              [companyId, Number(r.item_id), Number(r.variant_id), formatDecimal6(take6)]
            );
          }
          const nextConsumed6 = consumed6 + take6;
          const nextResStatus = nextConsumed6 + released6 >= reserved6 ? 'consumed' : 'partially_consumed';
          await tx.query(
            `UPDATE stock_reservations
                SET quantity_consumed = $3::NUMERIC(19,6), status = $4, consumed_at = NOW(), updated_at = NOW()
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(r.id), formatDecimal6(nextConsumed6), nextResStatus]
          );
          remToConsume6 -= take6;
        }
      }

      if (completeDelivery) {
        await tx.query(
          `UPDATE sales_order_lines
              SET qty_delivered = $3::NUMERIC(19,6),
                  qty_reserved = 0,
                  qty_in_production = 0,
                  status = 'delivered',
                  updated_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, solId, formatDecimal6(b.activeQty6)]
        );
        if (workOrderBySol.has(solId)) {
          await tx.query(
            `UPDATE work_orders
                SET quantity_completed = quantity_ordered,
                    quantity_delivered = quantity_ordered,
                    status = 'delivered',
                    updated_at = NOW()
              WHERE company_id = $1 AND id = $2 AND status <> 'cancelled'`,
            [companyId, workOrderBySol.get(solId)]
          );
        }
      } else {
        await tx.query(
          `UPDATE sales_order_lines
              SET pre_delivery_invoice_allowed = TRUE, updated_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, solId]
        );
      }
    }

    if (completeDelivery && linkedDeliveryNoteId != null) {
      const prevDnStatus = linkedDeliveryStatus || 'prepared';
      await tx.query(
        `UPDATE delivery_notes
            SET status = 'delivered',
                delivered_at = COALESCE(delivered_at, NOW()),
                delivered_by = COALESCE(delivered_by, $3),
                recipient_name = COALESCE($4, recipient_name)
          WHERE company_id = $1 AND id = $2 AND status <> 'cancelled'`,
        [companyId, linkedDeliveryNoteId, actor.userId ?? null, input.recipientName?.trim() || null]
      );
      if (prevDnStatus !== 'delivered') {
        await tx.query(
          `INSERT INTO delivery_status_history (
             company_id, delivery_note_id, from_status, to_status, event_type,
             actor_user_id, actor_username, reason, metadata
           ) VALUES ($1, $2, $3, 'delivered', 'pod_confirmed', $4, $5, 'Completed & delivered with Sales Order invoice', $6::jsonb)`,
          [
            companyId,
            linkedDeliveryNoteId,
            prevDnStatus,
            actor.userId ?? null,
            actor.username ?? null,
            JSON.stringify({ salesOrderId, salesOrderNumber: so.sales_order_number }),
          ]
        );
      }
      linkedDeliveryStatus = 'delivered';
      await writeAuditLog(tx, {
        companyId,
        actorUserId: actor.userId,
        actorUsername: actor.username,
        action: 'DELIVERY_FULFILLMENT_APPLIED',
        tableName: 'delivery_notes',
        recordId: linkedDeliveryNoteId,
        newValues: { salesOrderIds: [salesOrderId], deliveryNumber: linkedDeliveryNumber },
      });
    }
  } else if (latestExistingDn) {
    linkedDeliveryNoteId = Number(latestExistingDn.id);
    linkedDeliveryNumber = String(latestExistingDn.delivery_number);
    linkedDeliveryStatus = String(latestExistingDn.status);
    if (completeDelivery) {
      for (const b of activeLines) {
        const solId = Number(b.sol.id);
        await tx.query(
          `UPDATE sales_order_lines
              SET qty_delivered = $3::NUMERIC(19,6),
                  qty_reserved = 0,
                  qty_in_production = 0,
                  status = 'delivered',
                  updated_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, solId, formatDecimal6(b.activeQty6)]
        );
        await tx.query(
          `UPDATE work_orders
              SET quantity_completed = quantity_ordered,
                  quantity_delivered = quantity_ordered,
                  status = 'delivered',
                  updated_at = NOW()
            WHERE company_id = $1 AND sales_order_line_id = $2 AND status <> 'cancelled'`,
          [companyId, solId]
        );
      }
      if (linkedDeliveryStatus !== 'delivered' && linkedDeliveryNoteId != null) {
        const prevDnStatus = linkedDeliveryStatus || 'prepared';
        await tx.query(
          `UPDATE delivery_notes
              SET status = 'delivered',
                  delivered_at = COALESCE(delivered_at, NOW()),
                  delivered_by = COALESCE(delivered_by, $3),
                  recipient_name = COALESCE($4, recipient_name)
            WHERE company_id = $1 AND id = $2 AND status <> 'cancelled'`,
          [companyId, linkedDeliveryNoteId, actor.userId ?? null, input.recipientName?.trim() || null]
        );
        await tx.query(
          `INSERT INTO delivery_status_history (
             company_id, delivery_note_id, from_status, to_status, event_type,
             actor_user_id, actor_username, reason, metadata
           ) VALUES ($1, $2, $3, 'delivered', 'pod_confirmed', $4, $5, 'Completed & delivered with Sales Order invoice', $6::jsonb)`,
          [
            companyId,
            linkedDeliveryNoteId,
            prevDnStatus,
            actor.userId ?? null,
            actor.username ?? null,
            JSON.stringify({ salesOrderId, salesOrderNumber: so.sales_order_number }),
          ]
        );
        linkedDeliveryStatus = 'delivered';
      }
    }
  }

  let resultingSoStatus = String(so.status);
  if (completeDelivery) {
    resultingSoStatus = 'fulfilled';
    await tx.query(
      `UPDATE sales_orders SET status = 'fulfilled', updated_at = NOW()
        WHERE company_id = $1 AND id = $2 AND status NOT IN ('cancelled', 'closed')`,
      [companyId, salesOrderId]
    );
  } else {
    // Allow pre-delivery invoicing on billable lines without claiming delivery is fulfilled yet
    const billableSolIds = billableLines.map(b => Number(b.sol.id));
    if (billableSolIds.length > 0) {
      await tx.query(
        `UPDATE sales_order_lines
            SET pre_delivery_invoice_allowed = TRUE, updated_at = NOW()
          WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
        [companyId, billableSolIds]
      );
    }
  }

  // ── Step B: Create & Post Linked Invoice (deducts stocked goods + good BOM materials once + posts AR/Rev/COGS) ──
  const woMapRes = await tx.query<{ id: number; sales_order_line_id: number; printing_job_id: number | null }>(
    `SELECT id, sales_order_line_id, printing_job_id
       FROM work_orders
      WHERE company_id = $1 AND sales_order_id = $2
      FOR UPDATE`,
    [companyId, salesOrderId]
  );
  const woBySol = new Map<number, { id: number; printingJobId: number | null }>();
  for (const w of woMapRes.rows) {
    woBySol.set(Number(w.sales_order_line_id), {
      id: Number(w.id),
      printingJobId: w.printing_job_id != null ? Number(w.printing_job_id) : null,
    });
  }

  const invoiceLines: InvoiceLineInput[] = billableLines.map(b => {
    const solId = Number(b.sol.id);
    const wo = woBySol.get(solId);
    return {
      itemId: b.sol.item_id == null ? null : Number(b.sol.item_id),
      variantId: b.sol.variant_id == null ? null : Number(b.sol.variant_id),
      description: b.sol.description,
      quantity: formatDecimal6(b.billableQty6),
      rate: Number(b.sol.rate),
      unitCost:
        b.sol.item_id != null && b.sol.fulfillment_type === 'custom_print'
          ? undefined
          : b.sol.item_id == null && Number(b.sol.unit_cost) > 0
            ? Number(b.sol.unit_cost)
            : undefined,
      taxable: Boolean(b.sol.taxable),
      salesOrderLineId: solId,
      workOrderId: wo?.id ?? null,
      deliveryNoteId: linkedDeliveryNoteId,
      // If a stationery line was ALREADY partially/fully delivered earlier via markDelivered (which reduced on_hand),
      // skip deducting that already-deducted portion from on_hand again!
      skipStockOnHandDeductionQty6:
        b.sol.fulfillment_type === 'stock' ? formatDecimal6(b.preExistingDelivered6) : '0.000000',
    };
  });

  // sales_orders.estimate_id is overloaded (migration 0104 dropped its FK):
  // quote-sourced orders store the QUOTE id there. That id must never reach
  // invoices.source_estimate_id, which is FK'd to the legacy estimates table
  // — forwarding it violates fk_invoices_estimate (23503 → HTTP 500). Only
  // pass a source estimate when this order is not linked from a quote and a
  // matching estimates row actually exists.
  let sourceEstimateId: number | undefined;
  if (so.estimate_id != null) {
    const quoteLinkRes = await tx.query<any>(
      `SELECT id FROM quotes WHERE company_id = $1 AND sales_order_id = $2 LIMIT 1`,
      [companyId, salesOrderId]
    );
    if (quoteLinkRes.rows.length === 0) {
      const estRes = await tx.query<any>(
        `SELECT id FROM estimates WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, Number(so.estimate_id)]
      );
      if (estRes.rows.length > 0) sourceEstimateId = Number(so.estimate_id);
    }
  }

  const hasExplicitDiscount =
    input.discountType !== undefined || input.discountValue !== undefined;
  const hasExplicitOtherCharges = input.otherCharges !== undefined;
  let effectiveDiscountType = (input.discountType as 'amount' | 'percent' | null | undefined) ?? undefined;
  let effectiveDiscountValue = input.discountValue;
  let effectiveDiscountAmount: string | undefined;
  let effectiveOtherCharges = input.otherCharges;

  if (!hasExplicitDiscount || !hasExplicitOtherCharges) {
    const priorInvRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM invoice_lines il
         JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
         JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
        WHERE il.company_id = $1 AND sol.sales_order_id = $2 AND i.status <> 'voided'`,
      [companyId, salesOrderId]
    );
    const hasPriorInvoice = Number(priorInvRes.rows[0]?.cnt ?? 0) > 0;
    if (!hasPriorInvoice) {
      if (!hasExplicitDiscount) {
        effectiveDiscountType = (so.discount_type as 'amount' | 'percent' | null) ?? undefined;
        effectiveDiscountValue = so.discount_value ?? undefined;
        effectiveDiscountAmount =
          so.discount_amount != null && Number(so.discount_amount) > 0
            ? String(so.discount_amount)
            : undefined;
      }
      if (!hasExplicitOtherCharges && so.other_charges != null && Number(so.other_charges) > 0) {
        effectiveOtherCharges = String(so.other_charges);
      }
    }
  }

  const createdInv = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
    customerId: Number(so.customer_id),
    branchId: so.branch_id !== null && so.branch_id !== undefined ? Number(so.branch_id) : null,
    invoiceDate,
    dueDate,
    currencyCode: so.currency_code || undefined,
    exchangeRate: so.exchange_rate || undefined,
    taxRate: Number(so.tax_rate ?? 0),
    discountType: effectiveDiscountType,
    discountValue: effectiveDiscountValue,
    discountAmount: effectiveDiscountAmount,
    otherCharges: effectiveOtherCharges,
    sourceEstimateId,
    systemAllowPreDelivery: !completeDelivery,
    notes: input.notes?.trim() || `Completed & invoiced from ${so.sales_order_number}`,
    lines: invoiceLines,
    idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:invoice` : undefined,
  });

  const invoiceId = Number(createdInv.invoice.id);
  if (linkedDeliveryNoteId != null) {
    await tx.query(
      `UPDATE delivery_notes SET invoice_id = COALESCE(invoice_id, $3) WHERE company_id = $1 AND id = $2`,
      [companyId, linkedDeliveryNoteId, invoiceId]
    );
  }

  // ── Step C: Deduct Raw Material Wastage, Post Spoilage GL & Sync Wastage/Production Models ──
  const wastageApplied: Array<{
    rawMaterialItemId: number;
    sku: string;
    name: string;
    wasteUsageQty: string;
    usageUnit: string;
    wasteCost: string;
    reason: string | null;
  }> = [];

  let totalWasteCost4 = 0n;
  const wasteMovementsPending: Array<{
    rmId: number;
    wasteQty6: bigint;
    rmUsageCost6: bigint;
    nextOnHand6: bigint;
    location: string;
    reason: string;
    wasteCost4: bigint;
  }> = [];
  const wasteJeLines: JournalLineInput[] = [];

  for (const [rmId, wasteInfo] of wasteTotalsByRm.entries()) {
    if (wasteInfo.qty6 <= 0n) continue;
    const rmRes = await tx.query<any>(
      `SELECT id, sku, name, usage_unit,
              COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
              COALESCE(avg_cost, 0)::text AS avg_cost,
              unit_cost::text, on_hand::text,
              COALESCE(reserved_qty, 0)::text AS reserved_qty,
              conversion_factor::text, asset_account_id, location
         FROM inventory_items
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [companyId, rmId]
    );
    if (rmRes.rows.length === 0) continue;
    const rm = rmRes.rows[0];
    const rmOnHand6 = parseDecimal6(rm.on_hand);
    const rmReserved6 = parseDecimal6(rm.reserved_qty);
    const rmAvail6 = rmOnHand6 - rmReserved6;
    if (rmAvail6 < wasteInfo.qty6) {
      throw new AccountingError(
        409,
        `Insufficient stock on "${rm.name}" after production consumption to deduct wastage (${formatDecimal6(wasteInfo.qty6)}). Available: ${formatDecimal6(rmAvail6)}.`,
        'INSUFFICIENT_STOCK'
      );
    }
    // Wastage is a real FIFO consumption: cost the layers the waste consumed.
    const wasteFifo = await allocateFifoForIssue(tx, companyId, null, {
      itemId: rmId,
      quantityBase: formatDecimal6(wasteInfo.qty6),
      sourceType: 'production_wastage',
      sourceId: Number(so.id),
      location: String(rm.location || defaultLoc || 'Main'),
    });
    const rmUsageCost6 = parseDecimal6(wasteFifo.unitCostBase) > 0n
      ? parseDecimal6(wasteFifo.unitCostBase)
      : resolveRawMaterialUsageUnitCost6({
          purchaseUnitCost6: parseDecimal6(rm.purchase_unit_cost || '0'),
          avgCost6: parseDecimal6(rm.avg_cost || '0'),
          unitCost6: parseDecimal6(rm.unit_cost || '0'),
          conversionFactor6: parseDecimal6(rm.conversion_factor || '1'),
        });
    const nextOnHand6 = rmOnHand6 - wasteInfo.qty6;
    await tx.query(
      `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
      [companyId, rmId, formatDecimal6(nextOnHand6)]
    );
    await decrementLocationBalances(tx, companyId, rmId, null, wasteInfo.qty6);

    const wasteCost4 = parseDecimal4(wasteFifo.totalCost);
    totalWasteCost4 += wasteCost4;
    const assetAcct = Number(rm.asset_account_id) || ctx.inventory1200;
    const reasonText = wasteInfo.reason || `Production wastage on ${so.sales_order_number}`;

    if (wasteCost4 > 0n) {
      wasteJeLines.push(
        {
          accountId: ctx.spoilageVariance5100,
          debit: formatDecimal4(wasteCost4),
          credit: '0.0000',
          description: `Production spoilage (${rm.sku}) — ${so.sales_order_number}`,
        },
        {
          accountId: assetAcct,
          debit: '0.0000',
          credit: formatDecimal4(wasteCost4),
          description: `Wastage material relief (${rm.sku}) — ${so.sales_order_number}`,
        }
      );
    }

    wasteMovementsPending.push({
      rmId,
      wasteQty6: wasteInfo.qty6,
      rmUsageCost6,
      nextOnHand6,
      location: String(rm.location || defaultLoc || 'Main'),
      reason: reasonText,
      wasteCost4,
    });

    wastageApplied.push({
      rawMaterialItemId: rmId,
      sku: String(rm.sku || ''),
      name: String(rm.name || ''),
      wasteUsageQty: formatDecimal6(wasteInfo.qty6),
      usageUnit: String(rm.usage_unit || 'Unit'),
      wasteCost: formatDecimal4(wasteCost4),
      reason: wasteInfo.reason,
    });
  }

  let wasteJournalTxnId: number | null = null;
  if (wasteJeLines.length > 0 && totalWasteCost4 > 0n) {
    const postedWaste = await postJournalEntry(tx, companyId, actor, {
      txnDate: invoiceDate,
      description: `Production wastage & spoilage — ${so.sales_order_number} (${createdInv.invoice.invoiceNumber})`,
      reference: so.sales_order_number,
      sourceType: 'production_variance',
      sourceId: invoiceId,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:wastage-gl` : undefined,
      lines: wasteJeLines,
    });
    wasteJournalTxnId = postedWaste.transaction.id;
  }

  for (const m of wasteMovementsPending) {
    await tx.query(
      `INSERT INTO inventory_movements (
         company_id, item_id, movement_type, quantity_delta, unit_cost,
         balance_qty, balance_avg_cost, source_type, source_id, location
       ) VALUES ($1, $2, 'damage', $3::NUMERIC(19,6), $4::NUMERIC(19,6), $5::NUMERIC(19,6), $4::NUMERIC(19,6), $6, $7, $8)`,
      [
        companyId,
        m.rmId,
        formatDecimal6(-m.wasteQty6),
        formatDecimal6(m.rmUsageCost6),
        formatDecimal6(m.nextOnHand6),
        wasteJournalTxnId ? 'stock_damage' : 'sales_order_wastage',
        wasteJournalTxnId ?? invoiceId,
        m.location,
      ]
    );
    await tx.query(
      `INSERT INTO stock_damages (
         company_id, item_id, damage_date, quantity, unit_cost, reason_code, reason,
         journal_txn_id, created_by, job_reference, scrap_type
       ) VALUES ($1, $2, $3::DATE, $4::NUMERIC(19,6), $5::NUMERIC(19,6), 'spoilage', $6, $7, $8, $9, 'production_waste')`,
      [
        companyId,
        m.rmId,
        invoiceDate,
        formatDecimal6(m.wasteQty6),
        formatDecimal6(m.rmUsageCost6),
        m.reason,
        wasteJournalTxnId,
        actor.userId ?? null,
        so.sales_order_number,
      ]
    );
  }

  // Sync printing_jobs & job_material_requirements for BOM lines so Consumption & Waste,
  // Printing Spoilage, and Job Profitability reports accurately reflect planned + waste usage
  const syncedJobIds: number[] = [];
  if (completeDelivery) {
    for (const b of activeLines) {
      if (b.sol.fulfillment_type !== 'custom_print' || b.billableQty6 > 0n) continue;
      const wo = woBySol.get(Number(b.sol.id));
      if (wo?.printingJobId != null) {
        await tx.query(
          `UPDATE printing_jobs
              SET status = 'completed',
                  produced_good_qty = ordered_qty,
                  qc_approved_qty = GREATEST(COALESCE(qc_approved_qty, 0), ordered_qty),
                  delivered_qty = GREATEST(delivered_qty, ordered_qty)
            WHERE company_id = $1 AND id = $2`,
          [companyId, wo.printingJobId]
        );
        syncedJobIds.push(wo.printingJobId);
      }
    }
  }
  for (const b of billableLines) {
    if (b.sol.fulfillment_type !== 'custom_print') continue;
    const solId = Number(b.sol.id);
    const needs = bomNeedsBySol.get(solId) || [];
    if (needs.length === 0) {
      const wo = woBySol.get(solId);
      if (wo?.printingJobId != null) {
        await tx.query(
          `UPDATE printing_jobs
              SET status = 'completed',
                  invoice_id = COALESCE(invoice_id, $3),
                  produced_good_qty = ordered_qty,
                  qc_approved_qty = GREATEST(COALESCE(qc_approved_qty, 0), ordered_qty),
                  delivered_qty = GREATEST(delivered_qty, ordered_qty),
                  invoiced_qty = ordered_qty
            WHERE company_id = $1 AND id = $2`,
          [companyId, wo.printingJobId, invoiceId]
        );
        syncedJobIds.push(wo.printingJobId);
      }
      continue;
    }

    let paperNeed = needs.find(n => inferMaterialRole({ usage_unit: n.usageUnit, name: n.materialName }) === 'paper') ?? needs[0];
    let tonerNeed =
      needs.find(n => n.rawMaterialItemId !== paperNeed.rawMaterialItemId && inferMaterialRole({ usage_unit: n.usageUnit, name: n.materialName }) === 'toner') ??
      needs.find(n => n.rawMaterialItemId !== paperNeed.rawMaterialItemId) ??
      paperNeed;

    let lineGoodCost4 = 0n;
    let lineWasteCost4 = 0n;
    let sheetsUsed6 = 0n;
    let impressionsUsed6 = 0n;
    let paperCost4 = 0n;
    let tonerCost4 = 0n;

    for (const n of needs) {
      const good4 = divRoundBigInt(n.plannedGoodQty6 * n.rmUsageCost6, 100000000n, ctx.roundingMode);
      const waste4 = divRoundBigInt(n.wasteQty6 * n.rmUsageCost6, 100000000n, ctx.roundingMode);
      lineGoodCost4 += good4;
      lineWasteCost4 += waste4;
      const role = inferMaterialRole({ usage_unit: n.usageUnit, name: n.materialName });
      if (role === 'paper' || n.rawMaterialItemId === paperNeed.rawMaterialItemId) {
        sheetsUsed6 += n.plannedGoodQty6 + n.wasteQty6;
        paperCost4 += good4;
      } else if (role === 'toner' || n.rawMaterialItemId === tonerNeed.rawMaterialItemId) {
        impressionsUsed6 += n.plannedGoodQty6 + n.wasteQty6;
        tonerCost4 += good4;
      }
    }

    const wo = woBySol.get(solId);
    let jobId = wo?.printingJobId ?? null;
    const activeQty4 = parseDecimal4(formatDecimal4(parseDecimal4(b.sol.quantity) - parseDecimal4(b.sol.qty_cancelled)));
    const copiesInt = Math.max(1, Math.round(Number(formatDecimal6(b.activeQty6))));

    if (jobId == null) {
      const jobNumber = await generateNextDocNumber(tx, companyId, 'printing_jobs', 'job_number', 'JOB');
      const pjIns = await tx.query<{ id: number }>(
        `INSERT INTO printing_jobs (
           company_id, job_number, job_type, customer_id, customer_name,
           sales_estimate_id, raw_paper_item_id, raw_toner_item_id, title,
           pages, copies, print_side, ordered_qty, produced_good_qty, qc_approved_qty, delivered_qty, invoiced_qty,
           sheets_used, impressions_used, paper_cost, toner_cost, extra_cost,
           actual_material_cost, actual_waste_cost, manual_selling_price,
           job_date, status, invoice_id, created_by, notes
         ) VALUES (
           $1, $2, 'printed_product', $3, $4,
           $5, $6, $7, $8,
           1, $9, 'Single-Sided', $10::NUMERIC(19,4), $10::NUMERIC(19,4), $10::NUMERIC(19,4), $11::NUMERIC(19,4), $10::NUMERIC(19,4),
           $12::NUMERIC(19,6), $13::NUMERIC(19,6), $14::NUMERIC(19,4), $15::NUMERIC(19,4), 0.0000,
           $16::NUMERIC(19,4), $17::NUMERIC(19,4), $18::NUMERIC(19,4),
           $19::DATE, 'completed', $20, $21, $22
         ) RETURNING id`,
        [
          companyId,
          jobNumber,
          Number(so.customer_id),
          String(so.customer_name || 'Customer').slice(0, 200),
          so.estimate_id ? Number(so.estimate_id) : null,
          paperNeed.rawMaterialItemId,
          tonerNeed.rawMaterialItemId,
          String(b.sol.description || so.sales_order_number).slice(0, 200),
          copiesInt,
          formatDecimal4(activeQty4),
          formatDecimal4(activeQty4),
          formatDecimal6(sheetsUsed6),
          formatDecimal6(impressionsUsed6),
          formatDecimal4(paperCost4),
          formatDecimal4(tonerCost4),
          formatDecimal4(lineGoodCost4),
          formatDecimal4(lineWasteCost4),
          formatDecimal4(parseDecimal4(b.sol.amount)),
          invoiceDate,
          invoiceId,
          actor.userId ?? null,
          `Auto-completed via ${so.sales_order_number} / ${createdInv.invoice.invoiceNumber}`,
        ]
      );
      // NOTE: delivered_qty above is intentionally the active quantity even
      // when the DN stays Prepared: production is complete at invoice time and
      // ck_pjobs_qty_pipeline requires invoiced_qty <= delivered_qty (same
      // pattern as productionService final-invoice sync). Physical DN/POD
      // state remains tracked on delivery_notes, not the job pipeline.
      jobId = Number(pjIns.rows[0].id);
      if (wo) {
        await tx.query(
          `UPDATE work_orders SET printing_job_id = $3, updated_at = NOW() WHERE company_id = $1 AND id = $2`,
          [companyId, wo.id, jobId]
        );
      }
    } else {
      await tx.query(
        `UPDATE printing_jobs
            SET status = 'completed',
                invoice_id = COALESCE(invoice_id, $3),
                produced_good_qty = ordered_qty,
                qc_approved_qty = GREATEST(COALESCE(qc_approved_qty, 0), ordered_qty),
                delivered_qty = GREATEST(delivered_qty, ordered_qty),
                invoiced_qty = ordered_qty,
                actual_material_cost = actual_material_cost + $4::NUMERIC(19,4),
                actual_waste_cost = actual_waste_cost + $5::NUMERIC(19,4)
          WHERE company_id = $1 AND id = $2`,
        [companyId, jobId, invoiceId, formatDecimal4(lineGoodCost4), formatDecimal4(lineWasteCost4)]
      );
    }
    syncedJobIds.push(jobId);

    const usedRolesForItem = new Set<string>();
    for (const n of needs) {
      if (n.plannedGoodQty6 <= 0n) continue;
      let role = inferMaterialRole({ usage_unit: n.usageUnit, name: n.materialName });
      while (usedRolesForItem.has(`${n.rawMaterialItemId}:${role}`)) {
        role = role === 'paper' ? 'finishing' : role === 'toner' ? 'other' : 'other';
      }
      usedRolesForItem.add(`${n.rawMaterialItemId}:${role}`);
      const issued6 = n.plannedGoodQty6 + n.wasteQty6;
      const plannedTotal4 = divRoundBigInt(n.plannedGoodQty6 * n.rmUsageCost6, 100000000n, ctx.roundingMode);

      await tx.query(
        `INSERT INTO job_material_requirements (
           company_id, printing_job_id, raw_material_item_id, material_role, usage_unit,
           planned_usage_qty, planned_unit_cost, planned_total_cost,
           issued_usage_qty, actual_good_usage_qty, waste_usage_qty, issued_avg_unit_cost, waste_reason
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6::NUMERIC(19,6), $7::NUMERIC(19,6), $8::NUMERIC(19,4),
           $9::NUMERIC(19,6), $6::NUMERIC(19,6), $10::NUMERIC(19,6), $7::NUMERIC(19,6), $11
         )
         ON CONFLICT (company_id, printing_job_id, raw_material_item_id, material_role)
         DO UPDATE SET
           issued_usage_qty = job_material_requirements.issued_usage_qty + EXCLUDED.issued_usage_qty,
           actual_good_usage_qty = job_material_requirements.actual_good_usage_qty + EXCLUDED.actual_good_usage_qty,
           waste_usage_qty = job_material_requirements.waste_usage_qty + EXCLUDED.waste_usage_qty,
           issued_avg_unit_cost = EXCLUDED.issued_avg_unit_cost,
           waste_reason = COALESCE(EXCLUDED.waste_reason, job_material_requirements.waste_reason)`,
        [
          companyId,
          jobId,
          n.rawMaterialItemId,
          role,
          n.usageUnit.slice(0, 40),
          formatDecimal6(n.plannedGoodQty6),
          formatDecimal6(n.rmUsageCost6),
          formatDecimal4(plannedTotal4),
          formatDecimal6(issued6),
          formatDecimal6(n.wasteQty6),
          n.wasteReason,
        ]
      );
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SALES_ORDER_COMPLETED_AND_INVOICED',
    tableName: 'sales_orders',
    recordId: salesOrderId,
    newValues: {
      salesOrderNumber: so.sales_order_number,
      invoiceId,
      invoiceNumber: createdInv.invoice.invoiceNumber,
      deliveryNoteId: linkedDeliveryNoteId,
      deliveryNumber: linkedDeliveryNumber,
      totalWasteCost: formatDecimal4(totalWasteCost4),
      wasteJournalTxnId,
      syncedJobIds,
    },
  });

  const response = {
    salesOrder: {
      id: salesOrderId,
      salesOrderNumber: so.sales_order_number,
      status: resultingSoStatus,
    },
    deliveryNote: linkedDeliveryNoteId
      ? {
          id: linkedDeliveryNoteId,
          deliveryNumber: linkedDeliveryNumber,
          status: linkedDeliveryStatus ?? 'prepared',
        }
      : null,
    invoice: createdInv.invoice,
    wastage: {
      totalWasteCost: formatDecimal4(totalWasteCost4),
      journalTxnId: wasteJournalTxnId,
      lines: wastageApplied,
    },
    printingJobIds: syncedJobIds,
  };

  await saveRouteIdempotency(
    tx,
    companyId,
    routeKey,
    input.idempotencyKey,
    idem.payloadHash,
    201,
    response,
    actor.userId ?? 0
  );

  return response;
}

export interface CompleteSalesOrderFulfilmentInput {
  recipientName?: string | null;
  driverName?: string | null;
  vehicleReg?: string | null;
  notes?: string | null;
  idempotencyKey?: string | null;
}

/**
 * Complete all remaining physical/production fulfilment for a Sales Order in one step:
 *  - Auto-confirms draft orders if needed
 *  - Reuses any active pending/in-transit Delivery Note (or creates one if none exists) and marks it 'delivered'
 *  - Consumes active stock reservations without double-deducting on_hand for already-invoiced quantities
 *  - Deducts un-invoiced stock on_hand so subsequent invoicing skips double deduction
 *  - Marks all active sales_order_lines 'delivered' (zeroing qty_reserved and qty_in_production)
 *  - Marks all linked work_orders 'delivered' and linked printing_jobs 'completed'
 *  - Marks the Sales Order status = 'fulfilled'
 */
export async function completeSalesOrderFulfilment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  salesOrderId: number,
  input: CompleteSalesOrderFulfilmentInput = {}
) {
  const routeKey = `sales_order_complete_fulfilment_${salesOrderId}`;
  const idem = await checkRouteIdempotency<any>(
    tx,
    companyId,
    routeKey,
    input.idempotencyKey,
    {
      salesOrderId,
      recipientName: input.recipientName ?? null,
      driverName: input.driverName ?? null,
      vehicleReg: input.vehicleReg ?? null,
      notes: input.notes ?? null,
    }
  );
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  let soRes = await tx.query<any>(
    `SELECT so.*, c.company_name AS customer_name,
            COALESCE(NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address
       FROM sales_orders so
       JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
      WHERE so.company_id = $1 AND so.id = $2
      FOR UPDATE OF so`,
    [companyId, salesOrderId]
  );
  if (soRes.rows.length === 0) {
    throw new AccountingError(404, 'Sales order not found', 'SALES_ORDER_NOT_FOUND');
  }
  let so = soRes.rows[0];
  if (so.status === 'cancelled' || so.status === 'closed') {
    throw new AccountingError(
      409,
      `Cannot complete fulfilment for Sales Order ${so.sales_order_number} in status '${so.status}'`,
      'INVALID_SO_STATUS'
    );
  }

  if (so.status === 'draft') {
    await confirmSalesOrder(tx, companyId, actor, salesOrderId, {
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:confirm` : null,
    });
    soRes = await tx.query<any>(
      `SELECT so.*, c.company_name AS customer_name,
              COALESCE(NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address
         FROM sales_orders so
         JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
        WHERE so.company_id = $1 AND so.id = $2
        FOR UPDATE OF so`,
      [companyId, salesOrderId]
    );
    so = soRes.rows[0];
  }

  const linesRes = await tx.query<any>(
    `SELECT *
       FROM sales_order_lines
      WHERE company_id = $1 AND sales_order_id = $2
      ORDER BY line_order ASC, id ASC
      FOR UPDATE`,
    [companyId, salesOrderId]
  );
  if (linesRes.rows.length === 0) {
    throw new AccountingError(409, 'Sales order has no lines', 'SO_NO_LINES');
  }

  const activeLines: Array<{
    sol: any;
    activeQty6: bigint;
    delivered6: bigint;
    invoiced6: bigint;
    remainingToDeliver6: bigint;
  }> = [];

  for (const sol of linesRes.rows) {
    if (sol.status === 'cancelled') continue;
    const qty6 = parseDecimal6(sol.quantity);
    const canc6 = parseDecimal6(sol.qty_cancelled);
    const activeQty6 = qty6 > canc6 ? qty6 - canc6 : 0n;
    if (activeQty6 <= 0n) continue;
    const delivered6 = parseDecimal6(sol.qty_delivered);
    const invoiced6 = parseDecimal6(sol.qty_invoiced);
    const remainingToDeliver6 = activeQty6 > delivered6 ? activeQty6 - delivered6 : 0n;
    activeLines.push({ sol, activeQty6, delivered6, invoiced6, remainingToDeliver6 });
  }

  const linesToDeliver = activeLines.filter(l => l.remainingToDeliver6 > 0n);

  const woRes = await tx.query<{ id: number; sales_order_line_id: number; printing_job_id: number | null }>(
    `SELECT id, sales_order_line_id, printing_job_id
       FROM work_orders
      WHERE company_id = $1 AND sales_order_id = $2 AND status <> 'cancelled'
      FOR UPDATE`,
    [companyId, salesOrderId]
  );
  const woBySol = new Map<number, { id: number; printingJobId: number | null }>();
  for (const w of woRes.rows) {
    woBySol.set(Number(w.sales_order_line_id), {
      id: Number(w.id),
      printingJobId: w.printing_job_id != null ? Number(w.printing_job_id) : null,
    });
  }

  const existingDnsRes = await tx.query<any>(
    `SELECT dn.id, dn.delivery_number, dn.status
       FROM delivery_notes dn
      WHERE dn.company_id = $1
        AND dn.status <> 'cancelled'
        AND (
          dn.sales_order_id = $2
          OR EXISTS (
            SELECT 1
              FROM delivery_note_lines dnl
              JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
             WHERE dnl.company_id = dn.company_id
               AND dnl.delivery_note_id = dn.id
               AND sol.sales_order_id = $2
          )
        )
      ORDER BY dn.id DESC
      FOR UPDATE`,
    [companyId, salesOrderId]
  );

  const activePendingDn = existingDnsRes.rows.find((d: any) =>
    ['prepared', 'in_transit'].includes(String(d.status))
  );
  const latestExistingDn = existingDnsRes.rows[0] ?? null;

  if (so.status === 'fulfilled' && linesToDeliver.length === 0 && !activePendingDn) {
    return {
      salesOrder: {
        id: salesOrderId,
        salesOrderNumber: so.sales_order_number,
        status: 'fulfilled',
      },
      deliveryNote: latestExistingDn
        ? {
            id: Number(latestExistingDn.id),
            deliveryNumber: String(latestExistingDn.delivery_number),
            status: String(latestExistingDn.status),
          }
        : null,
      alreadyFulfilled: true,
    };
  }

  let linkedDeliveryNoteId: number | null = null;
  let linkedDeliveryNumber: string | null = null;
  let linkedDeliveryStatus: string | null = null;

  if (linesToDeliver.length > 0 || activePendingDn) {
    if (activePendingDn) {
      linkedDeliveryNoteId = Number(activePendingDn.id);
      linkedDeliveryNumber = String(activePendingDn.delivery_number);
      linkedDeliveryStatus = String(activePendingDn.status);

      const existingDnlRes = await tx.query<{ sales_order_line_id: number; qty: string }>(
        `SELECT sales_order_line_id, COALESCE(SUM(quantity_dispatched), 0)::text AS qty
           FROM delivery_note_lines
          WHERE company_id = $1 AND delivery_note_id = $2 AND sales_order_line_id IS NOT NULL
          GROUP BY sales_order_line_id`,
        [companyId, linkedDeliveryNoteId]
      );
      const onDnBySol = new Map<number, bigint>();
      for (const r of existingDnlRes.rows) {
        onDnBySol.set(Number(r.sales_order_line_id), parseDecimal6(r.qty));
      }
      for (const b of linesToDeliver) {
        const solId = Number(b.sol.id);
        const alreadyOnDn6 = onDnBySol.get(solId) ?? 0n;
        const missingOnDn6 = b.remainingToDeliver6 > alreadyOnDn6 ? b.remainingToDeliver6 - alreadyOnDn6 : 0n;
        if (missingOnDn6 > 0n) {
          await tx.query(
            `INSERT INTO delivery_note_lines (
               company_id, delivery_note_id, description, quantity_dispatched, sales_order_line_id, work_order_id
             ) VALUES ($1, $2, $3, $4::NUMERIC(19,6), $5, $6)`,
            [
              companyId,
              linkedDeliveryNoteId,
              b.sol.description,
              formatDecimal6(missingOnDn6),
              solId,
              woBySol.get(solId)?.id ?? null,
            ]
          );
        }
      }
    } else if (linesToDeliver.length > 0) {
      linkedDeliveryNumber = await generateNextDocNumber(
        tx,
        companyId,
        'delivery_notes',
        'delivery_number',
        'DN'
      );
      const dnIns = await tx.query<{ id: number }>(
        `INSERT INTO delivery_notes (
           company_id, delivery_number, customer_id, branch_id, sales_order_id, delivery_address,
           invoice_id, dispatch_date, delivered_at, driver_name, vehicle_reg, recipient_name,
           status, notes, delivery_cost, delivered_by
         ) VALUES ($1, $2, $3, $4, $5, $6, NULL, $7::DATE, NULL, $8, $9, NULL, 'prepared', $10, 0, NULL)
         RETURNING id`,
        [
          companyId,
          linkedDeliveryNumber,
          Number(so.customer_id),
          so.branch_id !== null && so.branch_id !== undefined ? Number(so.branch_id) : null,
          salesOrderId,
          so.customer_address || null,
          todayIsoDate(),
          input.driverName?.trim() || null,
          input.vehicleReg?.trim() || null,
          input.notes?.trim() || `Fulfilment completed for ${so.sales_order_number}`,
        ]
      );
      linkedDeliveryNoteId = Number(dnIns.rows[0].id);
      linkedDeliveryStatus = 'prepared';

      await tx.query(
        `INSERT INTO delivery_status_history (
           company_id, delivery_note_id, from_status, to_status, event_type,
           actor_user_id, actor_username, reason, metadata
         ) VALUES ($1, $2, NULL, 'prepared', 'created', $3, $4, 'Generated during Sales Order fulfilment completion', $5::jsonb)`,
        [
          companyId,
          linkedDeliveryNoteId,
          actor.userId ?? null,
          actor.username ?? null,
          JSON.stringify({ salesOrderId, salesOrderNumber: so.sales_order_number }),
        ]
      );

      for (const b of linesToDeliver) {
        const solId = Number(b.sol.id);
        await tx.query(
          `INSERT INTO delivery_note_lines (
             company_id, delivery_note_id, description, quantity_dispatched, sales_order_line_id, work_order_id
           ) VALUES ($1, $2, $3, $4::NUMERIC(19,6), $5, $6)`,
          [
            companyId,
            linkedDeliveryNoteId,
            b.sol.description,
            formatDecimal6(b.remainingToDeliver6),
            solId,
            woBySol.get(solId)?.id ?? null,
          ]
        );
      }
    }

    for (const b of linesToDeliver) {
      const solId = Number(b.sol.id);
      // Consume remaining stock reservations without double-deducting on_hand for portions already invoiced.
      if (b.sol.fulfillment_type === 'stock' && b.sol.item_id != null) {
        const invoicedBeyondDelivered6 = b.invoiced6 > b.delivered6 ? b.invoiced6 - b.delivered6 : 0n;
        const alreadyInvoicedPortion6 =
          invoicedBeyondDelivered6 > b.remainingToDeliver6 ? b.remainingToDeliver6 : invoicedBeyondDelivered6;
        const uninvoicedPortion6 = b.remainingToDeliver6 - alreadyInvoicedPortion6;

        let remToConsume6 = b.remainingToDeliver6;
        const resRows = await tx.query<any>(
          `SELECT *
             FROM stock_reservations
            WHERE company_id = $1 AND sales_order_line_id = $2 AND status IN ('active', 'partially_consumed')
            ORDER BY id ASC
            FOR UPDATE`,
          [companyId, solId]
        );
        for (const r of resRows.rows) {
          if (remToConsume6 <= 0n) break;
          const reserved6 = parseDecimal6(r.quantity_reserved);
          const released6 = parseDecimal6(r.quantity_released);
          const consumed6 = parseDecimal6(r.quantity_consumed);
          const avail6 = reserved6 - released6 - consumed6;
          if (avail6 <= 0n) continue;
          const take6 = remToConsume6 >= avail6 ? avail6 : remToConsume6;

          await tx.query(
            `UPDATE inventory_items
                SET reserved_qty = GREATEST(0, COALESCE(reserved_qty, 0) - $3::NUMERIC(19,6))
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(r.item_id), formatDecimal6(take6)]
          );
          if (r.variant_id != null) {
            await tx.query(
              `UPDATE item_variants
                  SET reserved_qty = GREATEST(0, COALESCE(reserved_qty, 0) - $4::NUMERIC(19,6))
                WHERE company_id = $1 AND item_id = $2 AND id = $3`,
              [companyId, Number(r.item_id), Number(r.variant_id), formatDecimal6(take6)]
            );
          }

          const nextConsumed6 = consumed6 + take6;
          const nextResStatus = nextConsumed6 + released6 >= reserved6 ? 'consumed' : 'partially_consumed';
          await tx.query(
            `UPDATE stock_reservations
                SET quantity_consumed = $3::NUMERIC(19,6), status = $4, consumed_at = NOW(), updated_at = NOW()
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(r.id), formatDecimal6(nextConsumed6), nextResStatus]
          );
          remToConsume6 -= take6;
        }

        if (uninvoicedPortion6 > 0n) {
          const itemRes = await tx.query<{ on_hand: string }>(
            `SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
            [companyId, Number(b.sol.item_id)]
          );
          if (itemRes.rows.length > 0) {
            const curOnHand6 = parseDecimal6(itemRes.rows[0].on_hand);
            if (curOnHand6 < uninvoicedPortion6) {
              throw new AccountingError(
                409,
                `Insufficient stock on "${b.sol.description}" to complete delivery.`,
                'INSUFFICIENT_STOCK'
              );
            }
            await tx.query(
              `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
              [companyId, Number(b.sol.item_id), formatDecimal6(curOnHand6 - uninvoicedPortion6)]
            );
          }
          if (b.sol.variant_id != null) {
            const varRes = await tx.query<{ on_hand: string }>(
              `SELECT on_hand::text FROM item_variants WHERE company_id = $1 AND item_id = $2 AND id = $3 FOR UPDATE`,
              [companyId, Number(b.sol.item_id), Number(b.sol.variant_id)]
            );
            if (varRes.rows.length > 0) {
              const vOnHand6 = parseDecimal6(varRes.rows[0].on_hand);
              if (vOnHand6 < uninvoicedPortion6) {
                throw new AccountingError(409, 'Delivery would make variant stock negative', 'NEGATIVE_STOCK');
              }
              await tx.query(
                `UPDATE item_variants SET on_hand = $4::NUMERIC(19,6) WHERE company_id = $1 AND item_id = $2 AND id = $3`,
                [companyId, Number(b.sol.item_id), Number(b.sol.variant_id), formatDecimal6(vOnHand6 - uninvoicedPortion6)]
              );
            }
          }
        }
      }

      await tx.query(
        `UPDATE sales_order_lines
            SET qty_delivered = $3::NUMERIC(19,6),
                qty_reserved = 0,
                qty_in_production = 0,
                status = 'delivered',
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, solId, formatDecimal6(b.activeQty6)]
      );

      const wo = woBySol.get(solId);
      if (wo) {
        await tx.query(
          `UPDATE work_orders
              SET quantity_completed = quantity_ordered,
                  quantity_delivered = quantity_ordered,
                  status = 'delivered',
                  updated_at = NOW()
            WHERE company_id = $1 AND id = $2 AND status <> 'cancelled'`,
          [companyId, wo.id]
        );
        if (wo.printingJobId != null) {
          await tx.query(
            `UPDATE printing_jobs
                SET status = 'completed',
                    produced_good_qty = ordered_qty,
                    qc_approved_qty = GREATEST(COALESCE(qc_approved_qty, 0), ordered_qty),
                    delivered_qty = GREATEST(delivered_qty, ordered_qty)
              WHERE company_id = $1 AND id = $2`,
            [companyId, wo.printingJobId]
          );
        }
      }
    }

    if (linkedDeliveryNoteId != null) {
      const prevDnStatus = linkedDeliveryStatus || 'prepared';
      await tx.query(
        `UPDATE delivery_notes
            SET status = 'delivered',
                delivered_at = COALESCE(delivered_at, NOW()),
                delivered_by = COALESCE(delivered_by, $3),
                recipient_name = COALESCE($4, recipient_name)
          WHERE company_id = $1 AND id = $2 AND status <> 'cancelled'`,
        [companyId, linkedDeliveryNoteId, actor.userId ?? null, input.recipientName?.trim() || so.customer_name || null]
      );
      if (prevDnStatus !== 'delivered') {
        await tx.query(
          `INSERT INTO delivery_status_history (
             company_id, delivery_note_id, from_status, to_status, event_type,
             actor_user_id, actor_username, reason, metadata
           ) VALUES ($1, $2, $3, 'delivered', 'pod_confirmed', $4, $5, 'Fulfilment completed directly on Sales Order', $6::jsonb)`,
          [
            companyId,
            linkedDeliveryNoteId,
            prevDnStatus,
            actor.userId ?? null,
            actor.username ?? null,
            JSON.stringify({ salesOrderId, salesOrderNumber: so.sales_order_number }),
          ]
        );
      }
      linkedDeliveryStatus = 'delivered';
      await writeAuditLog(tx, {
        companyId,
        actorUserId: actor.userId,
        actorUsername: actor.username,
        action: 'DELIVERY_FULFILLMENT_APPLIED',
        tableName: 'delivery_notes',
        recordId: linkedDeliveryNoteId,
        newValues: { salesOrderIds: [salesOrderId], deliveryNumber: linkedDeliveryNumber },
      });
    }
  } else {
    // Even if all lines already show qty_delivered, ensure order lines/work orders/order status are closed cleanly.
    for (const b of activeLines) {
      const solId = Number(b.sol.id);
      await tx.query(
        `UPDATE sales_order_lines
            SET qty_reserved = 0,
                qty_in_production = 0,
                status = 'delivered',
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, solId]
      );
      const wo = woBySol.get(solId);
      if (wo) {
        await tx.query(
          `UPDATE work_orders
              SET quantity_completed = quantity_ordered,
                  quantity_delivered = quantity_ordered,
                  status = 'delivered',
                  updated_at = NOW()
            WHERE company_id = $1 AND id = $2 AND status <> 'cancelled'`,
          [companyId, wo.id]
        );
      }
    }
    if (latestExistingDn) {
      linkedDeliveryNoteId = Number(latestExistingDn.id);
      linkedDeliveryNumber = String(latestExistingDn.delivery_number);
      linkedDeliveryStatus = String(latestExistingDn.status);
    }
  }

  await tx.query(
    `UPDATE sales_orders SET status = 'fulfilled', updated_at = NOW()
      WHERE company_id = $1 AND id = $2 AND status NOT IN ('cancelled', 'closed')`,
    [companyId, salesOrderId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SALES_ORDER_FULFILMENT_COMPLETED',
    tableName: 'sales_orders',
    recordId: salesOrderId,
    newValues: {
      salesOrderNumber: so.sales_order_number,
      deliveryNoteId: linkedDeliveryNoteId,
      deliveryNumber: linkedDeliveryNumber,
      completedLineCount: activeLines.length,
    },
  });

  const response = {
    salesOrder: {
      id: salesOrderId,
      salesOrderNumber: so.sales_order_number,
      status: 'fulfilled',
    },
    deliveryNote: linkedDeliveryNoteId
      ? {
          id: linkedDeliveryNoteId,
          deliveryNumber: linkedDeliveryNumber,
          status: linkedDeliveryStatus ?? 'delivered',
        }
      : null,
  };

  await saveRouteIdempotency(
    tx,
    companyId,
    routeKey,
    input.idempotencyKey,
    idem.payloadHash,
    200,
    response,
    actor.userId ?? 0
  );

  return response;
}