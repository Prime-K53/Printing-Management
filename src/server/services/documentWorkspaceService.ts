import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, getCompanyAccountingPrefs } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { resolveRawMaterialUsageUnitCost6 } from '../../shared/costingMath.ts';
import { divRoundBigInt, formatDecimal6, parseDecimal6 } from './commercialHelpers.ts';
import { selectEffectiveBomRows } from './costingService.ts';

export function toPositiveId(raw: unknown, label: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(400, `Invalid ${label}`, 'INVALID_ID');
  }
  return id;
}

export async function fetchAttachments(
  tx: Transaction,
  companyId: number,
  entityTypes: string[],
  entityId: number
) {
  const res = await tx.query<any>(
    `SELECT a.id, a.entity_type, a.entity_id, a.notes, a.created_at::text AS created_at,
            sf.id AS file_id, sf.original_name, sf.content_type, sf.size_bytes,
            u.username AS uploaded_by
       FROM attachments a
       JOIN stored_files sf ON sf.company_id = a.company_id AND sf.id = a.stored_file_id
       LEFT JOIN users u ON u.id = sf.created_by
      WHERE a.company_id = $1
        AND a.entity_type = ANY($2::text[])
        AND a.entity_id = $3
      ORDER BY a.created_at DESC, a.id DESC`,
    [companyId, entityTypes, entityId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    fileId: Number(r.file_id),
    entityType: r.entity_type,
    name: r.original_name,
    contentType: r.content_type,
    sizeBytes: Number(r.size_bytes || 0),
    notes: r.notes || null,
    uploadedBy: r.uploaded_by || null,
    createdAt: r.created_at || null,
  }));
}

export async function fetchApprovals(
  tx: Transaction,
  companyId: number,
  entityTypes: string[],
  entityId: number
) {
  const res = await tx.query<any>(
    `SELECT ar.id, ar.action_type, ar.status, ar.amount::text AS amount,
            ar.requested_at::text AS requested_at, ar.decided_at::text AS decided_at,
            ar.decision_note,
            req.username AS requested_by_username,
            dec.username AS decided_by_username
       FROM approval_requests ar
       LEFT JOIN users req ON req.id = ar.requested_by
       LEFT JOIN users dec ON dec.id = ar.decided_by
      WHERE ar.company_id = $1
        AND ar.entity_type = ANY($2::text[])
        AND ar.entity_id = $3
      ORDER BY ar.requested_at DESC, ar.id DESC`,
    [companyId, entityTypes, entityId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    actionType: r.action_type,
    status: r.status,
    amount: formatDecimal4(parseDecimal4(r.amount)),
    requestedBy: r.requested_by_username || null,
    requestedAt: r.requested_at || null,
    decidedBy: r.decided_by_username || null,
    decidedAt: r.decided_at || null,
    note: r.decision_note || null,
  }));
}

export async function fetchAuditEntries(
  tx: Transaction,
  companyId: number,
  tableNames: string[],
  recordId: number
) {
  const res = await tx.query<any>(
    `SELECT id, occurred_at::text AS occurred_at, actor_username, action,
            table_name, record_id::text AS record_id, source, new_values
       FROM audit_log
      WHERE company_id = $1
        AND table_name = ANY($2::text[])
        AND record_id = $3
      ORDER BY occurred_at DESC, id DESC
      LIMIT 100`,
    [companyId, tableNames, recordId]
  );
  return res.rows.map((l: any) => ({
    id: Number(l.id),
    occurredAt: l.occurred_at,
    actorUsername: l.actor_username || 'system',
    action: String(l.action || 'event').replace(/[._]/g, ' '),
    tableName: l.table_name,
    recordId: l.record_id,
    source: l.source || 'api',
    newValues: l.new_values || null,
  }));
}

export async function fetchJournalSummary(
  tx: Transaction,
  companyId: number,
  journalTxnId: number | null | undefined
) {
  if (!journalTxnId) return null;
  const hdrRes = await tx.query<any>(
    `SELECT id, entry_number, txn_date::text AS txn_date, description, reference,
            source_type, is_adjusting, created_at::text AS created_at
       FROM journal_transactions
      WHERE company_id = $1 AND id = $2`,
    [companyId, journalTxnId]
  );
  if (hdrRes.rows.length === 0) return null;
  const h = hdrRes.rows[0];
  const linesRes = await tx.query<any>(
    `SELECT jl.id, jl.account_id, jl.line_order, jl.description,
            jl.debit::text AS debit, jl.credit::text AS credit,
            a.code AS account_code, a.name AS account_name, a.account_type
       FROM journal_lines jl
       JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1 AND jl.transaction_id = $2
      ORDER BY jl.line_order ASC, jl.id ASC`,
    [companyId, journalTxnId]
  );
  let totalDebit4 = 0n;
  let totalCredit4 = 0n;
  const lines = linesRes.rows.map((l: any) => {
    const d = parseDecimal4(l.debit);
    const c = parseDecimal4(l.credit);
    totalDebit4 += d;
    totalCredit4 += c;
    return {
      id: Number(l.id),
      accountId: Number(l.account_id),
      accountCode: l.account_code,
      accountName: l.account_name,
      accountType: l.account_type,
      description: l.description || '',
      debit: formatDecimal4(d),
      credit: formatDecimal4(c),
    };
  });
  const diff4 = totalDebit4 >= totalCredit4 ? totalDebit4 - totalCredit4 : totalCredit4 - totalDebit4;
  return {
    id: Number(h.id),
    entryNumber: h.entry_number,
    txnDate: h.txn_date,
    description: h.description || '',
    reference: h.reference || null,
    sourceType: h.source_type,
    isAdjusting: Boolean(h.is_adjusting),
    totalDebit: formatDecimal4(totalDebit4),
    totalCredit: formatDecimal4(totalCredit4),
    difference: formatDecimal4(diff4),
    isBalanced: totalDebit4 === totalCredit4,
    lines,
  };
}

/* ============================================================================
 * 1. RECEIPT DETAILS WORKSPACE (Incoming Customer Payment Receipts)
 * ========================================================================== */

export interface ReceiptWorkspaceOptions {
  canVoid?: boolean;
  canAllocate?: boolean;
  canReadAudit?: boolean;
}

export async function getReceiptWorkspace(
  tx: Transaction,
  companyId: number,
  paymentId: number,
  opts: ReceiptWorkspaceOptions = {}
) {
  const id = toPositiveId(paymentId, 'payment receipt id');

  const res = await tx.query<any>(
    `SELECT p.id, p.payment_number, p.customer_id, p.branch_id, p.target_branch_id,
            p.cross_branch_confirmed, p.allocation_confirmed_by_user_id, p.allocation_confirmed_at::text,
            cb.branch_name AS payer_branch_name, cb.branch_code AS payer_branch_code,
            tcb.branch_name AS target_branch_name, tcb.branch_code AS target_branch_code,
            acu.username AS allocation_confirmed_by_username,
            p.payment_date::text AS payment_date,
            p.amount::text AS amount, p.payment_method, p.reference_number,
            p.deposit_to_account_id, p.is_voided, p.journal_txn_id, p.memo,
            p.currency_code,
            p.discount_override, p.discount_override_note,
            p.deposited_bank_txn_id,
            p.created_at::text AS created_at,
            c.company_name, c.name AS contact_name, c.email AS customer_email,
            c.phone AS customer_phone, c.billing_address, c.terms_label,
            c.parent_customer_id, c.customer_type,
            pc.company_name AS parent_company_name, pc.name AS parent_contact_name,
            da.code AS deposit_account_code, da.name AS deposit_account_name, da.account_type AS deposit_account_type,
            (SELECT al.actor_username
               FROM audit_log al
              WHERE al.company_id = p.company_id
                AND al.table_name = 'payments'
                AND al.record_id = p.id
              ORDER BY al.occurred_at ASC, al.id ASC
              LIMIT 1) AS created_by_username
       FROM payments p
       JOIN customers c ON c.company_id = p.company_id AND c.id = p.customer_id
       LEFT JOIN customers pc ON pc.company_id = c.company_id AND pc.id = c.parent_customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = p.company_id AND cb.id = p.branch_id
       LEFT JOIN customer_branches tcb ON tcb.company_id = p.company_id AND tcb.id = p.target_branch_id
       LEFT JOIN users acu ON acu.id = p.allocation_confirmed_by_user_id
       LEFT JOIN accounts da ON da.company_id = p.company_id AND da.id = p.deposit_to_account_id
      WHERE p.company_id = $1 AND p.id = $2`,
    [companyId, id]
  );

  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Payment receipt not found in active company', 'RECEIPT_NOT_FOUND');
  }
  const p = res.rows[0];
  const isVoided = Boolean(p.is_voided);
  const amount4 = parseDecimal4(p.amount);

  const allocRes = await tx.query<any>(
    `SELECT pa.id, pa.invoice_id, pa.amount::text AS allocated_amount, pa.from_remainder,
            pa.payer_branch_id, pcb.branch_name AS payer_branch_name, pcb.branch_code AS payer_branch_code,
            COALESCE(pa.target_branch_id, i.branch_id) AS target_branch_id,
            tcb.branch_name AS target_branch_name, tcb.branch_code AS target_branch_code,
            pa.confirmed_by_user_id, cu.username AS confirmed_by_username, pa.confirmed_at::text,
            i.invoice_number, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date,
            i.status AS invoice_status, i.total::text AS invoice_total,
            i.amount_paid::text AS invoice_amount_paid, i.balance_due::text AS invoice_balance_due,
            (SELECT COUNT(*)::int
               FROM payment_allocations pa2
               JOIN payments p2 ON p2.company_id = pa2.company_id AND p2.id = pa2.payment_id
              WHERE pa2.company_id = pa.company_id
                AND pa2.invoice_id = pa.invoice_id
                AND pa2.payment_id <> pa.payment_id
                AND p2.is_voided = FALSE) AS other_payments_count
       FROM payment_allocations pa
       JOIN invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
       LEFT JOIN customer_branches pcb ON pcb.company_id = pa.company_id AND pcb.id = pa.payer_branch_id
       LEFT JOIN customer_branches tcb ON tcb.company_id = pa.company_id AND tcb.id = COALESCE(pa.target_branch_id, i.branch_id)
       LEFT JOIN users cu ON cu.id = pa.confirmed_by_user_id
      WHERE pa.company_id = $1 AND pa.payment_id = $2
      ORDER BY i.invoice_date ASC, pa.id ASC`,
    [companyId, id]
  );

  let allocatedTotal4 = 0n;
  let linkedInvoicesTotal4 = 0n;
  const allocations = allocRes.rows.map((a: any) => {
    const allocAmt4 = parseDecimal4(a.allocated_amount);
    const invTotal4 = parseDecimal4(a.invoice_total);
    const invPaid4 = parseDecimal4(a.invoice_amount_paid);
    const invBal4 = parseDecimal4(a.invoice_balance_due);
    allocatedTotal4 += allocAmt4;
    linkedInvoicesTotal4 += invTotal4;
    return {
      id: Number(a.id),
      invoiceId: Number(a.invoice_id),
      invoiceNumber: a.invoice_number,
      invoiceDate: a.invoice_date,
      dueDate: a.due_date,
      invoiceStatus: a.invoice_status,
      invoiceTotal: formatDecimal4(invTotal4),
      invoiceAmountPaid: formatDecimal4(invPaid4),
      invoiceBalanceDue: formatDecimal4(invBal4),
      allocatedAmount: formatDecimal4(allocAmt4),
      fromRemainder: Boolean(a.from_remainder),
      isPartialAllocation: invBal4 > 0n,
      otherPaymentsCount: Number(a.other_payments_count || 0),
      payerBranchId: a.payer_branch_id !== null ? Number(a.payer_branch_id) : null,
      payerBranchName: a.payer_branch_name || null,
      payerBranchCode: a.payer_branch_code || null,
      targetBranchId: a.target_branch_id !== null ? Number(a.target_branch_id) : null,
      targetBranchName: a.target_branch_name || null,
      targetBranchCode: a.target_branch_code || null,
      confirmedByUsername: a.confirmed_by_username || null,
      confirmedAt: a.confirmed_at || null,
    };
  });

  const unallocated4 = isVoided ? 0n : amount4 > allocatedTotal4 ? amount4 - allocatedTotal4 : 0n;
  const reversed4 = isVoided ? amount4 : 0n;

  const [journal, attachments, approvals, auditEntries, reversalRes] = await Promise.all([
    fetchJournalSummary(tx, companyId, p.journal_txn_id ? Number(p.journal_txn_id) : null),
    fetchAttachments(tx, companyId, ['payment', 'payment_receipt'], id),
    fetchApprovals(tx, companyId, ['payment', 'customer_payment'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['payments'], id) : Promise.resolve([]),
    isVoided
      ? tx.query<any>(
          `SELECT id, entry_number, txn_date::text AS txn_date, description
             FROM journal_transactions
            WHERE company_id = $1
              AND source_type = 'reversal'
              AND (reference ILIKE $2 OR description ILIKE $2)
            ORDER BY id DESC LIMIT 3`,
          [companyId, `%${p.payment_number}%`]
        )
      : Promise.resolve({ rows: [] }),
  ]);

  const customerName = p.company_name || p.contact_name || 'Customer';
  const parentName = p.parent_company_name || p.parent_contact_name || null;

  return {
    receipt: {
      id: Number(p.id),
      receiptNumber: p.payment_number,
      receiptType: 'customer_payment_receipt',
      direction: 'incoming',
      status: isVoided ? 'reversed' : 'posted',
      isVoided,
      immutable: true,
      paymentDate: p.payment_date,
      amount: formatDecimal4(amount4),
      currencyCode: p.currency_code || 'MWK',
      paymentMethod: p.payment_method,
      referenceNumber: p.reference_number || null,
      memo: p.memo || null,
      depositAccount: p.deposit_account_code
        ? `${p.deposit_account_code} · ${p.deposit_account_name}`
        : p.deposit_account_name || null,
      depositAccountType: p.deposit_account_type || null,
      depositedBankTxnId: p.deposited_bank_txn_id ? Number(p.deposited_bank_txn_id) : null,
      discountOverride: Boolean(p.discount_override),
      discountOverrideNote: p.discount_override_note || null,
      payerBranchId: p.branch_id !== null ? Number(p.branch_id) : null,
      payerBranchName: p.payer_branch_name || null,
      payerBranchCode: p.payer_branch_code || null,
      targetBranchId: p.target_branch_id !== null ? Number(p.target_branch_id) : null,
      targetBranchName: p.target_branch_name || null,
      targetBranchCode: p.target_branch_code || null,
      crossBranchConfirmed: Boolean(p.cross_branch_confirmed),
      allocationConfirmedByUsername: p.allocation_confirmed_by_username || null,
      allocationConfirmedAt: p.allocation_confirmed_at || null,
      receivedBy: p.created_by_username || null,
      createdAt: p.created_at || null,
    },
    customer: {
      id: Number(p.customer_id),
      name: customerName,
      contactName: p.contact_name || null,
      email: p.customer_email || null,
      phone: p.customer_phone || null,
      billingAddress: p.billing_address || null,
      termsLabel: p.terms_label || null,
      customerType: p.customer_type || null,
      parentCustomerId: p.parent_customer_id ? Number(p.parent_customer_id) : null,
      parentCustomerName: parentName,
    },
    totals: {
      amountReceived: formatDecimal4(amount4),
      allocatedTotal: formatDecimal4(allocatedTotal4),
      unallocatedAmount: formatDecimal4(unallocated4),
      customerCreditCreated: formatDecimal4(unallocated4),
      reversedAmount: formatDecimal4(reversed4),
      linkedInvoicesTotal: formatDecimal4(linkedInvoicesTotal4),
    },
    allocations,
    journal,
    reversals: reversalRes.rows.map((r: any) => ({
      id: Number(r.id),
      entryNumber: r.entry_number,
      txnDate: r.txn_date,
      description: r.description,
    })),
    attachments,
    approvals,
    auditEntries,
    permissions: {
      canVoid: Boolean(opts.canVoid) && !isVoided,
      canAllocate: Boolean(opts.canAllocate) && !isVoided && unallocated4 > 0n,
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 2. SALES ORDER DETAILS WORKSPACE
 * ========================================================================== */

export interface SalesOrderWorkspaceOptions {
  includeCosts?: boolean;
  canWrite?: boolean;
  canInvoice?: boolean;
  canDeliver?: boolean;
  canReadAudit?: boolean;
  canReadCustomerCredit?: boolean;
}

export async function getSalesOrderWorkspace(
  tx: Transaction,
  companyId: number,
  salesOrderId: number,
  opts: SalesOrderWorkspaceOptions = {}
) {
  const id = toPositiveId(salesOrderId, 'sales order id');
  const includeCosts = Boolean(opts.includeCosts);

  const hdrRes = await tx.query<any>(
    `SELECT so.id, so.sales_order_number, so.customer_id, so.estimate_id,
            so.order_date::text AS order_date, so.due_date::text AS due_date,
            so.status, so.currency_code, so.exchange_rate::text AS exchange_rate,
            COALESCE(so.gross_subtotal, so.subtotal)::text AS gross_subtotal,
            so.discount_type, so.discount_value::text AS discount_value,
            COALESCE(so.discount_amount, 0)::text AS discount_amount,
            COALESCE(so.other_charges, 0)::text AS other_charges,
            so.subtotal::text AS subtotal, so.tax_rate::text AS tax_rate,
            so.tax_amount::text AS tax_amount, so.total::text AS total,
            so.notes, so.cancel_reason,
            so.confirmed_at::text AS confirmed_at, so.cancelled_at::text AS cancelled_at,
            so.created_at::text AS created_at, so.updated_at::text AS updated_at,
            cu.username AS created_by_username,
            confu.username AS confirmed_by_username,
            cancu.username AS cancelled_by_username,
            c.company_name, c.name AS contact_name, c.email AS customer_email,
            c.phone AS customer_phone, c.billing_address, c.shipping_address,
            c.terms_label, c.credit_limit::text AS credit_limit, c.balance::text AS customer_balance,
            c.parent_customer_id, c.customer_type,
            pc.company_name AS parent_company_name, pc.name AS parent_contact_name,
            e.estimate_number AS legacy_estimate_number, e.estimate_date::text AS legacy_estimate_date,
            q_src.id AS source_quote_id,
            COALESCE(q_src.quote_number, e.estimate_number) AS estimate_number,
            COALESCE(q_src.quote_date, e.estimate_date::text) AS estimate_date
       FROM sales_orders so
       JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
       LEFT JOIN customers pc ON pc.company_id = c.company_id AND pc.id = c.parent_customer_id
       LEFT JOIN estimates e ON e.company_id = so.company_id AND e.id = so.estimate_id
       LEFT JOIN LATERAL (
         SELECT q.id, q.quote_number, q.created_at::date::text AS quote_date
           FROM quotes q
          WHERE q.company_id = so.company_id
            AND (
              q.sales_order_id = so.id
              OR (so.estimate_id IS NOT NULL AND e.id IS NULL AND q.id = so.estimate_id AND q.customer_id = so.customer_id)
            )
          ORDER BY CASE WHEN q.sales_order_id = so.id THEN 0 ELSE 1 END, q.id DESC
          LIMIT 1
       ) q_src ON TRUE
       LEFT JOIN users cu ON cu.id = so.created_by
       LEFT JOIN users confu ON confu.id = so.confirmed_by
       LEFT JOIN users cancu ON cancu.id = so.cancelled_by
      WHERE so.company_id = $1 AND so.id = $2`,
    [companyId, id]
  );

  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Sales order not found in active company', 'SALES_ORDER_NOT_FOUND');
  }
  const so = hdrRes.rows[0];

  const [linesRes, woRes, resvRes, dnRes, invRes, attachments, approvals, auditEntries] = await Promise.all([
    tx.query<any>(
      `SELECT sol.id, sol.line_order, sol.item_id, sol.variant_id, sol.description,
              sol.quantity::text AS quantity, sol.unit_cost::text AS unit_cost,
              sol.rate::text AS rate, sol.amount::text AS amount, sol.taxable,
              sol.fulfillment_type, sol.bom_snapshot_json,
              sol.qty_reserved::text AS qty_reserved,
              sol.qty_in_production::text AS qty_in_production,
              sol.qty_delivered::text AS qty_delivered,
              sol.qty_invoiced::text AS qty_invoiced,
              sol.qty_cancelled::text AS qty_cancelled,
              sol.pre_delivery_invoice_allowed, sol.status,
              ii.sku AS item_sku, ii.name AS item_name, ii.item_type, ii.usage_unit,
              ii.on_hand::text AS item_on_hand, COALESCE(ii.reserved_qty, 0)::text AS item_reserved_qty,
              ps.spec_code AS paper_spec_code, ps.name AS paper_spec_name,
              ps.size_code AS paper_size_code, ps.gsm AS paper_gsm, ps.finish AS paper_finish
         FROM sales_order_lines sol
         LEFT JOIN inventory_items ii ON ii.company_id = sol.company_id AND ii.id = sol.item_id
         LEFT JOIN paper_specifications ps ON ps.company_id = ii.company_id AND ps.id = ii.paper_spec_id
        WHERE sol.company_id = $1 AND sol.sales_order_id = $2
        ORDER BY sol.line_order ASC, sol.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT wo.id, wo.work_order_number, wo.sales_order_line_id, wo.status,
              wo.due_date::text AS due_date,
              wo.quantity_ordered::text AS quantity_ordered,
              wo.quantity_completed::text AS quantity_completed,
              wo.quantity_delivered::text AS quantity_delivered,
              wo.bom_snapshot_json, wo.spec_json, wo.notes,
              pj.id AS printing_job_id, pj.job_number AS printing_job_number, pj.status AS printing_job_status
         FROM work_orders wo
         LEFT JOIN printing_jobs pj ON pj.company_id = wo.company_id AND pj.id = wo.printing_job_id
        WHERE wo.company_id = $1 AND wo.sales_order_id = $2
        ORDER BY wo.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT sr.id, sr.sales_order_line_id, sr.item_id, sr.status,
              sr.quantity_reserved::text AS quantity_reserved,
              sr.quantity_released::text AS quantity_released,
              sr.quantity_consumed::text AS quantity_fulfilled,
              ii.location, sr.created_at::text AS created_at,
              ii.sku AS item_sku, ii.name AS item_name
         FROM stock_reservations sr
         LEFT JOIN inventory_items ii ON ii.company_id = sr.company_id AND ii.id = sr.item_id
        WHERE sr.company_id = $1 AND sr.sales_order_id = $2
        ORDER BY sr.id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT DISTINCT dn.id, dn.delivery_number, dn.dispatch_date::text AS dispatch_date,
              dn.delivered_at::text AS delivered_at, dn.status, dn.driver_name, dn.recipient_name,
              COALESCE((
                SELECT SUM(dnl2.quantity_dispatched)
                  FROM delivery_note_lines dnl2
                  JOIN sales_order_lines sol2 ON sol2.company_id = dnl2.company_id AND sol2.id = dnl2.sales_order_line_id
                 WHERE dnl2.company_id = dn.company_id AND dnl2.delivery_note_id = dn.id AND sol2.sales_order_id = $2
              ), 0)::text AS qty_delivered_for_order
         FROM delivery_notes dn
         JOIN delivery_note_lines dnl ON dnl.company_id = dn.company_id AND dnl.delivery_note_id = dn.id
         JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
        WHERE dn.company_id = $1 AND sol.sales_order_id = $2
        ORDER BY dispatch_date DESC, dn.id DESC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT i.id, i.invoice_number, i.invoice_date::text AS invoice_date,
              i.due_date::text AS due_date, i.status, i.total::text AS total,
              i.amount_paid::text AS amount_paid, i.balance_due::text AS balance_due,
              SUM(il.amount)::text AS order_linked_amount
         FROM invoice_lines il
         JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
         JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
        WHERE il.company_id = $1 AND sol.sales_order_id = $2
        GROUP BY i.id, i.invoice_number, i.invoice_date, i.due_date, i.status, i.total, i.amount_paid, i.balance_due
        ORDER BY i.invoice_date DESC, i.id DESC`,
      [companyId, id]
    ),
    fetchAttachments(tx, companyId, ['sales_order'], id),
    fetchApprovals(tx, companyId, ['sales_order'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['sales_orders'], id) : Promise.resolve([]),
  ]);

  const linkedInvoiceIds = invRes.rows.map((r: any) => Number(r.id));
  let relatedReceipts: any[] = [];
  if (linkedInvoiceIds.length > 0) {
    const recRes = await tx.query<any>(
      `SELECT p.id, p.payment_number, p.payment_date::text AS payment_date,
              p.payment_method, p.is_voided, p.amount::text AS payment_amount,
              pa.invoice_id, i.invoice_number, pa.amount::text AS allocated_amount
         FROM payment_allocations pa
         JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
         JOIN invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
        WHERE pa.company_id = $1 AND pa.invoice_id = ANY($2::bigint[])
        ORDER BY p.payment_date DESC, p.id DESC`,
      [companyId, linkedInvoiceIds]
    );
    relatedReceipts = recRes.rows.map((r: any) => ({
      paymentId: Number(r.id),
      receiptNumber: r.payment_number,
      paymentDate: r.payment_date,
      paymentMethod: r.payment_method,
      status: r.is_voided ? 'reversed' : 'posted',
      invoiceId: Number(r.invoice_id),
      invoiceNumber: r.invoice_number,
      allocatedAmount: formatDecimal4(parseDecimal4(r.allocated_amount)),
    }));
  }

  const sourceQuoteId = so.source_quote_id != null ? Number(so.source_quote_id) : null;
  const advRes = await tx.query<any>(
    `SELECT ca.id, ca.advance_number, ca.source_type, ca.source_id, ca.source_number,
            ca.payment_date::text AS payment_date, ca.payment_method, ca.reference_number,
            ca.status, ca.amount::text AS amount, ca.allocated_amount::text AS allocated_amount,
            ca.refunded_amount::text AS refunded_amount,
            CASE
              WHEN ca.status = 'reversed' THEN 0::numeric(19,4)
              ELSE GREATEST(ca.amount - ca.allocated_amount - ca.refunded_amount, 0::numeric(19,4))
            END::text AS available_balance,
            ca.currency_code, ca.memo, q.quote_number,
            so_src.sales_order_number AS direct_so_number,
            EXISTS (
              SELECT 1 FROM customer_advance_transfers cat
               WHERE cat.company_id = ca.company_id
                 AND cat.advance_id = ca.id
                 AND cat.status = 'approved'
                 AND (
                   (cat.dest_doc_type = 'sales_order' AND cat.dest_doc_id = $2)
                   OR ($3::bigint IS NOT NULL AND cat.dest_doc_type = 'quote' AND cat.dest_doc_id = $3)
                   OR (cat.dest_doc_type = 'quote' AND cat.dest_doc_id IN (
                     SELECT q2.id FROM quotes q2 WHERE q2.company_id = $1 AND q2.sales_order_id = $2
                   ))
                 )
            ) AS is_transferred_in
       FROM customer_advances ca
       LEFT JOIN quotes q ON ca.source_type = 'quote' AND q.company_id = ca.company_id AND q.id = ca.source_id
       LEFT JOIN sales_orders so_src ON ca.source_type = 'sales_order' AND so_src.company_id = ca.company_id AND so_src.id = ca.source_id
      WHERE ca.company_id = $1
        AND (
          (ca.source_type = 'sales_order' AND ca.source_id = $2)
          OR ($3::bigint IS NOT NULL AND ca.source_type = 'quote' AND ca.source_id = $3)
          OR (ca.source_type = 'quote' AND ca.source_id IN (
            SELECT q2.id FROM quotes q2 WHERE q2.company_id = $1 AND q2.sales_order_id = $2
          ))
          OR EXISTS (
            SELECT 1 FROM customer_advance_transfers cat
             WHERE cat.company_id = ca.company_id
               AND cat.advance_id = ca.id
               AND cat.status = 'approved'
               AND (
                 (cat.dest_doc_type = 'sales_order' AND cat.dest_doc_id = $2)
                 OR ($3::bigint IS NOT NULL AND cat.dest_doc_type = 'quote' AND cat.dest_doc_id = $3)
                 OR (cat.dest_doc_type = 'quote' AND cat.dest_doc_id IN (
                   SELECT q2.id FROM quotes q2 WHERE q2.company_id = $1 AND q2.sales_order_id = $2
                 ))
               )
          )
        )
      ORDER BY ca.payment_date DESC, ca.id DESC`,
    [companyId, id, sourceQuoteId]
  );
  const customerAdvances = advRes.rows.map((r: any) => ({
    id: Number(r.id),
    advanceNumber: r.advance_number,
    sourceType: r.source_type,
    sourceId: r.source_id != null ? Number(r.source_id) : null,
    sourceNumber:
      r.source_type === 'quote'
        ? (r.quote_number || r.source_number || so.estimate_number || null)
        : r.source_type === 'sales_order'
          ? (r.direct_so_number || r.source_number || so.sales_order_number)
          : (r.source_number || null),
    transferredIn: Boolean(r.is_transferred_in),
    paymentDate: String(r.payment_date || '').slice(0, 10),
    paymentMethod: r.payment_method,
    referenceNumber: r.reference_number || null,
    status: r.status,
    amount: formatDecimal4(parseDecimal4(r.amount)),
    allocatedAmount: formatDecimal4(parseDecimal4(r.allocated_amount)),
    refundedAmount: formatDecimal4(parseDecimal4(r.refunded_amount)),
    availableBalance: formatDecimal4(parseDecimal4(r.available_balance)),
    currencyCode: r.currency_code || so.currency_code || 'MWK',
    memo: r.memo || null,
  }));

  let advanceReceived4 = 0n;
  let advanceAllocated4 = 0n;
  let advanceRefunded4 = 0n;
  let advanceAvailable4 = 0n;
  let activeAdvanceCount = 0;
  for (const adv of customerAdvances) {
    if (adv.status === 'reversed') continue;
    activeAdvanceCount += 1;
    advanceReceived4 += parseDecimal4(adv.amount);
    advanceAllocated4 += parseDecimal4(adv.allocatedAmount);
    advanceRefunded4 += parseDecimal4(adv.refundedAmount);
    advanceAvailable4 += parseDecimal4(adv.availableBalance);
  }

  const itemIds = Array.from(
    new Set(
      linesRes.rows
        .map((l: any) => (l.item_id != null ? Number(l.item_id) : null))
        .filter((x: number | null): x is number => x != null && x > 0)
    )
  );
  const snapshotRmIds = Array.from(
    new Set(
      linesRes.rows.flatMap((l: any) => {
        const snap = Array.isArray(l.bom_snapshot_json)
          ? l.bom_snapshot_json
          : Array.isArray(l.bom_snapshot_json?.components)
            ? l.bom_snapshot_json.components
            : [];
        return snap
          .map((c: any) => Number(c.raw_material_item_id ?? c.rawMaterialItemId ?? 0))
          .filter((id: number) => id > 0);
      })
    )
  );

  const bomByParent = new Map<number, any[]>();
  if (itemIds.length > 0) {
    const bomRes = await tx.query<any>(
      `SELECT b.id, b.parent_item_id, b.parent_variant_id, b.raw_material_item_id,
              b.quantity_per_unit::text AS quantity_per_unit, b.notes,
              rm.sku AS raw_material_sku, rm.name AS raw_material_name,
              rm.usage_unit, rm.purchase_unit,
              rm.conversion_factor::text AS conversion_factor,
              COALESCE(rm.purchase_unit_cost, 0)::text AS purchase_unit_cost,
              COALESCE(rm.avg_cost, 0)::text AS avg_cost,
              rm.unit_cost::text AS unit_cost,
              rm.on_hand::text AS on_hand,
              COALESCE(rm.reserved_qty, 0)::text AS reserved_qty
         FROM item_bom_components b
         JOIN inventory_items rm ON rm.company_id = b.company_id AND rm.id = b.raw_material_item_id
        WHERE b.company_id = $1 AND b.parent_item_id = ANY($2::BIGINT[])
        ORDER BY b.parent_item_id ASC, b.id ASC`,
      [companyId, itemIds]
    );
    for (const r of bomRes.rows) {
      const pid = Number(r.parent_item_id);
      const arr = bomByParent.get(pid) ?? [];
      arr.push(r);
      bomByParent.set(pid, arr);
    }
  }

  const snapRmById = new Map<number, any>();
  if (snapshotRmIds.length > 0) {
    const rmRes = await tx.query<any>(
      `SELECT id, sku, name, usage_unit, purchase_unit, conversion_factor::text AS conversion_factor,
              COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
              COALESCE(avg_cost, 0)::text AS avg_cost,
              unit_cost::text AS unit_cost,
              on_hand::text AS on_hand,
              COALESCE(reserved_qty, 0)::text AS reserved_qty
         FROM inventory_items
        WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, snapshotRmIds]
    );
    for (const r of rmRes.rows) snapRmById.set(Number(r.id), r);
  }

  const pendingDnRes = await tx.query<{ sales_order_line_id: number; pending_qty: string }>(
    `SELECT dnl.sales_order_line_id,
            COALESCE(SUM(dnl.quantity_dispatched), 0)::text AS pending_qty
       FROM delivery_note_lines dnl
       JOIN delivery_notes dn ON dn.company_id = dnl.company_id AND dn.id = dnl.delivery_note_id
       JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
      WHERE dnl.company_id = $1
        AND sol.sales_order_id = $2
        AND dn.status IN ('prepared', 'in_transit')
      GROUP BY dnl.sales_order_line_id`,
    [companyId, id]
  );
  const pendingDnBySol = new Map<number, bigint>();
  let totalPendingDn4 = 0n;
  for (const r of pendingDnRes.rows) {
    const p4 = parseDecimal4(r.pending_qty);
    pendingDnBySol.set(Number(r.sales_order_line_id), p4);
    totalPendingDn4 += p4;
  }

  let totalOrdered4 = 0n;
  let totalReserved4 = 0n;
  let totalInProd4 = 0n;
  let totalDelivered4 = 0n;
  let totalInvoicedQty4 = 0n;
  let totalOutstanding4 = 0n;

  const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const lines = linesRes.rows.map((l: any) => {
    const qty4 = parseDecimal4(l.quantity);
    const res4 = parseDecimal4(l.qty_reserved);
    const prod4 = parseDecimal4(l.qty_in_production);
    const del4 = parseDecimal4(l.qty_delivered);
    const invQ4 = parseDecimal4(l.qty_invoiced);
    const canc4 = parseDecimal4(l.qty_cancelled);
    const activeQty4 = qty4 > canc4 ? qty4 - canc4 : 0n;
    const rem4 = activeQty4 > del4 ? activeQty4 - del4 : 0n;
    const qty6 = parseDecimal6(l.quantity) - parseDecimal6(l.qty_cancelled);
    const activeQty6 = qty6 > 0n ? qty6 : 0n;
    const pendingDn4 = pendingDnBySol.get(Number(l.id)) ?? 0n;

    totalOrdered4 += activeQty4;
    totalReserved4 += res4;
    totalInProd4 += prod4;
    totalDelivered4 += del4;
    totalInvoicedQty4 += invQ4;
    totalOutstanding4 += rem4;

    const itemOnHand4 = l.item_on_hand != null ? parseDecimal4(l.item_on_hand) : null;
    const itemResv4 = l.item_reserved_qty != null ? parseDecimal4(l.item_reserved_qty) : 0n;
    const itemAvail4 = itemOnHand4 != null ? itemOnHand4 - itemResv4 : null;
    const bomSnap = Array.isArray(l.bom_snapshot_json)
      ? l.bom_snapshot_json
      : Array.isArray(l.bom_snapshot_json?.components)
        ? l.bom_snapshot_json.components
        : [];

    const liveComps = selectEffectiveBomRows(
      l.item_id ? bomByParent.get(Number(l.item_id)) || [] : [],
      l.variant_id
    );
    const rawCompRows =
      liveComps.length > 0
        ? liveComps
        : bomSnap.map((c: any) => {
            const rmId = Number(c.raw_material_item_id ?? c.rawMaterialItemId ?? 0);
            const rm = snapRmById.get(rmId);
            return {
              raw_material_item_id: rmId,
              quantity_per_unit: c.quantity_per_unit ?? c.quantityPerUnit ?? '0',
              notes: c.notes || null,
              raw_material_sku: rm?.sku ?? c.raw_material_sku ?? '',
              raw_material_name: rm?.name ?? c.raw_material_name ?? `Material #${rmId}`,
              usage_unit: rm?.usage_unit ?? c.usage_unit ?? 'Unit',
              conversion_factor: rm?.conversion_factor ?? '1',
              purchase_unit_cost: rm?.purchase_unit_cost ?? '0',
              avg_cost: rm?.avg_cost ?? '0',
              unit_cost: rm?.unit_cost ?? '0',
              on_hand: rm?.on_hand ?? '0',
              reserved_qty: rm?.reserved_qty ?? '0',
            };
          });

    const bomComponents = rawCompRows
      .filter((c: any) => Number(c.raw_material_item_id) > 0)
      .map((c: any) => {
        const rmUsageCost6 = resolveRawMaterialUsageUnitCost6({
          purchaseUnitCost6: parseDecimal6(c.purchase_unit_cost || '0'),
          avgCost6: parseDecimal6(c.avg_cost || '0'),
          unitCost6: parseDecimal6(c.unit_cost || '0'),
          conversionFactor6: parseDecimal6(c.conversion_factor || '1'),
        });
        const perUnit6 = parseDecimal6(c.quantity_per_unit || '0');
        const plannedTotal6 = divRoundBigInt(activeQty6 * perUnit6, 1000000n, 'HALF_EVEN');
        const plannedTotalCost4 = divRoundBigInt(plannedTotal6 * rmUsageCost6, 100000000n, roundingMode);
        const rmOnHand6 = parseDecimal6(c.on_hand || '0');
        const rmReserved6 = parseDecimal6(c.reserved_qty || '0');
        const rmAvail6 = rmOnHand6 > rmReserved6 ? rmOnHand6 - rmReserved6 : 0n;
        return {
          rawMaterialItemId: Number(c.raw_material_item_id),
          sku: c.raw_material_sku || '',
          name: c.raw_material_name || '',
          usageUnit: c.usage_unit || 'Unit',
          quantityPerUnit: formatDecimal6(perUnit6),
          plannedTotalQty: formatDecimal6(plannedTotal6),
          onHand: formatDecimal6(rmOnHand6),
          reservedQty: formatDecimal6(rmReserved6),
          availableQty: formatDecimal6(rmAvail6),
          usageUnitCost: includeCosts ? formatDecimal6(rmUsageCost6) : null,
          plannedTotalCost: includeCosts ? formatDecimal4(plannedTotalCost4) : null,
          notes: c.notes || null,
        };
      });

    return {
      id: Number(l.id),
      lineOrder: Number(l.line_order),
      itemId: l.item_id ? Number(l.item_id) : null,
      itemSku: l.item_sku || null,
      itemName: l.item_name || null,
      itemType: l.item_type || null,
      unit: l.usage_unit || 'Unit',
      description: l.description,
      quantity: formatDecimal4(qty4),
      rate: formatDecimal4(parseDecimal4(l.rate)),
      amount: formatDecimal4(parseDecimal4(l.amount)),
      unitCost: includeCosts ? formatDecimal4(parseDecimal4(l.unit_cost)) : null,
      taxable: Boolean(l.taxable),
      fulfillmentType: l.fulfillment_type,
      qtyReserved: formatDecimal4(res4),
      qtyInProduction: formatDecimal4(prod4),
      qtyDelivered: formatDecimal4(del4),
      qtyInvoiced: formatDecimal4(invQ4),
      qtyCancelled: formatDecimal4(canc4),
      qtyOutstanding: formatDecimal4(rem4),
      qtyScheduledInPendingDn: formatDecimal4(pendingDn4),
      preDeliveryInvoiceAllowed: Boolean(l.pre_delivery_invoice_allowed),
      status: l.status,
      bomComponentCount: bomComponents.length > 0 ? bomComponents.length : bomSnap.length,
      bomComponents,
      availableStock:
        l.item_type === 'stationery' && itemAvail4 != null ? formatDecimal4(itemAvail4) : null,
      paperSpec: l.paper_spec_code
        ? {
            code: l.paper_spec_code,
            name: l.paper_spec_name,
            size: l.paper_size_code,
            gsm: l.paper_gsm,
            finish: l.paper_finish,
          }
        : null,
    };
  });

  const grossSubtotal4 = parseDecimal4(so.gross_subtotal ?? so.subtotal);
  const discount4 = parseDecimal4(so.discount_amount ?? 0);
  const otherCharges4 = parseDecimal4(so.other_charges ?? 0);
  const subtotal4 = parseDecimal4(so.subtotal);
  const tax4 = parseDecimal4(so.tax_amount);
  const total4 = parseDecimal4(so.total);
  let invoicedAmount4 = 0n;
  const invoices = invRes.rows.map((i: any) => {
    const linked4 = parseDecimal4(i.order_linked_amount);
    if (i.status !== 'voided') invoicedAmount4 += linked4;
    return {
      id: Number(i.id),
      invoiceNumber: i.invoice_number,
      invoiceDate: i.invoice_date,
      dueDate: i.due_date,
      status: i.status,
      total: formatDecimal4(parseDecimal4(i.total)),
      amountPaid: formatDecimal4(parseDecimal4(i.amount_paid)),
      balanceDue: formatDecimal4(parseDecimal4(i.balance_due)),
      orderLinkedAmount: formatDecimal4(linked4),
    };
  });
  const remainingUninvoiced4 = total4 > invoicedAmount4 ? total4 - invoicedAmount4 : 0n;

  const fulfilmentStatus: 'cancelled' | 'unfulfilled' | 'in_progress' | 'partially_fulfilled' | 'fulfilled' =
    so.status === 'cancelled'
      ? 'cancelled'
      : totalOrdered4 > 0n && totalDelivered4 >= totalOrdered4
        ? 'fulfilled'
        : totalDelivered4 > 0n
          ? 'partially_fulfilled'
          : totalInProd4 > 0n || totalReserved4 > 0n
            ? 'in_progress'
            : 'unfulfilled';

  const invoicingStatus: 'uninvoiced' | 'partially_invoiced' | 'invoiced' =
    invoicedAmount4 <= 0n
      ? 'uninvoiced'
      : totalOrdered4 > 0n && totalInvoicedQty4 >= totalOrdered4
        ? 'invoiced'
        : invoicedAmount4 >= total4 && total4 > 0n
          ? 'invoiced'
          : 'partially_invoiced';

  const customerName = so.company_name || so.contact_name || 'Customer';

  return {
    salesOrder: {
      id: Number(so.id),
      salesOrderNumber: so.sales_order_number,
      status: so.status,
      fulfilmentStatus,
      invoicingStatus,
      orderDate: so.order_date,
      dueDate: so.due_date,
      currencyCode: so.currency_code || 'MWK',
      exchangeRate: so.exchange_rate,
      grossSubtotal: formatDecimal4(grossSubtotal4),
      discountType: (so.discount_type as 'amount' | 'percent' | null) ?? null,
      discountValue: so.discount_value !== null && so.discount_value !== undefined ? String(so.discount_value) : null,
      discountAmount: formatDecimal4(discount4),
      otherCharges: formatDecimal4(otherCharges4),
      taxRate: so.tax_rate,
      notes: so.notes || null,
      cancelReason: so.cancel_reason || null,
      createdBy: so.created_by_username || null,
      confirmedBy: so.confirmed_by_username || null,
      confirmedAt: so.confirmed_at || null,
      cancelledBy: so.cancelled_by_username || null,
      cancelledAt: so.cancelled_at || null,
      createdAt: so.created_at || null,
      updatedAt: so.updated_at || null,
      estimateId: so.estimate_id ? Number(so.estimate_id) : null,
      estimateNumber: so.estimate_number || null,
      estimateDate: so.estimate_date || null,
      sourceQuoteId,
      sourceQuoteNumber: sourceQuoteId ? (so.estimate_number || null) : null,
    },
    customer: {
      id: Number(so.customer_id),
      name: customerName,
      contactName: so.contact_name || null,
      email: so.customer_email || null,
      phone: so.customer_phone || null,
      billingAddress: so.billing_address || null,
      shippingAddress: so.shipping_address || null,
      termsLabel: so.terms_label || null,
      customerType: so.customer_type || null,
      parentCustomerId: so.parent_customer_id ? Number(so.parent_customer_id) : null,
      parentCustomerName: so.parent_company_name || so.parent_contact_name || null,
      creditLimit:
        opts.canReadCustomerCredit && so.credit_limit != null
          ? formatDecimal4(parseDecimal4(so.credit_limit))
          : null,
      accountBalance: opts.canReadCustomerCredit
        ? formatDecimal4(parseDecimal4(so.customer_balance))
        : null,
    },
    totals: {
      subtotal: formatDecimal4(discount4 > 0n || otherCharges4 > 0n ? grossSubtotal4 : subtotal4),
      discounts: formatDecimal4(discount4),
      discountType: (so.discount_type as 'amount' | 'percent' | null) ?? null,
      discountValue: so.discount_value !== null && so.discount_value !== undefined ? String(so.discount_value) : null,
      taxAmount: formatDecimal4(tax4),
      additionalCharges: formatDecimal4(otherCharges4),
      total: formatDecimal4(total4),
      invoicedAmount: formatDecimal4(invoicedAmount4),
      remainingUninvoiced: formatDecimal4(remainingUninvoiced4),
      orderedQty: formatDecimal4(totalOrdered4),
      reservedQty: formatDecimal4(totalReserved4),
      inProductionQty: formatDecimal4(totalInProd4),
      deliveredQty: formatDecimal4(totalDelivered4),
      outstandingQty: formatDecimal4(totalOutstanding4),
      pendingDeliveryQty: formatDecimal4(totalPendingDn4),
      advanceReceived: formatDecimal4(advanceReceived4),
      advanceAllocated: formatDecimal4(advanceAllocated4),
      advanceRefunded: formatDecimal4(advanceRefunded4),
      advanceAvailable: formatDecimal4(advanceAvailable4),
      advanceCount: activeAdvanceCount,
    },
    lines,
    workOrders: woRes.rows.map((w: any) => ({
      id: Number(w.id),
      workOrderNumber: w.work_order_number,
      salesOrderLineId: Number(w.sales_order_line_id),
      status: w.status,
      dueDate: w.due_date,
      quantityOrdered: formatDecimal4(parseDecimal4(w.quantity_ordered)),
      quantityCompleted: formatDecimal4(parseDecimal4(w.quantity_completed)),
      quantityDelivered: formatDecimal4(parseDecimal4(w.quantity_delivered)),
      printingJobId: w.printing_job_id ? Number(w.printing_job_id) : null,
      printingJobNumber: w.printing_job_number || null,
      printingJobStatus: w.printing_job_status || null,
      notes: w.notes || null,
    })),
    reservations: resvRes.rows.map((r: any) => ({
      id: Number(r.id),
      salesOrderLineId: Number(r.sales_order_line_id),
      itemId: Number(r.item_id),
      itemSku: r.item_sku || null,
      itemName: r.item_name || null,
      status: r.status,
      location: r.location || 'Main',
      quantityReserved: formatDecimal4(parseDecimal4(r.quantity_reserved)),
      quantityReleased: formatDecimal4(parseDecimal4(r.quantity_released)),
      quantityFulfilled: formatDecimal4(parseDecimal4(r.quantity_fulfilled)),
    })),
    deliveryNotes: dnRes.rows.map((d: any) => ({
      id: Number(d.id),
      deliveryNumber: d.delivery_number,
      dispatchDate: d.dispatch_date,
      deliveredAt: d.delivered_at || null,
      status: d.status,
      driverName: d.driver_name || null,
      recipientName: d.recipient_name || null,
      qtyDeliveredForOrder: formatDecimal4(parseDecimal4(d.qty_delivered_for_order)),
    })),
    invoices,
    receipts: relatedReceipts,
    customerAdvances,
    attachments,
    approvals,
    auditEntries,
    permissions: {
      canReadCosts: includeCosts,
      canWrite: Boolean(opts.canWrite),
      canConfirm: Boolean(opts.canWrite) && so.status === 'draft',
      canCancel:
        Boolean(opts.canWrite) &&
        !['cancelled', 'closed', 'fulfilled'].includes(so.status) &&
        totalDelivered4 === 0n,
      canInvoice:
        Boolean(opts.canInvoice) &&
        !['cancelled', 'closed'].includes(so.status) &&
        totalOrdered4 > 0n &&
        totalInvoicedQty4 < totalOrdered4,
      canDeliver:
        Boolean(opts.canDeliver) &&
        !['draft', 'cancelled', 'closed', 'fulfilled'].includes(so.status) &&
        totalOutstanding4 > 0n &&
        totalPendingDn4 < totalOutstanding4,
      canCompleteFulfilment:
        Boolean(opts.canDeliver) &&
        !['cancelled', 'closed', 'fulfilled'].includes(so.status) &&
        totalOutstanding4 > 0n,
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 3. PURCHASE ORDER DETAILS WORKSPACE (with Authoritative 3-Way Matching)
 * ========================================================================== */

export interface PurchaseOrderWorkspaceOptions {
  canWrite?: boolean;
  canReadAudit?: boolean;
  canReadPayables?: boolean;
}

export async function getPurchaseOrderWorkspace(
  tx: Transaction,
  companyId: number,
  poId: number,
  opts: PurchaseOrderWorkspaceOptions = {}
) {
  const id = toPositiveId(poId, 'purchase order id');

  const hdrRes = await tx.query<any>(
    `SELECT po.id, po.po_number, po.vendor_id, po.po_date::text AS po_date,
            po.expected_date::text AS expected_date, po.ship_to, po.status,
            po.total::text AS total, po.notes, po.requisition_id,
            po.created_at::text AS created_at, po.updated_at::text AS updated_at,
            v.company_name, v.name AS contact_name, v.email AS vendor_email,
            v.phone AS vendor_phone, v.address AS vendor_address,
            v.ein_or_ssn AS vendor_tax_id, v.terms_label,
            pr.requisition_number,
            (SELECT COALESCE(SUM(b2.balance_due), 0)::text
               FROM bills b2
              WHERE b2.company_id = po.company_id
                AND b2.vendor_id = po.vendor_id
                AND b2.status <> 'voided') AS vendor_payable_balance,
            (SELECT al.actor_username
               FROM audit_log al
              WHERE al.company_id = po.company_id
                AND al.table_name = 'purchase_orders'
                AND al.record_id = po.id
              ORDER BY al.occurred_at ASC, al.id ASC
              LIMIT 1) AS created_by_username
       FROM purchase_orders po
       JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
       LEFT JOIN purchase_requisitions pr ON pr.company_id = po.company_id AND pr.id = po.requisition_id
      WHERE po.company_id = $1 AND po.id = $2`,
    [companyId, id]
  );

  if (hdrRes.rows.length === 0) {
    throw new AccountingError(404, 'Purchase order not found in active company', 'PO_NOT_FOUND');
  }
  const po = hdrRes.rows[0];

  const [linesRes, grRes, grLinesRes, billsRes, billLinesRes, attachments, approvals, auditEntries] =
    await Promise.all([
      tx.query<any>(
        `SELECT pol.id, pol.line_order, pol.item_id, pol.account_id, pol.description,
                pol.quantity::text AS quantity, pol.received_qty::text AS received_qty,
                COALESCE(pol.billed_qty, 0)::text AS billed_qty,
                pol.rate::text AS rate, pol.amount::text AS amount,
                COALESCE(pol.billed_amount, 0)::text AS billed_amount,
                ii.sku AS item_sku, ii.name AS item_name, ii.item_type,
                ii.purchase_unit, ii.usage_unit,
                ii.on_hand::text AS item_on_hand, ii.reorder_point::text AS item_reorder_point,
                a.code AS account_code, a.name AS account_name
           FROM purchase_order_lines pol
           LEFT JOIN inventory_items ii ON ii.company_id = pol.company_id AND ii.id = pol.item_id
           LEFT JOIN accounts a ON a.company_id = pol.company_id AND a.id = pol.account_id
          WHERE pol.company_id = $1 AND pol.purchase_order_id = $2
          ORDER BY pol.line_order ASC, pol.id ASC`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT gr.id, gr.receipt_number, gr.receipt_date::text AS receipt_date,
                gr.status, gr.bill_id, gr.journal_txn_id, gr.notes,
                gr.created_at::text AS created_at,
                u.username AS received_by_username,
                jt.entry_number AS journal_entry_number
           FROM goods_receipts gr
           LEFT JOIN users u ON u.id = gr.received_by
           LEFT JOIN journal_transactions jt ON jt.company_id = gr.company_id AND jt.id = gr.journal_txn_id
          WHERE gr.company_id = $1 AND gr.purchase_order_id = $2
          ORDER BY gr.receipt_date DESC, gr.id DESC`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT grl.id, grl.goods_receipt_id, grl.po_line_id, grl.item_id,
                grl.description, grl.quantity_received::text AS quantity_received,
                grl.unit_cost::text AS unit_cost, gr.status AS receipt_status
           FROM goods_receipt_lines grl
           JOIN goods_receipts gr ON gr.company_id = grl.company_id AND gr.id = grl.goods_receipt_id
          WHERE grl.company_id = $1 AND gr.purchase_order_id = $2
          ORDER BY grl.id ASC`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT b.id, b.bill_number, b.bill_date::text AS bill_date, b.due_date::text AS due_date,
                b.status, b.total::text AS total, b.amount_paid::text AS amount_paid,
                b.balance_due::text AS balance_due, b.awaiting_receipt, b.currency_code
           FROM bills b
          WHERE b.company_id = $1
            AND (b.purchase_order_id = $2
                 OR b.id IN (SELECT gr.bill_id FROM goods_receipts gr WHERE gr.company_id = $1 AND gr.purchase_order_id = $2 AND gr.bill_id IS NOT NULL))
          ORDER BY b.bill_date DESC, b.id DESC`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT bl.id, bl.bill_id, bl.po_line_id, bl.quantity::text AS quantity,
                bl.unit_cost::text AS unit_cost, bl.amount::text AS amount,
                b.bill_number, b.status AS bill_status
           FROM bill_lines bl
           JOIN bills b ON b.company_id = bl.company_id AND b.id = bl.bill_id
          WHERE bl.company_id = $1
            AND b.purchase_order_id = $2
            AND b.status <> 'voided'`,
        [companyId, id]
      ),
      fetchAttachments(tx, companyId, ['purchase_order'], id),
      fetchApprovals(tx, companyId, ['purchase_order'], id),
      opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['purchase_orders'], id) : Promise.resolve([]),
    ]);

  // Supplier payments allocated to linked bills
  const billIds = billsRes.rows.map((b: any) => Number(b.id));
  let supplierPayments: any[] = [];
  if (billIds.length > 0) {
    const bpRes = await tx.query<any>(
      `SELECT bp.id, bp.payment_number, bp.payment_date::text AS payment_date,
              COALESCE(NULLIF(bp.payment_method, ''), CASE WHEN bp.check_number IS NOT NULL AND bp.check_number <> '' THEN 'Check ' || bp.check_number ELSE 'Bank Transfer' END) AS payment_method,
              bp.is_voided, bpa.bill_id, b.bill_number,
              bpa.amount::text AS allocated_amount
         FROM bill_payment_allocations bpa
         JOIN bill_payments bp ON bp.company_id = bpa.company_id AND bp.id = bpa.bill_payment_id
         JOIN bills b ON b.company_id = bpa.company_id AND b.id = bpa.bill_id
        WHERE bpa.company_id = $1 AND bpa.bill_id = ANY($2::bigint[])
        ORDER BY bp.payment_date DESC, bp.id DESC`,
      [companyId, billIds]
    );
    supplierPayments = bpRes.rows.map((bp: any) => ({
      id: Number(bp.id),
      paymentNumber: bp.payment_number,
      paymentDate: bp.payment_date,
      paymentMethod: bp.payment_method,
      status: bp.is_voided ? 'reversed' : 'posted',
      billId: Number(bp.bill_id),
      billNumber: bp.bill_number,
      allocatedAmount: formatDecimal4(parseDecimal4(bp.allocated_amount)),
    }));
  }

  // Group goods receipt lines & bill lines by po_line_id for authoritative 3-way matching
  const grLinesByReceipt = new Map<number, any[]>();
  const grQtyByPoLine = new Map<number, bigint>();
  for (const gl of grLinesRes.rows) {
    const rid = Number(gl.goods_receipt_id);
    if (!grLinesByReceipt.has(rid)) grLinesByReceipt.set(rid, []);
    grLinesByReceipt.get(rid)!.push({
      id: Number(gl.id),
      poLineId: Number(gl.po_line_id),
      itemId: gl.item_id ? Number(gl.item_id) : null,
      description: gl.description,
      quantityReceived: formatDecimal4(parseDecimal4(gl.quantity_received)),
      unitCost: formatDecimal4(parseDecimal4(gl.unit_cost)),
    });
    if (gl.receipt_status !== 'voided') {
      const pid = Number(gl.po_line_id);
      grQtyByPoLine.set(pid, (grQtyByPoLine.get(pid) ?? 0n) + parseDecimal4(gl.quantity_received));
    }
  }

  const billLinesByPoLine = new Map<number, any[]>();
  for (const bl of billLinesRes.rows) {
    if (bl.po_line_id == null) continue;
    const pid = Number(bl.po_line_id);
    if (!billLinesByPoLine.has(pid)) billLinesByPoLine.set(pid, []);
    billLinesByPoLine.get(pid)!.push(bl);
  }

  let totalOrderedQty4 = 0n;
  let totalReceivedQty4 = 0n;
  let totalBilledQty4 = 0n;
  let totalReceivedValue4 = 0n;
  let totalBilledValue4 = 0n;
  let subtotal4 = 0n;

  const discrepancies: Array<{
    type: 'quantity_mismatch' | 'price_mismatch' | 'missing_goods_receipt' | 'excess_billing' | 'duplicate_supplier_bill';
    severity: 'warning' | 'danger';
    poLineId?: number;
    description: string;
    message: string;
  }> = [];

  const lines = linesRes.rows.map((l: any) => {
    const lineId = Number(l.id);
    const ordered4 = parseDecimal4(l.quantity);
    const received4 = parseDecimal4(l.received_qty);
    const billedQ4 = parseDecimal4(l.billed_qty);
    const rate4 = parseDecimal4(l.rate);
    const amount4 = parseDecimal4(l.amount);
    const billedAmt4 = parseDecimal4(l.billed_amount);
    const outstanding4 = ordered4 > received4 ? ordered4 - received4 : 0n;
    const unbilledReceived4 = received4 > billedQ4 ? received4 - billedQ4 : 0n;
    const receivedVal4 = (received4 * rate4) / 10000n;

    subtotal4 += amount4;
    totalOrderedQty4 += ordered4;
    totalReceivedQty4 += received4;
    totalBilledQty4 += billedQ4;
    totalReceivedValue4 += receivedVal4;
    totalBilledValue4 += billedAmt4;

    // 3-Way Match checks for this PO line
    let matchStatus: 'matched' | 'pending_receipt' | 'pending_bill' | 'discrepancy' = 'pending_receipt';
    const matchedBills = billLinesByPoLine.get(lineId) ?? [];

    if (billedQ4 > 0n && received4 === 0n) {
      matchStatus = 'discrepancy';
      discrepancies.push({
        type: 'missing_goods_receipt',
        severity: 'warning',
        poLineId: lineId,
        description: l.description,
        message: `Billed ${formatDecimal4(billedQ4)} before any goods receipt was posted.`,
      });
    } else if (billedQ4 > received4) {
      matchStatus = 'discrepancy';
      discrepancies.push({
        type: 'quantity_mismatch',
        severity: 'danger',
        poLineId: lineId,
        description: l.description,
        message: `Billed quantity (${formatDecimal4(billedQ4)}) exceeds received quantity (${formatDecimal4(received4)}).`,
      });
    } else if (received4 > ordered4) {
      matchStatus = 'discrepancy';
      discrepancies.push({
        type: 'quantity_mismatch',
        severity: 'warning',
        poLineId: lineId,
        description: l.description,
        message: `Received quantity (${formatDecimal4(received4)}) exceeds ordered quantity (${formatDecimal4(ordered4)}).`,
      });
    } else if (billedAmt4 > amount4) {
      matchStatus = 'discrepancy';
      discrepancies.push({
        type: 'excess_billing',
        severity: 'danger',
        poLineId: lineId,
        description: l.description,
        message: `Billed amount (${formatDecimal4(billedAmt4)}) exceeds PO line commitment (${formatDecimal4(amount4)}).`,
      });
    } else if (received4 > 0n && billedQ4 === received4) {
      matchStatus = 'matched';
    } else if (received4 > 0n && billedQ4 < received4) {
      matchStatus = 'pending_bill';
    }

    for (const bl of matchedBills) {
      const bRate4 = parseDecimal4(bl.unit_cost);
      if (bRate4 !== rate4) {
        matchStatus = 'discrepancy';
        discrepancies.push({
          type: 'price_mismatch',
          severity: 'warning',
          poLineId: lineId,
          description: l.description,
          message: `Bill ${bl.bill_number} unit cost (${formatDecimal4(bRate4)}) differs from PO rate (${formatDecimal4(rate4)}).`,
        });
      }
    }

    const onHand4 = l.item_on_hand != null ? parseDecimal4(l.item_on_hand) : null;
    const expectedAfter4 = onHand4 != null ? onHand4 + outstanding4 : null;

    return {
      id: lineId,
      lineOrder: Number(l.line_order),
      itemId: l.item_id ? Number(l.item_id) : null,
      itemSku: l.item_sku || null,
      itemName: l.item_name || null,
      itemType: l.item_type || null,
      unit: l.purchase_unit || l.usage_unit || 'Unit',
      accountLabel: l.account_code ? `${l.account_code} · ${l.account_name}` : null,
      description: l.description,
      quantityOrdered: formatDecimal4(ordered4),
      quantityReceived: formatDecimal4(received4),
      quantityBilled: formatDecimal4(billedQ4),
      quantityOutstanding: formatDecimal4(outstanding4),
      quantityUnbilledReceived: formatDecimal4(unbilledReceived4),
      rate: formatDecimal4(rate4),
      amount: formatDecimal4(amount4),
      billedAmount: formatDecimal4(billedAmt4),
      currentStock: onHand4 != null ? formatDecimal4(onHand4) : null,
      reorderPoint: l.item_reorder_point != null ? formatDecimal4(parseDecimal4(l.item_reorder_point)) : null,
      expectedStockAfterReceipt: expectedAfter4 != null ? formatDecimal4(expectedAfter4) : null,
      matchStatus,
    };
  });

  // Detect potential duplicate supplier bills (same date + exact amount)
  const billSigCounts = new Map<string, string[]>();
  let totalPaid4 = 0n;
  const bills = billsRes.rows.map((b: any) => {
    const bTot4 = parseDecimal4(b.total);
    const bPaid4 = parseDecimal4(b.amount_paid);
    if (b.status !== 'voided') {
      totalPaid4 += bPaid4;
      const sig = `${b.bill_date}|${formatDecimal4(bTot4)}`;
      const arr = billSigCounts.get(sig) ?? [];
      arr.push(b.bill_number);
      billSigCounts.set(sig, arr);
    }
    return {
      id: Number(b.id),
      billNumber: b.bill_number,
      billDate: b.bill_date,
      dueDate: b.due_date,
      status: b.status,
      awaitingReceipt: Boolean(b.awaiting_receipt),
      total: formatDecimal4(bTot4),
      amountPaid: formatDecimal4(bPaid4),
      balanceDue: formatDecimal4(parseDecimal4(b.balance_due)),
      currencyCode: b.currency_code || 'MWK',
    };
  });

  for (const [, nums] of billSigCounts) {
    if (nums.length > 1) {
      discrepancies.push({
        type: 'duplicate_supplier_bill',
        severity: 'warning',
        description: nums.join(', '),
        message: `Potential duplicate supplier bills on the same date with identical amount: ${nums.join(', ')}.`,
      });
    }
  }

  const poTotal4 = parseDecimal4(po.total);
  const remainingCommitment4 = poTotal4 > totalBilledValue4 ? poTotal4 - totalBilledValue4 : 0n;

  const receiptStatus: 'cancelled' | 'unreceived' | 'partially_received' | 'fully_received' =
    po.status === 'cancelled'
      ? 'cancelled'
      : totalOrderedQty4 > 0n && totalReceivedQty4 >= totalOrderedQty4
        ? 'fully_received'
        : totalReceivedQty4 > 0n
          ? 'partially_received'
          : 'unreceived';

  const billingStatus: 'unbilled' | 'partially_billed' | 'fully_billed' =
    totalBilledValue4 <= 0n
      ? 'unbilled'
      : totalOrderedQty4 > 0n && totalBilledQty4 >= totalOrderedQty4
        ? 'fully_billed'
        : totalBilledValue4 >= poTotal4 && poTotal4 > 0n
          ? 'fully_billed'
          : 'partially_billed';

  const goodsReceipts = grRes.rows.map((g: any) => {
    const glines = grLinesByReceipt.get(Number(g.id)) ?? [];
    let qtySum4 = 0n;
    for (const gl of glines) qtySum4 += parseDecimal4(gl.quantityReceived);
    return {
      id: Number(g.id),
      receiptNumber: g.receipt_number,
      receiptDate: g.receipt_date,
      status: g.status,
      billId: g.bill_id ? Number(g.bill_id) : null,
      receivedBy: g.received_by_username || null,
      journalEntryNumber: g.journal_entry_number || null,
      notes: g.notes || null,
      totalQuantityReceived: formatDecimal4(qtySum4),
      lines: glines,
    };
  });

  return {
    purchaseOrder: {
      id: Number(po.id),
      poNumber: po.po_number,
      status: po.status,
      receiptStatus,
      billingStatus,
      poDate: po.po_date,
      expectedDate: po.expected_date || null,
      shipTo: po.ship_to || null,
      notes: po.notes || null,
      requisitionId: po.requisition_id ? Number(po.requisition_id) : null,
      requisitionNumber: po.requisition_number || null,
      createdBy: po.created_by_username || null,
      createdAt: po.created_at || null,
      updatedAt: po.updated_at || null,
    },
    vendor: {
      id: Number(po.vendor_id),
      name: po.company_name || po.contact_name || 'Supplier',
      contactName: po.contact_name || null,
      email: po.vendor_email || null,
      phone: po.vendor_phone || null,
      address: po.vendor_address || null,
      taxId: po.vendor_tax_id || null,
      termsLabel: po.terms_label || null,
      payableBalance: opts.canReadPayables
        ? formatDecimal4(parseDecimal4(po.vendor_payable_balance))
        : null,
    },
    totals: {
      subtotal: formatDecimal4(subtotal4),
      discounts: '0.0000',
      taxAmount: '0.0000',
      additionalCharges: '0.0000',
      total: formatDecimal4(poTotal4),
      receivedValue: formatDecimal4(totalReceivedValue4),
      billedValue: formatDecimal4(totalBilledValue4),
      paidValue: formatDecimal4(totalPaid4),
      remainingCommitment: formatDecimal4(remainingCommitment4),
      orderedQty: formatDecimal4(totalOrderedQty4),
      receivedQty: formatDecimal4(totalReceivedQty4),
      outstandingQty: formatDecimal4(
        totalOrderedQty4 > totalReceivedQty4 ? totalOrderedQty4 - totalReceivedQty4 : 0n
      ),
    },
    lines,
    goodsReceipts,
    bills,
    supplierPayments,
    threeWayMatch: {
      status:
        discrepancies.length > 0
          ? 'discrepancy'
          : receiptStatus === 'fully_received' && billingStatus === 'fully_billed'
            ? 'matched'
            : 'in_progress',
      discrepancyCount: discrepancies.length,
      discrepancies,
    },
    attachments,
    approvals,
    auditEntries,
    permissions: {
      canWrite: Boolean(opts.canWrite),
      canReceive:
        Boolean(opts.canWrite) &&
        !['cancelled', 'closed'].includes(po.status) &&
        totalReceivedQty4 < totalOrderedQty4,
      canBill:
        Boolean(opts.canWrite) &&
        !['cancelled'].includes(po.status) &&
        totalBilledValue4 < poTotal4,
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}

/* ============================================================================
 * 4. EXPENSE CLAIM DETAILS WORKSPACE
 * ========================================================================== */

export interface ExpenseWorkspaceOptions {
  currentUserId?: number | null;
  canWrite?: boolean;
  canReimburse?: boolean;
  canReadAudit?: boolean;
}

export async function getExpenseClaimWorkspace(
  tx: Transaction,
  companyId: number,
  claimId: number,
  opts: ExpenseWorkspaceOptions = {}
) {
  const id = toPositiveId(claimId, 'expense claim id');

  const res = await tx.query<any>(
    `SELECT ec.id, ec.claim_number, ec.claimant_user_id, ec.claimant_name,
            ec.claim_date::text AS claim_date, ec.category, ec.description,
            ec.amount::text AS amount, ec.currency_code, ec.status,
            ec.submitted_at::text AS submitted_at,
            ec.approved_at::text AS approved_at, ec.approved_by_user_id,
            ec.rejected_at::text AS rejected_at, ec.rejected_by_user_id, ec.rejection_reason,
            ec.reimbursed_at::text AS reimbursed_at,
            ec.reimbursement_method, ec.reimbursement_ref,
            ec.expense_account_id, ec.bank_account_id, ec.journal_txn_id,
            ec.receipt_attachment_id, ec.notes, ec.created_by,
            ec.created_at::text AS created_at, ec.updated_at::text AS updated_at,
            cu.username AS claimant_username, cu.email AS claimant_email,
            au.username AS approved_by_username,
            ru.username AS rejected_by_username,
            cru.username AS created_by_username,
            ea.code AS expense_account_code, ea.name AS expense_account_name, ea.account_type AS expense_account_type,
            ba.code AS bank_account_code, ba.name AS bank_account_name
       FROM expense_claims ec
       LEFT JOIN users cu ON cu.id = ec.claimant_user_id
       LEFT JOIN users au ON au.id = ec.approved_by_user_id
       LEFT JOIN users ru ON ru.id = ec.rejected_by_user_id
       LEFT JOIN users cru ON cru.id = ec.created_by
       LEFT JOIN accounts ea ON ea.company_id = ec.company_id AND ea.id = ec.expense_account_id
       LEFT JOIN accounts ba ON ba.company_id = ec.company_id AND ba.id = ec.bank_account_id
      WHERE ec.company_id = $1 AND ec.id = $2`,
    [companyId, id]
  );

  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Expense claim not found in active company', 'EXPENSE_NOT_FOUND');
  }
  const ec = res.rows[0];
  const amount4 = parseDecimal4(ec.amount);
  const isReimbursed = ec.status === 'reimbursed';
  const reimbursed4 = isReimbursed ? amount4 : 0n;
  const outstanding4 = ['reimbursed', 'rejected', 'voided'].includes(ec.status)
    ? 0n
    : amount4 - reimbursed4;

  const isMakerSameAsViewer =
    opts.currentUserId != null &&
    (Number(ec.claimant_user_id) === Number(opts.currentUserId) ||
      Number(ec.created_by) === Number(opts.currentUserId));

  const isCapitalAccount = String(ec.expense_account_type || '').toLowerCase() === 'fixed_asset';

  const [journal, entityAttachments, approvals, auditEntries] = await Promise.all([
    fetchJournalSummary(tx, companyId, ec.journal_txn_id ? Number(ec.journal_txn_id) : null),
    fetchAttachments(tx, companyId, ['expense_claim', 'expense'], id),
    fetchApprovals(tx, companyId, ['expense_claim', 'expense'], id),
    opts.canReadAudit ? fetchAuditEntries(tx, companyId, ['expense_claims'], id) : Promise.resolve([]),
  ]);

  // Include receipt_attachment_id if not already in entityAttachments
  let attachments = entityAttachments;
  if (ec.receipt_attachment_id && !attachments.some((a: any) => a.id === Number(ec.receipt_attachment_id))) {
    const rAtt = await tx.query<any>(
      `SELECT a.id, a.entity_type, a.notes, a.created_at::text AS created_at,
              sf.id AS file_id, sf.original_name, sf.content_type, sf.size_bytes,
              u.username AS uploaded_by
         FROM attachments a
         JOIN stored_files sf ON sf.company_id = a.company_id AND sf.id = a.stored_file_id
         LEFT JOIN users u ON u.id = sf.created_by
        WHERE a.company_id = $1 AND a.id = $2`,
      [companyId, Number(ec.receipt_attachment_id)]
    );
    if (rAtt.rows.length > 0) {
      const r = rAtt.rows[0];
      attachments = [
        {
          id: Number(r.id),
          fileId: Number(r.file_id),
          entityType: r.entity_type,
          name: r.original_name,
          contentType: r.content_type,
          sizeBytes: Number(r.size_bytes || 0),
          notes: r.notes || 'Receipt attachment',
          uploadedBy: r.uploaded_by || null,
          createdAt: r.created_at || null,
        },
        ...attachments,
      ];
    }
  }

  const approvalStatus: string =
    ec.status === 'draft'
      ? 'draft'
      : ec.status === 'submitted'
        ? 'pending_approval'
        : ec.status === 'approved' || ec.status === 'reimbursed'
          ? 'approved'
          : ec.status;

  const paymentStatus: string =
    ec.status === 'reimbursed'
      ? 'paid'
      : ec.status === 'rejected' || ec.status === 'voided'
        ? 'cancelled'
        : 'unpaid';

  return {
    expense: {
      id: Number(ec.id),
      claimNumber: ec.claim_number,
      status: ec.status,
      approvalStatus,
      paymentStatus,
      immutable: ['reimbursed', 'voided'].includes(ec.status),
      claimDate: ec.claim_date,
      category: ec.category || 'general',
      description: ec.description || '',
      amount: formatDecimal4(amount4),
      currencyCode: ec.currency_code || 'MWK',
      expenseAccountId: ec.expense_account_id ? Number(ec.expense_account_id) : null,
      expenseAccount: ec.expense_account_code
        ? `${ec.expense_account_code} · ${ec.expense_account_name}`
        : ec.expense_account_name || null,
      expenseAccountType: ec.expense_account_type || null,
      classificationWarning: isCapitalAccount
        ? 'This expense references a fixed-asset account. Capital purchases should be recorded via the Fixed Assets acquisition workflow.'
        : null,
      bankAccountId: ec.bank_account_id ? Number(ec.bank_account_id) : null,
      bankAccount: ec.bank_account_code
        ? `${ec.bank_account_code} · ${ec.bank_account_name}`
        : ec.bank_account_name || null,
      reimbursementMethod: ec.reimbursement_method || null,
      reimbursementRef: ec.reimbursement_ref || null,
      submittedAt: ec.submitted_at || null,
      approvedAt: ec.approved_at || null,
      approvedBy: ec.approved_by_username || null,
      rejectedAt: ec.rejected_at || null,
      rejectedBy: ec.rejected_by_username || null,
      rejectionReason: ec.rejection_reason || null,
      reimbursedAt: ec.reimbursed_at || null,
      notes: ec.notes || null,
      createdBy: ec.created_by_username || null,
      createdAt: ec.created_at || null,
      updatedAt: ec.updated_at || null,
    },
    claimant: {
      userId: ec.claimant_user_id ? Number(ec.claimant_user_id) : null,
      name: ec.claimant_name || ec.claimant_username || 'Employee',
      username: ec.claimant_username || null,
      email: ec.claimant_email || null,
    },
    totals: {
      baseAmount: formatDecimal4(amount4),
      taxAmount: '0.0000',
      recoverableTax: '0.0000',
      nonRecoverableTax: '0.0000',
      totalAmount: formatDecimal4(amount4),
      amountPaid: formatDecimal4(reimbursed4),
      outstandingAmount: formatDecimal4(outstanding4),
    },
    journal,
    attachments,
    approvals,
    auditEntries,
    controls: {
      makerCheckerBlocked: isMakerSameAsViewer,
      isCapitalAccount,
    },
    permissions: {
      canSubmit: Boolean(opts.canWrite) && ec.status === 'draft',
      canApprove: Boolean(opts.canWrite) && ec.status === 'submitted',
      canReject: Boolean(opts.canWrite) && ec.status === 'submitted',
      canReimburse: Boolean(opts.canReimburse) && ec.status === 'approved',
      canReadAudit: Boolean(opts.canReadAudit),
    },
  };
}
