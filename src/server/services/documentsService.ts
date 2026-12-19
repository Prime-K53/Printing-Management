import fs from 'fs';
import path from 'path';
import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import {
  createCustomer,
  createInvoiceOrSalesReceipt,
  getInvoiceById,
  InvoiceLineInput,
  listInvoices,
} from './salesService.ts';
import {
  deliverExamPaper,
  getContractCompletionReceiptPayload,
  linkExamPapersToInvoice,
} from './printingRecordsService.ts';
import { linkQuickPrintJobToInvoice } from './productionService.ts';
import { extractBranchNameFromNotes } from './customerService.ts';
import { stripTransportReserveFields } from '../../shared/transportReserveSanitizer.ts';

async function resolveFallbackBranch(
  tx: Transaction,
  companyId: number,
  customerId: number | null | undefined,
  existingBranchName: string | null | undefined,
  existingBranchCode: string | null | undefined,
  existingBranchAddress: string | null | undefined,
  existingBranchPhone: string | null | undefined,
  existingBranchId: number | null | undefined,
  notesText?: string | null
) {
  if (existingBranchName) {
    return {
      branchId: existingBranchId ?? undefined,
      branchName: existingBranchName,
      branchCode: existingBranchCode ?? undefined,
      branchAddress: existingBranchAddress ?? undefined,
      branchPhone: existingBranchPhone ?? undefined,
    };
  }
  const noteName = extractBranchNameFromNotes(notesText);
  if (!noteName) {
    return {
      branchId: existingBranchId ?? undefined,
      branchName: undefined,
      branchCode: existingBranchCode ?? undefined,
      branchAddress: undefined,
      branchPhone: undefined,
    };
  }
  if (customerId) {
    const bRes = await tx.query<any>(
      `SELECT id, branch_name, branch_code, address, phone
         FROM customer_branches
        WHERE company_id = $1 AND customer_id = $2 AND LOWER(branch_name) = LOWER($3)
        LIMIT 1`,
      [companyId, customerId, noteName]
    );
    if (bRes.rows.length > 0) {
      const b = bRes.rows[0];
      return {
        branchId: Number(b.id),
        branchName: b.branch_name || noteName,
        branchCode: b.branch_code || undefined,
        branchAddress: b.address || undefined,
        branchPhone: b.phone || undefined,
      };
    }
  }
  return {
    branchId: existingBranchId ?? undefined,
    branchName: noteName,
    branchCode: undefined,
    branchAddress: undefined,
    branchPhone: undefined,
  };
}

export type UnifiedDocumentKind =
  | 'invoice'
  | 'examination_invoice'
  | 'sales_receipt'
  | 'pos_receipt'
  | 'estimate'
  | 'quote'
  | 'sales_order'
  | 'delivery_note'
  | 'credit_memo'
  | 'payment_receipt'
  | 'bill'
  | 'purchase_order'
  | 'purchase_requisition'
  | 'goods_receipt'
  | 'vendor_credit'
  | 'supplier_payment'
  | 'ap_payment_run'
  | 'customer_statement'
  | 'vendor_statement'
  | 'expense_claim'
  | 'journal_entry'
  | 'fiscal_report'
  | 'inventory_adjustment'
  | 'inventory_transfer'
  | 'stocktake'
  | 'work_order'
  | 'bom'
  | 'qc_inspection'
  | 'dispatch_schedule'
  | 'contract'
  | 'printing_contract'
  | 'contract_schedule'
  | 'contract_completion_receipt'
  | 'exam_batch'
  | 'printing_job'
  | 'attachment';

export type UnifiedDocumentCategory =
  | 'sales'
  | 'quotes'
  | 'contracts_exams'
  | 'purchasing'
  | 'files';

export interface UnifiedDocumentRecord {
  uid: string;
  id: number;
  kind: UnifiedDocumentKind;
  category: UnifiedDocumentCategory;
  documentNumber: string;
  title: string;
  counterpartyName: string;
  counterpartyId: number | null;
  documentDate: string;
  dueDate: string | null;
  status: string;
  amount: number;
  balanceDue: number | null;
  currencyCode: string;
  journalTxnId: number | null;
  linkedInvoiceId: number | null;
  linkedInvoiceNumber: string | null;
  canGenerateInvoice: boolean;
  fileInfo?: {
    attachmentId: number;
    storedFileId: number;
    originalName: string;
    contentType: string;
    sizeBytes: number;
    entityType: string;
    entityId: number;
    sha256Hex: string;
    uploadedByUsername: string | null;
  };
  notes: string;
  source: 'postgres';
}

export interface ListDocumentsOptions {
  category?: string;
  kind?: string;
  search?: string;
  includeCosts?: boolean;
  canReadBills?: boolean;
  limit?: number;
  offset?: number;
}

/** Malawi Kwacha is the application default when a company has no currency. */
const DEFAULT_BASE_CURRENCY = 'MWK';

async function getCompanyBaseCurrency(tx: Transaction, companyId: number): Promise<string> {
  const res = await tx.query<{ base_currency: string | null }>(
    `SELECT base_currency FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const code = String(res.rows[0]?.base_currency || '').trim().toUpperCase();
  return code || DEFAULT_BASE_CURRENCY;
}

export async function listAttachments(
  tx: Transaction,
  companyId: number,
  filters: { entityType?: string; entityId?: number } = {}
) {
  const conds = ['a.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (filters.entityType) {
    conds.push(`a.entity_type = $${idx++}`);
    params.push(filters.entityType);
  }
  if (filters.entityId && Number.isInteger(filters.entityId)) {
    conds.push(`a.entity_id = $${idx++}`);
    params.push(filters.entityId);
  }

  const res = await tx.query<{
    attachment_id: number;
    stored_file_id: number;
    entity_type: string;
    entity_id: number;
    notes: string | null;
    created_at: string;
    original_name: string;
    content_type: string;
    size_bytes: string;
    sha256_hex: string;
    uploaded_by: string | null;
  }>(
    `SELECT a.id AS attachment_id,
            a.stored_file_id,
            a.entity_type,
            a.entity_id,
            a.notes,
            a.created_at::text,
            f.original_name,
            f.content_type,
            f.size_bytes::text,
            f.sha256_hex,
            u.username AS uploaded_by
       FROM attachments a
       JOIN stored_files f ON f.company_id = a.company_id AND f.id = a.stored_file_id
       LEFT JOIN users u ON u.id = f.created_by
      WHERE ${conds.join(' AND ')}
      ORDER BY a.created_at DESC, a.id DESC`,
    params
  );

  return res.rows.map(r => ({
    attachmentId: Number(r.attachment_id),
    storedFileId: Number(r.stored_file_id),
    entityType: r.entity_type,
    entityId: Number(r.entity_id),
    notes: r.notes || '',
    createdAt: r.created_at,
    originalName: r.original_name,
    contentType: r.content_type,
    sizeBytes: Number(r.size_bytes),
    sha256Hex: r.sha256_hex,
    uploadedByUsername: r.uploaded_by,
  }));
}

export async function getAttachmentForServing(
  tx: Transaction,
  companyId: number,
  attachmentId: number
) {
  const r = await tx.query<{
    id: number;
    company_id: number;
    stored_file_id: number;
    original_name: string;
    content_type: string;
    size_bytes: string;
    sha256_hex: string;
    storage_key: string;
    entity_type: string;
    entity_id: number;
    notes: string | null;
    created_at: string;
  }>(
    `SELECT a.id, a.company_id, a.stored_file_id, f.original_name, f.content_type,
            f.size_bytes::text, f.sha256_hex, f.storage_key, a.entity_type, a.entity_id,
            a.notes, a.created_at::text
       FROM attachments a
       JOIN stored_files f ON f.company_id = a.company_id AND f.id = a.stored_file_id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, attachmentId]
  );
  return r.rows[0] || null;
}

export async function deleteAttachmentRecord(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  attachmentId: number,
  attachmentsDir: string
) {
  const existing = await getAttachmentForServing(tx, companyId, attachmentId);
  if (!existing) {
    throw new AccountingError(404, 'Attachment not found in active company', 'ATTACHMENT_NOT_FOUND');
  }

  await tx.query(`DELETE FROM attachments WHERE company_id = $1 AND id = $2`, [
    companyId,
    attachmentId,
  ]);

  const refCountRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM attachments WHERE company_id = $1 AND stored_file_id = $2`,
    [companyId, Number(existing.stored_file_id)]
  );
  const remainingRefs = Number(refCountRes.rows[0]?.cnt || 0);
  if (remainingRefs === 0) {
    await tx.query(`DELETE FROM stored_files WHERE company_id = $1 AND id = $2`, [
      companyId,
      Number(existing.stored_file_id),
    ]);
    const filePath = path.join(
      attachmentsDir,
      `company_${companyId}`,
      path.basename(existing.storage_key)
    );
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ATTACHMENT_DELETED',
    tableName: 'attachments',
    recordId: attachmentId,
    oldValues: {
      originalName: existing.original_name,
      entityType: existing.entity_type,
      entityId: Number(existing.entity_id),
    },
  });

  return { deleted: true, attachmentId };
}

export async function listCompanyDocuments(
  tx: Transaction,
  companyId: number,
  options: ListDocumentsOptions = {}
) {
  const documents: UnifiedDocumentRecord[] = [];
  const baseCurrency = await getCompanyBaseCurrency(tx, companyId);

  // 1. Invoices & Sales Receipts
  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    customer_id: number;
    customer_name: string;
    invoice_date: string;
    due_date: string;
    status: string;
    is_sales_receipt: boolean;
    currency_code: string;
    total: string;
    balance_due: string;
    journal_txn_id: number | null;
    notes: string | null;
  }>(
    `SELECT i.id, i.invoice_number, i.customer_id, c.company_name AS customer_name,
            i.invoice_date::text, i.due_date::text, i.status, i.is_sales_receipt,
            i.currency_code, i.total::text, i.balance_due::text, i.journal_txn_id, i.notes
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
      WHERE i.company_id = $1
      ORDER BY i.invoice_date DESC, i.id DESC`,
    [companyId]
  );

  for (const r of invRes.rows) {
    const kind: UnifiedDocumentKind = r.is_sales_receipt ? 'sales_receipt' : 'invoice';
    documents.push({
      uid: `${kind}-${r.id}`,
      id: Number(r.id),
      kind,
      category: 'sales',
      documentNumber: r.invoice_number,
      title: r.is_sales_receipt ? `Sales Receipt ${r.invoice_number}` : `Invoice ${r.invoice_number}`,
      counterpartyName: r.customer_name,
      counterpartyId: Number(r.customer_id),
      documentDate: r.invoice_date,
      dueDate: r.due_date,
      status: r.status,
      amount: toMoneyNumber(parseDecimal4(r.total)),
      balanceDue: toMoneyNumber(parseDecimal4(r.balance_due)),
      currencyCode: r.currency_code || baseCurrency,
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      linkedInvoiceId: Number(r.id),
      linkedInvoiceNumber: r.invoice_number,
      canGenerateInvoice: false,
      notes: r.notes || '',
      source: 'postgres',
    });
  }

  // 2. Quotes / Quotations (canonical)
  const qRes = await tx.query<{
    id: number;
    quote_number: string;
    customer_id: number;
    customer_name: string;
    created_at: string;
    valid_until: string | null;
    status: string;
    total: string;
    notes: string | null;
  }>(
    `SELECT q.id, q.quote_number, q.customer_id, c.company_name AS customer_name,
            q.created_at::text, q.valid_until::text, q.status, q.total::text, q.notes
       FROM quotes q
       JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
      WHERE q.company_id = $1
      ORDER BY q.created_at DESC, q.id DESC`,
    [companyId]
  );

  for (const r of qRes.rows) {
    documents.push({
      uid: `quote-${r.id}`,
      id: Number(r.id),
      kind: 'quote',
      category: 'quotes',
      documentNumber: r.quote_number,
      title: `Quotation ${r.quote_number}`,
      counterpartyName: r.customer_name,
      counterpartyId: Number(r.customer_id),
      documentDate: String(r.created_at || '').slice(0, 10),
      dueDate: r.valid_until,
      status: r.status,
      amount: toMoneyNumber(parseDecimal4(r.total)),
      balanceDue: null,
      currencyCode: baseCurrency,
      journalTxnId: null,
      linkedInvoiceId: null,
      linkedInvoiceNumber: null,
      canGenerateInvoice: ['sent', 'accepted'].includes(r.status),
      notes: r.notes || '',
      source: 'postgres',
    });
  }

  // 3. Credit Memos
  const cmRes = await tx.query<{
    id: number;
    credit_number: string;
    customer_id: number;
    customer_name: string;
    credit_date: string;
    status: string;
    total: string;
    remaining_credit: string;
    journal_txn_id: number | null;
    memo: string | null;
  }>(
    `SELECT cm.id, cm.credit_number, cm.customer_id, c.company_name AS customer_name,
            cm.credit_date::text, cm.status, cm.total::text, cm.remaining_credit::text,
            cm.journal_txn_id, cm.memo
       FROM credit_memos cm
       JOIN customers c ON c.company_id = cm.company_id AND c.id = cm.customer_id
      WHERE cm.company_id = $1
      ORDER BY cm.credit_date DESC, cm.id DESC`,
    [companyId]
  );

  for (const r of cmRes.rows) {
    documents.push({
      uid: `credit_memo-${r.id}`,
      id: Number(r.id),
      kind: 'credit_memo',
      category: 'sales',
      documentNumber: r.credit_number,
      title: `Credit Memo ${r.credit_number}`,
      counterpartyName: r.customer_name,
      counterpartyId: Number(r.customer_id),
      documentDate: r.credit_date,
      dueDate: null,
      status: r.status,
      amount: toMoneyNumber(parseDecimal4(r.total)),
      balanceDue: toMoneyNumber(parseDecimal4(r.remaining_credit)),
      currencyCode: baseCurrency,
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      linkedInvoiceId: null,
      linkedInvoiceNumber: null,
      canGenerateInvoice: false,
      notes: r.memo || '',
      source: 'postgres',
    });
  }

  // 4. Customer Payment Receipts
  const pmtRes = await tx.query<{
    id: number;
    payment_number: string;
    customer_id: number;
    customer_name: string;
    payment_date: string;
    amount: string;
    payment_method: string;
    is_voided: boolean;
    journal_txn_id: number | null;
    memo: string | null;
  }>(
    `SELECT p.id, p.payment_number, p.customer_id, c.company_name AS customer_name,
            p.payment_date::text, p.amount::text, p.payment_method, p.is_voided,
            p.journal_txn_id, p.memo
       FROM payments p
       JOIN customers c ON c.company_id = p.company_id AND c.id = p.customer_id
      WHERE p.company_id = $1
      ORDER BY p.payment_date DESC, p.id DESC`,
    [companyId]
  );

  for (const r of pmtRes.rows) {
    documents.push({
      uid: `payment_receipt-${r.id}`,
      id: Number(r.id),
      kind: 'payment_receipt',
      category: 'sales',
      documentNumber: r.payment_number,
      title: `Payment Receipt ${r.payment_number} (${r.payment_method})`,
      counterpartyName: r.customer_name,
      counterpartyId: Number(r.customer_id),
      documentDate: r.payment_date,
      dueDate: null,
      status: r.is_voided ? 'voided' : 'posted',
      amount: toMoneyNumber(parseDecimal4(r.amount)),
      balanceDue: null,
      currencyCode: baseCurrency,
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      linkedInvoiceId: null,
      linkedInvoiceNumber: null,
      canGenerateInvoice: false,
      notes: r.memo || '',
      source: 'postgres',
    });
  }

  // 5. Vendor Bills & Purchase Orders (RBAC-checked)
  if (options.canReadBills !== false) {
    const billRes = await tx.query<{
      id: number;
      bill_number: string;
      vendor_id: number;
      vendor_name: string;
      bill_date: string;
      due_date: string;
      status: string;
      currency_code: string;
      total: string;
      balance_due: string;
      journal_txn_id: number | null;
      memo: string | null;
    }>(
      `SELECT b.id, b.bill_number, b.vendor_id, v.company_name AS vendor_name,
              b.bill_date::text, b.due_date::text, b.status, b.currency_code,
              b.total::text, b.balance_due::text, b.journal_txn_id, b.memo
         FROM bills b
         JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
        WHERE b.company_id = $1
        ORDER BY b.bill_date DESC, b.id DESC`,
      [companyId]
    );
    for (const r of billRes.rows) {
      documents.push({
        uid: `bill-${r.id}`,
        id: Number(r.id),
        kind: 'bill',
        category: 'purchasing',
        documentNumber: r.bill_number,
        title: `Vendor Bill ${r.bill_number}`,
        counterpartyName: r.vendor_name,
        counterpartyId: Number(r.vendor_id),
        documentDate: r.bill_date,
        dueDate: r.due_date,
        status: r.status,
        amount: toMoneyNumber(parseDecimal4(r.total)),
        balanceDue: toMoneyNumber(parseDecimal4(r.balance_due)),
        currencyCode: r.currency_code || baseCurrency,
        journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
        linkedInvoiceId: null,
        linkedInvoiceNumber: null,
        canGenerateInvoice: false,
        notes: r.memo || '',
        source: 'postgres',
      });
    }

    const poRes = await tx.query<{
      id: number;
      po_number: string;
      vendor_id: number;
      vendor_name: string;
      po_date: string;
      expected_date: string | null;
      status: string;
      total: string;
      notes: string | null;
    }>(
      `SELECT po.id, po.po_number, po.vendor_id, v.company_name AS vendor_name,
              po.po_date::text, po.expected_date::text, po.status, po.total::text, po.notes
         FROM purchase_orders po
         JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
        WHERE po.company_id = $1
        ORDER BY po.po_date DESC, po.id DESC`,
      [companyId]
    );
    for (const r of poRes.rows) {
      documents.push({
        uid: `purchase_order-${r.id}`,
        id: Number(r.id),
        kind: 'purchase_order',
        category: 'purchasing',
        documentNumber: r.po_number,
        title: `Purchase Order ${r.po_number}`,
        counterpartyName: r.vendor_name,
        counterpartyId: Number(r.vendor_id),
        documentDate: r.po_date,
        dueDate: r.expected_date,
        status: r.status,
        amount: toMoneyNumber(parseDecimal4(r.total)),
        balanceDue: null,
        currencyCode: baseCurrency,
        journalTxnId: null,
        linkedInvoiceId: null,
        linkedInvoiceNumber: null,
        canGenerateInvoice: false,
        notes: r.notes || '',
        source: 'postgres',
      });
    }
  }

  // 6. Printing Contracts
  const ctrRes = await tx.query<{
    id: number;
    contract_number: string;
    school_customer_id: number;
    school_name: string;
    title: string;
    start_date: string;
    end_date: string;
    status: string;
    total_prepaid_amount: string;
    remaining_balance: string;
    deposit_journal_txn_id: number | null;
    notes: string | null;
  }>(
    `SELECT pc.id, pc.contract_number, pc.school_customer_id, c.company_name AS school_name,
            pc.title, pc.start_date::text, pc.end_date::text, pc.status,
            pc.total_prepaid_amount::text, pc.remaining_balance::text,
            pc.deposit_journal_txn_id, pc.notes
       FROM printing_contracts pc
       JOIN customers c ON c.company_id = pc.company_id AND c.id = pc.school_customer_id
      WHERE pc.company_id = $1
      ORDER BY pc.start_date DESC, pc.id DESC`,
    [companyId]
  );
  for (const r of ctrRes.rows) {
    documents.push({
      uid: `contract-${r.id}`,
      id: Number(r.id),
      kind: 'contract',
      category: 'contracts_exams',
      documentNumber: r.contract_number,
      title: r.title,
      counterpartyName: r.school_name,
      counterpartyId: Number(r.school_customer_id),
      documentDate: r.start_date,
      dueDate: r.end_date,
      status: r.status,
      amount: toMoneyNumber(parseDecimal4(r.total_prepaid_amount)),
      balanceDue: toMoneyNumber(parseDecimal4(r.remaining_balance)),
      currencyCode: baseCurrency,
      journalTxnId: r.deposit_journal_txn_id !== null ? Number(r.deposit_journal_txn_id) : null,
      linkedInvoiceId: null,
      linkedInvoiceNumber: null,
      canGenerateInvoice: r.status === 'active',
      notes: r.notes || '',
      source: 'postgres',
    });
  }

  // 7. Examination Batches
  const examRes = await tx.query<{
    id: number;
    school_customer_id: number;
    school_name: string;
    assessment_name: string;
    class_name: string;
    learners_count: number;
    class_revenue: string;
    invoice_id: number | null;
    invoice_number: string | null;
    created_at: string;
    delivered_count: string;
    eligible_for_invoice: boolean;
  }>(
    `SELECT eb.id, eb.school_customer_id, c.company_name AS school_name,
            eb.assessment_name, eb.class_name, eb.learners_count,
            eb.class_revenue::text, eb.invoice_id, inv.invoice_number,
            eb.created_at::date::text AS created_at,
            (SELECT COUNT(*)::text FROM exam_papers p
              WHERE p.company_id = eb.company_id AND p.batch_id = eb.id
                AND p.status = 'delivered') AS delivered_count,
            (
              EXISTS (SELECT 1 FROM exam_papers p
                       WHERE p.company_id = eb.company_id AND p.batch_id = eb.id
                         AND p.status = 'delivered')
              AND NOT EXISTS (SELECT 1 FROM exam_papers p
                               WHERE p.company_id = eb.company_id AND p.batch_id = eb.id
                                 AND p.status NOT IN ('delivered', 'invoiced'))
            ) AS eligible_for_invoice
       FROM exam_assessment_batches eb
       JOIN customers c ON c.company_id = eb.company_id AND c.id = eb.school_customer_id
       LEFT JOIN invoices inv ON inv.company_id = eb.company_id AND inv.id = eb.invoice_id
      WHERE eb.company_id = $1
      ORDER BY eb.id DESC`,
    [companyId]
  );
  for (const r of examRes.rows) {
    documents.push({
      uid: `exam_batch-${r.id}`,
      id: Number(r.id),
      kind: 'exam_batch',
      category: 'contracts_exams',
      documentNumber: `EXM-BATCH-${r.id}`,
      title: `${r.assessment_name} — ${r.class_name} (${r.learners_count} learners)`,
      counterpartyName: r.school_name,
      counterpartyId: Number(r.school_customer_id),
      documentDate: r.created_at,
      dueDate: null,
      status: r.invoice_id
        ? 'invoiced'
        : Number(r.delivered_count) > 0
        ? 'delivered_pending_invoice'
        : 'pending_production',
      amount: toMoneyNumber(parseDecimal4(r.class_revenue)),
      balanceDue: null,
      currencyCode: baseCurrency,
      journalTxnId: null,
      linkedInvoiceId: r.invoice_id !== null ? Number(r.invoice_id) : null,
      linkedInvoiceNumber: r.invoice_number || null,
      canGenerateInvoice: !r.invoice_id && Boolean(r.eligible_for_invoice),
      notes: '',
      source: 'postgres',
    });
  }

  // 8. Printing Jobs
  const jobRes = await tx.query<{
    id: number;
    job_number: string;
    job_type: string;
    customer_id: number | null;
    customer_name: string;
    title: string;
    manual_selling_price: string;
    job_date: string;
    status: string;
    invoice_id: number | null;
    invoice_number: string | null;
    journal_txn_id: number | null;
    notes: string | null;
  }>(
    `SELECT pj.id, pj.job_number, pj.job_type, pj.customer_id,
            CASE
              WHEN c.id IS NOT NULL AND pj.customer_name LIKE c.company_name || ' — %' THEN pj.customer_name
              ELSE COALESCE(c.company_name, pj.customer_name)
            END AS customer_name,
            pj.title, pj.manual_selling_price::text, pj.job_date::text, pj.status,
            pj.invoice_id, inv.invoice_number, pj.journal_txn_id, pj.notes
       FROM printing_jobs pj
       LEFT JOIN customers c ON c.company_id = pj.company_id AND c.id = pj.customer_id
       LEFT JOIN invoices inv ON inv.company_id = pj.company_id AND inv.id = pj.invoice_id
      WHERE pj.company_id = $1
      ORDER BY pj.job_date DESC, pj.id DESC`,
    [companyId]
  );
  for (const r of jobRes.rows) {
    documents.push({
      uid: `printing_job-${r.id}`,
      id: Number(r.id),
      kind: 'printing_job',
      category: 'contracts_exams',
      documentNumber: r.job_number,
      title: r.title,
      counterpartyName: r.customer_name,
      counterpartyId: r.customer_id !== null ? Number(r.customer_id) : null,
      documentDate: r.job_date,
      dueDate: null,
      status: r.status,
      amount: toMoneyNumber(parseDecimal4(r.manual_selling_price)),
      balanceDue: null,
      currencyCode: baseCurrency,
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      linkedInvoiceId: r.invoice_id !== null ? Number(r.invoice_id) : null,
      linkedInvoiceNumber: r.invoice_number || null,
      canGenerateInvoice: !r.invoice_id && r.status !== 'cancelled',
      notes: r.notes || '',
      source: 'postgres',
    });
  }

  // 9. Uploaded / Stored Files & Attachments
  const attachments = await listAttachments(tx, companyId);
  for (const att of attachments) {
    documents.push({
      uid: `attachment-${att.attachmentId}`,
      id: att.attachmentId,
      kind: 'attachment',
      category: 'files',
      documentNumber: `FILE-${att.attachmentId}`,
      title: att.originalName,
      counterpartyName: `Linked to ${att.entityType} #${att.entityId}`,
      counterpartyId: null,
      documentDate: att.createdAt.slice(0, 10),
      dueDate: null,
      status: 'stored',
      amount: 0,
      balanceDue: null,
      currencyCode: baseCurrency,
      journalTxnId: null,
      linkedInvoiceId: att.entityType === 'invoice' ? att.entityId : null,
      linkedInvoiceNumber: null,
      canGenerateInvoice: false,
      fileInfo: {
        attachmentId: att.attachmentId,
        storedFileId: att.storedFileId,
        originalName: att.originalName,
        contentType: att.contentType,
        sizeBytes: att.sizeBytes,
        entityType: att.entityType,
        entityId: att.entityId,
        sha256Hex: att.sha256Hex,
        uploadedByUsername: att.uploadedByUsername,
      },
      notes: att.notes || '',
      source: 'postgres',
    });
  }

  // Sort newest date first
  documents.sort((a, b) => {
    const cmp = (b.documentDate || '').localeCompare(a.documentDate || '');
    if (cmp !== 0) return cmp;
    return b.id - a.id;
  });

  // Apply filters cleanly after computing counts
  const countsByCategory = {
    all: documents.length,
    sales: documents.filter(d => d.category === 'sales').length,
    quotes: documents.filter(d => d.category === 'quotes').length,
    contracts_exams: documents.filter(d => d.category === 'contracts_exams').length,
    purchasing: documents.filter(d => d.category === 'purchasing').length,
    files: documents.filter(d => d.category === 'files').length,
  };

  let filtered = documents;
  if (options.category && options.category !== 'all') {
    filtered = filtered.filter(d => d.category === options.category);
  }
  if (options.kind && options.kind !== 'all') {
    filtered = filtered.filter(d => d.kind === options.kind);
  }
  if (options.search && options.search.trim()) {
    const q = options.search.trim().toLowerCase();
    filtered = filtered.filter(
      d =>
        d.documentNumber.toLowerCase().includes(q) ||
        d.title.toLowerCase().includes(q) ||
        d.counterpartyName.toLowerCase().includes(q) ||
        d.notes.toLowerCase().includes(q) ||
        d.status.toLowerCase().includes(q)
    );
  }

  const total = filtered.length;
  const limit = Number.isFinite(options.limit) && (options.limit as number) > 0
    ? Math.min(500, Math.floor(options.limit as number))
    : undefined;
  const offset = Number.isFinite(options.offset) && (options.offset as number) > 0
    ? Math.floor(options.offset as number)
    : 0;
  const paged = limit !== undefined ? filtered.slice(offset, offset + limit) : filtered.slice(offset);

  return {
    documents: paged,
    countsByCategory,
    total,
    limit: limit ?? null,
    offset,
  };
}

export async function getDocumentPreviewPayload(
  tx: Transaction,
  companyId: number,
  kind: UnifiedDocumentKind,
  id: number,
  options: { includeCosts?: boolean; canReadBills?: boolean; attachmentsDir?: string } = {}
) {
  const payload = await buildDocumentPreviewPayload(tx, companyId, kind, id, options);
  return stripTransportReserveFields(payload);
}

async function buildDocumentPreviewPayload(
  tx: Transaction,
  companyId: number,
  kind: UnifiedDocumentKind,
  id: number,
  options: { includeCosts?: boolean; canReadBills?: boolean; attachmentsDir?: string } = {}
) {
  const compRes = await tx.query<{
    name: string;
    legal_name: string | null;
    tax_id_ein: string | null;
    currency_symbol: string | null;
    base_currency: string | null;
    address: string | null;
    city_state_zip: string | null;
    phone: string | null;
    email: string | null;
  }>(
    `SELECT name, legal_name, tax_id_ein, currency_symbol, base_currency,
            address, city_state_zip, phone, email
       FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const comp = compRes.rows[0];
  const baseCurrency = String(comp?.base_currency || '').trim().toUpperCase() || DEFAULT_BASE_CURRENCY;
  const companyMeta = {
    name: comp?.name || 'Company',
    legalName: comp?.legal_name || comp?.name || 'Company',
    ein: comp?.tax_id_ein || '',
    currency: comp?.currency_symbol || 'K',
    address: comp?.address || '',
    cityStateZip: comp?.city_state_zip || '',
    phone: comp?.phone || '',
    email: comp?.email || '',
  };

  const fetchJournalNumber = async (txnId: number | null | undefined) => {
    if (!txnId) return null;
    const j = await tx.query<{ entry_number: string }>(
      `SELECT entry_number FROM journal_transactions WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, txnId]
    );
    return j.rows[0]?.entry_number || null;
  };

  const fetchAttachmentsFor = async (entityTypes: string[], entityId: number) => {
    const res = await tx.query<{
      id: number;
      original_name: string;
      content_type: string;
      size_bytes: string;
      created_at: string;
    }>(
      `SELECT a.id, f.original_name, f.content_type, f.size_bytes::text, a.created_at::text
         FROM attachments a
         JOIN stored_files f ON f.company_id = a.company_id AND f.id = a.stored_file_id
        WHERE a.company_id = $1 AND a.entity_type = ANY($2::TEXT[]) AND a.entity_id = $3
        ORDER BY a.id DESC`,
      [companyId, entityTypes, entityId]
    );
    return res.rows.map(r => ({
      attachmentId: Number(r.id),
      originalName: r.original_name,
      contentType: r.content_type,
      sizeBytes: Number(r.size_bytes),
      createdAt: r.created_at,
    }));
  };

  if (kind === 'invoice' || kind === 'sales_receipt' || kind === 'examination_invoice') {
    const inv = await getInvoiceById(tx, companyId, id).catch((err: unknown) => {
      if (err instanceof AccountingError && err.statusCode === 404) return null;
      throw err;
    });
    if (!inv) throw new AccountingError(404, 'Invoice not found in active company', 'NOT_FOUND');
    const custRes = await tx.query<{
      email: string | null;
      phone: string | null;
      billing_address: string | null;
      customer_code: string | null;
      account_role: string | null;
      department_code: string | null;
      company_name: string | null;
      parent_school_name: string | null;
      parent_billing_address: string | null;
      parent_phone: string | null;
    }>(
      `SELECT c.email, c.phone, c.billing_address, c.customer_code,
              c.account_role, c.department_code, c.company_name,
              p.company_name AS parent_school_name,
              p.billing_address AS parent_billing_address,
              p.phone AS parent_phone
         FROM customers c
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
        WHERE c.company_id = $1 AND c.id = $2 LIMIT 1`,
      [companyId, inv.customerId]
    );
    const cust = custRes.rows[0];
    const journalEntryNumber = await fetchJournalNumber(inv.journalTxnId);
    const attachments = await fetchAttachmentsFor(['invoice', 'sales_receipt'], id);
    const isDept = cust?.account_role === 'department' || cust?.account_role === 'legacy_sub';

    return {
      kind: inv.isSalesReceipt
        ? ('sales_receipt' as const)
        : kind === 'examination_invoice'
        ? ('examination_invoice' as const)
        : ('invoice' as const),
      id: inv.id,
      documentNumber: inv.invoiceNumber,
      title: inv.isSalesReceipt
        ? 'SALES RECEIPT'
        : kind === 'examination_invoice'
        ? 'EXAMINATION INVOICE'
        : 'INVOICE',
      status: inv.status,
      documentDate: inv.date,
      dueDate: inv.due_date,
      terms: inv.terms,
      currencyCode: inv.currencyCode,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Bill To',
        id: inv.customerId,
        name: inv.customerName,
        accountRole: cust?.account_role || undefined,
        departmentName: isDept ? cust?.company_name || inv.customerName : undefined,
        departmentCode: cust?.department_code || undefined,
        parentSchoolName: inv.parentSchoolName || cust?.parent_school_name || undefined,
        parentAddress: inv.parentBillingAddress || cust?.parent_billing_address || undefined,
        parentPhone: inv.parentPhone || cust?.parent_phone || undefined,
        branchId: inv.branchId ?? undefined,
        branchName: inv.branchName ?? undefined,
        branchCode: inv.branchCode ?? undefined,
        branchAddress: inv.branchAddress ?? undefined,
        branchPhone: inv.branchPhone ?? undefined,
        branchAccountCode: inv.branchAccountCode || inv.branchCode || cust?.department_code || undefined,
        accountCode: cust?.customer_code || undefined,
        email: cust?.email || '',
        phone: cust?.phone || '',
        address: cust?.billing_address || '',
      },
      lines: inv.lines.map((l: any) => ({
        description: l.description,
        quantity: l.quantity,
        rate: l.rate,
        amount: l.amount,
        unitCost: options.includeCosts ? l.unitCost : undefined,
        taxable: l.taxable,
      })),
      totals: {
        subtotal:
          inv.discountAmountNum > 0 || inv.otherChargesNum > 0
            ? inv.grossSubtotalNum
            : inv.subtotalNum,
        discount: inv.discountAmountNum > 0 ? inv.discountAmountNum : undefined,
        discountType: inv.discountType ?? null,
        discountValue: inv.discountValue ?? null,
        otherCharges: inv.otherChargesNum > 0 ? inv.otherChargesNum : undefined,
        referralDiscountAmount:
          inv.referralDiscountAmountNum > 0 ? inv.referralDiscountAmountNum : undefined,
        taxRate: inv.taxRate,
        taxAmount: inv.taxAmountNum,
        total: inv.totalNum,
        amountPaid: inv.amountPaidNum,
        balanceDue: inv.balanceDueNum,
        totalCost: options.includeCosts ? inv.totalCostNum : undefined,
        grossProfit: options.includeCosts ? inv.grossProfitNum : undefined,
      },
      journalEntryNumber,
      notes: inv.notes || '',
      attachments,
    };
  }

  if (kind === 'estimate') {
    const eRes = await tx.query<any>(
      `SELECT e.*, c.company_name AS customer_name, c.email, c.phone, c.billing_address,
              c.customer_code, c.account_role, c.department_code,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM estimates e
         JOIN customers c ON c.company_id = e.company_id AND c.id = e.customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = e.company_id AND cb.id = e.branch_id
        WHERE e.company_id = $1 AND e.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (eRes.rows.length === 0) throw new AccountingError(404, 'Estimate not found', 'NOT_FOUND');
    const e = eRes.rows[0];
    const linesRes = await tx.query<any>(
      `SELECT description, quantity::text, rate::text, amount::text, unit_cost::text, taxable
         FROM estimate_lines WHERE company_id = $1 AND estimate_id = $2 ORDER BY line_order ASC, id ASC`,
      [companyId, id]
    );
    const totalCostNum = toMoneyNumber(parseDecimal4(e.total_cost || 0));
    const subtotalNum = toMoneyNumber(parseDecimal4(e.subtotal));
    const grossSubtotalNum = toMoneyNumber(parseDecimal4(e.gross_subtotal ?? e.subtotal));
    const discountAmountNum = toMoneyNumber(parseDecimal4(e.discount_amount || 0));
    const otherChargesNum = toMoneyNumber(parseDecimal4(e.other_charges || 0));
    const discountValueNum = e.discount_value != null ? Number(e.discount_value) : null;
    const isDept = e.account_role === 'department' || e.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, Number(e.customer_id), e.branch_name, e.branch_code, e.branch_address, e.branch_phone, e.branch_id != null ? Number(e.branch_id) : null, e.notes);
    return {
      kind: 'estimate' as const,
      id: Number(e.id),
      documentNumber: e.estimate_number,
      title: 'QUOTATION / ESTIMATE',
      status: e.status,
      documentDate: String(e.estimate_date).slice(0, 10),
      dueDate: String(e.expiry_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Prepared For',
        id: Number(e.customer_id),
        name: e.customer_name,
        accountRole: e.account_role || undefined,
        departmentName: isDept ? e.customer_name : undefined,
        departmentCode: e.department_code || undefined,
        parentSchoolName: e.parent_school_name || undefined,
        parentAddress: e.parent_billing_address || undefined,
        parentPhone: e.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || e.department_code || undefined,
        accountCode: e.customer_code || undefined,
        email: e.email || '',
        phone: e.phone || '',
        address: e.billing_address || '',
      },
      lines: linesRes.rows.map(l => ({
        description: l.description,
        quantity: Number(l.quantity),
        rate: toMoneyNumber(parseDecimal4(l.rate)),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
        unitCost: options.includeCosts ? Number(l.unit_cost) : undefined,
        taxable: Boolean(l.taxable),
      })),
      totals: {
        subtotal: discountAmountNum > 0 || otherChargesNum > 0 ? grossSubtotalNum : subtotalNum,
        discount: discountAmountNum > 0 ? discountAmountNum : undefined,
        discountType: (e.discount_type as 'amount' | 'percent' | null) ?? null,
        discountValue: discountValueNum,
        otherCharges: otherChargesNum > 0 ? otherChargesNum : undefined,
        taxRate: Number(e.tax_rate || 0),
        taxAmount: toMoneyNumber(parseDecimal4(e.tax_amount)),
        total: toMoneyNumber(parseDecimal4(e.total)),
        totalCost: options.includeCosts ? totalCostNum : undefined,
        grossProfit: options.includeCosts ? Math.round((subtotalNum - totalCostNum) * 100) / 100 : undefined,
      },
      notes: e.notes || '',
      attachments: await fetchAttachmentsFor(['estimate', 'quote'], id),
    };
  }

  if (kind === 'quote') {
    const qRes = await tx.query<any>(
      `SELECT q.*, c.company_name AS customer_name, c.email, c.phone, c.billing_address,
              c.customer_code, c.account_role, c.department_code,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM quotes q
         JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = q.company_id AND cb.id = q.branch_id
        WHERE q.company_id = $1 AND q.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (qRes.rows.length === 0) throw new AccountingError(404, 'Quote not found', 'NOT_FOUND');
    const q = qRes.rows[0];
    const verRes = await tx.query<any>(
      `SELECT lines,
              COALESCE(gross_subtotal, subtotal)::text AS gross_subtotal,
              discount_type, discount_value::text AS discount_value,
              COALESCE(discount_amount, 0)::text AS discount_amount,
              COALESCE(other_charges, 0)::text AS other_charges,
              subtotal::text, tax_rate::text, tax_amount::text, total::text
         FROM quote_versions
        WHERE company_id = $1 AND quote_id = $2 AND version_no = $3 LIMIT 1`,
      [companyId, id, Number(q.current_version)]
    );
    const v = verRes.rows[0] || {};
    const rawLines = Array.isArray(v.lines) ? v.lines : [];
    const totalCostNum = toMoneyNumber(parseDecimal4(q.total_cost || 0));
    const subtotalNum = toMoneyNumber(parseDecimal4(v.subtotal || q.total));
    const grossSubtotalNum = toMoneyNumber(parseDecimal4(v.gross_subtotal ?? q.gross_subtotal ?? v.subtotal ?? q.total));
    const discountAmountNum = toMoneyNumber(parseDecimal4(v.discount_amount ?? q.discount_amount ?? 0));
    const otherChargesNum = toMoneyNumber(parseDecimal4(v.other_charges ?? q.other_charges ?? 0));
    const discountType = ((v.discount_type ?? q.discount_type) as 'amount' | 'percent' | null) ?? null;
    const rawDV = v.discount_value ?? q.discount_value;
    const discountValueNum = rawDV != null ? Number(rawDV) : null;
    const isDept = q.account_role === 'department' || q.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, Number(q.customer_id), q.branch_name, q.branch_code, q.branch_address, q.branch_phone, q.branch_id != null ? Number(q.branch_id) : null, q.notes);
    return {
      kind: 'quote' as const,
      id: Number(q.id),
      documentNumber: q.quote_number,
      title: 'QUOTATION',
      status: q.status,
      documentDate: String(q.created_at).slice(0, 10),
      dueDate: q.valid_until ? String(q.valid_until).slice(0, 10) : null,
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Prepared For',
        id: Number(q.customer_id),
        name: q.customer_name,
        accountRole: q.account_role || undefined,
        departmentName: isDept ? q.customer_name : undefined,
        departmentCode: q.department_code || undefined,
        parentSchoolName: q.parent_school_name || undefined,
        parentAddress: q.parent_billing_address || undefined,
        parentPhone: q.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || q.department_code || undefined,
        accountCode: q.customer_code || undefined,
        email: q.email || '',
        phone: q.phone || '',
        address: q.billing_address || '',
      },
      lines: rawLines.map((l: any) => ({
        description: l.description,
        quantity: Number(l.quantity),
        rate: toMoneyNumber(parseDecimal4(l.rate)),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
        unitCost: options.includeCosts ? toMoneyNumber(parseDecimal4(l.unitCost || 0)) : undefined,
        taxable: Boolean(l.taxable),
      })),
      totals: {
        subtotal: discountAmountNum > 0 || otherChargesNum > 0 ? grossSubtotalNum : subtotalNum,
        discount: discountAmountNum > 0 ? discountAmountNum : undefined,
        discountType,
        discountValue: discountValueNum,
        otherCharges: otherChargesNum > 0 ? otherChargesNum : undefined,
        taxRate: Number(v.tax_rate || q.tax_rate || 0),
        taxAmount: toMoneyNumber(parseDecimal4(v.tax_amount || 0)),
        total: toMoneyNumber(parseDecimal4(v.total || q.total)),
        totalCost: options.includeCosts ? totalCostNum : undefined,
        grossProfit: options.includeCosts ? Math.round((subtotalNum - totalCostNum) * 100) / 100 : undefined,
      },
      // Customer-facing commercial terms only; internal notes never leave
      // this endpoint (they are not selected here at all).
      terms: [q.payment_terms, q.delivery_terms].filter(Boolean).join(' · ') || undefined,
      notes: q.notes || '',
      attachments: await fetchAttachmentsFor(['quote', 'estimate'], id),
    };
  }

  if (kind === 'credit_memo') {
    const cmRes = await tx.query<any>(
      `SELECT cm.*, c.company_name AS customer_name, c.email, c.phone, c.billing_address,
              c.customer_code, c.account_role, c.department_code,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM credit_memos cm
         JOIN customers c ON c.company_id = cm.company_id AND c.id = cm.customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = cm.company_id AND cb.id = cm.branch_id
        WHERE cm.company_id = $1 AND cm.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (cmRes.rows.length === 0) throw new AccountingError(404, 'Credit memo not found', 'NOT_FOUND');
    const cm = cmRes.rows[0];
    const linesRes = await tx.query<any>(
      `SELECT description, quantity::text, rate::text, amount::text
         FROM credit_memo_lines WHERE company_id = $1 AND credit_memo_id = $2 ORDER BY id ASC`,
      [companyId, id]
    );
    const isDept = cm.account_role === 'department' || cm.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, Number(cm.customer_id), cm.branch_name, cm.branch_code, cm.branch_address, cm.branch_phone, cm.branch_id != null ? Number(cm.branch_id) : null, cm.memo);
    return {
      kind: 'credit_memo' as const,
      id: Number(cm.id),
      documentNumber: cm.credit_number,
      title: 'CREDIT MEMO',
      status: cm.status,
      documentDate: String(cm.credit_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Credit To',
        id: Number(cm.customer_id),
        name: cm.customer_name,
        accountRole: cm.account_role || undefined,
        departmentName: isDept ? cm.customer_name : undefined,
        departmentCode: cm.department_code || undefined,
        parentSchoolName: cm.parent_school_name || undefined,
        parentAddress: cm.parent_billing_address || undefined,
        parentPhone: cm.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || cm.department_code || undefined,
        accountCode: cm.customer_code || undefined,
        email: cm.email || '',
        phone: cm.phone || '',
        address: cm.billing_address || '',
      },
      lines: linesRes.rows.map(l => ({
        description: l.description,
        quantity: Number(l.quantity),
        rate: toMoneyNumber(parseDecimal4(l.rate)),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
      })),
      totals: {
        subtotal: toMoneyNumber(parseDecimal4(cm.subtotal)),
        taxRate: Number(cm.tax_rate || 0),
        taxAmount: toMoneyNumber(parseDecimal4(cm.tax_amount)),
        total: toMoneyNumber(parseDecimal4(cm.total)),
        balanceDue: toMoneyNumber(parseDecimal4(cm.remaining_credit)),
      },
      journalEntryNumber: await fetchJournalNumber(cm.journal_txn_id),
      notes: cm.memo || '',
      attachments: await fetchAttachmentsFor(['credit_memo'], id),
    };
  }

  if (kind === 'payment_receipt') {
    const pRes = await tx.query<any>(
      `SELECT p.*, c.company_name AS customer_name, c.email, c.phone, c.billing_address,
              c.customer_code, c.account_role, c.department_code,
              parent_c.company_name AS parent_school_name,
              parent_c.billing_address AS parent_billing_address, parent_c.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone,
              a.name AS deposit_account_name
         FROM payments p
         JOIN customers c ON c.company_id = p.company_id AND c.id = p.customer_id
         LEFT JOIN customers parent_c ON parent_c.company_id = c.company_id AND parent_c.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = p.company_id AND cb.id = p.branch_id
         LEFT JOIN accounts a ON a.company_id = p.company_id AND a.id = p.deposit_to_account_id
        WHERE p.company_id = $1 AND p.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (pRes.rows.length === 0) throw new AccountingError(404, 'Payment receipt not found', 'NOT_FOUND');
    const p = pRes.rows[0];
    const allocRes = await tx.query<any>(
      `SELECT pa.amount::text, inv.invoice_number, inv.invoice_date::text,
              inv.branch_id AS inv_branch_id, icb.branch_name AS inv_branch_name,
              icb.branch_code AS inv_branch_code, icb.address AS inv_branch_address, icb.phone AS inv_branch_phone
         FROM payment_allocations pa
         JOIN invoices inv ON inv.company_id = pa.company_id AND inv.id = pa.invoice_id
         LEFT JOIN customer_branches icb ON icb.company_id = inv.company_id AND icb.id = inv.branch_id
        WHERE pa.company_id = $1 AND pa.payment_id = $2`,
      [companyId, id]
    );
    const totalAmt = toMoneyNumber(parseDecimal4(p.amount));
    const isDept = p.account_role === 'department' || p.account_role === 'legacy_sub';
    const allocBranchRows = allocRes.rows.filter(a => a.inv_branch_name);
    const allocSingleBranch =
      !p.branch_name && allocBranchRows.length > 0 && new Set(allocBranchRows.map(a => a.inv_branch_name)).size === 1
        ? allocBranchRows[0]
        : null;
    const branch = await resolveFallbackBranch(
      tx,
      companyId,
      Number(p.customer_id),
      p.branch_name || allocSingleBranch?.inv_branch_name,
      p.branch_code || allocSingleBranch?.inv_branch_code,
      p.branch_address || allocSingleBranch?.inv_branch_address,
      p.branch_phone || allocSingleBranch?.inv_branch_phone,
      p.branch_id != null ? Number(p.branch_id) : allocSingleBranch?.inv_branch_id != null ? Number(allocSingleBranch.inv_branch_id) : null,
      p.memo
    );
    return {
      kind: 'payment_receipt' as const,
      id: Number(p.id),
      documentNumber: p.payment_number,
      title: 'PAYMENT RECEIPT',
      status: p.is_voided ? 'voided' : 'posted',
      documentDate: String(p.payment_date).slice(0, 10),
      terms: `${p.payment_method}${p.reference_number ? ` · Ref: ${p.reference_number}` : ''}`,
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Received From',
        id: Number(p.customer_id),
        name: p.customer_name,
        accountRole: p.account_role || undefined,
        departmentName: isDept ? p.customer_name : undefined,
        departmentCode: p.department_code || undefined,
        parentSchoolName: p.parent_school_name || undefined,
        parentAddress: p.parent_billing_address || undefined,
        parentPhone: p.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || p.department_code || undefined,
        accountCode: p.customer_code || undefined,
        email: p.email || '',
        phone: p.phone || '',
        address: p.billing_address || '',
      },
      lines: (() => {
        const allocLines = allocRes.rows.map(a => ({
          description: `Payment applied to Invoice ${a.invoice_number} (dated ${a.invoice_date})`,
          quantity: 1,
          rate: toMoneyNumber(parseDecimal4(a.amount)),
          amount: toMoneyNumber(parseDecimal4(a.amount)),
        }));
        if (allocLines.length === 0) {
          return [
            {
              description: `Customer Payment (${p.payment_method}) deposited to ${p.deposit_account_name || 'Bank'}`,
              quantity: 1,
              rate: totalAmt,
              amount: totalAmt,
            },
          ];
        }
        const allocated = allocRes.rows.reduce((s, a) => s + toMoneyNumber(parseDecimal4(a.amount)), 0);
        const unapplied = Math.round((totalAmt - allocated) * 100) / 100;
        if (unapplied > 0.005) {
          allocLines.push({
            description: 'Unapplied credit held on customer account',
            quantity: 1,
            rate: unapplied,
            amount: unapplied,
          });
        }
        return allocLines;
      })(),
      totals: {
        subtotal: totalAmt,
        taxAmount: 0,
        total: totalAmt,
        amountPaid: totalAmt,
        balanceDue: 0,
      },
      journalEntryNumber: await fetchJournalNumber(p.journal_txn_id),
      appliedInvoices: allocRes.rows.map(a => a.invoice_number),
      notes: p.memo || '',
      attachments: await fetchAttachmentsFor(['payment'], id),
    };
  }

  if (kind === 'bill') {
    if (options.canReadBills === false) {
      throw new AccountingError(403, 'Insufficient permissions to view vendor bills', 'FORBIDDEN');
    }
    const bRes = await tx.query<any>(
      `SELECT b.*, v.company_name AS vendor_name, v.email, v.phone, v.address,
              v.vendor_code, v.ein_or_ssn
         FROM bills b
         JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
        WHERE b.company_id = $1 AND b.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (bRes.rows.length === 0) throw new AccountingError(404, 'Bill not found', 'NOT_FOUND');
    const b = bRes.rows[0];
    const linesRes = await tx.query<any>(
      `SELECT description, quantity::text, unit_cost::text, amount::text
         FROM bill_lines WHERE company_id = $1 AND bill_id = $2 ORDER BY line_order ASC, id ASC`,
      [companyId, id]
    );
    const totalNum = toMoneyNumber(parseDecimal4(b.total));
    return {
      kind: 'bill' as const,
      id: Number(b.id),
      documentNumber: b.bill_number,
      title: 'VENDOR BILL',
      status: b.status,
      documentDate: String(b.bill_date).slice(0, 10),
      dueDate: String(b.due_date).slice(0, 10),
      terms: b.terms_label,
      currencyCode: b.currency_code || baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Vendor / Supplier',
        id: Number(b.vendor_id),
        name: b.vendor_name,
        accountCode: b.vendor_code || undefined,
        taxId: b.ein_or_ssn || undefined,
        email: b.email || '',
        phone: b.phone || '',
        address: b.address || '',
      },
      lines: linesRes.rows.map(l => ({
        description: l.description,
        quantity: Number(l.quantity),
        rate: Number(l.unit_cost),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
      })),
      totals: {
        subtotal: totalNum,
        taxAmount: 0,
        total: totalNum,
        amountPaid: toMoneyNumber(parseDecimal4(b.amount_paid)),
        balanceDue: toMoneyNumber(parseDecimal4(b.balance_due)),
      },
      journalEntryNumber: await fetchJournalNumber(b.journal_txn_id),
      notes: b.memo || '',
      attachments: await fetchAttachmentsFor(['bill'], id),
    };
  }

  if (kind === 'purchase_order') {
    if (options.canReadBills === false) {
      throw new AccountingError(403, 'Insufficient permissions to view purchase orders', 'FORBIDDEN');
    }
    const pRes = await tx.query<any>(
      `SELECT po.*, v.company_name AS vendor_name, v.email, v.phone, v.address,
              v.vendor_code, v.ein_or_ssn
         FROM purchase_orders po
         JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
        WHERE po.company_id = $1 AND po.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (pRes.rows.length === 0) throw new AccountingError(404, 'Purchase order not found', 'NOT_FOUND');
    const po = pRes.rows[0];
    const linesRes = await tx.query<any>(
      `SELECT description, quantity::text, rate::text, amount::text
         FROM purchase_order_lines WHERE company_id = $1 AND purchase_order_id = $2 ORDER BY line_order ASC, id ASC`,
      [companyId, id]
    );
    const totalNum = toMoneyNumber(parseDecimal4(po.total));
    return {
      kind: 'purchase_order' as const,
      id: Number(po.id),
      documentNumber: po.po_number,
      title: 'PURCHASE ORDER',
      status: po.status,
      documentDate: String(po.po_date).slice(0, 10),
      dueDate: po.expected_date ? String(po.expected_date).slice(0, 10) : undefined,
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Supplier',
        id: Number(po.vendor_id),
        name: po.vendor_name,
        accountCode: po.vendor_code || undefined,
        taxId: po.ein_or_ssn || undefined,
        email: po.email || '',
        phone: po.phone || '',
        address: po.address || '',
      },
      lines: linesRes.rows.map(l => ({
        description: l.description,
        quantity: Number(l.quantity),
        rate: toMoneyNumber(parseDecimal4(l.rate)),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
      })),
      totals: {
        subtotal: totalNum,
        taxAmount: 0,
        total: totalNum,
      },
      notes: po.notes || '',
      attachments: await fetchAttachmentsFor(['purchase_order'], id),
    };
  }

  if (kind === 'contract' || kind === 'printing_contract' || kind === 'contract_schedule') {
    const toIsoDateOnly = (v: unknown): string => {
      if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
      const s = String(v ?? '').trim();
      const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
      if (iso) return iso[1];
      return s.slice(0, 10);
    };
    const cRes = await tx.query<any>(
      `SELECT pc.*,
              pc.start_date::text AS start_date_text,
              pc.end_date::text AS end_date_text,
              c.company_name AS school_name, c.email, c.phone, c.billing_address,
              c.customer_code, c.account_role, c.department_code,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM printing_contracts pc
         JOIN customers c ON c.company_id = pc.company_id AND c.id = pc.school_customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = pc.company_id AND cb.id = pc.branch_id
        WHERE pc.company_id = $1 AND pc.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (cRes.rows.length === 0) throw new AccountingError(404, 'Contract not found', 'NOT_FOUND');
    const ctr = cRes.rows[0];
    const startDateIso = toIsoDateOnly(ctr.start_date_text ?? ctr.start_date);
    const endDateIso = toIsoDateOnly(ctr.end_date_text ?? ctr.end_date);
    const mRes = await tx.query<any>(
      `SELECT m.*,
              m.scheduled_date::text AS scheduled_date_text,
              m.completed_date::text AS completed_date_text,
              inv.invoice_number
         FROM contract_assessment_milestones m
         LEFT JOIN invoices inv ON inv.company_id = m.company_id AND inv.id = m.linked_invoice_id
        WHERE m.company_id = $1 AND m.contract_id = $2
        ORDER BY m.assessment_number ASC`,
      [companyId, id]
    );
    // Signing ceremony blocks for the PDF signature cards (latest per role).
    const sigRes = await tx.query<any>(
      `SELECT DISTINCT ON (signer_role) signer_role, signer_name, method,
              signature_data, signed_at::text AS signed_at
         FROM contract_signatures
        WHERE company_id = $1 AND contract_id = $2
        ORDER BY signer_role, signed_at DESC, id DESC`,
      [companyId, id]
    ).catch(() => ({ rows: [] as any[] }));
    const sigBlock = (role: string, fallbackRole: string) => {
      const r = sigRes.rows.find((s: any) => s.signer_role === role);
      if (!r) return undefined;
      const rawSig = typeof r.signature_data === 'string' ? r.signature_data.trim() : '';
      const dataUrl = rawSig.startsWith('data:image') ? rawSig : null;
      const signatureText = !dataUrl && rawSig ? rawSig : null;
      return {
        name: r.signer_name || '',
        role: fallbackRole,
        signatureDataUrl: dataUrl,
        signatureText,
        signedAt: r.signed_at ? toIsoDateOnly(r.signed_at) : '',
        method: r.method || '',
      };
    };
    const contractSignatures = {
      company: sigBlock('company', 'Authorised signatory'),
      customer: sigBlock('customer', 'Authorised signatory'),
    };
    const lifecycleKey = String(ctr.status || '').trim().toLowerCase();
    const fullySigned =
      Boolean(contractSignatures.company && contractSignatures.customer) ||
      ['active', 'completed', 'exhausted'].includes(lifecycleKey);
    const totalPrepaid = toMoneyNumber(parseDecimal4(ctr.total_prepaid_amount));
    const remainingBal = toMoneyNumber(parseDecimal4(ctr.remaining_balance));
    const totalCost = mRes.rows.reduce((s, m) => s + toMoneyNumber(parseDecimal4(m.total_cost)), 0);
    const isDept = ctr.account_role === 'department' || ctr.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, Number(ctr.school_customer_id), ctr.branch_name, ctr.branch_code, ctr.branch_address, ctr.branch_phone, ctr.branch_id != null ? Number(ctr.branch_id) : null, ctr.notes);
    return {
      kind: kind as UnifiedDocumentKind,
      id: Number(ctr.id),
      documentNumber: ctr.contract_number,
      title: kind === 'contract_schedule' ? 'CONTRACT ASSESSMENT SCHEDULE' : 'SCHOOL PRINTING CONTRACT',
      status: ctr.status,
      documentDate: startDateIso,
      dueDate: endDateIso,
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: isDept ? 'Department / School Account' : 'School Institution',
        id: Number(ctr.school_customer_id),
        name: ctr.school_name,
        accountRole: ctr.account_role || undefined,
        departmentName: isDept ? ctr.school_name : undefined,
        departmentCode: ctr.department_code || undefined,
        parentSchoolName: ctr.parent_school_name || undefined,
        parentAddress: ctr.parent_billing_address || undefined,
        parentPhone: ctr.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || ctr.department_code || undefined,
        accountCode: ctr.customer_code || undefined,
        email: ctr.email || '',
        phone: ctr.phone || '',
        address: ctr.billing_address || '',
      },
      contractMeta: {
        signatures: contractSignatures,
        fullySigned,
        customerSignedAt: contractSignatures.customer?.signedAt || undefined,
        startDate: startDateIso,
        endDate: endDateIso,
        contractTitle: ctr.title,
        academicYear: ctr.academic_year,
        totalPrepaidAmount: totalPrepaid,
        remainingBalance: remainingBal,
        completedAssessments: Number(ctr.completed_assessments),
        totalAssessments: Number(ctr.total_assessments),
        assessments: mRes.rows.map(m => ({
          assessmentNumber: Number(m.assessment_number),
          label: m.label,
          scheduledDate: toIsoDateOnly(m.scheduled_date_text ?? m.scheduled_date),
          agreedAmount: toMoneyNumber(parseDecimal4(m.agreed_amount)),
          estimatedSheets: Number(m.estimated_sheets),
          estimatedImpressions: Number(m.estimated_impressions),
          totalCost: options.includeCosts ? toMoneyNumber(parseDecimal4(m.total_cost)) : 0,
          profit: options.includeCosts ? toMoneyNumber(parseDecimal4(m.profit)) : 0,
          status: m.status,
          completedDate: (m.completed_date_text || m.completed_date) ? toIsoDateOnly(m.completed_date_text ?? m.completed_date) : undefined,
          linkedInvoiceId: m.linked_invoice_id ? Number(m.linked_invoice_id) : undefined,
          linkedInvoiceNumber: m.invoice_number || undefined,
        })),
      },
      lines: mRes.rows.map(m => ({
        description: `#${m.assessment_number}: ${m.label} (Scheduled: ${toIsoDateOnly(m.scheduled_date_text ?? m.scheduled_date)})`,
        quantity: 1,
        rate: toMoneyNumber(parseDecimal4(m.agreed_amount)),
        amount: toMoneyNumber(parseDecimal4(m.agreed_amount)),
        unitCost: options.includeCosts ? toMoneyNumber(parseDecimal4(m.total_cost)) : undefined,
      })),
      totals: {
        subtotal: totalPrepaid,
        taxAmount: 0,
        total: totalPrepaid,
        amountPaid: Math.round((totalPrepaid - remainingBal) * 100) / 100,
        balanceDue: remainingBal,
        totalCost: options.includeCosts ? totalCost : undefined,
        grossProfit: options.includeCosts ? Math.round((totalPrepaid - totalCost) * 100) / 100 : undefined,
      },
      journalEntryNumber: await fetchJournalNumber(ctr.deposit_journal_txn_id),
      notes: ctr.notes || '',
      attachments: await fetchAttachmentsFor(['printing_contract', 'contract'], id),
    };
  }

  if (kind === 'exam_batch') {
    const bRes = await tx.query<any>(
      `SELECT eb.*, c.company_name AS school_name, c.email, c.phone, c.billing_address,
              c.customer_code, c.account_role, c.department_code,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone,
              inv.invoice_number
         FROM exam_assessment_batches eb
         JOIN customers c ON c.company_id = eb.company_id AND c.id = eb.school_customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = eb.company_id AND cb.id = eb.branch_id
         LEFT JOIN invoices inv ON inv.company_id = eb.company_id AND inv.id = eb.invoice_id
        WHERE eb.company_id = $1 AND eb.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (bRes.rows.length === 0) throw new AccountingError(404, 'Exam batch not found', 'NOT_FOUND');
    const batch = bRes.rows[0];
    const pRes = await tx.query<any>(
      `SELECT * FROM exam_papers WHERE company_id = $1 AND batch_id = $2 ORDER BY id ASC`,
      [companyId, id]
    );
    const totalRev = toMoneyNumber(parseDecimal4(batch.class_revenue));
    const totalCost = pRes.rows.reduce((s, p) => s + toMoneyNumber(parseDecimal4(p.material_cost)), 0);
    const isDept = batch.account_role === 'department' || batch.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, Number(batch.school_customer_id), batch.branch_name, batch.branch_code, batch.branch_address, batch.branch_phone, batch.branch_id != null ? Number(batch.branch_id) : null, null);
    return {
      kind: 'exam_batch' as const,
      id: Number(batch.id),
      documentNumber: `EXM-BATCH-${batch.id}`,
      title: 'EXAMINATION PRODUCTION & BILLING SHEET',
      status: batch.invoice_id ? 'invoiced' : 'pending_invoice',
      documentDate: String(batch.created_at).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: isDept ? 'Department / School Account' : 'School Institution',
        id: Number(batch.school_customer_id),
        name: batch.school_name,
        accountRole: batch.account_role || undefined,
        departmentName: isDept ? batch.school_name : undefined,
        departmentCode: batch.department_code || undefined,
        parentSchoolName: batch.parent_school_name || undefined,
        parentAddress: batch.parent_billing_address || undefined,
        parentPhone: batch.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || batch.department_code || undefined,
        accountCode: batch.customer_code || undefined,
        email: batch.email || '',
        phone: batch.phone || '',
        address: batch.billing_address || '',
      },
      lines: [
        {
          description: batch.class_name,
          quantity: Number(batch.learners_count),
          rate: toMoneyNumber(parseDecimal4(batch.price_per_learner)),
          amount: totalRev,
          unitCost: options.includeCosts && batch.learners_count > 0 ? totalCost / batch.learners_count : undefined,
        },
      ],
      examMeta: {
        assessmentName: batch.assessment_name,
        className: batch.class_name,
        learnersCount: Number(batch.learners_count),
        pricePerLearner: toMoneyNumber(parseDecimal4(batch.price_per_learner)),
        linkedInvoiceId: batch.invoice_id ? Number(batch.invoice_id) : undefined,
        linkedInvoiceNumber: batch.invoice_number || undefined,
        papers: pRes.rows.map(p => ({
          jobNumber: p.job_number,
          subjectName: p.subject_name,
          pages: Number(p.pages),
          copies: Number(p.copies),
          teacherCopies: p.teacher_copies != null ? Number(p.teacher_copies) : undefined,
          billableQuantity: p.billable_quantity != null ? Number(p.billable_quantity) : undefined,
          printSide: p.print_side,
          bindingType: p.binding_type,
          sheetsUsed: Number(p.sheets_used),
          impressionsUsed: Number(p.impressions_used),
          materialCost: options.includeCosts ? toMoneyNumber(parseDecimal4(p.material_cost)) : 0,
          status: p.status,
        })),
      },
      totals: {
        subtotal: totalRev,
        taxAmount: 0,
        total: totalRev,
        totalCost: options.includeCosts ? totalCost : undefined,
        grossProfit: options.includeCosts ? Math.round((totalRev - totalCost) * 100) / 100 : undefined,
      },
      notes: '',
      attachments: await fetchAttachmentsFor(['exam_batch', 'exam_paper'], id),
    };
  }

  if (kind === 'printing_job') {
    const jRes = await tx.query<any>(
      `SELECT pj.*, inv.invoice_number,
              c.email AS cust_email, c.phone AS cust_phone, c.billing_address AS cust_address,
              c.customer_code, c.account_role, c.department_code, c.company_name AS cust_company_name,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM printing_jobs pj
         LEFT JOIN invoices inv ON inv.company_id = pj.company_id AND inv.id = pj.invoice_id
         LEFT JOIN customers c ON c.company_id = pj.company_id AND c.id = pj.customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = pj.company_id AND cb.id = COALESCE(pj.branch_id, inv.branch_id)
        WHERE pj.company_id = $1 AND pj.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (jRes.rows.length === 0) throw new AccountingError(404, 'Printing job not found', 'NOT_FOUND');
    const pj = jRes.rows[0];
    const totalAmt = toMoneyNumber(parseDecimal4(pj.manual_selling_price));
    const totalCost = toMoneyNumber(parseDecimal4(pj.total_cost));
    const isDept = pj.account_role === 'department' || pj.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, pj.customer_id ? Number(pj.customer_id) : null, pj.branch_name, pj.branch_code, pj.branch_address, pj.branch_phone, pj.branch_id != null ? Number(pj.branch_id) : null, pj.notes);
    return {
      kind: 'printing_job' as const,
      id: Number(pj.id),
      documentNumber: pj.job_number,
      title: 'PRINTING JOB TICKET',
      status: pj.status,
      documentDate: String(pj.job_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Customer',
        id: pj.customer_id ? Number(pj.customer_id) : undefined,
        name: pj.cust_company_name
          ? String(pj.customer_name || '').startsWith(`${pj.cust_company_name} — `)
            ? pj.customer_name
            : pj.cust_company_name
          : pj.customer_name || 'Walk-in Customer',
        accountRole: pj.account_role || undefined,
        departmentName: isDept ? pj.cust_company_name || pj.customer_name : undefined,
        departmentCode: pj.department_code || undefined,
        parentSchoolName: pj.parent_school_name || undefined,
        parentAddress: pj.parent_billing_address || undefined,
        parentPhone: pj.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || pj.department_code || undefined,
        accountCode: pj.customer_code || undefined,
        email: pj.cust_email || '',
        phone: pj.cust_phone || '',
        address: pj.cust_address || '',
      },
      lines: [
        {
          description: `${pj.title} (${pj.pages} pp × ${pj.copies} copies, ${pj.print_side} · ${Number(pj.sheets_used)} sheets)`,
          quantity: 1,
          rate: totalAmt,
          amount: totalAmt,
          unitCost: options.includeCosts ? totalCost : undefined,
        },
      ],
      totals: {
        subtotal: totalAmt,
        taxAmount: 0,
        total: totalAmt,
        totalCost: options.includeCosts ? totalCost : undefined,
        grossProfit: options.includeCosts ? Math.round((totalAmt - totalCost) * 100) / 100 : undefined,
      },
      journalEntryNumber: await fetchJournalNumber(pj.journal_txn_id),
      linkedInvoiceId: pj.invoice_id ? Number(pj.invoice_id) : undefined,
      linkedInvoiceNumber: pj.invoice_number || undefined,
      notes: pj.notes || '',
      quickPrintMeta: {
        jobType: pj.job_type || 'photocopy',
        pages: Number(pj.pages) || 0,
        copies: Number(pj.copies) || 0,
        printSide: pj.print_side || 'single',
        sheetsUsed: Number(pj.sheets_used) || 0,
        impressionsUsed: Number(pj.impressions_used) || 0,
        paperCost: toMoneyNumber(parseDecimal4(pj.paper_cost)),
        tonerCost: toMoneyNumber(parseDecimal4(pj.toner_cost)),
        extraCost: toMoneyNumber(parseDecimal4(pj.extra_cost)),
      },
      attachments: await fetchAttachmentsFor(['printing_job'], id),
    };
  }

  if (kind === 'attachment') {
    const att = await getAttachmentForServing(tx, companyId, id);
    if (!att) throw new AccountingError(404, 'Attachment not found', 'ATTACHMENT_NOT_FOUND');
    let textPreview: string | null = null;
    if (
      options.attachmentsDir &&
      (att.content_type.startsWith('text/') ||
        att.content_type === 'application/json' ||
        att.original_name.endsWith('.csv') ||
        att.original_name.endsWith('.txt') ||
        att.original_name.endsWith('.json') ||
        att.original_name.endsWith('.md'))
    ) {
      const filePath = path.join(
        options.attachmentsDir,
        `company_${companyId}`,
        path.basename(att.storage_key)
      );
      if (fs.existsSync(filePath)) {
        textPreview = fs.readFileSync(filePath, 'utf8').slice(0, 50000);
      }
    }
    return {
      kind: 'attachment' as const,
      id: Number(att.id),
      documentNumber: `FILE-${att.id}`,
      title: att.original_name,
      status: 'stored',
      documentDate: String(att.created_at).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Linked Entity',
        name: `${att.entity_type} #${att.entity_id}`,
      },
      lines: [],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      fileMeta: {
        attachmentId: Number(att.id),
        originalName: att.original_name,
        contentType: att.content_type,
        sizeBytes: Number(att.size_bytes),
        sha256Hex: att.sha256_hex,
        entityType: att.entity_type,
        entityId: Number(att.entity_id),
        textPreview,
        previewUrl: `/api/attachments/${att.id}/preview`,
        downloadUrl: `/api/attachments/${att.id}/download`,
      },
      notes: att.notes || '',
      attachments: [],
    };
  }

  if (kind === 'sales_order') {
    const res = await tx.query<any>(
      `SELECT so.*, c.company_name AS customer_name, c.email, c.phone, c.billing_address,
              c.customer_code, c.account_role, c.department_code,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM sales_orders so
         JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN customer_branches cb ON cb.company_id = so.company_id AND cb.id = so.branch_id
        WHERE so.company_id = $1 AND so.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Sales order not found', 'NOT_FOUND');
    const so = res.rows[0];
    const lines = await tx.query<any>(
      `SELECT description, quantity::text, rate::text, amount::text, taxable
         FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2 ORDER BY line_order ASC, id ASC`,
      [companyId, id]
    );
    const isDept = so.account_role === 'department' || so.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, Number(so.customer_id), so.branch_name, so.branch_code, so.branch_address, so.branch_phone, so.branch_id != null ? Number(so.branch_id) : null, so.notes);
    const soGrossSubtotal = toMoneyNumber(parseDecimal4(so.gross_subtotal ?? so.subtotal));
    const soNetSubtotal = toMoneyNumber(parseDecimal4(so.subtotal));
    const soDiscountAmount = toMoneyNumber(parseDecimal4(so.discount_amount ?? 0));
    const soOtherCharges = toMoneyNumber(parseDecimal4(so.other_charges ?? 0));
    const soDiscountValue = so.discount_value != null ? Number(so.discount_value) : null;
    return {
      kind: 'sales_order' as const,
      id: Number(so.id),
      documentNumber: so.sales_order_number,
      title: 'SALES ORDER',
      status: so.status,
      documentDate: String(so.order_date).slice(0, 10),
      dueDate: so.due_date ? String(so.due_date).slice(0, 10) : undefined,
      currencyCode: so.currency_code || baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Customer',
        id: Number(so.customer_id),
        name: so.customer_name,
        accountRole: so.account_role || undefined,
        departmentName: isDept ? so.customer_name : undefined,
        departmentCode: so.department_code || undefined,
        parentSchoolName: so.parent_school_name || undefined,
        parentAddress: so.parent_billing_address || undefined,
        parentPhone: so.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || so.department_code || undefined,
        accountCode: so.customer_code || undefined,
        email: so.email || '',
        phone: so.phone || '',
        address: so.billing_address || '',
      },
      lines: lines.rows.map(l => ({
        description: l.description,
        quantity: Number(l.quantity),
        rate: toMoneyNumber(parseDecimal4(l.rate)),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
        taxable: Boolean(l.taxable),
      })),
      totals: {
        subtotal: soDiscountAmount > 0 || soOtherCharges > 0 ? soGrossSubtotal : soNetSubtotal,
        discount: soDiscountAmount > 0 ? soDiscountAmount : undefined,
        discountType: (so.discount_type as 'amount' | 'percent' | null) ?? null,
        discountValue: soDiscountValue,
        otherCharges: soOtherCharges > 0 ? soOtherCharges : undefined,
        taxRate: Number(so.tax_rate || 0),
        taxAmount: toMoneyNumber(parseDecimal4(so.tax_amount)),
        total: toMoneyNumber(parseDecimal4(so.total)),
      },
      notes: so.notes || '',
      attachments: await fetchAttachmentsFor(['sales_order'], id),
    };
  }

  if (kind === 'delivery_note') {
    const res = await tx.query<any>(
      `SELECT dn.*,
              c.company_name AS customer_name, c.email, c.phone, c.billing_address,
              COALESCE(NULLIF(dn.delivery_address, ''), NULLIF(cb.address, ''), NULLIF(c.shipping_address, ''), c.billing_address) AS effective_address,
              c.customer_code, c.account_role, c.department_code,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone,
              inv.invoice_number,
              so.sales_order_number
         FROM delivery_notes dn
         JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN invoices inv ON inv.company_id = dn.company_id AND inv.id = dn.invoice_id
         LEFT JOIN sales_orders so ON so.company_id = dn.company_id AND so.id = dn.sales_order_id
         LEFT JOIN customer_branches cb ON cb.company_id = dn.company_id AND cb.id = COALESCE(dn.branch_id, inv.branch_id, so.branch_id)
        WHERE dn.company_id = $1 AND dn.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
    const dn = res.rows[0];
    const [lines, proofRes, attemptsRes] = await Promise.all([
      tx.query<any>(
        `SELECT description, quantity_dispatched::text AS qty
           FROM delivery_note_lines WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY id ASC`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT * FROM delivery_proofs WHERE company_id = $1 AND delivery_note_id = $2 LIMIT 1`,
        [companyId, id]
      ),
      tx.query<any>(
        `SELECT attempt_number, attempted_at::text AS attempted_at, outcome, reason, notes, driver_name
           FROM delivery_attempts WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY attempt_number ASC`,
        [companyId, id]
      ),
    ]);
    const p = proofRes.rows[0] || null;
    const isDept = dn.account_role === 'department' || dn.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, Number(dn.customer_id), dn.branch_name, dn.branch_code, dn.branch_address, dn.branch_phone, dn.branch_id != null ? Number(dn.branch_id) : null, dn.notes);
    return {
      kind: 'delivery_note' as const,
      id: Number(dn.id),
      documentNumber: dn.delivery_number,
      title: 'DELIVERY NOTE / POD',
      status: dn.status,
      documentDate: String(dn.dispatch_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Deliver To',
        id: Number(dn.customer_id),
        name: dn.customer_name,
        accountRole: dn.account_role || undefined,
        departmentName: isDept ? dn.customer_name : undefined,
        departmentCode: dn.department_code || undefined,
        parentSchoolName: dn.parent_school_name || undefined,
        parentAddress: dn.parent_billing_address || undefined,
        parentPhone: dn.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || dn.department_code || undefined,
        accountCode: dn.customer_code || undefined,
        email: dn.email || '',
        phone: dn.phone || '',
        address: dn.effective_address || '',
      },
      lines: lines.rows.map(l => ({
        description: l.description,
        quantity: Number(l.qty),
        rate: 0,
        amount: 0,
      })),
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: dn.notes || '',
      deliveryMeta: {
        driverName: dn.driver_name || null,
        vehicleReg: dn.vehicle_reg || null,
        deliveryAddress: dn.effective_address || null,
        dispatchedAt: dn.dispatched_at ? new Date(dn.dispatched_at).toISOString() : null,
        deliveredAt: dn.delivered_at ? new Date(dn.delivered_at).toISOString() : null,
        recipientName: dn.recipient_name || p?.recipient_name || null,
        invoiceNumber: dn.invoice_number || null,
        salesOrderNumber: dn.sales_order_number || null,
        cancelledAt: dn.cancelled_at ? new Date(dn.cancelled_at).toISOString() : null,
        cancellationReason: dn.cancellation_reason || null,
        proof: p
          ? {
              recipientName: p.recipient_name,
              signatureDataUrl: p.signature_data_url,
              photoDataUrl: p.photo_data_url || null,
              remarks: p.remarks || null,
              gpsLatitude: p.gps_latitude != null ? Number(p.gps_latitude) : null,
              gpsLongitude: p.gps_longitude != null ? Number(p.gps_longitude) : null,
              gpsAccuracyMeters: p.gps_accuracy_meters != null ? Number(p.gps_accuracy_meters) : null,
              gpsCapturedAt: p.gps_captured_at ? new Date(p.gps_captured_at).toISOString() : null,
              deliveredAt: new Date(p.delivered_at).toISOString(),
              confirmationMode: p.confirmation_mode || 'standard',
              exceptionReason: p.exception_reason || null,
              serverVerifiedAt: new Date(p.server_verified_at).toISOString(),
            }
          : null,
        attempts: attemptsRes.rows.map((a: any) => ({
          attemptNumber: Number(a.attempt_number),
          attemptedAt: new Date(a.attempted_at).toISOString(),
          outcome: a.outcome,
          reason: a.reason,
          notes: a.notes || null,
          driverName: a.driver_name || null,
        })),
      },
      attachments: await fetchAttachmentsFor(['delivery_note'], id),
    };
  }

  if (kind === 'pos_receipt') {
    const res = await tx.query<any>(
      `SELECT p.*, COALESCE(c.company_name, 'Walk-in POS Customer') AS customer_name,
              c.customer_code, c.account_role, c.department_code, c.billing_address, c.phone, c.email,
              pc.company_name AS parent_school_name, pc.billing_address AS parent_billing_address, pc.phone AS parent_phone,
              inv.branch_id, cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM pos_orders p
         LEFT JOIN customers c ON c.company_id = p.company_id AND c.id = p.customer_id
         LEFT JOIN customers pc ON pc.company_id = c.company_id AND pc.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN invoices inv ON inv.company_id = p.company_id AND inv.id = p.invoice_id
         LEFT JOIN customer_branches cb ON cb.company_id = inv.company_id AND cb.id = inv.branch_id
        WHERE p.company_id = $1 AND p.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'POS receipt not found', 'NOT_FOUND');
    const p = res.rows[0];
    const lines = await tx.query<any>(
      `SELECT description, quantity::text, rate::text, amount::text
         FROM invoice_lines WHERE company_id = $1 AND invoice_id = $2 ORDER BY line_order ASC, id ASC`,
      [companyId, Number(p.invoice_id)]
    );
    const isDept = p.account_role === 'department' || p.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, p.customer_id ? Number(p.customer_id) : null, p.branch_name, p.branch_code, p.branch_address, p.branch_phone, p.branch_id != null ? Number(p.branch_id) : null, p.notes);
    return {
      kind: 'pos_receipt' as const,
      id: Number(p.id),
      documentNumber: p.receipt_number,
      title: 'POS COUNTER RECEIPT',
      status: p.status,
      documentDate: String(p.order_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Customer',
        id: p.customer_id ? Number(p.customer_id) : undefined,
        name: p.customer_name,
        accountRole: p.account_role || undefined,
        departmentName: isDept ? p.customer_name : undefined,
        departmentCode: p.department_code || undefined,
        parentSchoolName: p.parent_school_name || undefined,
        parentAddress: p.parent_billing_address || undefined,
        parentPhone: p.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || p.department_code || undefined,
        accountCode: p.customer_code || undefined,
        email: p.email || '',
        phone: p.phone || '',
        address: p.billing_address || '',
      },
      lines: lines.rows.map(l => ({
        description: l.description,
        quantity: Number(l.quantity),
        rate: toMoneyNumber(parseDecimal4(l.rate)),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
      })),
      totals: {
        subtotal: toMoneyNumber(parseDecimal4(p.net_subtotal)),
        taxAmount: toMoneyNumber(parseDecimal4(p.tax_amount)),
        total: toMoneyNumber(parseDecimal4(p.total)),
      },
      notes: p.notes || '',
      attachments: [],
    };
  }

  if (kind === 'purchase_requisition') {
    const res = await tx.query<any>(
      `SELECT * FROM purchase_requisitions WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Purchase requisition not found', 'NOT_FOUND');
    const pr = res.rows[0];
    const lines = await tx.query<any>(
      `SELECT description, quantity::text, estimated_unit_cost::text
         FROM purchase_requisition_lines WHERE company_id = $1 AND requisition_id = $2 ORDER BY line_order ASC, id ASC`,
      [companyId, id]
    );
    return {
      kind: 'purchase_requisition' as const,
      id: Number(pr.id),
      documentNumber: pr.requisition_number,
      title: 'PURCHASE REQUISITION',
      status: pr.status,
      documentDate: String(pr.req_date).slice(0, 10),
      dueDate: pr.needed_by_date ? String(pr.needed_by_date).slice(0, 10) : undefined,
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Demand Source', name: String(pr.demand_source || 'Internal') },
      lines: lines.rows.map(l => {
        const qty = Number(l.quantity || 0);
        const rate = toMoneyNumber(parseDecimal4(l.estimated_unit_cost || 0));
        return { description: l.description, quantity: qty, rate, amount: Math.round(qty * rate * 100) / 100 };
      }),
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: pr.notes || '',
      attachments: [],
    };
  }

  if (kind === 'goods_receipt') {
    if (options.canReadBills === false) {
      throw new AccountingError(403, 'Insufficient permissions to view goods receipts', 'FORBIDDEN');
    }
    const res = await tx.query<any>(
      `SELECT gr.*, v.company_name AS vendor_name, v.vendor_code, v.email, v.phone, v.address
         FROM goods_receipts gr
         JOIN vendors v ON v.company_id = gr.company_id AND v.id = gr.vendor_id
        WHERE gr.company_id = $1 AND gr.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Goods receipt not found', 'NOT_FOUND');
    const gr = res.rows[0];
    const lines = await tx.query<any>(
      `SELECT COALESCE(i.name, 'Item #' || l.item_id::text) AS description, l.quantity_received::text, l.unit_cost::text
         FROM goods_receipt_lines l
         LEFT JOIN inventory_items i ON i.company_id = l.company_id AND i.id = l.item_id
        WHERE l.company_id = $1 AND l.goods_receipt_id = $2 ORDER BY l.id ASC`,
      [companyId, id]
    );
    const mapped = lines.rows.map(l => {
      const qty = Number(l.quantity_received || 0);
      const rate = toMoneyNumber(parseDecimal4(l.unit_cost || 0));
      return { description: l.description, quantity: qty, rate, amount: Math.round(qty * rate * 100) / 100 };
    });
    const total = mapped.reduce((s, l) => s + l.amount, 0);
    return {
      kind: 'goods_receipt' as const,
      id: Number(gr.id),
      documentNumber: gr.receipt_number,
      title: 'GOODS RECEIVED NOTE (GRN)',
      status: gr.status,
      documentDate: String(gr.receipt_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Supplier',
        id: Number(gr.vendor_id),
        name: gr.vendor_name,
        accountCode: gr.vendor_code || undefined,
        email: gr.email || '',
        phone: gr.phone || '',
        address: gr.address || '',
      },
      lines: mapped,
      totals: { subtotal: total, taxAmount: 0, total },
      journalEntryNumber: await fetchJournalNumber(gr.journal_txn_id),
      notes: gr.notes || '',
      attachments: [],
    };
  }

  if (kind === 'vendor_credit') {
    if (options.canReadBills === false) {
      throw new AccountingError(403, 'Insufficient permissions to view vendor credits', 'FORBIDDEN');
    }
    const res = await tx.query<any>(
      `SELECT vc.*, v.company_name AS vendor_name, v.vendor_code, v.email, v.phone, v.address
         FROM vendor_credits vc
         JOIN vendors v ON v.company_id = vc.company_id AND v.id = vc.vendor_id
        WHERE vc.company_id = $1 AND vc.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Vendor credit not found', 'NOT_FOUND');
    const vc = res.rows[0];
    const totalNum = toMoneyNumber(parseDecimal4(vc.total));
    return {
      kind: 'vendor_credit' as const,
      id: Number(vc.id),
      documentNumber: vc.credit_number,
      title: 'SUPPLIER CREDIT / DEBIT NOTE',
      status: vc.status,
      documentDate: String(vc.credit_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Vendor / Supplier',
        id: Number(vc.vendor_id),
        name: vc.vendor_name,
        accountCode: vc.vendor_code || undefined,
        email: vc.email || '',
        phone: vc.phone || '',
        address: vc.address || '',
      },
      lines: [{ description: vc.memo || 'Vendor Credit', quantity: 1, rate: totalNum, amount: totalNum }],
      totals: { subtotal: totalNum, taxAmount: 0, total: totalNum },
      journalEntryNumber: await fetchJournalNumber(vc.journal_txn_id),
      notes: vc.memo || '',
      attachments: [],
    };
  }

  if (kind === 'supplier_payment') {
    if (options.canReadBills === false) {
      throw new AccountingError(403, 'Insufficient permissions to view supplier payments', 'FORBIDDEN');
    }
    const res = await tx.query<any>(
      `SELECT bp.*, v.company_name AS vendor_name, v.vendor_code, v.email, v.phone, v.address
         FROM bill_payments bp
         JOIN vendors v ON v.company_id = bp.company_id AND v.id = bp.vendor_id
        WHERE bp.company_id = $1 AND bp.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Supplier payment not found', 'NOT_FOUND');
    const bp = res.rows[0];
    const amt = toMoneyNumber(parseDecimal4(bp.amount));
    return {
      kind: 'supplier_payment' as const,
      id: Number(bp.id),
      documentNumber: bp.payment_number,
      title: 'SUPPLIER PAYMENT VOUCHER',
      status: bp.is_voided ? 'voided' : 'posted',
      documentDate: String(bp.payment_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Paid To Supplier',
        id: Number(bp.vendor_id),
        name: bp.vendor_name,
        accountCode: bp.vendor_code || undefined,
        email: bp.email || '',
        phone: bp.phone || '',
        address: bp.address || '',
      },
      lines: [
        {
          description: `Supplier Payment (${bp.payment_method || 'bank'})`,
          quantity: 1,
          rate: amt,
          amount: amt,
        },
      ],
      totals: { subtotal: amt, taxAmount: 0, total: amt, amountPaid: amt, balanceDue: 0 },
      journalEntryNumber: await fetchJournalNumber(bp.journal_txn_id),
      notes: bp.memo || '',
      attachments: [],
    };
  }

  if (kind === 'ap_payment_run') {
    if (options.canReadBills === false) {
      throw new AccountingError(403, 'Insufficient permissions to view payment runs', 'FORBIDDEN');
    }
    const res = await tx.query<any>(
      `SELECT * FROM ap_payment_runs WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'AP payment run not found', 'NOT_FOUND');
    const r = res.rows[0];
    const tot = toMoneyNumber(parseDecimal4(r.total_amount));
    return {
      kind: 'ap_payment_run' as const,
      id: Number(r.id),
      documentNumber: r.run_number,
      title: 'AP BATCH PAYMENT RUN',
      status: r.status,
      documentDate: String(r.payment_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Batch Reference', name: `Bank Account #${r.bank_account_id}` },
      lines: [{ description: `AP Payment Run ${r.run_number}`, quantity: 1, rate: tot, amount: tot }],
      totals: { subtotal: tot, taxAmount: 0, total: tot },
      notes: '',
      attachments: [],
    };
  }

  if (kind === 'expense_claim') {
    const res = await tx.query<any>(
      `SELECT * FROM expense_claims WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Expense claim not found', 'NOT_FOUND');
    const ex = res.rows[0];
    const amt = toMoneyNumber(parseDecimal4(ex.amount));
    return {
      kind: 'expense_claim' as const,
      id: Number(ex.id),
      documentNumber: ex.claim_number,
      title: 'EXPENSE CLAIM VOUCHER',
      status: ex.status,
      documentDate: String(ex.claim_date).slice(0, 10),
      currencyCode: ex.currency_code || baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Claimant', name: ex.claimant_name || 'Employee' },
      lines: [{ description: `${ex.category}: ${ex.description || 'Expense'}`, quantity: 1, rate: amt, amount: amt }],
      totals: { subtotal: amt, taxAmount: 0, total: amt },
      notes: ex.description || '',
      attachments: [],
    };
  }

  if (kind === 'journal_entry') {
    const res = await tx.query<any>(
      `SELECT * FROM journal_transactions WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Journal entry not found', 'NOT_FOUND');
    const jt = res.rows[0];
    const jlines = await tx.query<any>(
      `SELECT jl.description, jl.debit::text, jl.credit::text, a.code, a.name AS acct_name
         FROM journal_lines jl
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND jl.transaction_id = $2 ORDER BY jl.line_order ASC, jl.id ASC`,
      [companyId, id]
    );
    const totalDebit = jlines.rows.reduce((s, l) => s + toMoneyNumber(parseDecimal4(l.debit)), 0);
    return {
      kind: 'journal_entry' as const,
      id: Number(jt.id),
      documentNumber: jt.entry_number,
      title: 'GENERAL JOURNAL VOUCHER',
      status: jt.reversed_by_transaction_id ? 'reversed' : jt.status,
      documentDate: String(jt.txn_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Source', name: String(jt.source_type || 'manual') },
      lines: jlines.rows.map(l => {
        const d = toMoneyNumber(parseDecimal4(l.debit));
        const c = toMoneyNumber(parseDecimal4(l.credit));
        const amt = d > 0 ? d : c;
        return {
          description: `${l.code} ${l.acct_name}${l.description ? ` — ${l.description}` : ''} (${d > 0 ? 'DR' : 'CR'})`,
          quantity: 1,
          rate: amt,
          amount: amt,
        };
      }),
      totals: { subtotal: totalDebit, taxAmount: 0, total: totalDebit },
      journalEntryNumber: jt.entry_number,
      notes: jt.memo || '',
      attachments: [],
    };
  }

  if (kind === 'inventory_adjustment') {
    const res = await tx.query<any>(
      `SELECT ia.*
         FROM inventory_adjustments ia
        WHERE ia.company_id = $1 AND ia.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Inventory adjustment not found', 'NOT_FOUND');
    const a = res.rows[0];
    return {
      kind: 'inventory_adjustment' as const,
      id: Number(a.id),
      documentNumber: `ADJ-${a.id}`,
      title: 'INVENTORY ADJUSTMENT DOCUMENT',
      status: 'posted',
      documentDate: String(a.adj_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Adjustment Ref', name: `ADJ-${a.id}` },
      lines: [
        {
          description: a.memo || `Inventory Adjustment #${a.id}`,
          quantity: 1,
          rate: 0,
          amount: 0,
        },
      ],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      journalEntryNumber: await fetchJournalNumber(a.journal_txn_id),
      notes: a.memo || '',
      attachments: [],
    };
  }

  if (kind === 'inventory_transfer') {
    const res = await tx.query<any>(
      `SELECT * FROM stock_transfers WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Stock transfer not found', 'NOT_FOUND');
    const st = res.rows[0];
    return {
      kind: 'inventory_transfer' as const,
      id: Number(st.id),
      documentNumber: st.transfer_number,
      title: 'INVENTORY TRANSFER DOCUMENT',
      status: st.status,
      documentDate: String(st.transfer_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Transfer Route', name: `${st.from_location} -> ${st.to_location}` },
      lines: [],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: st.notes || '',
      attachments: [],
    };
  }

  if (kind === 'stocktake') {
    const res = await tx.query<any>(
      `SELECT * FROM stock_counts WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Stocktake not found', 'NOT_FOUND');
    const sc = res.rows[0];
    return {
      kind: 'stocktake' as const,
      id: Number(sc.id),
      documentNumber: sc.count_number,
      title: 'STOCKTAKE / CYCLE COUNT',
      status: sc.status,
      documentDate: String(sc.count_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Warehouse Count', name: sc.count_number },
      lines: [],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: sc.notes || '',
      attachments: [],
    };
  }

  if (kind === 'work_order' || kind === 'bom') {
    const res = await tx.query<any>(
      `SELECT wo.*, c.company_name AS customer_name, c.customer_code, c.account_role, c.department_code,
              c.billing_address, c.phone, c.email,
              p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
              so.branch_id, cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
         FROM work_orders wo
         LEFT JOIN customers c ON c.company_id = wo.company_id AND c.id = wo.customer_id
         LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
         LEFT JOIN sales_orders so ON so.company_id = wo.company_id AND so.id = wo.sales_order_id
         LEFT JOIN customer_branches cb ON cb.company_id = so.company_id AND cb.id = so.branch_id
        WHERE wo.company_id = $1 AND wo.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Work order not found', 'NOT_FOUND');
    const wo = res.rows[0];
    const isDept = wo.account_role === 'department' || wo.account_role === 'legacy_sub';
    const branch = await resolveFallbackBranch(tx, companyId, wo.customer_id ? Number(wo.customer_id) : null, wo.branch_name, wo.branch_code, wo.branch_address, wo.branch_phone, wo.branch_id != null ? Number(wo.branch_id) : null, wo.notes);
    return {
      kind: kind as UnifiedDocumentKind,
      id: Number(wo.id),
      documentNumber: kind === 'bom' ? `BOM-${wo.work_order_number}` : wo.work_order_number,
      title: kind === 'bom' ? 'BILL OF MATERIALS (BOM)' : 'PRODUCTION WORK ORDER',
      status: wo.status,
      documentDate: String(wo.created_at).slice(0, 10),
      dueDate: wo.due_date ? String(wo.due_date).slice(0, 10) : undefined,
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Customer',
        id: wo.customer_id ? Number(wo.customer_id) : undefined,
        name: wo.customer_name || `Customer #${wo.customer_id}`,
        accountRole: wo.account_role || undefined,
        departmentName: isDept ? wo.customer_name : undefined,
        departmentCode: wo.department_code || undefined,
        parentSchoolName: wo.parent_school_name || undefined,
        parentAddress: wo.parent_billing_address || undefined,
        parentPhone: wo.parent_phone || undefined,
        ...branch,
        branchAccountCode: branch.branchCode || wo.department_code || undefined,
        accountCode: wo.customer_code || undefined,
        email: wo.email || '',
        phone: wo.phone || '',
        address: wo.billing_address || '',
      },
      lines: [
        {
          description: `${wo.work_order_number} (${Number(wo.quantity_ordered)} units ordered)`,
          quantity: Number(wo.quantity_ordered),
          rate: 0,
          amount: 0,
        },
      ],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: wo.notes || '',
      attachments: [],
    };
  }

  if (kind === 'qc_inspection') {
    const res = await tx.query<any>(
      `SELECT qc.*, pj.job_number, pj.title AS job_title
         FROM quality_control_inspections qc
         JOIN printing_jobs pj ON pj.company_id = qc.company_id AND pj.id = qc.printing_job_id
        WHERE qc.company_id = $1 AND qc.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'QC inspection not found', 'NOT_FOUND');
    const qc = res.rows[0];
    return {
      kind: 'qc_inspection' as const,
      id: Number(qc.id),
      documentNumber: `QC-${qc.id}`,
      title: 'QUALITY CONTROL INSPECTION RECORD',
      status: qc.disposition,
      documentDate: String(qc.inspected_at).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Job Ticket', name: `${qc.job_number} — ${qc.job_title}` },
      lines: [
        {
          description: `Sample size ${qc.sample_size} · Defects ${qc.defect_count} · Disposition: ${qc.disposition}`,
          quantity: Number(qc.sample_size),
          rate: 0,
          amount: 0,
        },
      ],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: qc.notes || '',
      attachments: [],
    };
  }

  if (kind === 'dispatch_schedule') {
    const res = await tx.query<any>(
      `SELECT ds.*, dn.delivery_number
         FROM delivery_schedules ds
         LEFT JOIN delivery_notes dn ON dn.company_id = ds.company_id AND dn.id = ds.delivery_note_id
        WHERE ds.company_id = $1 AND ds.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Dispatch schedule not found', 'NOT_FOUND');
    const ds = res.rows[0];
    return {
      kind: 'dispatch_schedule' as const,
      id: Number(ds.id),
      documentNumber: `DISP-${ds.id}`,
      title: 'DISPATCH SCHEDULE',
      status: ds.status,
      documentDate: String(ds.scheduled_date).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Delivery Note', name: ds.delivery_number || `DN #${ds.delivery_note_id}` },
      lines: [
        {
          description: `Scheduled dispatch (${ds.time_window || 'Standard'})`,
          quantity: 1,
          rate: 0,
          amount: 0,
        },
      ],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: '',
      attachments: [],
    };
  }

  if (kind === 'contract_completion_receipt') {
    const payload = await getContractCompletionReceiptPayload(tx, companyId, { milestoneId: id });
    return {
      kind: 'contract_completion_receipt' as const,
      id: Number(payload.milestoneId),
      documentNumber: payload.receiptNumber,
      title: 'ASSESSMENT COMPLETION RECEIPT',
      status: payload.status,
      documentDate: String(payload.receiptIssuanceDate || payload.actualCompletionDate || payload.scheduledDate || '').slice(0, 10),
      currencyCode: payload.currencyCode || baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: payload.accountRole === 'department' || payload.accountRole === 'legacy_sub'
          ? 'Department / School Account'
          : 'School Institution',
        name: payload.customerName,
        address: payload.customerAddress,
        phone: payload.customerPhone,
        email: payload.customerEmail,
        accountCode: payload.customerCode,
        accountRole: payload.accountRole,
        departmentName: payload.departmentName,
        departmentCode: payload.departmentCode,
        parentSchoolName: payload.parentSchoolName,
        parentAddress: payload.parentAddress,
        parentPhone: payload.parentPhone,
        branchId: payload.branchId,
        branchName: payload.branchName,
        branchCode: payload.branchCode,
        branchAddress: payload.branchAddress,
        branchPhone: payload.branchPhone,
        branchAccountCode: payload.branchAccountCode,
      },
      lines: [
        {
          description: payload.item.description
            ? `Assessment #${payload.sequence}: ${payload.item.assessmentName} (${payload.item.description})`
            : `Assessment #${payload.sequence}: ${payload.item.assessmentName}`,
          quantity: 1,
          rate: payload.currentAssessmentCharge,
          amount: payload.currentAssessmentCharge,
        },
      ],
      totals: {
        subtotal: payload.currentAssessmentCharge,
        taxAmount: 0,
        total: payload.currentAssessmentCharge,
      },
      notes: payload.notes || '',
      attachments: [],
      receiptPayload: payload,
      contentHash: payload.contentHash,
    };
  }

  if (kind === 'customer_statement') {
    const res = await tx.query<any>(
      `SELECT cs.*, c.company_name AS customer_name, c.customer_code,
              cb.branch_name, cb.branch_code
         FROM customer_statements cs
         JOIN customers c ON c.company_id = cs.company_id AND c.id = cs.customer_id
         LEFT JOIN customer_branches cb ON cb.company_id = cs.company_id AND cb.id = cs.branch_id
        WHERE cs.company_id = $1 AND cs.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Customer statement not found', 'NOT_FOUND');
    const cs = res.rows[0];
    const scopeLabel =
      cs.statement_scope === 'consolidated'
        ? 'Consolidated Institution Statement'
        : cs.statement_scope === 'head_office'
          ? 'Head Office'
          : cs.branch_name || undefined;
    return {
      kind: 'customer_statement' as const,
      id: Number(cs.id),
      documentNumber: `STMT-${cs.customer_id}-${String(cs.period_end).slice(0, 10)}`,
      title: cs.statement_scope === 'consolidated' ? 'CONSOLIDATED INSTITUTION STATEMENT' : 'CUSTOMER ACCOUNT STATEMENT',
      status: 'issued',
      documentDate: String(cs.statement_date).slice(0, 10),
      currencyCode: cs.currency_code || baseCurrency,
      company: companyMeta,
      counterparty: {
        roleLabel: 'Customer',
        name: cs.customer_name,
        accountCode: cs.customer_code || undefined,
        branchId: cs.branch_id != null ? Number(cs.branch_id) : undefined,
        branchName: scopeLabel,
        branchCode: cs.branch_code || undefined,
      },
      lines: [
        {
          description: `${scopeLabel ? `${scopeLabel} · ` : ''}Account Activity (${String(cs.period_start).slice(0, 10)} to ${String(cs.period_end).slice(0, 10)})`,
          quantity: 1,
          rate: toMoneyNumber(parseDecimal4(cs.closing_balance)),
          amount: toMoneyNumber(parseDecimal4(cs.closing_balance)),
        },
      ],
      totals: {
        subtotal: toMoneyNumber(parseDecimal4(cs.opening_balance)),
        taxAmount: 0,
        total: toMoneyNumber(parseDecimal4(cs.closing_balance)),
      },
      notes: scopeLabel ? `Billing Scope: ${scopeLabel}` : '',
      attachments: [],
    };
  }

  if (kind === 'vendor_statement') {
    if (options.canReadBills === false) {
      throw new AccountingError(403, 'Insufficient permissions to view vendor statements', 'FORBIDDEN');
    }
    const res = await tx.query<any>(
      `SELECT vs.*, v.company_name AS vendor_name, v.vendor_code
         FROM vendor_statements vs
         JOIN vendors v ON v.company_id = vs.company_id AND v.id = vs.vendor_id
        WHERE vs.company_id = $1 AND vs.id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Vendor statement not found', 'NOT_FOUND');
    const vs = res.rows[0];
    return {
      kind: 'vendor_statement' as const,
      id: Number(vs.id),
      documentNumber: `STMT-VND-${vs.vendor_id}-${String(vs.period_end).slice(0, 10)}`,
      title: 'SUPPLIER ACCOUNT STATEMENT',
      status: 'issued',
      documentDate: String(vs.statement_date).slice(0, 10),
      currencyCode: vs.currency_code || baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Supplier', name: vs.vendor_name, accountCode: vs.vendor_code || undefined },
      lines: [
        {
          description: `Supplier Statement (${String(vs.period_start).slice(0, 10)} to ${String(vs.period_end).slice(0, 10)})`,
          quantity: 1,
          rate: toMoneyNumber(parseDecimal4(vs.closing_balance)),
          amount: toMoneyNumber(parseDecimal4(vs.closing_balance)),
        },
      ],
      totals: {
        subtotal: toMoneyNumber(parseDecimal4(vs.opening_balance)),
        taxAmount: 0,
        total: toMoneyNumber(parseDecimal4(vs.closing_balance)),
      },
      notes: '',
      attachments: [],
    };
  }

  if (kind === 'fiscal_report') {
    const res = await tx.query<any>(
      `SELECT * FROM report_export_snapshots WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, id]
    );
    if (res.rows.length === 0) throw new AccountingError(404, 'Report snapshot not found', 'NOT_FOUND');
    const rs = res.rows[0];
    return {
      kind: 'fiscal_report' as const,
      id: Number(rs.id),
      documentNumber: rs.report_key,
      title: 'FINANCIAL / TAX REPORT',
      status: rs.status,
      documentDate: String(rs.generated_at).slice(0, 10),
      currencyCode: baseCurrency,
      company: companyMeta,
      counterparty: { roleLabel: 'Report Format', name: String(rs.format || 'PDF').toUpperCase() },
      lines: [{ description: `Report Export: ${rs.report_key}`, quantity: 1, rate: 0, amount: 0 }],
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: '',
      attachments: [],
    };
  }

  throw new AccountingError(400, `Unsupported document kind '${kind}'`, 'INVALID_DOCUMENT_KIND');
}

export interface WorkflowInvoiceGenerationInput {
  sourceKind: 'contract' | 'contract_milestone' | 'exam_batch' | 'quick_print' | 'estimate' | 'custom';
  sourceRef?: string | null;
  customerId?: number | null;
  customerName?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerType?: 'school' | 'corporate' | 'individual' | 'government' | 'nonprofit';
  invoiceDate?: string | null;
  dueDate?: string | null;
  terms?: string | null;
  isSalesReceipt?: boolean;
  taxRate?: string | number | null;
  notes?: string | null;
  idempotencyKey?: string | null;
  lines: InvoiceLineInput[];
  postgresContractId?: number | null;
  postgresMilestoneNumber?: number | null;
  postgresExamBatchId?: number | null;
  postgresExamBatchGroupId?: number | null;
  postgresExamPaperIds?: number[] | null;
  postgresPrintingJobId?: number | null;
  autoDeliverCompleted?: boolean;
}

export async function generateInvoiceFromWorkflow(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: WorkflowInvoiceGenerationInput
) {
  // TEST-ONLY failure seam (env-gated, inert unless explicitly enabled). Lets an
  // isolated harness force a deterministic invoice-stage failure AFTER the job
  // and material issue have written, to prove the surrounding transaction rolls
  // back. Never active in production/dev (PMS_TEST_FAIL_INVOICE unset).
  if (process.env.PMS_TEST_FAIL_INVOICE === '1') {
    throw new AccountingError(500, 'TEST: forced invoice generation failure', 'TEST_FORCED_INVOICE_FAILURE');
  }

  let resolvedCustomerId = input.customerId && Number.isInteger(Number(input.customerId)) && Number(input.customerId) > 0
    ? Number(input.customerId)
    : null;

  if (resolvedCustomerId) {
    const check = await tx.query<{ id: number }>(
      `SELECT id FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, resolvedCustomerId]
    );
    if (check.rows.length === 0) {
      resolvedCustomerId = null;
    }
  }

  if (!resolvedCustomerId) {
    const targetName = String(input.customerName || '').trim();
    if (!targetName) {
      throw new AccountingError(400, 'Customer ID or customerName is required to generate an invoice', 'MISSING_CUSTOMER');
    }

    const byName = await tx.query<{ id: number }>(
      `SELECT id FROM customers
        WHERE company_id = $1 AND LOWER(TRIM(company_name)) = LOWER(TRIM($2))
        ORDER BY id ASC LIMIT 1`,
      [companyId, targetName]
    );
    if (byName.rows.length > 0) {
      resolvedCustomerId = Number(byName.rows[0].id);
    } else {
      const createdCust = await createCustomer(tx, companyId, actor, {
        name: targetName,
        companyName: targetName,
        customerType:
          input.customerType ||
          (input.sourceKind === 'contract' ||
          input.sourceKind === 'contract_milestone' ||
          input.sourceKind === 'exam_batch' ||
          targetName.toLowerCase().includes('school') ||
          targetName.toLowerCase().includes('academy')
            ? 'school'
            : 'corporate'),
        email: input.customerEmail || null,
        phone: input.customerPhone || null,
        billingAddress: input.customerAddress || null,
        terms: input.terms || 'Net 30',
      });
      resolvedCustomerId = createdCust.id;
    }
  }

  let examPaperIds = Array.isArray(input.postgresExamPaperIds)
    ? input.postgresExamPaperIds.map(Number).filter(n => Number.isInteger(n) && n > 0)
    : [];
  if (examPaperIds.length === 0 && input.postgresExamBatchId) {
    // P1-07: Batch-level eligibility must match the paper-level rule. If any
    // paper in the batch is not delivered (and not cancelled/invoiced), the
    // batch cannot be invoiced — regardless of whether it has a production job.
    const undelivered = await tx.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM exam_papers
        WHERE company_id = $1 AND batch_id = $2
          AND status NOT IN ('delivered', 'invoiced', 'cancelled')`,
      [companyId, Number(input.postgresExamBatchId)]
    );
    if (Number(undelivered.rows[0]?.count ?? 0) > 0) {
      throw new AccountingError(
        409,
        'Examination papers must be produced, QC-approved and delivered before this batch can be invoiced',
        'EXAM_BATCH_NOT_DELIVERED'
      );
    }

    // Only link papers that have a production job (WIP to relieve). Legacy
    // papers without a production job are delivered but have no WIP, so they
    // are invoiced via the invoice lines alone without exam linkage.
    const batchPapers = await tx.query<{ id: number }>(
      `SELECT id FROM exam_papers
        WHERE company_id = $1 AND batch_id = $2
          AND status = 'delivered' AND invoice_id IS NULL
          AND production_job_id IS NOT NULL
        ORDER BY id ASC`,
      [companyId, Number(input.postgresExamBatchId)]
    );
    examPaperIds = batchPapers.rows.map(r => Number(r.id));
  }
  if (examPaperIds.length === 0 && input.postgresExamBatchGroupId) {
    // Group-level eligibility: every paper in the group must be delivered (or
    // cancelled/invoiced) before the consolidated school invoice is posted.
    const undelivered = await tx.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
         FROM exam_papers p
         JOIN exam_assessment_batches b
           ON b.company_id = p.company_id AND b.id = p.batch_id
        WHERE p.company_id = $1 AND b.exam_batch_group_id = $2
          AND p.status NOT IN ('delivered', 'invoiced', 'cancelled')`,
      [companyId, Number(input.postgresExamBatchGroupId)]
    );
    if (Number(undelivered.rows[0]?.count ?? 0) > 0) {
      throw new AccountingError(
        409,
        'Examination papers must be produced, QC-approved and delivered before this group can be invoiced',
        'EXAM_GROUP_NOT_DELIVERED'
      );
    }
    const groupPapers = await tx.query<{ id: number }>(
      `SELECT p.id
         FROM exam_papers p
         JOIN exam_assessment_batches b
           ON b.company_id = p.company_id AND b.id = p.batch_id
        WHERE p.company_id = $1 AND b.exam_batch_group_id = $2
          AND p.status = 'delivered' AND p.invoice_id IS NULL
          AND p.production_job_id IS NOT NULL
        ORDER BY p.id ASC`,
      [companyId, Number(input.postgresExamBatchGroupId)]
    );
    examPaperIds = groupPapers.rows.map(r => Number(r.id));
  }

  // When converting a completed batch into a Sales Invoice, deliver any
  // completed / QC-passed / packed / dispatched papers atomically so the
  // attested delivery note + WIP -> COGS invariants remain satisfied.
  if (input.autoDeliverCompleted && examPaperIds.length > 0) {
    const pStatuses = await tx.query<{ id: number; status: string }>(
      `SELECT id, status FROM exam_papers
        WHERE company_id = $1 AND id = ANY($2::BIGINT[])
        ORDER BY id ASC
        FOR UPDATE`,
      [companyId, examPaperIds]
    );
    for (const ps of pStatuses.rows) {
      if (['completed', 'qc_passed', 'packed', 'dispatched'].includes(ps.status)) {
        await deliverExamPaper(tx, companyId, actor, Number(ps.id), {
          dispatchDate: input.invoiceDate ?? null,
          notes: input.notes ?? 'Auto-delivered upon Sales Invoice conversion',
          reuseExisting: true,
        });
      }
    }
  }

  const created = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
    customerId: resolvedCustomerId,
    invoiceDate: input.invoiceDate,
    dueDate: input.dueDate,
    terms: input.terms,
    isSalesReceipt: Boolean(input.isSalesReceipt),
    taxRate: input.taxRate ?? 0,
    notes: input.notes,
    idempotencyKey: input.idempotencyKey || null,
    lines: input.lines,
  });

  const invoiceId = Number(created.invoice.id);

  // Paper-level linkage is authoritative for examination invoices. It validates
  // delivery/QC eligibility, prevents double invoicing and relieves WIP to COGS
  // exactly once. Skipped on idempotent replay because the original transaction
  // already performed the link.
  let examLink: Awaited<ReturnType<typeof linkExamPapersToInvoice>> | null = null;
  if (examPaperIds.length > 0 && !created.idempotentReplay) {
    examLink = await linkExamPapersToInvoice(tx, companyId, actor, {
      invoiceId,
      customerId: resolvedCustomerId,
      paperIds: examPaperIds,
    });
  }

  // Optionally link to Postgres contract milestone, exam batch, or printing job if present
  if (input.postgresContractId && input.postgresMilestoneNumber) {
    await tx.query(
      `UPDATE contract_assessment_milestones
          SET linked_invoice_id = $4
        WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3`,
      [companyId, Number(input.postgresContractId), Number(input.postgresMilestoneNumber), invoiceId]
    );
  }
  if (input.postgresExamBatchId) {
    await tx.query(
      `UPDATE exam_assessment_batches
          SET invoice_id = $3
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(input.postgresExamBatchId), invoiceId]
    );
  }
  if (input.postgresExamBatchGroupId) {
    await tx.query(
      `UPDATE exam_batch_groups
          SET invoice_id = $3, status = 'invoiced'
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(input.postgresExamBatchGroupId), invoiceId]
    );
    await tx.query(
      `UPDATE exam_assessment_batches
          SET invoice_id = $3
        WHERE company_id = $1 AND exam_batch_group_id = $2`,
      [companyId, Number(input.postgresExamBatchGroupId), invoiceId]
    );
  }
  if (input.postgresPrintingJobId) {
    // The first invoice owns the job. Keeping the original link means a second
    // attempt to bill the same job is rejected by the WIP relief below instead
    // of silently moving the job to the newer invoice.
    await tx.query(
      `UPDATE printing_jobs
          SET invoice_id = COALESCE(invoice_id, $3)
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(input.postgresPrintingJobId), invoiceId]
    );
  }

  // A quick-print job already moved its materials into WIP when the desk posted
  // it (inventory out, WIP in). Billing must relieve that WIP to COGS once, the
  // same way examination papers and delivered production jobs do. Without this
  // the job's cost never reaches COGS and the invoice carries a phantom cost.
  let quickPrintLink: Awaited<ReturnType<typeof linkQuickPrintJobToInvoice>> | null = null;
  if (
    input.sourceKind === 'quick_print' &&
    input.postgresPrintingJobId &&
    !created.idempotentReplay
  ) {
    quickPrintLink = await linkQuickPrintJobToInvoice(tx, companyId, actor, {
      jobId: Number(input.postgresPrintingJobId),
      invoiceId,
    });
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'WORKFLOW_INVOICE_GENERATED',
    tableName: 'invoices',
    recordId: invoiceId,
    newValues: {
      sourceKind: input.sourceKind,
      sourceRef: input.sourceRef || null,
      invoiceNumber: created.invoice.invoiceNumber,
      customerId: resolvedCustomerId,
      examPaperIds,
      examLink,
      quickPrintLink,
    },
  });

  return { ...created, examLink, quickPrintLink };
}
