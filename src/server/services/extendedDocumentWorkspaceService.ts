import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import {
  fetchApprovals,
  fetchAttachments,
  fetchAuditEntries,
  fetchJournalSummary,
  toPositiveId,
} from './documentWorkspaceService.ts';

/* ============================================================================
 * 1. SUPPLIER BILL DETAILS WORKSPACE (with 3-Way Match & Settlement Trace)
 * ========================================================================== */

export async function getBillWorkspace(
  tx: Transaction,
  companyId: number,
  billId: number,
  opts: { canWrite?: boolean; canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(billId, 'bill id');
  const hdrRes = await tx.query<any>(
    `SELECT b.id, b.bill_number, b.vendor_id, b.purchase_order_id,
            b.bill_date::text AS bill_date, b.due_date::text AS due_date,
            b.terms_label, b.status, b.total::text AS total,
            b.amount_paid::text AS amount_paid, b.balance_due::text AS balance_due,
            b.currency_code, b.exchange_rate::text AS exchange_rate,
            b.awaiting_receipt, b.match_status, b.payment_hold,
            b.journal_txn_id, b.memo,
            b.created_at::text AS created_at, b.updated_at::text AS updated_at,
            v.company_name, v.name AS contact_name, v.email AS vendor_email,
            v.phone AS vendor_phone, v.address AS vendor_address,
            v.ein_or_ssn AS vendor_tax_id,
            po.po_number, po.po_date::text AS po_date, po.total::text AS po_total, po.status AS po_status,
            (SELECT COALESCE(SUM(b2.balance_due), 0)::text
               FROM bills b2
              WHERE b2.company_id = b.company_id AND b2.vendor_id = b.vendor_id AND b2.status <> 'voided') AS vendor_open_balance,
            (SELECT al.actor_username
               FROM audit_log al
              WHERE al.company_id = b.company_id AND al.table_name = 'bills' AND al.record_id = b.id
              ORDER BY al.occurred_at ASC, al.id ASC LIMIT 1) AS created_by_username
       FROM bills b
       JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
       LEFT JOIN purchase_orders po ON po.company_id = b.company_id AND po.id = b.purchase_order_id
      WHERE b.company_id = $1 AND b.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Supplier bill not found in active company', 'BILL_NOT_FOUND');
  }
  const b = hdrRes.rows[0];

  const [linesRes, grRes, pmtRes, vcRes, journal, attachments, approvals, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT bl.id, bl.line_order, bl.account_id, bl.item_id, bl.po_line_id,
              bl.description, bl.quantity::text AS quantity,
              bl.unit_cost::text AS unit_cost, bl.amount::text AS amount,
              bl.use_tax_rate::text AS use_tax_rate,
              a.code AS account_code, a.name AS account_name,
              ii.sku AS item_sku, ii.name AS item_name,
              pol.quantity::text AS po_qty, pol.received_qty::text AS po_received_qty,
              pol.rate::text AS po_rate, pol.amount::text AS po_amount
         FROM bill_lines bl
         LEFT JOIN accounts a ON a.company_id = bl.company_id AND a.id = bl.account_id
         LEFT JOIN inventory_items ii ON ii.company_id = bl.company_id AND ii.id = bl.item_id
         LEFT JOIN purchase_order_lines pol ON pol.company_id = bl.company_id AND pol.id = bl.po_line_id
        WHERE bl.company_id = $1 AND bl.bill_id = $2
        ORDER BY bl.line_order ASC, bl.id ASC`,
      [companyId, id]
    ),
    b.purchase_order_id
      ? tx.query<any>(
          `SELECT id, receipt_number, receipt_date::text AS receipt_date, status, notes
             FROM goods_receipts
            WHERE company_id = $1 AND (purchase_order_id = $2 OR bill_id = $3)
            ORDER BY receipt_date DESC, id DESC`,
          [companyId, Number(b.purchase_order_id), id]
        )
      : tx.query<any>(
          `SELECT id, receipt_number, receipt_date::text AS receipt_date, status, notes
             FROM goods_receipts
            WHERE company_id = $1 AND bill_id = $2
            ORDER BY receipt_date DESC, id DESC`,
          [companyId, id]
        ),
    tx.query<any>(
      `SELECT bp.id, bp.payment_number, bp.payment_date::text AS payment_date,
              COALESCE(NULLIF(bp.payment_method, ''), CASE WHEN bp.check_number IS NOT NULL AND bp.check_number <> '' THEN 'Check ' || bp.check_number ELSE 'Bank Transfer' END) AS payment_method,
              bp.is_voided, bpa.amount::text AS allocated_amount,
              a.code AS bank_code, a.name AS bank_name
         FROM bill_payment_allocations bpa
         JOIN bill_payments bp ON bp.company_id = bpa.company_id AND bp.id = bpa.bill_payment_id
         LEFT JOIN accounts a ON a.company_id = bp.company_id AND a.id = bp.bank_account_id
        WHERE bpa.company_id = $1 AND bpa.bill_id = $2
        ORDER BY bp.payment_date DESC, bp.id DESC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT vc.id, vc.credit_number, vc.credit_date::text AS credit_date, vc.status,
              vca.amount::text AS applied_amount, vca.applied_date::text AS applied_date
         FROM vendor_credit_applications vca
         JOIN vendor_credits vc ON vc.company_id = vca.company_id AND vc.id = vca.vendor_credit_id
        WHERE vca.company_id = $1 AND vca.bill_id = $2
        ORDER BY vca.applied_date DESC, vca.id DESC`,
      [companyId, id]
    ),
    fetchJournalSummary(tx, companyId, b.journal_txn_id ? Number(b.journal_txn_id) : null),
    fetchAttachments(tx, companyId, ['bill'], id),
    fetchApprovals(tx, companyId, ['bill'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['bills'], id) : Promise.resolve([]),
  ]);

  let subtotal4 = 0n;
  const discrepancies: Array<{ type: string; severity: 'warning' | 'danger'; description: string; message: string }> = [];
  const lines = linesRes.rows.map((l: any) => {
    const qty4 = parseDecimal4(l.quantity);
    const rate4 = parseDecimal4(l.unit_cost);
    const amt4 = parseDecimal4(l.amount);
    subtotal4 += amt4;

    let lineMatch: 'matched' | 'unlinked' | 'discrepancy' = 'unlinked';
    if (l.po_line_id) {
      const poQty4 = parseDecimal4(l.po_qty);
      const poRec4 = parseDecimal4(l.po_received_qty);
      const poRate4 = parseDecimal4(l.po_rate);
      lineMatch = 'matched';
      if (poRec4 === 0n && qty4 > 0n) {
        lineMatch = 'discrepancy';
        discrepancies.push({
          type: 'missing_goods_receipt',
          severity: 'warning',
          description: l.description,
          message: `Billed ${formatDecimal4(qty4)} with 0 received against PO line.`,
        });
      } else if (qty4 > poRec4) {
        lineMatch = 'discrepancy';
        discrepancies.push({
          type: 'quantity_mismatch',
          severity: 'danger',
          description: l.description,
          message: `Billed qty (${formatDecimal4(qty4)}) exceeds received qty (${formatDecimal4(poRec4)}).`,
        });
      } else if (qty4 > poQty4) {
        lineMatch = 'discrepancy';
        discrepancies.push({
          type: 'excess_billing',
          severity: 'danger',
          description: l.description,
          message: `Billed qty (${formatDecimal4(qty4)}) exceeds PO ordered qty (${formatDecimal4(poQty4)}).`,
        });
      }
      if (rate4 !== poRate4) {
        lineMatch = 'discrepancy';
        discrepancies.push({
          type: 'price_mismatch',
          severity: 'warning',
          description: l.description,
          message: `Bill unit cost (${formatDecimal4(rate4)}) differs from PO rate (${formatDecimal4(poRate4)}).`,
        });
      }
    }

    return {
      id: Number(l.id),
      lineOrder: Number(l.line_order),
      accountLabel: l.account_code ? `${l.account_code} · ${l.account_name}` : null,
      itemId: l.item_id ? Number(l.item_id) : null,
      itemSku: l.item_sku || null,
      description: l.description,
      quantity: formatDecimal4(qty4),
      unitCost: formatDecimal4(rate4),
      amount: formatDecimal4(amt4),
      useTaxRate: formatDecimal4(parseDecimal4(l.use_tax_rate)),
      poLineId: l.po_line_id ? Number(l.po_line_id) : null,
      poQty: l.po_qty != null ? formatDecimal4(parseDecimal4(l.po_qty)) : null,
      poReceivedQty: l.po_received_qty != null ? formatDecimal4(parseDecimal4(l.po_received_qty)) : null,
      poRate: l.po_rate != null ? formatDecimal4(parseDecimal4(l.po_rate)) : null,
      matchStatus: lineMatch,
    };
  });

  const total4 = parseDecimal4(b.total);
  const paid4 = parseDecimal4(b.amount_paid);
  const balance4 = parseDecimal4(b.balance_due);
  let creditsApplied4 = 0n;
  const vendorCredits = vcRes.rows.map((vc: any) => {
    const a4 = parseDecimal4(vc.applied_amount);
    creditsApplied4 += a4;
    return {
      id: Number(vc.id),
      creditNumber: vc.credit_number,
      creditDate: vc.credit_date,
      appliedDate: vc.applied_date,
      status: vc.status,
      appliedAmount: formatDecimal4(a4),
    };
  });
  let paymentsApplied4 = 0n;
  const payments = pmtRes.rows.map((p: any) => {
    const a4 = parseDecimal4(p.allocated_amount);
    if (!p.is_voided) paymentsApplied4 += a4;
    return {
      id: Number(p.id),
      paymentNumber: p.payment_number,
      paymentDate: p.payment_date,
      paymentMethod: p.payment_method,
      bankAccount: p.bank_code ? `${p.bank_code} · ${p.bank_name}` : p.bank_name || null,
      status: p.is_voided ? 'reversed' : 'posted',
      allocatedAmount: formatDecimal4(a4),
    };
  });

  return {
    bill: {
      id: Number(b.id),
      billNumber: b.bill_number,
      status: b.status,
      billDate: b.bill_date,
      dueDate: b.due_date,
      termsLabel: b.terms_label,
      currencyCode: b.currency_code || 'MWK',
      exchangeRate: b.exchange_rate,
      awaitingReceipt: Boolean(b.awaiting_receipt),
      matchStatus: b.match_status || 'unmatched',
      paymentHold: Boolean(b.payment_hold),
      memo: b.memo || null,
      purchaseOrderId: b.purchase_order_id ? Number(b.purchase_order_id) : null,
      poNumber: b.po_number || null,
      poDate: b.po_date || null,
      poStatus: b.po_status || null,
      createdBy: b.created_by_username || null,
      createdAt: b.created_at || null,
      updatedAt: b.updated_at || null,
      immutable: b.status === 'voided' || b.status === 'paid',
    },
    vendor: {
      id: Number(b.vendor_id),
      name: b.company_name || b.contact_name || 'Vendor',
      contactName: b.contact_name || null,
      email: b.vendor_email || null,
      phone: b.vendor_phone || null,
      address: b.vendor_address || null,
      taxId: b.vendor_tax_id || null,
      openBalance: formatDecimal4(parseDecimal4(b.vendor_open_balance)),
    },
    totals: {
      subtotal: formatDecimal4(subtotal4),
      total: formatDecimal4(total4),
      paymentsApplied: formatDecimal4(paymentsApplied4),
      creditsApplied: formatDecimal4(creditsApplied4),
      amountPaid: formatDecimal4(paid4),
      balanceDue: formatDecimal4(balance4),
    },
    lines,
    goodsReceipts: grRes.rows.map((g: any) => ({
      id: Number(g.id),
      receiptNumber: g.receipt_number,
      receiptDate: g.receipt_date,
      status: g.status,
      notes: g.notes || null,
    })),
    payments,
    vendorCredits,
    threeWayMatch: {
      status: discrepancies.length > 0 ? 'discrepancy' : b.match_status || 'unmatched',
      discrepancyCount: discrepancies.length,
      discrepancies,
    },
    journal,
    attachments,
    approvals,
    auditEntries,
    permissions: {
      canWrite: Boolean(opts.canWrite),
      canPay: Boolean(opts.canWrite) && !['voided', 'paid'].includes(b.status) && !b.payment_hold && balance4 > 0n,
      canVoid: Boolean(opts.canWrite) && b.status !== 'voided' && paid4 === 0n,
      canToggleHold: Boolean(opts.canWrite) && !['voided', 'paid'].includes(b.status),
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 2. GOODS RECEIVED NOTE (GRN) DETAILS WORKSPACE
 * ========================================================================== */

export async function getGoodsReceiptWorkspace(
  tx: Transaction,
  companyId: number,
  grId: number,
  opts: { canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(grId, 'goods receipt id');
  const hdrRes = await tx.query<any>(
    `SELECT gr.id, gr.receipt_number, gr.purchase_order_id, gr.bill_id, gr.vendor_id,
            gr.receipt_date::text AS receipt_date, gr.status, gr.journal_txn_id,
            gr.notes, gr.created_at::text AS created_at,
            u.username AS received_by_username,
            v.company_name, v.name AS contact_name, v.email AS vendor_email, v.phone AS vendor_phone,
            po.po_number, po.po_date::text AS po_date, po.status AS po_status, po.total::text AS po_total,
            b.bill_number, b.status AS bill_status, b.total::text AS bill_total
       FROM goods_receipts gr
       JOIN vendors v ON v.company_id = gr.company_id AND v.id = gr.vendor_id
       JOIN purchase_orders po ON po.company_id = gr.company_id AND po.id = gr.purchase_order_id
       LEFT JOIN bills b ON b.company_id = gr.company_id AND b.id = gr.bill_id
       LEFT JOIN users u ON u.id = gr.received_by
      WHERE gr.company_id = $1 AND gr.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Goods receipt note not found in active company', 'GRN_NOT_FOUND');
  }
  const gr = hdrRes.rows[0];

  const [linesRes, journal, attachments, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT grl.id, grl.po_line_id, grl.item_id, grl.description,
              grl.quantity_received::text AS quantity_received,
              grl.unit_cost::text AS unit_cost,
              pol.quantity::text AS po_ordered_qty,
              pol.received_qty::text AS po_total_received_qty,
              ii.sku AS item_sku, ii.name AS item_name, ii.purchase_unit, ii.usage_unit,
              ii.location AS item_location, ii.on_hand::text AS current_stock
         FROM goods_receipt_lines grl
         LEFT JOIN purchase_order_lines pol ON pol.company_id = grl.company_id AND pol.id = grl.po_line_id
         LEFT JOIN inventory_items ii ON ii.company_id = grl.company_id AND ii.id = grl.item_id
        WHERE grl.company_id = $1 AND grl.goods_receipt_id = $2
        ORDER BY grl.id ASC`,
      [companyId, id]
    ),
    fetchJournalSummary(tx, companyId, gr.journal_txn_id ? Number(gr.journal_txn_id) : null),
    fetchAttachments(tx, companyId, ['goods_receipt', 'grn'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['goods_receipts'], id) : Promise.resolve([]),
  ]);

  let totalReceivedQty4 = 0n;
  let totalValue4 = 0n;
  let totalOrderedQty4 = 0n;
  const lines = linesRes.rows.map((l: any) => {
    const rec4 = parseDecimal4(l.quantity_received);
    const cost4 = parseDecimal4(l.unit_cost);
    const val4 = (rec4 * cost4) / 10000n;
    const ord4 = l.po_ordered_qty != null ? parseDecimal4(l.po_ordered_qty) : rec4;
    const cum4 = l.po_total_received_qty != null ? parseDecimal4(l.po_total_received_qty) : rec4;
    const rem4 = ord4 > cum4 ? ord4 - cum4 : 0n;
    totalReceivedQty4 += rec4;
    totalValue4 += val4;
    totalOrderedQty4 += ord4;
    return {
      id: Number(l.id),
      poLineId: Number(l.po_line_id),
      itemId: l.item_id ? Number(l.item_id) : null,
      itemSku: l.item_sku || null,
      description: l.description,
      unit: l.purchase_unit || l.usage_unit || 'Unit',
      location: l.item_location || 'Main Store',
      quantityOrdered: formatDecimal4(ord4),
      quantityReceivedThisNote: formatDecimal4(rec4),
      quantityTotalReceived: formatDecimal4(cum4),
      quantityRemaining: formatDecimal4(rem4),
      unitCost: formatDecimal4(cost4),
      lineValue: formatDecimal4(val4),
      currentStock: l.current_stock != null ? formatDecimal4(parseDecimal4(l.current_stock)) : null,
    };
  });

  return {
    goodsReceipt: {
      id: Number(gr.id),
      receiptNumber: gr.receipt_number,
      status: gr.status,
      receiptDate: gr.receipt_date,
      receivedBy: gr.received_by_username || null,
      notes: gr.notes || null,
      createdAt: gr.created_at || null,
      immutable: true,
      purchaseOrderId: Number(gr.purchase_order_id),
      poNumber: gr.po_number,
      poDate: gr.po_date,
      poStatus: gr.po_status,
      billId: gr.bill_id ? Number(gr.bill_id) : null,
      billNumber: gr.bill_number || null,
      billStatus: gr.bill_status || null,
      billTotal: gr.bill_total != null ? formatDecimal4(parseDecimal4(gr.bill_total)) : null,
    },
    vendor: {
      id: Number(gr.vendor_id),
      name: gr.company_name || gr.contact_name || 'Vendor',
      contactName: gr.contact_name || null,
      email: gr.vendor_email || null,
      phone: gr.vendor_phone || null,
    },
    totals: {
      lineCount: lines.length,
      totalOrderedQty: formatDecimal4(totalOrderedQty4),
      totalReceivedQty: formatDecimal4(totalReceivedQty4),
      totalReceivedValue: formatDecimal4(totalValue4),
    },
    lines,
    journal,
    attachments,
    auditEntries,
    permissions: {
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 3. SUPPLIER PAYMENT VOUCHER DETAILS WORKSPACE (bill_payments)
 * ========================================================================== */

export async function getBillPaymentWorkspace(
  tx: Transaction,
  companyId: number,
  paymentId: number,
  opts: { canVoid?: boolean; canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(paymentId, 'supplier payment id');
  const hdrRes = await tx.query<any>(
    `SELECT bp.id, bp.payment_number, bp.vendor_id, bp.payment_date::text AS payment_date,
            bp.amount::text AS amount, bp.bank_account_id, bp.payment_method, bp.reference_number, bp.check_number,
            bp.is_voided, bp.journal_txn_id, bp.memo, bp.currency_code,
            bp.created_at::text AS created_at,
            v.company_name, v.name AS contact_name, v.email AS vendor_email, v.phone AS vendor_phone,
            a.code AS bank_code, a.name AS bank_name,
            (SELECT al.actor_username
               FROM audit_log al
              WHERE al.company_id = bp.company_id AND al.table_name = 'bill_payments' AND al.record_id = bp.id
              ORDER BY al.occurred_at ASC, al.id ASC LIMIT 1) AS created_by_username
       FROM bill_payments bp
       JOIN vendors v ON v.company_id = bp.company_id AND v.id = bp.vendor_id
       LEFT JOIN accounts a ON a.company_id = bp.company_id AND a.id = bp.bank_account_id
      WHERE bp.company_id = $1 AND bp.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Supplier payment voucher not found in active company', 'BILL_PAYMENT_NOT_FOUND');
  }
  const bp = hdrRes.rows[0];
  const isVoided = Boolean(bp.is_voided);
  const amount4 = parseDecimal4(bp.amount);

  const [allocRes, journal, revRes, attachments, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT bpa.id, bpa.bill_id, bpa.amount::text AS allocated_amount,
              b.bill_number, b.bill_date::text AS bill_date, b.due_date::text AS due_date,
              b.status AS bill_status, b.total::text AS bill_total,
              b.balance_due::text AS bill_balance_due, b.purchase_order_id, po.po_number
         FROM bill_payment_allocations bpa
         JOIN bills b ON b.company_id = bpa.company_id AND b.id = bpa.bill_id
         LEFT JOIN purchase_orders po ON po.company_id = b.company_id AND po.id = b.purchase_order_id
        WHERE bpa.company_id = $1 AND bpa.bill_payment_id = $2
        ORDER BY b.bill_date ASC, bpa.id ASC`,
      [companyId, id]
    ),
    fetchJournalSummary(tx, companyId, bp.journal_txn_id ? Number(bp.journal_txn_id) : null),
    bp.journal_txn_id
      ? tx.query<any>(
          `SELECT id, entry_number, txn_date::text AS txn_date, description
             FROM journal_transactions
            WHERE company_id = $1 AND reverses_transaction_id = $2`,
          [companyId, Number(bp.journal_txn_id)]
        )
      : Promise.resolve({ rows: [] }),
    fetchAttachments(tx, companyId, ['bill_payment'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['bill_payments'], id) : Promise.resolve([]),
  ]);

  let allocated4 = 0n;
  const allocations = allocRes.rows.map((a: any) => {
    const amt4 = parseDecimal4(a.allocated_amount);
    allocated4 += amt4;
    return {
      id: Number(a.id),
      billId: Number(a.bill_id),
      billNumber: a.bill_number,
      billDate: a.bill_date,
      dueDate: a.due_date,
      billStatus: a.bill_status,
      billTotal: formatDecimal4(parseDecimal4(a.bill_total)),
      billBalanceDue: formatDecimal4(parseDecimal4(a.bill_balance_due)),
      poNumber: a.po_number || null,
      allocatedAmount: formatDecimal4(amt4),
    };
  });
  const unallocated4 = amount4 > allocated4 ? amount4 - allocated4 : 0n;

  return {
    payment: {
      id: Number(bp.id),
      paymentNumber: bp.payment_number,
      direction: 'outgoing',
      status: isVoided ? 'reversed' : 'posted',
      isVoided,
      immutable: true,
      paymentDate: bp.payment_date,
      amount: formatDecimal4(amount4),
      currencyCode: bp.currency_code || 'MWK',
      paymentMethod: bp.payment_method || (bp.check_number ? `Check ${bp.check_number}` : 'Bank Transfer'),
      referenceNumber: bp.reference_number || bp.check_number || null,
      checkNumber: bp.check_number || null,
      bankAccount: bp.bank_code ? `${bp.bank_code} · ${bp.bank_name}` : bp.bank_name || null,
      memo: bp.memo || null,
      preparedBy: bp.created_by_username || null,
      createdAt: bp.created_at || null,
    },
    vendor: {
      id: Number(bp.vendor_id),
      name: bp.company_name || bp.contact_name || 'Vendor',
      contactName: bp.contact_name || null,
      email: bp.vendor_email || null,
      phone: bp.vendor_phone || null,
    },
    totals: {
      amountPaid: formatDecimal4(amount4),
      allocatedTotal: formatDecimal4(allocated4),
      unallocatedAmount: formatDecimal4(unallocated4),
      reversedAmount: formatDecimal4(isVoided ? amount4 : 0n),
    },
    allocations,
    journal,
    reversals: revRes.rows.map((r: any) => ({
      id: Number(r.id),
      entryNumber: r.entry_number,
      txnDate: r.txn_date,
      description: r.description,
    })),
    attachments,
    auditEntries,
    permissions: {
      canVoid: Boolean(opts.canVoid) && !isVoided,
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 4. PURCHASE REQUISITION DETAILS WORKSPACE
 * ========================================================================== */

export async function getPurchaseRequisitionWorkspace(
  tx: Transaction,
  companyId: number,
  reqId: number,
  opts: { canWrite?: boolean; canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(reqId, 'purchase requisition id');
  const hdrRes = await tx.query<any>(
    `SELECT pr.id, pr.requisition_number, pr.req_date::text AS req_date,
            pr.needed_by_date::text AS needed_by_date, pr.demand_source,
            pr.source_job_id, pr.status, pr.notes,
            pr.approved_at::text AS approved_at,
            pr.created_at::text AS created_at, pr.updated_at::text AS updated_at,
            ru.username AS requested_by_username,
            au.username AS approved_by_username,
            pj.job_number AS source_job_number
       FROM purchase_requisitions pr
       LEFT JOIN users ru ON ru.id = pr.requested_by
       LEFT JOIN users au ON au.id = pr.approved_by
       LEFT JOIN printing_jobs pj ON pj.company_id = pr.company_id AND pj.id = pr.source_job_id
      WHERE pr.company_id = $1 AND pr.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Purchase requisition not found in active company', 'REQ_NOT_FOUND');
  }
  const pr = hdrRes.rows[0];

  const [linesRes, posRes, approvals, attachments, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT prl.id, prl.line_order, prl.item_id, prl.preferred_vendor_id,
              prl.description, prl.quantity::text AS quantity,
              prl.estimated_unit_cost::text AS estimated_unit_cost,
              ii.sku AS item_sku, ii.name AS item_name, ii.purchase_unit, ii.usage_unit,
              ii.on_hand::text AS current_stock, ii.reorder_point::text AS reorder_point,
              v.company_name AS vendor_company, v.name AS vendor_contact
         FROM purchase_requisition_lines prl
         LEFT JOIN inventory_items ii ON ii.company_id = prl.company_id AND ii.id = prl.item_id
         LEFT JOIN vendors v ON v.company_id = prl.company_id AND v.id = prl.preferred_vendor_id
        WHERE prl.company_id = $1 AND prl.requisition_id = $2
        ORDER BY prl.line_order ASC, prl.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT po.id, po.po_number, po.po_date::text AS po_date, po.status, po.total::text AS total,
              v.company_name, v.name AS contact_name
         FROM purchase_orders po
         JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
        WHERE po.company_id = $1 AND po.requisition_id = $2
        ORDER BY po.id DESC`,
      [companyId, id]
    ),
    fetchApprovals(tx, companyId, ['purchase_requisition', 'requisition'], id),
    fetchAttachments(tx, companyId, ['purchase_requisition', 'requisition'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['purchase_requisitions'], id) : Promise.resolve([]),
  ]);

  let totalQty4 = 0n;
  let totalEstimated4 = 0n;
  const lines = linesRes.rows.map((l: any) => {
    const q4 = parseDecimal4(l.quantity);
    const c4 = parseDecimal4(l.estimated_unit_cost);
    const ext4 = (q4 * c4) / 10000n;
    totalQty4 += q4;
    totalEstimated4 += ext4;
    return {
      id: Number(l.id),
      lineOrder: Number(l.line_order),
      itemId: l.item_id ? Number(l.item_id) : null,
      itemSku: l.item_sku || null,
      description: l.description,
      unit: l.purchase_unit || l.usage_unit || 'Unit',
      quantity: formatDecimal4(q4),
      estimatedUnitCost: formatDecimal4(c4),
      estimatedTotal: formatDecimal4(ext4),
      preferredVendorId: l.preferred_vendor_id ? Number(l.preferred_vendor_id) : null,
      preferredVendorName: l.vendor_company || l.vendor_contact || null,
      currentStock: l.current_stock != null ? formatDecimal4(parseDecimal4(l.current_stock)) : null,
      reorderPoint: l.reorder_point != null ? formatDecimal4(parseDecimal4(l.reorder_point)) : null,
    };
  });

  return {
    requisition: {
      id: Number(pr.id),
      requisitionNumber: pr.requisition_number,
      status: pr.status,
      reqDate: pr.req_date,
      neededByDate: pr.needed_by_date || null,
      demandSource: pr.demand_source,
      sourceJobId: pr.source_job_id ? Number(pr.source_job_id) : null,
      sourceJobNumber: pr.source_job_number || null,
      requestedBy: pr.requested_by_username || null,
      approvedBy: pr.approved_by_username || null,
      approvedAt: pr.approved_at || null,
      notes: pr.notes || null,
      createdAt: pr.created_at || null,
      updatedAt: pr.updated_at || null,
    },
    totals: {
      lineCount: lines.length,
      totalQuantity: formatDecimal4(totalQty4),
      estimatedTotal: formatDecimal4(totalEstimated4),
    },
    lines,
    purchaseOrders: posRes.rows.map((po: any) => ({
      id: Number(po.id),
      poNumber: po.po_number,
      poDate: po.po_date,
      status: po.status,
      total: formatDecimal4(parseDecimal4(po.total)),
      vendorName: po.company_name || po.contact_name || 'Vendor',
    })),
    approvals,
    attachments,
    auditEntries,
    permissions: {
      canApprove: Boolean(opts.canWrite) && ['draft', 'submitted'].includes(pr.status),
      canConvertToPo: Boolean(opts.canWrite) && pr.status === 'approved',
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 5. CUSTOMER CREDIT NOTE (MEMO) DETAILS WORKSPACE
 * ========================================================================== */

export async function getCreditMemoWorkspace(
  tx: Transaction,
  companyId: number,
  creditMemoId: number,
  opts: { canWrite?: boolean; canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(creditMemoId, 'credit memo id');
  const hdrRes = await tx.query<any>(
    `SELECT cm.id, cm.credit_number, cm.customer_id, cm.credit_date::text AS credit_date,
            cm.status, cm.subtotal::text AS subtotal, cm.tax_rate::text AS tax_rate,
            cm.tax_amount::text AS tax_amount, cm.total::text AS total,
            cm.remaining_credit::text AS remaining_credit,
            cm.currency_code, cm.exchange_rate::text AS exchange_rate,
            cm.journal_txn_id, cm.memo, cm.created_at::text AS created_at,
            c.company_name, c.name AS contact_name, c.email AS customer_email, c.phone AS customer_phone,
            c.parent_customer_id, pc.company_name AS parent_company_name, pc.name AS parent_contact_name,
            (SELECT al.actor_username
               FROM audit_log al
              WHERE al.company_id = cm.company_id AND al.table_name = 'credit_memos' AND al.record_id = cm.id
              ORDER BY al.occurred_at ASC, al.id ASC LIMIT 1) AS created_by_username
       FROM credit_memos cm
       JOIN customers c ON c.company_id = cm.company_id AND c.id = cm.customer_id
       LEFT JOIN customers pc ON pc.company_id = c.company_id AND pc.id = c.parent_customer_id
      WHERE cm.company_id = $1 AND cm.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Credit note not found in active company', 'CREDIT_MEMO_NOT_FOUND');
  }
  const cm = hdrRes.rows[0];
  const total4 = parseDecimal4(cm.total);
  const remaining4 = parseDecimal4(cm.remaining_credit);
  const applied4 = total4 > remaining4 ? total4 - remaining4 : 0n;

  const [linesRes, appRes, journal, attachments, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT cml.id, cml.item_id, cml.description, cml.quantity::text AS quantity,
              cml.rate::text AS rate, cml.amount::text AS amount,
              ii.sku AS item_sku
         FROM credit_memo_lines cml
         LEFT JOIN inventory_items ii ON ii.company_id = cml.company_id AND ii.id = cml.item_id
        WHERE cml.company_id = $1 AND cml.credit_memo_id = $2
        ORDER BY cml.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT ca.id, ca.invoice_id, ca.amount::text AS amount, ca.applied_date::text AS applied_date,
              COALESCE(ca.status, 'applied') AS status,
              ca.reversed_at::text AS reversed_at,
              ca.reversal_reason,
              i.invoice_number, i.invoice_date::text AS invoice_date, i.status AS invoice_status,
              i.total::text AS invoice_total, i.balance_due::text AS invoice_balance_due
         FROM credit_applications ca
         JOIN invoices i ON i.company_id = ca.company_id AND i.id = ca.invoice_id
        WHERE ca.company_id = $1 AND ca.credit_memo_id = $2
        ORDER BY ca.applied_date DESC, ca.id DESC`,
      [companyId, id]
    ),
    fetchJournalSummary(tx, companyId, cm.journal_txn_id ? Number(cm.journal_txn_id) : null),
    fetchAttachments(tx, companyId, ['credit_memo', 'credit_note'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['credit_memos'], id) : Promise.resolve([]),
  ]);

  return {
    creditNote: {
      id: Number(cm.id),
      creditNumber: cm.credit_number,
      status: cm.status,
      creditDate: cm.credit_date,
      currencyCode: cm.currency_code || 'MWK',
      exchangeRate: cm.exchange_rate || '1.000000',
      taxRate: cm.tax_rate,
      memo: cm.memo || null,
      createdBy: cm.created_by_username || null,
      createdAt: cm.created_at || null,
      immutable: true,
    },
    customer: {
      id: Number(cm.customer_id),
      name: cm.company_name || cm.contact_name || 'Customer',
      contactName: cm.contact_name || null,
      email: cm.customer_email || null,
      phone: cm.customer_phone || null,
      parentCustomerId: cm.parent_customer_id ? Number(cm.parent_customer_id) : null,
      parentCustomerName: cm.parent_company_name || cm.parent_contact_name || null,
    },
    totals: {
      subtotal: formatDecimal4(parseDecimal4(cm.subtotal)),
      taxAmount: formatDecimal4(parseDecimal4(cm.tax_amount)),
      total: formatDecimal4(total4),
      appliedTotal: formatDecimal4(applied4),
      remainingCredit: formatDecimal4(remaining4),
    },
    lines: linesRes.rows.map((l: any) => ({
      id: Number(l.id),
      itemId: l.item_id ? Number(l.item_id) : null,
      itemSku: l.item_sku || null,
      description: l.description,
      quantity: formatDecimal4(parseDecimal4(l.quantity)),
      rate: formatDecimal4(parseDecimal4(l.rate)),
      amount: formatDecimal4(parseDecimal4(l.amount)),
    })),
    applications: appRes.rows.map((a: any) => ({
      id: Number(a.id),
      invoiceId: Number(a.invoice_id),
      invoiceNumber: a.invoice_number,
      invoiceDate: a.invoice_date,
      invoiceStatus: a.invoice_status,
      invoiceTotal: formatDecimal4(parseDecimal4(a.invoice_total)),
      invoiceBalanceDue: formatDecimal4(parseDecimal4(a.invoice_balance_due)),
      appliedDate: a.applied_date,
      amount: formatDecimal4(parseDecimal4(a.amount)),
      status: a.status || 'applied',
      reversedAt: a.reversed_at || null,
      reversalReason: a.reversal_reason || null,
    })),
    journal,
    attachments,
    auditEntries,
    permissions: {
      canApply: Boolean(opts.canWrite) && cm.status === 'open' && remaining4 > 0n,
      canVoid: Boolean(opts.canWrite) && cm.status !== 'voided' && applied4 === 0n,
      canReverseApplication:
        Boolean(opts.canWrite) &&
        cm.status !== 'voided' &&
        appRes.rows.some((a: any) => (a.status || 'applied') === 'applied'),
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 6. SUPPLIER CREDIT NOTE (VENDOR CREDIT) DETAILS WORKSPACE
 * ========================================================================== */

export async function getVendorCreditWorkspace(
  tx: Transaction,
  companyId: number,
  vendorCreditId: number,
  opts: { canWrite?: boolean; canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(vendorCreditId, 'vendor credit id');
  const hdrRes = await tx.query<any>(
    `SELECT vc.id, vc.credit_number, vc.vendor_id, vc.original_bill_id,
            vc.credit_date::text AS credit_date, vc.status,
            vc.total::text AS total, vc.remaining_credit::text AS remaining_credit,
            vc.journal_txn_id, vc.memo, vc.created_at::text AS created_at,
            v.company_name, v.name AS contact_name, v.email AS vendor_email, v.phone AS vendor_phone,
            ob.bill_number AS original_bill_number,
            (SELECT al.actor_username
               FROM audit_log al
              WHERE al.company_id = vc.company_id AND al.table_name = 'vendor_credits' AND al.record_id = vc.id
              ORDER BY al.occurred_at ASC, al.id ASC LIMIT 1) AS created_by_username
       FROM vendor_credits vc
       JOIN vendors v ON v.company_id = vc.company_id AND v.id = vc.vendor_id
       LEFT JOIN bills ob ON ob.company_id = vc.company_id AND ob.id = vc.original_bill_id
      WHERE vc.company_id = $1 AND vc.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Vendor credit not found in active company', 'VENDOR_CREDIT_NOT_FOUND');
  }
  const vc = hdrRes.rows[0];
  const total4 = parseDecimal4(vc.total);
  const remaining4 = parseDecimal4(vc.remaining_credit);
  const applied4 = total4 > remaining4 ? total4 - remaining4 : 0n;

  const [linesRes, appRes, journal, attachments, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT vcl.id, vcl.account_id, vcl.item_id, vcl.description,
              vcl.quantity::text AS quantity, vcl.rate::text AS rate, vcl.amount::text AS amount,
              a.code AS account_code, a.name AS account_name,
              ii.sku AS item_sku
         FROM vendor_credit_lines vcl
         LEFT JOIN accounts a ON a.company_id = vcl.company_id AND a.id = vcl.account_id
         LEFT JOIN inventory_items ii ON ii.company_id = vcl.company_id AND ii.id = vcl.item_id
        WHERE vcl.company_id = $1 AND vcl.vendor_credit_id = $2
        ORDER BY vcl.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT vca.id, vca.bill_id, vca.amount::text AS amount, vca.applied_date::text AS applied_date,
              b.bill_number, b.bill_date::text AS bill_date, b.status AS bill_status,
              b.total::text AS bill_total, b.balance_due::text AS bill_balance_due
         FROM vendor_credit_applications vca
         JOIN bills b ON b.company_id = vca.company_id AND b.id = vca.bill_id
        WHERE vca.company_id = $1 AND vca.vendor_credit_id = $2
        ORDER BY vca.applied_date DESC, vca.id DESC`,
      [companyId, id]
    ),
    fetchJournalSummary(tx, companyId, vc.journal_txn_id ? Number(vc.journal_txn_id) : null),
    fetchAttachments(tx, companyId, ['vendor_credit'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['vendor_credits'], id) : Promise.resolve([]),
  ]);

  return {
    vendorCredit: {
      id: Number(vc.id),
      creditNumber: vc.credit_number,
      status: vc.status,
      creditDate: vc.credit_date,
      originalBillId: vc.original_bill_id ? Number(vc.original_bill_id) : null,
      originalBillNumber: vc.original_bill_number || null,
      memo: vc.memo || null,
      createdBy: vc.created_by_username || null,
      createdAt: vc.created_at || null,
      immutable: true,
    },
    vendor: {
      id: Number(vc.vendor_id),
      name: vc.company_name || vc.contact_name || 'Vendor',
      contactName: vc.contact_name || null,
      email: vc.vendor_email || null,
      phone: vc.vendor_phone || null,
    },
    totals: {
      total: formatDecimal4(total4),
      appliedTotal: formatDecimal4(applied4),
      remainingCredit: formatDecimal4(remaining4),
    },
    lines: linesRes.rows.map((l: any) => ({
      id: Number(l.id),
      accountLabel: l.account_code ? `${l.account_code} · ${l.account_name}` : null,
      itemId: l.item_id ? Number(l.item_id) : null,
      itemSku: l.item_sku || null,
      description: l.description,
      quantity: formatDecimal4(parseDecimal4(l.quantity)),
      rate: formatDecimal4(parseDecimal4(l.rate)),
      amount: formatDecimal4(parseDecimal4(l.amount)),
    })),
    applications: appRes.rows.map((a: any) => ({
      id: Number(a.id),
      billId: Number(a.bill_id),
      billNumber: a.bill_number,
      billDate: a.bill_date,
      billStatus: a.bill_status,
      billTotal: formatDecimal4(parseDecimal4(a.bill_total)),
      billBalanceDue: formatDecimal4(parseDecimal4(a.bill_balance_due)),
      appliedDate: a.applied_date,
      amount: formatDecimal4(parseDecimal4(a.amount)),
    })),
    journal,
    attachments,
    auditEntries,
    permissions: {
      canApply: Boolean(opts.canWrite) && vc.status === 'open' && remaining4 > 0n,
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 7. PRODUCTION WORK ORDER & JOB SHEET WORKSPACE (Internal Operational Record)
 * ========================================================================== */

export async function getWorkOrderWorkspace(
  tx: Transaction,
  companyId: number,
  workOrderId: number,
  opts: { includeCosts?: boolean; canWrite?: boolean; canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(workOrderId, 'work order id');
  const includeCosts = Boolean(opts.includeCosts);
  const hdrRes = await tx.query<any>(
    `SELECT wo.id, wo.work_order_number, wo.sales_order_id, wo.sales_order_line_id,
            wo.customer_id, wo.printing_job_id, wo.item_id,
            wo.bom_snapshot_json, wo.spec_json,
            wo.quantity_ordered::text AS quantity_ordered,
            wo.quantity_completed::text AS quantity_completed,
            wo.quantity_delivered::text AS quantity_delivered,
            wo.due_date::text AS due_date, wo.status, wo.notes,
            wo.created_at::text AS created_at, wo.updated_at::text AS updated_at,
            cu.username AS created_by_username,
            so.sales_order_number, so.order_date::text AS so_order_date, so.status AS so_status,
            sol.description AS line_description,
            c.company_name, c.name AS contact_name, c.phone AS customer_phone,
            ii.sku AS item_sku, ii.name AS item_name, ii.usage_unit,
            pj.job_number AS printing_job_number, pj.status AS printing_job_status
       FROM work_orders wo
       JOIN sales_orders so ON so.company_id = wo.company_id AND so.id = wo.sales_order_id
       JOIN sales_order_lines sol ON sol.company_id = wo.company_id AND sol.id = wo.sales_order_line_id
       JOIN customers c ON c.company_id = wo.company_id AND c.id = wo.customer_id
       LEFT JOIN inventory_items ii ON ii.company_id = wo.company_id AND ii.id = wo.item_id
       LEFT JOIN printing_jobs pj ON pj.company_id = wo.company_id AND pj.id = wo.printing_job_id
       LEFT JOIN users cu ON cu.id = wo.created_by
      WHERE wo.company_id = $1 AND wo.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Work order not found in active company', 'WORK_ORDER_NOT_FOUND');
  }
  const wo = hdrRes.rows[0];

  const [matRes, qcRes, dnRes, auditEntries] = await Promise.all([
    wo.printing_job_id
      ? tx.query<any>(
          `SELECT jmr.id, jmr.raw_material_item_id, jmr.material_role, jmr.usage_unit,
                  jmr.planned_usage_qty::text AS planned_qty,
                  jmr.planned_unit_cost::text AS planned_unit_cost,
                  jmr.planned_total_cost::text AS planned_total_cost,
                  jmr.reserved_usage_qty::text AS reserved_qty,
                  jmr.issued_usage_qty::text AS issued_qty,
                  jmr.actual_good_usage_qty::text AS actual_good_qty,
                  ii.sku AS item_sku, ii.name AS item_name, ii.on_hand::text AS current_stock
             FROM job_material_requirements jmr
             LEFT JOIN inventory_items ii ON ii.company_id = jmr.company_id AND ii.id = jmr.raw_material_item_id
            WHERE jmr.company_id = $1 AND jmr.printing_job_id = $2
            ORDER BY jmr.id ASC`,
          [companyId, Number(wo.printing_job_id)]
        )
      : Promise.resolve({ rows: [] }),
    wo.printing_job_id
      ? tx.query<any>(
          `SELECT qc.id, qc.inspected_at::text AS inspected_at, qc.sample_size, qc.defect_count,
                  qc.registration_ok, qc.print_density_ok, qc.binding_ok, qc.disposition, qc.notes,
                  u.username AS inspector_username
             FROM quality_control_inspections qc
             LEFT JOIN users u ON u.id = qc.inspector_user_id
            WHERE qc.company_id = $1 AND qc.printing_job_id = $2
            ORDER BY qc.inspected_at DESC, qc.id DESC`,
          [companyId, Number(wo.printing_job_id)]
        )
      : Promise.resolve({ rows: [] }),
    tx.query<any>(
      `SELECT DISTINCT dn.id, dn.delivery_number, dn.dispatch_date::text AS dispatch_date,
              dn.status, dn.recipient_name
         FROM delivery_notes dn
         JOIN delivery_note_lines dnl ON dnl.company_id = dn.company_id AND dnl.delivery_note_id = dn.id
        WHERE dn.company_id = $1
          AND (dnl.sales_order_line_id = $2 OR ($3::bigint IS NOT NULL AND dnl.printing_job_id = $3))
        ORDER BY dispatch_date DESC, dn.id DESC`,
      [companyId, Number(wo.sales_order_line_id), wo.printing_job_id ? Number(wo.printing_job_id) : null]
    ),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['work_orders'], id) : Promise.resolve([]),
  ]);

  const ord4 = parseDecimal4(wo.quantity_ordered);
  const comp4 = parseDecimal4(wo.quantity_completed);
  const del4 = parseDecimal4(wo.quantity_delivered);
  const remProd4 = ord4 > comp4 ? ord4 - comp4 : 0n;
  const remDel4 = ord4 > del4 ? ord4 - del4 : 0n;

  const rawBom = Array.isArray(wo.bom_snapshot_json)
    ? wo.bom_snapshot_json
    : Array.isArray(wo.bom_snapshot_json?.components)
      ? wo.bom_snapshot_json.components
      : [];

  return {
    workOrder: {
      id: Number(wo.id),
      workOrderNumber: wo.work_order_number,
      isInternalDocument: true,
      status: wo.status,
      dueDate: wo.due_date || null,
      productName: wo.item_name || wo.line_description,
      itemId: wo.item_id ? Number(wo.item_id) : null,
      itemSku: wo.item_sku || null,
      unit: wo.usage_unit || 'Unit',
      lineDescription: wo.line_description,
      notes: wo.notes || null,
      specs: wo.spec_json && typeof wo.spec_json === 'object' ? wo.spec_json : {},
      salesOrderId: Number(wo.sales_order_id),
      salesOrderNumber: wo.sales_order_number,
      salesOrderStatus: wo.so_status,
      salesOrderDate: wo.so_order_date,
      printingJobId: wo.printing_job_id ? Number(wo.printing_job_id) : null,
      printingJobNumber: wo.printing_job_number || null,
      printingJobStatus: wo.printing_job_status || null,
      createdBy: wo.created_by_username || null,
      createdAt: wo.created_at || null,
      updatedAt: wo.updated_at || null,
    },
    customer: {
      id: Number(wo.customer_id),
      name: wo.company_name || wo.contact_name || 'Customer',
      contactName: wo.contact_name || null,
      phone: wo.customer_phone || null,
    },
    quantities: {
      ordered: formatDecimal4(ord4),
      completed: formatDecimal4(comp4),
      delivered: formatDecimal4(del4),
      remainingToProduce: formatDecimal4(remProd4),
      remainingToDeliver: formatDecimal4(remDel4),
    },
    bomSnapshot: rawBom.map((c: any, i: number) => ({
      index: i + 1,
      itemId: c.raw_material_item_id ?? c.itemId ?? null,
      sku: c.sku ?? null,
      name: c.name ?? c.description ?? `Component #${i + 1}`,
      quantity: c.quantity != null ? formatDecimal4(parseDecimal4(c.quantity)) : '—',
      unit: c.usage_unit ?? c.unit ?? 'Unit',
      wastagePct: c.wastage_pct ?? c.wastagePct ?? null,
    })),
    materials: matRes.rows.map((m: any) => ({
      id: Number(m.id),
      itemId: Number(m.raw_material_item_id),
      itemSku: m.item_sku || null,
      itemName: m.item_name || `Material #${m.raw_material_item_id}`,
      role: m.material_role,
      unit: m.usage_unit || 'Unit',
      plannedQty: formatDecimal4(parseDecimal4(m.planned_qty)),
      reservedQty: formatDecimal4(parseDecimal4(m.reserved_qty)),
      issuedQty: formatDecimal4(parseDecimal4(m.issued_qty)),
      actualGoodQty: formatDecimal4(parseDecimal4(m.actual_good_qty)),
      currentStock: m.current_stock != null ? formatDecimal4(parseDecimal4(m.current_stock)) : null,
      plannedUnitCost: includeCosts ? formatDecimal4(parseDecimal4(m.planned_unit_cost)) : null,
      plannedTotalCost: includeCosts ? formatDecimal4(parseDecimal4(m.planned_total_cost)) : null,
    })),
    qcInspections: qcRes.rows.map((q: any) => ({
      id: Number(q.id),
      inspectedAt: q.inspected_at,
      inspector: q.inspector_username || 'Inspector',
      sampleSize: Number(q.sample_size),
      defectCount: Number(q.defect_count),
      registrationOk: Boolean(q.registration_ok),
      printDensityOk: Boolean(q.print_density_ok),
      bindingOk: Boolean(q.binding_ok),
      disposition: q.disposition,
      notes: q.notes || null,
    })),
    deliveryNotes: dnRes.rows.map((d: any) => ({
      id: Number(d.id),
      deliveryNumber: d.delivery_number,
      dispatchDate: d.dispatch_date,
      status: d.status,
      recipientName: d.recipient_name || null,
    })),
    auditEntries,
    permissions: {
      canWrite: Boolean(opts.canWrite),
      canReadCosts: includeCosts,
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 8. JOURNAL ENTRY DETAILS WORKSPACE (Strict Double-Entry Accounting Record)
 * ========================================================================== */

export async function getJournalEntryWorkspace(
  tx: Transaction,
  companyId: number,
  journalId: number,
  opts: { canWrite?: boolean; canReadAudit?: boolean } = {}
) {
  const id = toPositiveId(journalId, 'journal entry id');
  const hdrRes = await tx.query<any>(
    `SELECT jt.id, jt.entry_number, jt.txn_date::text AS txn_date, jt.reference,
            jt.description, jt.memo, jt.source_type, jt.source_id, jt.source_ref, jt.source_kind,
            jt.status, jt.is_posted, jt.is_adjusting,
            jt.reverses_transaction_id, jt.reversed_by_transaction_id,
            jt.posted_at::text AS posted_at, jt.created_at::text AS created_at,
            cu.username AS created_by_username,
            pu.username AS posted_by_username,
            orig.entry_number AS reverses_entry_number, orig.txn_date::text AS reverses_txn_date,
            rev.entry_number AS reversed_by_entry_number, rev.txn_date::text AS reversed_by_txn_date
       FROM journal_transactions jt
       LEFT JOIN users cu ON cu.id = jt.created_by
       LEFT JOIN users pu ON pu.id = jt.posted_by
       LEFT JOIN journal_transactions orig ON orig.company_id = jt.company_id AND orig.id = jt.reverses_transaction_id
       LEFT JOIN journal_transactions rev ON rev.company_id = jt.company_id AND rev.id = jt.reversed_by_transaction_id
      WHERE jt.company_id = $1 AND jt.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Journal entry not found in active company', 'JOURNAL_NOT_FOUND');
  }
  const jt = hdrRes.rows[0];

  const [linesRes, periodRes, attachments, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT jl.id, jl.account_id, a.code AS account_code, a.name AS account_name,
              a.account_type, jl.description, jl.debit::text AS debit, jl.credit::text AS credit
         FROM journal_lines jl
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND jl.transaction_id = $2
        ORDER BY jl.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT id, period_name, status, start_date::text AS start_date, end_date::text AS end_date
         FROM fiscal_periods
        WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date
        ORDER BY id DESC LIMIT 1`,
      [companyId, jt.txn_date]
    ),
    fetchAttachments(tx, companyId, ['journal', 'journal_entry', 'journal_transaction'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['journal_transactions'], id) : Promise.resolve([]),
  ]);

  let totalDebit4 = 0n;
  let totalCredit4 = 0n;
  const lines = linesRes.rows.map((l: any) => {
    const d4 = parseDecimal4(l.debit);
    const c4 = parseDecimal4(l.credit);
    totalDebit4 += d4;
    totalCredit4 += c4;
    return {
      id: Number(l.id),
      accountId: Number(l.account_id),
      accountCode: l.account_code,
      accountName: l.account_name,
      accountType: l.account_type,
      description: l.description || null,
      debit: formatDecimal4(d4),
      credit: formatDecimal4(c4),
    };
  });
  const diff4 = totalDebit4 >= totalCredit4 ? totalDebit4 - totalCredit4 : totalCredit4 - totalDebit4;
  const isPosted = Boolean(jt.is_posted);
  const isReversed = Boolean(jt.reversed_by_transaction_id);

  const period = periodRes.rows[0]
    ? {
        id: Number(periodRes.rows[0].id),
        name: periodRes.rows[0].period_name,
        status: periodRes.rows[0].status,
        startDate: periodRes.rows[0].start_date,
        endDate: periodRes.rows[0].end_date,
      }
    : null;

  return {
    journal: {
      id: Number(jt.id),
      entryNumber: jt.entry_number,
      txnDate: jt.txn_date,
      reference: jt.reference || null,
      description: jt.description || null,
      memo: jt.memo || null,
      sourceType: jt.source_type,
      sourceId: jt.source_id ? Number(jt.source_id) : null,
      sourceRef: jt.source_ref || null,
      sourceKind: jt.source_kind || null,
      status: isReversed ? 'reversed' : jt.status,
      isPosted,
      isAdjusting: Boolean(jt.is_adjusting),
      immutable: isPosted,
      createdBy: jt.created_by_username || null,
      postedBy: jt.posted_by_username || null,
      postedAt: jt.posted_at || null,
      createdAt: jt.created_at || null,
      reverses: jt.reverses_transaction_id
        ? {
            id: Number(jt.reverses_transaction_id),
            entryNumber: jt.reverses_entry_number,
            txnDate: jt.reverses_txn_date,
          }
        : null,
      reversedBy: jt.reversed_by_transaction_id
        ? {
            id: Number(jt.reversed_by_transaction_id),
            entryNumber: jt.reversed_by_entry_number,
            txnDate: jt.reversed_by_txn_date,
          }
        : null,
      totalDebit: formatDecimal4(totalDebit4),
      totalCredit: formatDecimal4(totalCredit4),
      difference: formatDecimal4(diff4),
      isBalanced: totalDebit4 === totalCredit4,
    },
    period,
    lines,
    attachments,
    auditEntries,
    permissions: {
      canReverse: Boolean(opts.canWrite) && isPosted && !isReversed && jt.source_type !== 'reversal',
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 9. DELIVERY NOTE (POD) DETAILS WORKSPACE — Dispatch & Proof-of-Delivery
 * ========================================================================== */

export async function getDeliveryNoteWorkspace(
  tx: Transaction,
  companyId: number,
  noteId: number,
  opts: {
    canWrite?: boolean;
    canAssign?: boolean;
    canCancelInTransit?: boolean;
    canOverrideGps?: boolean;
    canReadAudit?: boolean;
  } = {}
) {
  const id = toPositiveId(noteId, 'delivery note id');
  const hdrRes = await tx.query<any>(
    `SELECT dn.id, dn.delivery_number, dn.customer_id, dn.sales_order_id, dn.invoice_id,
            dn.delivery_address,
            dn.dispatch_date::text AS dispatch_date,
            dn.dispatched_at::text AS dispatched_at,
            dn.delivered_at::text AS delivered_at,
            dn.assigned_driver_id, dn.driver_name,
            dn.assigned_vehicle_id, dn.vehicle_reg,
            dn.recipient_name, dn.status,
            dn.notes, dn.delivery_cost::text AS delivery_cost,
            dn.cancelled_at::text AS cancelled_at,
            dn.cancellation_reason,
            dn.sync_status,
            dn.created_at::text AS created_at,
            c.company_name, c.name AS contact_name, c.email AS customer_email,
            c.phone AS customer_phone, COALESCE(NULLIF(dn.delivery_address, ''), NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address,
            inv.invoice_number, inv.invoice_date::text AS invoice_date,
            inv.status AS invoice_status, inv.total::text AS invoice_total,
            so.sales_order_number,
            u.username AS delivered_by_username,
            du.username AS dispatched_by_username,
            cu.username AS cancelled_by_username
       FROM delivery_notes dn
       LEFT JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
       LEFT JOIN invoices inv ON inv.company_id = dn.company_id AND inv.id = dn.invoice_id
       LEFT JOIN sales_orders so ON so.company_id = dn.company_id AND so.id = dn.sales_order_id
       LEFT JOIN users u ON u.id = dn.delivered_by
       LEFT JOIN users du ON du.id = dn.dispatched_by
       LEFT JOIN users cu ON cu.id = dn.cancelled_by
      WHERE dn.company_id = $1 AND dn.id = $2`,
    [companyId, id]
  );
  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Delivery note not found in active company', 'DELIVERY_NOTE_NOT_FOUND');
  }
  const dn = hdrRes.rows[0];

  const [linesRes, schedRes, proofRes, attemptsRes, historyRes, gpsRes, attachments, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT dnl.id, dnl.description, dnl.quantity_dispatched::text AS quantity_dispatched,
              dnl.printing_job_id, dnl.exam_paper_id, dnl.sales_order_line_id, dnl.work_order_id,
              pj.job_number AS printing_job_number,
              wo.work_order_number,
              so.id AS sales_order_id, so.sales_order_number
         FROM delivery_note_lines dnl
         LEFT JOIN printing_jobs pj ON pj.company_id = dnl.company_id AND pj.id = dnl.printing_job_id
         LEFT JOIN work_orders wo ON wo.company_id = dnl.company_id AND wo.id = dnl.work_order_id
         LEFT JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
         LEFT JOIN sales_orders so ON so.company_id = sol.company_id AND so.id = sol.sales_order_id
        WHERE dnl.company_id = $1 AND dnl.delivery_note_id = $2
        ORDER BY dnl.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT ds.id, ds.scheduled_date::text AS scheduled_date, ds.time_window, ds.status,
              d.name AS driver_name, v.registration AS vehicle_reg
         FROM delivery_schedules ds
         LEFT JOIN drivers d ON d.company_id = ds.company_id AND d.id = ds.assigned_driver_id
         LEFT JOIN vehicles v ON v.company_id = ds.company_id AND v.id = ds.assigned_vehicle_id
        WHERE ds.company_id = $1 AND ds.delivery_note_id = $2
        ORDER BY ds.scheduled_date DESC, ds.id DESC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_proofs WHERE company_id = $1 AND delivery_note_id = $2 LIMIT 1`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_attempts WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY attempt_number DESC, id DESC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_status_history WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY occurred_at ASC, id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_gps_logs WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY captured_at ASC, id ASC`,
      [companyId, id]
    ),
    fetchAttachments(tx, companyId, ['delivery_note', 'delivery'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['delivery_notes'], id) : Promise.resolve([]),
  ]);

  let totalQty4 = 0n;
  const lines = linesRes.rows.map((l: any) => {
    const q4 = parseDecimal4(l.quantity_dispatched);
    totalQty4 += q4;
    return {
      id: Number(l.id),
      description: l.description,
      quantityDispatched: formatDecimal4(q4),
      printingJobId: l.printing_job_id ? Number(l.printing_job_id) : null,
      printingJobNumber: l.printing_job_number || null,
      workOrderId: l.work_order_id ? Number(l.work_order_id) : null,
      workOrderNumber: l.work_order_number || null,
      salesOrderId: l.sales_order_id ? Number(l.sales_order_id) : null,
      salesOrderNumber: l.sales_order_number || null,
    };
  });

  const p = proofRes.rows[0] || null;
  const proof = p
    ? {
        id: Number(p.id),
        deliveryNoteId: Number(p.delivery_note_id),
        recipientName: p.recipient_name,
        signatureDataUrl: p.signature_data_url,
        photoDataUrl: p.photo_data_url || null,
        remarks: p.remarks || null,
        gpsLatitude: p.gps_latitude != null ? Number(p.gps_latitude) : null,
        gpsLongitude: p.gps_longitude != null ? Number(p.gps_longitude) : null,
        gpsAccuracyMeters: p.gps_accuracy_meters != null ? Number(p.gps_accuracy_meters) : null,
        gpsCapturedAt: p.gps_captured_at ? new Date(p.gps_captured_at).toISOString() : null,
        dispatchGpsLatitude: p.dispatch_gps_latitude != null ? Number(p.dispatch_gps_latitude) : null,
        dispatchGpsLongitude: p.dispatch_gps_longitude != null ? Number(p.dispatch_gps_longitude) : null,
        dispatchGpsAccuracyMeters: p.dispatch_gps_accuracy_meters != null ? Number(p.dispatch_gps_accuracy_meters) : null,
        deviceInfo: p.device_info || null,
        deliveredAt: new Date(p.delivered_at).toISOString(),
        driverId: p.driver_id != null ? Number(p.driver_id) : null,
        driverName: p.driver_name || null,
        vehicleReg: p.vehicle_reg || null,
        confirmedByUserId: p.confirmed_by_user_id != null ? Number(p.confirmed_by_user_id) : null,
        confirmedByUsername: p.confirmed_by_username || null,
        confirmationMode: p.confirmation_mode || 'standard',
        exceptionReason: p.exception_reason || null,
        clientOpId: p.client_op_id || null,
        serverVerifiedAt: new Date(p.server_verified_at).toISOString(),
      }
    : null;

  const canWrite = Boolean(opts.canWrite);
  const canAssign = Boolean(opts.canAssign ?? canWrite);
  const canCancelInTransit = Boolean(opts.canCancelInTransit ?? canWrite);

  return {
    deliveryNote: {
      id: Number(dn.id),
      deliveryNumber: dn.delivery_number,
      status: dn.status,
      dispatchDate: String(dn.dispatch_date).slice(0, 10),
      dispatchedAt: dn.dispatched_at ? new Date(dn.dispatched_at).toISOString() : null,
      dispatchedBy: dn.dispatched_by_username || null,
      deliveredAt: dn.delivered_at ? new Date(dn.delivered_at).toISOString() : null,
      assignedDriverId: dn.assigned_driver_id != null ? Number(dn.assigned_driver_id) : null,
      driverName: dn.driver_name || null,
      assignedVehicleId: dn.assigned_vehicle_id != null ? Number(dn.assigned_vehicle_id) : null,
      vehicleReg: dn.vehicle_reg || null,
      deliveryAddress: dn.delivery_address || dn.customer_address || null,
      recipientName: dn.recipient_name || null,
      notes: dn.notes || null,
      deliveryCost: formatDecimal4(parseDecimal4(dn.delivery_cost)),
      deliveredBy: dn.delivered_by_username || null,
      cancelledAt: dn.cancelled_at ? new Date(dn.cancelled_at).toISOString() : null,
      cancelledBy: dn.cancelled_by_username || null,
      cancellationReason: dn.cancellation_reason || null,
      syncStatus: dn.sync_status || 'synced',
      createdAt: dn.created_at || null,
      immutable: dn.status === 'delivered' || dn.status === 'cancelled',
      salesOrderId: dn.sales_order_id ? Number(dn.sales_order_id) : null,
      salesOrderNumber: dn.sales_order_number || null,
      invoiceId: dn.invoice_id ? Number(dn.invoice_id) : null,
      invoiceNumber: dn.invoice_number || null,
      invoiceDate: dn.invoice_date || null,
      invoiceStatus: dn.invoice_status || null,
      invoiceTotal: dn.invoice_total != null ? formatDecimal4(parseDecimal4(dn.invoice_total)) : null,
    },
    customer: {
      id: Number(dn.customer_id),
      name: dn.company_name || dn.contact_name || `Customer #${dn.customer_id}`,
      contactName: dn.contact_name || null,
      email: dn.customer_email || null,
      phone: dn.customer_phone || null,
      address: dn.customer_address || null,
    },
    totals: {
      lineCount: lines.length,
      totalQuantityDispatched: formatDecimal4(totalQty4),
      deliveryCost: formatDecimal4(parseDecimal4(dn.delivery_cost)),
    },
    lines,
    proof,
    attempts: attemptsRes.rows.map((a: any) => ({
      id: Number(a.id),
      attemptNumber: Number(a.attempt_number),
      attemptedAt: new Date(a.attempted_at).toISOString(),
      outcome: a.outcome,
      reason: a.reason,
      notes: a.notes || null,
      driverName: a.driver_name || null,
      gpsLatitude: a.gps_latitude != null ? Number(a.gps_latitude) : null,
      gpsLongitude: a.gps_longitude != null ? Number(a.gps_longitude) : null,
      gpsAccuracyMeters: a.gps_accuracy_meters != null ? Number(a.gps_accuracy_meters) : null,
      recordedByUsername: a.recorded_by_username || null,
    })),
    statusHistory: historyRes.rows.map((h: any) => ({
      id: Number(h.id),
      fromStatus: h.from_status || null,
      toStatus: h.to_status,
      eventType: h.event_type,
      actorUsername: h.actor_username || null,
      reason: h.reason || null,
      metadata: h.metadata || {},
      occurredAt: new Date(h.occurred_at).toISOString(),
    })),
    gpsLogs: gpsRes.rows.map((g: any) => ({
      id: Number(g.id),
      eventType: g.event_type,
      latitude: Number(g.latitude),
      longitude: Number(g.longitude),
      accuracyMeters: g.accuracy_meters != null ? Number(g.accuracy_meters) : null,
      capturedAt: new Date(g.captured_at).toISOString(),
      deviceInfo: g.device_info || null,
    })),
    schedules: schedRes.rows.map((s: any) => ({
      id: Number(s.id),
      scheduledDate: s.scheduled_date,
      timeWindow: s.time_window || null,
      status: s.status,
      driverName: s.driver_name || null,
      vehicleReg: s.vehicle_reg || null,
    })),
    attachments,
    auditEntries,
    permissions: {
      canAssign: canAssign && ['prepared', 'in_transit'].includes(dn.status),
      canDispatch: canWrite && dn.status === 'prepared',
      canDeliver: canWrite && dn.status === 'in_transit',
      canRecordAttempt: canWrite && dn.status === 'in_transit',
      canCancel: canWrite && (dn.status === 'prepared' || (dn.status === 'in_transit' && canCancelInTransit)),
      canOverrideGps: Boolean(opts.canOverrideGps),
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

