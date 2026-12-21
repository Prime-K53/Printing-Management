import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import { stripTransportReserveFields } from '../../shared/transportReserveSanitizer.ts';

export interface InvoiceWorkspacePayment {
  id: number;
  paymentNumber: string;
  referenceNumber: string | null;
  paymentDate: string;
  paymentMethod: string;
  amount: string;
  allocatedAmount: string;
  unallocatedAmount: string;
  receiptNumber: string;
  status: 'posted' | 'voided';
  createdBy: string | null;
  createdAt: string | null;
  reversedAt: string | null;
  voidReason: string | null;
}

export interface InvoiceWorkspaceCredit {
  creditMemoId: number;
  creditNumber: string;
  creditDate: string;
  status: string;
  total: string;
  appliedAmount: string;
  appliedDate: string | null;
  memo: string | null;
}

export interface InvoiceWorkspaceDeposit {
  id: number;
  amount: string;
  sourceType: string;
  allocatedAt: string | null;
}

export interface InvoiceWorkspaceDeliveryLine {
  id: number;
  description: string;
  quantityDispatched: string;
  printingJobId: number | null;
}

export interface InvoiceWorkspaceDeliveryNote {
  id: number;
  deliveryNumber: string;
  status: string;
  dispatchDate: string;
  deliveredAt: string | null;
  recipientName: string | null;
  driverName: string | null;
  vehicleReg: string | null;
  deliveredBy: string | null;
  notes: string | null;
  lines: InvoiceWorkspaceDeliveryLine[];
}

export interface InvoiceWorkspaceProductionJob {
  id: number;
  jobNumber: string;
  title: string;
  jobType: string;
  status: string;
  pages: number;
  copies: number;
  printSide: string;
  orderedQty: string;
  qcApprovedQty: string;
  deliveredQty: string;
  invoicedQty: string;
  jobDate: string;
  notes: string | null;
  paperSpec: string | null;
  machineName: string | null;
  qcStatus: string | null;
  qcInspectedAt: string | null;
}

export interface InvoiceWorkspaceLine {
  id: number;
  lineOrder: number;
  description: string;
  quantity: string;
  rate: string;
  amount: string;
  taxable: boolean;
  itemId: number | null;
  variantId: number | null;
  variantName: string | null;
  unitCost: string;
  totalCost: string;
  deliveryNoteId: number | null;
  workOrderId: number | null;
  salesOrderLineId: number | null;
}

export interface InvoiceWorkspaceCustomer {
  id: number;
  customerCode: string;
  name: string;
  companyName: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  billingAddress: string | null;
  shippingAddress: string | null;
  terms: string | null;
  currencyCode: string;
  creditLimit: string | null;
  balance: string;
  accountRole: string;
  schoolParentCustomerId: number | null;
  schoolParentName: string | null;
  parentBillingAddress: string | null;
  departmentCode: string | null;
}

export interface InvoiceWorkspaceInvoice {
  id: number;
  invoiceNumber: string;
  customerId: number;
  customerName: string;
  customerCode: string;
  branchId: number | null;
  branchName: string | null;
  branchCode: string | null;
  branchAddress: string | null;
  branchPhone: string | null;
  invoiceDate: string;
  dueDate: string;
  terms: string | null;
  poNumber: string | null;
  status: string;
  isSalesReceipt: boolean;
  currencyCode: string;
  exchangeRate: string;
  subtotal: string;
  grossSubtotal: string;
  discountType: 'amount' | 'percent' | null;
  discountValue: string | null;
  discountAmount: string;
  otherCharges: string;
  referralDiscountAmount: string;
  taxRate: string;
  taxAmount: string;
  total: string;
  totalCost: string | null;
  grossProfit: string | null;
  amountPaid: string;
  balanceDue: string;
  foreignBalanceDue: string | null;
  depositAppliedAmount: string;
  writeOffAmount: string;
  writeOffReason: string | null;
  writeOffJournalId: number | null;
  disputedAt: string | null;
  disputeReason: string | null;
  notes: string | null;
  journalTxnId: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: string | null;
  createdByUsername: string | null;
  isOverdue: boolean;
  daysOverdue: number;
  paymentStatus: string;
  creditStatus: string;
  productionStatus: string;
  deliveryStatus: string;
  costDetailsIncluded: boolean;
}

export interface InvoiceWorkspace {
  invoice: InvoiceWorkspaceInvoice;
  totals: {
    subtotal: string;
    discounts: string;
    discountType: 'amount' | 'percent' | null;
    discountValue: string | null;
    tax: string;
    additionalCharges: string;
    total: string;
    postedPayments: string;
    allocatedDeposits: string;
    allocatedWalletCredits: string;
    creditNotes: string;
    adjustments: string;
    outstandingBalance: string;
  };
  customer: InvoiceWorkspaceCustomer;
  lines: InvoiceWorkspaceLine[];
  payments: InvoiceWorkspacePayment[];
  credits: InvoiceWorkspaceCredit[];
  deposits: InvoiceWorkspaceDeposit[];
  deliveryNotes: InvoiceWorkspaceDeliveryNote[];
  production: InvoiceWorkspaceProductionJob[];
  permissions: {
    costDetailsIncluded: boolean;
    canReadProduction: boolean;
    canReadAudit: boolean;
    canReadDelivery: boolean;
  };
}

function moneyStr(v: any): string {
  if (v === null || v === undefined) return '0.0000';
  return String(v);
}
export async function getInvoiceWorkspace(
  tx: Transaction,
  companyId: number,
  invoiceId: number,
  opts: { includeCosts?: boolean; includeProduction?: boolean; includeAudit?: boolean; includeDelivery?: boolean } = {}
): Promise<InvoiceWorkspace> {
  const includeCosts = Boolean(opts.includeCosts);
  const includeProduction = Boolean(opts.includeProduction);
  const includeDelivery = Boolean(opts.includeDelivery);

  const headerRes = await tx.query<any>(
    `SELECT i.id, i.company_id, i.invoice_number, i.customer_id, i.branch_id,
            i.invoice_date::text, i.due_date::text,
            i.terms_label, i.po_number, i.status, i.is_sales_receipt,
            i.currency_code, i.exchange_rate::text, i.foreign_balance_due::text,
            i.subtotal::text, COALESCE(i.gross_subtotal, i.subtotal)::text AS gross_subtotal,
            i.discount_type, i.discount_value::text AS discount_value,
            COALESCE(i.discount_amount, 0)::text AS discount_amount,
            COALESCE(i.other_charges, 0)::text AS other_charges,
            COALESCE(i.referral_discount_amount, 0)::text AS referral_discount_amount,
            i.tax_rate::text, i.tax_amount::text, i.total::text,
            i.total_cost::text, i.gross_profit::text, i.amount_paid::text, i.balance_due::text,
            COALESCE(i.deposit_applied_amount, 0)::text AS deposit_applied_amount,
            COALESCE(i.write_off_amount, 0)::text AS write_off_amount,
            i.write_off_reason, i.write_off_journal_id,
            i.disputed_at::text AS disputed_at, i.dispute_reason,
            i.journal_txn_id, i.notes, i.created_at::text, i.updated_at::text,
            c.customer_code, c.company_name, c.name AS contact_name, c.email, c.phone,
            c.billing_address, c.shipping_address, c.terms_label AS customer_terms, c.currency_code AS customer_currency,
            c.credit_limit::text AS credit_limit, c.balance::text AS customer_balance,
            c.account_role, COALESCE(c.school_parent_customer_id, c.parent_customer_id) AS school_parent_customer_id, c.department_code,
            p.company_name AS parent_account_name, p.billing_address AS parent_billing_address,
            cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone,
            jt.created_by AS created_by_id, ju.username AS created_by_username,
            (i.balance_due > 0 AND i.due_date < CURRENT_DATE) AS is_overdue,
            GREATEST(CURRENT_DATE - i.due_date, 0)::int AS days_overdue,
            CASE
              WHEN i.status = 'voided' THEN 'voided'
              WHEN i.balance_due = 0 AND i.total > 0 THEN 'paid'
              WHEN i.amount_paid > 0 THEN 'partial'
              ELSE 'unpaid'
            END AS payment_status,
            COALESCE((SELECT SUM(ca.amount) FROM credit_applications ca WHERE ca.company_id = i.company_id AND ca.invoice_id = i.id), 0)::text AS credit_total,
            COALESCE((SELECT SUM(cda.amount) FROM customer_deposit_allocations cda WHERE cda.company_id = i.company_id AND cda.invoice_id = i.id AND cda.source_type IN ('prepayment','deposit')), 0)::text AS deposit_total,
            COALESCE((SELECT SUM(cda.amount) FROM customer_deposit_allocations cda WHERE cda.company_id = i.company_id AND cda.invoice_id = i.id AND cda.source_type = 'wallet'), 0)::text AS wallet_total,
            COALESCE((SELECT SUM(pa.amount) FROM payment_allocations pa JOIN payments pm ON pm.company_id = pa.company_id AND pm.id = pa.payment_id WHERE pa.company_id = i.company_id AND pa.invoice_id = i.id AND pa.reversed_at IS NULL AND pm.is_voided = FALSE), 0)::text AS posted_payments,
            CASE WHEN EXISTS (SELECT 1 FROM printing_jobs pj WHERE pj.company_id = i.company_id AND pj.invoice_id = i.id) THEN 'in_production' ELSE 'none' END AS production_status,
            CASE WHEN EXISTS (SELECT 1 FROM delivery_notes dn WHERE dn.company_id = i.company_id AND dn.invoice_id = i.id AND dn.status <> 'cancelled') THEN 'has_delivery' ELSE 'none' END AS delivery_status,
            CASE
              WHEN COALESCE((SELECT SUM(ca.amount) FROM credit_applications ca WHERE ca.company_id = i.company_id AND ca.invoice_id = i.id), 0) > 0 THEN 'credited'
              ELSE 'none'
            END AS credit_status
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customer_branches cb ON cb.company_id = i.company_id AND cb.id = i.branch_id
       LEFT JOIN journal_transactions jt ON jt.company_id = i.company_id AND jt.id = i.journal_txn_id
       LEFT JOIN users ju ON ju.id = jt.created_by
      WHERE i.company_id = $1 AND i.id = $2`,
    [companyId, invoiceId]
  );

  if (headerRes.rows.length === 0) {
    throw new AccountingError(404, 'Invoice not found in active company', 'INVOICE_NOT_FOUND');
  }
  const r = headerRes.rows[0];

  const linesRes = await tx.query<any>(
    `SELECT id, invoice_id, line_order, item_id, variant_id, variant_name, description,
            quantity::text, rate::text, amount::text, unit_cost::text, total_cost::text, taxable,
            delivery_note_id, work_order_id, sales_order_line_id
       FROM invoice_lines
      WHERE company_id = $1 AND invoice_id = $2
      ORDER BY line_order ASC, id ASC`,
    [companyId, invoiceId]
  );

  const paymentsRes = await tx.query<any>(
    `SELECT p.id, p.payment_number, p.payment_date::text, p.payment_method, p.reference_number,
            p.amount::text, p.is_voided, p.journal_txn_id, p.created_at::text,
            pa.amount::text AS allocated_amount,
            (p.amount - COALESCE((SELECT SUM(pa2.amount) FROM payment_allocations pa2 WHERE pa2.company_id = p.company_id AND pa2.payment_id = p.id AND pa2.reversed_at IS NULL), 0))::text AS unallocated_amount,
            jt.created_by AS created_by_id, ju.username AS created_by_username,
            (SELECT jt2.created_at::text FROM journal_transactions jt2 WHERE jt2.company_id = p.company_id AND jt2.reverses_transaction_id = p.journal_txn_id LIMIT 1) AS reversed_at,
            (SELECT jt2.memo FROM journal_transactions jt2 WHERE jt2.company_id = p.company_id AND jt2.reverses_transaction_id = p.journal_txn_id LIMIT 1) AS reversal_memo
       FROM payment_allocations pa
       JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
       LEFT JOIN journal_transactions jt ON jt.company_id = p.company_id AND jt.id = p.journal_txn_id
       LEFT JOIN users ju ON ju.id = jt.created_by
      WHERE pa.company_id = $1 AND pa.invoice_id = $2
        AND pa.reversed_at IS NULL
      ORDER BY p.payment_date DESC, p.id DESC`,
    [companyId, invoiceId]
  );

  const creditsRes = await tx.query<any>(
    `SELECT cm.id AS credit_memo_id, cm.credit_number, cm.credit_date::text, cm.status,
            cm.total::text, cm.memo, cm.journal_txn_id,
            ca.amount::text AS applied_amount, ca.applied_date::text
       FROM credit_applications ca
       JOIN credit_memos cm ON cm.company_id = ca.company_id AND cm.id = ca.credit_memo_id
      WHERE ca.company_id = $1 AND ca.invoice_id = $2
      ORDER BY ca.applied_date DESC, ca.id DESC`,
    [companyId, invoiceId]
  );

  const depositsRes = await tx.query<any>(
    `SELECT id, amount::text, source_type, allocated_at::text
       FROM customer_deposit_allocations
      WHERE company_id = $1 AND invoice_id = $2
      ORDER BY allocated_at DESC, id DESC`,
    [companyId, invoiceId]
  );
  let deliveryNotes: InvoiceWorkspaceDeliveryNote[] = [];
  if (includeDelivery) {
    const dnRes = await tx.query<any>(
      `SELECT dn.id, dn.delivery_number, dn.status, dn.dispatch_date::text, dn.delivered_at::text,
              dn.recipient_name, dn.driver_name, dn.vehicle_reg, dn.notes,
              u.username AS delivered_by
         FROM delivery_notes dn
         LEFT JOIN users u ON u.id = dn.delivered_by
        WHERE dn.company_id = $1 AND dn.invoice_id = $2 AND dn.status <> 'cancelled'
        ORDER BY dn.dispatch_date DESC, dn.id DESC`,
      [companyId, invoiceId]
    );
    const dnIds = dnRes.rows.map((x: any) => Number(x.id));
    const linesByDn = new Map<number, InvoiceWorkspaceDeliveryLine[]>();
    if (dnIds.length > 0) {
      const dnlRes = await tx.query<any>(
        `SELECT id, delivery_note_id, description, quantity_dispatched::text, printing_job_id
           FROM delivery_note_lines
          WHERE company_id = $1 AND delivery_note_id = ANY($2::BIGINT[])
          ORDER BY id ASC`,
        [companyId, dnIds]
      );
      for (const l of dnlRes.rows) {
        const id = Number(l.delivery_note_id);
        const list = linesByDn.get(id) ?? [];
        list.push({
          id: Number(l.id),
          description: l.description,
          quantityDispatched: moneyStr(l.quantity_dispatched),
          printingJobId: l.printing_job_id !== null ? Number(l.printing_job_id) : null,
        });
        linesByDn.set(id, list);
      }
    }
    deliveryNotes = dnRes.rows.map((d: any) => ({
      id: Number(d.id),
      deliveryNumber: d.delivery_number,
      status: d.status,
      dispatchDate: d.dispatch_date,
      deliveredAt: d.delivered_at,
      recipientName: d.recipient_name,
      driverName: d.driver_name,
      vehicleReg: d.vehicle_reg,
      deliveredBy: d.delivered_by,
      notes: d.notes,
      lines: linesByDn.get(Number(d.id)) ?? [],
    }));
  }

  let production: InvoiceWorkspaceProductionJob[] = [];
  if (includeProduction) {
    const pjRes = await tx.query<any>(
      `SELECT pj.id, pj.job_number, pj.title, pj.job_type, pj.status, pj.pages, pj.copies, pj.print_side,
              pj.ordered_qty::text, pj.qc_approved_qty::text, pj.delivered_qty::text, pj.invoiced_qty::text,
              pj.job_date::text, pj.notes,
              ps.spec_code, ps.name AS paper_name, ps.size_code, ps.gsm, ps.finish,
              pm.name AS machine_name,
              (SELECT q.disposition FROM quality_control_inspections q WHERE q.company_id = pj.company_id AND q.printing_job_id = pj.id ORDER BY q.inspected_at DESC LIMIT 1) AS qc_status,
              (SELECT q.inspected_at::text FROM quality_control_inspections q WHERE q.company_id = pj.company_id AND q.printing_job_id = pj.id ORDER BY q.inspected_at DESC LIMIT 1) AS qc_inspected_at
         FROM printing_jobs pj
         LEFT JOIN paper_specifications ps ON ps.company_id = pj.company_id AND ps.id = pj.paper_spec_id
         LEFT JOIN printing_machines pm ON pm.company_id = pj.company_id AND pm.id = pj.machine_id
        WHERE pj.company_id = $1 AND pj.invoice_id = $2
        ORDER BY pj.job_date DESC, pj.id DESC`,
      [companyId, invoiceId]
    );
    production = pjRes.rows.map((p: any) => ({
      id: Number(p.id),
      jobNumber: p.job_number,
      title: p.title,
      jobType: p.job_type,
      status: p.status,
      pages: Number(p.pages || 0),
      copies: Number(p.copies || 0),
      printSide: p.print_side,
      orderedQty: moneyStr(p.ordered_qty),
      qcApprovedQty: moneyStr(p.qc_approved_qty),
      deliveredQty: moneyStr(p.delivered_qty),
      invoicedQty: moneyStr(p.invoiced_qty),
      jobDate: p.job_date,
      notes: p.notes,
      paperSpec: p.spec_code
        ? `${p.spec_code} — ${p.paper_name || ''} (${p.size_code}, ${p.gsm}gsm, ${p.finish})`.trim()
        : null,
      machineName: p.machine_name,
      qcStatus: p.qc_status,
      qcInspectedAt: p.qc_inspected_at,
    }));
  }

  const postedPayments = moneyStr(r.posted_payments);
  const depositTotal = moneyStr(r.deposit_total);
  const walletTotal = moneyStr(r.wallet_total);
  const creditTotal = moneyStr(r.credit_total);
  const writeOff = moneyStr(r.write_off_amount);

  const invoice: InvoiceWorkspaceInvoice = {
    id: Number(r.id),
    invoiceNumber: r.invoice_number,
    customerId: Number(r.customer_id),
    customerName: r.company_name || r.contact_name || '',
    customerCode: r.customer_code,
    branchId: r.branch_id !== null && r.branch_id !== undefined ? Number(r.branch_id) : null,
    branchName: r.branch_name || null,
    branchCode: r.branch_code || null,
    branchAddress: r.branch_address || null,
    branchPhone: r.branch_phone || null,
    invoiceDate: r.invoice_date,
    dueDate: r.due_date,
    terms: r.terms_label,
    poNumber: r.po_number,
    status: r.status,
    isSalesReceipt: Boolean(r.is_sales_receipt),
    currencyCode: r.currency_code,
    exchangeRate: moneyStr(r.exchange_rate),
    subtotal: moneyStr(r.subtotal),
    grossSubtotal: moneyStr(r.gross_subtotal),
    discountType: (r.discount_type as 'amount' | 'percent' | null) ?? null,
    discountValue: r.discount_value != null ? String(r.discount_value) : null,
    discountAmount: moneyStr(r.discount_amount),
    otherCharges: moneyStr(r.other_charges),
    referralDiscountAmount: moneyStr(r.referral_discount_amount),
    taxRate: moneyStr(r.tax_rate),
    taxAmount: moneyStr(r.tax_amount),
    total: moneyStr(r.total),
    totalCost: includeCosts ? moneyStr(r.total_cost) : null,
    grossProfit: includeCosts ? moneyStr(r.gross_profit) : null,
    amountPaid: moneyStr(r.amount_paid),
    balanceDue: moneyStr(r.balance_due),
    foreignBalanceDue: r.foreign_balance_due != null ? moneyStr(r.foreign_balance_due) : null,
    depositAppliedAmount: moneyStr(r.deposit_applied_amount),
    writeOffAmount: writeOff,
    writeOffReason: r.write_off_reason,
    writeOffJournalId: r.write_off_journal_id !== null ? Number(r.write_off_journal_id) : null,
    disputedAt: r.disputed_at,
    disputeReason: r.dispute_reason,
    notes: r.notes,
    journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    createdBy: r.created_by_id !== null ? String(r.created_by_id) : null,
    createdByUsername: r.created_by_username,
    isOverdue: Boolean(r.is_overdue),
    daysOverdue: Number(r.days_overdue || 0),
    paymentStatus: r.payment_status,
    creditStatus: r.credit_status,
    productionStatus: r.production_status,
    deliveryStatus: r.delivery_status,
    costDetailsIncluded: includeCosts,
  };

  const customer: InvoiceWorkspaceCustomer = {
    id: Number(r.customer_id),
    customerCode: r.customer_code,
    name: r.company_name || r.contact_name || '',
    companyName: r.company_name,
    contactName: r.contact_name,
    email: r.email,
    phone: r.phone,
    billingAddress: r.billing_address,
    shippingAddress: r.shipping_address,
    terms: r.customer_terms,
    currencyCode: r.customer_currency,
    creditLimit: r.credit_limit,
    balance: moneyStr(r.customer_balance),
    accountRole: r.account_role,
    schoolParentCustomerId: r.school_parent_customer_id !== null ? Number(r.school_parent_customer_id) : null,
    schoolParentName: r.parent_account_name,
    parentBillingAddress: r.parent_billing_address || null,
    departmentCode: r.department_code,
  };

  const lines: InvoiceWorkspaceLine[] = linesRes.rows.map((l: any) => ({
    id: Number(l.id),
    lineOrder: Number(l.line_order),
    description: l.description,
    quantity: moneyStr(l.quantity),
    rate: moneyStr(l.rate),
    amount: moneyStr(l.amount),
    taxable: Boolean(l.taxable),
    itemId: l.item_id !== null ? Number(l.item_id) : null,
    variantId: l.variant_id !== null ? Number(l.variant_id) : null,
    variantName: l.variant_name,
    unitCost: includeCosts ? moneyStr(l.unit_cost) : '0.0000',
    totalCost: includeCosts ? moneyStr(l.total_cost) : '0.0000',
    deliveryNoteId: l.delivery_note_id !== null ? Number(l.delivery_note_id) : null,
    workOrderId: l.work_order_id !== null ? Number(l.work_order_id) : null,
    salesOrderLineId: l.sales_order_line_id !== null ? Number(l.sales_order_line_id) : null,
  }));

  const payments: InvoiceWorkspacePayment[] = paymentsRes.rows.map((p: any) => ({
    id: Number(p.id),
    paymentNumber: p.payment_number,
    referenceNumber: p.reference_number,
    paymentDate: p.payment_date,
    paymentMethod: p.payment_method,
    amount: moneyStr(p.amount),
    allocatedAmount: moneyStr(p.allocated_amount),
    unallocatedAmount: moneyStr(p.unallocated_amount),
    receiptNumber: p.payment_number,
    status: p.is_voided ? 'voided' : 'posted',
    createdBy: p.created_by_username,
    createdAt: p.created_at,
    reversedAt: p.reversed_at,
    voidReason: p.reversal_memo,
  }));

  const credits: InvoiceWorkspaceCredit[] = creditsRes.rows.map((c: any) => ({
    creditMemoId: Number(c.credit_memo_id),
    creditNumber: c.credit_number,
    creditDate: c.credit_date,
    status: c.status,
    total: moneyStr(c.total),
    appliedAmount: moneyStr(c.applied_amount),
    appliedDate: c.applied_date,
    memo: c.memo,
  }));

  const deposits: InvoiceWorkspaceDeposit[] = depositsRes.rows.map((d: any) => ({
    id: Number(d.id),
    amount: moneyStr(d.amount),
    sourceType: d.source_type,
    allocatedAt: d.allocated_at,
  }));

  const hasDiscountOrCharges = Number(r.discount_amount || 0) > 0 || Number(r.other_charges || 0) > 0;
  const totals = {
    subtotal: hasDiscountOrCharges ? moneyStr(r.gross_subtotal) : moneyStr(r.subtotal),
    discounts: moneyStr(r.discount_amount),
    discountType: (r.discount_type as 'amount' | 'percent' | null) ?? null,
    discountValue: r.discount_value != null ? String(r.discount_value) : null,
    tax: moneyStr(r.tax_amount),
    additionalCharges: moneyStr(r.other_charges),
    total: moneyStr(r.total),
    postedPayments: postedPayments,
    allocatedDeposits: depositTotal,
    allocatedWalletCredits: walletTotal,
    creditNotes: creditTotal,
    adjustments: writeOff,
    outstandingBalance: moneyStr(r.balance_due),
  };

  return stripTransportReserveFields({
    invoice,
    totals,
    customer,
    lines,
    payments,
    credits,
    deposits,
    deliveryNotes,
    production,
    permissions: {
      costDetailsIncluded: includeCosts,
      canReadProduction: includeProduction,
      canReadAudit: Boolean(opts.includeAudit),
      canReadDelivery: includeDelivery,
    },
  });
}
