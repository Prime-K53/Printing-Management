import { Transaction } from '@electric-sql/pglite';
import ExcelJS from 'exceljs';
import { writeAuditLog } from '../audit.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { emitNotificationEvent } from './notificationEngineService.ts';
import {
  buildPaginationMeta,
  convertForeign4ToBase4,
  divRoundBigInt,
  generateNextDocNumber,
  isoDateOnly,
  PaginationMeta,
  parseDecimal6,
  todayIsoDate,
  toIsoTimestamp,
} from './commercialHelpers.ts';
import {
  absBigInt,
  formatDecimal2,
  formatDecimal4,
  parseDecimal4,
  round4ToCents,
  toMoneyNumber,
} from '../lib/decimal.ts';

export const DEFAULT_TRANSPORT_EXPENSE_CATEGORIES: ReadonlyArray<{
  name: string;
  description: string;
  sortOrder: number;
}> = [
  { name: 'Fuel', description: 'Fuel purchases for deliveries, pickups, and business transport.', sortOrder: 10 },
  {
    name: 'Third-party transporter charges',
    description: 'External courier, freight, and haulage charges.',
    sortOrder: 20,
  },
  { name: 'Toll fees', description: 'Road tolls, bridge fees, and transit levies.', sortOrder: 30 },
  {
    name: 'Vehicle maintenance and repairs',
    description: 'Servicing, spare parts, tyres, and repairs for delivery transport.',
    sortOrder: 40,
  },
  {
    name: 'Loading and offloading charges',
    description: 'Casual labour and handling charges for loading/offloading goods.',
    sortOrder: 50,
  },
  {
    name: 'Driver allowances',
    description: 'Trip allowances and subsistence for drivers on dispatch/collection.',
    sortOrder: 60,
  },
  {
    name: 'Other miscellaneous expenses',
    description: 'Other approved transport-related expenses.',
    sortOrder: 70,
  },
];

export type TransportLedgerTxnType =
  | 'sales_contribution'
  | 'transport_expense'
  | 'invoice_reversal'
  | 'credit_memo_reversal'
  | 'manual_addition'
  | 'manual_adjustment';

export interface TransportReserveSettingsRecord {
  companyId: number;
  reservePercentage: number;
  effectiveDate: string;
  isShortfallActive: boolean;
  lastShortfallNotifiedAt: string | null;
  lastShortfallBalance: number | null;
  updatedBy: number | null;
  updatedByUsername: string | null;
  updatedAt: string;
}

export interface TransportReserveRateHistoryRecord {
  id: number;
  previousPercentage: number | null;
  newPercentage: number;
  effectiveDate: string;
  notes: string | null;
  changedBy: number | null;
  changedByUsername: string | null;
  createdAt: string;
}

export interface TransportExpenseCategoryRecord {
  id: number;
  name: string;
  description: string | null;
  isDefault: boolean;
  isActive: boolean;
  sortOrder: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TransportExpenseRecord {
  id: number;
  expenseNumber: string;
  expenseDate: string;
  categoryId: number;
  categoryName: string;
  amount: number;
  description: string;
  vendorId: number | null;
  vendorName: string | null;
  transporterName: string | null;
  purchaseOrderId: number | null;
  poNumber: string | null;
  billId: number | null;
  billNumber: string | null;
  salesOrderId: number | null;
  salesOrderNumber: string | null;
  deliveryNoteId: number | null;
  deliveryNumber: string | null;
  referenceNumber: string | null;
  status: 'pending' | 'approved' | 'rejected';
  createdBy: number | null;
  createdByUsername: string | null;
  submittedAt: string;
  approvedBy: number | null;
  approvedByUsername: string | null;
  approvedAt: string | null;
  approvedWithShortfall: boolean;
  rejectedBy: number | null;
  rejectedByUsername: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  notes: string | null;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TransportReserveLedgerRecord {
  id: number;
  txnReference: string;
  txnDate: string;
  txnType: TransportLedgerTxnType;
  direction: 'credit' | 'debit';
  amount: number;
  signedAmount: number;
  runningBalance: number;
  description: string;
  ratePercent: number | null;
  invoiceSubtotalExclTax: number | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  customerName: string | null;
  creditMemoId: number | null;
  creditNumber: string | null;
  transportExpenseId: number | null;
  expenseNumber: string | null;
  reversedLedgerId: number | null;
  sourceType: string;
  sourceId: number | null;
  sourceReference: string | null;
  reason: string | null;
  createdBy: number | null;
  createdByUsername: string | null;
  createdAt: string;
}

export interface TransportReserveSummaryMetrics {
  totalContributions: number;
  totalReversals: number;
  netContributions: number;
  totalManualAdditions: number;
  totalManualCreditAdjustments: number;
  totalManualDebitAdjustments: number;
  netManualAdjustments: number;
  totalApprovedExpenses: number;
  availableBalance: number;
  isShortfall: boolean;
  shortfallAmount: number;
  pendingApprovalCount: number;
  pendingApprovalAmount: number;
  approvedExpenseCount: number;
  rejectedExpenseCount: number;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function toIsoDateStr(val: unknown): string {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(val ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return s.slice(0, 10);
  }
  return isoDateOnly(val) || todayIsoDate();
}

function assertValidIsoDate(val: unknown, label: string): string {
  const s = val instanceof Date ? toIsoDateStr(val) : String(val ?? '').trim().slice(0, 10);
  if (!ISO_DATE_RE.test(s)) {
    throw new AccountingError(400, `${label} must be in YYYY-MM-DD format`, 'INVALID_DATE');
  }
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new AccountingError(400, `${label} is not a valid calendar date`, 'INVALID_DATE');
  }
  return s;
}

function roundMoney4(raw4: bigint): bigint {
  return round4ToCents(raw4, 'HALF_EVEN') * 100n;
}

function normalizePercentage4(raw: unknown): bigint {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    throw new AccountingError(400, 'Reserve percentage is required', 'INVALID_RESERVE_PERCENTAGE');
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new AccountingError(400, 'Reserve percentage must be a valid number', 'INVALID_RESERVE_PERCENTAGE');
  }
  let pct4: bigint;
  try {
    pct4 = parseDecimal4(String(raw).trim());
  } catch {
    throw new AccountingError(400, 'Reserve percentage must be a valid decimal number', 'INVALID_RESERVE_PERCENTAGE');
  }
  if (pct4 < 0n || pct4 > 1000000n) {
    throw new AccountingError(
      400,
      'Reserve percentage must be between 0 and 100',
      'RESERVE_PERCENTAGE_OUT_OF_RANGE'
    );
  }
  return pct4;
}

export async function ensureTransportReserveDefaults(
  tx: { query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> },
  companyId: number
): Promise<void> {
  await tx.query(
    `INSERT INTO transport_reserve_settings (company_id, reserve_percentage, effective_date)
     VALUES ($1, 0.0000, CURRENT_DATE)
     ON CONFLICT (company_id) DO NOTHING`,
    [companyId]
  );

  for (const cat of DEFAULT_TRANSPORT_EXPENSE_CATEGORIES) {
    await tx.query(
      `INSERT INTO transport_expense_categories (company_id, name, description, is_default, is_active, sort_order)
       VALUES ($1, $2, $3, TRUE, TRUE, $4)
       ON CONFLICT (company_id, LOWER(name)) DO NOTHING`,
      [companyId, cat.name, cat.description, cat.sortOrder]
    );
  }
}

async function lockCompanyReserveSettings(tx: Transaction, companyId: number) {
  await ensureTransportReserveDefaults(tx, companyId);
  const res = await tx.query<{
    company_id: number;
    reserve_percentage: string;
    effective_date: string;
    is_shortfall_active: boolean;
    last_shortfall_notified_at: string | null;
    last_shortfall_balance: string | null;
    updated_by: number | null;
    updated_by_username: string | null;
    updated_at: string;
  }>(
    `SELECT company_id, reserve_percentage::text, effective_date::text,
            is_shortfall_active, last_shortfall_notified_at::text, last_shortfall_balance::text,
            updated_by, updated_by_username, updated_at::text
       FROM transport_reserve_settings
      WHERE company_id = $1
      FOR UPDATE`,
    [companyId]
  );
  return res.rows[0];
}

async function getCompanyCurrency(tx: Transaction, companyId: number): Promise<string> {
  const res = await tx.query<{ base_currency: string }>(
    `SELECT COALESCE(base_currency, 'MWK') AS base_currency FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  return String(res.rows[0]?.base_currency || 'MWK').trim().toUpperCase() || 'MWK';
}

async function getAuthoritativeLedgerBalance4(tx: Transaction, companyId: number): Promise<bigint> {
  const res = await tx.query<{ bal: string }>(
    `SELECT COALESCE(SUM(signed_amount), 0)::text AS bal
       FROM transport_reserve_ledger
      WHERE company_id = $1`,
    [companyId]
  );
  return parseDecimal4(res.rows[0]?.bal ?? '0');
}

async function syncShortfallStateAndNotify(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  balance4: bigint,
  sourceDesc: string,
  triggerRef: string
): Promise<void> {
  const settings = await lockCompanyReserveSettings(tx, companyId);
  const isNowShortfall = balance4 < 0n;

  if (isNowShortfall) {
    if (!settings.is_shortfall_active) {
      const currency = await getCompanyCurrency(tx, companyId);
      const shortfall4 = absBigInt(balance4);
      await tx.query(
        `UPDATE transport_reserve_settings
            SET is_shortfall_active = TRUE,
                last_shortfall_notified_at = NOW(),
                last_shortfall_balance = $2::NUMERIC(19,4)
          WHERE company_id = $1`,
        [companyId, formatDecimal4(balance4)]
      );
      await emitNotificationEvent(tx, companyId, actor, {
        eventType: 'transport_reserve.fund_shortfall',
        category: 'system',
        priority: 'urgent',
        channel: 'internal',
        recipientType: 'internal_role',
        recipientRole: 'Administrator',
        title: `Transport Reserve Fund Shortfall (${currency} ${formatDecimal2(shortfall4)})`,
        message: `Transport Reserve Fund entered a shortfall of ${currency} ${formatDecimal2(shortfall4)} after ${sourceDesc} (${triggerRef}). Current balance: ${currency} ${formatDecimal2(balance4)}.`,
        entityType: 'transport_reserve',
        entityId: companyId,
        metadata: {
          balance: toMoneyNumber(balance4),
          shortfallAmount: toMoneyNumber(shortfall4),
          triggerRef,
        },
      });
    } else {
      await tx.query(
        `UPDATE transport_reserve_settings
            SET last_shortfall_balance = $2::NUMERIC(19,4)
          WHERE company_id = $1`,
        [companyId, formatDecimal4(balance4)]
      );
    }
  } else if (settings.is_shortfall_active) {
    await tx.query(
      `UPDATE transport_reserve_settings
          SET is_shortfall_active = FALSE,
              last_shortfall_balance = NULL
        WHERE company_id = $1`,
      [companyId]
    );
  }
}

async function appendLedgerEntry(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  params: {
    txnReference?: string;
    txnDate: string;
    txnType: TransportLedgerTxnType;
    direction: 'credit' | 'debit';
    amount4: bigint;
    description: string;
    ratePercent4?: bigint | null;
    invoiceSubtotalExclTax4?: bigint | null;
    invoiceId?: number | null;
    creditMemoId?: number | null;
    transportExpenseId?: number | null;
    reversedLedgerId?: number | null;
    sourceType: string;
    sourceId?: number | null;
    sourceReference?: string | null;
    reason?: string | null;
  }
): Promise<TransportReserveLedgerRecord> {
  if (params.amount4 < 0n) {
    throw new AccountingError(400, 'Ledger entry amount cannot be negative', 'INVALID_AMOUNT');
  }
  await lockCompanyReserveSettings(tx, companyId);
  const currentBal4 = await getAuthoritativeLedgerBalance4(tx, companyId);
  const signed4 = params.direction === 'credit' ? params.amount4 : -params.amount4;
  const nextBal4 = currentBal4 + signed4;

  const txnRef =
    params.txnReference?.trim() ||
    (await generateNextDocNumber(tx, companyId, 'transport_reserve_ledger', 'txn_reference', 'TRF'));

  const ins = await tx.query<any>(
    `INSERT INTO transport_reserve_ledger (
       company_id, txn_reference, txn_date, txn_type, direction,
       amount, signed_amount, running_balance, description,
       rate_percent, invoice_subtotal_excl_tax,
       invoice_id, credit_memo_id, transport_expense_id, reversed_ledger_id,
       source_type, source_id, source_reference, reason,
       created_by, created_by_username
     ) VALUES (
       $1, $2, $3::DATE, $4, $5,
       $6::NUMERIC(19,4), $7::NUMERIC(19,4), $8::NUMERIC(19,4), $9,
       $10::NUMERIC(7,4), $11::NUMERIC(19,4),
       $12, $13, $14, $15,
       $16, $17, $18, $19,
       $20, $21
     ) RETURNING id`,
    [
      companyId,
      txnRef,
      params.txnDate,
      params.txnType,
      params.direction,
      formatDecimal4(params.amount4),
      formatDecimal4(signed4),
      formatDecimal4(nextBal4),
      params.description,
      params.ratePercent4 != null ? formatDecimal4(params.ratePercent4) : null,
      params.invoiceSubtotalExclTax4 != null ? formatDecimal4(params.invoiceSubtotalExclTax4) : null,
      params.invoiceId ?? null,
      params.creditMemoId ?? null,
      params.transportExpenseId ?? null,
      params.reversedLedgerId ?? null,
      params.sourceType,
      params.sourceId ?? null,
      params.sourceReference ?? null,
      params.reason ?? null,
      actor?.userId ?? null,
      actor?.username ?? 'system',
    ]
  );

  const insertedId = Number(ins.rows[0].id);
  await syncShortfallStateAndNotify(tx, companyId, actor, nextBal4, params.description, txnRef);

  const hydrated = await getLedgerEntryById(tx, companyId, insertedId);
  return hydrated!;
}

function mapLedgerRow(r: any): TransportReserveLedgerRecord {
  return {
    id: Number(r.id),
    txnReference: String(r.txn_reference),
    txnDate: toIsoDateStr(r.txn_date),
    txnType: r.txn_type as TransportLedgerTxnType,
    direction: r.direction as 'credit' | 'debit',
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    signedAmount: toMoneyNumber(parseDecimal4(r.signed_amount)),
    runningBalance: toMoneyNumber(parseDecimal4(r.running_balance)),
    description: String(r.description),
    ratePercent: r.rate_percent != null ? Number(r.rate_percent) : null,
    invoiceSubtotalExclTax:
      r.invoice_subtotal_excl_tax != null ? toMoneyNumber(parseDecimal4(r.invoice_subtotal_excl_tax)) : null,
    invoiceId: r.invoice_id != null ? Number(r.invoice_id) : null,
    invoiceNumber: r.invoice_number ?? null,
    customerName: r.customer_name ?? null,
    creditMemoId: r.credit_memo_id != null ? Number(r.credit_memo_id) : null,
    creditNumber: r.credit_number ?? null,
    transportExpenseId: r.transport_expense_id != null ? Number(r.transport_expense_id) : null,
    expenseNumber: r.expense_number ?? null,
    reversedLedgerId: r.reversed_ledger_id != null ? Number(r.reversed_ledger_id) : null,
    sourceType: String(r.source_type),
    sourceId: r.source_id != null ? Number(r.source_id) : null,
    sourceReference: r.source_reference ?? null,
    reason: r.reason ?? null,
    createdBy: r.created_by != null ? Number(r.created_by) : null,
    createdByUsername: r.created_by_username ?? null,
    createdAt: toIsoTimestamp(r.created_at) || String(r.created_at),
  };
}

async function getLedgerEntryById(
  tx: Transaction,
  companyId: number,
  id: number
): Promise<TransportReserveLedgerRecord | null> {
  const res = await tx.query<any>(
    `SELECT l.*,
            i.invoice_number,
            c.company_name AS customer_name,
            cm.credit_number,
            te.expense_number
       FROM transport_reserve_ledger l
       LEFT JOIN invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN credit_memos cm ON cm.company_id = l.company_id AND cm.id = l.credit_memo_id
       LEFT JOIN transport_expenses te ON te.company_id = l.company_id AND te.id = l.transport_expense_id
      WHERE l.company_id = $1 AND l.id = $2
      LIMIT 1`,
    [companyId, id]
  );
  return res.rows[0] ? mapLedgerRow(res.rows[0]) : null;
}

// ============================================================================
// 1. SETTINGS & RESERVE PERCENTAGE CONFIGURATION
// ============================================================================

export async function getTransportReserveSettings(
  tx: Transaction,
  companyId: number
): Promise<{
  settings: TransportReserveSettingsRecord;
  history: TransportReserveRateHistoryRecord[];
}> {
  await ensureTransportReserveDefaults(tx, companyId);
  const sRes = await tx.query<any>(
    `SELECT company_id, reserve_percentage::text, effective_date::text,
            is_shortfall_active, last_shortfall_notified_at::text, last_shortfall_balance::text,
            updated_by, updated_by_username, updated_at::text
       FROM transport_reserve_settings
      WHERE company_id = $1
      LIMIT 1`,
    [companyId]
  );
  const s = sRes.rows[0];
  const hRes = await tx.query<any>(
    `SELECT id, previous_percentage::text, new_percentage::text, effective_date::text,
            notes, changed_by, changed_by_username, created_at::text
       FROM transport_reserve_rate_history
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 100`,
    [companyId]
  );
  return {
    settings: {
      companyId: Number(s.company_id),
      reservePercentage: Number(s.reserve_percentage),
      effectiveDate: toIsoDateStr(s.effective_date),
      isShortfallActive: Boolean(s.is_shortfall_active),
      lastShortfallNotifiedAt: s.last_shortfall_notified_at ? String(s.last_shortfall_notified_at) : null,
      lastShortfallBalance:
        s.last_shortfall_balance != null ? toMoneyNumber(parseDecimal4(s.last_shortfall_balance)) : null,
      updatedBy: s.updated_by != null ? Number(s.updated_by) : null,
      updatedByUsername: s.updated_by_username ?? null,
      updatedAt: String(s.updated_at),
    },
    history: hRes.rows.map((h: any) => ({
      id: Number(h.id),
      previousPercentage: h.previous_percentage != null ? Number(h.previous_percentage) : null,
      newPercentage: Number(h.new_percentage),
      effectiveDate: toIsoDateStr(h.effective_date),
      notes: h.notes ?? null,
      changedBy: h.changed_by != null ? Number(h.changed_by) : null,
      changedByUsername: h.changed_by_username ?? null,
      createdAt: String(h.created_at),
    })),
  };
}

export async function updateTransportReservePercentage(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    reservePercentage: number | string;
    effectiveDate?: string | null;
    notes?: string | null;
  }
) {
  const newPct4 = normalizePercentage4(input.reservePercentage);
  const effectiveDate = input.effectiveDate
    ? assertValidIsoDate(input.effectiveDate, 'effectiveDate')
    : todayIsoDate();
  const notes = input.notes ? String(input.notes).trim().slice(0, 500) : null;

  const existing = await lockCompanyReserveSettings(tx, companyId);
  const prevPct4 = parseDecimal4(existing.reserve_percentage);

  await tx.query(
    `UPDATE transport_reserve_settings
        SET reserve_percentage = $2::NUMERIC(7,4),
            effective_date = $3::DATE,
            updated_by = $4,
            updated_by_username = $5,
            updated_at = NOW()
      WHERE company_id = $1`,
    [companyId, formatDecimal4(newPct4), effectiveDate, actor.userId, actor.username]
  );

  await tx.query(
    `INSERT INTO transport_reserve_rate_history (
       company_id, previous_percentage, new_percentage, effective_date,
       notes, changed_by, changed_by_username
     ) VALUES ($1, $2::NUMERIC(7,4), $3::NUMERIC(7,4), $4::DATE, $5, $6, $7)`,
    [
      companyId,
      formatDecimal4(prevPct4),
      formatDecimal4(newPct4),
      effectiveDate,
      notes,
      actor.userId,
      actor.username,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TRANSPORT_RESERVE_RATE_UPDATED',
    tableName: 'transport_reserve_settings',
    recordId: companyId,
    oldValues: {
      reservePercentage: Number(existing.reserve_percentage),
      effectiveDate: toIsoDateStr(existing.effective_date),
    },
    newValues: {
      reservePercentage: Number(formatDecimal4(newPct4)),
      effectiveDate,
      notes,
    },
    changedFields: ['reserve_percentage', 'effective_date'],
  });

  return getTransportReserveSettings(tx, companyId);
}

// ============================================================================
// 2. AUTOMATIC SALES INVOICE CONTRIBUTION & REVERSALS
// ============================================================================

export async function recordSalesInvoiceContribution(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  input: {
    invoiceId: number;
    invoiceNumber: string;
    invoiceDate: string;
    subtotalExclTax: string | number | bigint;
    customerName?: string | null;
    sourceType?: 'invoice' | 'pos_sale' | 'sales_receipt';
    sourceLabel?: string;
  }
): Promise<TransportReserveLedgerRecord | null> {
  const settings = await lockCompanyReserveSettings(tx, companyId);
  const pct4 = parseDecimal4(settings.reserve_percentage);
  if (pct4 <= 0n) {
    return null;
  }

  const subtotal4 =
    typeof input.subtotalExclTax === 'bigint'
      ? input.subtotalExclTax
      : parseDecimal4(input.subtotalExclTax);
  if (subtotal4 <= 0n) {
    return null;
  }

  // Idempotency: at most one sales contribution per invoice
  const existing = await tx.query<{ id: number }>(
    `SELECT id FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type = 'sales_contribution'
      LIMIT 1`,
    [companyId, input.invoiceId]
  );
  if (existing.rows.length > 0) {
    return getLedgerEntryById(tx, companyId, Number(existing.rows[0].id));
  }

  // Contribution = Sales Subtotal Excluding Tax * Configured Percentage / 100
  const rawContribution4 = divRoundBigInt(subtotal4 * pct4, 1000000n, 'HALF_EVEN');
  const contribution4 = roundMoney4(rawContribution4);
  if (contribution4 <= 0n) {
    return null;
  }

  const sourceType = input.sourceType ?? 'invoice';
  const sourceLabel =
    input.sourceLabel ??
    (sourceType === 'pos_sale'
      ? 'POS Sale'
      : sourceType === 'sales_receipt'
      ? 'Sales Receipt'
      : 'Sales Invoice');
  const pctDisplay = Number(formatDecimal4(pct4));
  const custSuffix = input.customerName ? ` (${input.customerName})` : '';
  const entry = await appendLedgerEntry(tx, companyId, actor, {
    txnDate: assertValidIsoDate(toIsoDateStr(input.invoiceDate), 'invoiceDate'),
    txnType: 'sales_contribution',
    direction: 'credit',
    amount4: contribution4,
    description: `Transport reserve (${pctDisplay}%) from ${sourceLabel} ${input.invoiceNumber}${custSuffix}`,
    ratePercent4: pct4,
    invoiceSubtotalExclTax4: subtotal4,
    invoiceId: input.invoiceId,
    sourceType,
    sourceId: input.invoiceId,
    sourceReference: input.invoiceNumber,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId ?? null,
    actorUsername: actor?.username ?? 'system',
    action: 'TRANSPORT_RESERVE_CONTRIBUTION_POSTED',
    tableName: 'transport_reserve_ledger',
    recordId: entry.id,
    newValues: {
      txnReference: entry.txnReference,
      invoiceId: input.invoiceId,
      invoiceNumber: input.invoiceNumber,
      subtotalExclTax: formatDecimal4(subtotal4),
      ratePercent: pctDisplay,
      contributionAmount: formatDecimal4(contribution4),
    },
  });

  return entry;
}

export async function reverseSalesInvoiceContribution(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  input: {
    invoiceId: number;
    invoiceNumber: string;
    reversalDate?: string | null;
    reason?: string | null;
  }
): Promise<TransportReserveLedgerRecord | null> {
  await lockCompanyReserveSettings(tx, companyId);

  const origRes = await tx.query<{
    id: number;
    amount: string;
    rate_percent: string | null;
    invoice_subtotal_excl_tax: string | null;
  }>(
    `SELECT id, amount::text, rate_percent::text, invoice_subtotal_excl_tax::text
       FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type = 'sales_contribution'
      LIMIT 1`,
    [companyId, input.invoiceId]
  );
  if (origRes.rows.length === 0) {
    return null;
  }
  const orig = origRes.rows[0];

  // Prevent duplicate reversal
  const existingRev = await tx.query<{ id: number }>(
    `SELECT id FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type = 'invoice_reversal'
      LIMIT 1`,
    [companyId, input.invoiceId]
  );
  if (existingRev.rows.length > 0) {
    return getLedgerEntryById(tx, companyId, Number(existingRev.rows[0].id));
  }

  const origAmount4 = parseDecimal4(orig.amount);
  const priorCreditMemoRevRes = await tx.query<{ total_rev: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total_rev
       FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type = 'credit_memo_reversal'`,
    [companyId, input.invoiceId]
  );
  const alreadyReversed4 = parseDecimal4(priorCreditMemoRevRes.rows[0]?.total_rev ?? '0');
  const remainingToReverse4 = origAmount4 > alreadyReversed4 ? origAmount4 - alreadyReversed4 : 0n;
  if (remainingToReverse4 <= 0n) {
    return null;
  }

  const revDate = input.reversalDate
    ? assertValidIsoDate(toIsoDateStr(input.reversalDate), 'reversalDate')
    : todayIsoDate();
  const reasonText = input.reason?.trim() || `Voided Sales Invoice ${input.invoiceNumber}`;

  const entry = await appendLedgerEntry(tx, companyId, actor, {
    txnDate: revDate,
    txnType: 'invoice_reversal',
    direction: 'debit',
    amount4: remainingToReverse4,
    description: `Reversal of transport reserve for voided Invoice ${input.invoiceNumber}`,
    ratePercent4: orig.rate_percent != null ? parseDecimal4(orig.rate_percent) : null,
    invoiceSubtotalExclTax4:
      orig.invoice_subtotal_excl_tax != null ? parseDecimal4(orig.invoice_subtotal_excl_tax) : null,
    invoiceId: input.invoiceId,
    reversedLedgerId: Number(orig.id),
    sourceType: 'invoice_void',
    sourceId: input.invoiceId,
    sourceReference: input.invoiceNumber,
    reason: reasonText,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId ?? null,
    actorUsername: actor?.username ?? 'system',
    action: 'TRANSPORT_RESERVE_INVOICE_REVERSAL',
    tableName: 'transport_reserve_ledger',
    recordId: entry.id,
    newValues: {
      txnReference: entry.txnReference,
      invoiceId: input.invoiceId,
      invoiceNumber: input.invoiceNumber,
      reversedAmount: formatDecimal4(remainingToReverse4),
      reversedLedgerId: Number(orig.id),
      reason: reasonText,
    },
  });

  return entry;
}

export async function reverseContributionForCreditApplication(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  input: {
    invoiceId: number;
    invoiceNumber: string;
    invoiceSubtotal4: bigint;
    invoiceTotal4: bigint;
    creditMemoId: number;
    creditNumber: string;
    appliedAmount4: bigint;
    appliedDate?: string | null;
  }
): Promise<TransportReserveLedgerRecord | null> {
  await lockCompanyReserveSettings(tx, companyId);

  const origRes = await tx.query<{
    id: number;
    amount: string;
    rate_percent: string | null;
    invoice_subtotal_excl_tax: string | null;
  }>(
    `SELECT id, amount::text, rate_percent::text, invoice_subtotal_excl_tax::text
       FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type = 'sales_contribution'
      LIMIT 1`,
    [companyId, input.invoiceId]
  );
  if (origRes.rows.length === 0) {
    return null;
  }
  const orig = origRes.rows[0];
  const origAmount4 = parseDecimal4(orig.amount);
  const origRate4 = orig.rate_percent != null ? parseDecimal4(orig.rate_percent) : 0n;
  if (origAmount4 <= 0n || origRate4 <= 0n || input.invoiceTotal4 <= 0n || input.appliedAmount4 <= 0n) {
    return null;
  }

  // How much of this invoice's contribution has already been reversed?
  const revSumRes = await tx.query<{ total_rev: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total_rev
       FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type IN ('invoice_reversal', 'credit_memo_reversal')`,
    [companyId, input.invoiceId]
  );
  const alreadyReversed4 = parseDecimal4(revSumRes.rows[0]?.total_rev ?? '0');
  const maxReversible4 = origAmount4 > alreadyReversed4 ? origAmount4 - alreadyReversed4 : 0n;
  if (maxReversible4 <= 0n) {
    return null;
  }

  // Proportional subtotal credited (using original invoice's subtotal/total ratio)
  const proportionalSubtotal4 =
    input.appliedAmount4 >= input.invoiceTotal4
      ? input.invoiceSubtotal4
      : roundMoney4(divRoundBigInt(input.appliedAmount4 * input.invoiceSubtotal4, input.invoiceTotal4, 'HALF_EVEN'));

  const rawReversal4 = divRoundBigInt(proportionalSubtotal4 * origRate4, 1000000n, 'HALF_EVEN');
  let reversal4 = roundMoney4(rawReversal4);
  if (reversal4 > maxReversible4) {
    reversal4 = maxReversible4;
  }
  if (reversal4 <= 0n) {
    return null;
  }

  const revDate = input.appliedDate
    ? assertValidIsoDate(toIsoDateStr(input.appliedDate), 'appliedDate')
    : todayIsoDate();

  const entry = await appendLedgerEntry(tx, companyId, actor, {
    txnDate: revDate,
    txnType: 'credit_memo_reversal',
    direction: 'debit',
    amount4: reversal4,
    description: `Proportional transport reserve reversal for Credit Memo ${input.creditNumber} applied to ${input.invoiceNumber}`,
    ratePercent4: origRate4,
    invoiceSubtotalExclTax4: proportionalSubtotal4,
    invoiceId: input.invoiceId,
    creditMemoId: input.creditMemoId,
    reversedLedgerId: Number(orig.id),
    sourceType: 'credit_memo',
    sourceId: input.creditMemoId,
    sourceReference: input.creditNumber,
    reason: `Credit Memo ${input.creditNumber} applied to Invoice ${input.invoiceNumber}`,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId ?? null,
    actorUsername: actor?.username ?? 'system',
    action: 'TRANSPORT_RESERVE_CREDIT_MEMO_REVERSAL',
    tableName: 'transport_reserve_ledger',
    recordId: entry.id,
    newValues: {
      txnReference: entry.txnReference,
      invoiceId: input.invoiceId,
      creditMemoId: input.creditMemoId,
      creditNumber: input.creditNumber,
      reversedAmount: formatDecimal4(reversal4),
    },
  });

  return entry;
}

export async function reverseContributionForPosRefund(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  input: {
    invoiceId: number;
    receiptNumber: string;
    refundId: number;
    orderSubtotal4: bigint;
    orderTotal4: bigint;
    refundAmount4: bigint;
    isFullyRefunded?: boolean;
    refundDate?: string | null;
    reason?: string | null;
  }
): Promise<TransportReserveLedgerRecord | null> {
  await lockCompanyReserveSettings(tx, companyId);

  const origRes = await tx.query<{
    id: number;
    amount: string;
    rate_percent: string | null;
    invoice_subtotal_excl_tax: string | null;
  }>(
    `SELECT id, amount::text, rate_percent::text, invoice_subtotal_excl_tax::text
       FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type = 'sales_contribution'
      LIMIT 1`,
    [companyId, input.invoiceId]
  );
  if (origRes.rows.length === 0) {
    return null;
  }
  const orig = origRes.rows[0];
  const origAmount4 = parseDecimal4(orig.amount);
  const origRate4 = orig.rate_percent != null ? parseDecimal4(orig.rate_percent) : 0n;
  if (origAmount4 <= 0n || origRate4 <= 0n || input.orderTotal4 <= 0n || input.refundAmount4 <= 0n) {
    return null;
  }

  // Prevent duplicate reversal for the same POS refund
  const dupRes = await tx.query<{ id: number }>(
    `SELECT id FROM transport_reserve_ledger
      WHERE company_id = $1
        AND source_type = 'pos_refund'
        AND source_id = $2
      LIMIT 1`,
    [companyId, input.refundId]
  );
  if (dupRes.rows.length > 0) {
    return getLedgerEntryById(tx, companyId, Number(dupRes.rows[0].id));
  }

  const revSumRes = await tx.query<{ total_rev: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total_rev
       FROM transport_reserve_ledger
      WHERE company_id = $1 AND invoice_id = $2 AND txn_type IN ('invoice_reversal', 'credit_memo_reversal')`,
    [companyId, input.invoiceId]
  );
  const alreadyReversed4 = parseDecimal4(revSumRes.rows[0]?.total_rev ?? '0');
  const maxReversible4 = origAmount4 > alreadyReversed4 ? origAmount4 - alreadyReversed4 : 0n;
  if (maxReversible4 <= 0n) {
    return null;
  }

  let proportionalSubtotal4: bigint;
  let reversal4: bigint;
  if (input.isFullyRefunded || input.refundAmount4 >= input.orderTotal4) {
    proportionalSubtotal4 = input.orderSubtotal4;
    reversal4 = maxReversible4;
  } else {
    proportionalSubtotal4 = roundMoney4(
      divRoundBigInt(input.refundAmount4 * input.orderSubtotal4, input.orderTotal4, 'HALF_EVEN')
    );
    reversal4 = roundMoney4(divRoundBigInt(proportionalSubtotal4 * origRate4, 1000000n, 'HALF_EVEN'));
    if (reversal4 > maxReversible4) {
      reversal4 = maxReversible4;
    }
  }
  if (reversal4 <= 0n) {
    return null;
  }

  const revDate = input.refundDate
    ? assertValidIsoDate(toIsoDateStr(input.refundDate), 'refundDate')
    : todayIsoDate();
  const reasonText = input.reason?.trim() || `POS Refund #${input.refundId} on ${input.receiptNumber}`;

  const entry = await appendLedgerEntry(tx, companyId, actor, {
    txnDate: revDate,
    txnType: 'credit_memo_reversal',
    direction: 'debit',
    amount4: reversal4,
    description: `Proportional transport reserve reversal for POS Refund #${input.refundId} (${input.receiptNumber})`,
    ratePercent4: origRate4,
    invoiceSubtotalExclTax4: proportionalSubtotal4,
    invoiceId: input.invoiceId,
    reversedLedgerId: Number(orig.id),
    sourceType: 'pos_refund',
    sourceId: input.refundId,
    sourceReference: input.receiptNumber,
    reason: reasonText,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId ?? null,
    actorUsername: actor?.username ?? 'system',
    action: 'TRANSPORT_RESERVE_POS_REFUND_REVERSAL',
    tableName: 'transport_reserve_ledger',
    recordId: entry.id,
    newValues: {
      txnReference: entry.txnReference,
      invoiceId: input.invoiceId,
      refundId: input.refundId,
      receiptNumber: input.receiptNumber,
      reversedAmount: formatDecimal4(reversal4),
      reason: reasonText,
    },
  });

  return entry;
}

// ============================================================================
// 3. TRANSPORT EXPENSE CATEGORIES
// ============================================================================

export async function listTransportExpenseCategories(
  tx: Transaction,
  companyId: number,
  includeInactive = false
): Promise<TransportExpenseCategoryRecord[]> {
  await ensureTransportReserveDefaults(tx, companyId);
  const res = await tx.query<any>(
    `SELECT c.id, c.name, c.description, c.is_default, c.is_active, c.sort_order,
            c.created_at::text, c.updated_at::text,
            COUNT(e.id)::text AS usage_count
       FROM transport_expense_categories c
       LEFT JOIN transport_expenses e ON e.company_id = c.company_id AND e.category_id = c.id
      WHERE c.company_id = $1
        ${includeInactive ? '' : 'AND c.is_active = TRUE'}
      GROUP BY c.id
      ORDER BY c.sort_order ASC, LOWER(c.name) ASC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    name: String(r.name),
    description: r.description ?? null,
    isDefault: Boolean(r.is_default),
    isActive: Boolean(r.is_active),
    sortOrder: Number(r.sort_order),
    usageCount: Number(r.usage_count ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

export async function createTransportExpenseCategory(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { name: string; description?: string | null; sortOrder?: number | null }
): Promise<TransportExpenseCategoryRecord> {
  await ensureTransportReserveDefaults(tx, companyId);
  const name = String(input.name || '').trim();
  if (!name || name.length > 120) {
    throw new AccountingError(400, 'Category name is required (max 120 characters)', 'INVALID_CATEGORY_NAME');
  }
  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM transport_expense_categories WHERE company_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
    [companyId, name]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(409, `Category "${name}" already exists`, 'DUPLICATE_CATEGORY');
  }
  const desc = input.description ? String(input.description).trim().slice(0, 500) : null;
  const sortOrder = Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : 100;

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO transport_expense_categories (
       company_id, name, description, is_default, is_active, sort_order, created_by
     ) VALUES ($1, $2, $3, FALSE, TRUE, $4, $5)
     RETURNING id`,
    [companyId, name, desc, sortOrder, actor.userId]
  );
  const catId = Number(ins.rows[0].id);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TRANSPORT_CATEGORY_CREATED',
    tableName: 'transport_expense_categories',
    recordId: catId,
    newValues: { name, description: desc },
  });

  const all = await listTransportExpenseCategories(tx, companyId, true);
  return all.find(c => c.id === catId)!;
}

export async function updateTransportExpenseCategory(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  categoryId: number,
  input: { name?: string; description?: string | null; isActive?: boolean; sortOrder?: number }
): Promise<TransportExpenseCategoryRecord> {
  await ensureTransportReserveDefaults(tx, companyId);
  const existingRes = await tx.query<any>(
    `SELECT * FROM transport_expense_categories WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, categoryId]
  );
  if (existingRes.rows.length === 0) {
    throw new AccountingError(404, 'Transport expense category not found', 'CATEGORY_NOT_FOUND');
  }
  const existing = existingRes.rows[0];

  const nextName = input.name !== undefined ? String(input.name).trim() : String(existing.name);
  if (!nextName || nextName.length > 120) {
    throw new AccountingError(400, 'Category name is required (max 120 characters)', 'INVALID_CATEGORY_NAME');
  }
  if (nextName.toLowerCase() !== String(existing.name).toLowerCase()) {
    const dup = await tx.query<{ id: number }>(
      `SELECT id FROM transport_expense_categories
        WHERE company_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3 LIMIT 1`,
      [companyId, nextName, categoryId]
    );
    if (dup.rows.length > 0) {
      throw new AccountingError(409, `Category "${nextName}" already exists`, 'DUPLICATE_CATEGORY');
    }
  }

  const nextDesc =
    input.description !== undefined
      ? input.description
        ? String(input.description).trim().slice(0, 500)
        : null
      : existing.description;
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(existing.is_active);
  const nextSort =
    input.sortOrder !== undefined && Number.isFinite(Number(input.sortOrder))
      ? Number(input.sortOrder)
      : Number(existing.sort_order);

  await tx.query(
    `UPDATE transport_expense_categories
        SET name = $3, description = $4, is_active = $5, sort_order = $6, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, categoryId, nextName, nextDesc, nextActive, nextSort]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TRANSPORT_CATEGORY_UPDATED',
    tableName: 'transport_expense_categories',
    recordId: categoryId,
    oldValues: { name: existing.name, isActive: existing.is_active },
    newValues: { name: nextName, isActive: nextActive, description: nextDesc },
  });

  const all = await listTransportExpenseCategories(tx, companyId, true);
  return all.find(c => c.id === categoryId)!;
}

// ============================================================================
// 4. TRANSPORT EXPENSES (CREATE, EDIT PENDING, APPROVE, REJECT)
// ============================================================================

const EXPENSE_SELECT_SQL = `
  SELECT te.*,
         v.company_name AS vendor_name,
         po.po_number,
         b.bill_number,
         so.sales_order_number,
         dn.delivery_number,
         COALESCE(att.att_count, 0)::text AS attachment_count
    FROM transport_expenses te
    LEFT JOIN vendors v ON v.company_id = te.company_id AND v.id = te.vendor_id
    LEFT JOIN purchase_orders po ON po.company_id = te.company_id AND po.id = te.purchase_order_id
    LEFT JOIN bills b ON b.company_id = te.company_id AND b.id = te.bill_id
    LEFT JOIN sales_orders so ON so.company_id = te.company_id AND so.id = te.sales_order_id
    LEFT JOIN delivery_notes dn ON dn.company_id = te.company_id AND dn.id = te.delivery_note_id
    LEFT JOIN (
      SELECT entity_id, COUNT(*) AS att_count
        FROM attachments
       WHERE company_id = $1 AND entity_type = 'transport_expense' AND is_current = TRUE
       GROUP BY entity_id
    ) att ON att.entity_id = te.id`;

function mapExpenseRow(r: any): TransportExpenseRecord {
  return {
    id: Number(r.id),
    expenseNumber: String(r.expense_number),
    expenseDate: toIsoDateStr(r.expense_date),
    categoryId: Number(r.category_id),
    categoryName: String(r.category_name),
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    description: String(r.description),
    vendorId: r.vendor_id != null ? Number(r.vendor_id) : null,
    vendorName: r.vendor_name ?? null,
    transporterName: r.transporter_name ?? r.vendor_name ?? null,
    purchaseOrderId: r.purchase_order_id != null ? Number(r.purchase_order_id) : null,
    poNumber: r.po_number ?? null,
    billId: r.bill_id != null ? Number(r.bill_id) : null,
    billNumber: r.bill_number ?? null,
    salesOrderId: r.sales_order_id != null ? Number(r.sales_order_id) : null,
    salesOrderNumber: r.sales_order_number ?? null,
    deliveryNoteId: r.delivery_note_id != null ? Number(r.delivery_note_id) : null,
    deliveryNumber: r.delivery_number ?? null,
    referenceNumber: r.reference_number ?? null,
    status: r.status as 'pending' | 'approved' | 'rejected',
    createdBy: r.created_by != null ? Number(r.created_by) : null,
    createdByUsername: r.created_by_username ?? null,
    submittedAt: toIsoTimestamp(r.submitted_at) || String(r.submitted_at),
    approvedBy: r.approved_by != null ? Number(r.approved_by) : null,
    approvedByUsername: r.approved_by_username ?? null,
    approvedAt: r.approved_at ? toIsoTimestamp(r.approved_at) : null,
    approvedWithShortfall: Boolean(r.approved_with_shortfall),
    rejectedBy: r.rejected_by != null ? Number(r.rejected_by) : null,
    rejectedByUsername: r.rejected_by_username ?? null,
    rejectedAt: r.rejected_at ? toIsoTimestamp(r.rejected_at) : null,
    rejectionReason: r.rejection_reason ?? null,
    notes: r.notes ?? null,
    attachmentCount: Number(r.attachment_count ?? 0),
    createdAt: toIsoTimestamp(r.created_at) || String(r.created_at),
    updatedAt: toIsoTimestamp(r.updated_at) || String(r.updated_at),
  };
}

export async function getTransportExpenseById(
  tx: Transaction,
  companyId: number,
  expenseId: number
): Promise<TransportExpenseRecord> {
  const res = await tx.query<any>(
    `${EXPENSE_SELECT_SQL}
      WHERE te.company_id = $1 AND te.id = $2
      LIMIT 1`,
    [companyId, expenseId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Transport expense not found', 'TRANSPORT_EXPENSE_NOT_FOUND');
  }
  return mapExpenseRow(res.rows[0]);
}

export async function listTransportExpenses(
  tx: Transaction,
  companyId: number,
  filters: {
    status?: string;
    categoryId?: number;
    vendorId?: number;
    startDate?: string;
    endDate?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{
  expenses: TransportExpenseRecord[];
  pagination: PaginationMeta;
  totals: { totalAmount: number; pendingAmount: number; approvedAmount: number; rejectedAmount: number };
}> {
  await ensureTransportReserveDefaults(tx, companyId);
  const conds: string[] = ['te.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;

  if (filters.status && ['pending', 'approved', 'rejected'].includes(filters.status)) {
    conds.push(`te.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.categoryId && Number.isInteger(filters.categoryId) && filters.categoryId > 0) {
    conds.push(`te.category_id = $${idx++}`);
    params.push(filters.categoryId);
  }
  if (filters.vendorId && Number.isInteger(filters.vendorId) && filters.vendorId > 0) {
    conds.push(`te.vendor_id = $${idx++}`);
    params.push(filters.vendorId);
  }
  if (filters.startDate && ISO_DATE_RE.test(filters.startDate)) {
    conds.push(`te.expense_date >= $${idx++}::DATE`);
    params.push(filters.startDate);
  }
  if (filters.endDate && ISO_DATE_RE.test(filters.endDate)) {
    conds.push(`te.expense_date <= $${idx++}::DATE`);
    params.push(filters.endDate);
  }
  if (filters.search && filters.search.trim()) {
    conds.push(
      `(te.expense_number ILIKE $${idx} OR te.description ILIKE $${idx} OR te.category_name ILIKE $${idx} OR COALESCE(te.transporter_name, '') ILIKE $${idx} OR COALESCE(v.company_name, '') ILIKE $${idx} OR COALESCE(te.reference_number, '') ILIKE $${idx})`
    );
    params.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const whereSql = conds.join(' AND ');
  const cntRes = await tx.query<{
    cnt: string;
    total_amt: string;
    pending_amt: string;
    approved_amt: string;
    rejected_amt: string;
  }>(
    `SELECT COUNT(*)::text AS cnt,
            COALESCE(SUM(te.amount), 0)::text AS total_amt,
            COALESCE(SUM(CASE WHEN te.status = 'pending' THEN te.amount ELSE 0 END), 0)::text AS pending_amt,
            COALESCE(SUM(CASE WHEN te.status = 'approved' THEN te.amount ELSE 0 END), 0)::text AS approved_amt,
            COALESCE(SUM(CASE WHEN te.status = 'rejected' THEN te.amount ELSE 0 END), 0)::text AS rejected_amt
       FROM transport_expenses te
       LEFT JOIN vendors v ON v.company_id = te.company_id AND v.id = te.vendor_id
      WHERE ${whereSql}`,
    params
  );

  const total = Number(cntRes.rows[0]?.cnt ?? 0);
  const limit = Math.min(250, Math.max(1, Number(filters.limit ?? 50)));
  const offset = Math.max(0, Number(filters.offset ?? 0));

  const res = await tx.query<any>(
    `${EXPENSE_SELECT_SQL}
      WHERE ${whereSql}
      ORDER BY te.expense_date DESC, te.id DESC
      LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  return {
    expenses: res.rows.map(mapExpenseRow),
    pagination: buildPaginationMeta(total, limit, offset),
    totals: {
      totalAmount: toMoneyNumber(parseDecimal4(cntRes.rows[0]?.total_amt ?? '0')),
      pendingAmount: toMoneyNumber(parseDecimal4(cntRes.rows[0]?.pending_amt ?? '0')),
      approvedAmount: toMoneyNumber(parseDecimal4(cntRes.rows[0]?.approved_amt ?? '0')),
      rejectedAmount: toMoneyNumber(parseDecimal4(cntRes.rows[0]?.rejected_amt ?? '0')),
    },
  };
}

export interface TransportExpenseWriteInput {
  expenseDate?: string;
  categoryId: number;
  amount: number | string;
  description: string;
  vendorId?: number | null;
  transporterName?: string | null;
  purchaseOrderId?: number | null;
  billId?: number | null;
  salesOrderId?: number | null;
  deliveryNoteId?: number | null;
  referenceNumber?: string | null;
  notes?: string | null;
}

async function resolveAndValidateExpenseRefs(
  tx: Transaction,
  companyId: number,
  input: TransportExpenseWriteInput,
  allowInactiveCategoryId?: number | null
) {
  await ensureTransportReserveDefaults(tx, companyId);
  const expenseDate = input.expenseDate
    ? assertValidIsoDate(input.expenseDate, 'expenseDate')
    : todayIsoDate();

  const categoryId = Number(input.categoryId);
  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    throw new AccountingError(400, 'Valid transport expense category is required', 'INVALID_CATEGORY');
  }
  const catRes = await tx.query<{ id: number; name: string; is_active: boolean }>(
    `SELECT id, name, is_active FROM transport_expense_categories WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, categoryId]
  );
  if (catRes.rows.length === 0) {
    throw new AccountingError(404, 'Transport expense category not found', 'CATEGORY_NOT_FOUND');
  }
  if (!catRes.rows[0].is_active && categoryId !== allowInactiveCategoryId) {
    throw new AccountingError(409, `Category "${catRes.rows[0].name}" is inactive`, 'CATEGORY_INACTIVE');
  }

  let amount4: bigint;
  try {
    amount4 = roundMoney4(parseDecimal4(input.amount));
  } catch {
    throw new AccountingError(400, 'Valid expense amount is required', 'INVALID_AMOUNT');
  }
  if (amount4 <= 0n) {
    throw new AccountingError(400, 'Expense amount must be greater than zero', 'INVALID_AMOUNT');
  }

  const description = String(input.description || '').trim();
  if (!description) {
    throw new AccountingError(400, 'Expense description/purpose is required', 'INVALID_DESCRIPTION');
  }

  let vendorId: number | null = input.vendorId ? Number(input.vendorId) : null;
  let transporterName = input.transporterName ? String(input.transporterName).trim().slice(0, 200) : null;
  if (vendorId != null) {
    if (!Number.isInteger(vendorId) || vendorId <= 0) {
      throw new AccountingError(400, 'Invalid supplier/vendor reference', 'INVALID_VENDOR');
    }
    const vRes = await tx.query<{ id: number; company_name: string }>(
      `SELECT id, company_name FROM vendors WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, vendorId]
    );
    if (vRes.rows.length === 0) {
      throw new AccountingError(404, 'Linked supplier/vendor not found in company', 'VENDOR_NOT_FOUND');
    }
    if (!transporterName) {
      transporterName = vRes.rows[0].company_name;
    }
  }

  let purchaseOrderId: number | null = input.purchaseOrderId ? Number(input.purchaseOrderId) : null;
  if (purchaseOrderId != null) {
    const poRes = await tx.query<{ id: number }>(
      `SELECT id FROM purchase_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, purchaseOrderId]
    );
    if (poRes.rows.length === 0) {
      throw new AccountingError(404, 'Linked purchase order not found in company', 'PO_NOT_FOUND');
    }
  }

  let billId: number | null = input.billId ? Number(input.billId) : null;
  if (billId != null) {
    const bRes = await tx.query<{ id: number }>(
      `SELECT id FROM bills WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, billId]
    );
    if (bRes.rows.length === 0) {
      throw new AccountingError(404, 'Linked supplier bill not found in company', 'BILL_NOT_FOUND');
    }
  }

  let salesOrderId: number | null = input.salesOrderId ? Number(input.salesOrderId) : null;
  if (salesOrderId != null) {
    const soRes = await tx.query<{ id: number }>(
      `SELECT id FROM sales_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, salesOrderId]
    );
    if (soRes.rows.length === 0) {
      throw new AccountingError(404, 'Linked sales order not found in company', 'SO_NOT_FOUND');
    }
  }

  let deliveryNoteId: number | null = input.deliveryNoteId ? Number(input.deliveryNoteId) : null;
  if (deliveryNoteId != null) {
    const dnRes = await tx.query<{ id: number }>(
      `SELECT id FROM delivery_notes WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, deliveryNoteId]
    );
    if (dnRes.rows.length === 0) {
      throw new AccountingError(404, 'Linked delivery note not found in company', 'DELIVERY_NOTE_NOT_FOUND');
    }
  }

  return {
    expenseDate,
    categoryId,
    categoryName: catRes.rows[0].name,
    amount4,
    description,
    vendorId,
    transporterName,
    purchaseOrderId,
    billId,
    salesOrderId,
    deliveryNoteId,
    referenceNumber: input.referenceNumber ? String(input.referenceNumber).trim().slice(0, 100) : null,
    notes: input.notes ? String(input.notes).trim().slice(0, 2000) : null,
  };
}

export async function createTransportExpense(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: TransportExpenseWriteInput
): Promise<TransportExpenseRecord> {
  const clean = await resolveAndValidateExpenseRefs(tx, companyId, input);
  const expenseNumber = await generateNextDocNumber(tx, companyId, 'transport_expenses', 'expense_number', 'TR-EXP');

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO transport_expenses (
       company_id, expense_number, expense_date, category_id, category_name,
       amount, description, vendor_id, transporter_name,
       purchase_order_id, bill_id, sales_order_id, delivery_note_id,
       reference_number, status, created_by, created_by_username, notes
     ) VALUES (
       $1, $2, $3::DATE, $4, $5,
       $6::NUMERIC(19,4), $7, $8, $9,
       $10, $11, $12, $13,
       $14, 'pending', $15, $16, $17
     ) RETURNING id`,
    [
      companyId,
      expenseNumber,
      clean.expenseDate,
      clean.categoryId,
      clean.categoryName,
      formatDecimal4(clean.amount4),
      clean.description,
      clean.vendorId,
      clean.transporterName,
      clean.purchaseOrderId,
      clean.billId,
      clean.salesOrderId,
      clean.deliveryNoteId,
      clean.referenceNumber,
      actor.userId,
      actor.username,
      clean.notes,
    ]
  );
  const expenseId = Number(ins.rows[0].id);

  const currency = await getCompanyCurrency(tx, companyId);
  await emitNotificationEvent(tx, companyId, actor, {
    eventType: 'transport_reserve.expense_submitted',
    category: 'system',
    priority: 'normal',
    channel: 'internal',
    recipientType: 'internal_role',
    recipientRole: 'Administrator',
    title: `Transport Expense Pending Approval: ${expenseNumber}`,
    message: `${actor.username} submitted ${expenseNumber} (${clean.categoryName}) for ${currency} ${formatDecimal2(clean.amount4)} — "${clean.description}".`,
    entityType: 'transport_expense',
    entityId: expenseId,
    idempotencyKey: `tr-exp-submitted-${companyId}-${expenseId}`,
    metadata: {
      expenseId,
      expenseNumber,
      amount: toMoneyNumber(clean.amount4),
      categoryName: clean.categoryName,
    },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TRANSPORT_EXPENSE_CREATED',
    tableName: 'transport_expenses',
    recordId: expenseId,
    newValues: {
      expenseNumber,
      expenseDate: clean.expenseDate,
      categoryName: clean.categoryName,
      amount: formatDecimal4(clean.amount4),
      status: 'pending',
    },
  });

  return getTransportExpenseById(tx, companyId, expenseId);
}

export async function updatePendingTransportExpense(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  expenseId: number,
  input: TransportExpenseWriteInput,
  options: { canManageAll?: boolean } = {}
): Promise<TransportExpenseRecord> {
  const existingRes = await tx.query<any>(
    `SELECT * FROM transport_expenses WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, expenseId]
  );
  if (existingRes.rows.length === 0) {
    throw new AccountingError(404, 'Transport expense not found', 'TRANSPORT_EXPENSE_NOT_FOUND');
  }
  const existing = existingRes.rows[0];
  if (existing.status !== 'pending') {
    throw new AccountingError(
      409,
      `Transport expense ${existing.expense_number} is already ${existing.status} and cannot be edited.`,
      'EXPENSE_NOT_EDITABLE'
    );
  }
  if (!options.canManageAll && Number(existing.created_by) !== actor.userId) {
    throw new AccountingError(
      403,
      'You can only edit pending transport expenses that you created.',
      'FORBIDDEN_EXPENSE_EDIT'
    );
  }

  const mergedInput: TransportExpenseWriteInput = {
    expenseDate: input.expenseDate !== undefined ? input.expenseDate : toIsoDateStr(existing.expense_date),
    categoryId: input.categoryId !== undefined ? input.categoryId : Number(existing.category_id),
    amount: input.amount !== undefined ? input.amount : existing.amount,
    description: input.description !== undefined ? input.description : String(existing.description),
    vendorId:
      input.vendorId !== undefined
        ? input.vendorId
        : (existing.vendor_id != null ? Number(existing.vendor_id) : null),
    transporterName: input.transporterName !== undefined ? input.transporterName : existing.transporter_name,
    purchaseOrderId:
      input.purchaseOrderId !== undefined
        ? input.purchaseOrderId
        : (existing.purchase_order_id != null ? Number(existing.purchase_order_id) : null),
    billId: input.billId !== undefined ? input.billId : (existing.bill_id != null ? Number(existing.bill_id) : null),
    salesOrderId:
      input.salesOrderId !== undefined
        ? input.salesOrderId
        : (existing.sales_order_id != null ? Number(existing.sales_order_id) : null),
    deliveryNoteId:
      input.deliveryNoteId !== undefined
        ? input.deliveryNoteId
        : (existing.delivery_note_id != null ? Number(existing.delivery_note_id) : null),
    referenceNumber:
      input.referenceNumber !== undefined ? input.referenceNumber : existing.reference_number,
    notes: input.notes !== undefined ? input.notes : existing.notes,
  };

  const clean = await resolveAndValidateExpenseRefs(tx, companyId, mergedInput, Number(existing.category_id));
  await tx.query(
    `UPDATE transport_expenses
        SET expense_date = $3::DATE,
            category_id = $4,
            category_name = $5,
            amount = $6::NUMERIC(19,4),
            description = $7,
            vendor_id = $8,
            transporter_name = $9,
            purchase_order_id = $10,
            bill_id = $11,
            sales_order_id = $12,
            delivery_note_id = $13,
            reference_number = $14,
            notes = $15,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      expenseId,
      clean.expenseDate,
      clean.categoryId,
      clean.categoryName,
      formatDecimal4(clean.amount4),
      clean.description,
      clean.vendorId,
      clean.transporterName,
      clean.purchaseOrderId,
      clean.billId,
      clean.salesOrderId,
      clean.deliveryNoteId,
      clean.referenceNumber,
      clean.notes,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TRANSPORT_EXPENSE_UPDATED',
    tableName: 'transport_expenses',
    recordId: expenseId,
    oldValues: {
      expenseDate: toIsoDateStr(existing.expense_date),
      categoryName: existing.category_name,
      amount: existing.amount,
      description: existing.description,
    },
    newValues: {
      expenseDate: clean.expenseDate,
      categoryName: clean.categoryName,
      amount: formatDecimal4(clean.amount4),
      description: clean.description,
    },
  });

  return getTransportExpenseById(tx, companyId, expenseId);
}

export async function approveTransportExpense(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  expenseId: number
): Promise<{
  expense: TransportExpenseRecord;
  ledgerEntry: TransportReserveLedgerRecord;
  availableBalance: number;
  isShortfall: boolean;
  shortfallAmount: number;
}> {
  await lockCompanyReserveSettings(tx, companyId);

  const expRes = await tx.query<any>(
    `SELECT * FROM transport_expenses WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, expenseId]
  );
  if (expRes.rows.length === 0) {
    throw new AccountingError(404, 'Transport expense not found', 'TRANSPORT_EXPENSE_NOT_FOUND');
  }
  const exp = expRes.rows[0];
  if (exp.status === 'approved') {
    throw new AccountingError(409, `Transport expense ${exp.expense_number} is already approved`, 'ALREADY_APPROVED');
  }
  if (exp.status === 'rejected') {
    throw new AccountingError(409, `Rejected expense ${exp.expense_number} cannot be approved`, 'ALREADY_REJECTED');
  }

  const amount4 = parseDecimal4(exp.amount);
  const currentBal4 = await getAuthoritativeLedgerBalance4(tx, companyId);
  const projectedBal4 = currentBal4 - amount4;
  const approvedWithShortfall = projectedBal4 < 0n;

  await tx.query(
    `UPDATE transport_expenses
        SET status = 'approved',
            approved_by = $3,
            approved_by_username = $4,
            approved_at = NOW(),
            approved_with_shortfall = $5,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, expenseId, actor.userId, actor.username, approvedWithShortfall]
  );

  const ledgerEntry = await appendLedgerEntry(tx, companyId, actor, {
    txnDate: toIsoDateStr(exp.expense_date),
    txnType: 'transport_expense',
    direction: 'debit',
    amount4,
    description: `${exp.category_name}: ${exp.description}${exp.transporter_name ? ` — ${exp.transporter_name}` : ''}`,
    transportExpenseId: expenseId,
    sourceType: 'transport_expense',
    sourceId: expenseId,
    sourceReference: String(exp.expense_number),
  });

  const currency = await getCompanyCurrency(tx, companyId);
  if (exp.created_by != null && Number(exp.created_by) !== actor.userId) {
    await emitNotificationEvent(tx, companyId, actor, {
      eventType: 'transport_reserve.expense_approved',
      category: 'system',
      priority: approvedWithShortfall ? 'high' : 'normal',
      channel: 'internal',
      recipientType: 'internal_user',
      recipientUserId: Number(exp.created_by),
      title: `Transport Expense Approved: ${exp.expense_number}`,
      message: `Your transport expense ${exp.expense_number} (${currency} ${formatDecimal2(amount4)}) was approved by ${actor.username}.${approvedWithShortfall ? ' Note: Transport Reserve Fund entered shortfall.' : ''}`,
      entityType: 'transport_expense',
      entityId: expenseId,
      idempotencyKey: `tr-exp-approved-${companyId}-${expenseId}`,
    });
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TRANSPORT_EXPENSE_APPROVED',
    tableName: 'transport_expenses',
    recordId: expenseId,
    oldValues: { status: 'pending' },
    newValues: {
      status: 'approved',
      expenseNumber: exp.expense_number,
      amount: formatDecimal4(amount4),
      approvedWithShortfall,
      ledgerTxnReference: ledgerEntry.txnReference,
      resultingBalance: formatDecimal4(projectedBal4),
    },
  });

  const updatedExpense = await getTransportExpenseById(tx, companyId, expenseId);
  return {
    expense: updatedExpense,
    ledgerEntry,
    availableBalance: toMoneyNumber(projectedBal4),
    isShortfall: projectedBal4 < 0n,
    shortfallAmount: projectedBal4 < 0n ? toMoneyNumber(absBigInt(projectedBal4)) : 0,
  };
}

export async function rejectTransportExpense(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  expenseId: number,
  reason?: string | null
): Promise<TransportExpenseRecord> {
  const expRes = await tx.query<any>(
    `SELECT * FROM transport_expenses WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, expenseId]
  );
  if (expRes.rows.length === 0) {
    throw new AccountingError(404, 'Transport expense not found', 'TRANSPORT_EXPENSE_NOT_FOUND');
  }
  const exp = expRes.rows[0];
  if (exp.status === 'approved') {
    throw new AccountingError(409, `Approved expense ${exp.expense_number} cannot be rejected`, 'ALREADY_APPROVED');
  }
  if (exp.status === 'rejected') {
    throw new AccountingError(409, `Transport expense ${exp.expense_number} is already rejected`, 'ALREADY_REJECTED');
  }

  const rejectionReason = String(reason || '').trim().slice(0, 1000) || 'Rejected by administrator';
  await tx.query(
    `UPDATE transport_expenses
        SET status = 'rejected',
            rejected_by = $3,
            rejected_by_username = $4,
            rejected_at = NOW(),
            rejection_reason = $5,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, expenseId, actor.userId, actor.username, rejectionReason]
  );

  const currency = await getCompanyCurrency(tx, companyId);
  if (exp.created_by != null && Number(exp.created_by) !== actor.userId) {
    await emitNotificationEvent(tx, companyId, actor, {
      eventType: 'transport_reserve.expense_rejected',
      category: 'system',
      priority: 'normal',
      channel: 'internal',
      recipientType: 'internal_user',
      recipientUserId: Number(exp.created_by),
      title: `Transport Expense Rejected: ${exp.expense_number}`,
      message: `Your transport expense ${exp.expense_number} (${currency} ${formatDecimal2(parseDecimal4(exp.amount))}) was rejected by ${actor.username}. Reason: ${rejectionReason}`,
      entityType: 'transport_expense',
      entityId: expenseId,
      idempotencyKey: `tr-exp-rejected-${companyId}-${expenseId}`,
    });
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TRANSPORT_EXPENSE_REJECTED',
    tableName: 'transport_expenses',
    recordId: expenseId,
    oldValues: { status: 'pending' },
    newValues: { status: 'rejected', rejectionReason },
  });

  return getTransportExpenseById(tx, companyId, expenseId);
}

// ============================================================================
// 5. MANUAL FUND ADDITIONS & ADJUSTMENTS (ADMIN ONLY)
// ============================================================================

export async function recordManualFundEntry(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    entryType: 'manual_addition' | 'manual_adjustment';
    direction?: 'credit' | 'debit';
    amount: number | string;
    txnDate?: string;
    reason: string;
    description?: string | null;
    sourceReference?: string | null;
  }
): Promise<{
  entry: TransportReserveLedgerRecord;
  availableBalance: number;
  isShortfall: boolean;
  shortfallAmount: number;
}> {
  if (input.entryType !== 'manual_addition' && input.entryType !== 'manual_adjustment') {
    throw new AccountingError(400, 'entryType must be manual_addition or manual_adjustment', 'INVALID_ENTRY_TYPE');
  }
  const direction: 'credit' | 'debit' =
    input.entryType === 'manual_addition'
      ? 'credit'
      : input.direction === 'debit'
      ? 'debit'
      : 'credit';

  let amount4: bigint;
  try {
    amount4 = roundMoney4(parseDecimal4(input.amount));
  } catch {
    throw new AccountingError(400, 'Valid positive amount is required', 'INVALID_AMOUNT');
  }
  if (amount4 <= 0n) {
    throw new AccountingError(400, 'Adjustment amount must be greater than zero', 'INVALID_AMOUNT');
  }

  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'Reason / justification is required for manual fund adjustments', 'REASON_REQUIRED');
  }

  const txnDate = input.txnDate ? assertValidIsoDate(input.txnDate, 'txnDate') : todayIsoDate();
  const sourceReference = input.sourceReference ? String(input.sourceReference).trim().slice(0, 100) : null;
  const description =
    input.description?.trim() ||
    (input.entryType === 'manual_addition'
      ? `Manual fund addition: ${reason}`
      : `Manual fund ${direction === 'credit' ? 'increase' : 'reduction'} adjustment: ${reason}`);

  const entry = await appendLedgerEntry(tx, companyId, actor, {
    txnDate,
    txnType: input.entryType,
    direction,
    amount4,
    description,
    sourceType: input.entryType,
    sourceReference: sourceReference || undefined,
    reason,
  });

  const currency = await getCompanyCurrency(tx, companyId);
  await emitNotificationEvent(tx, companyId, actor, {
    eventType: 'transport_reserve.manual_adjustment',
    category: 'system',
    priority: 'normal',
    channel: 'internal',
    recipientType: 'internal_role',
    recipientRole: 'Administrator',
    title: `Transport Reserve ${input.entryType === 'manual_addition' ? 'Manual Addition' : 'Manual Adjustment'}: ${entry.txnReference}`,
    message: `${actor.username} recorded a ${direction === 'credit' ? 'credit (+)' : 'debit (-)'} of ${currency} ${formatDecimal2(amount4)} (${entry.txnReference}). Reason: ${reason}`,
    entityType: 'transport_reserve_ledger',
    entityId: entry.id,
    idempotencyKey: `tr-manual-${companyId}-${entry.id}`,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: input.entryType === 'manual_addition' ? 'TRANSPORT_RESERVE_MANUAL_ADDITION' : 'TRANSPORT_RESERVE_MANUAL_ADJUSTMENT',
    tableName: 'transport_reserve_ledger',
    recordId: entry.id,
    newValues: {
      txnReference: entry.txnReference,
      entryType: input.entryType,
      direction,
      amount: formatDecimal4(amount4),
      txnDate,
      reason,
      sourceReference,
      runningBalance: entry.runningBalance,
    },
  });

  const bal4 = await getAuthoritativeLedgerBalance4(tx, companyId);
  return {
    entry,
    availableBalance: toMoneyNumber(bal4),
    isShortfall: bal4 < 0n,
    shortfallAmount: bal4 < 0n ? toMoneyNumber(absBigInt(bal4)) : 0,
  };
}

// ============================================================================
// 6. FUND SUMMARY, LEDGER STATEMENT, DASHBOARD & REPORTS
// ============================================================================

export async function getTransportReserveSummaryMetrics(
  tx: Transaction,
  companyId: number,
  dateFilter: { startDate?: string; endDate?: string } = {}
): Promise<TransportReserveSummaryMetrics> {
  await ensureTransportReserveDefaults(tx, companyId);
  const conds = ['company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (dateFilter.startDate && ISO_DATE_RE.test(dateFilter.startDate)) {
    conds.push(`txn_date >= $${idx++}::DATE`);
    params.push(dateFilter.startDate);
  }
  if (dateFilter.endDate && ISO_DATE_RE.test(dateFilter.endDate)) {
    conds.push(`txn_date <= $${idx++}::DATE`);
    params.push(dateFilter.endDate);
  }

  const lRes = await tx.query<any>(
    `SELECT
       COALESCE(SUM(CASE WHEN txn_type = 'sales_contribution' THEN amount ELSE 0 END), 0)::text AS total_contributions,
       COALESCE(SUM(CASE WHEN txn_type IN ('invoice_reversal', 'credit_memo_reversal') THEN amount ELSE 0 END), 0)::text AS total_reversals,
       COALESCE(SUM(CASE WHEN txn_type = 'manual_addition' THEN amount ELSE 0 END), 0)::text AS total_manual_additions,
       COALESCE(SUM(CASE WHEN txn_type = 'manual_adjustment' AND direction = 'credit' THEN amount ELSE 0 END), 0)::text AS total_manual_credits,
       COALESCE(SUM(CASE WHEN txn_type = 'manual_adjustment' AND direction = 'debit' THEN amount ELSE 0 END), 0)::text AS total_manual_debits,
       COALESCE(SUM(CASE WHEN txn_type = 'transport_expense' THEN amount ELSE 0 END), 0)::text AS total_approved_expenses,
       COALESCE(SUM(signed_amount), 0)::text AS available_balance
     FROM transport_reserve_ledger
    WHERE ${conds.join(' AND ')}`,
    params
  );
  const row = lRes.rows[0];

  const expRes = await tx.query<any>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'pending')::text AS pending_cnt,
       COALESCE(SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END), 0)::text AS pending_amt,
       COUNT(*) FILTER (WHERE status = 'approved')::text AS approved_cnt,
       COUNT(*) FILTER (WHERE status = 'rejected')::text AS rejected_cnt
     FROM transport_expenses
    WHERE company_id = $1`,
    [companyId]
  );
  const expRow = expRes.rows[0];

  const totalContributions4 = parseDecimal4(row.total_contributions);
  const totalReversals4 = parseDecimal4(row.total_reversals);
  const netContributions4 = totalContributions4 - totalReversals4;
  const totalManualAdd4 = parseDecimal4(row.total_manual_additions);
  const totalManualCredit4 = parseDecimal4(row.total_manual_credits);
  const totalManualDebit4 = parseDecimal4(row.total_manual_debits);
  const netManual4 = totalManualAdd4 + totalManualCredit4 - totalManualDebit4;
  const totalApprovedExp4 = parseDecimal4(row.total_approved_expenses);
  const availBal4 = parseDecimal4(row.available_balance);

  return {
    totalContributions: toMoneyNumber(totalContributions4),
    totalReversals: toMoneyNumber(totalReversals4),
    netContributions: toMoneyNumber(netContributions4),
    totalManualAdditions: toMoneyNumber(totalManualAdd4),
    totalManualCreditAdjustments: toMoneyNumber(totalManualCredit4),
    totalManualDebitAdjustments: toMoneyNumber(totalManualDebit4),
    netManualAdjustments: toMoneyNumber(netManual4),
    totalApprovedExpenses: toMoneyNumber(totalApprovedExp4),
    availableBalance: toMoneyNumber(availBal4),
    isShortfall: availBal4 < 0n,
    shortfallAmount: availBal4 < 0n ? toMoneyNumber(absBigInt(availBal4)) : 0,
    pendingApprovalCount: Number(expRow.pending_cnt ?? 0),
    pendingApprovalAmount: toMoneyNumber(parseDecimal4(expRow.pending_amt ?? '0')),
    approvedExpenseCount: Number(expRow.approved_cnt ?? 0),
    rejectedExpenseCount: Number(expRow.rejected_cnt ?? 0),
  };
}

export async function listTransportReserveLedger(
  tx: Transaction,
  companyId: number,
  filters: {
    startDate?: string;
    endDate?: string;
    txnType?: string;
    direction?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{
  entries: TransportReserveLedgerRecord[];
  pagination: PaginationMeta;
  summary: TransportReserveSummaryMetrics;
}> {
  await ensureTransportReserveDefaults(tx, companyId);
  const conds: string[] = ['l.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;

  if (filters.startDate && ISO_DATE_RE.test(filters.startDate)) {
    conds.push(`l.txn_date >= $${idx++}::DATE`);
    params.push(filters.startDate);
  }
  if (filters.endDate && ISO_DATE_RE.test(filters.endDate)) {
    conds.push(`l.txn_date <= $${idx++}::DATE`);
    params.push(filters.endDate);
  }
  if (
    filters.txnType &&
    [
      'sales_contribution',
      'transport_expense',
      'invoice_reversal',
      'credit_memo_reversal',
      'manual_addition',
      'manual_adjustment',
    ].includes(filters.txnType)
  ) {
    conds.push(`l.txn_type = $${idx++}`);
    params.push(filters.txnType);
  }
  if (filters.direction && ['credit', 'debit'].includes(filters.direction)) {
    conds.push(`l.direction = $${idx++}`);
    params.push(filters.direction);
  }
  if (filters.search && filters.search.trim()) {
    conds.push(
      `(l.txn_reference ILIKE $${idx} OR l.description ILIKE $${idx} OR COALESCE(l.source_reference, '') ILIKE $${idx} OR COALESCE(l.reason, '') ILIKE $${idx} OR COALESCE(i.invoice_number, '') ILIKE $${idx} OR COALESCE(c.company_name, '') ILIKE $${idx} OR COALESCE(te.expense_number, '') ILIKE $${idx})`
    );
    params.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const whereSql = conds.join(' AND ');
  const cntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM transport_reserve_ledger l
       LEFT JOIN invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN transport_expenses te ON te.company_id = l.company_id AND te.id = l.transport_expense_id
      WHERE ${whereSql}`,
    params
  );
  const total = Number(cntRes.rows[0]?.cnt ?? 0);
  const limit = Math.min(500, Math.max(1, Number(filters.limit ?? 50)));
  const offset = Math.max(0, Number(filters.offset ?? 0));

  const res = await tx.query<any>(
    `SELECT l.*,
            i.invoice_number,
            c.company_name AS customer_name,
            cm.credit_number,
            te.expense_number
       FROM transport_reserve_ledger l
       LEFT JOIN invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN credit_memos cm ON cm.company_id = l.company_id AND cm.id = l.credit_memo_id
       LEFT JOIN transport_expenses te ON te.company_id = l.company_id AND te.id = l.transport_expense_id
      WHERE ${whereSql}
      ORDER BY l.txn_date DESC, l.id DESC
      LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  const summary = await getTransportReserveSummaryMetrics(tx, companyId);

  return {
    entries: res.rows.map(mapLedgerRow),
    pagination: buildPaginationMeta(total, limit, offset),
    summary,
  };
}

export async function getTransportReserveDashboard(tx: Transaction, companyId: number) {
  const { settings } = await getTransportReserveSettings(tx, companyId);
  const summary = await getTransportReserveSummaryMetrics(tx, companyId);
  const currency = await getCompanyCurrency(tx, companyId);

  const monthlyRes = await tx.query<{
    month_key: string;
    contributions: string;
    reversals: string;
    manual_additions: string;
    expenses: string;
    net_change: string;
  }>(
    `SELECT TO_CHAR(txn_date, 'YYYY-MM') AS month_key,
            COALESCE(SUM(CASE WHEN txn_type = 'sales_contribution' THEN amount ELSE 0 END), 0)::text AS contributions,
            COALESCE(SUM(CASE WHEN txn_type IN ('invoice_reversal', 'credit_memo_reversal') THEN amount ELSE 0 END), 0)::text AS reversals,
            COALESCE(SUM(CASE WHEN txn_type IN ('manual_addition', 'manual_adjustment') THEN signed_amount ELSE 0 END), 0)::text AS manual_additions,
            COALESCE(SUM(CASE WHEN txn_type = 'transport_expense' THEN amount ELSE 0 END), 0)::text AS expenses,
            COALESCE(SUM(signed_amount), 0)::text AS net_change
       FROM transport_reserve_ledger
      WHERE company_id = $1
      GROUP BY TO_CHAR(txn_date, 'YYYY-MM')
      ORDER BY month_key ASC
      LIMIT 12`,
    [companyId]
  );

  const catRes = await tx.query<{
    category_id: number;
    category_name: string;
    expense_count: string;
    total_amount: string;
  }>(
    `SELECT te.category_id, te.category_name,
            COUNT(*)::text AS expense_count,
            COALESCE(SUM(te.amount), 0)::text AS total_amount
       FROM transport_expenses te
      WHERE te.company_id = $1 AND te.status = 'approved'
      GROUP BY te.category_id, te.category_name
      ORDER BY SUM(te.amount) DESC`,
    [companyId]
  );

  const pendingList = await listTransportExpenses(tx, companyId, { status: 'pending', limit: 10, offset: 0 });
  const recentLedger = await listTransportReserveLedger(tx, companyId, { limit: 10, offset: 0 });

  return {
    currency,
    settings,
    summary,
    monthlyTrend: monthlyRes.rows.map(m => ({
      month: m.month_key,
      contributions: toMoneyNumber(parseDecimal4(m.contributions)),
      reversals: toMoneyNumber(parseDecimal4(m.reversals)),
      netContributions: toMoneyNumber(parseDecimal4(m.contributions) - parseDecimal4(m.reversals)),
      manualAdditions: toMoneyNumber(parseDecimal4(m.manual_additions)),
      expenses: toMoneyNumber(parseDecimal4(m.expenses)),
      netChange: toMoneyNumber(parseDecimal4(m.net_change)),
    })),
    categoryBreakdown: catRes.rows.map(c => ({
      categoryId: Number(c.category_id),
      categoryName: c.category_name,
      count: Number(c.expense_count),
      totalAmount: toMoneyNumber(parseDecimal4(c.total_amount)),
    })),
    pendingExpenses: pendingList.expenses,
    recentTransactions: recentLedger.entries,
  };
}

export async function getTransportExpenseLinkOptions(tx: Transaction, companyId: number) {
  const [vendorsRes, posRes, billsRes, sosRes, dnsRes] = await Promise.all([
    tx.query<{ id: number; name: string; company_name: string }>(
      `SELECT id, name, company_name FROM vendors WHERE company_id = $1 AND is_active = TRUE ORDER BY LOWER(company_name) ASC LIMIT 300`,
      [companyId]
    ),
    tx.query<{ id: number; po_number: string; vendor_name: string | null; po_date: string; total: string }>(
      `SELECT po.id, po.po_number, v.company_name AS vendor_name, po.po_date::text, po.total::text
         FROM purchase_orders po
         LEFT JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
        WHERE po.company_id = $1 AND po.status <> 'cancelled'
        ORDER BY po.po_date DESC, po.id DESC LIMIT 200`,
      [companyId]
    ),
    tx.query<{ id: number; bill_number: string; vendor_name: string | null; bill_date: string; total: string }>(
      `SELECT b.id, b.bill_number, v.company_name AS vendor_name, b.bill_date::text, b.total::text
         FROM bills b
         LEFT JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
        WHERE b.company_id = $1 AND b.status <> 'voided'
        ORDER BY b.bill_date DESC, b.id DESC LIMIT 200`,
      [companyId]
    ),
    tx.query<{ id: number; sales_order_number: string; customer_name: string | null; order_date: string }>(
      `SELECT so.id, so.sales_order_number, c.company_name AS customer_name, so.order_date::text
         FROM sales_orders so
         LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
        WHERE so.company_id = $1 AND so.status <> 'cancelled'
        ORDER BY so.order_date DESC, so.id DESC LIMIT 200`,
      [companyId]
    ),
    tx.query<{ id: number; delivery_number: string; customer_name: string | null; dispatch_date: string; status: string }>(
      `SELECT dn.id, dn.delivery_number, c.company_name AS customer_name, dn.dispatch_date::text, dn.status
         FROM delivery_notes dn
         LEFT JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
        WHERE dn.company_id = $1 AND dn.status <> 'cancelled'
        ORDER BY dn.dispatch_date DESC, dn.id DESC LIMIT 200`,
      [companyId]
    ),
  ]);

  return {
    vendors: vendorsRes.rows.map(v => ({
      id: Number(v.id),
      name: v.company_name || v.name,
    })),
    purchaseOrders: posRes.rows.map(p => ({
      id: Number(p.id),
      poNumber: p.po_number,
      vendorName: p.vendor_name,
      date: toIsoDateStr(p.po_date),
      total: toMoneyNumber(parseDecimal4(p.total)),
    })),
    bills: billsRes.rows.map(b => ({
      id: Number(b.id),
      billNumber: b.bill_number,
      vendorName: b.vendor_name,
      date: toIsoDateStr(b.bill_date),
      total: toMoneyNumber(parseDecimal4(b.total)),
    })),
    salesOrders: sosRes.rows.map(s => ({
      id: Number(s.id),
      salesOrderNumber: s.sales_order_number,
      customerName: s.customer_name,
      date: toIsoDateStr(s.order_date),
    })),
    deliveryNotes: dnsRes.rows.map(d => ({
      id: Number(d.id),
      deliveryNumber: d.delivery_number,
      customerName: d.customer_name,
      date: toIsoDateStr(d.dispatch_date),
      status: d.status,
    })),
  };
}

// ============================================================================
// 7. DEDICATED REPORTS & EXCEL EXPORT
// ============================================================================

export type TransportReserveReportType =
  | 'fund-statement'
  | 'monthly-summary'
  | 'expense-details'
  | 'sales-contributions';

export async function getTransportReserveReport(
  tx: Transaction,
  companyId: number,
  reportType: TransportReserveReportType,
  filters: {
    startDate?: string;
    endDate?: string;
    search?: string;
    categoryId?: number;
    status?: string;
    txnType?: string;
    limit?: number;
    offset?: number;
  } = {}
) {
  await ensureTransportReserveDefaults(tx, companyId);
  const currency = await getCompanyCurrency(tx, companyId);

  if (reportType === 'fund-statement') {
    const ledger = await listTransportReserveLedger(tx, companyId, {
      startDate: filters.startDate,
      endDate: filters.endDate,
      txnType: filters.txnType,
      search: filters.search,
      limit: filters.limit ?? 200,
      offset: filters.offset ?? 0,
    });
    const periodSummary = await getTransportReserveSummaryMetrics(tx, companyId, {
      startDate: filters.startDate,
      endDate: filters.endDate,
    });
    return {
      reportType,
      currency,
      periodSummary,
      overallSummary: ledger.summary,
      rows: ledger.entries,
      pagination: ledger.pagination,
    };
  }

  if (reportType === 'monthly-summary') {
    const conds = ['company_id = $1'];
    const params: unknown[] = [companyId];
    let idx = 2;
    if (filters.startDate && ISO_DATE_RE.test(filters.startDate)) {
      conds.push(`txn_date >= $${idx++}::DATE`);
      params.push(filters.startDate);
    }
    if (filters.endDate && ISO_DATE_RE.test(filters.endDate)) {
      conds.push(`txn_date <= $${idx++}::DATE`);
      params.push(filters.endDate);
    }

    const res = await tx.query<any>(
      `SELECT TO_CHAR(txn_date, 'YYYY-MM') AS month_key,
              COALESCE(SUM(CASE WHEN txn_type = 'sales_contribution' THEN amount ELSE 0 END), 0)::text AS contributions,
              COALESCE(SUM(CASE WHEN txn_type IN ('invoice_reversal', 'credit_memo_reversal') THEN amount ELSE 0 END), 0)::text AS reversals,
              COALESCE(SUM(CASE WHEN txn_type = 'manual_addition' THEN amount ELSE 0 END), 0)::text AS manual_additions,
              COALESCE(SUM(CASE WHEN txn_type = 'manual_adjustment' THEN signed_amount ELSE 0 END), 0)::text AS manual_adjustments,
              COALESCE(SUM(CASE WHEN txn_type = 'transport_expense' THEN amount ELSE 0 END), 0)::text AS approved_expenses,
              COALESCE(SUM(signed_amount), 0)::text AS net_change,
              COUNT(*) FILTER (WHERE txn_type = 'sales_contribution')::text AS invoice_count,
              COUNT(*) FILTER (WHERE txn_type = 'transport_expense')::text AS expense_count
         FROM transport_reserve_ledger
        WHERE ${conds.join(' AND ')}
        GROUP BY TO_CHAR(txn_date, 'YYYY-MM')
        ORDER BY month_key DESC`,
      params
    );

    const rows = res.rows.map((r: any) => {
      const contrib4 = parseDecimal4(r.contributions);
      const rev4 = parseDecimal4(r.reversals);
      const manAdd4 = parseDecimal4(r.manual_additions);
      const manAdj4 = parseDecimal4(r.manual_adjustments);
      const exp4 = parseDecimal4(r.approved_expenses);
      const net4 = parseDecimal4(r.net_change);
      return {
        month: r.month_key,
        invoiceCount: Number(r.invoice_count),
        expenseCount: Number(r.expense_count),
        contributions: toMoneyNumber(contrib4),
        reversals: toMoneyNumber(rev4),
        netContributions: toMoneyNumber(contrib4 - rev4),
        manualAdditions: toMoneyNumber(manAdd4),
        manualAdjustments: toMoneyNumber(manAdj4),
        approvedExpenses: toMoneyNumber(exp4),
        netChange: toMoneyNumber(net4),
      };
    });

    return {
      reportType,
      currency,
      rows,
      totals: {
        contributions: rows.reduce((s, r) => s + r.contributions, 0),
        reversals: rows.reduce((s, r) => s + r.reversals, 0),
        netContributions: rows.reduce((s, r) => s + r.netContributions, 0),
        manualAdditions: rows.reduce((s, r) => s + r.manualAdditions, 0),
        manualAdjustments: rows.reduce((s, r) => s + r.manualAdjustments, 0),
        approvedExpenses: rows.reduce((s, r) => s + r.approvedExpenses, 0),
        netChange: rows.reduce((s, r) => s + r.netChange, 0),
      },
    };
  }

  if (reportType === 'expense-details') {
    const expResult = await listTransportExpenses(tx, companyId, {
      status: filters.status,
      categoryId: filters.categoryId,
      startDate: filters.startDate,
      endDate: filters.endDate,
      search: filters.search,
      limit: filters.limit ?? 200,
      offset: filters.offset ?? 0,
    });
    return {
      reportType,
      currency,
      rows: expResult.expenses,
      pagination: expResult.pagination,
      totals: expResult.totals,
    };
  }

  // sales-contributions report
  const conds = [
    `l.company_id = $1`,
    `l.txn_type IN ('sales_contribution', 'invoice_reversal', 'credit_memo_reversal')`,
  ];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (filters.startDate && ISO_DATE_RE.test(filters.startDate)) {
    conds.push(`l.txn_date >= $${idx++}::DATE`);
    params.push(filters.startDate);
  }
  if (filters.endDate && ISO_DATE_RE.test(filters.endDate)) {
    conds.push(`l.txn_date <= $${idx++}::DATE`);
    params.push(filters.endDate);
  }
  if (filters.search && filters.search.trim()) {
    conds.push(
      `(l.txn_reference ILIKE $${idx} OR COALESCE(i.invoice_number, '') ILIKE $${idx} OR COALESCE(c.company_name, '') ILIKE $${idx} OR COALESCE(cm.credit_number, '') ILIKE $${idx})`
    );
    params.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const whereSql = conds.join(' AND ');
  const cntRes = await tx.query<{ cnt: string; contrib: string; rev: string }>(
    `SELECT COUNT(*)::text AS cnt,
            COALESCE(SUM(CASE WHEN l.txn_type = 'sales_contribution' THEN l.amount ELSE 0 END), 0)::text AS contrib,
            COALESCE(SUM(CASE WHEN l.txn_type IN ('invoice_reversal', 'credit_memo_reversal') THEN l.amount ELSE 0 END), 0)::text AS rev
       FROM transport_reserve_ledger l
       LEFT JOIN invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN credit_memos cm ON cm.company_id = l.company_id AND cm.id = l.credit_memo_id
      WHERE ${whereSql}`,
    params
  );
  const total = Number(cntRes.rows[0]?.cnt ?? 0);
  const limit = Math.min(500, Math.max(1, Number(filters.limit ?? 200)));
  const offset = Math.max(0, Number(filters.offset ?? 0));

  const res = await tx.query<any>(
    `SELECT l.*,
            i.invoice_number,
            i.status AS invoice_status,
            i.tax_amount::text AS invoice_tax_amount,
            i.total::text AS invoice_total,
            c.company_name AS customer_name,
            cm.credit_number,
            NULL::text AS expense_number
       FROM transport_reserve_ledger l
       LEFT JOIN invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN credit_memos cm ON cm.company_id = l.company_id AND cm.id = l.credit_memo_id
      WHERE ${whereSql}
      ORDER BY l.txn_date DESC, l.id DESC
      LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  const contrib4 = parseDecimal4(cntRes.rows[0]?.contrib ?? '0');
  const rev4 = parseDecimal4(cntRes.rows[0]?.rev ?? '0');

  return {
    reportType,
    currency,
    rows: res.rows.map((r: any) => ({
      ...mapLedgerRow(r),
      invoiceStatus: r.invoice_status ?? null,
      invoiceTaxAmount: r.invoice_tax_amount != null ? toMoneyNumber(parseDecimal4(r.invoice_tax_amount)) : null,
      invoiceTotal: r.invoice_total != null ? toMoneyNumber(parseDecimal4(r.invoice_total)) : null,
    })),
    pagination: buildPaginationMeta(total, limit, offset),
    totals: {
      totalContributions: toMoneyNumber(contrib4),
      totalReversals: toMoneyNumber(rev4),
      netContributions: toMoneyNumber(contrib4 - rev4),
    },
  };
}

export async function exportTransportReserveReportExcel(
  tx: Transaction,
  companyId: number,
  reportType: TransportReserveReportType,
  filters: {
    startDate?: string;
    endDate?: string;
    search?: string;
    categoryId?: number;
    status?: string;
    txnType?: string;
  } = {}
): Promise<Buffer> {
  const report = await getTransportReserveReport(tx, companyId, reportType, {
    ...filters,
    limit: 2000,
    offset: 0,
  });

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Prime Printing ERP';
  wb.created = new Date();

  const compRes = await tx.query<{ name: string }>(
    `SELECT name FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const companyName = compRes.rows[0]?.name || 'Company';

  const sheetTitleMap: Record<TransportReserveReportType, string> = {
    'fund-statement': 'Fund Statement',
    'monthly-summary': 'Monthly Summary',
    'expense-details': 'Transport Expenses',
    'sales-contributions': 'Sales Contributions',
  };

  const ws = wb.addWorksheet(sheetTitleMap[reportType]);
  ws.addRow([`${companyName} — Transport Reserve: ${sheetTitleMap[reportType]}`]);
  ws.addRow([
    `Currency: ${report.currency}`,
    filters.startDate ? `From: ${filters.startDate}` : 'From: Beginning',
    filters.endDate ? `To: ${filters.endDate}` : 'To: Latest',
    `Generated: ${new Date().toISOString().slice(0, 10)}`,
  ]);
  ws.addRow([]);

  if (reportType === 'fund-statement') {
    const headers = [
      'Ref',
      'Date',
      'Type',
      'Direction',
      'Source Ref',
      'Description',
      `Credit (${report.currency})`,
      `Debit (${report.currency})`,
      `Running Balance (${report.currency})`,
      'User',
    ];
    const hdrRow = ws.addRow(headers);
    hdrRow.font = { bold: true };
    for (const r of (report as any).rows as TransportReserveLedgerRecord[]) {
      ws.addRow([
        r.txnReference,
        r.txnDate,
        r.txnType,
        r.direction.toUpperCase(),
        r.sourceReference || '',
        r.description,
        r.direction === 'credit' ? r.amount : 0,
        r.direction === 'debit' ? r.amount : 0,
        r.runningBalance,
        r.createdByUsername || 'system',
      ]);
    }
  } else if (reportType === 'monthly-summary') {
    const headers = [
      'Month',
      'Invoices',
      'Approved Expenses Count',
      `Contributions (${report.currency})`,
      `Reversals (${report.currency})`,
      `Net Contributions (${report.currency})`,
      `Manual Additions (${report.currency})`,
      `Manual Adjustments (${report.currency})`,
      `Approved Expenses (${report.currency})`,
      `Net Fund Change (${report.currency})`,
    ];
    const hdrRow = ws.addRow(headers);
    hdrRow.font = { bold: true };
    for (const r of (report as any).rows) {
      ws.addRow([
        r.month,
        r.invoiceCount,
        r.expenseCount,
        r.contributions,
        r.reversals,
        r.netContributions,
        r.manualAdditions,
        r.manualAdjustments,
        r.approvedExpenses,
        r.netChange,
      ]);
    }
  } else if (reportType === 'expense-details') {
    const headers = [
      'Expense #',
      'Date',
      'Category',
      'Status',
      `Amount (${report.currency})`,
      'Description',
      'Supplier / Transporter',
      'Linked PO',
      'Linked Bill',
      'Linked SO',
      'Linked Delivery',
      'Shortfall Approved',
      'Submitted By',
      'Approved / Rejected By',
    ];
    const hdrRow = ws.addRow(headers);
    hdrRow.font = { bold: true };
    for (const r of (report as any).rows as TransportExpenseRecord[]) {
      ws.addRow([
        r.expenseNumber,
        r.expenseDate,
        r.categoryName,
        r.status,
        r.amount,
        r.description,
        r.transporterName || r.vendorName || '',
        r.poNumber || '',
        r.billNumber || '',
        r.salesOrderNumber || '',
        r.deliveryNumber || '',
        r.approvedWithShortfall ? 'YES' : 'NO',
        r.createdByUsername || '',
        r.approvedByUsername || r.rejectedByUsername || '',
      ]);
    }
  } else {
    const headers = [
      'Txn Ref',
      'Date',
      'Type',
      'Invoice #',
      'Customer',
      'Credit Memo #',
      `Invoice Subtotal Excl. Tax (${report.currency})`,
      'Rate %',
      `Signed Impact (${report.currency})`,
      `Running Balance (${report.currency})`,
    ];
    const hdrRow = ws.addRow(headers);
    hdrRow.font = { bold: true };
    for (const r of (report as any).rows) {
      ws.addRow([
        r.txnReference,
        r.txnDate,
        r.txnType,
        r.invoiceNumber || r.sourceReference || '',
        r.customerName || '',
        r.creditNumber || '',
        r.invoiceSubtotalExclTax ?? 0,
        r.ratePercent ?? 0,
        r.signedAmount,
        r.runningBalance,
      ]);
    }
  }

  ws.columns.forEach(col => {
    col.width = 18;
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

// ============================================================================
// 8. INTERNAL ESTIMATION, CUSTOMER ACCUMULATION & RECONCILIATION
// ============================================================================

export interface TransportReserveEstimateResult {
  reservePercentage: number;
  effectiveDate: string;
  currency: string;
  subtotalExclTaxBase: number;
  estimatedContribution: number;
}

export async function estimateTransportReserveContribution(
  tx: Transaction,
  companyId: number,
  input: {
    subtotalExclTax: string | number | bigint;
    exchangeRate?: string | number | null;
  }
): Promise<TransportReserveEstimateResult> {
  await ensureTransportReserveDefaults(tx, companyId);
  const { settings } = await getTransportReserveSettings(tx, companyId);
  const currency = await getCompanyCurrency(tx, companyId);

  const rawSubtotal4 =
    typeof input.subtotalExclTax === 'bigint'
      ? input.subtotalExclTax
      : parseDecimal4(input.subtotalExclTax ?? 0);
  const exchangeRate6 = parseDecimal6(input.exchangeRate ?? 1);
  const safeRate6 = exchangeRate6 > 0n ? exchangeRate6 : 1_000_000n;
  const baseSubtotal4 =
    rawSubtotal4 > 0n ? convertForeign4ToBase4(rawSubtotal4, safeRate6, 'HALF_EVEN') : 0n;

  const pct4 = parseDecimal4(settings.reservePercentage);
  const contribution4 =
    pct4 > 0n && baseSubtotal4 > 0n
      ? roundMoney4(divRoundBigInt(baseSubtotal4 * pct4, 1_000_000n, 'HALF_EVEN'))
      : 0n;

  return {
    reservePercentage: settings.reservePercentage,
    effectiveDate: settings.effectiveDate,
    currency,
    subtotalExclTaxBase: toMoneyNumber(baseSubtotal4),
    estimatedContribution: toMoneyNumber(contribution4),
  };
}

export interface CustomerTransportReserveSummary {
  customerId: number;
  customerName: string;
  currency: string;
  grossContributions: number;
  reversals: number;
  netAccumulatedContributions: number;
  contributingInvoiceCount: number;
  ledgerEntryCount: number;
  lastContributionDate: string | null;
}

export async function getCustomerTransportReserveSummary(
  tx: Transaction,
  companyId: number,
  customerId: number
): Promise<CustomerTransportReserveSummary> {
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new AccountingError(400, 'Invalid customer id', 'INVALID_CUSTOMER_ID');
  }

  const custRes = await tx.query<{ id: number; customer_name: string }>(
    `SELECT id, COALESCE(NULLIF(TRIM(company_name), ''), name) AS customer_name
       FROM customers
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }

  await ensureTransportReserveDefaults(tx, companyId);
  const currency = await getCompanyCurrency(tx, companyId);

  const aggRes = await tx.query<{
    gross_contributions: string;
    reversals: string;
    contributing_invoice_count: string;
    ledger_entry_count: string;
    last_contribution_date: string | null;
  }>(
    `SELECT
       COALESCE(SUM(CASE WHEN l.txn_type = 'sales_contribution' THEN l.amount ELSE 0 END), 0)::text AS gross_contributions,
       COALESCE(SUM(CASE WHEN l.txn_type IN ('invoice_reversal', 'credit_memo_reversal') THEN l.amount ELSE 0 END), 0)::text AS reversals,
       COUNT(DISTINCT l.invoice_id) FILTER (WHERE l.txn_type = 'sales_contribution')::text AS contributing_invoice_count,
       COUNT(*)::text AS ledger_entry_count,
       MAX(l.txn_date) FILTER (WHERE l.txn_type = 'sales_contribution')::text AS last_contribution_date
     FROM transport_reserve_ledger l
     JOIN invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
    WHERE l.company_id = $1
      AND i.customer_id = $2
      AND l.txn_type IN ('sales_contribution', 'invoice_reversal', 'credit_memo_reversal')`,
    [companyId, customerId]
  );

  const row = aggRes.rows[0];
  const gross4 = parseDecimal4(row?.gross_contributions ?? '0');
  const rev4 = parseDecimal4(row?.reversals ?? '0');
  const net4 = gross4 - rev4;

  return {
    customerId: Number(custRes.rows[0].id),
    customerName: String(custRes.rows[0].customer_name || ''),
    currency,
    grossContributions: toMoneyNumber(gross4),
    reversals: toMoneyNumber(rev4),
    netAccumulatedContributions: toMoneyNumber(net4),
    contributingInvoiceCount: Number(row?.contributing_invoice_count ?? 0),
    ledgerEntryCount: Number(row?.ledger_entry_count ?? 0),
    lastContributionDate: row?.last_contribution_date ? toIsoDateStr(row.last_contribution_date) : null,
  };
}

export interface TransportReserveReconciliationRow {
  invoiceId: number;
  invoiceNumber: string;
  invoiceDate: string;
  customerId: number;
  customerName: string;
  invoiceStatus: string;
  subtotalExclTaxBase: number;
  contributionTxnRef: string | null;
  ratePercent: number | null;
  expectedContribution: number;
  postedContribution: number;
  reversedAmount: number;
  netContribution: number;
  status: 'matched' | 'reversed' | 'not_applicable_zero_rate' | 'discrepancy';
  discrepancies: string[];
}

export interface TransportReserveReconciliationResponse {
  currency: string;
  settings: TransportReserveSettingsRecord;
  ledgerIntegrity: {
    authoritativeBalance: number;
    latestRunningBalance: number;
    componentCalculatedBalance: number;
    variance: number;
    isBalanced: boolean;
  };
  expenseReconciliation: {
    approvedExpensesTotal: number;
    ledgerExpensesTotal: number;
    approvedMissingLedgerCount: number;
    variance: number;
    isBalanced: boolean;
  };
  salesSummary: {
    eligibleInvoiceCount: number;
    eligibleSubtotalExclTaxBase: number;
    contributedInvoiceCount: number;
    postedGrossContributions: number;
    postedReversals: number;
    netSalesContributions: number;
    discrepancyCount: number;
  };
  rows: TransportReserveReconciliationRow[];
  pagination: PaginationMeta;
}

export async function getTransportReserveReconciliation(
  tx: Transaction,
  companyId: number,
  filters: {
    startDate?: string;
    endDate?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<TransportReserveReconciliationResponse> {
  await ensureTransportReserveDefaults(tx, companyId);
  const { settings } = await getTransportReserveSettings(tx, companyId);
  const currency = await getCompanyCurrency(tx, companyId);

  const authBal4 = await getAuthoritativeLedgerBalance4(tx, companyId);
  const latestRowRes = await tx.query<{ running_balance: string }>(
    `SELECT running_balance::text
       FROM transport_reserve_ledger
      WHERE company_id = $1
      ORDER BY id DESC
      LIMIT 1`,
    [companyId]
  );
  const latestRunBal4 =
    latestRowRes.rows.length > 0 ? parseDecimal4(latestRowRes.rows[0].running_balance) : 0n;

  const summary = await getTransportReserveSummaryMetrics(tx, companyId);
  const componentBal4 =
    parseDecimal4(summary.netContributions) +
    parseDecimal4(summary.netManualAdjustments) -
    parseDecimal4(summary.totalApprovedExpenses);
  const ledgerVariance4 = authBal4 - latestRunBal4;
  const ledgerBalanced = authBal4 === latestRunBal4 && authBal4 === componentBal4;

  const expCheckRes = await tx.query<{
    approved_total: string;
    ledger_total: string;
    missing_count: string;
  }>(
    `SELECT
       COALESCE((SELECT SUM(amount) FROM transport_expenses WHERE company_id = $1 AND status = 'approved'), 0)::text AS approved_total,
       COALESCE((SELECT SUM(amount) FROM transport_reserve_ledger WHERE company_id = $1 AND txn_type = 'transport_expense'), 0)::text AS ledger_total,
       (SELECT COUNT(*)::text
          FROM transport_expenses te
          LEFT JOIN transport_reserve_ledger l
                 ON l.company_id = te.company_id
                AND l.transport_expense_id = te.id
                AND l.txn_type = 'transport_expense'
         WHERE te.company_id = $1
           AND te.status = 'approved'
           AND l.id IS NULL) AS missing_count`,
    [companyId]
  );
  const expRow = expCheckRes.rows[0];
  const approvedExp4 = parseDecimal4(expRow?.approved_total ?? '0');
  const ledgerExp4 = parseDecimal4(expRow?.ledger_total ?? '0');
  const missingExpCount = Number(expRow?.missing_count ?? 0);
  const expVariance4 = approvedExp4 - ledgerExp4;

  const conds: string[] = ['i.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;

  if (filters.startDate && ISO_DATE_RE.test(filters.startDate)) {
    conds.push(`i.invoice_date >= $${idx++}::DATE`);
    params.push(filters.startDate);
  }
  if (filters.endDate && ISO_DATE_RE.test(filters.endDate)) {
    conds.push(`i.invoice_date <= $${idx++}::DATE`);
    params.push(filters.endDate);
  }
  if (filters.search && filters.search.trim()) {
    conds.push(
      `(i.invoice_number ILIKE $${idx} OR COALESCE(c.company_name, c.name, '') ILIKE $${idx} OR COALESCE(sc.txn_reference, '') ILIKE $${idx})`
    );
    params.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const whereSql = conds.join(' AND ');
  const allRes = await tx.query<{
    invoice_id: number;
    invoice_number: string;
    invoice_date: string;
    customer_id: number;
    customer_name: string;
    invoice_status: string;
    subtotal: string;
    contribution_id: number | null;
    contribution_txn_ref: string | null;
    rate_percent: string | null;
    posted_contribution: string;
    reversed_amount: string;
  }>(
    `SELECT i.id AS invoice_id,
            i.invoice_number,
            i.invoice_date::text AS invoice_date,
            i.customer_id,
            COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) AS customer_name,
            i.status AS invoice_status,
            COALESCE(i.subtotal, 0)::text AS subtotal,
            sc.id AS contribution_id,
            sc.txn_reference AS contribution_txn_ref,
            sc.rate_percent::text AS rate_percent,
            COALESCE(sc.amount, 0)::text AS posted_contribution,
            COALESCE((
              SELECT SUM(rv.amount)
                FROM transport_reserve_ledger rv
               WHERE rv.company_id = i.company_id
                 AND rv.invoice_id = i.id
                 AND rv.txn_type IN ('invoice_reversal', 'credit_memo_reversal')
            ), 0)::text AS reversed_amount
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN transport_reserve_ledger sc
              ON sc.company_id = i.company_id
             AND sc.invoice_id = i.id
             AND sc.txn_type = 'sales_contribution'
      WHERE ${whereSql}
      ORDER BY i.invoice_date DESC, i.id DESC`,
    params
  );

  let eligibleSubtotal4 = 0n;
  let contributedInvoiceCount = 0;
  let postedGross4 = 0n;
  let postedRev4 = 0n;
  let discrepancyCount = 0;

  const fullRows: TransportReserveReconciliationRow[] = allRes.rows.map(r => {
    const subtotal4 = parseDecimal4(r.subtotal);
    const posted4 = parseDecimal4(r.posted_contribution);
    const reversed4 = parseDecimal4(r.reversed_amount);
    const net4 = posted4 - reversed4;
    const rate4 = r.rate_percent != null ? parseDecimal4(r.rate_percent) : null;
    const expected4 =
      r.contribution_id != null && rate4 != null && rate4 > 0n && subtotal4 > 0n
        ? roundMoney4(divRoundBigInt(subtotal4 * rate4, 1_000_000n, 'HALF_EVEN'))
        : 0n;

    eligibleSubtotal4 += subtotal4;
    if (r.contribution_id != null) {
      contributedInvoiceCount++;
    }
    postedGross4 += posted4;
    postedRev4 += reversed4;

    const discrepancies: string[] = [];
    if (r.contribution_id != null && posted4 !== expected4) {
      discrepancies.push(
        `Posted contribution (${formatDecimal2(posted4)}) differs from expected rate × subtotal (${formatDecimal2(expected4)})`
      );
    }
    if (r.invoice_status === 'voided' && r.contribution_id != null && net4 !== 0n) {
      discrepancies.push(
        `Voided invoice retains unreversed net contribution (${formatDecimal2(net4)})`
      );
    }
    if (reversed4 > posted4) {
      discrepancies.push('Reversed amount exceeds original posted contribution');
    }

    let status: TransportReserveReconciliationRow['status'];
    if (discrepancies.length > 0) {
      status = 'discrepancy';
      discrepancyCount++;
    } else if (r.invoice_status === 'voided') {
      status = 'reversed';
    } else if (r.contribution_id == null) {
      status = 'not_applicable_zero_rate';
    } else {
      status = 'matched';
    }

    return {
      invoiceId: Number(r.invoice_id),
      invoiceNumber: String(r.invoice_number),
      invoiceDate: toIsoDateStr(r.invoice_date),
      customerId: Number(r.customer_id),
      customerName: String(r.customer_name || ''),
      invoiceStatus: String(r.invoice_status),
      subtotalExclTaxBase: toMoneyNumber(subtotal4),
      contributionTxnRef: r.contribution_txn_ref ?? null,
      ratePercent: r.rate_percent != null ? Number(r.rate_percent) : null,
      expectedContribution: toMoneyNumber(expected4),
      postedContribution: toMoneyNumber(posted4),
      reversedAmount: toMoneyNumber(reversed4),
      netContribution: toMoneyNumber(net4),
      status,
      discrepancies,
    };
  });

  const limit = Math.min(250, Math.max(1, Number(filters.limit ?? 50)));
  const offset = Math.max(0, Number(filters.offset ?? 0));
  const pagedRows = fullRows.slice(offset, offset + limit);

  return {
    currency,
    settings,
    ledgerIntegrity: {
      authoritativeBalance: toMoneyNumber(authBal4),
      latestRunningBalance: toMoneyNumber(latestRunBal4),
      componentCalculatedBalance: toMoneyNumber(componentBal4),
      variance: toMoneyNumber(ledgerVariance4),
      isBalanced: ledgerBalanced,
    },
    expenseReconciliation: {
      approvedExpensesTotal: toMoneyNumber(approvedExp4),
      ledgerExpensesTotal: toMoneyNumber(ledgerExp4),
      approvedMissingLedgerCount: missingExpCount,
      variance: toMoneyNumber(expVariance4),
      isBalanced: expVariance4 === 0n && missingExpCount === 0,
    },
    salesSummary: {
      eligibleInvoiceCount: fullRows.length,
      eligibleSubtotalExclTaxBase: toMoneyNumber(eligibleSubtotal4),
      contributedInvoiceCount,
      postedGrossContributions: toMoneyNumber(postedGross4),
      postedReversals: toMoneyNumber(postedRev4),
      netSalesContributions: toMoneyNumber(postedGross4 - postedRev4),
      discrepancyCount,
    },
    rows: pagedRows,
    pagination: buildPaginationMeta(fullRows.length, limit, offset),
  };
}

