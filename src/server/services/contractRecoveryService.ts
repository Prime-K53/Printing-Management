import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import {
  formatDecimal2,
  formatDecimal4,
  parseDecimal4,
  toMoneyNumber,
} from '../../shared/decimal.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError, postJournalEntry, type ActorContext } from './accountingEngine.ts';
import { getCompanySigInterestRatePct } from './customerAgreementService.ts';
import {
  approveApprovalRequest,
  consumeApprovalRequest,
  evaluateApprovalGate,
  getApprovalRequest,
  listApprovalRequests,
  rejectApprovalRequest,
  type ApprovalActionType,
} from './approvalService.ts';
import { appendAgreementAudit, formatMalawiLocalTime } from './customerAgreementService.ts';

export type SigStatus =
  | 'not_available'
  | 'available_not_received'
  | 'received'
  | 'window_running'
  | 'window_expired'
  | 'overdue'
  | 'partially_settled'
  | 'fully_settled';

export type RecoveryStage =
  | 'sig_received'
  | 'reminder_day_7'
  | 'reminder_day_12'
  | 'deadline_expired_day_15'
  | 'demand_day_30'
  | 'escalation_day_60'
  | 'interest_stopped_settled';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const ANNUAL_DENOMINATOR = 100n * 10_000n * 365n; // rate% * SCALE4 * 365 days

export const CONTRACT_RECOVERY_APPROVAL_ACTIONS: ApprovalActionType[] = [
  'sig_receipt_date_correction',
  'sig_batch_correction',
  'contract_interest_posting',
  'contract_interest_waiver',
  'contract_demand_dispatch',
  'contract_credit_suspension',
  'contract_payment_extension',
  'credit_hold_release',
];

function toIsoDate(value: unknown): string {
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value ?? '').slice(0, 10);
}

function parseIsoDateUtc(dateStr: string | Date): Date {
  const clean = toIsoDate(dateStr);
  if (!ISO_DATE_RE.test(clean)) {
    throw new AccountingError(400, `Invalid ISO date "${dateStr}" (expected YYYY-MM-DD)`, 'INVALID_DATE');
  }
  const [y, m, d] = clean.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addCalendarDaysIso(dateStr: string, days: number): string {
  const dt = parseIsoDateUtc(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const a = parseIsoDateUtc(fromIso).getTime();
  const b = parseIsoDateUtc(toIso).getTime();
  return Math.round((b - a) / DAY_MS);
}

export function todayUtcIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function divRoundHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error('Denominator must be positive');
  const neg = numerator < 0n;
  const absNum = neg ? -numerator : numerator;
  let q = absNum / denominator;
  const r = absNum % denominator;
  const twiceR = r * 2n;
  if (twiceR > denominator || (twiceR === denominator && q % 2n === 1n)) {
    q += 1n;
  }
  return neg ? -q : q;
}

/**
 * Pure exact BigInt uncapped simple interest calculation:
 *   Interest = P × (annualRatePct / 100) × (overdueDays / 365)
 *
 * Returns a 4-decimal scaled BigInt (1.0000 === 10000n).
 * Zero JavaScript floating-point math is used.
 * No compounding. No cap.
 */
export function computeSimpleInterest4(
  principal4: bigint,
  annualRatePct: string | number | bigint,
  overdueDays: number
): bigint {
  if (principal4 <= 0n || overdueDays <= 0) return 0n;
  const rate4 = parseDecimal4(annualRatePct);
  if (rate4 <= 0n) return 0n;
  const numerator = principal4 * rate4 * BigInt(overdueDays);
  return divRoundHalfEven(numerator, ANNUAL_DENOMINATOR);
}

export interface InterestPaymentSlice {
  paymentDate: string; // YYYY-MM-DD
  amount: string; // exact decimal string
  paymentNumber?: string | null;
}

export interface InterestSegment {
  fromDate: string;
  toDate: string;
  days: number;
  eligiblePrincipal4: string;
  eligiblePrincipal: string;
  interest4: string;
  interest: string;
}

export interface InterestCalculationResult {
  formula: string;
  annualRatePct: string;
  actualReceiptDate: string | null;
  paymentWindowDays: number;
  paymentDeadlineDate: string | null;
  interestStartDate: string | null;
  asOfDate: string;
  originalPrincipal: string;
  paymentsApplied: string;
  eligiblePrincipal: string;
  overdueDays: number;
  dailyInterest: string;
  accruedInterest: string;
  accruedInterest4: string;
  isInterestStopped: boolean;
  settledDate: string | null;
  sigStatus: SigStatus;
  segments: InterestSegment[];
}

/**
 * Authoritative piecewise simple-interest schedule calculator.
 * - Never charges interest before actual school receipt of SIG authorisation.
 * - Never charges interest during the 14-calendar-day payment window.
 * - Starts on Day 15 (deadlineDate + 1 calendar day).
 * - Reduces eligible principal cleanly as approved invoice payments are allocated.
 * - Never compounds or charges interest on interest, penalties, or fees.
 * - Has no artificial maximum cap; stops only when eligible principal reaches 0.
 */
export function calculateSigInterestSchedule(params: {
  originalPrincipal: string | number;
  annualRatePct?: string | number;
  actualReceiptDate: string | null;
  paymentWindowDays?: number;
  extendedDeadlineDate?: string | null;
  asOfDate: string;
  payments?: InterestPaymentSlice[];
}): InterestCalculationResult {
  const windowDays = Math.max(1, Number(params.paymentWindowDays ?? 14));
  const rateStr = formatDecimal4(parseDecimal4(params.annualRatePct ?? 10));
  const ratePctDisplay = Number(rateStr).toFixed(2).replace(/\.00$/, '');
  const original4 = parseDecimal4(params.originalPrincipal);
  const asOf = toIsoDate(params.asOfDate);

  const sortedPayments = [...(params.payments || [])]
    .filter(p => p.paymentDate && ISO_DATE_RE.test(toIsoDate(p.paymentDate)))
    .map(p => ({
      paymentDate: toIsoDate(p.paymentDate),
      amount4: parseDecimal4(p.amount),
      paymentNumber: p.paymentNumber || null,
    }))
    .filter(p => p.amount4 > 0n)
    .sort((a, b) => a.paymentDate.localeCompare(b.paymentDate));

  // Total non-voided payments applied up to asOfDate
  const appliedUpToAsOf4 = sortedPayments
    .filter(p => p.paymentDate <= asOf)
    .reduce((acc, p) => acc + p.amount4, 0n);
  const currentEligible4 = original4 > appliedUpToAsOf4 ? original4 - appliedUpToAsOf4 : 0n;

  if (!params.actualReceiptDate) {
    return {
      formula: `Interest = P × (${ratePctDisplay}% / 100) × (D / 365) — awaiting actual SIG receipt`,
      annualRatePct: rateStr,
      actualReceiptDate: null,
      paymentWindowDays: windowDays,
      paymentDeadlineDate: null,
      interestStartDate: null,
      asOfDate: asOf,
      originalPrincipal: formatDecimal4(original4),
      paymentsApplied: formatDecimal4(appliedUpToAsOf4),
      eligiblePrincipal: formatDecimal4(currentEligible4),
      overdueDays: 0,
      dailyInterest: '0.0000',
      accruedInterest: '0.00',
      accruedInterest4: '0.0000',
      isInterestStopped: currentEligible4 === 0n,
      settledDate: currentEligible4 === 0n ? (sortedPayments[sortedPayments.length - 1]?.paymentDate ?? null) : null,
      sigStatus: currentEligible4 === 0n && original4 > 0n ? 'fully_settled' : 'not_available',
      segments: [],
    };
  }

  const receiptDate = toIsoDate(params.actualReceiptDate);
  const baseDeadline = addCalendarDaysIso(receiptDate, windowDays);
  const extIso = params.extendedDeadlineDate ? toIsoDate(params.extendedDeadlineDate) : null;
  const effectiveDeadline =
    extIso && ISO_DATE_RE.test(extIso) && extIso > baseDeadline
      ? extIso
      : baseDeadline;
  const interestStart = addCalendarDaysIso(effectiveDeadline, 1); // Day 15

  // Payments made on or before deadline reduce principal before interest begins.
  let runningPrincipal4 = original4;
  let settledDate: string | null = null;
  for (const p of sortedPayments) {
    if (p.paymentDate <= effectiveDeadline) {
      runningPrincipal4 = runningPrincipal4 > p.amount4 ? runningPrincipal4 - p.amount4 : 0n;
      if (runningPrincipal4 === 0n && !settledDate) settledDate = p.paymentDate;
    }
  }

  if (runningPrincipal4 === 0n && original4 > 0n) {
    return {
      formula: `Interest = P × (${ratePctDisplay}% / 100) × (D / 365) — principal fully settled within payment window`,
      annualRatePct: rateStr,
      actualReceiptDate: receiptDate,
      paymentWindowDays: windowDays,
      paymentDeadlineDate: effectiveDeadline,
      interestStartDate: interestStart,
      asOfDate: asOf,
      originalPrincipal: formatDecimal4(original4),
      paymentsApplied: formatDecimal4(appliedUpToAsOf4),
      eligiblePrincipal: '0.0000',
      overdueDays: 0,
      dailyInterest: '0.0000',
      accruedInterest: '0.00',
      accruedInterest4: '0.0000',
      isInterestStopped: true,
      settledDate,
      sigStatus: 'fully_settled',
      segments: [],
    };
  }

  // Still before or inside the 14-day payment window
  if (asOf <= effectiveDeadline) {
    const partial = appliedUpToAsOf4 > 0n && currentEligible4 > 0n;
    return {
      formula: `Interest = P × (${ratePctDisplay}% / 100) × (D / 365) — payment window running until ${effectiveDeadline}`,
      annualRatePct: rateStr,
      actualReceiptDate: receiptDate,
      paymentWindowDays: windowDays,
      paymentDeadlineDate: effectiveDeadline,
      interestStartDate: interestStart,
      asOfDate: asOf,
      originalPrincipal: formatDecimal4(original4),
      paymentsApplied: formatDecimal4(appliedUpToAsOf4),
      eligiblePrincipal: formatDecimal4(currentEligible4),
      overdueDays: 0,
      dailyInterest: '0.0000',
      accruedInterest: '0.00',
      accruedInterest4: '0.0000',
      isInterestStopped: false,
      settledDate: null,
      sigStatus: partial ? 'partially_settled' : asOf === receiptDate ? 'received' : 'window_running',
      segments: [],
    };
  }

  // Piecewise daily walk from interestStart through asOfDate (inclusive)
  // Example: if interestStart = 2026-01-15 and asOf = 2026-01-15 => 1 overdue day.
  const segments: InterestSegment[] = [];
  let cursor = interestStart;
  let totalInterest4 = 0n;
  let totalOverdueDays = 0;

  const overduePayments = sortedPayments.filter(
    p => p.paymentDate >= interestStart && p.paymentDate <= asOf
  );

  for (const p of overduePayments) {
    if (runningPrincipal4 === 0n) break;
    if (p.paymentDate > cursor) {
      const endPrev = addCalendarDaysIso(p.paymentDate, -1);
      const segDays = diffCalendarDays(cursor, endPrev) + 1;
      if (segDays > 0) {
        const segInt4 = computeSimpleInterest4(runningPrincipal4, rateStr, segDays);
        totalInterest4 += segInt4;
        totalOverdueDays += segDays;
        segments.push({
          fromDate: cursor,
          toDate: endPrev,
          days: segDays,
          eligiblePrincipal4: formatDecimal4(runningPrincipal4),
          eligiblePrincipal: formatDecimal2(runningPrincipal4),
          interest4: formatDecimal4(segInt4),
          interest: formatDecimal2(segInt4),
        });
      }
      cursor = p.paymentDate;
    }
    // Apply payment reducing eligible principal on p.paymentDate (interest stops when P hits 0)
    runningPrincipal4 = runningPrincipal4 > p.amount4 ? runningPrincipal4 - p.amount4 : 0n;
    if (runningPrincipal4 === 0n) {
      settledDate = p.paymentDate;
    }
  }

  if (runningPrincipal4 > 0n && cursor <= asOf) {
    const segDays = diffCalendarDays(cursor, asOf) + 1;
    if (segDays > 0) {
      const segInt4 = computeSimpleInterest4(runningPrincipal4, rateStr, segDays);
      totalInterest4 += segInt4;
      totalOverdueDays += segDays;
      segments.push({
        fromDate: cursor,
        toDate: asOf,
        days: segDays,
        eligiblePrincipal4: formatDecimal4(runningPrincipal4),
        eligiblePrincipal: formatDecimal2(runningPrincipal4),
        interest4: formatDecimal4(segInt4),
        interest: formatDecimal2(segInt4),
      });
    }
  }

  const dailyInterest4 =
    runningPrincipal4 > 0n ? computeSimpleInterest4(runningPrincipal4, rateStr, 1) : 0n;

  const isStopped = runningPrincipal4 === 0n;
  const sigStatus: SigStatus = isStopped
    ? 'fully_settled'
    : appliedUpToAsOf4 > 0n
    ? 'partially_settled'
    : 'overdue';

  return {
    formula: `Interest = P × (${ratePctDisplay}% / 100) × (D / 365)`,
    annualRatePct: rateStr,
    actualReceiptDate: receiptDate,
    paymentWindowDays: windowDays,
    paymentDeadlineDate: effectiveDeadline,
    interestStartDate: interestStart,
    asOfDate: asOf,
    originalPrincipal: formatDecimal4(original4),
    paymentsApplied: formatDecimal4(appliedUpToAsOf4),
    eligiblePrincipal: formatDecimal4(runningPrincipal4),
    overdueDays: totalOverdueDays,
    dailyInterest: formatDecimal4(dailyInterest4),
    accruedInterest: formatDecimal2(totalInterest4),
    accruedInterest4: formatDecimal4(totalInterest4),
    isInterestStopped: isStopped,
    settledDate,
    sigStatus,
    segments,
  };
}

async function appendSigHistory(
  tx: Transaction,
  params: {
    companyId: number;
    sigId: number;
    eventType: string;
    previousStatus?: string | null;
    newStatus?: string | null;
    previousReceiptDate?: string | null;
    newReceiptDate?: string | null;
    reason?: string | null;
    approvalRequestId?: number | null;
    actorUserId?: number | null;
    metadata?: Record<string, unknown>;
  }
) {
  await tx.query(
    `INSERT INTO contract_sig_history (
       company_id, sig_authorisation_id, event_type,
       previous_status, new_status, previous_receipt_date, new_receipt_date,
       reason, approval_request_id, actor_user_id, metadata_json
     ) VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,$11::jsonb)`,
    [
      params.companyId,
      params.sigId,
      params.eventType,
      params.previousStatus ?? null,
      params.newStatus ?? null,
      params.previousReceiptDate ?? null,
      params.newReceiptDate ?? null,
      params.reason ?? null,
      params.approvalRequestId ?? null,
      params.actorUserId ?? null,
      JSON.stringify(params.metadata || {}),
    ]
  );
}

async function loadInvoicePaymentSlices(
  tx: Transaction,
  companyId: number,
  invoiceId: number | null
): Promise<InterestPaymentSlice[]> {
  if (!invoiceId) return [];
  const res = await tx.query<{
    payment_date: string;
    amount: string;
    payment_number: string;
  }>(
    `SELECT p.payment_date::text AS payment_date,
            pa.amount::text AS amount,
            p.payment_number
       FROM payment_allocations pa
       JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
      WHERE pa.company_id = $1
        AND pa.invoice_id = $2
        AND p.is_voided = FALSE
      ORDER BY p.payment_date ASC, pa.id ASC`,
    [companyId, invoiceId]
  );
  return res.rows.map(r => ({
    paymentDate: toIsoDate(r.payment_date),
    amount: r.amount,
    paymentNumber: r.payment_number,
  }));
}

async function loadSigRowWithContext(tx: Transaction, companyId: number, sigId: number) {
  const res = await tx.query<any>(
    `SELECT s.*,
            c.company_name AS customer_name,
            c.customer_status,
            c.account_role,
            c.school_parent_customer_id,
            cb.branch_name,
            a.contract_reference,
            a.status AS agreement_status,
            v.version_label,
            v.interest_method AS agreement_interest_method,
            v.interest_rate_annual_pct::text AS agreement_annual_rate,
            v.late_payment_fee_pct::text AS agreement_legacy_fee_pct,
            v.rendered_sections,
            i.invoice_number,
            i.invoice_date::text AS invoice_date,
            i.due_date::text AS invoice_due_date,
            i.total::text AS invoice_total,
            i.subtotal::text AS invoice_subtotal,
            i.amount_paid::text AS invoice_amount_paid,
            i.balance_due::text AS invoice_balance_due,
            i.status AS invoice_status
       FROM contract_sig_authorisations s
       JOIN customers c ON c.company_id = s.company_id AND c.id = s.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = s.company_id AND cb.id = s.branch_id
       LEFT JOIN customer_agreements a ON a.company_id = s.company_id AND a.id = s.agreement_id
       LEFT JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
       LEFT JOIN invoices i ON i.company_id = s.company_id AND i.id = s.invoice_id
      WHERE s.company_id = $1 AND s.id = $2
      LIMIT 1`,
    [companyId, sigId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'SIG authorisation record not found', 'SIG_NOT_FOUND');
  }
  return res.rows[0];
}

function getOriginalPrincipalForSig(row: any): string {
  // Authoritative principal is the original invoice total (never altered by interest postings).
  // Falls back to authorised_amount only when not yet linked to an invoice.
  if (row.invoice_id && row.invoice_total != null) return String(row.invoice_total);
  if (row.authorised_amount != null) return String(row.authorised_amount);
  return '0.0000';
}

function contractPermitsCreditSuspension(row: any): boolean {
  if (row.agreement_status !== 'executed') return false;
  const sections = Array.isArray(row.rendered_sections) ? row.rendered_sections : [];
  const text = JSON.stringify(sections).toLowerCase();
  return text.includes('suspend deliveries') || text.includes('suspend further');
}

export async function recordSigAuthorisation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    agreementId: number;
    invoiceId?: number | null;
    sigReference?: string | null;
    authorisedAmount?: string | number | null;
    issueDate?: string | null;
    actualReceiptDate?: string | null;
    availableNotReceived?: boolean;
    evidenceAttachmentId?: number | null;
    evidenceNote?: string | null;
    disputeNote?: string | null;
    promiseToPayDate?: string | null;
    promiseToPayNote?: string | null;
  }
) {
  const agrRes = await tx.query<any>(
    `SELECT a.id, a.customer_id, a.branch_id, a.contract_reference, a.status,
            v.version_label, v.interest_rate_annual_pct::text, v.interest_method, v.payment_due_days
       FROM customer_agreements a
       LEFT JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, input.agreementId]
  );
  if (agrRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer agreement not found', 'AGREEMENT_NOT_FOUND');
  }
  const agr = agrRes.rows[0];

  if (input.invoiceId) {
    const invRes = await tx.query<any>(
      `SELECT id, customer_id, total::text, status FROM invoices
        WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, input.invoiceId]
    );
    if (invRes.rows.length === 0) {
      throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
    }
    if (Number(invRes.rows[0].customer_id) !== Number(agr.customer_id)) {
      throw new AccountingError(
        409,
        'Branch/department isolation violation: invoice belongs to a different customer billing account than this contract.',
        'ACCOUNT_MISMATCH'
      );
    }
  }

  const issueDate = input.issueDate && ISO_DATE_RE.test(input.issueDate) ? input.issueDate : null;
  const actualReceiptDate =
    input.actualReceiptDate && ISO_DATE_RE.test(input.actualReceiptDate)
      ? input.actualReceiptDate
      : null;

  if (actualReceiptDate && issueDate && actualReceiptDate < issueDate) {
    throw new AccountingError(
      400,
      'Actual school receipt date cannot be earlier than the SIG authorisation issue date',
      'INVALID_RECEIPT_DATE'
    );
  }

  const windowDays = Math.max(1, Number(agr.payment_due_days ?? 14));
  const deadline = actualReceiptDate ? addCalendarDaysIso(actualReceiptDate, windowDays) : null;
  const interestStart = deadline ? addCalendarDaysIso(deadline, 1) : null;
  const initialStatus: SigStatus = actualReceiptDate
    ? 'window_running'
    : input.availableNotReceived
    ? 'available_not_received'
    : 'not_available';

  const interestMethod = agr.interest_method || 'simple_annual_365';
  const defaultRatePct = await getCompanySigInterestRatePct(tx, companyId);
  const annualRate = agr.interest_rate_annual_pct ?? String(defaultRatePct);

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO contract_sig_authorisations (
       company_id, customer_id, branch_id, agreement_id, invoice_id,
       sig_reference, authorised_amount, issue_date, actual_receipt_date,
       evidence_attachment_id, evidence_note, sig_status, payment_window_days,
       payment_deadline_date, interest_start_date, annual_interest_rate_pct, interest_method,
       verification_status, dispute_note, promise_to_pay_date, promise_to_pay_note,
       recorded_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7::numeric(19,4),$8::date,$9::date,$10,$11,$12,$13,$14::date,$15::date,$16::numeric(7,4),$17,'unverified',$18,$19::date,$20,$21
     )
     RETURNING id`,
    [
      companyId,
      Number(agr.customer_id),
      agr.branch_id ? Number(agr.branch_id) : null,
      Number(agr.id),
      input.invoiceId ?? null,
      input.sigReference?.trim() || null,
      input.authorisedAmount != null && input.authorisedAmount !== ''
        ? formatDecimal4(parseDecimal4(input.authorisedAmount))
        : null,
      issueDate,
      actualReceiptDate,
      input.evidenceAttachmentId ?? null,
      input.evidenceNote?.trim() || null,
      initialStatus,
      windowDays,
      deadline,
      interestStart,
      annualRate,
      interestMethod,
      input.disputeNote?.trim() || null,
      input.promiseToPayDate && ISO_DATE_RE.test(input.promiseToPayDate) ? input.promiseToPayDate : null,
      input.promiseToPayNote?.trim() || null,
      actor.userId,
    ]
  );
  const sigId = Number(ins.rows[0].id);

  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'sig_recorded',
    newStatus: initialStatus,
    newReceiptDate: actualReceiptDate,
    reason: input.evidenceNote?.trim() || 'Initial SIG authorisation tracking record created',
    actorUserId: actor.userId,
    metadata: {
      sigReference: input.sigReference || null,
      issueDate,
      actualReceiptDate,
      paymentDeadlineDate: deadline,
      interestStartDate: interestStart,
      agreementVersion: agr.version_label,
    },
  });

  await appendAgreementAudit(tx, {
    companyId,
    agreementId: Number(agr.id),
    eventType: 'sig_authorisation_recorded',
    actorType: 'staff',
    actorUserId: actor.userId,
    metadata: { sigId, sigStatus: initialStatus, actualReceiptDate, paymentDeadlineDate: deadline },
  });

  return getSigDetail(tx, companyId, sigId);
}

export async function verifySigAuthorisation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  sigId: number,
  note?: string | null
) {
  const cur = await loadSigRowWithContext(tx, companyId, sigId);
  if (!cur.actual_receipt_date) {
    throw new AccountingError(
      400,
      'Cannot verify SIG receipt before an actual school receipt date is recorded',
      'RECEIPT_DATE_MISSING'
    );
  }
  await tx.query(
    `UPDATE contract_sig_authorisations
        SET verification_status = 'verified', verified_by = $3, verified_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, sigId, actor.userId]
  );
  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'sig_receipt_verified',
    previousStatus: cur.sig_status,
    newStatus: cur.sig_status,
    previousReceiptDate: cur.actual_receipt_date ? toIsoDate(cur.actual_receipt_date) : null,
    newReceiptDate: cur.actual_receipt_date ? toIsoDate(cur.actual_receipt_date) : null,
    reason: note?.trim() || 'SIG actual receipt date verified',
    actorUserId: actor.userId,
  });
  return getSigDetail(tx, companyId, sigId);
}

/**
 * Corrections to a VERIFIED SIG receipt date require authorised human approval
 * via the existing maker-checker approval_requests workflow + mandatory reason.
 */
export async function requestOrApplySigReceiptDateCorrection(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  sigId: number,
  input: {
    newReceiptDate: string;
    reason: string;
    approvalRequestId?: number | null;
  }
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A reason is required to correct a SIG receipt date', 'REASON_REQUIRED');
  }
  if (!ISO_DATE_RE.test(String(input.newReceiptDate || ''))) {
    throw new AccountingError(400, 'newReceiptDate must be YYYY-MM-DD', 'INVALID_DATE');
  }
  const cur = await loadSigRowWithContext(tx, companyId, sigId);
  const oldReceiptDate = cur.actual_receipt_date ? toIsoDate(cur.actual_receipt_date) : null;
  if (cur.issue_date && input.newReceiptDate < toIsoDate(cur.issue_date)) {
    throw new AccountingError(400, 'Receipt date cannot be before SIG issue date', 'INVALID_RECEIPT_DATE');
  }

  // Always require maker-checker approval when correcting an already-verified receipt date!
  let consumedApprovalId: number | null = null;
  if (cur.verification_status === 'verified' || cur.verification_status === 'correction_pending') {
    const payload = {
      sigId,
      agreementId: Number(cur.agreement_id),
      previousReceiptDate: oldReceiptDate,
      newReceiptDate: input.newReceiptDate,
      reason: cleanReason,
    };
    // Ensure policy is active with threshold 0 so every verified date change requires approval
    await tx.query(
      `INSERT INTO approval_policies (company_id, action_type, threshold_amount, is_enabled, require_note)
       VALUES ($1, 'sig_receipt_date_correction', 0.0000, TRUE, TRUE)
       ON CONFLICT (company_id, action_type) DO UPDATE SET is_enabled = TRUE, threshold_amount = 0.0000`,
      [companyId]
    );
    const gate = await evaluateApprovalGate(tx, companyId, actor, {
      actionType: 'sig_receipt_date_correction',
      entityType: 'contract_sig_authorisation',
      amount: 0n,
      businessDate: todayUtcIso(),
      payload,
      approvalRequestId: input.approvalRequestId ?? null,
    });
    if (gate.requiresApproval) {
      await tx.query(
        `UPDATE contract_sig_authorisations SET verification_status = 'correction_pending' WHERE company_id = $1 AND id = $2`,
        [companyId, sigId]
      );
      return { status: 'pending_approval' as const, approvalRequest: gate.request };
    }
    consumedApprovalId = gate.request?.id ?? null;
  }

  const deadline = addCalendarDaysIso(input.newReceiptDate, Number(cur.payment_window_days || 14));
  const interestStart = addCalendarDaysIso(deadline, 1);

  await tx.query(
    `UPDATE contract_sig_authorisations
        SET actual_receipt_date = $3::date,
            payment_deadline_date = $4::date,
            interest_start_date = $5::date,
            sig_status = CASE WHEN sig_status = 'fully_settled' THEN sig_status ELSE 'window_running' END,
            verification_status = 'verified',
            verified_by = $6,
            verified_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, sigId, input.newReceiptDate, deadline, interestStart, actor.userId]
  );

  if (consumedApprovalId) {
    await consumeApprovalRequest(
      tx,
      companyId,
      actor,
      consumedApprovalId,
      'contract_sig_authorisation',
      sigId
    );
  }

  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'sig_receipt_date_corrected',
    previousStatus: cur.sig_status,
    newStatus: cur.sig_status === 'fully_settled' ? 'fully_settled' : 'window_running',
    previousReceiptDate: oldReceiptDate,
    newReceiptDate: input.newReceiptDate,
    reason: cleanReason,
    approvalRequestId: consumedApprovalId,
    actorUserId: actor.userId,
    metadata: { newDeadline: deadline, newInterestStart: interestStart },
  });

  return { status: 'updated' as const, sig: await getSigDetail(tx, companyId, sigId) };
}

export async function listSigAuthorisations(
  tx: Transaction,
  companyId: number,
  filters: {
    customerId?: number | null;
    branchId?: number | null;
    allowedBranchIds?: number[] | null;
    agreementId?: number | null;
    status?: string | null;
    asOfDate?: string | null;
  } = {}
) {
  const conds = ['s.company_id = $1'];
  const params: any[] = [companyId];
  let idx = 2;

  if (filters.customerId) {
    conds.push(`s.customer_id = $${idx++}`);
    params.push(filters.customerId);
  }
  if (filters.branchId) {
    conds.push(`s.branch_id = $${idx++}`);
    params.push(filters.branchId);
  }
  if (Array.isArray(filters.allowedBranchIds)) {
    if (filters.allowedBranchIds.length === 0) {
      conds.push(`1 = 0`);
    } else {
      conds.push(`(s.branch_id IS NULL OR s.branch_id = ANY($${idx++}::bigint[]))`);
      params.push(filters.allowedBranchIds);
    }
  }
  if (filters.agreementId) {
    conds.push(`s.agreement_id = $${idx++}`);
    params.push(filters.agreementId);
  }
  if (filters.status && filters.status !== 'all') {
    conds.push(`s.sig_status = $${idx++}`);
    params.push(filters.status);
  }

  const res = await tx.query<any>(
    `SELECT s.*,
            c.company_name AS customer_name,
            c.customer_status,
            cb.branch_name,
            a.contract_reference,
            a.status AS agreement_status,
            v.version_label,
            v.interest_method AS agreement_interest_method,
            i.invoice_number,
            i.total::text AS invoice_total,
            i.balance_due::text AS invoice_balance_due,
            (SELECT COALESCE(SUM(t.amount), 0)::text FROM contract_interest_transactions t
              WHERE t.company_id = s.company_id AND t.sig_authorisation_id = s.id
                AND t.txn_type = 'posting' AND t.status = 'posted') AS posted_interest,
            (SELECT COALESCE(SUM(t.amount), 0)::text FROM contract_interest_transactions t
              WHERE t.company_id = s.company_id AND t.sig_authorisation_id = s.id
                AND t.txn_type = 'waiver' AND t.status = 'posted') AS waived_interest
       FROM contract_sig_authorisations s
       JOIN customers c ON c.company_id = s.company_id AND c.id = s.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = s.company_id AND cb.id = s.branch_id
       LEFT JOIN customer_agreements a ON a.company_id = s.company_id AND a.id = s.agreement_id
       LEFT JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
       LEFT JOIN invoices i ON i.company_id = s.company_id AND i.id = s.invoice_id
      WHERE ${conds.join(' AND ')}
      ORDER BY s.updated_at DESC, s.id DESC
      LIMIT 250`,
    params
  );

  const asOf = filters.asOfDate && ISO_DATE_RE.test(filters.asOfDate) ? filters.asOfDate : todayUtcIso();
  const defaultRatePct = await getCompanySigInterestRatePct(tx, companyId);
  const out = [];
  for (const r of res.rows) {
    const payments = await loadInvoicePaymentSlices(tx, companyId, r.invoice_id ? Number(r.invoice_id) : null);
    const calc = calculateSigInterestSchedule({
      originalPrincipal: getOriginalPrincipalForSig(r),
      annualRatePct: r.annual_interest_rate_pct ?? defaultRatePct,
      actualReceiptDate: r.actual_receipt_date ? toIsoDate(r.actual_receipt_date) : null,
      paymentWindowDays: Number(r.payment_window_days || 14),
      extendedDeadlineDate: r.extended_deadline_date ? toIsoDate(r.extended_deadline_date) : null,
      asOfDate: asOf,
      payments,
    });
    const posted4 = parseDecimal4(r.posted_interest || '0');
    const waived4 = parseDecimal4(r.waived_interest || '0');
    const accrued4 = parseDecimal4(calc.accruedInterest4);
    const unposted4 = accrued4 > posted4 + waived4 ? accrued4 - posted4 - waived4 : 0n;

    out.push({
      id: Number(r.id),
      customerId: Number(r.customer_id),
      customerName: r.customer_name,
      customerStatus: r.customer_status,
      branchId: r.branch_id ? Number(r.branch_id) : null,
      branchName: r.branch_name || null,
      agreementId: r.agreement_id !== null ? Number(r.agreement_id) : null,
      contractReference: r.contract_reference || null,
      agreementVersionLabel: r.version_label || 'v2.0',
      agreementStatus: r.agreement_status || null,
      interestMethod: r.interest_method,
      invoiceId: r.invoice_id ? Number(r.invoice_id) : null,
      invoiceNumber: r.invoice_number || null,
      sigReference: r.sig_reference || null,
      authorisedAmount: r.authorised_amount != null ? toMoneyNumber(parseDecimal4(r.authorised_amount)) : null,
      issueDate: r.issue_date ? toIsoDate(r.issue_date) : null,
      actualReceiptDate: r.actual_receipt_date ? toIsoDate(r.actual_receipt_date) : null,
      paymentWindowDays: Number(r.payment_window_days || 14),
      paymentDeadlineDate: calc.paymentDeadlineDate,
      extendedDeadlineDate: r.extended_deadline_date ? toIsoDate(r.extended_deadline_date) : null,
      interestStartDate: calc.interestStartDate,
      verificationStatus: r.verification_status,
      sigStatus: r.sig_status as SigStatus,
      liveStatus: calc.sigStatus,
      originalPrincipal: calc.originalPrincipal,
      paymentsApplied: calc.paymentsApplied,
      eligiblePrincipal: calc.eligiblePrincipal,
      overdueDays: calc.overdueDays,
      annualRatePct: calc.annualRatePct,
      dailyInterest: calc.dailyInterest,
      accruedInterest: calc.accruedInterest,
      postedInterest: formatDecimal2(posted4),
      waivedInterest: formatDecimal2(waived4),
      unpostedInterest: formatDecimal2(unposted4),
      isInterestStopped: calc.isInterestStopped,
      disputeNote: r.dispute_note || null,
      promiseToPayDate: r.promise_to_pay_date ? toIsoDate(r.promise_to_pay_date) : null,
      promiseToPayNote: r.promise_to_pay_note || null,
      updatedAt: r.updated_at,
    });
  }
  return out;
}

export async function getSigDetail(
  tx: Transaction,
  companyId: number,
  sigId: number,
  asOfDate?: string | null
) {
  const r = await loadSigRowWithContext(tx, companyId, sigId);
  const asOf = asOfDate && ISO_DATE_RE.test(asOfDate) ? asOfDate : todayUtcIso();
  const payments = await loadInvoicePaymentSlices(tx, companyId, r.invoice_id ? Number(r.invoice_id) : null);
  const defaultRatePct = await getCompanySigInterestRatePct(tx, companyId);
  const calc = calculateSigInterestSchedule({
    originalPrincipal: getOriginalPrincipalForSig(r),
    annualRatePct: r.annual_interest_rate_pct ?? defaultRatePct,
    actualReceiptDate: r.actual_receipt_date ? toIsoDate(r.actual_receipt_date) : null,
    paymentWindowDays: Number(r.payment_window_days || 14),
    extendedDeadlineDate: r.extended_deadline_date ? toIsoDate(r.extended_deadline_date) : null,
    asOfDate: asOf,
    payments,
  });

  const [historyRes, txnsRes, eventsRes, accrualsRes] = await Promise.all([
    tx.query<any>(
      `SELECT h.*, u.display_name AS actor_name
         FROM contract_sig_history h
         LEFT JOIN users u ON u.id = h.actor_user_id
        WHERE h.company_id = $1 AND h.sig_authorisation_id = $2
        ORDER BY h.created_at DESC, h.id DESC LIMIT 50`,
      [companyId, sigId]
    ),
    tx.query<any>(
      `SELECT * FROM contract_interest_transactions
        WHERE company_id = $1 AND sig_authorisation_id = $2
        ORDER BY created_at DESC, id DESC LIMIT 50`,
      [companyId, sigId]
    ),
    tx.query<any>(
      `SELECT * FROM contract_debt_recovery_events
        WHERE company_id = $1 AND sig_authorisation_id = $2
        ORDER BY created_at DESC, id DESC LIMIT 50`,
      [companyId, sigId]
    ),
    tx.query<any>(
      `SELECT as_of_date::text, eligible_principal::text, overdue_days, daily_interest::text,
              cumulative_interest::text, is_interest_stopped, created_at
         FROM contract_interest_accruals
        WHERE company_id = $1 AND sig_authorisation_id = $2
        ORDER BY as_of_date DESC LIMIT 30`,
      [companyId, sigId]
    ),
  ]);

  const posted4 = txnsRes.rows
    .filter(t => t.txn_type === 'posting' && t.status === 'posted')
    .reduce((sum, t) => sum + parseDecimal4(t.amount), 0n);
  const waived4 = txnsRes.rows
    .filter(t => t.txn_type === 'waiver' && t.status === 'posted')
    .reduce((sum, t) => sum + parseDecimal4(t.amount), 0n);
  const accrued4 = parseDecimal4(calc.accruedInterest4);
  const unposted4 = accrued4 > posted4 + waived4 ? accrued4 - posted4 - waived4 : 0n;

  return {
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    customerStatus: r.customer_status,
    branchId: r.branch_id ? Number(r.branch_id) : null,
    branchName: r.branch_name || null,
    agreementId: r.agreement_id !== null ? Number(r.agreement_id) : null,
    contractReference: r.contract_reference || null,
    agreementVersionLabel: r.version_label || 'v2.0',
    agreementStatus: r.agreement_status || null,
    creditSuspensionPermitted: contractPermitsCreditSuspension(r),
    invoiceId: r.invoice_id ? Number(r.invoice_id) : null,
    invoiceNumber: r.invoice_number || null,
    sigReference: r.sig_reference || null,
    authorisedAmount: r.authorised_amount != null ? toMoneyNumber(parseDecimal4(r.authorised_amount)) : null,
    issueDate: r.issue_date ? toIsoDate(r.issue_date) : null,
    actualReceiptDate: r.actual_receipt_date ? toIsoDate(r.actual_receipt_date) : null,
    evidenceNote: r.evidence_note || null,
    verificationStatus: r.verification_status,
    verifiedAt: r.verified_at,
    verifiedAtLocal: r.verified_at ? formatMalawiLocalTime(new Date(r.verified_at)) : null,
    sigStatus: r.sig_status as SigStatus,
    interestMethod: r.interest_method,
    annualRatePct: calc.annualRatePct,
    paymentWindowDays: Number(r.payment_window_days || 14),
    paymentDeadlineDate: calc.paymentDeadlineDate,
    extendedDeadlineDate: r.extended_deadline_date ? toIsoDate(r.extended_deadline_date) : null,
    interestStartDate: calc.interestStartDate,
    disputeNote: r.dispute_note || null,
    promiseToPayDate: r.promise_to_pay_date ? toIsoDate(r.promise_to_pay_date) : null,
    promiseToPayNote: r.promise_to_pay_note || null,
    postedInterest: formatDecimal2(posted4),
    waivedInterest: formatDecimal2(waived4),
    unpostedInterest: formatDecimal2(unposted4),
    calculation: calc,
    payments,
    history: historyRes.rows,
    interestTransactions: txnsRes.rows,
    recoveryEvents: eventsRes.rows,
    recentAccruals: accrualsRes.rows,
  };
}

/**
 * Ensures approval policy exists with threshold 0 so consequential actions ALWAYS
 * pass through maker-checker human approval (requester cannot self-approve).
 */
async function ensureMandatoryApprovalPolicy(
  tx: Transaction,
  companyId: number,
  actionType: ApprovalActionType
) {
  await tx.query(
    `INSERT INTO approval_policies (company_id, action_type, threshold_amount, is_enabled, require_note)
     VALUES ($1, $2, 0.0000, TRUE, TRUE)
     ON CONFLICT (company_id, action_type) DO UPDATE SET is_enabled = TRUE, threshold_amount = 0.0000`,
    [companyId, actionType]
  );
}

/**
 * Separate financial interest posting (Dr Accounts Receivable / Cr Other Income).
 * NEVER modifies the original invoice record. ALWAYS requires maker-checker approval.
 */
export async function requestOrPostInterestCharge(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  sigId: number,
  input: {
    asOfDate?: string | null;
    amount?: string | number | null;
    reason: string;
    approvalRequestId?: number | null;
    idempotencyKey?: string | null;
  }
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A reason is required to post accrued interest', 'REASON_REQUIRED');
  }
  const asOf = input.asOfDate && ISO_DATE_RE.test(input.asOfDate) ? input.asOfDate : todayUtcIso();
  const detail = await getSigDetail(tx, companyId, sigId, asOf);

  const accrued4 = parseDecimal4(detail.calculation.accruedInterest4);
  const posted4 = parseDecimal4(detail.postedInterest);
  const waived4 = parseDecimal4(detail.waivedInterest);
  const available4 = accrued4 > posted4 + waived4 ? accrued4 - posted4 - waived4 : 0n;

  const requested4 =
    input.amount !== undefined && input.amount !== null && input.amount !== ''
      ? parseDecimal4(input.amount)
      : available4;

  if (requested4 <= 0n) {
    throw new AccountingError(
      400,
      'No unposted simple interest is available to post for this schedule',
      'NO_INTEREST_TO_POST'
    );
  }
  if (requested4 > available4) {
    throw new AccountingError(
      400,
      `Requested interest (${formatDecimal2(requested4)}) exceeds unposted accrued simple interest (${formatDecimal2(available4)})`,
      'INTEREST_EXCEEDS_ACCRUED'
    );
  }

  await ensureMandatoryApprovalPolicy(tx, companyId, 'contract_interest_posting');
  const idemKey =
    input.idempotencyKey?.trim() ||
    `sig-int-post:${sigId}:${asOf}:${formatDecimal2(requested4)}`;

  const payload = {
    sigId,
    agreementId: detail.agreementId,
    invoiceId: detail.invoiceId,
    asOfDate: asOf,
    amount: formatDecimal4(requested4),
    overdueDays: detail.calculation.overdueDays,
    eligiblePrincipal: detail.calculation.eligiblePrincipal,
    annualRatePct: detail.annualRatePct,
    formula: detail.calculation.formula,
    reason: cleanReason,
  };

  const gate = await evaluateApprovalGate(tx, companyId, actor, {
    actionType: 'contract_interest_posting',
    entityType: 'contract_interest_transaction',
    amount: requested4,
    businessDate: asOf,
    payload,
    approvalRequestId: input.approvalRequestId ?? null,
    idempotencyKey: idemKey,
  });

  if (gate.requiresApproval) {
    return { status: 'pending_approval' as const, approvalRequest: gate.request };
  }

  // Locate Accounts Receivable (1100) and Other/Interest Income (4900 or fallback 4000)
  const acctsRes = await tx.query<{ id: number; code: string; detail_type: string }>(
    `SELECT id, code, detail_type FROM accounts
      WHERE company_id = $1 AND is_active = TRUE
        AND (code IN ('1100', '4900', '4000') OR detail_type IN ('accounts_receivable', 'other_income'))
      ORDER BY code ASC`,
    [companyId]
  );
  const arAcct =
    acctsRes.rows.find(a => a.code === '1100') ||
    acctsRes.rows.find(a => a.detail_type === 'accounts_receivable');
  const incomeAcct =
    acctsRes.rows.find(a => a.code === '4900') ||
    acctsRes.rows.find(a => a.detail_type === 'other_income') ||
    acctsRes.rows.find(a => a.code === '4000');
  if (!arAcct || !incomeAcct) {
    throw new AccountingError(
      409,
      'Required GL accounts (Accounts Receivable / Interest or Other Income) are missing',
      'MISSING_GL_ACCOUNTS'
    );
  }

  // Check idempotency before posting journal
  const existingTxn = await tx.query<any>(
    `SELECT * FROM contract_interest_transactions
      WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
    [companyId, idemKey]
  );
  if (existingTxn.rows.length > 0) {
    return { status: 'posted' as const, transaction: existingTxn.rows[0], idempotentReplay: true };
  }

  const journal = await postJournalEntry(tx, companyId, actor, {
    txnDate: asOf,
    reference: `INT-${detail.contractReference}`,
    description: `Late simple interest (${detail.annualRatePct}% p.a., ${detail.calculation.overdueDays}d) — ${detail.contractReference}${detail.invoiceNumber ? ` / ${detail.invoiceNumber}` : ''} — ${cleanReason}`,
    sourceType: 'manual',
    isAdjusting: false,
    idempotencyKey: `je-${idemKey}`,
    lines: [
      {
        accountId: Number(arAcct.id),
        debit: formatDecimal4(requested4),
        credit: '0.0000',
        description: `Late interest receivable — ${detail.customerName}`,
      },
      {
        accountId: Number(incomeAcct.id),
        debit: '0.0000',
        credit: formatDecimal4(requested4),
        description: `Simple interest income (${detail.annualRatePct}% p.a.)`,
      },
    ],
  });

  const ins = await tx.query<any>(
    `INSERT INTO contract_interest_transactions (
       company_id, sig_authorisation_id, agreement_id, customer_id, branch_id, invoice_id,
       txn_type, amount, period_start, period_end, overdue_days, eligible_principal,
       annual_rate_pct, journal_txn_id, approval_request_id, status, reason,
       requested_by, approved_by, approved_at, idempotency_key
     ) VALUES (
       $1,$2,$3,$4,$5,$6,'posting',$7::numeric(19,4),$8::date,$9::date,$10,$11::numeric(19,4),
       $12::numeric(7,4),$13,$14,'posted',$15,$16,$17,NOW(),$18
     ) RETURNING *`,
    [
      companyId,
      sigId,
      detail.agreementId,
      detail.customerId,
      detail.branchId,
      detail.invoiceId,
      formatDecimal4(requested4),
      detail.interestStartDate,
      asOf,
      detail.calculation.overdueDays,
      detail.calculation.eligiblePrincipal,
      detail.annualRatePct,
      journal.transaction.id,
      gate.request?.id ?? null,
      cleanReason,
      gate.request?.requested_by ?? actor.userId,
      gate.request?.decided_by ?? actor.userId,
      idemKey,
    ]
  );

  if (gate.request?.id) {
    await consumeApprovalRequest(
      tx,
      companyId,
      actor,
      gate.request.id,
      'contract_interest_transaction',
      Number(ins.rows[0].id)
    );
  }

  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'interest_posted',
    previousStatus: detail.sigStatus,
    newStatus: detail.sigStatus,
    reason: cleanReason,
    approvalRequestId: gate.request?.id ?? null,
    actorUserId: actor.userId,
    metadata: {
      amount: formatDecimal2(requested4),
      journalTxnId: journal.transaction.id,
      overdueDays: detail.calculation.overdueDays,
    },
  });

  return { status: 'posted' as const, transaction: ins.rows[0], idempotentReplay: false };
}

export async function requestOrApplyInterestWaiver(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  sigId: number,
  input: {
    amount: string | number;
    reason: string;
    approvalRequestId?: number | null;
    idempotencyKey?: string | null;
  }
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A reason is required to waive interest', 'REASON_REQUIRED');
  }
  const amount4 = parseDecimal4(input.amount);
  if (amount4 <= 0n) {
    throw new AccountingError(400, 'Waiver amount must be positive', 'INVALID_AMOUNT');
  }
  const detail = await getSigDetail(tx, companyId, sigId);
  await ensureMandatoryApprovalPolicy(tx, companyId, 'contract_interest_waiver');

  const payload = { sigId, agreementId: detail.agreementId, amount: formatDecimal4(amount4), reason: cleanReason };
  const gate = await evaluateApprovalGate(tx, companyId, actor, {
    actionType: 'contract_interest_waiver',
    entityType: 'contract_interest_transaction',
    amount: amount4,
    businessDate: todayUtcIso(),
    payload,
    approvalRequestId: input.approvalRequestId ?? null,
    idempotencyKey: input.idempotencyKey ?? undefined,
  });
  if (gate.requiresApproval) {
    return { status: 'pending_approval' as const, approvalRequest: gate.request };
  }

  const idemKey = input.idempotencyKey?.trim() || `sig-int-waive:${sigId}:${crypto.randomUUID()}`;
  const ins = await tx.query<any>(
    `INSERT INTO contract_interest_transactions (
       company_id, sig_authorisation_id, agreement_id, customer_id, branch_id, invoice_id,
       txn_type, amount, overdue_days, eligible_principal, annual_rate_pct,
       approval_request_id, status, reason, requested_by, approved_by, approved_at, idempotency_key
     ) VALUES (
       $1,$2,$3,$4,$5,$6,'waiver',$7::numeric(19,4),$8,$9::numeric(19,4),$10::numeric(7,4),
       $11,'posted',$12,$13,$14,NOW(),$15
     ) RETURNING *`,
    [
      companyId,
      sigId,
      detail.agreementId,
      detail.customerId,
      detail.branchId,
      detail.invoiceId,
      formatDecimal4(amount4),
      detail.calculation.overdueDays,
      detail.calculation.eligiblePrincipal,
      detail.annualRatePct,
      gate.request?.id ?? null,
      cleanReason,
      gate.request?.requested_by ?? actor.userId,
      gate.request?.decided_by ?? actor.userId,
      idemKey,
    ]
  );

  if (gate.request?.id) {
    await consumeApprovalRequest(tx, companyId, actor, gate.request.id, 'contract_interest_transaction', Number(ins.rows[0].id));
  }
  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'interest_waived',
    reason: cleanReason,
    approvalRequestId: gate.request?.id ?? null,
    actorUserId: actor.userId,
    metadata: { amount: formatDecimal2(amount4) },
  });
  return { status: 'waived' as const, transaction: ins.rows[0] };
}

/**
 * Credit-supply suspension requires explicit management approval AND must be
 * permitted by the applicable executed contract. Never cancels existing invoices/deliveries.
 */
export async function requestOrApplyCreditSuspension(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  sigId: number,
  input: { reason: string; approvalRequestId?: number | null }
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A reason is required to request credit suspension', 'REASON_REQUIRED');
  }
  const detail = await getSigDetail(tx, companyId, sigId);
  if (!detail.creditSuspensionPermitted) {
    throw new AccountingError(
      409,
      'Credit-supply suspension is not permitted: the linked contract is not executed or does not contain a suspension clause.',
      'SUSPENSION_NOT_PERMITTED_BY_CONTRACT'
    );
  }

  await ensureMandatoryApprovalPolicy(tx, companyId, 'contract_credit_suspension');
  const payload = {
    sigId,
    customerId: detail.customerId,
    agreementId: detail.agreementId,
    contractReference: detail.contractReference,
    eligiblePrincipal: detail.calculation.eligiblePrincipal,
    accruedInterest: detail.calculation.accruedInterest,
    overdueDays: detail.calculation.overdueDays,
    reason: cleanReason,
  };
  const gate = await evaluateApprovalGate(tx, companyId, actor, {
    actionType: 'contract_credit_suspension',
    entityType: 'customer',
    amount: parseDecimal4(detail.calculation.eligiblePrincipal),
    businessDate: todayUtcIso(),
    payload,
    approvalRequestId: input.approvalRequestId ?? null,
  });
  if (gate.requiresApproval) {
    return { status: 'pending_approval' as const, approvalRequest: gate.request };
  }

  // Suspend ONLY future credit supplies via existing customers.customer_status = 'blocked'
  // (existing invoices, payments, and deliveries remain untouched!)
  await tx.query(
    `UPDATE customers SET customer_status = 'blocked' WHERE company_id = $1 AND id = $2`,
    [companyId, detail.customerId]
  );

  if (gate.request?.id) {
    await consumeApprovalRequest(tx, companyId, actor, gate.request.id, 'customer', detail.customerId);
  }

  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'credit_suspended',
    reason: cleanReason,
    approvalRequestId: gate.request?.id ?? null,
    actorUserId: actor.userId,
    metadata: { customerId: detail.customerId, previousStatus: detail.customerStatus, newStatus: 'blocked' },
  });
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CREDIT_SUPPLY_SUSPENDED',
    tableName: 'customers',
    recordId: detail.customerId,
    oldValues: { customer_status: detail.customerStatus },
    newValues: { customer_status: 'blocked', reason: cleanReason, sigId },
  });

  return { status: 'suspended' as const, customerId: detail.customerId };
}

/**
 * Reuses existing 'credit_hold_release' approval action for credit reinstatement.
 */
export async function requestOrApplyCreditReinstatement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  sigId: number,
  input: { reason: string; approvalRequestId?: number | null }
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A reason is required to reinstate credit supplies', 'REASON_REQUIRED');
  }
  const detail = await getSigDetail(tx, companyId, sigId);
  await ensureMandatoryApprovalPolicy(tx, companyId, 'credit_hold_release');

  const gate = await evaluateApprovalGate(tx, companyId, actor, {
    actionType: 'credit_hold_release',
    entityType: 'customer',
    amount: 0n,
    businessDate: todayUtcIso(),
    payload: { sigId, customerId: detail.customerId, reason: cleanReason },
    approvalRequestId: input.approvalRequestId ?? null,
  });
  if (gate.requiresApproval) {
    return { status: 'pending_approval' as const, approvalRequest: gate.request };
  }

  await tx.query(
    `UPDATE customers SET customer_status = 'active' WHERE company_id = $1 AND id = $2`,
    [companyId, detail.customerId]
  );
  if (gate.request?.id) {
    await consumeApprovalRequest(tx, companyId, actor, gate.request.id, 'customer', detail.customerId);
  }
  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'credit_reinstated',
    reason: cleanReason,
    approvalRequestId: gate.request?.id ?? null,
    actorUserId: actor.userId,
    metadata: { customerId: detail.customerId, previousStatus: detail.customerStatus, newStatus: 'active' },
  });
  return { status: 'reinstated' as const, customerId: detail.customerId };
}

export async function requestOrApplyPaymentExtension(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  sigId: number,
  input: { newDeadlineDate: string; reason: string; approvalRequestId?: number | null }
) {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A reason is required for a payment extension', 'REASON_REQUIRED');
  }
  if (!ISO_DATE_RE.test(String(input.newDeadlineDate || ''))) {
    throw new AccountingError(400, 'newDeadlineDate must be YYYY-MM-DD', 'INVALID_DATE');
  }
  const detail = await getSigDetail(tx, companyId, sigId);
  await ensureMandatoryApprovalPolicy(tx, companyId, 'contract_payment_extension');

  const gate = await evaluateApprovalGate(tx, companyId, actor, {
    actionType: 'contract_payment_extension',
    entityType: 'contract_sig_authorisation',
    amount: parseDecimal4(detail.calculation.eligiblePrincipal),
    businessDate: todayUtcIso(),
    payload: { sigId, newDeadlineDate: input.newDeadlineDate, reason: cleanReason },
    approvalRequestId: input.approvalRequestId ?? null,
  });
  if (gate.requiresApproval) {
    return { status: 'pending_approval' as const, approvalRequest: gate.request };
  }

  const interestStart = addCalendarDaysIso(input.newDeadlineDate, 1);
  await tx.query(
    `UPDATE contract_sig_authorisations
        SET extended_deadline_date = $3::date, interest_start_date = $4::date
      WHERE company_id = $1 AND id = $2`,
    [companyId, sigId, input.newDeadlineDate, interestStart]
  );
  if (gate.request?.id) {
    await consumeApprovalRequest(tx, companyId, actor, gate.request.id, 'contract_sig_authorisation', sigId);
  }
  await appendSigHistory(tx, {
    companyId,
    sigId,
    eventType: 'payment_extension_granted',
    reason: cleanReason,
    approvalRequestId: gate.request?.id ?? null,
    actorUserId: actor.userId,
    metadata: { extendedDeadlineDate: input.newDeadlineDate, newInterestStart: interestStart },
  });
  return { status: 'extended' as const, sig: await getSigDetail(tx, companyId, sigId) };
}

export async function requestOrDispatchDemand(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  eventId: number,
  input: { reason?: string; approvalRequestId?: number | null }
) {
  const evRes = await tx.query<any>(
    `SELECT * FROM contract_debt_recovery_events WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, eventId]
  );
  if (evRes.rows.length === 0) {
    throw new AccountingError(404, 'Recovery event not found', 'EVENT_NOT_FOUND');
  }
  const ev = evRes.rows[0];
  await ensureMandatoryApprovalPolicy(tx, companyId, 'contract_demand_dispatch');

  const gate = await evaluateApprovalGate(tx, companyId, actor, {
    actionType: 'contract_demand_dispatch',
    entityType: 'contract_debt_recovery_event',
    amount: parseDecimal4(ev.document_json?.outstandingPrincipal ?? 0),
    businessDate: todayUtcIso(),
    payload: { eventId, sigId: Number(ev.sig_authorisation_id), stage: ev.stage, reason: input.reason || 'Formal demand dispatch' },
    approvalRequestId: input.approvalRequestId ?? null,
  });
  if (gate.requiresApproval) {
    await tx.query(
      `UPDATE contract_debt_recovery_events SET status = 'pending_approval', approval_request_id = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, eventId, gate.request?.id ?? null]
    );
    return { status: 'pending_approval' as const, approvalRequest: gate.request };
  }

  await tx.query(
    `UPDATE contract_debt_recovery_events
        SET status = 'dispatched', approved_by = $3, approved_at = NOW(), dispatched_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, eventId, gate.request?.decided_by ?? actor.userId]
  );
  if (gate.request?.id) {
    await consumeApprovalRequest(tx, companyId, actor, gate.request.id, 'contract_debt_recovery_event', eventId);
  }
  await appendSigHistory(tx, {
    companyId,
    sigId: Number(ev.sig_authorisation_id),
    eventType: 'formal_demand_dispatched',
    reason: input.reason || 'Formal demand approved and dispatched',
    approvalRequestId: gate.request?.id ?? null,
    actorUserId: actor.userId,
    metadata: { eventId, stage: ev.stage },
  });
  return { status: 'dispatched' as const, eventId };
}

/**
 * Records Malawi-licensed lawyer approval on a legally-gated template version (e.g. v2.0).
 * Only after approval can v2.0 be published or marked as default.
 */
export async function approveTemplateVersionLegalReview(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  templateId: number,
  versionId: number,
  input: {
    lawyerFullName: string;
    approvalReference: string;
    publishImmediately?: boolean;
    setAsDefault?: boolean;
    note?: string | null;
  }
) {
  const lawyer = String(input.lawyerFullName || '').trim();
  const ref = String(input.approvalReference || '').trim();
  if (!lawyer || !ref) {
    throw new AccountingError(
      400,
      'Malawi-licensed lawyer full name and approval reference are required',
      'LEGAL_APPROVAL_DETAILS_REQUIRED'
    );
  }
  const res = await tx.query<any>(
    `UPDATE customer_agreement_template_versions
        SET legal_approval_status = 'lawyer_approved',
            legal_approved_by_name = $4,
            legal_approved_at = NOW(),
            legal_approval_ref = $5,
            late_payment_legal_review_flag = FALSE,
            late_payment_legal_review_note = COALESCE($6, late_payment_legal_review_note),
            is_published = CASE WHEN $7::boolean THEN TRUE ELSE is_published END,
            is_default_template = CASE WHEN $8::boolean THEN TRUE ELSE is_default_template END
      WHERE company_id = $1 AND template_id = $2 AND id = $3
      RETURNING id, version_label, legal_approval_status, is_published, is_default_template`,
    [
      companyId,
      templateId,
      versionId,
      lawyer,
      ref,
      input.note?.trim() || null,
      Boolean(input.publishImmediately),
      Boolean(input.setAsDefault),
    ]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Template version not found', 'TEMPLATE_VERSION_NOT_FOUND');
  }
  if (input.setAsDefault) {
    await tx.query(
      `UPDATE customer_agreement_template_versions
          SET is_default_template = FALSE
        WHERE company_id = $1 AND template_id = $2 AND id <> $3`,
      [companyId, templateId, versionId]
    );
  }
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TEMPLATE_LEGAL_REVIEW_APPROVED',
    tableName: 'customer_agreement_template_versions',
    recordId: versionId,
    newValues: { lawyer, approvalRef: ref, published: Boolean(input.publishImmediately), setAsDefault: Boolean(input.setAsDefault) },
  });
  return res.rows[0];
}

async function emitRecoveryNotificationSafe(
  tx: Transaction,
  params: {
    companyId: number;
    customerId: number;
    sigId: number;
    eventType: string;
    title: string;
    message: string;
    priority: 'normal' | 'high' | 'urgent';
    idempotencyKey: string;
  }
): Promise<{ ok: boolean; notificationId: number | null; error: string | null }> {
  await tx.query('SAVEPOINT sp_recovery_notif');
  try {
    const res = await tx.query<{ id: number }>(
      `INSERT INTO notifications (
         company_id, event_type, category, priority, channel,
         title, message, recipient_type, recipient_role,
         entity_type, entity_id, customer_id, status, idempotency_key, processed_at
       ) VALUES (
         $1, $2, 'contract', $3, 'internal',
         $4, $5, 'internal_role', 'Administrator',
         'contract_sig_authorisation', $6, $7, 'sent', $8, NOW()
       )
       ON CONFLICT (company_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        params.companyId,
        params.eventType,
        params.priority,
        params.title,
        params.message,
        params.sigId,
        params.customerId,
        params.idempotencyKey,
      ]
    );
    await tx.query('RELEASE SAVEPOINT sp_recovery_notif');
    return { ok: true, notificationId: res.rows[0]?.id ? Number(res.rows[0].id) : null, error: null };
  } catch (err: any) {
    await tx.query('ROLLBACK TO SAVEPOINT sp_recovery_notif');
    await tx.query('RELEASE SAVEPOINT sp_recovery_notif');
    return { ok: false, notificationId: null, error: err?.message || String(err) };
  }
}

async function upsertRecoveryEventIdempotent(
  tx: Transaction,
  params: {
    companyId: number;
    sigId: number;
    agreementId: number | null;
    customerId: number;
    branchId: number | null;
    invoiceId: number | null;
    eventKey: string;
    stage: RecoveryStage;
    status: 'prepared' | 'pending_approval';
    documentJson: Record<string, unknown>;
    notifTitle: string;
    notifMessage: string;
    priority: 'normal' | 'high' | 'urgent';
  }
): Promise<{ created: boolean; notifSent: boolean; notifFailed: boolean }> {
  const ins = await tx.query<{ id: number }>(
    `INSERT INTO contract_debt_recovery_events (
       company_id, sig_authorisation_id, agreement_id, customer_id, branch_id, invoice_id,
       event_key, stage, status, document_json, attempts
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,1)
     ON CONFLICT (company_id, event_key) DO NOTHING
     RETURNING id`,
    [
      params.companyId,
      params.sigId,
      params.agreementId,
      params.customerId,
      params.branchId,
      params.invoiceId,
      params.eventKey,
      params.stage,
      params.status,
      JSON.stringify(params.documentJson),
    ]
  );
  if (ins.rows.length === 0) {
    return { created: false, notifSent: false, notifFailed: false };
  }
  const eventId = Number(ins.rows[0].id);
  const notif = await emitRecoveryNotificationSafe(tx, {
    companyId: params.companyId,
    customerId: params.customerId,
    sigId: params.sigId,
    eventType: `contract_recovery_${params.stage}`,
    title: params.notifTitle,
    message: params.notifMessage,
    priority: params.priority,
    idempotencyKey: `rec-notif:${params.eventKey}`,
  });
  if (notif.ok) {
    await tx.query(
      `UPDATE contract_debt_recovery_events SET notification_id = $3 WHERE company_id = $1 AND id = $2`,
      [params.companyId, eventId, notif.notificationId]
    );
    return { created: true, notifSent: true, notifFailed: false };
  }
  // Never roll back financial/recovery state on notification failure; record failure visibly.
  await tx.query(
    `UPDATE contract_debt_recovery_events SET last_error = $3, status = 'failed' WHERE company_id = $1 AND id = $2`,
    [params.companyId, eventId, notif.error]
  );
  return { created: true, notifSent: false, notifFailed: true };
}

/**
 * Server-side, timezone-safe, idempotent, retry-safe debt recovery engine tick.
 * Recoverable after downtime: computes exact state as of `asOfDate` and inserts
 * unique recovery events once using `ON CONFLICT (company_id, event_key) DO NOTHING`.
 *
 * CRITICAL SAFEGUARDS:
 * - NEVER auto-posts interest charges or journal entries.
 * - NEVER auto-suspends customer credit.
 * - Notification failures NEVER cause duplicate financial transactions.
 */
export async function runContractRecoveryTickForCompany(
  tx: Transaction,
  companyId: number,
  options: { asOfDate?: string; runSource?: 'scheduler' | 'manual' | 'test' } = {}
) {
  const asOf = options.asOfDate && ISO_DATE_RE.test(options.asOfDate) ? options.asOfDate : todayUtcIso();
  const runIns = await tx.query<{ id: number }>(
    `INSERT INTO contract_automation_runs (company_id, run_date, run_source, status)
     VALUES ($1, $2::date, $3, 'running') RETURNING id`,
    [companyId, asOf, options.runSource || 'scheduler']
  );
  const runId = Number(runIns.rows[0].id);

  let schedulesChecked = 0;
  let accrualsRecorded = 0;
  let eventsPrepared = 0;
  let notificationsSent = 0;
  let failuresCount = 0;
  const errors: string[] = [];

  try {
    const rowsRes = await tx.query<any>(
      `SELECT id FROM contract_sig_authorisations WHERE company_id = $1 ORDER BY id ASC`,
      [companyId]
    );
    for (const r of rowsRes.rows) {
      schedulesChecked += 1;
      const sigId = Number(r.id);
      const spName = `sp_sig_${sigId}`;
      await tx.query(`SAVEPOINT ${spName}`);
      try {
        const detail = await getSigDetail(tx, companyId, sigId, asOf);
        const calc = detail.calculation;

        // Update tracked SIG status deterministically
        if (detail.sigStatus !== calc.sigStatus) {
          await tx.query(
            `UPDATE contract_sig_authorisations SET sig_status = $3 WHERE company_id = $1 AND id = $2`,
            [companyId, sigId, calc.sigStatus]
          );
          await appendSigHistory(tx, {
            companyId,
            sigId,
            eventType: 'sig_status_transition',
            previousStatus: detail.sigStatus,
            newStatus: calc.sigStatus,
            reason: `Automated monitor tick (${asOf})`,
          });
        }

        // Record idempotent append-only daily interest accrual snapshot (calculation only — NOT posted!)
        // Uses DO NOTHING to preserve immutable append-only privileges on contract_interest_accruals.
        const accIns = await tx.query<{ id: number }>(
          `INSERT INTO contract_interest_accruals (
             company_id, sig_authorisation_id, agreement_id, customer_id, branch_id, invoice_id,
             as_of_date, original_principal, payments_applied, eligible_principal,
             overdue_days, annual_rate_pct, daily_interest, cumulative_interest,
             posted_interest, waived_interest, calculation_formula, calculation_snapshot_json,
             is_interest_stopped
           ) VALUES (
             $1,$2,$3,$4,$5,$6,$7::date,$8::numeric(19,4),$9::numeric(19,4),$10::numeric(19,4),
             $11,$12::numeric(7,4),$13::numeric(19,4),$14::numeric(19,4),
             $15::numeric(19,4),$16::numeric(19,4),$17,$18::jsonb,$19
           )
           ON CONFLICT (company_id, sig_authorisation_id, as_of_date) DO NOTHING
           RETURNING id`,
          [
            companyId,
            sigId,
            detail.agreementId,
            detail.customerId,
            detail.branchId,
            detail.invoiceId,
            asOf,
            calc.originalPrincipal,
            calc.paymentsApplied,
            calc.eligiblePrincipal,
            calc.overdueDays,
            calc.annualRatePct,
            calc.dailyInterest,
            calc.accruedInterest4,
            formatDecimal4(parseDecimal4(detail.postedInterest)),
            formatDecimal4(parseDecimal4(detail.waivedInterest)),
            calc.formula,
            JSON.stringify({ segments: calc.segments, generatedAtUtc: new Date().toISOString() }),
            calc.isInterestStopped,
          ]
        );
        if (accIns.rows.length > 0) accrualsRecorded += 1;

        if (!detail.actualReceiptDate) {
          await tx.query(`RELEASE SAVEPOINT ${spName}`);
          continue;
        }

        const baseDoc = {
          generatedAtUtc: new Date().toISOString(),
          generatedAtLocal: formatMalawiLocalTime(new Date()),
          asOfDate: asOf,
          schoolName: detail.customerName,
          branchName: detail.branchName,
          contractReference: detail.contractReference,
          contractVersion: detail.agreementVersionLabel,
          invoiceNumber: detail.invoiceNumber,
          sigReference: detail.sigReference,
          actualReceiptDate: detail.actualReceiptDate,
          paymentDeadlineDate: calc.paymentDeadlineDate,
          interestStartDate: calc.interestStartDate,
          originalPrincipal: calc.originalPrincipal,
          paymentsReceived: calc.paymentsApplied,
          outstandingPrincipal: calc.eligiblePrincipal,
          accruedInterestSeparate: calc.accruedInterest,
          annualRatePct: calc.annualRatePct,
          overdueDays: calc.overdueDays,
          formula: calc.formula,
          paymentInstructions: 'Settle via Bank Transfer, Cheque, or Mobile Money quoting contract and invoice references.',
        };

        // Stage: SIG received
        const resSig = await upsertRecoveryEventIdempotent(tx, {
          companyId,
          sigId,
          agreementId: detail.agreementId,
          customerId: detail.customerId,
          branchId: detail.branchId,
          invoiceId: detail.invoiceId,
          eventKey: `sig:${sigId}:sig_received:${detail.actualReceiptDate}`,
          stage: 'sig_received',
          status: 'prepared',
          documentJson: baseDoc,
          notifTitle: `SIG received — 14-day window started (${detail.contractReference})`,
          notifMessage: `${detail.customerName}: payment deadline is ${calc.paymentDeadlineDate}.`,
          priority: 'normal',
        });
        if (resSig.created) eventsPrepared += 1;
        if (resSig.notifSent) notificationsSent += 1;
        if (resSig.notifFailed) failuresCount += 1;

        // If principal fully settled, emit interest-stopped event and skip overdue escalations
        if (calc.isInterestStopped) {
          const resStop = await upsertRecoveryEventIdempotent(tx, {
            companyId,
            sigId,
            agreementId: detail.agreementId,
            customerId: detail.customerId,
            branchId: detail.branchId,
            invoiceId: detail.invoiceId,
            eventKey: `sig:${sigId}:interest_stopped_settled`,
            stage: 'interest_stopped_settled',
            status: 'prepared',
            documentJson: { ...baseDoc, settledDate: calc.settledDate },
            notifTitle: `Interest stopped — principal settled (${detail.contractReference})`,
            notifMessage: `${detail.customerName} settled eligible principal. Historical interest preserved: ${calc.accruedInterest}.`,
            priority: 'normal',
          });
          if (resStop.created) eventsPrepared += 1;
          if (resStop.notifSent) notificationsSent += 1;
          if (resStop.notifFailed) failuresCount += 1;
          continue;
        }

        const daysSinceReceipt = diffCalendarDays(detail.actualReceiptDate, asOf);
        if (daysSinceReceipt >= 7 && calc.overdueDays === 0) {
          const r7 = await upsertRecoveryEventIdempotent(tx, {
            companyId,
            sigId,
            agreementId: detail.agreementId,
            customerId: detail.customerId,
            branchId: detail.branchId,
            invoiceId: detail.invoiceId,
            eventKey: `sig:${sigId}:reminder_day_7`,
            stage: 'reminder_day_7',
            status: 'prepared',
            documentJson: baseDoc,
            notifTitle: `SIG Day-7 payment reminder (${detail.contractReference})`,
            notifMessage: `${detail.customerName}: payment due by ${calc.paymentDeadlineDate}.`,
            priority: 'normal',
          });
          if (r7.created) eventsPrepared += 1;
          if (r7.notifSent) notificationsSent += 1;
          if (r7.notifFailed) failuresCount += 1;
        }

        if (daysSinceReceipt >= 12 && calc.overdueDays === 0) {
          const r12 = await upsertRecoveryEventIdempotent(tx, {
            companyId,
            sigId,
            agreementId: detail.agreementId,
            customerId: detail.customerId,
            branchId: detail.branchId,
            invoiceId: detail.invoiceId,
            eventKey: `sig:${sigId}:reminder_day_12`,
            stage: 'reminder_day_12',
            status: 'prepared',
            documentJson: baseDoc,
            notifTitle: `SIG Day-12 final reminder (${detail.contractReference})`,
            notifMessage: `${detail.customerName}: 2 days remaining before payment deadline ${calc.paymentDeadlineDate}.`,
            priority: 'high',
          });
          if (r12.created) eventsPrepared += 1;
          if (r12.notifSent) notificationsSent += 1;
          if (r12.notifFailed) failuresCount += 1;
        }

        // Day 15 (overdue >= 1 day): mark overdue, begin accrual, require human approval before posting!
        if (calc.overdueDays >= 1) {
          const r15 = await upsertRecoveryEventIdempotent(tx, {
            companyId,
            sigId,
            agreementId: detail.agreementId,
            customerId: detail.customerId,
            branchId: detail.branchId,
            invoiceId: detail.invoiceId,
            eventKey: `sig:${sigId}:deadline_expired_day_15`,
            stage: 'deadline_expired_day_15',
            status: 'prepared',
            documentJson: {
              ...baseDoc,
              notice: 'Payment period expired. Simple interest accrual has started. Human approval is required before posting any financial interest charge.',
            },
            notifTitle: `Overdue — interest accrual started (${detail.contractReference})`,
            notifMessage: `${detail.customerName}: ${calc.overdueDays} day(s) overdue. Accrued interest: ${calc.accruedInterest} (approval required before posting).`,
            priority: 'high',
          });
          if (r15.created) eventsPrepared += 1;
          if (r15.notifSent) notificationsSent += 1;
          if (r15.notifFailed) failuresCount += 1;
        }

        // 30 days overdue: automatically prepare Formal Demand (requires approval before dispatch)
        if (calc.overdueDays >= 30) {
          const r30 = await upsertRecoveryEventIdempotent(tx, {
            companyId,
            sigId,
            agreementId: detail.agreementId,
            customerId: detail.customerId,
            branchId: detail.branchId,
            invoiceId: detail.invoiceId,
            eventKey: `sig:${sigId}:demand_day_30`,
            stage: 'demand_day_30',
            status: 'pending_approval',
            documentJson: {
              ...baseDoc,
              documentType: 'FORMAL_DEMAND',
              demandDeadlineDate: addCalendarDaysIso(asOf, 14),
              requiresApprovalBeforeDispatch: true,
            },
            notifTitle: `Formal Demand prepared — 30 days overdue (${detail.contractReference})`,
            notifMessage: `${detail.customerName}: principal ${calc.eligiblePrincipal}, accrued interest ${calc.accruedInterest} (separate). Awaiting approval to dispatch.`,
            priority: 'urgent',
          });
          if (r30.created) eventsPrepared += 1;
          if (r30.notifSent) notificationsSent += 1;
          if (r30.notifFailed) failuresCount += 1;
        }

        // 60 days overdue: prepare Management Escalation + credit-suspension RECOMMENDATION ONLY (never auto-suspend!)
        if (calc.overdueDays >= 60) {
          const r60 = await upsertRecoveryEventIdempotent(tx, {
            companyId,
            sigId,
            agreementId: detail.agreementId,
            customerId: detail.customerId,
            branchId: detail.branchId,
            invoiceId: detail.invoiceId,
            eventKey: `sig:${sigId}:escalation_day_60`,
            stage: 'escalation_day_60',
            status: 'pending_approval',
            documentJson: {
              ...baseDoc,
              documentType: 'MANAGEMENT_ESCALATION_REPORT',
              disputeNote: detail.disputeNote,
              promiseToPayDate: detail.promiseToPayDate,
              promiseToPayNote: detail.promiseToPayNote,
              reminderCount: detail.recoveryEvents.length,
              creditSuspensionPermittedByContract: detail.creditSuspensionPermitted,
              recommendation: detail.creditSuspensionPermitted
                ? 'RECOMMEND_SUSPEND_FURTHER_CREDIT_SUPPLIES'
                : 'MANUAL_LEGAL_REVIEW_SUSPENSION_NOT_PERMITTED_BY_CONTRACT',
              autoSuspended: false,
            },
            notifTitle: `Management Escalation — 60 days overdue (${detail.contractReference})`,
            notifMessage: `${detail.customerName}: credit-suspension recommendation prepared. Management approval is required (account NOT auto-suspended).`,
            priority: 'urgent',
          });
          if (r60.created) eventsPrepared += 1;
          if (r60.notifSent) notificationsSent += 1;
          if (r60.notifFailed) failuresCount += 1;
        }
        await tx.query(`RELEASE SAVEPOINT ${spName}`);
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${spName}`);
        await tx.query(`RELEASE SAVEPOINT ${spName}`);
        failuresCount += 1;
        errors.push(`sig#${sigId}: ${err?.message || String(err)}`);
      }
    }

    const finalStatus = failuresCount === 0 ? 'completed' : errors.length === schedulesChecked ? 'failed' : 'partial_failure';
    await tx.query(
      `UPDATE contract_automation_runs
          SET status = $3, schedules_checked = $4, accruals_recorded = $5,
              events_prepared = $6, notifications_sent = $7, failures_count = $8,
              error_summary = $9, completed_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        runId,
        finalStatus,
        schedulesChecked,
        accrualsRecorded,
        eventsPrepared,
        notificationsSent,
        failuresCount,
        errors.length > 0 ? errors.join('; ').slice(0, 1000) : null,
      ]
    );

    return {
      runId,
      asOfDate: asOf,
      status: finalStatus,
      schedulesChecked,
      accrualsRecorded,
      eventsPrepared,
      notificationsSent,
      failuresCount,
      errors,
    };
  } catch (err: any) {
    await tx.query(
      `UPDATE contract_automation_runs
          SET status = 'failed', failures_count = failures_count + 1,
              error_summary = $3, completed_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, runId, err?.message || String(err)]
    );
    throw err;
  }
}

export async function listRecoveryEvents(
  tx: Transaction,
  companyId: number,
  filters: { customerId?: number | null; branchId?: number | null; stage?: string | null; status?: string | null } = {}
) {
  const conds = ['e.company_id = $1'];
  const params: any[] = [companyId];
  let idx = 2;
  if (filters.customerId) {
    conds.push(`e.customer_id = $${idx++}`);
    params.push(filters.customerId);
  }
  if (filters.branchId) {
    conds.push(`e.branch_id = $${idx++}`);
    params.push(filters.branchId);
  }
  if (filters.stage && filters.stage !== 'all') {
    conds.push(`e.stage = $${idx++}`);
    params.push(filters.stage);
  }
  if (filters.status && filters.status !== 'all') {
    conds.push(`e.status = $${idx++}`);
    params.push(filters.status);
  }
  const res = await tx.query<any>(
    `SELECT e.*, c.company_name AS customer_name, cb.branch_name, a.contract_reference
       FROM contract_debt_recovery_events e
       JOIN customers c ON c.company_id = e.company_id AND c.id = e.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = e.company_id AND cb.id = e.branch_id
       LEFT JOIN customer_agreements a ON a.company_id = e.company_id AND a.id = e.agreement_id
      WHERE ${conds.join(' AND ')}
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT 200`,
    params
  );
  return res.rows;
}

export async function listAutomationRuns(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT * FROM contract_automation_runs
      WHERE company_id = $1
      ORDER BY started_at DESC LIMIT 50`,
    [companyId]
  );
  return res.rows;
}

export async function listContractRecoveryApprovals(tx: Transaction, companyId: number) {
  const all = await listApprovalRequests(tx, companyId, 'all');
  return all.filter(r => CONTRACT_RECOVERY_APPROVAL_ACTIONS.includes(r.action_type));
}

export async function decideContractRecoveryApproval(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  requestId: number,
  decision: 'approve' | 'reject',
  note?: string | null
) {
  const existing = await getApprovalRequest(tx, companyId, requestId);
  if (!CONTRACT_RECOVERY_APPROVAL_ACTIONS.includes(existing.action_type)) {
    throw new AccountingError(
      400,
      `Approval request #${requestId} is not a contract recovery action`,
      'INVALID_APPROVAL_SCOPE'
    );
  }
  if (decision === 'reject') {
    return rejectApprovalRequest(tx, companyId, actor, requestId, note || 'Rejected by reviewer');
  }
  return approveApprovalRequest(tx, companyId, actor, requestId, note || null);
}
