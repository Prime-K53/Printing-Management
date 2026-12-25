import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import {
  AccountingError,
  ActorContext,
  createAccount,
  postJournalEntry,
  reverseJournalEntry,
} from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../../shared/decimal.ts';
import {
  assertIsoDate,
  checkRouteIdempotency,
  generateNextDocNumber,
  recalculateCustomerBalance,
  resolveCommercialContext,
  saveRouteIdempotency,
  todayIsoDate,
} from './commercialHelpers.ts';
import { resolveEligibleFinancialAccount } from './bankingService.ts';
import { tryQualifyAndAwardInvoiceReferral } from './invoiceReferralService.ts';

export type AdvanceSourceType = 'quote' | 'sales_order' | 'printing_contract' | 'unallocated';
// Non-GL bucket transfers only reclassify within GL 2320 (quote/sales_order).
// Moving funds to a printing contract crosses GL 2320 -> 2300 via allocateCustomerAdvanceToContract.
export type AdvanceDestType = 'quote' | 'sales_order';
export type AdvanceAllocationDestinationType = 'invoice' | 'printing_contract';
export type AdvanceAuditEventType =
  | 'advance_received'
  | 'receipt_posted'
  | 'receipt_reversed'
  | 'allocation_created'
  | 'partial_allocation'
  | 'allocation_reversed'
  | 'reallocation'
  | 'transfer_requested'
  | 'transfer_approved'
  | 'transfer_rejected'
  | 'refund_requested'
  | 'refund_approved'
  | 'refund_rejected'
  | 'refund_disbursed'
  | 'contract_allocated'
  | 'contract_released';

export type AdvanceReportType =
  | 'register'
  | 'available'
  | 'partially_allocated'
  | 'fully_allocated'
  | 'allocation_history'
  | 'refunds'
  | 'liability_summary'
  | 'ageing'
  | 'customer_balances'
  | 'invoice_reconciliation';

export interface BranchAccessScope {
  /** NULL = unrestricted (Head Office); array = strictly restricted to listed customer_branches.id values */
  allowedBranchIds: number[] | null;
}

function isBranchRestricted(scope?: BranchAccessScope): scope is { allowedBranchIds: number[] } {
  return scope !== undefined && scope.allowedBranchIds !== null;
}

export function assertBranchAllowed(
  branchId: number | null | undefined,
  scope?: BranchAccessScope,
  label = 'record'
): void {
  if (!isBranchRestricted(scope)) return;
  const bid = branchId !== null && branchId !== undefined ? Number(branchId) : null;
  if (bid === null || !scope.allowedBranchIds.includes(bid)) {
    throw new AccountingError(
      403,
      `Branch access denied: you are not authorized to access this ${label}`,
      'BRANCH_ACCESS_DENIED'
    );
  }
}

function pushBranchScopeCondition(
  conds: string[],
  params: unknown[],
  columnExpr: string,
  scope: BranchAccessScope | undefined,
  requestedBranchId?: number
): void {
  if (requestedBranchId !== undefined) {
    assertBranchAllowed(requestedBranchId, scope, 'branch');
    params.push(requestedBranchId);
    conds.push(`${columnExpr} = $${params.length}`);
    return;
  }
  if (!isBranchRestricted(scope)) return;
  if (scope.allowedBranchIds.length === 0) {
    conds.push('1 = 0');
    return;
  }
  params.push(scope.allowedBranchIds);
  conds.push(`${columnExpr} = ANY($${params.length}::bigint[])`);
}

export interface AdvanceBucket {
  docType: AdvanceSourceType;
  docId: number | null;
  docNumber: string | null;
  received4: bigint;
  allocated4: bigint;
  transferredOut4: bigint;
  transferredIn4: bigint;
  pendingTransferOut4: bigint;
  available4: bigint;
}

export interface AdvanceRecord {
  id: number;
  advanceNumber: string;
  customerId: number;
  customerName: string;
  customerAccountRole: string;
  departmentCode: string | null;
  departmentCustomerId: number;
  parentSchoolCustomerId: number | null;
  parentSchoolName: string | null;
  receivingBranchId: number | null;
  receivingBranchName: string | null;
  receivingBranchCode: string | null;
  sourceType: AdvanceSourceType;
  sourceId: number | null;
  sourceNumber: string | null;
  paymentDate: string;
  paymentMethod: string;
  referenceNumber: string | null;
  depositToAccountId: number;
  depositToAccountName: string;
  liabilityAccountId: number;
  originalLiabilityAccountId: number;
  reclassifiedToAccountId: number | null;
  reclassificationJournalTxnId: number | null;
  liabilityAccountCode: string | null;
  liabilityAccountName: string;
  currencyCode: string;
  exchangeRate: string;
  amount: number;
  amount4: string;
  allocatedAmount: number;
  allocatedAmount4: string;
  refundedAmount: number;
  refundedAmount4: string;
  availableBalance: number;
  availableBalance4: string;
  reservedRefundAmount: number;
  refundableBalance: number;
  status: string;
  supportingEvidenceNote: string | null;
  supportingEvidenceUrl: string | null;
  externalPaymentReference: string | null;
  description: string | null;
  relatedQuoteId: number | null;
  relatedQuoteNumber: string | null;
  relatedSalesOrderId: number | null;
  relatedSalesOrderNumber: string | null;
  relatedContractId: number | null;
  relatedContractNumber: string | null;
  relatedPrintingJobId: number | null;
  relatedPrintingJobNumber: string | null;
  relatedInvoiceId: number | null;
  relatedInvoiceNumber: string | null;
  memo: string | null;
  journalTxnId: number | null;
  bankTxnId: number | null;
  createdByUserId: number;
  createdByUsername: string | null;
  reversedAt: string | null;
  reversedByUsername: string | null;
  reversalReason: string | null;
  reversalJournalTxnId: number | null;
  createdAt: string;
  updatedAt: string;
}

async function writeAdvanceAuditEvent(
  tx: Transaction,
  event: {
    companyId: number;
    advanceId: number;
    customerId: number;
    eventType: AdvanceAuditEventType;
    amount4?: string | bigint;
    previousAvailable4?: string | bigint | null;
    resultingAvailable4?: string | bigint | null;
    relatedDocType?: string | null;
    relatedDocId?: number | null;
    relatedDocNumber?: string | null;
    journalTxnId?: number | null;
    actor: ActorContext;
    reason?: string | null;
    metadata?: Record<string, unknown> | null;
  }
): Promise<void> {
  const amtStr =
    event.amount4 === undefined
      ? '0.0000'
      : typeof event.amount4 === 'bigint'
        ? formatDecimal4(event.amount4 < 0n ? 0n : event.amount4)
        : formatDecimal4(parseDecimal4(event.amount4));
  const prevStr =
    event.previousAvailable4 === undefined || event.previousAvailable4 === null
      ? null
      : typeof event.previousAvailable4 === 'bigint'
        ? formatDecimal4(event.previousAvailable4)
        : formatDecimal4(parseDecimal4(event.previousAvailable4));
  const nextStr =
    event.resultingAvailable4 === undefined || event.resultingAvailable4 === null
      ? null
      : typeof event.resultingAvailable4 === 'bigint'
        ? formatDecimal4(event.resultingAvailable4)
        : formatDecimal4(parseDecimal4(event.resultingAvailable4));

  await tx.query(
    `INSERT INTO customer_advance_audit_events (
       company_id, advance_id, customer_id, event_type, amount,
       previous_available_balance, resulting_available_balance,
       related_doc_type, related_doc_id, related_doc_number,
       journal_txn_id, actor_user_id, actor_username, reason, metadata
     ) VALUES (
       $1, $2, $3, $4, $5::NUMERIC(19,4),
       $6::NUMERIC(19,4), $7::NUMERIC(19,4),
       $8, $9, $10,
       $11, $12, $13, $14, $15::jsonb
     )`,
    [
      event.companyId,
      event.advanceId,
      event.customerId,
      event.eventType,
      amtStr,
      prevStr,
      nextStr,
      event.relatedDocType ?? null,
      event.relatedDocId ?? null,
      event.relatedDocNumber ?? null,
      event.journalTxnId ?? null,
      event.actor.userId ?? null,
      event.actor.username ?? 'system',
      event.reason?.trim() || null,
      event.metadata ? JSON.stringify(event.metadata) : null,
    ]
  );
}

/**
 * Resolves (or lazily ensures) the dedicated Customer Advances Liability GL
 * account (2320). Explicitly excludes:
 *   - 2050 (Corporate Press Card — CreditCard)
 *   - 2300 (Unearned Contract Retainers — prepaid printing contracts & legacy deposits)
 *   - 2310 (Customer Wallet Funds — spend-only non-withdrawable wallets)
 */
export async function resolveCustomerAdvancesLiabilityAccount(
  tx: Transaction,
  companyId: number,
  actor: ActorContext
): Promise<{ id: number; code: string | null; name: string }> {
  const res = await tx.query<{ id: number; code: string | null; name: string }>(
    `SELECT id, code, name
       FROM accounts
      WHERE company_id = $1
        AND is_active = TRUE
        AND account_type IN ('OtherCurrentLiability', 'CurrentLiability')
        AND COALESCE(code, '') NOT IN ('2050', '2300', '2310')
        AND (
          LOWER(COALESCE(code, '')) = '2320'
          OR LOWER(COALESCE(name, '')) LIKE '%customer advance%'
        )
      ORDER BY CASE
                 WHEN LOWER(COALESCE(code, '')) = '2320' THEN 0
                 ELSE 1
               END, code ASC, id ASC
      LIMIT 1`,
    [companyId]
  );
  if (res.rows.length > 0) {
    return { id: Number(res.rows[0].id), code: res.rows[0].code, name: res.rows[0].name };
  }
  const created = await createAccount(tx, companyId, actor, {
    code: '2320',
    name: 'Customer Advances Liability',
    accountType: 'OtherCurrentLiability',
    detailType: 'other_current_liability',
    description:
      'Dedicated liability for verified customer advances and deposits received prior to invoicing (distinct from 2300 Unearned Contract Retainers and 2310 Customer Wallet Funds)',
  });
  return { id: Number(created.id), code: created.code || '2320', name: created.name };
}

function deriveAdvanceStatus(
  amount4: bigint,
  allocated4: bigint,
  refunded4: bigint,
  isReversed: boolean
): string {
  if (isReversed) return 'reversed';
  const remaining4 = amount4 - allocated4 - refunded4;
  if (allocated4 === 0n && refunded4 === 0n) return 'posted';
  if (remaining4 === 0n) {
    return refunded4 > 0n && allocated4 === 0n ? 'refunded' : 'allocated';
  }
  if (refunded4 > 0n && allocated4 === 0n) return 'partially_refunded';
  return 'partially_allocated';
}

function bucketKey(docType: AdvanceSourceType, docId: number | null): string {
  return docType === 'unallocated' ? 'unallocated:0' : `${docType}:${docId ?? 0}`;
}

function safeDocUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) return trimmed.slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed.slice(0, 500);
    }
  } catch {
    throw new AccountingError(400, 'Supporting evidence URL must be a valid http(s) or relative path', 'INVALID_EVIDENCE_URL');
  }
  throw new AccountingError(400, 'Supporting evidence URL must use http(s) or a relative path', 'INVALID_EVIDENCE_URL');
}

async function resolveAndValidateCustomerOwnership(
  tx: Transaction,
  companyId: number,
  customerId: number,
  receivingBranchId?: number | null
): Promise<{
  customerId: number;
  customerName: string;
  accountRole: string;
  departmentCode: string | null;
  departmentCustomerId: number;
  parentSchoolCustomerId: number | null;
  receivingBranchId: number | null;
}> {
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new AccountingError(400, 'A valid customerId is required', 'INVALID_CUSTOMER');
  }
  const cRes = await tx.query<{
    id: number;
    company_name: string;
    name: string;
    account_role: string;
    department_code: string | null;
    school_parent_customer_id: number | null;
  }>(
    `SELECT id, company_name, name, COALESCE(account_role, 'standalone') AS account_role,
            department_code, school_parent_customer_id
       FROM customers
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  if (cRes.rows.length === 0) {
    throw new AccountingError(404, `Customer ${customerId} not found`, 'CUSTOMER_NOT_FOUND');
  }
  const c = cRes.rows[0];
  let branchId: number | null = null;
  if (receivingBranchId !== undefined && receivingBranchId !== null) {
    const bid = Number(receivingBranchId);
    if (!Number.isInteger(bid) || bid <= 0) {
      throw new AccountingError(400, 'Invalid receivingBranchId', 'INVALID_BRANCH');
    }
    const bRes = await tx.query<{ id: number; customer_id: number }>(
      `SELECT id, customer_id FROM customer_branches WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, bid]
    );
    if (bRes.rows.length === 0 || Number(bRes.rows[0].customer_id) !== customerId) {
      throw new AccountingError(
        403,
        'Receiving branch does not belong to the specified customer account',
        'BRANCH_OWNERSHIP_MISMATCH'
      );
    }
    branchId = bid;
  }

  return {
    customerId: Number(c.id),
    customerName: c.company_name || c.name,
    accountRole: c.account_role,
    departmentCode: c.department_code || null,
    departmentCustomerId: Number(c.id),
    parentSchoolCustomerId: c.school_parent_customer_id ? Number(c.school_parent_customer_id) : null,
    receivingBranchId: branchId,
  };
}

async function resolveAndValidateEligibleSourceDoc(
  tx: Transaction,
  companyId: number,
  customerId: number,
  sourceType: AdvanceSourceType,
  sourceId?: number | null,
  options: { forTransferDest?: boolean } = {}
): Promise<{
  sourceType: AdvanceSourceType;
  sourceId: number | null;
  sourceNumber: string | null;
  docBranchId: number | null;
  docTotal4: bigint | null;
}> {
  if (sourceType === 'unallocated') {
    if (sourceId !== undefined && sourceId !== null) {
      throw new AccountingError(400, 'Unallocated advances must not specify a sourceId', 'INVALID_SOURCE');
    }
    return { sourceType: 'unallocated', sourceId: null, sourceNumber: null, docBranchId: null, docTotal4: null };
  }
  const sid = Number(sourceId);
  if (!Number.isInteger(sid) || sid <= 0) {
    throw new AccountingError(400, `A valid ${sourceType} ID is required`, 'INVALID_SOURCE');
  }

  if (sourceType === 'quote') {
    const qRes = await tx.query<{
      id: number;
      quote_number: string;
      customer_id: number;
      branch_id: number | null;
      status: string;
      total: string;
    }>(
      `SELECT id, quote_number, customer_id, branch_id, status, total::text
         FROM quotes
        WHERE company_id = $1 AND id = $2
        FOR SHARE`,
      [companyId, sid]
    );
    if (qRes.rows.length === 0) {
      throw new AccountingError(404, `Quotation ${sid} not found`, 'QUOTE_NOT_FOUND');
    }
    const q = qRes.rows[0];
    if (Number(q.customer_id) !== customerId) {
      throw new AccountingError(
        403,
        options.forTransferDest
          ? 'Cross-customer or cross-department advance transfers are strictly prohibited'
          : 'Quotation belongs to a different customer or department account',
        options.forTransferDest ? 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED' : 'CUSTOMER_MISMATCH'
      );
    }
    const eligibleQuoteStatuses = new Set(['accepted', 'converted_to_sales_order']);
    if (!eligibleQuoteStatuses.has(q.status)) {
      throw new AccountingError(
        422,
        `Quotation ${q.quote_number} in status "${q.status}" is not eligible for customer advances (must be accepted)`,
        'INELIGIBLE_SOURCE_STATUS'
      );
    }
    return {
      sourceType: 'quote',
      sourceId: Number(q.id),
      sourceNumber: q.quote_number,
      docBranchId: q.branch_id !== null ? Number(q.branch_id) : null,
      docTotal4: parseDecimal4(q.total),
    };
  }

  if (sourceType === 'printing_contract') {
    const cRes = await tx.query<{
      id: number;
      contract_number: string;
      school_customer_id: number;
      branch_id: number | null;
      status: string;
      funding_source: string;
      total_prepaid_amount: string;
    }>(
      `SELECT id, contract_number, school_customer_id, branch_id, status, funding_source, total_prepaid_amount::text
         FROM printing_contracts
        WHERE company_id = $1 AND id = $2
        FOR SHARE`,
      [companyId, sid]
    );
    if (cRes.rows.length === 0) {
      throw new AccountingError(404, `Printing contract ${sid} not found`, 'CONTRACT_NOT_FOUND');
    }
    const c = cRes.rows[0];
    if (Number(c.school_customer_id) !== customerId) {
      throw new AccountingError(
        403,
        options.forTransferDest
          ? 'Cross-customer or cross-department advance transfers are strictly prohibited'
          : 'Printing contract belongs to a different customer or department account',
        options.forTransferDest ? 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED' : 'CUSTOMER_MISMATCH'
      );
    }
    if (c.funding_source === 'legacy_wallet') {
      throw new AccountingError(
        422,
        `Printing contract ${c.contract_number} uses legacy wallet funding and cannot accept customer advances`,
        'LEGACY_WALLET_CONTRACT'
      );
    }
    const eligibleContractStatuses = new Set(['draft', 'active', 'suspended']);
    if (!eligibleContractStatuses.has(c.status)) {
      throw new AccountingError(
        422,
        `Printing contract ${c.contract_number} in status "${c.status}" is not eligible for customer advances`,
        'INELIGIBLE_SOURCE_STATUS'
      );
    }
    return {
      sourceType: 'printing_contract',
      sourceId: Number(c.id),
      sourceNumber: c.contract_number,
      docBranchId: c.branch_id !== null ? Number(c.branch_id) : null,
      docTotal4: parseDecimal4(c.total_prepaid_amount),
    };
  }

  const soRes = await tx.query<{
    id: number;
    sales_order_number: string;
    customer_id: number;
    branch_id: number | null;
    status: string;
    total: string;
  }>(
    `SELECT id, sales_order_number, customer_id, branch_id, status, total::text
       FROM sales_orders
      WHERE company_id = $1 AND id = $2
      FOR SHARE`,
    [companyId, sid]
  );
  if (soRes.rows.length === 0) {
    throw new AccountingError(404, `Sales order ${sid} not found`, 'SALES_ORDER_NOT_FOUND');
  }
  const so = soRes.rows[0];
  if (Number(so.customer_id) !== customerId) {
    throw new AccountingError(
      403,
      options.forTransferDest
        ? 'Cross-customer or cross-department advance transfers are strictly prohibited'
        : 'Sales order belongs to a different customer or department account',
      options.forTransferDest ? 'CROSS_DEPARTMENT_TRANSFER_PROHIBITED' : 'CUSTOMER_MISMATCH'
    );
  }
  const eligibleSoStatuses = new Set(['confirmed', 'partially_fulfilled']);
  if (!eligibleSoStatuses.has(so.status)) {
    throw new AccountingError(
      422,
      `Sales order ${so.sales_order_number} in status "${so.status}" is not eligible for customer advances (must be confirmed)`,
      'INELIGIBLE_SOURCE_STATUS'
    );
  }
  return {
    sourceType: 'sales_order',
    sourceId: Number(so.id),
    sourceNumber: so.sales_order_number,
    docBranchId: so.branch_id !== null ? Number(so.branch_id) : null,
    docTotal4: parseDecimal4(so.total),
  };
}

/**
 * Computes the exact per-document available balance buckets for an advance
 * strictly from the immutable receipt, append-only allocations/reversals, and
 * transfer records using BigInt 4-decimal arithmetic.
 */
export async function computeAdvanceBuckets(
  tx: Transaction,
  companyId: number,
  advanceId: number
): Promise<{
  buckets: AdvanceBucket[];
  totalAmount4: bigint;
  netAllocated4: bigint;
  disbursedRefunded4: bigint;
  reservedPendingRefund4: bigint;
  availableBalance4: bigint;
  refundableBalance4: bigint;
}> {
  const advRes = await tx.query<{
    id: number;
    source_type: AdvanceSourceType;
    source_id: number | null;
    source_number: string | null;
    amount: string;
    allocated_amount: string;
    refunded_amount: string;
    status: string;
  }>(
    `SELECT id, source_type, source_id, source_number, amount::text, allocated_amount::text, refunded_amount::text, status
       FROM customer_advances
      WHERE company_id = $1 AND id = $2`,
    [companyId, advanceId]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, `Customer advance ${advanceId} not found`, 'ADVANCE_NOT_FOUND');
  }
  const adv = advRes.rows[0];
  const map = new Map<string, AdvanceBucket>();
  const ensure = (docType: AdvanceSourceType, docId: number | null, docNumber: string | null = null) => {
    const k = bucketKey(docType, docId);
    let b = map.get(k);
    if (!b) {
      b = {
        docType,
        docId,
        docNumber,
        received4: 0n,
        allocated4: 0n,
        transferredOut4: 0n,
        transferredIn4: 0n,
        pendingTransferOut4: 0n,
        available4: 0n,
      };
      map.set(k, b);
    } else if (!b.docNumber && docNumber) {
      b.docNumber = docNumber;
    }
    return b;
  };

  const totalAmount4 = parseDecimal4(adv.amount);
  const root = ensure(adv.source_type, adv.source_id ? Number(adv.source_id) : null, adv.source_number);
  root.received4 = totalAmount4;

  const allocsRes = await tx.query<{
    entry_type: 'allocation' | 'reversal';
    source_doc_type: AdvanceSourceType;
    source_doc_id: number | null;
    amount: string;
  }>(
    `SELECT entry_type, source_doc_type, source_doc_id, amount::text
       FROM customer_advance_allocations
      WHERE company_id = $1 AND advance_id = $2
      ORDER BY id ASC`,
    [companyId, advanceId]
  );
  let netAllocated4 = 0n;
  for (const row of allocsRes.rows) {
    const amt4 = parseDecimal4(row.amount);
    const b = ensure(row.source_doc_type, row.source_doc_id ? Number(row.source_doc_id) : null);
    if (row.entry_type === 'allocation') {
      b.allocated4 += amt4;
      netAllocated4 += amt4;
    } else {
      b.allocated4 -= amt4;
      netAllocated4 -= amt4;
    }
  }

  const xfersRes = await tx.query<{
    source_doc_type: AdvanceSourceType;
    source_doc_id: number | null;
    source_doc_number: string | null;
    dest_doc_type: AdvanceDestType;
    dest_doc_id: number;
    dest_doc_number: string | null;
    amount: string;
    status: string;
  }>(
    `SELECT source_doc_type, source_doc_id, source_doc_number,
            dest_doc_type, dest_doc_id, dest_doc_number,
            amount::text, status
       FROM customer_advance_transfers
      WHERE company_id = $1 AND advance_id = $2
        AND status IN ('approved', 'pending_approval')
      ORDER BY id ASC`,
    [companyId, advanceId]
  );
  for (const x of xfersRes.rows) {
    const amt4 = parseDecimal4(x.amount);
    const src = ensure(x.source_doc_type, x.source_doc_id ? Number(x.source_doc_id) : null, x.source_doc_number);
    const dst = ensure(x.dest_doc_type, Number(x.dest_doc_id), x.dest_doc_number);
    if (x.status === 'approved') {
      src.transferredOut4 += amt4;
      dst.transferredIn4 += amt4;
    } else {
      src.pendingTransferOut4 += amt4;
    }
  }

  const rfdsRes = await tx.query<{ status: string; amount: string }>(
    `SELECT status, amount::text
       FROM customer_advance_refunds
      WHERE company_id = $1 AND advance_id = $2
        AND status IN ('pending_approval', 'approved', 'disbursed')`,
    [companyId, advanceId]
  );
  let disbursedRefunded4 = 0n;
  let reservedPendingRefund4 = 0n;
  for (const r of rfdsRes.rows) {
    const amt4 = parseDecimal4(r.amount);
    if (r.status === 'disbursed') {
      disbursedRefunded4 += amt4;
    } else {
      reservedPendingRefund4 += amt4;
    }
  }

  for (const b of map.values()) {
    b.available4 = b.received4 + b.transferredIn4 - b.transferredOut4 - b.allocated4;
  }

  const availableBalance4 =
    adv.status === 'reversed' ? 0n : totalAmount4 - netAllocated4 - disbursedRefunded4;
  const refundableBalance4 =
    availableBalance4 > reservedPendingRefund4 ? availableBalance4 - reservedPendingRefund4 : 0n;

  return {
    buckets: Array.from(map.values()),
    totalAmount4,
    netAllocated4,
    disbursedRefunded4,
    reservedPendingRefund4,
    availableBalance4,
    refundableBalance4,
  };
}

function mapAdvanceRow(r: any): AdvanceRecord {
  const amount4 = parseDecimal4(r.amount);
  const allocated4 = parseDecimal4(r.allocated_amount);
  const refunded4 = parseDecimal4(r.refunded_amount);
  const reservedRefund4 = parseDecimal4(r.reserved_refund_amount || '0');
  const available4 = r.status === 'reversed' ? 0n : amount4 - allocated4 - refunded4;
  const refundable4 = available4 > reservedRefund4 ? available4 - reservedRefund4 : 0n;

  return {
    id: Number(r.id),
    advanceNumber: r.advance_number,
    customerId: Number(r.customer_id),
    customerName: r.customer_name || '',
    customerAccountRole: r.account_role || 'standalone',
    departmentCode: r.department_code || null,
    departmentCustomerId: Number(r.department_customer_id),
    parentSchoolCustomerId: r.parent_school_customer_id ? Number(r.parent_school_customer_id) : null,
    parentSchoolName: r.parent_school_name || null,
    receivingBranchId: r.receiving_branch_id ? Number(r.receiving_branch_id) : null,
    receivingBranchName: r.receiving_branch_name || null,
    receivingBranchCode: r.receiving_branch_code || null,
    sourceType: r.source_type,
    sourceId: r.source_id ? Number(r.source_id) : null,
    sourceNumber: r.source_number || null,
    paymentDate: r.payment_date,
    paymentMethod: r.payment_method,
    referenceNumber: r.reference_number || null,
    depositToAccountId: Number(r.deposit_to_account_id),
    depositToAccountName: r.deposit_to_account_name || '',
    liabilityAccountId: Number(r.reclassified_to_account_id || r.liability_account_id),
    originalLiabilityAccountId: Number(r.liability_account_id),
    reclassifiedToAccountId: r.reclassified_to_account_id ? Number(r.reclassified_to_account_id) : null,
    reclassificationJournalTxnId: r.reclassification_journal_txn_id ? Number(r.reclassification_journal_txn_id) : null,
    liabilityAccountCode: r.liability_account_code || null,
    liabilityAccountName: r.liability_account_name || '',
    currencyCode: r.currency_code || 'MWK',
    exchangeRate: r.exchange_rate || '1.000000',
    amount: toMoneyNumber(amount4),
    amount4: formatDecimal4(amount4),
    allocatedAmount: toMoneyNumber(allocated4),
    allocatedAmount4: formatDecimal4(allocated4),
    refundedAmount: toMoneyNumber(refunded4),
    refundedAmount4: formatDecimal4(refunded4),
    availableBalance: toMoneyNumber(available4),
    availableBalance4: formatDecimal4(available4),
    reservedRefundAmount: toMoneyNumber(reservedRefund4),
    refundableBalance: toMoneyNumber(refundable4),
    status: r.status,
    supportingEvidenceNote: r.supporting_evidence_note || null,
    supportingEvidenceUrl: r.supporting_evidence_url || null,
    externalPaymentReference: r.external_payment_reference || null,
    description: r.description || null,
    relatedQuoteId: r.related_quote_id ? Number(r.related_quote_id) : null,
    relatedQuoteNumber: r.related_quote_number || null,
    relatedSalesOrderId: r.related_sales_order_id ? Number(r.related_sales_order_id) : null,
    relatedSalesOrderNumber: r.related_sales_order_number || null,
    relatedContractId: r.related_contract_id ? Number(r.related_contract_id) : null,
    relatedContractNumber: r.related_contract_number || null,
    relatedPrintingJobId: r.related_printing_job_id ? Number(r.related_printing_job_id) : null,
    relatedPrintingJobNumber: r.related_printing_job_number || null,
    relatedInvoiceId: r.related_invoice_id ? Number(r.related_invoice_id) : null,
    relatedInvoiceNumber: r.related_invoice_number || null,
    memo: r.memo || null,
    journalTxnId: r.journal_txn_id ? Number(r.journal_txn_id) : null,
    bankTxnId: r.bank_txn_id ? Number(r.bank_txn_id) : null,
    createdByUserId: Number(r.created_by_user_id),
    createdByUsername: r.created_by_username || null,
    reversedAt: r.reversed_at || null,
    reversedByUsername: r.reversed_by_username || null,
    reversalReason: r.reversal_reason || null,
    reversalJournalTxnId: r.reversal_journal_txn_id ? Number(r.reversal_journal_txn_id) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const ADVANCE_SELECT_SQL = `
  SELECT a.*,
         a.payment_date::text AS payment_date,
         a.amount::text AS amount,
         a.allocated_amount::text AS allocated_amount,
         a.refunded_amount::text AS refunded_amount,
         a.exchange_rate::text AS exchange_rate,
         a.created_at::text AS created_at,
         a.updated_at::text AS updated_at,
         a.reversed_at::text AS reversed_at,
         c.company_name AS customer_name,
         COALESCE(c.account_role, 'standalone') AS account_role,
         c.department_code,
         pc.company_name AS parent_school_name,
         cb.branch_name AS receiving_branch_name,
         cb.branch_code AS receiving_branch_code,
         da.name AS deposit_to_account_name,
         la.code AS liability_account_code,
         la.name AS liability_account_name,
         rq.quote_number AS related_quote_number,
         rso.sales_order_number AS related_sales_order_number,
         rpc.contract_number AS related_contract_number,
         rpj.job_number AS related_printing_job_number,
         ri.invoice_number AS related_invoice_number,
         cu.username AS created_by_username,
         ru.username AS reversed_by_username,
         COALESCE((
           SELECT SUM(r.amount)
             FROM customer_advance_refunds r
            WHERE r.company_id = a.company_id
              AND r.advance_id = a.id
              AND r.status IN ('pending_approval', 'approved')
         ), 0)::NUMERIC(19,4)::text AS reserved_refund_amount
    FROM customer_advances a
    JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
    LEFT JOIN customers pc ON pc.company_id = a.company_id AND pc.id = a.parent_school_customer_id
    LEFT JOIN customer_branches cb ON cb.company_id = a.company_id AND cb.id = a.receiving_branch_id
    LEFT JOIN accounts da ON da.company_id = a.company_id AND da.id = a.deposit_to_account_id
    LEFT JOIN accounts la ON la.company_id = a.company_id AND la.id = COALESCE(a.reclassified_to_account_id, a.liability_account_id)
    LEFT JOIN quotes rq ON rq.company_id = a.company_id AND rq.id = a.related_quote_id
    LEFT JOIN sales_orders rso ON rso.company_id = a.company_id AND rso.id = a.related_sales_order_id
    LEFT JOIN printing_contracts rpc ON rpc.company_id = a.company_id AND rpc.id = a.related_contract_id
    LEFT JOIN printing_jobs rpj ON rpj.company_id = a.company_id AND rpj.id = a.related_printing_job_id
    LEFT JOIN invoices ri ON ri.company_id = a.company_id AND ri.id = a.related_invoice_id
    LEFT JOIN users cu ON cu.id = a.created_by_user_id
    LEFT JOIN users ru ON ru.id = a.reversed_by_user_id
`;

// ── Overview KPIs (all derived strictly from real financial records) ─────────
export async function getCustomerAdvancesOverview(
  tx: Transaction,
  companyId: number,
  filters: { customerId?: number; branchId?: number } = {},
  scope?: BranchAccessScope
) {
  const conds = ['a.company_id = $1'];
  const params: unknown[] = [companyId];
  if (filters.customerId) {
    params.push(filters.customerId);
    conds.push(`a.customer_id = $${params.length}`);
  }
  pushBranchScopeCondition(conds, params, 'a.receiving_branch_id', scope, filters.branchId);

  const aggRes = await tx.query<{
    total_received: string;
    total_allocated: string;
    total_refunded: string;
    receipt_count: string;
    partially_allocated_count: string;
    partially_allocated_amount: string;
    fully_allocated_count: string;
    fully_allocated_amount: string;
    unallocated_count: string;
  }>(
    `SELECT COALESCE(SUM(CASE WHEN a.status <> 'reversed' THEN a.amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS total_received,
            COALESCE(SUM(CASE WHEN a.status <> 'reversed' THEN a.allocated_amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS total_allocated,
            COALESCE(SUM(CASE WHEN a.status <> 'reversed' THEN a.refunded_amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS total_refunded,
            COUNT(*) FILTER (WHERE a.status <> 'reversed')::text AS receipt_count,
            COUNT(*) FILTER (WHERE a.status = 'partially_allocated')::text AS partially_allocated_count,
            COALESCE(SUM(CASE WHEN a.status = 'partially_allocated' THEN (a.amount - a.allocated_amount - a.refunded_amount) ELSE 0 END), 0)::NUMERIC(19,4)::text AS partially_allocated_amount,
            COUNT(*) FILTER (WHERE a.status = 'allocated')::text AS fully_allocated_count,
            COALESCE(SUM(CASE WHEN a.status = 'allocated' THEN a.allocated_amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS fully_allocated_amount,
            COUNT(*) FILTER (WHERE a.status = 'posted' AND a.allocated_amount = 0 AND a.refunded_amount = 0)::text AS unallocated_count
       FROM customer_advances a
      WHERE ${conds.join(' AND ')}`,
    params
  );

  const pendingXferRes = await tx.query<{ cnt: string; amt: string }>(
    `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(t.amount), 0)::NUMERIC(19,4)::text AS amt
       FROM customer_advance_transfers t
       JOIN customer_advances a ON a.company_id = t.company_id AND a.id = t.advance_id
      WHERE ${conds.join(' AND ')} AND t.status = 'pending_approval'`,
    params
  );

  const pendingRfdRes = await tx.query<{ cnt: string; amt: string }>(
    `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(r.amount), 0)::NUMERIC(19,4)::text AS amt
       FROM customer_advance_refunds r
       JOIN customer_advances a ON a.company_id = r.company_id AND a.id = r.advance_id
      WHERE ${conds.join(' AND ')} AND r.status = 'pending_approval'`,
    params
  );

  const awaitingDisbRes = await tx.query<{ cnt: string; amt: string }>(
    `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(r.amount), 0)::NUMERIC(19,4)::text AS amt
       FROM customer_advance_refunds r
       JOIN customer_advances a ON a.company_id = r.company_id AND a.id = r.advance_id
      WHERE ${conds.join(' AND ')} AND r.status = 'approved'`,
    params
  );

  const liabAcctRes = await tx.query<{ id: number; code: string | null; name: string; gl_bal: string }>(
    `SELECT ac.id, ac.code, ac.name,
            COALESCE((
              SELECT SUM(jl.credit - jl.debit)
                FROM journal_lines jl
                JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
               WHERE jl.company_id = ac.company_id
                 AND jl.account_id = ac.id
                 AND jt.is_posted = TRUE
            ), 0)::NUMERIC(19,4)::text AS gl_bal
       FROM accounts ac
      WHERE ac.company_id = $1 AND ac.code = '2320'
      LIMIT 1`,
    [companyId]
  );

  const received4 = parseDecimal4(aggRes.rows[0]?.total_received || '0');
  const allocated4 = parseDecimal4(aggRes.rows[0]?.total_allocated || '0');
  const refunded4 = parseDecimal4(aggRes.rows[0]?.total_refunded || '0');
  const unallocated4 = received4 - allocated4 - refunded4;
  const partAllocAmt4 = parseDecimal4(aggRes.rows[0]?.partially_allocated_amount || '0');
  const fullAllocAmt4 = parseDecimal4(aggRes.rows[0]?.fully_allocated_amount || '0');
  const liabGl4 =
    !isBranchRestricted(scope) && !filters.customerId && liabAcctRes.rows[0]
      ? parseDecimal4(liabAcctRes.rows[0].gl_bal)
      : unallocated4;

  return {
    totalAdvancesReceived: toMoneyNumber(received4),
    totalAdvancesReceived4: formatDecimal4(received4),
    totalAllocated: toMoneyNumber(allocated4),
    totalAllocated4: formatDecimal4(allocated4),
    totalRefunded: toMoneyNumber(refunded4),
    totalRefunded4: formatDecimal4(refunded4),
    totalUnallocated: toMoneyNumber(unallocated4),
    totalUnallocated4: formatDecimal4(unallocated4),
    unallocatedCount: Number(aggRes.rows[0]?.unallocated_count || 0),
    partiallyAllocatedCount: Number(aggRes.rows[0]?.partially_allocated_count || 0),
    partiallyAllocatedAmount: toMoneyNumber(partAllocAmt4),
    partiallyAllocatedAmount4: formatDecimal4(partAllocAmt4),
    fullyAllocatedCount: Number(aggRes.rows[0]?.fully_allocated_count || 0),
    fullyAllocatedAmount: toMoneyNumber(fullAllocAmt4),
    fullyAllocatedAmount4: formatDecimal4(fullAllocAmt4),
    outstandingLiability: toMoneyNumber(liabGl4),
    outstandingLiability4: formatDecimal4(liabGl4),
    liabilityAccountCode: liabAcctRes.rows[0]?.code || '2320',
    liabilityAccountName: liabAcctRes.rows[0]?.name || 'Customer Advances Liability',
    activeReceiptCount: Number(aggRes.rows[0]?.receipt_count || 0),
    pendingTransferApprovals: Number(pendingXferRes.rows[0]?.cnt || 0),
    pendingTransferAmount: toMoneyNumber(parseDecimal4(pendingXferRes.rows[0]?.amt || '0')),
    pendingRefundApprovals: Number(pendingRfdRes.rows[0]?.cnt || 0),
    pendingRefundAmount: toMoneyNumber(parseDecimal4(pendingRfdRes.rows[0]?.amt || '0')),
    outstandingRefundDisbursements: Number(awaitingDisbRes.rows[0]?.cnt || 0),
    outstandingRefundDisbursementAmount: toMoneyNumber(parseDecimal4(awaitingDisbRes.rows[0]?.amt || '0')),
  };
}

// ── List & Details ───────────────────────────────────────────────────────────
export async function listCustomerAdvances(
  tx: Transaction,
  companyId: number,
  filters: {
    customerId?: number;
    branchId?: number;
    status?: string;
    sourceType?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    paymentMethod?: string;
    depositToAccountId?: number;
    allocationStatus?: string;
  } = {},
  scope?: BranchAccessScope
): Promise<AdvanceRecord[]> {
  const conds = ['a.company_id = $1'];
  const params: unknown[] = [companyId];

  if (filters.customerId) {
    params.push(filters.customerId);
    conds.push(`a.customer_id = $${params.length}`);
  }
  pushBranchScopeCondition(conds, params, 'a.receiving_branch_id', scope, filters.branchId);
  if (filters.status) {
    params.push(filters.status);
    conds.push(`a.status = $${params.length}`);
  }
  if (filters.sourceType) {
    params.push(filters.sourceType);
    conds.push(`a.source_type = $${params.length}`);
  }
  if (filters.startDate) {
    params.push(assertIsoDate(filters.startDate, 'startDate'));
    conds.push(`a.payment_date >= $${params.length}::DATE`);
  }
  if (filters.endDate) {
    params.push(assertIsoDate(filters.endDate, 'endDate'));
    conds.push(`a.payment_date <= $${params.length}::DATE`);
  }
  if (filters.paymentMethod) {
    params.push(filters.paymentMethod.trim());
    conds.push(`LOWER(a.payment_method) = LOWER($${params.length})`);
  }
  if (filters.depositToAccountId) {
    params.push(filters.depositToAccountId);
    conds.push(`a.deposit_to_account_id = $${params.length}`);
  }
  if (filters.allocationStatus === 'unallocated') {
    conds.push(`a.status <> 'reversed' AND a.allocated_amount = 0 AND (a.amount - a.allocated_amount - a.refunded_amount) > 0`);
  } else if (filters.allocationStatus === 'partially_allocated') {
    conds.push(`a.status <> 'reversed' AND a.allocated_amount > 0 AND (a.amount - a.allocated_amount - a.refunded_amount) > 0`);
  } else if (filters.allocationStatus === 'fully_allocated') {
    conds.push(`a.status <> 'reversed' AND a.allocated_amount > 0 AND (a.amount - a.allocated_amount - a.refunded_amount) = 0`);
  }
  if (filters.search?.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    params.push(q);
    const idx = params.length;
    conds.push(
      `(LOWER(a.advance_number) LIKE $${idx} OR LOWER(COALESCE(a.reference_number, '')) LIKE $${idx} OR LOWER(COALESCE(a.external_payment_reference, '')) LIKE $${idx} OR LOWER(c.company_name) LIKE $${idx} OR LOWER(COALESCE(a.source_number, '')) LIKE $${idx} OR LOWER(COALESCE(a.description, '')) LIKE $${idx})`
    );
  }

  const res = await tx.query<any>(
    `${ADVANCE_SELECT_SQL}
      WHERE ${conds.join(' AND ')}
      ORDER BY a.payment_date DESC, a.id DESC`,
    params
  );
  return res.rows.map(mapAdvanceRow);
}

export async function getCustomerAdvanceDetails(
  tx: Transaction,
  companyId: number,
  advanceId: number,
  scope?: BranchAccessScope
) {
  const advRes = await tx.query<any>(
    `${ADVANCE_SELECT_SQL}
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, advanceId]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, `Customer advance ${advanceId} not found`, 'ADVANCE_NOT_FOUND');
  }
  const advance = mapAdvanceRow(advRes.rows[0]);
  assertBranchAllowed(advance.receivingBranchId, scope, 'customer advance');
  const bucketState = await computeAdvanceBuckets(tx, companyId, advanceId);

  const allocRes = await tx.query<any>(
    `SELECT al.*, al.amount::text AS amount, al.created_at::text AS created_at,
            i.invoice_number, i.balance_due::text AS invoice_balance_due, i.status AS invoice_status,
            pc.contract_number, pc.status AS contract_status, pc.remaining_balance::text AS contract_remaining_balance,
            jt.entry_number AS journal_entry_number,
            u.username AS created_by_username,
            (SELECT rev.id FROM customer_advance_allocations rev
              WHERE rev.company_id = al.company_id AND rev.reverses_allocation_id = al.id LIMIT 1) AS reversed_by_allocation_id
       FROM customer_advance_allocations al
       LEFT JOIN invoices i ON i.company_id = al.company_id AND i.id = al.invoice_id
       LEFT JOIN printing_contracts pc ON pc.company_id = al.company_id AND pc.id = al.printing_contract_id
       LEFT JOIN journal_transactions jt ON jt.company_id = al.company_id AND jt.id = al.journal_txn_id
       LEFT JOIN users u ON u.id = al.created_by_user_id
      WHERE al.company_id = $1 AND al.advance_id = $2
      ORDER BY al.id ASC`,
    [companyId, advanceId]
  );

  const xferRes = await tx.query<any>(
    `SELECT t.*, t.amount::text AS amount, t.requested_at::text AS requested_at,
            t.approved_at::text AS approved_at, t.posted_at::text AS posted_at,
            ru.username AS requested_by_username, au.username AS approved_by_username
       FROM customer_advance_transfers t
       LEFT JOIN users ru ON ru.id = t.requested_by_user_id
       LEFT JOIN users au ON au.id = t.approved_by_user_id
      WHERE t.company_id = $1 AND t.advance_id = $2
      ORDER BY t.id DESC`,
    [companyId, advanceId]
  );

  const rfdRes = await tx.query<any>(
    `SELECT r.*, r.amount::text AS amount, r.requested_at::text AS requested_at,
            r.approved_at::text AS approved_at, r.disbursed_at::text AS disbursed_at,
            r.disbursement_date::text AS disbursement_date,
            pa.name AS payout_account_name,
            ru.username AS requested_by_username,
            au.username AS approved_by_username,
            du.username AS disbursed_by_username
       FROM customer_advance_refunds r
       LEFT JOIN accounts pa ON pa.company_id = r.company_id AND pa.id = r.payout_account_id
       LEFT JOIN users ru ON ru.id = r.requested_by_user_id
       LEFT JOIN users au ON au.id = r.approved_by_user_id
       LEFT JOIN users du ON du.id = r.disbursed_by_user_id
      WHERE r.company_id = $1 AND r.advance_id = $2
      ORDER BY r.id DESC`,
    [companyId, advanceId]
  );

  // Gather all journal transaction IDs linked to this advance lifecycle
  const journalIdsSet = new Set<number>();
  if (advance.journalTxnId) journalIdsSet.add(advance.journalTxnId);
  if (advance.reversalJournalTxnId) journalIdsSet.add(advance.reversalJournalTxnId);
  if (advance.reclassificationJournalTxnId) journalIdsSet.add(advance.reclassificationJournalTxnId);
  for (const r of allocRes.rows) {
    if (r.journal_txn_id) journalIdsSet.add(Number(r.journal_txn_id));
  }
  for (const r of rfdRes.rows) {
    if (r.journal_txn_id) journalIdsSet.add(Number(r.journal_txn_id));
  }
  const journalIds = Array.from(journalIdsSet);

  let journalEntries: Array<{
    id: number;
    entryNumber: string;
    txnDate: string;
    description: string;
    reference: string | null;
    sourceType: string;
    isReversal: boolean;
    lines: Array<{
      id: number;
      accountId: number;
      accountCode: string | null;
      accountName: string;
      debit: number;
      credit: number;
      description: string | null;
    }>;
  }> = [];

  if (journalIds.length > 0) {
    const jtRes = await tx.query<any>(
      `SELECT jt.id, jt.entry_number, jt.txn_date::text AS txn_date, jt.description,
              jt.reference, jt.source_type, jt.reverses_transaction_id
         FROM journal_transactions jt
        WHERE jt.company_id = $1 AND jt.id = ANY($2::bigint[])
        ORDER BY jt.txn_date ASC, jt.id ASC`,
      [companyId, journalIds]
    );
    const jlRes = await tx.query<any>(
      `SELECT jl.id, jl.transaction_id, jl.account_id, ac.code AS account_code, ac.name AS account_name,
              jl.debit::text AS debit, jl.credit::text AS credit, jl.description
         FROM journal_lines jl
         JOIN accounts ac ON ac.company_id = jl.company_id AND ac.id = jl.account_id
        WHERE jl.company_id = $1 AND jl.transaction_id = ANY($2::bigint[])
        ORDER BY jl.transaction_id ASC, jl.id ASC`,
      [companyId, journalIds]
    );
    const linesByTxn = new Map<number, typeof journalEntries[number]['lines']>();
    for (const l of jlRes.rows) {
      const tid = Number(l.transaction_id);
      const arr = linesByTxn.get(tid) || [];
      arr.push({
        id: Number(l.id),
        accountId: Number(l.account_id),
        accountCode: l.account_code || null,
        accountName: l.account_name,
        debit: toMoneyNumber(parseDecimal4(l.debit)),
        credit: toMoneyNumber(parseDecimal4(l.credit)),
        description: l.description || null,
      });
      linesByTxn.set(tid, arr);
    }
    journalEntries = jtRes.rows.map(j => ({
      id: Number(j.id),
      entryNumber: j.entry_number,
      txnDate: j.txn_date,
      description: j.description || '',
      reference: j.reference || null,
      sourceType: j.source_type,
      isReversal: Boolean(j.reverses_transaction_id || j.source_type === 'reversal'),
      lines: linesByTxn.get(Number(j.id)) || [],
    }));
  }

  const auditEvents = await listAdvanceAuditEvents(tx, companyId, advanceId);

  const attachments: Array<{
    id: string;
    label: string;
    source: 'receipt' | 'refund';
    url: string | null;
    note: string | null;
    createdAt: string;
  }> = [];
  if (advance.supportingEvidenceUrl || advance.supportingEvidenceNote) {
    attachments.push({
      id: `receipt-${advance.id}`,
      label: `Receipt Evidence (${advance.advanceNumber})`,
      source: 'receipt',
      url: advance.supportingEvidenceUrl,
      note: advance.supportingEvidenceNote,
      createdAt: advance.createdAt,
    });
  }
  for (const r of rfdRes.rows) {
    if (r.supporting_evidence_url || r.supporting_evidence_note) {
      attachments.push({
        id: `refund-${r.id}`,
        label: `Refund Evidence (${r.refund_number})`,
        source: 'refund',
        url: r.supporting_evidence_url || null,
        note: r.supporting_evidence_note || null,
        createdAt: r.disbursed_at || r.requested_at,
      });
    }
  }

  return {
    advance,
    buckets: bucketState.buckets.map(b => ({
      docType: b.docType,
      docId: b.docId,
      docNumber: b.docNumber,
      received: toMoneyNumber(b.received4),
      allocated: toMoneyNumber(b.allocated4),
      transferredOut: toMoneyNumber(b.transferredOut4),
      transferredIn: toMoneyNumber(b.transferredIn4),
      pendingTransferOut: toMoneyNumber(b.pendingTransferOut4),
      available: toMoneyNumber(b.available4),
    })),
    allocations: allocRes.rows.map(r => ({
      id: Number(r.id),
      advanceId: Number(r.advance_id),
      destinationType: (r.destination_type || 'invoice') as AdvanceAllocationDestinationType,
      invoiceId: r.invoice_id ? Number(r.invoice_id) : null,
      invoiceNumber: r.invoice_number || '',
      invoiceStatus: r.invoice_status || '',
      invoiceBalanceDue: r.invoice_balance_due ? toMoneyNumber(parseDecimal4(r.invoice_balance_due)) : 0,
      printingContractId: r.printing_contract_id ? Number(r.printing_contract_id) : null,
      contractNumber: r.contract_number || null,
      contractStatus: r.contract_status || null,
      contractRemainingBalance:
        r.contract_remaining_balance != null ? toMoneyNumber(parseDecimal4(r.contract_remaining_balance)) : null,
      entryType: r.entry_type,
      reversesAllocationId: r.reverses_allocation_id ? Number(r.reverses_allocation_id) : null,
      reversedByAllocationId: r.reversed_by_allocation_id ? Number(r.reversed_by_allocation_id) : null,
      isReversed: Boolean(r.reversed_by_allocation_id),
      amount: toMoneyNumber(parseDecimal4(r.amount)),
      sourceDocType: r.source_doc_type,
      sourceDocId: r.source_doc_id ? Number(r.source_doc_id) : null,
      journalTxnId: r.journal_txn_id ? Number(r.journal_txn_id) : null,
      journalEntryNumber: r.journal_entry_number || null,
      reason: r.reason || null,
      createdByUsername: r.created_by_username || null,
      createdAt: r.created_at,
    })),
    transfers: xferRes.rows.map(mapTransferRow),
    refunds: rfdRes.rows.map(mapRefundRow),
    journalEntries,
    auditEvents,
    attachments,
  };
}

function mapTransferRow(r: any) {
  return {
    id: Number(r.id),
    transferNumber: r.transfer_number,
    advanceId: Number(r.advance_id),
    advanceNumber: r.advance_number || null,
    customerId: Number(r.customer_id),
    customerName: r.customer_name || null,
    departmentCustomerId: Number(r.department_customer_id),
    sourceDocType: r.source_doc_type,
    sourceDocId: r.source_doc_id ? Number(r.source_doc_id) : null,
    sourceDocNumber: r.source_doc_number || null,
    destDocType: r.dest_doc_type,
    destDocId: Number(r.dest_doc_id),
    destDocNumber: r.dest_doc_number || null,
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    amount4: formatDecimal4(parseDecimal4(r.amount)),
    reason: r.reason,
    status: r.status,
    requestedByUserId: Number(r.requested_by_user_id),
    requestedByUsername: r.requested_by_username || null,
    requestedAt: r.requested_at,
    approvedByUserId: r.approved_by_user_id ? Number(r.approved_by_user_id) : null,
    approvedByUsername: r.approved_by_username || null,
    approvedAt: r.approved_at || null,
    decisionNote: r.decision_note || null,
    postedAt: r.posted_at || null,
    postingRef: r.posting_ref || null,
  };
}

function mapRefundRow(r: any) {
  return {
    id: Number(r.id),
    refundNumber: r.refund_number,
    advanceId: Number(r.advance_id),
    advanceNumber: r.advance_number || null,
    customerId: Number(r.customer_id),
    customerName: r.customer_name || null,
    departmentCustomerId: Number(r.department_customer_id),
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    amount4: formatDecimal4(parseDecimal4(r.amount)),
    reason: r.reason,
    status: r.status,
    requestedByUserId: Number(r.requested_by_user_id),
    requestedByUsername: r.requested_by_username || null,
    requestedAt: r.requested_at,
    approvedByUserId: r.approved_by_user_id ? Number(r.approved_by_user_id) : null,
    approvedByUsername: r.approved_by_username || null,
    approvedAt: r.approved_at || null,
    decisionNote: r.decision_note || null,
    disbursedByUserId: r.disbursed_by_user_id ? Number(r.disbursed_by_user_id) : null,
    disbursedByUsername: r.disbursed_by_username || null,
    disbursedAt: r.disbursed_at || null,
    disbursementDate: r.disbursement_date || null,
    paymentMethod: r.payment_method || null,
    payoutAccountId: r.payout_account_id ? Number(r.payout_account_id) : null,
    payoutAccountName: r.payout_account_name || null,
    referenceNumber: r.reference_number || null,
    supportingEvidenceNote: r.supporting_evidence_note || null,
    supportingEvidenceUrl: r.supporting_evidence_url || null,
    journalTxnId: r.journal_txn_id ? Number(r.journal_txn_id) : null,
    bankTxnId: r.bank_txn_id ? Number(r.bank_txn_id) : null,
    reconciliationStatus: r.reconciliation_status || 'unreconciled',
  };
}

// ── 1. Record Manual Verified Customer Advance Receipt ───────────────────────
export async function createCustomerAdvanceReceipt(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    receivingBranchId?: number | null;
    sourceType?: AdvanceSourceType;
    sourceId?: number | null;
    paymentDate?: string;
    paymentMethod: string;
    referenceNumber?: string | null;
    depositToAccountId: number;
    amount: string | number;
    supportingEvidenceNote?: string | null;
    supportingEvidenceUrl?: string | null;
    externalPaymentReference?: string | null;
    description?: string | null;
    relatedQuoteId?: number | null;
    relatedSalesOrderId?: number | null;
    relatedContractId?: number | null;
    relatedPrintingJobId?: number | null;
    relatedInvoiceId?: number | null;
    memo?: string | null;
    idempotencyKey?: string | null;
  },
  scope?: BranchAccessScope
) {
  const sourceType: AdvanceSourceType = input.sourceType || 'unallocated';
  if (!['quote', 'sales_order', 'printing_contract', 'unallocated'].includes(sourceType)) {
    throw new AccountingError(
      400,
      'sourceType must be quote, sales_order, printing_contract, or unallocated',
      'INVALID_SOURCE_TYPE'
    );
  }
  const amount4 = parseDecimal4(input.amount);
  if (amount4 <= 0n) {
    throw new AccountingError(400, 'Advance receipt amount must be greater than zero', 'INVALID_AMOUNT');
  }
  const paymentDate = assertIsoDate(input.paymentDate || todayIsoDate(), 'paymentDate');
  const paymentMethod = String(input.paymentMethod || '').trim();
  if (!paymentMethod) {
    throw new AccountingError(400, 'paymentMethod is required', 'MISSING_PAYMENT_METHOD');
  }
  const referenceNumber = input.referenceNumber ? String(input.referenceNumber).trim() : null;
  const evidenceUrl = safeDocUrl(input.supportingEvidenceUrl);

  const idemPayload = {
    customerId: Number(input.customerId),
    receivingBranchId: input.receivingBranchId ? Number(input.receivingBranchId) : null,
    sourceType,
    sourceId: input.sourceId ? Number(input.sourceId) : null,
    paymentDate,
    paymentMethod,
    referenceNumber,
    depositToAccountId: Number(input.depositToAccountId),
    amount: formatDecimal4(amount4),
  };
  const idem = await checkRouteIdempotency<any>(tx, companyId, 'customer_advance_create', input.idempotencyKey, idemPayload);
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  // Validate customer & branch ownership
  const ownership = await resolveAndValidateCustomerOwnership(
    tx,
    companyId,
    Number(input.customerId),
    input.receivingBranchId ?? null
  );

  // Validate source transaction eligibility (accepts excess advances > quote value!)
  const source = await resolveAndValidateEligibleSourceDoc(
    tx,
    companyId,
    ownership.customerId,
    sourceType,
    input.sourceId ?? null
  );

  // Inherit authoritative branch from source doc if none was specified explicitly;
  // reject mismatch if both were specified and disagree.
  let effectiveBranchId = ownership.receivingBranchId;
  if (source.docBranchId !== null) {
    if (effectiveBranchId !== null && effectiveBranchId !== source.docBranchId) {
      throw new AccountingError(
        403,
        'Receiving branch does not match the source document branch',
        'BRANCH_OWNERSHIP_MISMATCH'
      );
    }
    effectiveBranchId = source.docBranchId;
  }
  assertBranchAllowed(effectiveBranchId, scope, 'customer advance receipt');

  // Reject duplicate receipt reference number explicitly before GL posting
  if (referenceNumber) {
    const dupRes = await tx.query<{ id: number; advance_number: string }>(
      `SELECT id, advance_number
         FROM customer_advances
        WHERE company_id = $1 AND LOWER(BTRIM(reference_number)) = LOWER(BTRIM($2))
        LIMIT 1`,
      [companyId, referenceNumber]
    );
    if (dupRes.rows.length > 0) {
      throw new AccountingError(
        409,
        `Duplicate receipt reference "${referenceNumber}" already exists on advance ${dupRes.rows[0].advance_number}`,
        'DUPLICATE_REFERENCE'
      );
    }
  }

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const depositAcct = await resolveEligibleFinancialAccount(tx, companyId, Number(input.depositToAccountId), {
    allowUndeposited: true,
    fieldLabel: 'Deposit account',
  });
  const liabilityAcct = await resolveCustomerAdvancesLiabilityAccount(tx, companyId, actor);

  const advanceNumber = await generateNextDocNumber(tx, companyId, 'customer_advances', 'advance_number', 'ADV');

  // Validate optional non-restrictive commercial reference links (must exist in same company & customer)
  const relQuoteId = input.relatedQuoteId ? Number(input.relatedQuoteId) : null;
  const relSoId = input.relatedSalesOrderId ? Number(input.relatedSalesOrderId) : null;
  const relContractId = input.relatedContractId ? Number(input.relatedContractId) : null;
  const relJobId = input.relatedPrintingJobId ? Number(input.relatedPrintingJobId) : null;
  const relInvoiceId = input.relatedInvoiceId ? Number(input.relatedInvoiceId) : null;

  if (relQuoteId) {
    const q = await tx.query<{ customer_id: number }>(
      `SELECT customer_id FROM quotes WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, relQuoteId]
    );
    if (q.rows.length === 0) throw new AccountingError(404, `Referenced quotation ${relQuoteId} not found`, 'QUOTE_NOT_FOUND');
    if (Number(q.rows[0].customer_id) !== ownership.customerId) {
      throw new AccountingError(403, 'Referenced quotation belongs to a different customer', 'CUSTOMER_MISMATCH');
    }
  }
  if (relSoId) {
    const so = await tx.query<{ customer_id: number }>(
      `SELECT customer_id FROM sales_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, relSoId]
    );
    if (so.rows.length === 0) throw new AccountingError(404, `Referenced sales order ${relSoId} not found`, 'SALES_ORDER_NOT_FOUND');
    if (Number(so.rows[0].customer_id) !== ownership.customerId) {
      throw new AccountingError(403, 'Referenced sales order belongs to a different customer', 'CUSTOMER_MISMATCH');
    }
  }
  if (relContractId) {
    const pc = await tx.query<{ school_customer_id: number }>(
      `SELECT school_customer_id FROM printing_contracts WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, relContractId]
    );
    if (pc.rows.length === 0) throw new AccountingError(404, `Referenced printing contract ${relContractId} not found`, 'CONTRACT_NOT_FOUND');
    if (Number(pc.rows[0].school_customer_id) !== ownership.customerId) {
      throw new AccountingError(403, 'Referenced printing contract belongs to a different customer', 'CUSTOMER_MISMATCH');
    }
  }
  if (relJobId) {
    const pj = await tx.query<{ customer_id: number | null }>(
      `SELECT customer_id FROM printing_jobs WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, relJobId]
    );
    if (pj.rows.length === 0) throw new AccountingError(404, `Referenced production job ${relJobId} not found`, 'JOB_NOT_FOUND');
    if (pj.rows[0].customer_id !== null && Number(pj.rows[0].customer_id) !== ownership.customerId) {
      throw new AccountingError(403, 'Referenced production job belongs to a different customer', 'CUSTOMER_MISMATCH');
    }
  }
  if (relInvoiceId) {
    const inv = await tx.query<{ customer_id: number }>(
      `SELECT customer_id FROM invoices WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, relInvoiceId]
    );
    if (inv.rows.length === 0) throw new AccountingError(404, `Referenced invoice ${relInvoiceId} not found`, 'INVOICE_NOT_FOUND');
    if (Number(inv.rows[0].customer_id) !== ownership.customerId) {
      throw new AccountingError(403, 'Referenced invoice belongs to a different customer', 'CUSTOMER_MISMATCH');
    }
  }

  const externalPaymentReference = input.externalPaymentReference ? String(input.externalPaymentReference).trim().slice(0, 120) : null;
  const description = input.description ? String(input.description).trim() : null;

  const insRes = await tx.query<{ id: number }>(
    `INSERT INTO customer_advances (
       company_id, advance_number, customer_id, department_customer_id, parent_school_customer_id,
       receiving_branch_id, source_type, source_id, source_number,
       payment_date, payment_method, reference_number,
       deposit_to_account_id, liability_account_id,
       currency_code, exchange_rate, amount,
       allocated_amount, refunded_amount, status,
       supporting_evidence_note, supporting_evidence_url,
       external_payment_reference, description,
       related_quote_id, related_sales_order_id, related_contract_id,
       related_printing_job_id, related_invoice_id,
       memo, created_by_user_id
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9,
       $10::DATE, $11, $12,
       $13, $14,
       $15, 1.000000, $16::NUMERIC(19,4),
       0.0000, 0.0000, 'posted',
       $17, $18,
       $19, $20,
       $21, $22, $23,
       $24, $25,
       $26, $27
     ) RETURNING id`,
    [
      companyId,
      advanceNumber,
      ownership.customerId,
      ownership.departmentCustomerId,
      ownership.parentSchoolCustomerId,
      effectiveBranchId,
      source.sourceType,
      source.sourceId,
      source.sourceNumber,
      paymentDate,
      paymentMethod,
      referenceNumber,
      depositAcct.id,
      liabilityAcct.id,
      ctx.baseCurrency || 'MWK',
      formatDecimal4(amount4),
      input.supportingEvidenceNote?.trim() || null,
      evidenceUrl,
      externalPaymentReference,
      description,
      relQuoteId,
      relSoId,
      relContractId,
      relJobId,
      relInvoiceId,
      input.memo?.trim() || null,
      actor.userId,
    ]
  );
  const advanceId = Number(insRes.rows[0].id);

  // Post balanced liability GL entry: Dr Bank/Cash, Cr Customer Advances Liability (2320)
  const sourceLabel =
    source.sourceType === 'quote'
      ? 'Quote'
      : source.sourceType === 'printing_contract'
        ? 'Contract'
        : 'SO';
  const jeDesc = source.sourceNumber
    ? `Customer Advance ${advanceNumber} (${sourceLabel} ${source.sourceNumber}) - ${ownership.customerName}`
    : `Unallocated Customer Advance ${advanceNumber} - ${ownership.customerName}`;
  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate: paymentDate,
    description: jeDesc,
    reference: referenceNumber || advanceNumber,
    sourceType: 'customer_advance',
    sourceId: advanceId,
    idempotencyKey: `adv-je-${companyId}-${advanceId}`,
    lines: [
      {
        accountId: depositAcct.id,
        debit: formatDecimal4(amount4),
        credit: '0.0000',
        description: `Cash/bank received for ${advanceNumber}`,
        partyType: 'customer',
        partyId: ownership.customerId,
      },
      {
        accountId: liabilityAcct.id,
        debit: '0.0000',
        credit: formatDecimal4(amount4),
        description: `Customer advance liability ${advanceNumber}`,
        partyType: 'customer',
        partyId: ownership.customerId,
      },
    ],
  });

  // Record matching incoming bank/cashbook transaction
  const baRes = await tx.query<{ id: number }>(
    `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
    [companyId, depositAcct.id]
  );
  const btIns = await tx.query<{ id: number }>(
    `INSERT INTO bank_transactions (
       company_id, account_id, bank_account_id, txn_date, payee, txn_type,
       ref_number, memo, amount, is_cleared, status, offset_account_id,
       journal_txn_id, customer_id, category
     ) VALUES (
       $1, $2, $3, $4::DATE, $5, 'Deposit',
       $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9,
       $10, $11, 'Customer Advances'
     ) RETURNING id`,
    [
      companyId,
      depositAcct.id,
      baRes.rows[0] ? Number(baRes.rows[0].id) : null,
      paymentDate,
      ownership.customerName,
      referenceNumber || advanceNumber,
      input.memo?.trim() || jeDesc,
      formatDecimal4(amount4),
      liabilityAcct.id,
      postedJe.transaction.id,
      ownership.customerId,
    ]
  );
  const bankTxnId = Number(btIns.rows[0].id);

  await tx.query(
    `UPDATE customer_advances
        SET journal_txn_id = $3, bank_txn_id = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, advanceId, postedJe.transaction.id, bankTxnId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_ADVANCE_POSTED',
    tableName: 'customer_advances',
    recordId: advanceId,
    newValues: {
      advanceNumber,
      customerId: ownership.customerId,
      departmentCustomerId: ownership.departmentCustomerId,
      receivingBranchId: effectiveBranchId,
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      sourceNumber: source.sourceNumber,
      amount: formatDecimal4(amount4),
      excessOverSource:
        source.docTotal4 !== null && amount4 > source.docTotal4
          ? formatDecimal4(amount4 - source.docTotal4)
          : '0.0000',
      referenceNumber,
      externalPaymentReference,
      description,
      relatedQuoteId: relQuoteId,
      relatedSalesOrderId: relSoId,
      relatedContractId: relContractId,
      relatedPrintingJobId: relJobId,
      relatedInvoiceId: relInvoiceId,
      journalTxnId: postedJe.transaction.id,
      bankTxnId,
    },
  });

  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId,
    customerId: ownership.customerId,
    eventType: 'receipt_posted',
    amount4,
    previousAvailable4: 0n,
    resultingAvailable4: amount4,
    relatedDocType: source.sourceType !== 'unallocated' ? source.sourceType : null,
    relatedDocId: source.sourceId,
    relatedDocNumber: source.sourceNumber || advanceNumber,
    journalTxnId: postedJe.transaction.id,
    actor,
    reason: description || input.memo?.trim() || 'Standalone customer advance receipt posted',
    metadata: {
      paymentMethod,
      depositAccountId: depositAcct.id,
      liabilityAccountId: liabilityAcct.id,
      referenceNumber,
      externalPaymentReference,
      bankTxnId,
    },
  });

  const detail = await getCustomerAdvanceDetails(tx, companyId, advanceId);
  const result = {
    advance: detail.advance,
    journalTxnId: postedJe.transaction.id,
    bankTxnId,
    excessAmount:
      source.docTotal4 !== null && amount4 > source.docTotal4
        ? toMoneyNumber(amount4 - source.docTotal4)
        : 0,
  };
  await saveRouteIdempotency(
    tx,
    companyId,
    'customer_advance_create',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    result,
    actor.userId
  );
  return result;
}

// ── 2. Controlled Reversal of an Unallocated Customer Advance Receipt ────────
export async function reverseCustomerAdvanceReceipt(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  advanceId: number,
  reason: string,
  scope?: BranchAccessScope
) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'Reversal reason is required', 'REASON_REQUIRED');
  }
  const advRes = await tx.query<any>(
    `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, advanceId]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, `Customer advance ${advanceId} not found`, 'ADVANCE_NOT_FOUND');
  }
  const adv = advRes.rows[0];
  assertBranchAllowed(adv.receiving_branch_id, scope, 'customer advance');
  if (adv.status === 'reversed') {
    throw new AccountingError(409, `Advance ${adv.advance_number} is already reversed`, 'ALREADY_REVERSED');
  }
  if (parseDecimal4(adv.allocated_amount) > 0n) {
    throw new AccountingError(
      409,
      'Cannot reverse an advance that has active invoice allocations. Reverse allocations first.',
      'HAS_ACTIVE_ALLOCATIONS'
    );
  }
  if (parseDecimal4(adv.refunded_amount) > 0n) {
    throw new AccountingError(
      409,
      'Cannot reverse an advance that has disbursed refunds.',
      'HAS_DISBURSED_REFUNDS'
    );
  }
  const pendingRes = await tx.query<{ cnt: string }>(
    `SELECT (
        (SELECT COUNT(*) FROM customer_advance_refunds WHERE company_id = $1 AND advance_id = $2 AND status IN ('pending_approval', 'approved')) +
        (SELECT COUNT(*) FROM customer_advance_transfers WHERE company_id = $1 AND advance_id = $2 AND status = 'pending_approval')
      )::text AS cnt`,
    [companyId, advanceId]
  );
  if (Number(pendingRes.rows[0]?.cnt || 0) > 0) {
    throw new AccountingError(
      409,
      'Resolve all pending transfer or refund requests before reversing this advance receipt.',
      'HAS_PENDING_REQUESTS'
    );
  }

  let reversalJournalId: number | null = null;
  if (adv.journal_txn_id) {
    const rev = await reverseJournalEntry(tx, companyId, actor, Number(adv.journal_txn_id), {
      reason: `Reverse customer advance ${adv.advance_number}: ${cleanReason}`,
      idempotencyKey: `rev-adv-${companyId}-${advanceId}`,
    });
    reversalJournalId = rev.reversal.id;
  }
  // If this advance was reclassified from a legacy liability account (e.g. 2300 -> 2320),
  // also reverse the reclassification journal so both accounts net cleanly to zero.
  if (adv.reclassification_journal_txn_id) {
    await reverseJournalEntry(tx, companyId, actor, Number(adv.reclassification_journal_txn_id), {
      reason: `Reverse reclassification for customer advance ${adv.advance_number}: ${cleanReason}`,
      idempotencyKey: `rev-adv-reclass-${companyId}-${advanceId}`,
    });
  }
  if (adv.bank_txn_id) {
    await tx.query(
      `UPDATE bank_transactions SET status = 'voided' WHERE company_id = $1 AND id = $2`,
      [companyId, Number(adv.bank_txn_id)]
    );
  }

  await tx.query(
    `UPDATE customer_advances
        SET status = 'reversed',
            reversed_at = NOW(),
            reversed_by_user_id = $3,
            reversal_reason = $4,
            reversal_journal_txn_id = $5
      WHERE company_id = $1 AND id = $2`,
    [companyId, advanceId, actor.userId, cleanReason, reversalJournalId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_ADVANCE_REVERSED',
    tableName: 'customer_advances',
    recordId: advanceId,
    oldValues: { status: adv.status },
    newValues: { status: 'reversed', reason: cleanReason, reversalJournalId },
  });

  const prevAvailRev4 =
    parseDecimal4(adv.amount) - parseDecimal4(adv.allocated_amount) - parseDecimal4(adv.refunded_amount);
  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId,
    customerId: Number(adv.customer_id),
    eventType: 'receipt_reversed',
    amount4: parseDecimal4(adv.amount),
    previousAvailable4: prevAvailRev4,
    resultingAvailable4: 0n,
    relatedDocType: 'customer_advance',
    relatedDocId: advanceId,
    relatedDocNumber: adv.advance_number,
    journalTxnId: reversalJournalId,
    actor,
    reason: cleanReason,
  });

  const detail = await getCustomerAdvanceDetails(tx, companyId, advanceId);
  return { advance: detail.advance, reversalJournalId };
}

// ── 3. Eligibility Discovery & Allocation Suggestions ────────────────────────
export async function getAllocationSuggestionsForInvoice(
  tx: Transaction,
  companyId: number,
  invoiceId: number,
  scope?: BranchAccessScope
) {
  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    customer_id: number;
    branch_id: number | null;
    source_estimate_id: number | null;
    balance_due: string;
    total: string;
    status: string;
    is_sales_receipt: boolean;
  }>(
    `SELECT id, invoice_number, customer_id, branch_id, source_estimate_id,
            balance_due::text, total::text, status, is_sales_receipt
       FROM invoices
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, `Invoice ${invoiceId} not found`, 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  assertBranchAllowed(inv.branch_id, scope, 'invoice');
  const invBal4 = parseDecimal4(inv.balance_due);
  if (['draft', 'voided', 'paid'].includes(inv.status) || inv.is_sales_receipt || invBal4 <= 0n) {
    return {
      invoiceId: Number(inv.id),
      invoiceNumber: inv.invoice_number,
      balanceDue: toMoneyNumber(invBal4),
      suggestions: [],
    };
  }

  // Find linked sales orders & quotes for this invoice
  const soRes = await tx.query<{ sales_order_id: number }>(
    `SELECT DISTINCT sol.sales_order_id
       FROM invoice_lines il
       JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
      WHERE il.company_id = $1 AND il.invoice_id = $2`,
    [companyId, invoiceId]
  );
  const linkedSoIds = new Set(soRes.rows.map(r => Number(r.sales_order_id)));

  const quoteRes = await tx.query<{ id: number }>(
    `SELECT DISTINCT id
       FROM quotes
      WHERE company_id = $1
        AND (invoice_id = $2 OR ($3::bigint[] <> '{}'::bigint[] AND sales_order_id = ANY($3::bigint[])))`,
    [companyId, invoiceId, Array.from(linkedSoIds)]
  );
  const linkedQuoteIds = new Set(quoteRes.rows.map(r => Number(r.id)));

  const advRes = await tx.query<any>(
    `SELECT id, advance_number, payment_date::text AS payment_date, receiving_branch_id,
            source_type, source_id, source_number, amount::text, allocated_amount::text, refunded_amount::text
       FROM customer_advances
      WHERE company_id = $1
        AND customer_id = $2
        AND status <> 'reversed'
        AND (amount - allocated_amount - refunded_amount) > 0
      ORDER BY payment_date ASC, id ASC`,
    [companyId, Number(inv.customer_id)]
  );

  const suggestions: Array<{
    advanceId: number;
    advanceNumber: string;
    paymentDate: string;
    sourceDocType: AdvanceSourceType;
    sourceDocId: number | null;
    sourceDocNumber: string | null;
    availableBalance: number;
    suggestedAmount: number;
    matchPriority: 'sales_order' | 'quote' | 'unallocated';
  }> = [];

  let remainingInv4 = invBal4;
  const invBranchId = inv.branch_id !== null ? Number(inv.branch_id) : null;

  const candidates: Array<{
    row: any;
    bucket: AdvanceBucket;
    priorityRank: number;
    matchPriority: 'sales_order' | 'quote' | 'unallocated';
  }> = [];

  for (const row of advRes.rows) {
    if (isBranchRestricted(scope)) {
      if (row.receiving_branch_id === null || !scope.allowedBranchIds.includes(Number(row.receiving_branch_id))) {
        continue;
      }
    }
    // Enforce branch match if advance is bound to a specific branch
    if (row.receiving_branch_id !== null && invBranchId !== null && Number(row.receiving_branch_id) !== invBranchId) {
      continue;
    }
    const state = await computeAdvanceBuckets(tx, companyId, Number(row.id));
    for (const b of state.buckets) {
      // Available for allocation must also respect pending refunds and pending transfer outs
      const usable4 = b.available4 - b.pendingTransferOut4;
      if (usable4 <= 0n) continue;
      if (b.docType === 'sales_order' && b.docId !== null && linkedSoIds.has(b.docId)) {
        candidates.push({ row, bucket: { ...b, available4: usable4 }, priorityRank: 0, matchPriority: 'sales_order' });
      } else if (b.docType === 'quote' && b.docId !== null && linkedQuoteIds.has(b.docId)) {
        candidates.push({ row, bucket: { ...b, available4: usable4 }, priorityRank: 1, matchPriority: 'quote' });
      } else if (b.docType === 'unallocated') {
        candidates.push({ row, bucket: { ...b, available4: usable4 }, priorityRank: 2, matchPriority: 'unallocated' });
      }
    }
  }

  candidates.sort((a, b) => a.priorityRank - b.priorityRank || a.row.payment_date.localeCompare(b.row.payment_date));

  for (const c of candidates) {
    const cap4 = c.bucket.available4;
    const suggest4 = remainingInv4 > 0n ? (cap4 < remainingInv4 ? cap4 : remainingInv4) : 0n;
    remainingInv4 -= suggest4;
    suggestions.push({
      advanceId: Number(c.row.id),
      advanceNumber: c.row.advance_number,
      paymentDate: c.row.payment_date,
      sourceDocType: c.bucket.docType,
      sourceDocId: c.bucket.docId,
      sourceDocNumber: c.bucket.docNumber,
      availableBalance: toMoneyNumber(cap4),
      suggestedAmount: toMoneyNumber(suggest4),
      matchPriority: c.matchPriority,
    });
  }

  return {
    invoiceId: Number(inv.id),
    invoiceNumber: inv.invoice_number,
    balanceDue: toMoneyNumber(invBal4),
    suggestions,
  };
}

// ── 4. Allocate Customer Advance to One or Multiple Invoices ─────────────────
export async function allocateCustomerAdvance(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    advanceId: number;
    allocations: Array<{
      invoiceId: number;
      amount: string | number;
      sourceDocType?: AdvanceSourceType;
      sourceDocId?: number | null;
    }>;
    reason?: string | null;
    idempotencyKey?: string | null;
  },
  scope?: BranchAccessScope
) {
  if (!Array.isArray(input.allocations) || input.allocations.length === 0) {
    throw new AccountingError(400, 'At least one invoice allocation line is required', 'EMPTY_ALLOCATIONS');
  }

  const idemPayload = {
    advanceId: Number(input.advanceId),
    allocations: input.allocations.map(a => ({
      invoiceId: Number(a.invoiceId),
      amount: formatDecimal4(parseDecimal4(a.amount)),
      sourceDocType: a.sourceDocType || null,
      sourceDocId: a.sourceDocId ?? null,
    })),
  };
  const idem = await checkRouteIdempotency<any>(tx, companyId, 'customer_advance_allocate', input.idempotencyKey, idemPayload);
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  // Lock the advance row to prevent concurrent over-allocation races
  const advRes = await tx.query<any>(
    `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(input.advanceId)]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, `Customer advance ${input.advanceId} not found`, 'ADVANCE_NOT_FOUND');
  }
  const adv = advRes.rows[0];
  assertBranchAllowed(adv.receiving_branch_id, scope, 'customer advance');
  if (adv.status === 'reversed') {
    throw new AccountingError(409, `Advance ${adv.advance_number} has been reversed and cannot be allocated`, 'ADVANCE_REVERSED');
  }

  const bucketState = await computeAdvanceBuckets(tx, companyId, Number(adv.id));
  let totalRequested4 = 0n;
  for (const line of input.allocations) {
    const amt4 = parseDecimal4(line.amount);
    if (amt4 <= 0n) {
      throw new AccountingError(400, 'Allocation amount must be greater than zero', 'INVALID_AMOUNT');
    }
    totalRequested4 += amt4;
  }
  if (totalRequested4 > bucketState.refundableBalance4) {
    throw new AccountingError(
      409,
      `Requested allocation (${formatDecimal4(totalRequested4)}) exceeds available unreserved advance balance (${formatDecimal4(bucketState.refundableBalance4)})`,
      'ALLOCATION_EXCEEDS_ADVANCE'
    );
  }

  // Deduplicate and pre-lock invoices in sorted ID order to prevent deadlocks
  const uniqueInvoiceIds = Array.from(
    new Set(input.allocations.map(a => Number(a.invoiceId)).filter(id => Number.isInteger(id) && id > 0))
  ).sort((a, b) => a - b);
  if (uniqueInvoiceIds.length > 0) {
    await tx.query(
      `SELECT id FROM invoices WHERE company_id = $1 AND id = ANY($2::bigint[]) ORDER BY id ASC FOR UPDATE`,
      [companyId, uniqueInvoiceIds]
    );
  }
  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const postedAllocations: any[] = [];
  const today = todayIsoDate();

  let runningAllocated4 = parseDecimal4(adv.allocated_amount);
  const advAmount4 = parseDecimal4(adv.amount);
  const advRefunded4 = parseDecimal4(adv.refunded_amount);
  const bucketAvailableMap = new Map<string, bigint>();
  for (const b of bucketState.buckets) {
    bucketAvailableMap.set(bucketKey(b.docType, b.docId), b.available4 - b.pendingTransferOut4);
  }

  for (let i = 0; i < input.allocations.length; i++) {
    const line = input.allocations[i];
    const invoiceId = Number(line.invoiceId);
    const amt4 = parseDecimal4(line.amount);

    const invRes = await tx.query<{
      id: number;
      invoice_number: string;
      customer_id: number;
      branch_id: number | null;
      status: string;
      is_sales_receipt: boolean;
      amount_paid: string;
      balance_due: string;
      deposit_applied_amount: string;
    }>(
      `SELECT id, invoice_number, customer_id, branch_id, status, is_sales_receipt,
              amount_paid::text, balance_due::text, COALESCE(deposit_applied_amount, 0)::text AS deposit_applied_amount
         FROM invoices
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [companyId, invoiceId]
    );
    if (invRes.rows.length === 0) {
      throw new AccountingError(404, `Invoice ${invoiceId} not found`, 'INVOICE_NOT_FOUND');
    }
    const inv = invRes.rows[0];
    assertBranchAllowed(inv.branch_id, scope, 'invoice');
    if (
      Number(inv.customer_id) !== Number(adv.customer_id) ||
      Number(inv.customer_id) !== Number(adv.department_customer_id)
    ) {
      throw new AccountingError(
        403,
        `Invoice ${inv.invoice_number} belongs to a different customer or department account`,
        'CUSTOMER_MISMATCH'
      );
    }
    if (
      adv.receiving_branch_id !== null &&
      inv.branch_id !== null &&
      Number(adv.receiving_branch_id) !== Number(inv.branch_id)
    ) {
      throw new AccountingError(
        403,
        `Invoice ${inv.invoice_number} belongs to a different branch than advance ${adv.advance_number}`,
        'BRANCH_OWNERSHIP_MISMATCH'
      );
    }
    // Block allocating Customer Advances directly to invoices linked to a customer_advance-funded
    // printing contract (retainer deposit invoice or assessment milestone invoice). Contract
    // funding flows strictly 2320 -> 2300 via allocateCustomerAdvanceToContract so the same
    // advance or obligation can never be settled twice.
    const linkedContractRes = await tx.query<{ contract_number: string; link_kind: string }>(
      `SELECT pc.contract_number, 'deposit_invoice' AS link_kind
         FROM printing_contracts pc
        WHERE pc.company_id = $1
          AND pc.deposit_invoice_id = $2
          AND COALESCE(pc.funding_source, 'customer_advance') = 'customer_advance'
       UNION ALL
       SELECT pc.contract_number, 'milestone_invoice' AS link_kind
         FROM contract_assessment_milestones m
         JOIN printing_contracts pc ON pc.company_id = m.company_id AND pc.id = m.contract_id
        WHERE m.company_id = $1
          AND m.linked_invoice_id = $2
          AND COALESCE(pc.funding_source, 'customer_advance') = 'customer_advance'
        LIMIT 1`,
      [companyId, invoiceId]
    );
    if (linkedContractRes.rows.length > 0) {
      const lc = linkedContractRes.rows[0];
      throw new AccountingError(
        409,
        `Invoice ${inv.invoice_number} is linked to printing contract ${lc.contract_number} (${lc.link_kind}). Fund or settle the contract via Customer Advance contract allocation (GL 2320 -> 2300) instead of allocating directly to the invoice.`,
        'CONTRACT_LINKED_INVOICE_USE_CONTRACT_FUNDING'
      );
    }
    if (['draft', 'voided', 'paid'].includes(inv.status) || inv.is_sales_receipt) {
      throw new AccountingError(
        422,
        `Invoice ${inv.invoice_number} in status "${inv.status}" cannot receive advance allocations`,
        'INVALID_INVOICE_STATUS'
      );
    }
    const invBal4 = parseDecimal4(inv.balance_due);
    if (amt4 > invBal4) {
      throw new AccountingError(
        409,
        `Allocation amount (${formatDecimal4(amt4)}) exceeds invoice ${inv.invoice_number} balance due (${formatDecimal4(invBal4)})`,
        'ALLOCATION_EXCEEDS_INVOICE'
      );
    }

    // Choose source bucket: explicit if supplied, otherwise primary advance bucket
    // or first bucket with enough balance
    let chosenType: AdvanceSourceType = line.sourceDocType || adv.source_type;
    let chosenId: number | null =
      line.sourceDocType ? (line.sourceDocId ?? null) : (adv.source_id ? Number(adv.source_id) : null);
    let chosenKey = bucketKey(chosenType, chosenId);
    if ((bucketAvailableMap.get(chosenKey) ?? 0n) < amt4 && !line.sourceDocType) {
      for (const b of bucketState.buckets) {
        const k = bucketKey(b.docType, b.docId);
        if ((bucketAvailableMap.get(k) ?? 0n) >= amt4) {
          chosenType = b.docType;
          chosenId = b.docId;
          chosenKey = k;
          break;
        }
      }
    }
    const bucketAvail4 = bucketAvailableMap.get(chosenKey) ?? 0n;
    if (amt4 > bucketAvail4) {
      throw new AccountingError(
        409,
        `Allocation amount (${formatDecimal4(amt4)}) exceeds available balance (${formatDecimal4(bucketAvail4)}) on bucket ${chosenType}${chosenId ? ` #${chosenId}` : ''}`,
        'ALLOCATION_EXCEEDS_BUCKET'
      );
    }
    bucketAvailableMap.set(chosenKey, bucketAvail4 - amt4);

    // Post balanced journal entry: Dr Customer Advances Liability (2320), Cr Accounts Receivable (1100)
    const effectiveLiabilityAcctId = Number(adv.reclassified_to_account_id || adv.liability_account_id);
    const lineIdemKey = input.idempotencyKey
      ? `${String(input.idempotencyKey).trim().slice(0, 100)}:${i}`
      : null;

    const je = await postJournalEntry(tx, companyId, actor, {
      txnDate: today,
      description: `Customer Advance ${adv.advance_number} allocated to Invoice ${inv.invoice_number}`,
      reference: inv.invoice_number,
      sourceType: 'customer_advance',
      sourceId: Number(adv.id),
      idempotencyKey: lineIdemKey ? `adv-alloc-je:${lineIdemKey}` : `adv-alloc-je-${companyId}-${adv.id}-${inv.id}-${crypto.randomUUID()}`,
      lines: [
        {
          accountId: effectiveLiabilityAcctId,
          debit: formatDecimal4(amt4),
          credit: '0.0000',
          description: `Advance ${adv.advance_number} applied to ${inv.invoice_number}`,
          partyType: 'customer',
          partyId: Number(adv.customer_id),
        },
        {
          accountId: ctx.ar1100,
          debit: '0.0000',
          credit: formatDecimal4(amt4),
          description: `AR reduced by advance ${adv.advance_number}`,
          partyType: 'customer',
          partyId: Number(adv.customer_id),
        },
      ],
    });

    const allocIns = await tx.query<{ id: number }>(
      `INSERT INTO customer_advance_allocations (
         company_id, advance_id, invoice_id, customer_id, entry_type,
         amount, source_doc_type, source_doc_id, journal_txn_id,
         idempotency_key, reason, created_by_user_id
       ) VALUES (
         $1, $2, $3, $4, 'allocation',
         $5::NUMERIC(19,4), $6, $7, $8,
         $9, $10, $11
       ) RETURNING id`,
      [
        companyId,
        Number(adv.id),
        invoiceId,
        Number(adv.customer_id),
        formatDecimal4(amt4),
        chosenType,
        chosenId,
        je.transaction.id,
        lineIdemKey,
        input.reason?.trim() || null,
        actor.userId,
      ]
    );

    const newInvBal4 = invBal4 - amt4;
    const newInvPaid4 = parseDecimal4(inv.amount_paid) + amt4;
    const newDepApplied4 = parseDecimal4(inv.deposit_applied_amount) + amt4;
    const newInvStatus = newInvBal4 === 0n ? 'paid' : 'partial';

    await tx.query(
      `UPDATE invoices
          SET balance_due = $3::NUMERIC(19,4),
              amount_paid = $4::NUMERIC(19,4),
              deposit_applied_amount = $5::NUMERIC(19,4),
              status = $6
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        invoiceId,
        formatDecimal4(newInvBal4),
        formatDecimal4(newInvPaid4),
        formatDecimal4(newDepApplied4),
        newInvStatus,
      ]
    );

    runningAllocated4 += amt4;
    if (newInvBal4 === 0n) {
      await tryQualifyAndAwardInvoiceReferral(tx, companyId, actor, invoiceId);
    }

    const prevAvailBeforeLine4 = advAmount4 - (runningAllocated4 - amt4) - advRefunded4;
    const nextAvailAfterLine4 = advAmount4 - runningAllocated4 - advRefunded4;

    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'CUSTOMER_ADVANCE_ALLOCATED',
      tableName: 'customer_advance_allocations',
      recordId: Number(allocIns.rows[0].id),
      newValues: {
        advanceId: Number(adv.id),
        advanceNumber: adv.advance_number,
        invoiceId,
        invoiceNumber: inv.invoice_number,
        amount: formatDecimal4(amt4),
        sourceDocType: chosenType,
        sourceDocId: chosenId,
        journalTxnId: je.transaction.id,
      },
    });

    await writeAdvanceAuditEvent(tx, {
      companyId,
      advanceId: Number(adv.id),
      customerId: Number(adv.customer_id),
      eventType: nextAvailAfterLine4 > 0n ? 'partial_allocation' : 'allocation_created',
      amount4: amt4,
      previousAvailable4: prevAvailBeforeLine4,
      resultingAvailable4: nextAvailAfterLine4,
      relatedDocType: 'invoice',
      relatedDocId: invoiceId,
      relatedDocNumber: inv.invoice_number,
      journalTxnId: je.transaction.id,
      actor,
      reason: input.reason?.trim() || `Allocated to invoice ${inv.invoice_number}`,
      metadata: {
        allocationId: Number(allocIns.rows[0].id),
        sourceDocType: chosenType,
        sourceDocId: chosenId,
        remainingInvoiceBalance: formatDecimal4(newInvBal4),
      },
    });

    postedAllocations.push({
      id: Number(allocIns.rows[0].id),
      invoiceId,
      invoiceNumber: inv.invoice_number,
      amount: toMoneyNumber(amt4),
      remainingInvoiceBalance: toMoneyNumber(newInvBal4),
      invoiceStatus: newInvStatus,
      journalTxnId: je.transaction.id,
    });
  }

  const nextStatus = deriveAdvanceStatus(advAmount4, runningAllocated4, advRefunded4, false);
  await tx.query(
    `UPDATE customer_advances
        SET allocated_amount = $3::NUMERIC(19,4),
            status = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(adv.id), formatDecimal4(runningAllocated4), nextStatus]
  );

  await recalculateCustomerBalance(tx, companyId, Number(adv.customer_id));

  const result = {
    advanceId: Number(adv.id),
    advanceNumber: adv.advance_number,
    allocatedTotal: toMoneyNumber(totalRequested4),
    remainingAdvanceBalance: toMoneyNumber(advAmount4 - runningAllocated4 - advRefunded4),
    advanceStatus: nextStatus,
    allocations: postedAllocations,
  };
  await saveRouteIdempotency(
    tx,
    companyId,
    'customer_advance_allocate',
    input.idempotencyKey,
    idem.payloadHash,
    200,
    result,
    actor.userId
  );
  return result;
}

// ── 5. Reverse All Active Advance Allocations for a Cancelled Invoice ────────
/**
 * Called automatically when a valid invoice cancellation (`voidInvoice`) runs.
 * Preserves every original allocation row, appends separate reversal entries,
 * posts reversing GL journals (Dr AR / Cr Customer Advances Liability), and
 * returns the funds to each original advance's unallocated balance without
 * auto-refunding or merging with separate cash invoice payments.
 */
export async function reverseAdvanceAllocationsForInvoiceVoid(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  invoiceId: number,
  reason?: string
): Promise<Array<{ allocationId: number; reversalId: number; advanceId: number; amount4: string; journalTxnId: number }>> {
  const activeRes = await tx.query<{
    id: number;
    advance_id: number;
    customer_id: number;
    amount: string;
    source_doc_type: AdvanceSourceType;
    source_doc_id: number | null;
    journal_txn_id: number | null;
  }>(
    `SELECT a.id, a.advance_id, a.customer_id, a.amount::text, a.source_doc_type, a.source_doc_id, a.journal_txn_id
       FROM customer_advance_allocations a
      WHERE a.company_id = $1
        AND a.destination_type = 'invoice'
        AND a.invoice_id = $2
        AND a.entry_type = 'allocation'
        AND NOT EXISTS (
          SELECT 1
            FROM customer_advance_allocations rev
           WHERE rev.company_id = a.company_id
             AND rev.reverses_allocation_id = a.id
        )
      ORDER BY a.id ASC`,
    [companyId, invoiceId]
  );

  if (activeRes.rows.length === 0) return [];

  const invRes = await tx.query<{ invoice_number: string; amount_paid: string; balance_due: string; deposit_applied_amount: string }>(
    `SELECT invoice_number, amount_paid::text, balance_due::text, COALESCE(deposit_applied_amount, 0)::text AS deposit_applied_amount
       FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, invoiceId]
  );
  const inv = invRes.rows[0];
  let invPaid4 = parseDecimal4(inv?.amount_paid || '0');
  let invBal4 = parseDecimal4(inv?.balance_due || '0');
  let invDep4 = parseDecimal4(inv?.deposit_applied_amount || '0');

  const reversed: Array<{ allocationId: number; reversalId: number; advanceId: number; amount4: string; journalTxnId: number }> = [];

  for (const row of activeRes.rows) {
    const amt4 = parseDecimal4(row.amount);
    const advRes = await tx.query<any>(
      `SELECT id, advance_number, amount::text, allocated_amount::text, refunded_amount::text,
              liability_account_id, reclassified_to_account_id
         FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, Number(row.advance_id)]
    );
    const adv = advRes.rows[0];
    let revJeId: number;
    if (row.journal_txn_id) {
      const revJe = await reverseJournalEntry(tx, companyId, actor, Number(row.journal_txn_id), {
        reason: reason || `Reverse advance allocation on voided invoice ${inv?.invoice_number || invoiceId}`,
        idempotencyKey: `rev-adv-alloc-${companyId}-${row.id}`,
      });
      revJeId = revJe.reversal.id;
    } else {
      const ctx = await resolveCommercialContext(tx, companyId, actor);
      const posted = await postJournalEntry(tx, companyId, actor, {
        txnDate: todayIsoDate(),
        description: `Reverse advance ${adv.advance_number} allocation on voided invoice ${inv?.invoice_number || invoiceId}`,
        reference: inv?.invoice_number || String(invoiceId),
        sourceType: 'customer_advance',
        sourceId: Number(row.advance_id),
        idempotencyKey: `rev-adv-alloc-je-${companyId}-${row.id}`,
        lines: [
          { accountId: ctx.ar1100, debit: formatDecimal4(amt4), credit: '0.0000', partyType: 'customer', partyId: Number(row.customer_id) },
          { accountId: Number(adv.reclassified_to_account_id || adv.liability_account_id), debit: '0.0000', credit: formatDecimal4(amt4), partyType: 'customer', partyId: Number(row.customer_id) },
        ],
      });
      revJeId = posted.transaction.id;
    }

    const revIns = await tx.query<{ id: number }>(
      `INSERT INTO customer_advance_allocations (
         company_id, advance_id, invoice_id, customer_id, entry_type,
         reverses_allocation_id, amount, source_doc_type, source_doc_id,
         journal_txn_id, reason, created_by_user_id
       ) VALUES (
         $1, $2, $3, $4, 'reversal',
         $5, $6::NUMERIC(19,4), $7, $8,
         $9, $10, $11
       ) RETURNING id`,
      [
        companyId,
        Number(row.advance_id),
        invoiceId,
        Number(row.customer_id),
        Number(row.id),
        formatDecimal4(amt4),
        row.source_doc_type,
        row.source_doc_id ? Number(row.source_doc_id) : null,
        revJeId,
        reason || `Invoice ${inv?.invoice_number || invoiceId} cancelled`,
        actor.userId,
      ]
    );

    const nextAllocated4 =
      parseDecimal4(adv.allocated_amount) >= amt4 ? parseDecimal4(adv.allocated_amount) - amt4 : 0n;
    const nextStatus = deriveAdvanceStatus(
      parseDecimal4(adv.amount),
      nextAllocated4,
      parseDecimal4(adv.refunded_amount),
      false
    );
    await tx.query(
      `UPDATE customer_advances
          SET allocated_amount = $3::NUMERIC(19,4),
              status = $4
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(row.advance_id), formatDecimal4(nextAllocated4), nextStatus]
    );

    invPaid4 = invPaid4 >= amt4 ? invPaid4 - amt4 : 0n;
    invBal4 = invBal4 + amt4;
    invDep4 = invDep4 >= amt4 ? invDep4 - amt4 : 0n;

    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'CUSTOMER_ADVANCE_ALLOCATION_REVERSED',
      tableName: 'customer_advance_allocations',
      recordId: Number(revIns.rows[0].id),
      newValues: {
        reversesAllocationId: Number(row.id),
        advanceId: Number(row.advance_id),
        advanceNumber: adv.advance_number,
        invoiceId,
        invoiceNumber: inv?.invoice_number || null,
        amount: formatDecimal4(amt4),
        journalTxnId: revJeId,
        reason: reason || null,
      },
    });

    const prevAvailVoid4 =
      parseDecimal4(adv.amount) - parseDecimal4(adv.allocated_amount) - parseDecimal4(adv.refunded_amount);
    const nextAvailVoid4 =
      parseDecimal4(adv.amount) - nextAllocated4 - parseDecimal4(adv.refunded_amount);
    await writeAdvanceAuditEvent(tx, {
      companyId,
      advanceId: Number(row.advance_id),
      customerId: Number(row.customer_id),
      eventType: 'allocation_reversed',
      amount4: amt4,
      previousAvailable4: prevAvailVoid4,
      resultingAvailable4: nextAvailVoid4,
      relatedDocType: 'invoice',
      relatedDocId: invoiceId,
      relatedDocNumber: inv?.invoice_number || null,
      journalTxnId: revJeId,
      actor,
      reason: reason || `Invoice ${inv?.invoice_number || invoiceId} cancelled`,
      metadata: { reversesAllocationId: Number(row.id), reversalId: Number(revIns.rows[0].id) },
    });

    reversed.push({
      allocationId: Number(row.id),
      reversalId: Number(revIns.rows[0].id),
      advanceId: Number(row.advance_id),
      amount4: formatDecimal4(amt4),
      journalTxnId: revJeId,
    });
  }

  await tx.query(
    `UPDATE invoices
        SET amount_paid = $3::NUMERIC(19,4),
            balance_due = $4::NUMERIC(19,4),
            deposit_applied_amount = $5::NUMERIC(19,4)
      WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId, formatDecimal4(invPaid4), formatDecimal4(invBal4), formatDecimal4(invDep4)]
  );

  return reversed;
}

// ── 6. Controlled Same-Department Transfers ──────────────────────────────────
export async function listAdvanceTransfers(
  tx: Transaction,
  companyId: number,
  filters: { status?: string; advanceId?: number } = {},
  scope?: BranchAccessScope
) {
  const conds = ['t.company_id = $1'];
  const params: unknown[] = [companyId];
  pushBranchScopeCondition(conds, params, 'a.receiving_branch_id', scope);
  if (filters.status) {
    params.push(filters.status);
    conds.push(`t.status = $${params.length}`);
  }
  if (filters.advanceId) {
    params.push(filters.advanceId);
    conds.push(`t.advance_id = $${params.length}`);
  }
  const res = await tx.query<any>(
    `SELECT t.*, t.amount::text AS amount, t.requested_at::text AS requested_at,
            t.approved_at::text AS approved_at, t.posted_at::text AS posted_at,
            a.advance_number, c.company_name AS customer_name,
            ru.username AS requested_by_username, au.username AS approved_by_username
       FROM customer_advance_transfers t
       JOIN customer_advances a ON a.company_id = t.company_id AND a.id = t.advance_id
       JOIN customers c ON c.company_id = t.company_id AND c.id = t.customer_id
       LEFT JOIN users ru ON ru.id = t.requested_by_user_id
       LEFT JOIN users au ON au.id = t.approved_by_user_id
      WHERE ${conds.join(' AND ')}
      ORDER BY t.id DESC`,
    params
  );
  return res.rows.map(mapTransferRow);
}

export async function requestAdvanceTransfer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    advanceId: number;
    sourceDocType?: AdvanceSourceType;
    sourceDocId?: number | null;
    destDocType: AdvanceDestType;
    destDocId: number;
    amount: string | number;
    reason: string;
  },
  scope?: BranchAccessScope
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'Transfer reason is required', 'REASON_REQUIRED');
  }
  const amt4 = parseDecimal4(input.amount);
  if (amt4 <= 0n) {
    throw new AccountingError(400, 'Transfer amount must be greater than zero', 'INVALID_AMOUNT');
  }
  if (!['quote', 'sales_order'].includes(input.destDocType)) {
    throw new AccountingError(400, 'destDocType must be quote or sales_order', 'INVALID_DESTINATION');
  }

  const advRes = await tx.query<any>(
    `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(input.advanceId)]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, `Customer advance ${input.advanceId} not found`, 'ADVANCE_NOT_FOUND');
  }
  const adv = advRes.rows[0];
  assertBranchAllowed(adv.receiving_branch_id, scope, 'customer advance');
  if (adv.status === 'reversed') {
    throw new AccountingError(409, 'Reversed advances cannot be transferred', 'ADVANCE_REVERSED');
  }

  const srcType: AdvanceSourceType = input.sourceDocType || adv.source_type;
  const srcId: number | null =
    input.sourceDocType ? (input.sourceDocId ?? null) : (adv.source_id ? Number(adv.source_id) : null);

  if (srcType === input.destDocType && (srcId ?? 0) === Number(input.destDocId)) {
    throw new AccountingError(400, 'Destination document must differ from source document', 'SAME_SOURCE_AND_DEST');
  }

  // Enforce strict same-customer / same-department ownership (even for Admin/Head Office!)
  const dest = await resolveAndValidateEligibleSourceDoc(
    tx,
    companyId,
    Number(adv.department_customer_id),
    input.destDocType,
    Number(input.destDocId),
    { forTransferDest: true }
  );
  if (dest.docBranchId !== null) {
    assertBranchAllowed(dest.docBranchId, scope, 'destination document');
    if (
      adv.receiving_branch_id !== null &&
      Number(adv.receiving_branch_id) !== Number(dest.docBranchId)
    ) {
      throw new AccountingError(
        403,
        'Destination document belongs to a different branch than the customer advance',
        'BRANCH_OWNERSHIP_MISMATCH'
      );
    }
  }

  // Validate available balance on source bucket
  const state = await computeAdvanceBuckets(tx, companyId, Number(adv.id));
  const srcBucket = state.buckets.find(b => b.docType === srcType && b.docId === srcId);
  const srcAvail4 = srcBucket ? srcBucket.available4 - srcBucket.pendingTransferOut4 : 0n;
  const maxAllowed4 = srcAvail4 < state.refundableBalance4 ? srcAvail4 : state.refundableBalance4;
  if (amt4 > maxAllowed4) {
    throw new AccountingError(
      409,
      `Transfer amount (${formatDecimal4(amt4)}) exceeds available transferable balance (${formatDecimal4(maxAllowed4)})`,
      'TRANSFER_EXCEEDS_AVAILABLE'
    );
  }

  const transferNumber = await generateNextDocNumber(tx, companyId, 'customer_advance_transfers', 'transfer_number', 'ATRF');
  const insRes = await tx.query<any>(
    `INSERT INTO customer_advance_transfers (
       company_id, transfer_number, advance_id, customer_id, department_customer_id,
       source_doc_type, source_doc_id, source_doc_number,
       dest_doc_type, dest_doc_id, dest_doc_number,
       amount, reason, status, requested_by_user_id
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8,
       $9, $10, $11,
       $12::NUMERIC(19,4), $13, 'pending_approval', $14
     ) RETURNING id`,
    [
      companyId,
      transferNumber,
      Number(adv.id),
      Number(adv.customer_id),
      Number(adv.department_customer_id),
      srcType,
      srcId,
      srcBucket?.docNumber || adv.source_number || null,
      dest.sourceType,
      dest.sourceId,
      dest.sourceNumber,
      formatDecimal4(amt4),
      cleanReason,
      actor.userId,
    ]
  );

  const transferId = Number(insRes.rows[0].id);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_ADVANCE_TRANSFER_REQUESTED',
    tableName: 'customer_advance_transfers',
    recordId: transferId,
    newValues: {
      transferNumber,
      advanceId: Number(adv.id),
      sourceDocType: srcType,
      sourceDocId: srcId,
      destDocType: dest.sourceType,
      destDocId: dest.sourceId,
      amount: formatDecimal4(amt4),
      reason: cleanReason,
    },
  });

  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId: Number(adv.id),
    customerId: Number(adv.customer_id),
    eventType: 'transfer_requested',
    amount4: amt4,
    relatedDocType: dest.sourceType,
    relatedDocId: dest.sourceId,
    relatedDocNumber: dest.sourceNumber,
    actor,
    reason: cleanReason,
    metadata: { transferId, transferNumber },
  });

  const rows = await listAdvanceTransfers(tx, companyId, { advanceId: Number(adv.id) });
  return rows.find(r => r.id === transferId)!;
}

export async function decideAdvanceTransfer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  transferId: number,
  decision: 'approve' | 'reject',
  note?: string,
  scope?: BranchAccessScope
) {
  const tRes = await tx.query<any>(
    `SELECT t.*, a.receiving_branch_id AS advance_branch_id
       FROM customer_advance_transfers t
       JOIN customer_advances a ON a.company_id = t.company_id AND a.id = t.advance_id
      WHERE t.company_id = $1 AND t.id = $2
      FOR UPDATE OF t`,
    [companyId, transferId]
  );
  if (tRes.rows.length === 0) {
    throw new AccountingError(404, `Transfer request ${transferId} not found`, 'TRANSFER_NOT_FOUND');
  }
  const t = tRes.rows[0];
  assertBranchAllowed(t.advance_branch_id, scope, 'transfer request');
  if (t.status !== 'pending_approval') {
    throw new AccountingError(409, `Transfer ${t.transfer_number} is already ${t.status}`, 'TRANSFER_ALREADY_DECIDED');
  }
  if (Number(t.requested_by_user_id) === actor.userId) {
    throw new AccountingError(
      403,
      'Segregation of duties violation: requester cannot approve or reject their own transfer request',
      'SELF_APPROVAL_PROHIBITED'
    );
  }

  if (decision === 'reject') {
    await tx.query(
      `UPDATE customer_advance_transfers
          SET status = 'rejected',
              approved_by_user_id = $3,
              approved_at = NOW(),
              decision_note = $4
        WHERE company_id = $1 AND id = $2`,
      [companyId, transferId, actor.userId, note?.trim() || null]
    );
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'CUSTOMER_ADVANCE_TRANSFER_REJECTED',
      tableName: 'customer_advance_transfers',
      recordId: transferId,
      oldValues: { status: t.status },
      newValues: { status: 'rejected', decisionNote: note?.trim() || null },
    });
    await writeAdvanceAuditEvent(tx, {
      companyId,
      advanceId: Number(t.advance_id),
      customerId: Number(t.customer_id),
      eventType: 'transfer_rejected',
      amount4: parseDecimal4(t.amount),
      relatedDocType: t.dest_doc_type,
      relatedDocId: Number(t.dest_doc_id),
      relatedDocNumber: t.dest_doc_number || t.transfer_number,
      actor,
      reason: note?.trim() || 'Transfer rejected',
      metadata: { transferId, transferNumber: t.transfer_number },
    });
    const rows = await listAdvanceTransfers(tx, companyId, { advanceId: Number(t.advance_id) });
    return rows.find(r => r.id === transferId)!;
  }

  // Re-validate advance balance and destination eligibility atomically at approval/posting time
  const advRes = await tx.query<any>(
    `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(t.advance_id)]
  );
  const adv = advRes.rows[0];
  if (!adv || adv.status === 'reversed') {
    throw new AccountingError(409, 'Source advance is no longer active', 'ADVANCE_REVERSED');
  }

  await resolveAndValidateEligibleSourceDoc(
    tx,
    companyId,
    Number(t.department_customer_id),
    t.dest_doc_type,
    Number(t.dest_doc_id),
    { forTransferDest: true }
  );

  const state = await computeAdvanceBuckets(tx, companyId, Number(t.advance_id));
  const srcBucket = state.buckets.find(
    b => b.docType === t.source_doc_type && (b.docId ?? null) === (t.source_doc_id ? Number(t.source_doc_id) : null)
  );
  const amt4 = parseDecimal4(t.amount);
  // Exclude THIS pending transfer's own reservation when re-checking balance
  const srcAvailExcludingThis4 = (srcBucket?.available4 ?? 0n) - ((srcBucket?.pendingTransferOut4 ?? 0n) - amt4);
  if (amt4 > srcAvailExcludingThis4 || amt4 > state.refundableBalance4) {
    throw new AccountingError(
      409,
      `Insufficient available balance to post transfer ${t.transfer_number}`,
      'TRANSFER_EXCEEDS_AVAILABLE'
    );
  }

  const postingRef = `RECL-${t.transfer_number}`;
  await tx.query(
    `UPDATE customer_advance_transfers
        SET status = 'approved',
            approved_by_user_id = $3,
            approved_at = NOW(),
            decision_note = $4,
            posted_at = NOW(),
            posting_ref = $5
      WHERE company_id = $1 AND id = $2`,
    [companyId, transferId, actor.userId, note?.trim() || null, postingRef]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_ADVANCE_TRANSFER_APPROVED',
    tableName: 'customer_advance_transfers',
    recordId: transferId,
    oldValues: { status: t.status },
    newValues: {
      status: 'approved',
      postingRef,
      amount: formatDecimal4(amt4),
      destDocType: t.dest_doc_type,
      destDocId: Number(t.dest_doc_id),
      decisionNote: note?.trim() || null,
    },
  });

  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId: Number(t.advance_id),
    customerId: Number(t.customer_id),
    eventType: 'transfer_approved',
    amount4: amt4,
    relatedDocType: t.dest_doc_type,
    relatedDocId: Number(t.dest_doc_id),
    relatedDocNumber: t.dest_doc_number || t.transfer_number,
    actor,
    reason: note?.trim() || 'Transfer approved',
    metadata: { transferId, transferNumber: t.transfer_number, postingRef },
  });

  const rows = await listAdvanceTransfers(tx, companyId, { advanceId: Number(t.advance_id) });
  return rows.find(r => r.id === transferId)!;
}

// ── 7. Refunds (request -> approve -> disburse) ──────────────────────────────
export async function listAdvanceRefunds(
  tx: Transaction,
  companyId: number,
  filters: { status?: string; advanceId?: number } = {},
  scope?: BranchAccessScope
) {
  const conds = ['r.company_id = $1'];
  const params: unknown[] = [companyId];
  pushBranchScopeCondition(conds, params, 'a.receiving_branch_id', scope);
  if (filters.status) {
    params.push(filters.status);
    conds.push(`r.status = $${params.length}`);
  }
  if (filters.advanceId) {
    params.push(filters.advanceId);
    conds.push(`r.advance_id = $${params.length}`);
  }
  const res = await tx.query<any>(
    `SELECT r.*, r.amount::text AS amount, r.requested_at::text AS requested_at,
            r.approved_at::text AS approved_at, r.disbursed_at::text AS disbursed_at,
            r.disbursement_date::text AS disbursement_date,
            a.advance_number, c.company_name AS customer_name,
            pa.name AS payout_account_name,
            ru.username AS requested_by_username,
            au.username AS approved_by_username,
            du.username AS disbursed_by_username
       FROM customer_advance_refunds r
       JOIN customer_advances a ON a.company_id = r.company_id AND a.id = r.advance_id
       JOIN customers c ON c.company_id = r.company_id AND c.id = r.customer_id
       LEFT JOIN accounts pa ON pa.company_id = r.company_id AND pa.id = r.payout_account_id
       LEFT JOIN users ru ON ru.id = r.requested_by_user_id
       LEFT JOIN users au ON au.id = r.approved_by_user_id
       LEFT JOIN users du ON du.id = r.disbursed_by_user_id
      WHERE ${conds.join(' AND ')}
      ORDER BY r.id DESC`,
    params
  );
  return res.rows.map(mapRefundRow);
}

export async function requestAdvanceRefund(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    advanceId: number;
    amount: string | number;
    reason: string;
    paymentMethod?: string | null;
    supportingEvidenceNote?: string | null;
    supportingEvidenceUrl?: string | null;
    idempotencyKey?: string | null;
  },
  scope?: BranchAccessScope
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'Refund reason is required', 'REASON_REQUIRED');
  }
  const amt4 = parseDecimal4(input.amount);
  if (amt4 <= 0n) {
    throw new AccountingError(400, 'Refund amount must be greater than zero', 'INVALID_AMOUNT');
  }

  const idem = await checkRouteIdempotency<any>(
    tx,
    companyId,
    'customer_advance_refund_request',
    input.idempotencyKey,
    {
      advanceId: Number(input.advanceId),
      amount: formatDecimal4(amt4),
      reason: cleanReason,
    }
  );
  if (idem.hit) {
    return { ...(idem.response as any), idempotentReplay: true };
  }

  const advRes = await tx.query<any>(
    `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(input.advanceId)]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, `Customer advance ${input.advanceId} not found`, 'ADVANCE_NOT_FOUND');
  }
  const adv = advRes.rows[0];
  assertBranchAllowed(adv.receiving_branch_id, scope, 'customer advance');
  if (adv.status === 'reversed') {
    throw new AccountingError(409, 'Reversed advances cannot be refunded', 'ADVANCE_REVERSED');
  }

  const state = await computeAdvanceBuckets(tx, companyId, Number(adv.id));
  if (amt4 > state.refundableBalance4) {
    throw new AccountingError(
      409,
      `Refund amount (${formatDecimal4(amt4)}) exceeds available refundable balance (${formatDecimal4(state.refundableBalance4)})`,
      'REFUND_EXCEEDS_REFUNDABLE'
    );
  }

  const refundNumber = await generateNextDocNumber(tx, companyId, 'customer_advance_refunds', 'refund_number', 'ARFD');
  const insRes = await tx.query<{ id: number }>(
    `INSERT INTO customer_advance_refunds (
       company_id, refund_number, advance_id, customer_id, department_customer_id,
       amount, reason, status, requested_by_user_id, payment_method,
       supporting_evidence_note, supporting_evidence_url
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::NUMERIC(19,4), $7, 'pending_approval', $8, $9,
       $10, $11
     ) RETURNING id`,
    [
      companyId,
      refundNumber,
      Number(adv.id),
      Number(adv.customer_id),
      Number(adv.department_customer_id),
      formatDecimal4(amt4),
      cleanReason,
      actor.userId,
      input.paymentMethod?.trim() || null,
      input.supportingEvidenceNote?.trim() || null,
      safeDocUrl(input.supportingEvidenceUrl),
    ]
  );

  const refundId = Number(insRes.rows[0].id);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_ADVANCE_REFUND_REQUESTED',
    tableName: 'customer_advance_refunds',
    recordId: refundId,
    newValues: {
      refundNumber,
      advanceId: Number(adv.id),
      amount: formatDecimal4(amt4),
      reason: cleanReason,
    },
  });

  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId: Number(adv.id),
    customerId: Number(adv.customer_id),
    eventType: 'refund_requested',
    amount4: amt4,
    relatedDocType: 'refund',
    relatedDocId: refundId,
    relatedDocNumber: refundNumber,
    actor,
    reason: cleanReason,
  });

  const rows = await listAdvanceRefunds(tx, companyId, { advanceId: Number(adv.id) });
  const createdRefund = rows.find(r => r.id === refundId)!;
  await saveRouteIdempotency(
    tx,
    companyId,
    'customer_advance_refund_request',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    createdRefund,
    actor.userId
  );
  return createdRefund;
}

export async function decideAdvanceRefund(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  refundId: number,
  decision: 'approve' | 'reject',
  note?: string,
  scope?: BranchAccessScope
) {
  const rRes = await tx.query<any>(
    `SELECT r.*, a.receiving_branch_id AS advance_branch_id
       FROM customer_advance_refunds r
       JOIN customer_advances a ON a.company_id = r.company_id AND a.id = r.advance_id
      WHERE r.company_id = $1 AND r.id = $2
      FOR UPDATE OF r`,
    [companyId, refundId]
  );
  if (rRes.rows.length === 0) {
    throw new AccountingError(404, `Refund request ${refundId} not found`, 'REFUND_NOT_FOUND');
  }
  const r = rRes.rows[0];
  assertBranchAllowed(r.advance_branch_id, scope, 'refund request');
  if (r.status !== 'pending_approval') {
    throw new AccountingError(409, `Refund ${r.refund_number} is already ${r.status}`, 'REFUND_ALREADY_DECIDED');
  }
  if (Number(r.requested_by_user_id) === actor.userId) {
    throw new AccountingError(
      403,
      'Segregation of duties violation: requester cannot approve or reject their own refund request',
      'SELF_APPROVAL_PROHIBITED'
    );
  }

  if (decision === 'reject') {
    await tx.query(
      `UPDATE customer_advance_refunds
          SET status = 'rejected',
              approved_by_user_id = $3,
              approved_at = NOW(),
              decision_note = $4
        WHERE company_id = $1 AND id = $2`,
      [companyId, refundId, actor.userId, note?.trim() || null]
    );
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'CUSTOMER_ADVANCE_REFUND_REJECTED',
      tableName: 'customer_advance_refunds',
      recordId: refundId,
      oldValues: { status: r.status },
      newValues: { status: 'rejected', decisionNote: note?.trim() || null },
    });
    await writeAdvanceAuditEvent(tx, {
      companyId,
      advanceId: Number(r.advance_id),
      customerId: Number(r.customer_id),
      eventType: 'refund_rejected',
      amount4: parseDecimal4(r.amount),
      relatedDocType: 'refund',
      relatedDocId: refundId,
      relatedDocNumber: r.refund_number,
      actor,
      reason: note?.trim() || 'Refund rejected',
    });
  } else {
    // Re-validate refundable balance at approval time
    const advRes = await tx.query<any>(
      `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, Number(r.advance_id)]
    );
    const adv = advRes.rows[0];
    if (!adv || adv.status === 'reversed') {
      throw new AccountingError(409, 'Source advance is no longer active', 'ADVANCE_REVERSED');
    }
    const state = await computeAdvanceBuckets(tx, companyId, Number(r.advance_id));
    const amt4 = parseDecimal4(r.amount);
    const reservedExcludingThis4 =
      state.reservedPendingRefund4 > amt4 ? state.reservedPendingRefund4 - amt4 : 0n;
    const approvable4 =
      state.availableBalance4 > reservedExcludingThis4
        ? state.availableBalance4 - reservedExcludingThis4
        : 0n;
    if (amt4 > approvable4) {
      throw new AccountingError(
        409,
        `Insufficient advance balance to approve refund ${r.refund_number}`,
        'REFUND_EXCEEDS_REFUNDABLE'
      );
    }

    await tx.query(
      `UPDATE customer_advance_refunds
          SET status = 'approved',
              approved_by_user_id = $3,
              approved_at = NOW(),
              decision_note = $4
        WHERE company_id = $1 AND id = $2`,
      [companyId, refundId, actor.userId, note?.trim() || null]
    );
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'CUSTOMER_ADVANCE_REFUND_APPROVED',
      tableName: 'customer_advance_refunds',
      recordId: refundId,
      oldValues: { status: r.status },
      newValues: { status: 'approved', decisionNote: note?.trim() || null },
    });
    await writeAdvanceAuditEvent(tx, {
      companyId,
      advanceId: Number(r.advance_id),
      customerId: Number(r.customer_id),
      eventType: 'refund_approved',
      amount4: amt4,
      relatedDocType: 'refund',
      relatedDocId: refundId,
      relatedDocNumber: r.refund_number,
      actor,
      reason: note?.trim() || 'Refund approved (awaiting disbursement)',
    });
  }

  const rows = await listAdvanceRefunds(tx, companyId, { advanceId: Number(r.advance_id) });
  return rows.find(x => x.id === refundId)!;
}

export async function disburseAdvanceRefund(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  refundId: number,
  input: {
    payoutAccountId: number;
    paymentMethod: string;
    disbursementDate?: string;
    referenceNumber?: string | null;
    supportingEvidenceNote?: string | null;
    supportingEvidenceUrl?: string | null;
  },
  scope?: BranchAccessScope
) {
  const paymentMethod = String(input.paymentMethod || '').trim();
  if (!paymentMethod) {
    throw new AccountingError(400, 'paymentMethod is required for disbursement', 'MISSING_PAYMENT_METHOD');
  }
  const disbursementDate = assertIsoDate(input.disbursementDate || todayIsoDate(), 'disbursementDate');
  const referenceNumber = input.referenceNumber ? String(input.referenceNumber).trim() : null;
  const evidenceUrl = safeDocUrl(input.supportingEvidenceUrl);

  const rRes = await tx.query<any>(
    `SELECT * FROM customer_advance_refunds WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, refundId]
  );
  if (rRes.rows.length === 0) {
    throw new AccountingError(404, `Refund request ${refundId} not found`, 'REFUND_NOT_FOUND');
  }
  const r = rRes.rows[0];
  if (r.status !== 'approved') {
    throw new AccountingError(
      409,
      `Refund ${r.refund_number} must be approved before disbursement (current status: ${r.status})`,
      'REFUND_NOT_APPROVED'
    );
  }

  const advRes = await tx.query<any>(
    `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(r.advance_id)]
  );
  const adv = advRes.rows[0];
  assertBranchAllowed(adv?.receiving_branch_id, scope, 'customer advance refund');
  if (!adv || adv.status === 'reversed') {
    throw new AccountingError(409, 'Source advance is no longer active', 'ADVANCE_REVERSED');
  }

  const amt4 = parseDecimal4(r.amount);
  const currentAvail4 =
    parseDecimal4(adv.amount) - parseDecimal4(adv.allocated_amount) - parseDecimal4(adv.refunded_amount);
  if (amt4 > currentAvail4) {
    throw new AccountingError(
      409,
      `Disbursement (${formatDecimal4(amt4)}) exceeds current available advance balance (${formatDecimal4(currentAvail4)})`,
      'REFUND_EXCEEDS_REFUNDABLE'
    );
  }

  if (referenceNumber) {
    const dupRes = await tx.query<{ id: number; refund_number: string }>(
      `SELECT id, refund_number
         FROM customer_advance_refunds
        WHERE company_id = $1 AND id <> $2 AND LOWER(BTRIM(reference_number)) = LOWER(BTRIM($3))
        LIMIT 1`,
      [companyId, refundId, referenceNumber]
    );
    if (dupRes.rows.length > 0) {
      throw new AccountingError(
        409,
        `Duplicate refund reference "${referenceNumber}" already used on ${dupRes.rows[0].refund_number}`,
        'DUPLICATE_REFERENCE'
      );
    }
  }

  const payoutAcct = await resolveEligibleFinancialAccount(tx, companyId, Number(input.payoutAccountId), {
    allowUndeposited: false,
    fieldLabel: 'Payout account',
  });

  // Post outgoing GL journal: Dr Customer Advances Liability (2320), Cr Cash/Bank
  const effectiveLiabilityAcctId = Number(adv.reclassified_to_account_id || adv.liability_account_id);
  const je = await postJournalEntry(tx, companyId, actor, {
    txnDate: disbursementDate,
    description: `Refund ${r.refund_number} of Customer Advance ${adv.advance_number}`,
    reference: referenceNumber || r.refund_number,
    sourceType: 'customer_advance',
    sourceId: Number(adv.id),
    idempotencyKey: `adv-rfd-je-${companyId}-${refundId}`,
    lines: [
      {
        accountId: effectiveLiabilityAcctId,
        debit: formatDecimal4(amt4),
        credit: '0.0000',
        description: `Advance liability refunded (${r.refund_number})`,
        partyType: 'customer',
        partyId: Number(adv.customer_id),
      },
      {
        accountId: payoutAcct.id,
        debit: '0.0000',
        credit: formatDecimal4(amt4),
        description: `Cash/bank disbursed for refund ${r.refund_number}`,
        partyType: 'customer',
        partyId: Number(adv.customer_id),
      },
    ],
  });

  // Record outgoing bank transaction (negative amount per ERP convention)
  const baRes = await tx.query<{ id: number }>(
    `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
    [companyId, payoutAcct.id]
  );
  const custRes = await tx.query<{ company_name: string }>(
    `SELECT company_name FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, Number(adv.customer_id)]
  );
  const btIns = await tx.query<{ id: number }>(
    `INSERT INTO bank_transactions (
       company_id, account_id, bank_account_id, txn_date, payee, txn_type,
       ref_number, memo, amount, is_cleared, status, offset_account_id,
       journal_txn_id, customer_id, category
     ) VALUES (
       $1, $2, $3, $4::DATE, $5, 'Debit',
       $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9,
       $10, $11, 'Customer Advance Refund'
     ) RETURNING id`,
    [
      companyId,
      payoutAcct.id,
      baRes.rows[0] ? Number(baRes.rows[0].id) : null,
      disbursementDate,
      custRes.rows[0]?.company_name || 'Customer Refund',
      referenceNumber || r.refund_number,
      `Customer advance refund ${r.refund_number} (${adv.advance_number})`,
      formatDecimal4(-amt4),
      effectiveLiabilityAcctId,
      je.transaction.id,
      Number(adv.customer_id),
    ]
  );
  const bankTxnId = Number(btIns.rows[0].id);

  await tx.query(
    `UPDATE customer_advance_refunds
        SET status = 'disbursed',
            disbursed_by_user_id = $3,
            disbursed_at = NOW(),
            disbursement_date = $4::DATE,
            payment_method = $5,
            payout_account_id = $6,
            reference_number = $7,
            supporting_evidence_note = COALESCE($8, supporting_evidence_note),
            supporting_evidence_url = COALESCE($9, supporting_evidence_url),
            journal_txn_id = $10,
            bank_txn_id = $11
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      refundId,
      actor.userId,
      disbursementDate,
      paymentMethod,
      payoutAcct.id,
      referenceNumber,
      input.supportingEvidenceNote?.trim() || null,
      evidenceUrl,
      je.transaction.id,
      bankTxnId,
    ]
  );

  const nextRefunded4 = parseDecimal4(adv.refunded_amount) + amt4;
  const nextStatus = deriveAdvanceStatus(
    parseDecimal4(adv.amount),
    parseDecimal4(adv.allocated_amount),
    nextRefunded4,
    false
  );
  await tx.query(
    `UPDATE customer_advances
        SET refunded_amount = $3::NUMERIC(19,4),
            status = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(adv.id), formatDecimal4(nextRefunded4), nextStatus]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_ADVANCE_REFUND_DISBURSED',
    tableName: 'customer_advance_refunds',
    recordId: refundId,
    oldValues: { status: 'approved' },
    newValues: {
      status: 'disbursed',
      payoutAccountId: payoutAcct.id,
      paymentMethod,
      disbursementDate,
      referenceNumber,
      journalTxnId: je.transaction.id,
      bankTxnId,
    },
  });

  const prevAvailDisb4 =
    parseDecimal4(adv.amount) - parseDecimal4(adv.allocated_amount) - parseDecimal4(adv.refunded_amount);
  const nextAvailDisb4 =
    parseDecimal4(adv.amount) - parseDecimal4(adv.allocated_amount) - nextRefunded4;
  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId: Number(adv.id),
    customerId: Number(adv.customer_id),
    eventType: 'refund_disbursed',
    amount4: amt4,
    previousAvailable4: prevAvailDisb4,
    resultingAvailable4: nextAvailDisb4,
    relatedDocType: 'refund',
    relatedDocId: refundId,
    relatedDocNumber: r.refund_number,
    journalTxnId: je.transaction.id,
    actor,
    reason: input.supportingEvidenceNote?.trim() || `Refund ${r.refund_number} disbursed via ${paymentMethod}`,
    metadata: { payoutAccountId: payoutAcct.id, referenceNumber, bankTxnId },
  });

  const rows = await listAdvanceRefunds(tx, companyId, { advanceId: Number(adv.id) });
  return rows.find(x => x.id === refundId)!;
}

// ── 8. Reconciliation Report (Subledger vs General Ledger Liability) ─────────
export async function getCustomerAdvancesReconciliation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  scope?: BranchAccessScope
) {
  if (isBranchRestricted(scope)) {
    throw new AccountingError(
      403,
      'Branch-restricted users cannot access company-wide GL reconciliation',
      'BRANCH_RESTRICTED_SCOPE'
    );
  }
  const liabilityAcct = await resolveCustomerAdvancesLiabilityAccount(tx, companyId, actor);

  const subRes = await tx.query<{
    receipts: string;
    reversed_receipts: string;
    allocated: string;
    refunded: string;
  }>(
    `SELECT COALESCE(SUM(CASE WHEN status <> 'reversed' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS receipts,
            COALESCE(SUM(CASE WHEN status = 'reversed' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS reversed_receipts,
            COALESCE(SUM(CASE WHEN status <> 'reversed' THEN allocated_amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS allocated,
            COALESCE(SUM(CASE WHEN status <> 'reversed' THEN refunded_amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS refunded
       FROM customer_advances
      WHERE company_id = $1`,
    [companyId]
  );

  const contractAllocRes = await tx.query<{
    net_contract_alloc: string;
  }>(
    `SELECT COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE -amount END), 0)::NUMERIC(19,4)::text AS net_contract_alloc
       FROM customer_advance_allocations
      WHERE company_id = $1 AND destination_type = 'printing_contract'`,
    [companyId]
  );

  const contractSubledgerRes = await tx.query<{
    expected_contract_liability: string;
    forfeited_total: string;
    topup_total: string;
    released_total: string;
    legacy_contract_liability: string;
  }>(
    `SELECT COALESCE(SUM(
              CASE
                WHEN COALESCE(funding_source, 'customer_advance') = 'customer_advance'
                     AND status IN ('active', 'suspended', 'completed')
                THEN remaining_balance
                WHEN COALESCE(funding_source, 'customer_advance') = 'customer_advance'
                     AND status = 'draft'
                     AND deposit_journal_txn_id IS NOT NULL
                THEN COALESCE(allocated_amount, 0)
                ELSE 0
              END
            ), 0)::NUMERIC(19,4)::text AS expected_contract_liability,
            COALESCE(SUM(
              CASE
                WHEN COALESCE(funding_source, 'customer_advance') = 'customer_advance'
                     AND deposit_journal_txn_id IS NOT NULL
                THEN COALESCE(forfeited_amount, 0) ELSE 0
              END
            ), 0)::NUMERIC(19,4)::text AS forfeited_total,
            COALESCE(SUM(
              CASE
                WHEN COALESCE(funding_source, 'customer_advance') = 'customer_advance'
                     AND deposit_journal_txn_id IS NOT NULL
                THEN COALESCE(topup_amount, 0) ELSE 0
              END
            ), 0)::NUMERIC(19,4)::text AS topup_total,
            COALESCE(SUM(
              CASE
                WHEN COALESCE(funding_source, 'customer_advance') = 'customer_advance'
                     AND deposit_journal_txn_id IS NOT NULL
                THEN COALESCE(released_to_advance_amount, 0) ELSE 0
              END
            ), 0)::NUMERIC(19,4)::text AS released_total,
            COALESCE(SUM(
              CASE
                WHEN funding_source = 'legacy_wallet'
                     AND deposit_journal_txn_id IS NOT NULL
                     AND status NOT IN ('cancelled', 'voided', 'draft')
                THEN remaining_balance
                WHEN funding_source = 'legacy_wallet'
                     AND deposit_journal_txn_id IS NOT NULL
                     AND status = 'draft'
                THEN COALESCE(allocated_amount, 0)
                ELSE 0
              END
            ), 0)::NUMERIC(19,4)::text AS legacy_contract_liability
       FROM printing_contracts
      WHERE company_id = $1`,
    [companyId]
  );

  const contractEarnedRes = await tx.query<{ earned_revenue: string }>(
    `SELECT COALESCE(SUM(m.agreed_amount), 0)::NUMERIC(19,4)::text AS earned_revenue
       FROM contract_assessment_milestones m
       JOIN printing_contracts pc ON pc.company_id = m.company_id AND pc.id = m.contract_id
      WHERE m.company_id = $1
        AND m.status = 'completed'
        AND COALESCE(pc.funding_source, 'customer_advance') = 'customer_advance'
        AND pc.deposit_journal_txn_id IS NOT NULL`,
    [companyId]
  );

  const gl2300Res = await tx.query<{ gl_2300_balance: string }>(
    `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS gl_2300_balance
       FROM journal_lines jl
       JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts ac ON ac.company_id = jl.company_id AND ac.id = jl.account_id
      WHERE jl.company_id = $1
        AND ac.code = '2300'
        AND jt.is_posted = TRUE`,
    [companyId]
  );

  const allocLedgerRes = await tx.query<{
    gross_alloc: string;
    reversals: string;
  }>(
    `SELECT COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS gross_alloc,
            COALESCE(SUM(CASE WHEN entry_type = 'reversal' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS reversals
       FROM customer_advance_allocations
      WHERE company_id = $1`,
    [companyId]
  );

  const xferRes = await tx.query<{ approved_count: string; approved_total: string }>(
    `SELECT COUNT(*) FILTER (WHERE status = 'approved')::text AS approved_count,
            COALESCE(SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS approved_total
       FROM customer_advance_transfers
      WHERE company_id = $1`,
    [companyId]
  );

  const rfdRes = await tx.query<{
    disbursed_total: string;
    approved_undisbursed: string;
    pending_total: string;
  }>(
    `SELECT COALESCE(SUM(CASE WHEN status = 'disbursed' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS disbursed_total,
            COALESCE(SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS approved_undisbursed,
            COALESCE(SUM(CASE WHEN status = 'pending_approval' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS pending_total
       FROM customer_advance_refunds
      WHERE company_id = $1`,
    [companyId]
  );

  const glRes = await tx.query<{ gl_balance: string; adv_gl_balance: string }>(
    `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS gl_balance,
            COALESCE(SUM(CASE WHEN jt.source_type = 'customer_advance' OR (jt.source_type = 'reversal' AND EXISTS (
              SELECT 1 FROM journal_transactions orig WHERE orig.company_id = jt.company_id AND orig.id = jt.reverses_transaction_id AND orig.source_type = 'customer_advance'
            )) THEN (jl.credit - jl.debit) ELSE 0 END), 0)::NUMERIC(19,4)::text AS adv_gl_balance
       FROM journal_lines jl
       JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
      WHERE jl.company_id = $1
        AND jl.account_id = $2
        AND jt.is_posted = TRUE`,
    [companyId, liabilityAcct.id]
  );

  const legacyGlRes = await tx.query<{ legacy_balance: string }>(
    `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS legacy_balance
       FROM journal_lines jl
       JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
      WHERE jl.company_id = $1
        AND jl.account_id <> $2
        AND jt.is_posted = TRUE
        AND (
          jt.source_type = 'customer_advance'
          OR (jt.source_type = 'reversal' AND EXISTS (
            SELECT 1 FROM journal_transactions orig
             WHERE orig.company_id = jt.company_id
               AND orig.id = jt.reverses_transaction_id
               AND orig.source_type = 'customer_advance'
          ))
        )
        AND EXISTS (
          SELECT 1 FROM accounts ac
           WHERE ac.company_id = jl.company_id
             AND ac.id = jl.account_id
             AND ac.account_type IN ('OtherCurrentLiability', 'CurrentLiability')
             AND ac.code <> '2300'
        )
        AND NOT EXISTS (
          SELECT 1 FROM printing_contracts pc
           WHERE pc.company_id = jl.company_id
             AND pc.liability_account_id = jl.account_id
        )`,
    [companyId, liabilityAcct.id]
  );

  const receipts4 = parseDecimal4(subRes.rows[0]?.receipts || '0');
  const reversedReceipts4 = parseDecimal4(subRes.rows[0]?.reversed_receipts || '0');
  const allocated4 = parseDecimal4(subRes.rows[0]?.allocated || '0');
  const refunded4 = parseDecimal4(subRes.rows[0]?.refunded || '0');
  const subledgerBalance4 = receipts4 - allocated4 - refunded4;

  const grossAlloc4 = parseDecimal4(allocLedgerRes.rows[0]?.gross_alloc || '0');
  const allocReversals4 = parseDecimal4(allocLedgerRes.rows[0]?.reversals || '0');
  const netAllocFromLedger4 = grossAlloc4 - allocReversals4;

  const glBalance4 = parseDecimal4(glRes.rows[0]?.gl_balance || '0');
  const advanceModuleGl4 = parseDecimal4(glRes.rows[0]?.adv_gl_balance || '0');
  const unreclassified4 = parseDecimal4(legacyGlRes.rows[0]?.legacy_balance || '0');
  const variance4 = subledgerBalance4 - advanceModuleGl4;

  const netContractAlloc4 = parseDecimal4(contractAllocRes.rows[0]?.net_contract_alloc || '0');
  const expectedContractLiability4 = parseDecimal4(
    contractSubledgerRes.rows[0]?.expected_contract_liability || '0'
  );
  const forfeitedContract4 = parseDecimal4(contractSubledgerRes.rows[0]?.forfeited_total || '0');
  const earnedContractRevenue4 = parseDecimal4(contractEarnedRes.rows[0]?.earned_revenue || '0');
  const legacyContractLiability4 = parseDecimal4(
    contractSubledgerRes.rows[0]?.legacy_contract_liability || '0'
  );
  const gl2300Balance4 = parseDecimal4(gl2300Res.rows[0]?.gl_2300_balance || '0');
  const impliedContractRetainer4 = netContractAlloc4 - earnedContractRevenue4 - forfeitedContract4;
  const contractVariance4 = impliedContractRetainer4 - expectedContractLiability4;
  const contractLiabilityParityOk =
    netContractAlloc4 >= 0n &&
    expectedContractLiability4 >= 0n &&
    contractVariance4 === 0n;
  const glParityOk = variance4 === 0n && unreclassified4 === 0n;

  return {
    liabilityAccount: liabilityAcct,
    subledger: {
      activeReceipts: toMoneyNumber(receipts4),
      reversedReceipts: toMoneyNumber(reversedReceipts4),
      grossAllocations: toMoneyNumber(grossAlloc4),
      allocationReversals: toMoneyNumber(allocReversals4),
      netAllocations: toMoneyNumber(netAllocFromLedger4),
      netContractAllocations: toMoneyNumber(netContractAlloc4),
      earnedContractRevenue: toMoneyNumber(earnedContractRevenue4),
      forfeitedContractAmount: toMoneyNumber(forfeitedContract4),
      expectedContractLiability: toMoneyNumber(expectedContractLiability4),
      legacyContractLiability: toMoneyNumber(legacyContractLiability4),
      contractLiabilityVariance: toMoneyNumber(contractVariance4),
      contractLiabilityVariance4: formatDecimal4(contractVariance4),
      approvedTransfersCount: Number(xferRes.rows[0]?.approved_count || 0),
      approvedTransfersTotal: toMoneyNumber(parseDecimal4(xferRes.rows[0]?.approved_total || '0')),
      disbursedRefunds: toMoneyNumber(parseDecimal4(rfdRes.rows[0]?.disbursed_total || '0')),
      approvedUndisbursedRefunds: toMoneyNumber(parseDecimal4(rfdRes.rows[0]?.approved_undisbursed || '0')),
      pendingRefundRequests: toMoneyNumber(parseDecimal4(rfdRes.rows[0]?.pending_total || '0')),
      netSubledgerLiability: toMoneyNumber(subledgerBalance4),
      netSubledgerLiability4: formatDecimal4(subledgerBalance4),
    },
    generalLedger: {
      totalAccountBalance: toMoneyNumber(glBalance4),
      totalAccountBalance4: formatDecimal4(glBalance4),
      customerAdvanceModuleBalance: toMoneyNumber(advanceModuleGl4),
      customerAdvanceModuleBalance4: formatDecimal4(advanceModuleGl4),
      unreclassifiedLegacyBalance: toMoneyNumber(unreclassified4),
      unreclassifiedLegacyBalance4: formatDecimal4(unreclassified4),
      gl2300Balance: toMoneyNumber(gl2300Balance4),
      gl2300Balance4: formatDecimal4(gl2300Balance4),
      otherLiabilityActivity: toMoneyNumber(glBalance4 - advanceModuleGl4),
    },
    variance: toMoneyNumber(variance4),
    variance4: formatDecimal4(variance4),
    isReconciled:
      variance4 === 0n &&
      unreclassified4 === 0n &&
      netAllocFromLedger4 === allocated4 &&
      contractLiabilityParityOk,
    allocationParityOk: netAllocFromLedger4 === allocated4,
    contractLiabilityParityOk,
    glParityOk,
  };
}

// ── 9. List All Allocations & Reversals ──────────────────────────────────────
export async function listAllAdvanceAllocations(
  tx: Transaction,
  companyId: number,
  filters: {
    customerId?: number;
    invoiceId?: number;
    contractId?: number;
    destinationType?: AdvanceAllocationDestinationType;
    advanceId?: number;
  } = {},
  scope?: BranchAccessScope
) {
  const conds = ['al.company_id = $1'];
  const params: unknown[] = [companyId];
  pushBranchScopeCondition(conds, params, 'a.receiving_branch_id', scope);
  if (filters.customerId) {
    params.push(filters.customerId);
    conds.push(`al.customer_id = $${params.length}`);
  }
  if (filters.invoiceId) {
    params.push(filters.invoiceId);
    conds.push(`al.invoice_id = $${params.length}`);
  }
  if (filters.contractId) {
    params.push(filters.contractId);
    conds.push(`al.printing_contract_id = $${params.length}`);
  }
  if (filters.destinationType) {
    params.push(filters.destinationType);
    conds.push(`al.destination_type = $${params.length}`);
  }
  if (filters.advanceId) {
    params.push(filters.advanceId);
    conds.push(`al.advance_id = $${params.length}`);
  }
  const res = await tx.query<any>(
    `SELECT al.*, al.amount::text AS amount, al.created_at::text AS created_at,
            a.advance_number, i.invoice_number, i.balance_due::text AS invoice_balance_due, i.status AS invoice_status,
            pc.contract_number, pc.status AS contract_status, pc.remaining_balance::text AS contract_remaining_balance,
            jt.entry_number AS journal_entry_number,
            c.company_name AS customer_name, u.username AS created_by_username
       FROM customer_advance_allocations al
       JOIN customer_advances a ON a.company_id = al.company_id AND a.id = al.advance_id
       LEFT JOIN invoices i ON i.company_id = al.company_id AND i.id = al.invoice_id
       LEFT JOIN printing_contracts pc ON pc.company_id = al.company_id AND pc.id = al.printing_contract_id
       LEFT JOIN journal_transactions jt ON jt.company_id = al.company_id AND jt.id = al.journal_txn_id
       JOIN customers c ON c.company_id = al.company_id AND c.id = al.customer_id
       LEFT JOIN users u ON u.id = al.created_by_user_id
      WHERE ${conds.join(' AND ')}
      ORDER BY al.id DESC`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    advanceId: Number(r.advance_id),
    advanceNumber: r.advance_number,
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    destinationType: (r.destination_type || 'invoice') as AdvanceAllocationDestinationType,
    invoiceId: r.invoice_id ? Number(r.invoice_id) : null,
    invoiceNumber: r.invoice_number || '',
    invoiceStatus: r.invoice_status || '',
    invoiceBalanceDue: r.invoice_balance_due ? toMoneyNumber(parseDecimal4(r.invoice_balance_due)) : 0,
    printingContractId: r.printing_contract_id ? Number(r.printing_contract_id) : null,
    contractNumber: r.contract_number || null,
    contractStatus: r.contract_status || null,
    contractRemainingBalance:
      r.contract_remaining_balance != null ? toMoneyNumber(parseDecimal4(r.contract_remaining_balance)) : null,
    entryType: r.entry_type,
    reversesAllocationId: r.reverses_allocation_id ? Number(r.reverses_allocation_id) : null,
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    amount4: formatDecimal4(parseDecimal4(r.amount)),
    sourceDocType: r.source_doc_type,
    sourceDocId: r.source_doc_id ? Number(r.source_doc_id) : null,
    journalTxnId: r.journal_txn_id ? Number(r.journal_txn_id) : null,
    journalEntryNumber: r.journal_entry_number || null,
    reason: r.reason || null,
    createdByUsername: r.created_by_username || null,
    createdAt: r.created_at,
  }));
}

// ── 10. Form Reference Options (Eligible Quotes, SOs, Open Invoices, Accounts)
export async function getCustomerAdvanceOptions(
  tx: Transaction,
  companyId: number,
  customerId?: number,
  scope?: BranchAccessScope
) {
  const quoteConds = [`q.company_id = $1`, `q.status IN ('accepted', 'converted_to_sales_order')`];
  const soConds = [`so.company_id = $1`, `so.status IN ('confirmed', 'partially_fulfilled')`];
  const invConds = [`i.company_id = $1`, `i.is_sales_receipt = FALSE`, `i.status NOT IN ('draft', 'voided', 'paid')`, `i.balance_due > 0`];
  const docParams: unknown[] = [companyId];
  if (customerId) {
    docParams.push(customerId);
    quoteConds.push(`q.customer_id = $${docParams.length}`);
    soConds.push(`so.customer_id = $${docParams.length}`);
    invConds.push(`i.customer_id = $${docParams.length}`);
  }
  const quoteParams = [...docParams];
  const soParams = [...docParams];
  const invParams = [...docParams];
  pushBranchScopeCondition(quoteConds, quoteParams, 'q.branch_id', scope);
  pushBranchScopeCondition(soConds, soParams, 'so.branch_id', scope);
  pushBranchScopeCondition(invConds, invParams, 'i.branch_id', scope);

  const custConds = [`c.company_id = $1`, `COALESCE(c.is_active, TRUE) = TRUE`];
  const custParams: unknown[] = [companyId];
  if (isBranchRestricted(scope)) {
    if (scope.allowedBranchIds.length === 0) {
      custConds.push('1 = 0');
    } else {
      custParams.push(scope.allowedBranchIds);
      custConds.push(
        `EXISTS (SELECT 1 FROM customer_branches cb WHERE cb.company_id = c.company_id AND cb.customer_id = c.id AND cb.id = ANY($${custParams.length}::bigint[]))`
      );
    }
  }

  const branchConds = [`company_id = $1`];
  const branchParams: unknown[] = [companyId];
  if (customerId) {
    branchParams.push(customerId);
    branchConds.push(`customer_id = $${branchParams.length}`);
  }
  pushBranchScopeCondition(branchConds, branchParams, 'id', scope);

  const [quotes, salesOrders, invoices, accounts, customers, branches] = await Promise.all([
    tx.query<any>(
      `SELECT q.id, q.quote_number, q.customer_id, q.branch_id, q.status, q.total::text AS total,
              c.company_name AS customer_name
         FROM quotes q
         JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
        WHERE ${quoteConds.join(' AND ')}
        ORDER BY q.id DESC LIMIT 200`,
      quoteParams
    ),
    tx.query<any>(
      `SELECT so.id, so.sales_order_number, so.customer_id, so.branch_id, so.status, so.total::text AS total,
              c.company_name AS customer_name
         FROM sales_orders so
         JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
        WHERE ${soConds.join(' AND ')}
        ORDER BY so.id DESC LIMIT 200`,
      soParams
    ),
    tx.query<any>(
      `SELECT i.id, i.invoice_number, i.customer_id, i.branch_id, i.status, i.total::text AS total,
              i.balance_due::text AS balance_due, c.company_name AS customer_name
         FROM invoices i
         JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
        WHERE ${invConds.join(' AND ')}
        ORDER BY i.id DESC LIMIT 200`,
      invParams
    ),
    tx.query<any>(
      `SELECT id, code, name, account_type, bank_kind
         FROM accounts
        WHERE company_id = $1 AND is_active = TRUE AND account_type = 'Bank'
        ORDER BY code ASC, name ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT c.id, c.company_name, COALESCE(c.account_role, 'standalone') AS account_role,
              c.department_code, c.school_parent_customer_id
         FROM customers c
        WHERE ${custConds.join(' AND ')}
        ORDER BY c.company_name ASC LIMIT 500`,
      custParams
    ),
    tx.query<any>(
      `SELECT id, customer_id, branch_name, branch_code
         FROM customer_branches
        WHERE ${branchConds.join(' AND ')}
        ORDER BY customer_id ASC, branch_name ASC LIMIT 500`,
      branchParams
    ),
  ]);

  return {
    customers: customers.rows.map(r => ({
      id: Number(r.id),
      name: r.company_name,
      accountRole: r.account_role,
      departmentCode: r.department_code || null,
      parentSchoolCustomerId: r.school_parent_customer_id ? Number(r.school_parent_customer_id) : null,
    })),
    branches: branches.rows.map(r => ({
      id: Number(r.id),
      customerId: Number(r.customer_id),
      branchName: r.branch_name,
      branchCode: r.branch_code || null,
    })),
    eligibleQuotes: quotes.rows.map(r => ({
      id: Number(r.id),
      quoteNumber: r.quote_number,
      customerId: Number(r.customer_id),
      customerName: r.customer_name,
      branchId: r.branch_id ? Number(r.branch_id) : null,
      status: r.status,
      total: toMoneyNumber(parseDecimal4(r.total)),
    })),
    eligibleSalesOrders: salesOrders.rows.map(r => ({
      id: Number(r.id),
      salesOrderNumber: r.sales_order_number,
      customerId: Number(r.customer_id),
      customerName: r.customer_name,
      branchId: r.branch_id ? Number(r.branch_id) : null,
      status: r.status,
      total: toMoneyNumber(parseDecimal4(r.total)),
    })),
    openInvoices: invoices.rows.map(r => ({
      id: Number(r.id),
      invoiceNumber: r.invoice_number,
      customerId: Number(r.customer_id),
      customerName: r.customer_name,
      branchId: r.branch_id ? Number(r.branch_id) : null,
      status: r.status,
      total: toMoneyNumber(parseDecimal4(r.total)),
      balanceDue: toMoneyNumber(parseDecimal4(r.balance_due)),
    })),
    financialAccounts: accounts.rows.map(r => ({
      id: Number(r.id),
      code: r.code || '',
      name: r.name,
      accountType: r.account_type,
      bankKind: r.bank_kind || 'bank',
    })),
  };
}

// ── 11. Printing Contract Advance Integration (GL 2320 -> GL 2300) ───────────

export interface AllocateAdvanceToContractInput {
  advanceId: number;
  contractId?: number;
  printingContractId?: number;
  amount?: string | number | null;
  purpose?: 'funding' | 'topup' | 'contract_funding' | 'contract_topup';
  sourceDocType?: AdvanceSourceType | null;
  sourceDocId?: number | null;
  reason?: string | null;
  idempotencyKey?: string | null;
}

export async function allocateCustomerAdvanceToContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: AllocateAdvanceToContractInput,
  scope?: BranchAccessScope
) {
  const contractId = Number(input.contractId ?? input.printingContractId);
  if (!Number.isInteger(contractId) || contractId <= 0) {
    throw new AccountingError(400, 'A valid printingContractId is required', 'INVALID_CONTRACT_ID');
  }
  const advanceId = Number(input.advanceId);
  if (!Number.isInteger(advanceId) || advanceId <= 0) {
    throw new AccountingError(400, 'A valid advanceId is required', 'INVALID_ADVANCE_ID');
  }

  const isTopUp = input.purpose === 'topup' || input.purpose === 'contract_topup';
  const allocationPurpose = isTopUp ? 'contract_topup' : 'contract_funding';

  const idem = await checkRouteIdempotency(
    tx,
    companyId,
    'customer_advance_allocate_contract',
    input.idempotencyKey,
    {
      advanceId,
      contractId,
      purpose: allocationPurpose,
      amount: input.amount != null ? formatDecimal4(parseDecimal4(input.amount)) : null,
    }
  );
  if (idem.hit) {
    return { ...(idem.response as any), idempotentReplay: true };
  }

  // 1. Lock & validate the Printing Contract
  const contractRes = await tx.query<{
    id: number;
    contract_number: string;
    school_customer_id: number;
    branch_id: number | null;
    status: string;
    funding_source: string;
    total_prepaid_amount: string;
    remaining_balance: string;
    allocated_amount: string;
    liability_account_id: number;
    deposit_journal_txn_id: number | null;
  }>(
    `SELECT id, contract_number, school_customer_id, branch_id, status, funding_source,
            total_prepaid_amount::text, remaining_balance::text, allocated_amount::text,
            liability_account_id, deposit_journal_txn_id
       FROM printing_contracts
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, contractId]
  );
  if (contractRes.rows.length === 0) {
    throw new AccountingError(404, `Printing contract ${contractId} not found`, 'CONTRACT_NOT_FOUND');
  }
  const contract = contractRes.rows[0];
  assertBranchAllowed(contract.branch_id, scope, 'printing contract');

  if (contract.funding_source === 'legacy_wallet') {
    throw new AccountingError(
      409,
      `Contract ${contract.contract_number} uses legacy wallet funding`,
      'LEGACY_WALLET_CONTRACT'
    );
  }
  if (!isTopUp && contract.status !== 'draft') {
    throw new AccountingError(409, 'Only draft contracts can receive initial funding', 'CONTRACT_NOT_DRAFT');
  }
  if (isTopUp && contract.status !== 'active') {
    throw new AccountingError(409, 'Only active contracts can be topped up', 'CONTRACT_NOT_ACTIVE');
  }

  // 2. Lock & validate the Customer Advance
  const advRes = await tx.query<{
    id: number;
    advance_number: string;
    customer_id: number;
    department_customer_id: number;
    receiving_branch_id: number | null;
    liability_account_id: number;
    reclassified_to_account_id: number | null;
    amount: string;
    allocated_amount: string;
    refunded_amount: string;
    status: string;
  }>(
    `SELECT id, advance_number, customer_id, department_customer_id, receiving_branch_id,
            liability_account_id, reclassified_to_account_id,
            amount::text, allocated_amount::text, refunded_amount::text, status
       FROM customer_advances
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, advanceId]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, `Customer advance ${advanceId} not found`, 'ADVANCE_NOT_FOUND');
  }
  const adv = advRes.rows[0];
  assertBranchAllowed(adv.receiving_branch_id, scope, 'customer advance');

  if (adv.status === 'reversed') {
    throw new AccountingError(409, `Customer advance ${adv.advance_number} is reversed`, 'ADVANCE_REVERSED');
  }
  if (
    Number(adv.customer_id) !== Number(contract.school_customer_id) ||
    Number(adv.department_customer_id) !== Number(contract.school_customer_id)
  ) {
    throw new AccountingError(
      403,
      'Customer advance belongs to a different customer or department account',
      'CUSTOMER_MISMATCH'
    );
  }
  if (
    adv.receiving_branch_id !== null &&
    contract.branch_id !== null &&
    Number(adv.receiving_branch_id) !== Number(contract.branch_id)
  ) {
    throw new AccountingError(
      403,
      `Customer advance ${adv.advance_number} belongs to a different branch than contract ${contract.contract_number}`,
      'BRANCH_OWNERSHIP_MISMATCH'
    );
  }

  // 3. Compute net contract allocations & funding requirement
  const netAllocRes = await tx.query<{ net_alloc: string }>(
    `SELECT COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE -amount END), 0)::text AS net_alloc
       FROM customer_advance_allocations
      WHERE company_id = $1
        AND destination_type = 'printing_contract'
        AND printing_contract_id = $2`,
    [companyId, contractId]
  );
  const netContractAllocated4 = parseDecimal4(netAllocRes.rows[0]?.net_alloc || '0');
  const totalPrepaid4 = parseDecimal4(contract.total_prepaid_amount);
  const currentShortfall4 = totalPrepaid4 > netContractAllocated4 ? totalPrepaid4 - netContractAllocated4 : 0n;

  if (!isTopUp && currentShortfall4 <= 0n) {
    throw new AccountingError(
      409,
      `Contract ${contract.contract_number} is already fully funded (${formatDecimal4(netContractAllocated4)}). Use top-up to add funds.`,
      'CONTRACT_ALREADY_FUNDED'
    );
  }

  const bucketState = await computeAdvanceBuckets(tx, companyId, advanceId);
  const requestedAmt4 =
    input.amount !== undefined && input.amount !== null && String(input.amount).trim() !== ''
      ? parseDecimal4(input.amount)
      : isTopUp
        ? 0n
        : currentShortfall4;

  if (requestedAmt4 <= 0n) {
    throw new AccountingError(400, 'Allocation amount must be greater than zero', 'INVALID_AMOUNT');
  }
  if (!isTopUp && requestedAmt4 > currentShortfall4) {
    throw new AccountingError(
      409,
      `Allocation (${formatDecimal4(requestedAmt4)}) exceeds remaining contract funding requirement (${formatDecimal4(currentShortfall4)})`,
      'OVERALLOCATION_NOT_ALLOWED'
    );
  }
  if (requestedAmt4 > bucketState.refundableBalance4) {
    throw new AccountingError(
      409,
      `Requested allocation (${formatDecimal4(requestedAmt4)}) exceeds available advance balance (${formatDecimal4(bucketState.refundableBalance4)})`,
      'INSUFFICIENT_ADVANCE_BALANCE'
    );
  }

  // Pick source bucket
  let chosenType: AdvanceSourceType | null = input.sourceDocType ?? null;
  let chosenId: number | null = input.sourceDocId ?? null;
  let selectedBucket =
    chosenType !== null
      ? bucketState.buckets.find(b => b.docType === chosenType && (b.docId ?? null) === (chosenId ?? null))
      : bucketState.buckets.find(
          b => b.docType === 'printing_contract' && b.docId === contractId && b.available4 >= requestedAmt4
        ) ||
        bucketState.buckets.find(b => b.docType === 'unallocated' && b.available4 >= requestedAmt4) ||
        bucketState.buckets.find(b => b.available4 >= requestedAmt4);

  if (!selectedBucket || selectedBucket.available4 < requestedAmt4) {
    throw new AccountingError(
      409,
      `No eligible source bucket on ${adv.advance_number} has ${formatDecimal4(requestedAmt4)} available`,
      'INSUFFICIENT_BUCKET_BALANCE'
    );
  }
  chosenType = selectedBucket.docType;
  chosenId = selectedBucket.docId;

  // 4. Reclassify GL 2320 -> Contract Liability (normally 2300)
  const advLiabilityAcctId = Number(adv.reclassified_to_account_id || adv.liability_account_id);
  const contractLiabilityAcctId = Number(contract.liability_account_id);
  const txnDate = todayIsoDate();

  const je = await postJournalEntry(tx, companyId, actor, {
    txnDate,
    description: `${isTopUp ? 'Contract top-up' : 'Contract funding'}: ${adv.advance_number} → ${contract.contract_number}`,
    reference: `${adv.advance_number}/${contract.contract_number}`,
    sourceType: 'customer_advance',
    sourceId: adv.id,
    idempotencyKey: input.idempotencyKey ? `adv-ctr-je-${input.idempotencyKey}` : null,
    lines: [
      {
        accountId: advLiabilityAcctId,
        debit: formatDecimal4(requestedAmt4),
        credit: '0.0000',
        description: `Reclassify customer advance ${adv.advance_number} to contract retainer`,
      },
      {
        accountId: contractLiabilityAcctId,
        debit: '0.0000',
        credit: formatDecimal4(requestedAmt4),
        description: `Unearned retainer liability for ${contract.contract_number}`,
      },
    ],
  });

  // 5. Append-only allocation record
  const allocIns = await tx.query<{ id: number }>(
    `INSERT INTO customer_advance_allocations (
       company_id, advance_id, invoice_id, printing_contract_id, destination_type,
       allocation_purpose, customer_id, entry_type, reverses_allocation_id,
       amount, source_doc_type, source_doc_id, journal_txn_id, idempotency_key,
       reason, created_by_user_id
     ) VALUES ($1, $2, NULL, $3, 'printing_contract', $4, $5, 'allocation', NULL,
               $6::NUMERIC(19,4), $7, $8, $9, $10, $11, $12)
     RETURNING id`,
    [
      companyId,
      advanceId,
      contractId,
      allocationPurpose,
      Number(adv.customer_id),
      formatDecimal4(requestedAmt4),
      chosenType,
      chosenId,
      je.transaction.id,
      input.idempotencyKey ?? null,
      input.reason ?? (isTopUp ? `Contract top-up for ${contract.contract_number}` : `Contract funding for ${contract.contract_number}`),
      actor.userId,
    ]
  );
  const allocationId = Number(allocIns.rows[0].id);

  // 6. Update customer_advances totals & status
  const newAdvAllocated4 = parseDecimal4(adv.allocated_amount) + requestedAmt4;
  const advAmount4 = parseDecimal4(adv.amount);
  const advRefunded4 = parseDecimal4(adv.refunded_amount);
  const nextAdvStatus = deriveAdvanceStatus(advAmount4, newAdvAllocated4, advRefunded4, false);

  await tx.query(
    `UPDATE customer_advances
        SET allocated_amount = $3::NUMERIC(19,4),
            status = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, advanceId, formatDecimal4(newAdvAllocated4), nextAdvStatus]
  );

  // 7. Update printing_contracts funding fields
  const newContractAllocated4 = netContractAllocated4 + requestedAmt4;
  if (isTopUp) {
    await tx.query(
      `UPDATE printing_contracts
          SET total_prepaid_amount = total_prepaid_amount + $3::NUMERIC(19,4),
              remaining_balance = remaining_balance + $3::NUMERIC(19,4),
              unallocated_amount = unallocated_amount + $3::NUMERIC(19,4),
              allocated_amount = $4::NUMERIC(19,4),
              topup_amount = topup_amount + $3::NUMERIC(19,4),
              deposit_journal_txn_id = COALESCE(deposit_journal_txn_id, $5)
        WHERE company_id = $1 AND id = $2`,
      [companyId, contractId, formatDecimal4(requestedAmt4), formatDecimal4(newContractAllocated4), je.transaction.id]
    );
  } else {
    await tx.query(
      `UPDATE printing_contracts
          SET allocated_amount = $3::NUMERIC(19,4),
              deposit_journal_txn_id = COALESCE(deposit_journal_txn_id, $4)
        WHERE company_id = $1 AND id = $2`,
      [companyId, contractId, formatDecimal4(newContractAllocated4), je.transaction.id]
    );
  }

  const remainingContractShortfall4 = isTopUp
    ? 0n
    : totalPrepaid4 > newContractAllocated4
      ? totalPrepaid4 - newContractAllocated4
      : 0n;

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: isTopUp ? 'CUSTOMER_ADVANCE_CONTRACT_TOPUP' : 'CUSTOMER_ADVANCE_CONTRACT_FUNDED',
    tableName: 'customer_advance_allocations',
    recordId: allocationId,
    newValues: {
      advanceId,
      advanceNumber: adv.advance_number,
      contractId,
      contractNumber: contract.contract_number,
      amount: formatDecimal4(requestedAmt4),
      purpose: allocationPurpose,
      journalTxnId: je.transaction.id,
    },
  });

  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId,
    customerId: Number(adv.customer_id),
    eventType: 'contract_allocated',
    amount4: requestedAmt4,
    previousAvailable4: advAmount4 - (newAdvAllocated4 - requestedAmt4) - advRefunded4,
    resultingAvailable4: advAmount4 - newAdvAllocated4 - advRefunded4,
    relatedDocType: 'printing_contract',
    relatedDocId: contractId,
    relatedDocNumber: contract.contract_number,
    journalTxnId: je.transaction.id,
    actor,
    reason: input.reason?.trim() || `Contract ${contract.contract_number} (${allocationPurpose})`,
    metadata: { allocationId, purpose: allocationPurpose },
  });

  const result = {
    allocationId,
    advanceId,
    advanceNumber: adv.advance_number,
    contractId,
    printingContractId: contractId,
    contractNumber: contract.contract_number,
    purpose: allocationPurpose,
    amount: formatDecimal4(requestedAmt4),
    remainingContractShortfall: formatDecimal4(remainingContractShortfall4),
    remainingAdvanceBalance: toMoneyNumber(advAmount4 - newAdvAllocated4 - advRefunded4),
    journalTransactionId: je.transaction.id,
    idempotentReplay: false,
  };

  await saveRouteIdempotency(
    tx,
    companyId,
    'customer_advance_allocate_contract',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    result,
    actor.userId
  );

  return result;
}

export async function releaseContractAdvanceAllocations(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  releaseAmount4: bigint,
  input: {
    reason: string;
    createRefundRequest?: boolean;
    idempotencyPrefix?: string;
  },
  scope?: BranchAccessScope
): Promise<{
  releasedTotal4: bigint;
  journalTransactionId: number | null;
  createdRefundRequests: Array<{ id: number; refundNumber: string; advanceId: number; amount: number }>;
}> {
  if (releaseAmount4 <= 0n) {
    return { releasedTotal4: 0n, journalTransactionId: null, createdRefundRequests: [] };
  }

  const contractRes = await tx.query<{
    id: number;
    contract_number: string;
    branch_id: number | null;
    liability_account_id: number;
  }>(
    `SELECT id, contract_number, branch_id, liability_account_id
       FROM printing_contracts
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, contractId]
  );
  if (contractRes.rows.length === 0) {
    throw new AccountingError(404, `Printing contract ${contractId} not found`, 'CONTRACT_NOT_FOUND');
  }
  const contract = contractRes.rows[0];
  assertBranchAllowed(contract.branch_id, scope, 'printing contract');

  const allocRows = await tx.query<{
    id: number;
    advance_id: number;
    allocation_purpose: string | null;
    amount: string;
    source_doc_type: AdvanceSourceType;
    source_doc_id: number | null;
    reversed_amount: string;
    reversal_count: string;
  }>(
    `SELECT al.id, al.advance_id, al.allocation_purpose, al.amount::text, al.source_doc_type, al.source_doc_id,
            COALESCE((
              SELECT SUM(rev.amount)
                FROM customer_advance_allocations rev
               WHERE rev.company_id = al.company_id
                 AND rev.reverses_allocation_id = al.id
            ), 0)::text AS reversed_amount,
            COALESCE((
              SELECT COUNT(*)
                FROM customer_advance_allocations rev
               WHERE rev.company_id = al.company_id
                 AND rev.reverses_allocation_id = al.id
            ), 0)::text AS reversal_count
       FROM customer_advance_allocations al
      WHERE al.company_id = $1
        AND al.destination_type = 'printing_contract'
        AND al.printing_contract_id = $2
        AND al.entry_type = 'allocation'
      ORDER BY al.id DESC`,
    [companyId, contractId]
  );

  // Lock all referenced advances in deterministic ID order to avoid deadlocks
  const distinctAdvIds = Array.from(
    new Set(allocRows.rows.map(r => Number(r.advance_id)))
  ).sort((a, b) => a - b);
  const lockedAdvances = new Map<
    number,
    {
      id: number;
      advance_number: string;
      customer_id: number;
      receiving_branch_id: number | null;
      liability_account_id: number;
      reclassified_to_account_id: number | null;
      amount: string;
      allocated_amount: string;
      refunded_amount: string;
      status: string;
    }
  >();
  for (const advId of distinctAdvIds) {
    const advRes = await tx.query<any>(
      `SELECT id, advance_number, customer_id, receiving_branch_id,
              liability_account_id, reclassified_to_account_id,
              amount::text, allocated_amount::text, refunded_amount::text, status
         FROM customer_advances
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [companyId, advId]
    );
    if (advRes.rows.length > 0) {
      const adv = advRes.rows[0];
      assertBranchAllowed(adv.receiving_branch_id, scope, 'customer advance');
      lockedAdvances.set(advId, adv);
    }
  }

  let remainingToRelease4 = releaseAmount4;
  let releasedTotal4 = 0n;
  let lastJournalId: number | null = null;
  const releasedByAdvance = new Map<number, bigint>();
  const txnDate = todayIsoDate();

  for (const al of allocRows.rows) {
    if (remainingToRelease4 <= 0n) break;
    // Respect uq_cust_adv_alloc_reversal_once: skip allocation rows already reversed
    if (Number(al.reversal_count) > 0) continue;
    const orig4 = parseDecimal4(al.amount);
    const prevRev4 = parseDecimal4(al.reversed_amount);
    const unreversed4 = orig4 - prevRev4;
    if (unreversed4 <= 0n) continue;

    const revAmt4 = unreversed4 <= remainingToRelease4 ? unreversed4 : remainingToRelease4;
    const adv = lockedAdvances.get(Number(al.advance_id));
    if (!adv) {
      throw new AccountingError(404, `Customer advance ${al.advance_id} not found`, 'ADVANCE_NOT_FOUND');
    }
    const advLiabilityAcctId = Number(adv.reclassified_to_account_id || adv.liability_account_id);
    const purposeToRecord =
      al.allocation_purpose === 'contract_topup' ? 'contract_topup' : 'contract_funding';

    const je = await postJournalEntry(tx, companyId, actor, {
      txnDate,
      description: `Release contract retainer ${contract.contract_number} back to ${adv.advance_number}: ${input.reason}`,
      reference: `${contract.contract_number}/${adv.advance_number}`,
      sourceType: 'customer_advance',
      sourceId: adv.id,
      idempotencyKey: input.idempotencyPrefix ? `${input.idempotencyPrefix}-je-${al.id}` : null,
      lines: [
        {
          accountId: Number(contract.liability_account_id),
          debit: formatDecimal4(revAmt4),
          credit: '0.0000',
          description: `Release unearned retainer on ${contract.contract_number}`,
        },
        {
          accountId: advLiabilityAcctId,
          debit: '0.0000',
          credit: formatDecimal4(revAmt4),
          description: `Restore Customer Advances Liability for ${adv.advance_number}`,
        },
      ],
    });
    lastJournalId = je.transaction.id;

    await tx.query(
      `INSERT INTO customer_advance_allocations (
         company_id, advance_id, invoice_id, printing_contract_id, destination_type,
         allocation_purpose, customer_id, entry_type, reverses_allocation_id,
         amount, source_doc_type, source_doc_id, journal_txn_id, idempotency_key,
         reason, created_by_user_id
       ) VALUES ($1, $2, NULL, $3, 'printing_contract', $4, $5, 'reversal', $6,
                 $7::NUMERIC(19,4), $8, $9, $10, $11, $12, $13)`,
      [
        companyId,
        Number(al.advance_id),
        contractId,
        purposeToRecord,
        Number(adv.customer_id),
        Number(al.id),
        formatDecimal4(revAmt4),
        al.source_doc_type,
        al.source_doc_id,
        je.transaction.id,
        input.idempotencyPrefix ? `${input.idempotencyPrefix}-rev-${al.id}` : null,
        input.reason,
        actor.userId,
      ]
    );

    const advAmt4 = parseDecimal4(adv.amount);
    const nextAlloc4 = parseDecimal4(adv.allocated_amount) - revAmt4;
    const clampedAlloc4 = nextAlloc4 > 0n ? nextAlloc4 : 0n;
    const advRef4 = parseDecimal4(adv.refunded_amount);
    const nextStatus = deriveAdvanceStatus(advAmt4, clampedAlloc4, advRef4, adv.status === 'reversed');

    await tx.query(
      `UPDATE customer_advances
          SET allocated_amount = $3::NUMERIC(19,4),
              status = $4
        WHERE company_id = $1 AND id = $2`,
      [companyId, adv.id, formatDecimal4(clampedAlloc4), nextStatus]
    );
    adv.allocated_amount = formatDecimal4(clampedAlloc4);
    adv.status = nextStatus;

    releasedByAdvance.set(adv.id, (releasedByAdvance.get(adv.id) ?? 0n) + revAmt4);
    releasedTotal4 += revAmt4;
    remainingToRelease4 -= revAmt4;

    await writeAdvanceAuditEvent(tx, {
      companyId,
      advanceId: Number(adv.id),
      customerId: Number(adv.customer_id),
      eventType: 'contract_released',
      amount4: revAmt4,
      previousAvailable4: advAmt4 - (clampedAlloc4 + revAmt4) - advRef4,
      resultingAvailable4: advAmt4 - clampedAlloc4 - advRef4,
      relatedDocType: 'printing_contract',
      relatedDocId: contractId,
      relatedDocNumber: contract.contract_number,
      journalTxnId: je.transaction.id,
      actor,
      reason: input.reason,
      metadata: { reversesAllocationId: Number(al.id) },
    });
  }

  if (releasedTotal4 !== releaseAmount4) {
    throw new AccountingError(
      409,
      `Contract ${contract.contract_number} cannot release ${formatDecimal4(releaseAmount4)}: only ${formatDecimal4(releasedTotal4)} in unreversed Customer Advance allocations is available.`,
      'CONTRACT_RELEASE_EXCEEDS_ALLOCATIONS'
    );
  }

  const createdRefundRequests: Array<{ id: number; refundNumber: string; advanceId: number; amount: number }> = [];
  if (input.createRefundRequest) {
    for (const [advId, amt4] of releasedByAdvance.entries()) {
      const rfd = await requestAdvanceRefund(
        tx,
        companyId,
        actor,
        {
          advanceId: advId,
          amount: formatDecimal4(amt4),
          reason: `Contract ${contract.contract_number} cancellation: ${input.reason}`,
          idempotencyKey: input.idempotencyPrefix
            ? `${input.idempotencyPrefix}-refund-req-${advId}`
            : `contract-release-${contractId}-refund-req-${advId}`,
        },
        scope
      );
      createdRefundRequests.push({
        id: rfd.id,
        refundNumber: rfd.refundNumber,
        advanceId: advId,
        amount: toMoneyNumber(amt4),
      });
    }
  }

  return {
    releasedTotal4,
    journalTransactionId: lastJournalId,
    createdRefundRequests,
  };
}

export async function getEligibleAdvancesForContract(
  tx: Transaction,
  companyId: number,
  contractId: number,
  scope?: BranchAccessScope
) {
  const cRes = await tx.query<{
    id: number;
    school_customer_id: number;
    branch_id: number | null;
  }>(
    `SELECT id, school_customer_id, branch_id
       FROM printing_contracts
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId]
  );
  if (cRes.rows.length === 0) {
    throw new AccountingError(404, `Printing contract ${contractId} not found`, 'CONTRACT_NOT_FOUND');
  }
  const c = cRes.rows[0];
  assertBranchAllowed(c.branch_id, scope, 'printing contract');

  const advs = await listCustomerAdvances(
    tx,
    companyId,
    { customerId: Number(c.school_customer_id) },
    scope
  );

  return advs
    .filter(a => a.status !== 'reversed')
    .map(a => {
      const eligible = a.refundableBalance > 0;
      return {
        ...a,
        eligible,
        ineligibilityReason: eligible ? null : 'No unallocated/unreserved balance available',
      };
    });
}

export async function listContractAdvanceAllocations(
  tx: Transaction,
  companyId: number,
  contractId: number,
  scope?: BranchAccessScope
) {
  return listAllAdvanceAllocations(
    tx,
    companyId,
    { contractId, destinationType: 'printing_contract' },
    scope
  );
}

export async function getContractAdvanceFundingSummary(
  tx: Transaction,
  companyId: number,
  contractId: number,
  scope?: BranchAccessScope
) {
  const cRes = await tx.query<{
    id: number;
    contract_number: string;
    branch_id: number | null;
    status: string;
    funding_source: string;
    total_prepaid_amount: string;
    remaining_balance: string;
    topup_amount: string;
    released_to_advance_amount: string;
    forfeited_amount: string;
    deposit_journal_txn_id: number | null;
  }>(
    `SELECT id, contract_number, branch_id, status, funding_source,
            total_prepaid_amount::text, remaining_balance::text,
            COALESCE(topup_amount, 0)::text AS topup_amount,
            COALESCE(released_to_advance_amount, 0)::text AS released_to_advance_amount,
            COALESCE(forfeited_amount, 0)::text AS forfeited_amount,
            deposit_journal_txn_id
       FROM printing_contracts
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId]
  );
  if (cRes.rows.length === 0) {
    throw new AccountingError(404, `Printing contract ${contractId} not found`, 'CONTRACT_NOT_FOUND');
  }
  const c = cRes.rows[0];
  assertBranchAllowed(c.branch_id, scope, 'printing contract');
  const allocRes = await tx.query<{
    gross_alloc: string;
    reversed_alloc: string;
    net_alloc: string;
  }>(
    `SELECT COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE 0 END), 0)::text AS gross_alloc,
            COALESCE(SUM(CASE WHEN entry_type = 'reversal' THEN amount ELSE 0 END), 0)::text AS reversed_alloc,
            COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE -amount END), 0)::text AS net_alloc
       FROM customer_advance_allocations
      WHERE company_id = $1 AND destination_type = 'printing_contract' AND printing_contract_id = $2`,
    [companyId, contractId]
  );
  const earnedRes = await tx.query<{ earned: string }>(
    `SELECT COALESCE(SUM(agreed_amount), 0)::NUMERIC(19,4)::text AS earned
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2 AND status = 'completed'`,
    [companyId, contractId]
  );
  const grossAllocated4 = parseDecimal4(allocRes.rows[0]?.gross_alloc || '0');
  const reversedAllocated4 = parseDecimal4(allocRes.rows[0]?.reversed_alloc || '0');
  const netAllocated4 = parseDecimal4(allocRes.rows[0]?.net_alloc || '0');
  const totalPrepaid4 = parseDecimal4(c.total_prepaid_amount);
  const remaining4 = parseDecimal4(c.remaining_balance);
  const earned4 = parseDecimal4(earnedRes.rows[0]?.earned || '0');
  const forfeited4 = parseDecimal4(c.forfeited_amount);
  const shortfall4 = totalPrepaid4 > netAllocated4 ? totalPrepaid4 - netAllocated4 : 0n;
  const overfunded4 = netAllocated4 > totalPrepaid4 ? netAllocated4 - totalPrepaid4 : 0n;
  const expectedRemaining4 =
    c.status === 'cancelled' || c.status === 'voided'
      ? 0n
      : c.status === 'draft'
        ? netAllocated4
        : c.deposit_journal_txn_id != null
          ? netAllocated4 - earned4 - forfeited4
          : remaining4;
  const contractLiabilityMatchesLedger =
    c.funding_source === 'legacy_wallet' ||
    (c.status === 'draft' ? true : expectedRemaining4 === remaining4);

  return {
    contractId: Number(c.id),
    contractNumber: c.contract_number,
    fundingSource: c.funding_source,
    totalPrepaidAmount: toMoneyNumber(totalPrepaid4),
    grossAllocated: toMoneyNumber(grossAllocated4),
    reversedAllocated: toMoneyNumber(reversedAllocated4),
    netAllocated: toMoneyNumber(netAllocated4),
    topUpAmount: toMoneyNumber(parseDecimal4(c.topup_amount)),
    releasedToAdvanceAmount: toMoneyNumber(parseDecimal4(c.released_to_advance_amount)),
    forfeitedAmount: toMoneyNumber(forfeited4),
    earnedRevenue: toMoneyNumber(earned4),
    remainingUnearnedLiability: toMoneyNumber(remaining4),
    shortfall: toMoneyNumber(shortfall4),
    overfundedAmount: toMoneyNumber(overfunded4),
    contractLiabilityMatchesLedger,
  };
}

// ── 12. Audit History, Controlled Allocation Reversal & Reallocation ─────────
export async function listAdvanceAuditEvents(
  tx: Transaction,
  companyId: number,
  advanceId: number,
  scope?: BranchAccessScope
) {
  if (scope !== undefined) {
    const chk = await tx.query<{ receiving_branch_id: number | null }>(
      `SELECT receiving_branch_id FROM customer_advances WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, advanceId]
    );
    if (chk.rows.length === 0) {
      throw new AccountingError(404, `Customer advance ${advanceId} not found`, 'ADVANCE_NOT_FOUND');
    }
    assertBranchAllowed(chk.rows[0].receiving_branch_id, scope, 'customer advance');
  }

  const res = await tx.query<any>(
    `SELECT e.id, e.advance_id, e.customer_id, e.event_type,
            e.amount::text AS amount,
            e.previous_available_balance::text AS previous_available_balance,
            e.resulting_available_balance::text AS resulting_available_balance,
            e.related_doc_type, e.related_doc_id, e.related_doc_number,
            e.journal_txn_id, jt.entry_number AS journal_entry_number,
            e.actor_user_id, e.actor_username, e.reason, e.metadata,
            e.created_at::text AS created_at
       FROM customer_advance_audit_events e
       LEFT JOIN journal_transactions jt ON jt.company_id = e.company_id AND jt.id = e.journal_txn_id
      WHERE e.company_id = $1 AND e.advance_id = $2
      ORDER BY e.created_at ASC, e.id ASC`,
    [companyId, advanceId]
  );

  return res.rows.map(r => ({
    id: Number(r.id),
    advanceId: Number(r.advance_id),
    customerId: Number(r.customer_id),
    eventType: r.event_type as AdvanceAuditEventType,
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    previousAvailableBalance:
      r.previous_available_balance !== null ? toMoneyNumber(parseDecimal4(r.previous_available_balance)) : null,
    resultingAvailableBalance:
      r.resulting_available_balance !== null ? toMoneyNumber(parseDecimal4(r.resulting_available_balance)) : null,
    relatedDocType: r.related_doc_type || null,
    relatedDocId: r.related_doc_id ? Number(r.related_doc_id) : null,
    relatedDocNumber: r.related_doc_number || null,
    journalTxnId: r.journal_txn_id ? Number(r.journal_txn_id) : null,
    journalEntryNumber: r.journal_entry_number || null,
    actorUserId: r.actor_user_id ? Number(r.actor_user_id) : null,
    actorUsername: r.actor_username || null,
    reason: r.reason || null,
    metadata: r.metadata || null,
    createdAt: r.created_at,
  }));
}

/**
 * Reverses a single active invoice allocation, posting a reversing journal entry
 * (Dr AR / Cr Customer Advances Liability 2320), preserving the original allocation
 * row, restoring the advance's available balance without duplicating cash receipts,
 * restoring the invoice balance, and logging an immutable audit event.
 */
export async function reverseAdvanceAllocation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    allocationId: number;
    reason: string;
    idempotencyKey?: string | null;
  },
  scope?: BranchAccessScope
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'Reversal reason is required', 'REASON_REQUIRED');
  }

  const idemPayload = { allocationId: Number(input.allocationId), reason: cleanReason };
  const idem = await checkRouteIdempotency<any>(
    tx,
    companyId,
    'customer_advance_alloc_reverse',
    input.idempotencyKey,
    idemPayload
  );
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  const alRes = await tx.query<any>(
    `SELECT * FROM customer_advance_allocations
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, Number(input.allocationId)]
  );
  if (alRes.rows.length === 0) {
    throw new AccountingError(404, `Allocation ${input.allocationId} not found`, 'ALLOCATION_NOT_FOUND');
  }
  const al = alRes.rows[0];
  if (al.entry_type !== 'allocation') {
    throw new AccountingError(409, 'Only active allocation entries can be reversed', 'INVALID_ALLOCATION_ENTRY');
  }
  if ((al.destination_type || 'invoice') !== 'invoice' || !al.invoice_id) {
    throw new AccountingError(
      409,
      'Contract allocations must be released through the printing contract release workflow.',
      'CONTRACT_ALLOCATION_USE_RELEASE'
    );
  }

  const alreadyRev = await tx.query<{ id: number }>(
    `SELECT id FROM customer_advance_allocations
      WHERE company_id = $1 AND reverses_allocation_id = $2
      LIMIT 1`,
    [companyId, Number(al.id)]
  );
  if (alreadyRev.rows.length > 0) {
    throw new AccountingError(409, `Allocation ${al.id} has already been reversed`, 'ALREADY_REVERSED');
  }

  const advRes = await tx.query<any>(
    `SELECT * FROM customer_advances WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(al.advance_id)]
  );
  if (advRes.rows.length === 0) {
    throw new AccountingError(404, 'Parent customer advance not found', 'ADVANCE_NOT_FOUND');
  }
  const adv = advRes.rows[0];
  assertBranchAllowed(adv.receiving_branch_id, scope, 'customer advance');

  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    branch_id: number | null;
    status: string;
    total: string;
    amount_paid: string;
    balance_due: string;
    deposit_applied_amount: string;
  }>(
    `SELECT id, invoice_number, branch_id, status,
            total::text, amount_paid::text, balance_due::text,
            COALESCE(deposit_applied_amount, 0)::text AS deposit_applied_amount
       FROM invoices
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, Number(al.invoice_id)]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Linked invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  assertBranchAllowed(inv.branch_id, scope, 'invoice');

  const amt4 = parseDecimal4(al.amount);
  let revJeId: number;
  if (al.journal_txn_id) {
    const revJe = await reverseJournalEntry(tx, companyId, actor, Number(al.journal_txn_id), {
      reason: `Reverse advance ${adv.advance_number} allocation on ${inv.invoice_number}: ${cleanReason}`,
      idempotencyKey: `rev-adv-alloc-${companyId}-${al.id}`,
    });
    revJeId = revJe.reversal.id;
  } else {
    const ctx = await resolveCommercialContext(tx, companyId, actor);
    const posted = await postJournalEntry(tx, companyId, actor, {
      txnDate: todayIsoDate(),
      description: `Reverse advance ${adv.advance_number} allocation on ${inv.invoice_number}`,
      reference: inv.invoice_number,
      sourceType: 'customer_advance',
      sourceId: Number(adv.id),
      idempotencyKey: `rev-adv-alloc-je-${companyId}-${al.id}`,
      lines: [
        { accountId: ctx.ar1100, debit: formatDecimal4(amt4), credit: '0.0000', partyType: 'customer', partyId: Number(adv.customer_id) },
        { accountId: Number(adv.reclassified_to_account_id || adv.liability_account_id), debit: '0.0000', credit: formatDecimal4(amt4), partyType: 'customer', partyId: Number(adv.customer_id) },
      ],
    });
    revJeId = posted.transaction.id;
  }

  const revIns = await tx.query<{ id: number }>(
    `INSERT INTO customer_advance_allocations (
       company_id, advance_id, invoice_id, customer_id, entry_type,
       reverses_allocation_id, amount, source_doc_type, source_doc_id,
       journal_txn_id, idempotency_key, reason, created_by_user_id
     ) VALUES (
       $1, $2, $3, $4, 'reversal',
       $5, $6::NUMERIC(19,4), $7, $8,
       $9, $10, $11, $12
     ) RETURNING id`,
    [
      companyId,
      Number(adv.id),
      Number(inv.id),
      Number(adv.customer_id),
      Number(al.id),
      formatDecimal4(amt4),
      al.source_doc_type,
      al.source_doc_id ? Number(al.source_doc_id) : null,
      revJeId,
      input.idempotencyKey ? `${String(input.idempotencyKey).trim().slice(0, 100)}:rev` : null,
      cleanReason,
      actor.userId,
    ]
  );
  const reversalId = Number(revIns.rows[0].id);

  const prevAlloc4 = parseDecimal4(adv.allocated_amount);
  const advAmount4 = parseDecimal4(adv.amount);
  const advRefunded4 = parseDecimal4(adv.refunded_amount);
  const nextAlloc4 = prevAlloc4 >= amt4 ? prevAlloc4 - amt4 : 0n;
  const nextStatus = deriveAdvanceStatus(advAmount4, nextAlloc4, advRefunded4, adv.status === 'reversed');

  await tx.query(
    `UPDATE customer_advances
        SET allocated_amount = $3::NUMERIC(19,4),
            status = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(adv.id), formatDecimal4(nextAlloc4), nextStatus]
  );

  const invPaid4 = parseDecimal4(inv.amount_paid);
  const invBal4 = parseDecimal4(inv.balance_due);
  const invDep4 = parseDecimal4(inv.deposit_applied_amount);
  const nextInvPaid4 = invPaid4 >= amt4 ? invPaid4 - amt4 : 0n;
  const nextInvBal4 = invBal4 + amt4;
  const nextInvDep4 = invDep4 >= amt4 ? invDep4 - amt4 : 0n;
  const nextInvStatus =
    inv.status === 'voided' || inv.status === 'draft'
      ? inv.status
      : nextInvPaid4 === 0n
        ? 'sent'
        : nextInvBal4 === 0n
          ? 'paid'
          : 'partial';

  await tx.query(
    `UPDATE invoices
        SET amount_paid = $3::NUMERIC(19,4),
            balance_due = $4::NUMERIC(19,4),
            deposit_applied_amount = $5::NUMERIC(19,4),
            status = $6
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      Number(inv.id),
      formatDecimal4(nextInvPaid4),
      formatDecimal4(nextInvBal4),
      formatDecimal4(nextInvDep4),
      nextInvStatus,
    ]
  );

  await recalculateCustomerBalance(tx, companyId, Number(adv.customer_id));

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_ADVANCE_ALLOCATION_REVERSED',
    tableName: 'customer_advance_allocations',
    recordId: reversalId,
    newValues: {
      reversesAllocationId: Number(al.id),
      advanceId: Number(adv.id),
      advanceNumber: adv.advance_number,
      invoiceId: Number(inv.id),
      invoiceNumber: inv.invoice_number,
      amount: formatDecimal4(amt4),
      journalTxnId: revJeId,
      reason: cleanReason,
    },
  });

  await writeAdvanceAuditEvent(tx, {
    companyId,
    advanceId: Number(adv.id),
    customerId: Number(adv.customer_id),
    eventType: 'allocation_reversed',
    amount4: amt4,
    previousAvailable4: advAmount4 - prevAlloc4 - advRefunded4,
    resultingAvailable4: advAmount4 - nextAlloc4 - advRefunded4,
    relatedDocType: 'invoice',
    relatedDocId: Number(inv.id),
    relatedDocNumber: inv.invoice_number,
    journalTxnId: revJeId,
    actor,
    reason: cleanReason,
    metadata: {
      reversesAllocationId: Number(al.id),
      reversalId,
      newInvoiceStatus: nextInvStatus,
      newInvoiceBalanceDue: formatDecimal4(nextInvBal4),
    },
  });

  const result = {
    reversalId,
    reversedAllocationId: Number(al.id),
    advanceId: Number(adv.id),
    advanceNumber: adv.advance_number,
    invoiceId: Number(inv.id),
    invoiceNumber: inv.invoice_number,
    restoredAmount: toMoneyNumber(amt4),
    availableBalance: toMoneyNumber(advAmount4 - nextAlloc4 - advRefunded4),
    advanceStatus: nextStatus,
    invoiceStatus: nextInvStatus,
    invoiceBalanceDue: toMoneyNumber(nextInvBal4),
    reversalJournalTxnId: revJeId,
  };

  await saveRouteIdempotency(
    tx,
    companyId,
    'customer_advance_alloc_reverse',
    input.idempotencyKey,
    idem.payloadHash,
    200,
    result,
    actor.userId
  );
  return result;
}

/**
 * Controlled reallocation: atomically reverses an active invoice allocation on an advance
 * and applies the restored balance to one or more eligible target invoices of the same customer.
 */
export async function reallocateCustomerAdvance(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    advanceId: number;
    reverseAllocationId: number;
    allocations: Array<{ invoiceId: number; amount: string | number }>;
    reason: string;
    idempotencyKey?: string | null;
  },
  scope?: BranchAccessScope
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'Reallocation reason is required', 'REASON_REQUIRED');
  }
  if (!Array.isArray(input.allocations) || input.allocations.length === 0) {
    throw new AccountingError(400, 'At least one target invoice allocation is required', 'EMPTY_ALLOCATIONS');
  }

  const alChk = await tx.query<{ advance_id: number; invoice_id: number | null }>(
    `SELECT advance_id, invoice_id FROM customer_advance_allocations WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, Number(input.reverseAllocationId)]
  );
  if (alChk.rows.length === 0) {
    throw new AccountingError(404, `Allocation ${input.reverseAllocationId} not found`, 'ALLOCATION_NOT_FOUND');
  }
  if (Number(alChk.rows[0].advance_id) !== Number(input.advanceId)) {
    throw new AccountingError(409, 'Allocation does not belong to the specified customer advance', 'ALLOCATION_ADVANCE_MISMATCH');
  }

  const reversed = await reverseAdvanceAllocation(
    tx,
    companyId,
    actor,
    {
      allocationId: Number(input.reverseAllocationId),
      reason: `Reallocation: ${cleanReason}`,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:rev` : null,
    },
    scope
  );

  const reallocated = await allocateCustomerAdvance(
    tx,
    companyId,
    actor,
    {
      advanceId: Number(input.advanceId),
      allocations: input.allocations,
      reason: `Reallocated from ${reversed.invoiceNumber}: ${cleanReason}`,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:alloc` : null,
    },
    scope
  );

  const isReplay = Boolean(reversed.idempotentReplay && reallocated.idempotentReplay);
  if (!isReplay) {
    const advAfter = await getCustomerAdvanceDetails(tx, companyId, Number(input.advanceId), scope);
    await writeAdvanceAuditEvent(tx, {
      companyId,
      advanceId: Number(input.advanceId),
      customerId: advAfter.advance.customerId,
      eventType: 'reallocation',
      amount4: parseDecimal4(reallocated.allocatedTotal),
      previousAvailable4: parseDecimal4(reversed.availableBalance),
      resultingAvailable4: parseDecimal4(reallocated.remainingAdvanceBalance),
      relatedDocType: 'invoice',
      relatedDocId: reallocated.allocations[0]?.invoiceId ?? null,
      relatedDocNumber: reallocated.allocations.map((a: any) => a.invoiceNumber).join(', '),
      journalTxnId: reallocated.allocations[0]?.journalTxnId ?? null,
      actor,
      reason: cleanReason,
      metadata: {
        reversedAllocationId: reversed.reversedAllocationId,
        fromInvoiceNumber: reversed.invoiceNumber,
        reversalJournalTxnId: reversed.reversalJournalTxnId,
        newAllocations: reallocated.allocations,
      },
    });
  }

  return isReplay ? { reversed, reallocated, idempotentReplay: true } : { reversed, reallocated };
}

// ── 13. Customer Account Integration Summary ─────────────────────────────────
export async function getCustomerAdvanceSummaryForCustomer(
  tx: Transaction,
  companyId: number,
  customerId: number,
  scope?: BranchAccessScope
) {
  const advances = await listCustomerAdvances(tx, companyId, { customerId }, scope);
  const allocations = await listAllAdvanceAllocations(tx, companyId, { customerId }, scope);

  let totalReceived4 = 0n;
  let totalAllocated4 = 0n;
  let totalRefunded4 = 0n;
  let totalReservedRefund4 = 0n;
  for (const a of advances) {
    if (a.status === 'reversed') continue;
    totalReceived4 += parseDecimal4(a.amount4);
    totalAllocated4 += parseDecimal4(a.allocatedAmount4);
    totalRefunded4 += parseDecimal4(a.refundedAmount4);
    totalReservedRefund4 += parseDecimal4(a.reservedRefundAmount);
  }
  const availableBalance4 = totalReceived4 - totalAllocated4 - totalRefunded4;

  // Separate ordinary invoice overpayments / unapplied customer payments so users never confuse the two
  const unappliedPayRes = await tx.query<{ amt: string; cnt: string }>(
    `SELECT COALESCE(SUM(p.amount - COALESCE(alloc.alloc_sum, 0)), 0)::NUMERIC(19,4)::text AS amt,
            COUNT(*)::text AS cnt
       FROM payments p
       LEFT JOIN (
         SELECT payment_id, SUM(amount) AS alloc_sum
           FROM payment_allocations
          WHERE company_id = $1
            AND reversed_at IS NULL
          GROUP BY payment_id
       ) alloc ON alloc.payment_id = p.id
      WHERE p.company_id = $1
        AND p.customer_id = $2
        AND p.is_voided = FALSE
        AND (p.amount - COALESCE(alloc.alloc_sum, 0)) > 0`,
    [companyId, customerId]
  );

  return {
    customerId,
    summary: {
      activeCount: advances.filter(a => a.status !== 'reversed').length,
      totalReceived: toMoneyNumber(totalReceived4),
      totalAllocated: toMoneyNumber(totalAllocated4),
      totalRefunded: toMoneyNumber(totalRefunded4),
      availableBalance: toMoneyNumber(availableBalance4),
      reservedForPendingRefunds: toMoneyNumber(totalReservedRefund4),
      ordinaryUnappliedPaymentsCount: Number(unappliedPayRes.rows[0]?.cnt || 0),
      ordinaryUnappliedPaymentsTotal: toMoneyNumber(parseDecimal4(unappliedPayRes.rows[0]?.amt || '0')),
    },
    advances,
    allocations,
  };
}

// ── 14. Customer Advances Reporting Suite (10 Reconciled Reports) ────────────
export async function getCustomerAdvanceReport(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  reportType: AdvanceReportType,
  filters: {
    startDate?: string;
    endDate?: string;
    customerId?: number;
    status?: string;
    paymentMethod?: string;
    depositToAccountId?: number;
    allocationStatus?: string;
  } = {},
  scope?: BranchAccessScope
) {
  const validReports: AdvanceReportType[] = [
    'register',
    'available',
    'partially_allocated',
    'fully_allocated',
    'allocation_history',
    'refunds',
    'liability_summary',
    'ageing',
    'customer_balances',
    'invoice_reconciliation',
  ];
  if (!validReports.includes(reportType)) {
    throw new AccountingError(400, `Unknown report type: ${reportType}`, 'INVALID_REPORT_TYPE');
  }

  const reconciliation = !isBranchRestricted(scope)
    ? await getCustomerAdvancesReconciliation(tx, companyId, actor, scope)
    : null;

  const baseAdvances = await listCustomerAdvances(tx, companyId, filters, scope);
  const asOfDate = filters.endDate ? assertIsoDate(filters.endDate, 'endDate') : todayIsoDate();
  const asOfMs = new Date(`${asOfDate}T00:00:00Z`).getTime();

  const summaryOf = (list: AdvanceRecord[]) => {
    let totalReceived4 = 0n;
    let totalAllocated4 = 0n;
    let totalRefunded4 = 0n;
    let totalAvailable4 = 0n;
    for (const a of list) {
      if (a.status === 'reversed') continue;
      totalReceived4 += parseDecimal4(a.amount4);
      totalAllocated4 += parseDecimal4(a.allocatedAmount4);
      totalRefunded4 += parseDecimal4(a.refundedAmount4);
      totalAvailable4 += parseDecimal4(a.availableBalance4);
    }
    return {
      recordCount: list.length,
      totalReceived: toMoneyNumber(totalReceived4),
      totalAllocated: toMoneyNumber(totalAllocated4),
      totalRefunded: toMoneyNumber(totalRefunded4),
      totalAvailable: toMoneyNumber(totalAvailable4),
    };
  };

  if (reportType === 'register') {
    return { reportType, title: 'Customer Advance Register', asOfDate, filters, rows: baseAdvances, summary: summaryOf(baseAdvances), reconciliation };
  }
  if (reportType === 'available') {
    const rows = baseAdvances.filter(a => a.status !== 'reversed' && parseDecimal4(a.availableBalance4) > 0n);
    return { reportType, title: 'Available / Unallocated Advances', asOfDate, filters, rows, summary: summaryOf(rows), reconciliation };
  }
  if (reportType === 'partially_allocated') {
    const rows = baseAdvances.filter(a => a.status !== 'reversed' && parseDecimal4(a.allocatedAmount4) > 0n && parseDecimal4(a.availableBalance4) > 0n);
    return { reportType, title: 'Partially Allocated Advances', asOfDate, filters, rows, summary: summaryOf(rows), reconciliation };
  }
  if (reportType === 'fully_allocated') {
    const rows = baseAdvances.filter(a => a.status !== 'reversed' && parseDecimal4(a.allocatedAmount4) > 0n && parseDecimal4(a.availableBalance4) === 0n);
    return { reportType, title: 'Fully Allocated Advances', asOfDate, filters, rows, summary: summaryOf(rows), reconciliation };
  }
  if (reportType === 'allocation_history') {
    let rows = await listAllAdvanceAllocations(tx, companyId, { customerId: filters.customerId }, scope);
    if (filters.startDate) {
      const s = assertIsoDate(filters.startDate, 'startDate');
      rows = rows.filter(r => r.createdAt.slice(0, 10) >= s);
    }
    if (filters.endDate) {
      const e = assertIsoDate(filters.endDate, 'endDate');
      rows = rows.filter(r => r.createdAt.slice(0, 10) <= e);
    }
    let gross4 = 0n;
    let rev4 = 0n;
    for (const r of rows) {
      const amt4 = parseDecimal4(r.amount4);
      if (r.entryType === 'reversal') rev4 += amt4;
      else gross4 += amt4;
    }
    return {
      reportType,
      title: 'Advance Allocation History',
      asOfDate,
      filters,
      rows,
      summary: {
        recordCount: rows.length,
        grossAllocated: toMoneyNumber(gross4),
        reversals: toMoneyNumber(rev4),
        netAllocated: toMoneyNumber(gross4 - rev4),
      },
      reconciliation,
    };
  }
  if (reportType === 'refunds') {
    let rows = await listAdvanceRefunds(tx, companyId, { status: filters.status }, scope);
    if (filters.customerId) rows = rows.filter(r => r.customerId === filters.customerId);
    if (filters.paymentMethod) rows = rows.filter(r => (r.paymentMethod || '').toLowerCase() === filters.paymentMethod!.toLowerCase());
    if (filters.startDate) {
      const s = assertIsoDate(filters.startDate, 'startDate');
      rows = rows.filter(r => (r.disbursementDate || r.requestedAt.slice(0, 10)) >= s);
    }
    if (filters.endDate) {
      const e = assertIsoDate(filters.endDate, 'endDate');
      rows = rows.filter(r => (r.disbursementDate || r.requestedAt.slice(0, 10)) <= e);
    }
    let disbursed4 = 0n;
    let pending4 = 0n;
    for (const r of rows) {
      if (r.status === 'disbursed') disbursed4 += parseDecimal4(r.amount4);
      else if (r.status === 'pending_approval' || r.status === 'approved') pending4 += parseDecimal4(r.amount4);
    }
    return {
      reportType,
      title: 'Customer Advance Refunds',
      asOfDate,
      filters,
      rows,
      summary: {
        recordCount: rows.length,
        disbursedTotal: toMoneyNumber(disbursed4),
        pendingAndApprovedTotal: toMoneyNumber(pending4),
      },
      reconciliation,
    };
  }
  if (reportType === 'liability_summary') {
    const active = baseAdvances.filter(a => a.status !== 'reversed');
    const summary = summaryOf(active);
    const byStatus = new Map<string, { status: string; count: number; original4: bigint; allocated4: bigint; refunded4: bigint; available4: bigint }>();
    for (const a of baseAdvances) {
      const cur = byStatus.get(a.status) || { status: a.status, count: 0, original4: 0n, allocated4: 0n, refunded4: 0n, available4: 0n };
      cur.count += 1;
      cur.original4 += parseDecimal4(a.amount4);
      cur.allocated4 += parseDecimal4(a.allocatedAmount4);
      cur.refunded4 += parseDecimal4(a.refundedAmount4);
      cur.available4 += parseDecimal4(a.availableBalance4);
      byStatus.set(a.status, cur);
    }
    const rows = Array.from(byStatus.values()).map(b => ({
      status: b.status,
      count: b.count,
      originalAmount: toMoneyNumber(b.original4),
      allocatedAmount: toMoneyNumber(b.allocated4),
      refundedAmount: toMoneyNumber(b.refunded4),
      liabilityBalance: toMoneyNumber(b.available4),
    }));
    return { reportType, title: 'Customer Advance Liability Summary', asOfDate, filters, rows, summary, reconciliation };
  }
  if (reportType === 'ageing') {
    const open = baseAdvances.filter(a => a.status !== 'reversed' && a.availableBalance > 0);
    let b0_30 = 0n;
    let b31_60 = 0n;
    let b61_90 = 0n;
    let b91p = 0n;
    const rows = open.map(a => {
      const payMs = new Date(`${a.paymentDate}T00:00:00Z`).getTime();
      const ageDays = Math.max(0, Math.floor((asOfMs - payMs) / 86_400_000));
      const amt4 = parseDecimal4(a.availableBalance4);
      const bucket = ageDays <= 30 ? '0-30 days' : ageDays <= 60 ? '31-60 days' : ageDays <= 90 ? '61-90 days' : '91+ days';
      if (ageDays <= 30) b0_30 += amt4;
      else if (ageDays <= 60) b31_60 += amt4;
      else if (ageDays <= 90) b61_90 += amt4;
      else b91p += amt4;
      return {
        advanceId: a.id,
        advanceNumber: a.advanceNumber,
        customerName: a.customerName,
        paymentDate: a.paymentDate,
        ageDays,
        ageBucket: bucket,
        originalAmount: a.amount,
        allocatedAmount: a.allocatedAmount,
        refundedAmount: a.refundedAmount,
        availableBalance: a.availableBalance,
        status: a.status,
      };
    });
    return {
      reportType,
      title: 'Customer Advance Ageing',
      asOfDate,
      filters,
      rows,
      summary: {
        recordCount: rows.length,
        bucket0To30: toMoneyNumber(b0_30),
        bucket31To60: toMoneyNumber(b31_60),
        bucket61To90: toMoneyNumber(b61_90),
        bucket91Plus: toMoneyNumber(b91p),
        totalAvailable: toMoneyNumber(b0_30 + b31_60 + b61_90 + b91p),
      },
      reconciliation,
    };
  }
  if (reportType === 'customer_balances') {
    const map = new Map<number, {
      customerId: number;
      customerName: string;
      advanceCount: number;
      totalReceived4: bigint;
      totalAllocated4: bigint;
      totalRefunded4: bigint;
      availableBalance4: bigint;
    }>();
    for (const a of baseAdvances) {
      if (a.status === 'reversed') continue;
      const cur = map.get(a.customerId) || {
        customerId: a.customerId,
        customerName: a.customerName,
        advanceCount: 0,
        totalReceived4: 0n,
        totalAllocated4: 0n,
        totalRefunded4: 0n,
        availableBalance4: 0n,
      };
      cur.advanceCount += 1;
      cur.totalReceived4 += parseDecimal4(a.amount4);
      cur.totalAllocated4 += parseDecimal4(a.allocatedAmount4);
      cur.totalRefunded4 += parseDecimal4(a.refundedAmount4);
      cur.availableBalance4 += parseDecimal4(a.availableBalance4);
      map.set(a.customerId, cur);
    }
    const rows = Array.from(map.values())
      .map(c => ({
        customerId: c.customerId,
        customerName: c.customerName,
        advanceCount: c.advanceCount,
        totalReceived: toMoneyNumber(c.totalReceived4),
        totalAllocated: toMoneyNumber(c.totalAllocated4),
        totalRefunded: toMoneyNumber(c.totalRefunded4),
        availableBalance: toMoneyNumber(c.availableBalance4),
      }))
      .sort((a, b) => b.availableBalance - a.availableBalance);
    return { reportType, title: 'Customer-Level Advance Balances', asOfDate, filters, rows, summary: summaryOf(baseAdvances), reconciliation };
  }

  // invoice_reconciliation
  let allocRows = await listAllAdvanceAllocations(
    tx,
    companyId,
    { customerId: filters.customerId, destinationType: 'invoice' },
    scope
  );
  if (filters.startDate) {
    const s = assertIsoDate(filters.startDate, 'startDate');
    allocRows = allocRows.filter(r => r.createdAt.slice(0, 10) >= s);
  }
  if (filters.endDate) {
    const e = assertIsoDate(filters.endDate, 'endDate');
    allocRows = allocRows.filter(r => r.createdAt.slice(0, 10) <= e);
  }
  const byInv = new Map<number, {
    invoiceId: number;
    invoiceNumber: string;
    customerName: string;
    invoiceStatus: string;
    invoiceBalanceDue: number;
    grossAllocated4: bigint;
    reversed4: bigint;
    advanceNumbers: Set<string>;
  }>();
  for (const r of allocRows) {
    if (!r.invoiceId) continue;
    const cur = byInv.get(r.invoiceId) || {
      invoiceId: r.invoiceId,
      invoiceNumber: r.invoiceNumber,
      customerName: r.customerName,
      invoiceStatus: r.invoiceStatus,
      invoiceBalanceDue: r.invoiceBalanceDue,
      grossAllocated4: 0n,
      reversed4: 0n,
      advanceNumbers: new Set<string>(),
    };
    const amt4 = parseDecimal4(r.amount4);
    if (r.entryType === 'reversal') cur.reversed4 += amt4;
    else cur.grossAllocated4 += amt4;
    cur.advanceNumbers.add(r.advanceNumber);
    byInv.set(r.invoiceId, cur);
  }
  let netTotal4 = 0n;
  const rows = Array.from(byInv.values()).map(v => {
    const net4 = v.grossAllocated4 - v.reversed4;
    netTotal4 += net4;
    return {
      invoiceId: v.invoiceId,
      invoiceNumber: v.invoiceNumber,
      customerName: v.customerName,
      invoiceStatus: v.invoiceStatus,
      invoiceBalanceDue: v.invoiceBalanceDue,
      grossAllocated: toMoneyNumber(v.grossAllocated4),
      reversedAmount: toMoneyNumber(v.reversed4),
      netAllocated: toMoneyNumber(net4),
      advancesApplied: Array.from(v.advanceNumbers).join(', '),
    };
  });
  return {
    reportType,
    title: 'Advance-to-Invoice Reconciliation',
    asOfDate,
    filters,
    rows,
    summary: { recordCount: rows.length, netAllocatedToInvoices: toMoneyNumber(netTotal4) },
    reconciliation,
  };
}
