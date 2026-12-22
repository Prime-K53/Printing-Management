import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import { getContractCompletionReceiptPayload } from './printingRecordsService.ts';
import { loadServerConfig } from '../config.ts';
import {
  buildPublicVerificationProjection,
  mapStatusToVerificationState,
  normalizeDocumentKind,
  resolveDocumentRegistryEntry,
  type PublicVerificationProjection,
  type VerificationState,
} from '../../shared/documentRegistry.ts';

export class VerificationUnavailableError extends AccountingError {
  constructor(message = 'Document verification service is temporarily unavailable') {
    super(503, message, 'VERIFICATION_UNAVAILABLE');
  }
}

export interface QrVerificationResult extends PublicVerificationProjection {
  companyId?: number;
  documentHash?: string | null;
  createdAt?: string;
}

/**
 * Deterministic key for QR HMAC lookup & AES-256-GCM token encryption.
 * In production, uses QR_TOKEN_KEY or AUTH_SESSION_SECRET (enforced by server config).
 * In dev/test when neither is set, uses server config's consistent dev secret so
 * tokens remain verifiable across process restarts while never relying on a prod default.
 */
function getQrSecretKey(): string {
  const envKey = (process.env.QR_TOKEN_KEY || process.env.AUTH_SESSION_SECRET || '').trim();
  if (envKey) return envKey;
  return loadServerConfig().authSessionSecret;
}

function qrTokenLookup(token: string): string {
  return crypto.createHmac('sha256', getQrSecretKey()).update(token).digest('hex');
}

function deriveEncryptionKey(): Buffer {
  return crypto.createHash('sha256').update(`${getQrSecretKey()}:qr-token-enc-v1`).digest();
}

function encryptToken(token: string): string {
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptToken(payload: string | null | undefined): string | null {
  if (!payload) return null;
  const parts = String(payload).split(':');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const ciphertext = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function buildVerificationPortalUrl(options: {
  baseUrl?: string;
  docType?: string;
  documentKind?: string;
  documentNumber?: string;
  token: string;
}): string {
  const baseUrl = (options.baseUrl || '').replace(/\/+$/, '');
  const entry = resolveDocumentRegistryEntry(options.docType || options.documentKind);
  const docLabel = String(
    options.docType || entry?.docTypes?.[0] || options.documentKind || 'DOCUMENT'
  )
    .trim()
    .toUpperCase();
  const docNum = String(options.documentNumber || '').trim();
  const query = `doc=${encodeURIComponent(docLabel)}&num=${encodeURIComponent(docNum)}&tok=${encodeURIComponent(
    options.token
  )}`;
  return baseUrl ? `${baseUrl}/verify?${query}` : `/verify?${query}`;
}

export function computeSnapshotKeyId(canonicalKind: string, documentNumber: string): number {
  const digest = crypto
    .createHash('sha256')
    .update(`${canonicalKind}:${documentNumber.trim()}`)
    .digest();
  // Positive 45-bit integer well within PostgreSQL BIGINT & JS Number.MAX_SAFE_INTEGER
  const hi = digest.readUInt32BE(0) & 0x1fff;
  const lo = digest.readUInt32BE(4);
  return Math.max(1, hi * 0x100000000 + lo);
}

function sha256Canonical(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

interface LiveDocumentLookup {
  found: boolean;
  status?: string;
  documentNumber?: string;
  issueDate?: string;
  authoritativeHash?: string | null;
  explicitHash?: string | null;
}

async function lookupLiveDocumentRecord(
  tx: Transaction,
  companyId: number | undefined,
  canonicalKind: string,
  documentId: number,
  storedMeta?: Record<string, unknown> | null
): Promise<LiveDocumentLookup> {
  if (!companyId || !canonicalKind || !documentId) {
    return { found: false };
  }

  const k = normalizeDocumentKind(canonicalKind);

  try {
    if (k === 'invoice' || k === 'sales_receipt' || k === 'examination_invoice') {
      const res = await tx.query<any>(
        `SELECT id, invoice_number AS doc_number, status, invoice_date::text AS issue_date,
                customer_id, subtotal::text, tax_amount::text, total::text
           FROM invoices WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'sent').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'invoice',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
            sub: r.subtotal,
            tax: r.tax_amount,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'pos_receipt') {
      const res = await tx.query<any>(
        `SELECT id, receipt_number AS doc_number, status, order_date::text AS issue_date,
                customer_id, net_subtotal::text, tax_amount::text, total::text
           FROM pos_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'completed').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'pos_receipt',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
            sub: r.net_subtotal,
            tax: r.tax_amount,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'estimate') {
      const res = await tx.query<any>(
        `SELECT id, estimate_number AS doc_number, status, estimate_date::text AS issue_date,
                customer_id, subtotal::text, tax_amount::text, total::text
           FROM estimates WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'pending').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'estimate',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
            sub: r.subtotal,
            tax: r.tax_amount,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'quote') {
      const res = await tx.query<any>(
        `SELECT id, quote_number AS doc_number, status, created_at::text AS issue_date,
                customer_id, total::text, current_version
           FROM quotes WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'draft').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'quote',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            ver: Number(r.current_version || 1),
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'sales_order') {
      const res = await tx.query<any>(
        `SELECT id, sales_order_number AS doc_number, status, order_date::text AS issue_date,
                customer_id, subtotal::text, tax_amount::text, total::text
           FROM sales_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'draft').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'sales_order',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
            sub: r.subtotal,
            tax: r.tax_amount,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'delivery_note') {
      const res = await tx.query<any>(
        `SELECT id, delivery_number AS doc_number, status, dispatch_date::text AS issue_date, customer_id
           FROM delivery_notes WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'prepared').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'delivery_note',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'payment_receipt') {
      const res = await tx.query<any>(
        `SELECT id, payment_number AS doc_number,
                CASE WHEN is_voided THEN 'voided' ELSE 'posted' END AS status,
                payment_date::text AS issue_date, customer_id, amount::text, payment_method
           FROM payments WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'posted').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'payment_receipt',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
            amt: r.amount,
            m: r.payment_method,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'advance_payment_receipt') {
      const res = await tx.query<any>(
        `SELECT id, advance_number AS doc_number, status,
                payment_date::text AS issue_date, customer_id, amount::text, payment_method, source_type
           FROM customer_advances WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'posted').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'advance_payment_receipt',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
            amt: r.amount,
            m: r.payment_method,
            src: r.source_type,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'credit_memo') {
      const res = await tx.query<any>(
        `SELECT id, credit_number AS doc_number, status, credit_date::text AS issue_date,
                customer_id, subtotal::text, tax_amount::text, total::text
           FROM credit_memos WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'open').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'credit_memo',
            id: Number(r.id),
            num: r.doc_number,
            cust: Number(r.customer_id),
            date: r.issue_date,
            sub: r.subtotal,
            tax: r.tax_amount,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'purchase_order') {
      const res = await tx.query<any>(
        `SELECT id, po_number AS doc_number, status, po_date::text AS issue_date, vendor_id, total::text
           FROM purchase_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'open').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'purchase_order',
            id: Number(r.id),
            num: r.doc_number,
            vend: Number(r.vendor_id),
            date: r.issue_date,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'purchase_requisition') {
      const res = await tx.query<any>(
        `SELECT id, requisition_number AS doc_number, status, req_date::text AS issue_date
           FROM purchase_requisitions WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'draft').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'purchase_requisition',
            id: Number(r.id),
            num: r.doc_number,
            date: r.issue_date,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'goods_receipt') {
      const res = await tx.query<any>(
        `SELECT id, receipt_number AS doc_number, status, receipt_date::text AS issue_date,
                purchase_order_id, vendor_id
           FROM goods_receipts WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'received').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'goods_receipt',
            id: Number(r.id),
            num: r.doc_number,
            po: Number(r.purchase_order_id),
            vend: Number(r.vendor_id),
            date: r.issue_date,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'bill') {
      const res = await tx.query<any>(
        `SELECT id, bill_number AS doc_number, status, bill_date::text AS issue_date, vendor_id, total::text
           FROM bills WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'open').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'bill',
            id: Number(r.id),
            num: r.doc_number,
            vend: Number(r.vendor_id),
            date: r.issue_date,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'vendor_credit') {
      const res = await tx.query<any>(
        `SELECT id, credit_number AS doc_number, status, credit_date::text AS issue_date, vendor_id, total::text
           FROM vendor_credits WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'open').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'vendor_credit',
            id: Number(r.id),
            num: r.doc_number,
            vend: Number(r.vendor_id),
            date: r.issue_date,
            tot: r.total,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'supplier_payment') {
      const res = await tx.query<any>(
        `SELECT id, payment_number AS doc_number,
                CASE WHEN is_voided THEN 'voided' ELSE 'posted' END AS status,
                payment_date::text AS issue_date, vendor_id, amount::text
           FROM bill_payments WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'posted').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'supplier_payment',
            id: Number(r.id),
            num: r.doc_number,
            vend: Number(r.vendor_id),
            date: r.issue_date,
            amt: r.amount,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'ap_payment_run') {
      const res = await tx.query<any>(
        `SELECT id, run_number AS doc_number, status, payment_date::text AS issue_date, total_amount::text
           FROM ap_payment_runs WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'posted').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'ap_payment_run',
            id: Number(r.id),
            num: r.doc_number,
            date: r.issue_date,
            tot: r.total_amount,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'customer_statement') {
      const res = await tx.query<any>(
        `SELECT id, customer_id, statement_date::text AS issue_date,
                period_start::text AS period_start, period_end::text AS period_end,
                opening_balance::text, closing_balance::text
           FROM customer_statements WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: 'issued',
          documentNumber: String(storedMeta?.documentNumber || `STMT-${r.customer_id}-${r.period_end}`),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'customer_statement',
            id: Number(r.id),
            cust: Number(r.customer_id),
            ps: r.period_start,
            pe: r.period_end,
            ob: r.opening_balance,
            cb: r.closing_balance,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'vendor_statement') {
      const res = await tx.query<any>(
        `SELECT id, vendor_id, statement_date::text AS issue_date,
                period_start::text AS period_start, period_end::text AS period_end,
                opening_balance::text, closing_balance::text
           FROM vendor_statements WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: 'issued',
          documentNumber: String(storedMeta?.documentNumber || `STMT-VND-${r.vendor_id}-${r.period_end}`),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'vendor_statement',
            id: Number(r.id),
            vend: Number(r.vendor_id),
            ps: r.period_start,
            pe: r.period_end,
            ob: r.opening_balance,
            cb: r.closing_balance,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'expense_claim') {
      const res = await tx.query<any>(
        `SELECT id, claim_number AS doc_number, status, claim_date::text AS issue_date, amount::text, currency_code
           FROM expense_claims WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'draft').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'expense_claim',
            id: Number(r.id),
            num: r.doc_number,
            date: r.issue_date,
            amt: r.amount,
            cur: r.currency_code,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'journal_entry') {
      const res = await tx.query<any>(
        `SELECT id, entry_number AS doc_number,
                CASE WHEN reversed_by_transaction_id IS NOT NULL THEN 'reversed' ELSE status END AS status,
                txn_date::text AS issue_date, source_type
           FROM journal_transactions WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'posted').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'journal_entry',
            id: Number(r.id),
            num: r.doc_number,
            date: r.issue_date,
            src: r.source_type,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'fiscal_report') {
      const res = await tx.query<any>(
        `SELECT id, report_key AS doc_number, status, generated_at::text AS issue_date, parameters_hash
           FROM report_export_snapshots WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'generated').toLowerCase(),
          documentNumber: String(storedMeta?.documentNumber || r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'fiscal_report',
            id: Number(r.id),
            key: r.doc_number,
            ph: r.parameters_hash,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'inventory_adjustment') {
      const res = await tx.query<any>(
        `SELECT id, ('ADJ-' || id::text) AS doc_number, adj_date::text AS issue_date, journal_txn_id
           FROM inventory_adjustments WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: 'posted',
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'inventory_adjustment',
            id: Number(r.id),
            date: r.issue_date,
            j: r.journal_txn_id,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'inventory_transfer') {
      const res = await tx.query<any>(
        `SELECT id, transfer_number AS doc_number, status, transfer_date::text AS issue_date,
                from_location, to_location
           FROM stock_transfers WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'posted').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'inventory_transfer',
            id: Number(r.id),
            num: r.doc_number,
            date: r.issue_date,
            from: r.from_location,
            to: r.to_location,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'stocktake') {
      const res = await tx.query<any>(
        `SELECT id, count_number AS doc_number, status, count_date::text AS issue_date
           FROM stock_counts WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'posted').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'stocktake',
            id: Number(r.id),
            num: r.doc_number,
            date: r.issue_date,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'work_order' || k === 'bom') {
      const res = await tx.query<any>(
        `SELECT id, work_order_number AS doc_number, status, created_at::text AS issue_date,
                quantity_ordered::text, bom_snapshot_json
           FROM work_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'open').toLowerCase(),
          documentNumber: k === 'bom' ? `BOM-${r.doc_number}` : String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k,
            id: Number(r.id),
            num: r.doc_number,
            qty: r.quantity_ordered,
            bom: k === 'bom' ? r.bom_snapshot_json : undefined,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'printing_job') {
      const res = await tx.query<any>(
        `SELECT id, job_number AS doc_number, status, created_at::text AS issue_date, job_type
           FROM printing_jobs WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'queued').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'printing_job',
            id: Number(r.id),
            num: r.doc_number,
            jt: r.job_type,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'qc_inspection') {
      const res = await tx.query<any>(
        `SELECT id, ('QC-' || id::text) AS doc_number, disposition AS status,
                inspected_at::text AS issue_date, printing_job_id, sample_size, defect_count
           FROM quality_control_inspections WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'approved').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'qc_inspection',
            id: Number(r.id),
            job: Number(r.printing_job_id),
            ss: Number(r.sample_size),
            dc: Number(r.defect_count),
          }),
        };
      }
      return { found: false };
    }

    if (k === 'dispatch_schedule') {
      const res = await tx.query<any>(
        `SELECT id, ('DISP-' || id::text) AS doc_number, status, scheduled_date::text AS issue_date, delivery_note_id
           FROM delivery_schedules WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'scheduled').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'dispatch_schedule',
            id: Number(r.id),
            dn: Number(r.delivery_note_id),
            date: r.issue_date,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'printing_contract' || k === 'contract_schedule') {
      const res = await tx.query<any>(
        `SELECT id, contract_number AS doc_number, status, start_date::text AS issue_date,
                total_prepaid_amount::text, total_assessments, academic_year
           FROM printing_contracts WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'active').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k,
            id: Number(r.id),
            num: r.doc_number,
            yr: r.academic_year,
            prepaid: r.total_prepaid_amount,
            assess: Number(r.total_assessments),
          }),
        };
      }
      return { found: false };
    }

    if (k === 'contract_completion_receipt') {
      try {
        const payload = await getContractCompletionReceiptPayload(tx, companyId, {
          milestoneId: documentId,
        });
        const status =
          payload.contractStatus === 'voided'
            ? 'voided'
            : payload.contractStatus === 'cancelled'
              ? 'cancelled'
              : payload.assessmentStatus || 'completed';
        return {
          found: true,
          status,
          documentNumber: String(payload.receiptNumber || storedMeta?.documentNumber || `${payload.contractNumber}-A${payload.sequence}`),
          issueDate: payload.receiptIssuanceDate
            ? String(payload.receiptIssuanceDate).slice(0, 10)
            : payload.actualCompletionDate
              ? String(payload.actualCompletionDate).slice(0, 10)
              : undefined,
          authoritativeHash: payload.contentHash,
        };
      } catch (err: any) {
        if (err instanceof AccountingError && err.statusCode === 404) {
          return { found: false };
        }
        throw err;
      }
    }

    if (k === 'exam_batch') {
      const res = await tx.query<any>(
        `SELECT id, ('EXM-BATCH-' || id::text) AS doc_number,
                CASE WHEN invoice_id IS NOT NULL THEN 'invoiced' ELSE 'recorded' END AS status,
                created_at::text AS issue_date, school_customer_id, learners_count, price_per_learner::text
           FROM exam_assessment_batches WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'recorded').toLowerCase(),
          documentNumber: String(r.doc_number),
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'exam_batch',
            id: Number(r.id),
            cust: Number(r.school_customer_id),
            lc: Number(r.learners_count),
            ppl: r.price_per_learner,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'redesign_exam') {
      const res = await tx.query<any>(
        `SELECT id, COALESCE(NULLIF(title, ''), 'EXM-RD-' || id::text) AS doc_number,
                status, created_at::text AS issue_date, total_marks::text, spec_jsonb
           FROM exam_redesigns WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'redesigned').toLowerCase(),
          documentNumber: `EXM-RD-${Number(r.id)}`,
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: sha256Canonical({
            k: 'redesign_exam',
            id: Number(r.id),
            marks: r.total_marks,
            spec: r.spec_jsonb,
          }),
        };
      }
      return { found: false };
    }

    if (k === 'payslip') {
      // Composite ID encoded as runId * 100000 + employeeId by payrollRoutes.ts
      const runId = Math.floor(documentId / 100000);
      const employeeId = documentId % 100000;
      if (runId > 0 && employeeId > 0) {
        const res = await tx.query<any>(
          `SELECT pr.id AS run_id, pr.run_number, pr.pay_date::text AS issue_date, pr.status,
                  ps.employee_id, ps.net_pay::text
             FROM pay_runs pr
             JOIN pay_stubs ps ON ps.company_id = pr.company_id AND ps.pay_run_id = pr.id
            WHERE pr.company_id = $1 AND pr.id = $2 AND ps.employee_id = $3
            LIMIT 1`,
          [companyId, runId, employeeId]
        );
        if (res.rows.length > 0) {
          const r = res.rows[0];
          return {
            found: true,
            status: String(r.status || 'processed').toLowerCase(),
            // Never expose employee name or ID in public documentNumber
            documentNumber: String(r.run_number),
            issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
            authoritativeHash: sha256Canonical({
              k: 'payslip',
              run: r.run_number,
              emp: Number(r.employee_id),
              net: r.net_pay,
              date: r.issue_date,
            }),
          };
        }
      }
      return { found: false };
    }

    if (k === 'attachment') {
      const res = await tx.query<any>(
        `SELECT a.id, COALESCE(a.approval_status, 'stored') AS status, a.created_at::text AS issue_date,
                sf.sha256_hex
           FROM attachments a
           JOIN stored_files sf ON sf.company_id = a.company_id AND sf.id = a.stored_file_id
          WHERE a.company_id = $1 AND a.id = $2 LIMIT 1`,
        [companyId, documentId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          found: true,
          status: String(r.status || 'stored').toLowerCase(),
          documentNumber: `ATT-${Number(r.id)}`,
          issueDate: r.issue_date ? String(r.issue_date).slice(0, 10) : undefined,
          authoritativeHash: String(r.sha256_hex || ''),
        };
      }
      return { found: false };
    }

    return { found: false };
  } catch (err: any) {
    throw new VerificationUnavailableError(
      `Verification lookup temporarily unavailable (${err?.message || 'database error'})`
    );
  }
}

async function resolveCompanyName(tx: Transaction, companyId: number | undefined): Promise<string | undefined> {
  if (!companyId) return undefined;
  try {
    const res = await tx.query<{ name: string }>(`SELECT name FROM companies WHERE id = $1 LIMIT 1`, [companyId]);
    return res.rows[0]?.name || undefined;
  } catch (err: any) {
    throw new VerificationUnavailableError(
      `Company identity lookup unavailable (${err?.message || 'database error'})`
    );
  }
}

async function mapVerificationRow(tx: Transaction, row: any): Promise<QrVerificationResult> {
  const companyId = row.company_id != null ? Number(row.company_id) : undefined;
  const rawKind = String(row.document_kind || '');
  const canonicalKind = normalizeDocumentKind(row.canonical_kind || rawKind);
  const entry = resolveDocumentRegistryEntry(canonicalKind);
  const documentId = Number(row.document_id);
  const storedMeta: Record<string, any> =
    row.metadata_json && typeof row.metadata_json === 'object' ? row.metadata_json : {};

  const revoked = row.revoked_at !== null && row.revoked_at !== undefined;
  const superseded = row.superseded_at !== null && row.superseded_at !== undefined;

  const live = await lookupLiveDocumentRecord(tx, companyId, canonicalKind, documentId, storedMeta);
  const companyName = await resolveCompanyName(tx, companyId);

  // Detect deleted record when it existed at issuance time (unless it is a pure snapshot record)
  const recordMissingAfterIssuance =
    !live.found && storedMeta.recordFound === true && storedMeta.snapshot !== true;

  let integrityStatus: 'verified' | 'mismatch' | 'not_applicable' | 'unavailable' = 'not_applicable';
  let integrityMismatch = false;

  if (entry?.integrityPolicy !== 'status_only' && row.document_hash && live.found && live.authoritativeHash) {
    const hashScope = String(storedMeta.hashScope || '');
    const expectedLive =
      hashScope === 'authoritative'
        ? live.authoritativeHash
        : storedMeta.authoritativeHash
        ? String(storedMeta.authoritativeHash)
        : null;

    if (expectedLive && hashScope === 'authoritative') {
      if (String(row.document_hash) !== String(live.authoritativeHash)) {
        integrityMismatch = true;
        integrityStatus = 'mismatch';
      } else {
        integrityStatus = 'verified';
      }
    } else if (storedMeta.authoritativeHash && String(storedMeta.authoritativeHash) !== String(live.authoritativeHash)) {
      integrityMismatch = true;
      integrityStatus = 'mismatch';
    } else {
      integrityStatus = 'verified';
    }
  } else if (row.document_hash && storedMeta.snapshot === true) {
    integrityStatus = 'verified';
  }

  let verificationState: VerificationState;
  let finalStatus = live.status || (storedMeta.snapshotStatus ? String(storedMeta.snapshotStatus) : 'authentic');
  if (revoked) {
    verificationState = 'revoked';
    finalStatus = 'revoked';
  } else if (superseded) {
    verificationState = 'superseded';
    finalStatus = 'superseded';
  } else if (recordMissingAfterIssuance) {
    verificationState = 'invalid';
    finalStatus = 'not_found';
  } else if (integrityMismatch) {
    verificationState = 'integrity_mismatch';
    finalStatus = 'integrity_mismatch';
  } else {
    verificationState = mapStatusToVerificationState(entry, live.status, {
      revoked,
      superseded,
      integrityMismatch,
    });
  }

  const voided = verificationState === 'void';
  const cancelled = verificationState === 'cancelled';
  const valid = verificationState === 'authentic';

  const projection = buildPublicVerificationProjection({
    valid,
    verificationState,
    documentKind: rawKind || canonicalKind,
    documentId,
    documentNumber: live.documentNumber || row.document_number || storedMeta.documentNumber || undefined,
    companyName,
    issueDate: live.issueDate || row.issue_date || storedMeta.issueDate || (row.created_at ? String(row.created_at).slice(0, 10) : undefined),
    status: finalStatus,
    documentVersion: Number(row.document_version ?? 1),
    integrityStatus,
    revoked,
    voided,
    cancelled,
    superseded,
  });

  // Preserve expected backward-compatible shape while enforcing safe-field allow-list
  return {
    ...projection,
    documentKind: rawKind || projection.documentKind,
    companyId,
    documentHash: row.document_hash ?? null,
    createdAt: row.created_at,
  };
}

export interface EnsureQrOptions {
  version?: number;
  contentHash?: string | null;
  baseUrl?: string;
  docType?: string;
  documentNumber?: string | null;
  issueDate?: string | null;
  snapshot?: boolean;
  metadata?: Record<string, unknown>;
}

export async function generateQrToken(
  tx: Transaction,
  companyId: number,
  documentKind: string,
  documentId: number,
  options: EnsureQrOptions = {}
): Promise<{
  token: string;
  hash: string;
  qrDataUrl: string;
  verifyUrl: string;
  reused: boolean;
  canonicalKind: string;
  documentId: number;
  documentNumber?: string;
  documentVersion: number;
  contentHash: string | null;
  createdAt?: string | null;
  sealedAt?: string | null;
}> {
  const entry = resolveDocumentRegistryEntry(options.docType || documentKind);
  const canonicalKind = entry?.kind || normalizeDocumentKind(documentKind);
  const storedKind = String(documentKind || canonicalKind).trim().toLowerCase();
  const hasExplicitVersion = options.version !== undefined && options.version !== null && Number(options.version) > 0;
  let version = hasExplicitVersion ? Math.max(1, Number(options.version)) : 1;

  // Query live record metadata & authoritative hash where applicable
  const live = await lookupLiveDocumentRecord(tx, companyId, canonicalKind, documentId, options.metadata);

  const effectiveDocNumber =
    String(options.documentNumber || live.documentNumber || '').trim() || undefined;
  const effectiveIssueDate =
    String(options.issueDate || live.issueDate || '').trim() || undefined;

  const hasAuthoritativeHash = Boolean(live.found && live.authoritativeHash);
  const callerSuppliedHash = options.contentHash ? String(options.contentHash).trim() : null;
  const effectiveContentHash = callerSuppliedHash || (hasAuthoritativeHash ? live.authoritativeHash! : null);
  const hashScope = !callerSuppliedHash && hasAuthoritativeHash ? 'authoritative' : callerSuppliedHash ? 'explicit' : 'none';

  const metadataPayload: Record<string, unknown> = {
    ...(options.metadata || {}),
    recordFound: live.found,
    snapshot: Boolean(options.snapshot || (!live.found && effectiveDocNumber && entry?.lookupStrategy !== 'db_table')),
    hashScope,
    ...(hasAuthoritativeHash ? { authoritativeHash: live.authoritativeHash } : {}),
    ...(effectiveDocNumber ? { documentNumber: effectiveDocNumber } : {}),
    ...(effectiveIssueDate ? { issueDate: effectiveIssueDate } : {}),
  };

  // Check for an existing active unrevoked, unsuperseded token
  const existingRes = await tx.query<any>(
    `SELECT id, qr_token_hash, encrypted_token, document_version, document_hash, document_number, metadata_json, created_at
       FROM document_qr_codes
      WHERE company_id = $1
        AND (canonical_kind = $2 OR lower(document_kind) = lower($3))
        AND document_id = $4
        AND revoked_at IS NULL
        AND superseded_at IS NULL
      ORDER BY id DESC
      LIMIT 1`,
    [companyId, canonicalKind, storedKind, documentId]
  );

  const QRCode = (await import('qrcode')).default;

  if (existingRes.rows.length > 0) {
    const existing = existingRes.rows[0];
    const existingVer = Number(existing.document_version ?? 1);
    if (!hasExplicitVersion) {
      version = existingVer;
    }
    const existingHash = existing.document_hash ? String(existing.document_hash) : null;
    const hashMatches =
      (!effectiveContentHash && !existingHash) ||
      (effectiveContentHash !== null && existingHash === effectiveContentHash);
    const decryptedToken = decryptToken(existing.encrypted_token);

    if (existingVer === version && hashMatches && decryptedToken) {
      const verifyUrl = buildVerificationPortalUrl({
        baseUrl: options.baseUrl,
        docType: options.docType || entry?.docTypes?.[0],
        documentKind: canonicalKind,
        documentNumber: effectiveDocNumber || existing.document_number || '',
        token: decryptedToken,
      });
      const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
        errorCorrectionLevel: verifyUrl.length > 100 ? 'L' : 'M',
        margin: 2,
        width: 384,
        color: { dark: '#000000', light: '#ffffff' },
      });
      return {
        token: decryptedToken,
        hash: String(existing.qr_token_hash),
        qrDataUrl,
        verifyUrl,
        reused: true,
        canonicalKind,
        documentId,
        documentNumber: effectiveDocNumber || existing.document_number || undefined,
        documentVersion: existingVer,
        contentHash: existingHash,
        createdAt: existing.created_at ? new Date(existing.created_at).toISOString() : null,
        sealedAt: existing.created_at ? new Date(existing.created_at).toISOString() : null,
      };
    }
  }

  // Mint new persistent token
  const salt = crypto.randomBytes(16).toString('hex');
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token + salt).digest('hex');
  const lookup = qrTokenLookup(token);
  const encryptedToken = encryptToken(token);

  const insRes = await tx.query<{ id: number }>(
    `INSERT INTO document_qr_codes (
       company_id, document_kind, canonical_kind, document_id, document_number,
       issue_date, integrity_policy, metadata_json, encrypted_token,
       qr_token_hash, qr_token_salt, token_lookup, document_version, document_hash
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14)
     RETURNING id, created_at`,
    [
      companyId,
      storedKind,
      canonicalKind,
      documentId,
      effectiveDocNumber || null,
      effectiveIssueDate || null,
      entry?.integrityPolicy || 'strict_hash',
      JSON.stringify(metadataPayload),
      encryptedToken,
      hash,
      salt,
      lookup,
      version,
      effectiveContentHash,
    ]
  );
  const newTokenId = Number(insRes.rows[0].id);
  const insertedAt = (insRes.rows[0] as any)?.created_at
    ? new Date((insRes.rows[0] as any).created_at).toISOString()
    : new Date().toISOString();

  // Supersede any older active tokens for the same document (version change or content change)
  if (existingRes.rows.length > 0) {
    await tx.query(
      `UPDATE document_qr_codes
          SET superseded_at = NOW(),
              superseded_by_token_id = $4
        WHERE company_id = $1
          AND (canonical_kind = $2 OR lower(document_kind) = lower($3))
          AND document_id = $5
          AND id <> $4
          AND revoked_at IS NULL
          AND superseded_at IS NULL`,
      [companyId, canonicalKind, storedKind, newTokenId, documentId]
    );
  }

  const verifyUrl = buildVerificationPortalUrl({
    baseUrl: options.baseUrl,
    docType: options.docType || entry?.docTypes?.[0],
    documentKind: canonicalKind,
    documentNumber: effectiveDocNumber || '',
    token,
  });
  const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
    errorCorrectionLevel: verifyUrl.length > 100 ? 'L' : 'M',
    margin: 2,
    width: 384,
    color: { dark: '#000000', light: '#ffffff' },
  });

  return {
    token,
    hash,
    qrDataUrl,
    verifyUrl,
    reused: false,
    canonicalKind,
    documentId,
    documentNumber: effectiveDocNumber,
    documentVersion: version,
    contentHash: effectiveContentHash,
    createdAt: insertedAt,
    sealedAt: insertedAt,
  };
}

export const ensureQrToken = generateQrToken;

export async function verifyQrToken(
  tx: Transaction,
  token: string
): Promise<QrVerificationResult> {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    return buildPublicVerificationProjection({
      valid: false,
      verificationState: 'invalid',
      status: 'missing_token',
      integrityStatus: 'not_applicable',
    });
  }

  let res: { rows: any[] };
  try {
    res = await tx.query<any>(
      `SELECT id, company_id, document_kind, canonical_kind, document_id, document_number,
              issue_date, document_version, document_hash, metadata_json,
              created_at, revoked_at, superseded_at
         FROM document_qr_codes
        WHERE token_lookup = $1
        LIMIT 1`,
      [qrTokenLookup(cleanToken)]
    );
  } catch (err: any) {
    throw new VerificationUnavailableError(
      `Verification lookup unavailable (${err?.message || 'database error'})`
    );
  }

  if (res.rows.length > 0) {
    return mapVerificationRow(tx, res.rows[0]);
  }

  // Legacy fallback: rows created before token_lookup or under an earlier key
  let allRes: { rows: any[] };
  try {
    allRes = await tx.query<any>(
      `SELECT id, company_id, document_kind, canonical_kind, document_id, document_number,
              issue_date, document_version, document_hash, metadata_json,
              created_at, revoked_at, superseded_at, qr_token_salt, qr_token_hash
         FROM document_qr_codes
        WHERE token_lookup IS NULL`
    );
  } catch (err: any) {
    throw new VerificationUnavailableError(
      `Verification fallback lookup unavailable (${err?.message || 'database error'})`
    );
  }

  for (const row of allRes.rows) {
    const computedHash = crypto
      .createHash('sha256')
      .update(cleanToken + row.qr_token_salt)
      .digest('hex');
    if (computedHash === row.qr_token_hash) {
      return mapVerificationRow(tx, row);
    }
  }

  return buildPublicVerificationProjection({
    valid: false,
    verificationState: 'invalid',
    status: 'not_recognised',
    integrityStatus: 'not_applicable',
  });
}

export async function revokeQrToken(
  tx: Transaction,
  companyId: number,
  documentKind: string,
  documentId: number
): Promise<void> {
  const canonicalKind = normalizeDocumentKind(documentKind);
  await tx.query(
    `UPDATE document_qr_codes
        SET revoked_at = NOW()
      WHERE company_id = $1
        AND (lower(document_kind) = lower($2) OR canonical_kind = $3)
        AND document_id = $4
        AND revoked_at IS NULL`,
    [companyId, documentKind, canonicalKind, documentId]
  );
}