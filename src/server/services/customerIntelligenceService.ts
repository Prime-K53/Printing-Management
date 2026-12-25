/**
 * Phase 3 — Deterministic Customer 360, Profitability, Health Scoring,
 * Reorder Radar, Opportunity Radar & Risk Radar Service.
 *
 * Strictly reuses existing authoritative ERP tables and services:
 *  - Sales / Finance: invoices, invoice_lines, credit_memos, payments,
 *    payment_allocations, customer_advances, quotes, sales_orders,
 *    getCustomerCreditExposure, getCustomerAgingBuckets.
 *  - Production & Fulfillment: printing_jobs (actual_*, paper/toner/extra,
 *    reprint_of_job_id), delivery_notes, delivery_disputes.
 *  - Engagement: communications_messages, communication_consents,
 *    communication_reminders, customer_interactions (single source of truth).
 *
 * Never fabricates missing costs, never treats revenue as profit, never
 * scores unavailable health factors, and never modifies customer status or
 * credit limits automatically.
 */
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import { getCustomerCreditExposure } from './commercialHelpers.ts';
import { getCustomerAgingBuckets } from './salesService.ts';
import {
  formatDecimal2,
  formatDecimal4,
  parseDecimal4,
  toMoneyNumber,
} from '../../shared/decimal.ts';

export type CostStatus = 'actual' | 'estimated' | 'incomplete' | 'unavailable' | 'restricted';
export type HealthBand = 'healthy' | 'watch' | 'at_risk' | 'critical' | 'insufficient_data';
export type ConfidenceLevel = 'high' | 'medium' | 'low';
export type PaymentReliability = 'excellent' | 'good' | 'fair' | 'poor' | 'insufficient_data';
export type RiskDomain = 'commercial' | 'financial' | 'service';
export type RiskSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface IntelligenceOptions {
  dateFrom?: string;
  dateTo?: string;
  inactiveDays?: number;
  includeCosts?: boolean;
  asOfDate?: string;
}

export interface ProductPurchaseSummary {
  key: string;
  itemId: number | null;
  label: string;
  category: PrintProductCategory;
  source: 'invoice_line' | 'printing_job';
  orderCount: number;
  totalQuantity: number;
  totalRevenue: number;
  lastPurchaseDate: string;
}

export type PrintProductCategory =
  | 'exam_paper'
  | 'exercise_books'
  | 'stationery'
  | 'business_forms'
  | 'packaging'
  | 'custom_print'
  | 'other';

export interface ProfitabilityTrendPoint {
  month: string; // YYYY-MM
  revenue: number;
  cost: number | null;
  grossProfit: number | null;
  grossMarginPct: number | null;
  costStatus: CostStatus;
}

export interface CustomerProfitability {
  costAccessGranted: boolean;
  costStatus: CostStatus;
  basisLabel: string;
  recognisedRevenue: number;
  creditNoteAdjustments: number;
  netRevenue: number;
  revenueWithCostData: number;
  revenueMissingCostData: number;
  costCoveragePct: number;
  directMaterialCost: number | null;
  productionLabourCost: number | null;
  productionMachineCost: number | null;
  reprintCost: number | null;
  wasteMemoCost: number | null;
  estimatedLegacyPrintCost: number | null;
  totalAttributedCost: number | null;
  grossProfit: number | null;
  grossMarginPct: number | null;
  outstandingReceivables: number;
  paymentExposure: number;
  monthlyTrend: ProfitabilityTrendPoint[];
  calculationSources: string[];
  limitations: string[];
}

export interface HealthFactor {
  key: string;
  label: string;
  weight: number;
  available: boolean;
  score: number | null; // 0-100
  impact: 'positive' | 'neutral' | 'negative' | 'unavailable';
  evidence: string;
  reason: string;
}

export interface CustomerHealth {
  score: number | null; // 0-100, null when zero factors have data
  band: HealthBand;
  dataCompletenessPct: number;
  confidence: ConfidenceLevel;
  scorableWeight: number;
  totalWeight: number;
  factors: HealthFactor[];
  positiveContributors: string[];
  negativeContributors: string[];
  unavailableFactors: string[];
  calculatedAt: string;
}

export interface ReorderPrediction {
  id: string;
  customerId: number;
  customerName: string;
  itemId: number | null;
  productLabel: string;
  category: PrintProductCategory;
  source: 'invoice_line' | 'printing_job';
  purchaseCount: number;
  averageIntervalDays: number;
  minIntervalDays: number;
  maxIntervalDays: number;
  lastPurchaseDate: string;
  daysSinceLastPurchase: number;
  expectedReorderWindow: { from: string; to: string };
  windowStatus: 'overdue_cycle' | 'due_soon' | 'upcoming' | 'normal';
  averageOrderValue: number | null;
  confidence: ConfidenceLevel;
  evidence: string;
  recommendedAction: string;
}

export type OpportunityType =
  | 'pending_quote'
  | 'low_quote_conversion'
  | 'declining_activity'
  | 'cross_sell_gap'
  | 'reorder_window'
  | 'completed_job_followup'
  | 'growing_account'
  | 'overdue_commercial_followup';

export interface CustomerOpportunity {
  id: string;
  type: OpportunityType;
  customerId: number;
  customerName: string;
  title: string;
  estimatedValue: number | null;
  estimatedValueBasis: string | null;
  evidence: string;
  reasoning: string;
  priority: 'low' | 'medium' | 'high';
  suggestedAction: string;
  sourceRecords: Array<{ type: string; id?: number; reference: string }>;
}

export interface CustomerRiskSignal {
  id: string;
  domain: RiskDomain;
  code: string;
  customerId: number;
  customerName: string;
  title: string;
  severity: RiskSeverity;
  evidence: string;
  explanation: string;
  sourceRecords: Array<{ type: string; id?: number; reference: string }>;
}

export interface Customer360Intelligence {
  customer: {
    id: number;
    name: string;
    companyName: string | null;
    customerCode: string | null;
    customerType: string;
    accountRole: string;
    email: string | null;
    phone: string | null;
    currencyCode: string;
    creditLimit: number;
    customerStatus: string;
    isActive: boolean;
    doNotContact: boolean;
    notes: string | null;
    createdAt: string | null;
  };
  period: {
    dateFrom: string | null;
    dateTo: string | null;
    asOfDate: string;
    inactiveThresholdDays: number;
  };
  commercial: {
    totalInvoices: number;
    invoicedRevenue: number;
    netLifetimeRevenue: number;
    totalCreditNotes: number;
    creditNotesValue: number;
    totalQuotes: number;
    totalQuotesValue: number;
    acceptedQuotesCount: number;
    openQuotesCount: number;
    openQuotesValue: number;
    expiringQuotesCount: number;
    quoteConversionRatePct: number | null;
    totalSalesOrders: number;
    salesOrdersValue: number;
    purchaseFrequencyPerMonth: number | null;
    averagePurchaseIntervalDays: number | null;
    averageOrderValue: number | null;
    lastTransactionDate: string | null;
    daysSinceLastTransaction: number | null;
    revenueLast90d: number;
    revenuePrior90d: number;
    salesTrendPct: number | null;
    isInactive: boolean;
    topProducts: ProductPurchaseSummary[];
  };
  financial: {
    outstandingReceivables: number;
    overdueBalance: number;
    overdueInvoicesCount: number;
    agingBuckets: {
      current: number;
      d1_30: number;
      d31_60: number;
      d61_90: number;
      d90plus: number;
    };
    totalPaymentsCount: number;
    totalPaidAmount: number;
    averagePaymentDelayDays: number | null;
    latePaymentsCount: number;
    onTimePaymentsCount: number;
    creditLimit: number;
    creditExposure: number;
    creditUtilizationPct: number | null;
    totalAdvancesAmount: number;
    unappliedAdvancesAmount: number;
    advancesCount: number;
    creditMemosCount: number;
    creditMemosValue: number;
    paymentReliability: PaymentReliability;
  };
  operational: {
    totalProductionJobs: number;
    completedJobs: number;
    activeJobs: number;
    cancelledJobs: number;
    reprintJobsCount: number;
    totalDeliveries: number;
    deliveredCount: number;
    partialDeliveriesCount: number;
    cancelledDeliveriesCount: number;
    avgDispatchToDeliveryDays: number | null;
    disputesCount: number;
    openDisputesCount: number;
    lateDeliveriesCount: number;
    disputesByType: Record<string, number>;
    frequentPrintProducts: Array<{ title: string; jobType: string; count: number; lastJobDate: string }>;
    productionRequirementsNotes: string[];
  };
  engagement: {
    preferredChannel: string | null;
    doNotContact: boolean;
    consentsCount: number;
    marketingConsentActive: boolean;
    transactionalConsentWithdrawn: boolean;
    totalOutboundMessages: number;
    outboundByChannel: Record<string, number>;
    deliveryOutcomes: {
      queued: number;
      sent: number;
      delivered: number;
      read: number;
      failed: number;
    };
    inboundRepliesCount: number;
    unresolvedInboundCount: number;
    openRemindersCount: number;
    overdueRemindersCount: number;
    completedRemindersCount: number;
    interactionsCount: number;
    openComplaintsCount: number;
    marketingMessagesSent: number;
    timelineViewNote: string;
  };
  profitability: CustomerProfitability;
  health: CustomerHealth;
  reorders: ReorderPrediction[];
  opportunities: CustomerOpportunity[];
  risks: CustomerRiskSignal[];
  calculatedAt: string;
  sourceDataFreshness: {
    latestInvoiceDate: string | null;
    latestPaymentDate: string | null;
    latestJobDate: string | null;
    latestCommunicationAt: string | null;
  };
}

function isoDateOnly(raw: unknown): string | null {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00Z`).getTime();
  const b = new Date(`${toIso}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

function addDaysIso(fromIso: string, days: number): string {
  const d = new Date(`${fromIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  return d.toISOString().slice(0, 10);
}

export function classifyPrintCategory(label: string, jobType?: string | null): PrintProductCategory {
  const t = `${label || ''} ${jobType || ''}`.toLowerCase();
  if (jobType === 'exam_paper' || /\b(exam|examination|mock paper|assessment|test paper|question paper)\b/.test(t)) {
    return 'exam_paper';
  }
  if (/\b(exercise book|notebook|ruled book|counter book|composition book|logbook)\b/.test(t)) {
    return 'exercise_books';
  }
  if (/\b(receipt book|invoice book|voucher|delivery book|waybill|business form|letterhead|ncr|carbonless|lpo|cheque|form)\b/.test(t)) {
    return 'business_forms';
  }
  if (/\b(packaging|box|carton|label|sticker|wrapper|bag|sleeve)\b/.test(t)) {
    return 'packaging';
  }
  if (/\b(stationery|pen|pencil|stapler|marker|folder|file|ream|paper|envelope|binder|clip)\b/.test(t)) {
    return 'stationery';
  }
  if (jobType || /\b(print|brochure|flyer|poster|booklet|banner|calendar|card|photocopy|magazine|catalogue)\b/.test(t)) {
    return 'custom_print';
  }
  return 'other';
}

function normalizeProductKey(itemId: number | null, label: string): string {
  if (itemId && itemId > 0) return `item:${itemId}`;
  const norm = label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return `txt:${norm.slice(0, 64)}`;
}

function sanitizeDateFilter(raw?: string): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function computeReorderPredictions(
  customerId: number,
  customerName: string,
  asOfDate: string,
  purchases: Array<{
    itemId: number | null;
    label: string;
    category: PrintProductCategory;
    source: 'invoice_line' | 'printing_job';
    date: string;
    amount: number;
  }>
): ReorderPrediction[] {
  const byKey = new Map<
    string,
    {
      itemId: number | null;
      label: string;
      category: PrintProductCategory;
      source: 'invoice_line' | 'printing_job';
      byDate: Map<string, number>;
    }
  >();

  for (const p of purchases) {
    if (!p.date || !p.label.trim()) continue;
    const key = normalizeProductKey(p.itemId, p.label);
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = {
        itemId: p.itemId,
        label: p.label.trim(),
        category: p.category,
        source: p.source,
        byDate: new Map(),
      };
      byKey.set(key, bucket);
    }
    bucket.byDate.set(p.date, (bucket.byDate.get(p.date) || 0) + p.amount);
  }

  const results: ReorderPrediction[] = [];
  for (const [key, b] of byKey.entries()) {
    const dates = Array.from(b.byDate.keys()).sort();
    if (dates.length < 2) continue;

    const intervals: number[] = [];
    for (let i = 1; i < dates.length; i++) {
      const gap = daysBetween(dates[i - 1], dates[i]);
      if (gap >= 1) intervals.push(gap);
    }
    if (intervals.length === 0) continue;

    const avgInterval = intervals.reduce((a, v) => a + v, 0) / intervals.length;
    const minInterval = Math.min(...intervals);
    const maxInterval = Math.max(...intervals);
    const lastDate = dates[dates.length - 1];
    const daysSince = Math.max(0, daysBetween(lastDate, asOfDate));

    // Coefficient of variation drives confidence honesty
    const variance =
      intervals.reduce((acc, v) => acc + Math.pow(v - avgInterval, 2), 0) / intervals.length;
    const stdDev = Math.sqrt(variance);
    const cv = avgInterval > 0 ? stdDev / avgInterval : 1;

    let confidence: ConfidenceLevel = 'low';
    if (dates.length >= 4 && cv <= 0.3) confidence = 'high';
    else if (dates.length >= 3 && cv <= 0.5) confidence = 'medium';
    else if (dates.length === 2 && avgInterval >= 7 && avgInterval <= 180) confidence = 'low';

    const tolerance = Math.max(3, Math.round(Math.min(stdDev || avgInterval * 0.2, avgInterval * 0.35)));
    const expectedFrom = addDaysIso(lastDate, Math.max(1, Math.round(avgInterval - tolerance)));
    const expectedTo = addDaysIso(lastDate, Math.round(avgInterval + tolerance));

    let windowStatus: ReorderPrediction['windowStatus'] = 'normal';
    if (daysSince > avgInterval + tolerance) windowStatus = 'overdue_cycle';
    else if (daysSince >= avgInterval - tolerance) windowStatus = 'due_soon';
    else if (daysSince >= avgInterval * 0.7) windowStatus = 'upcoming';

    const totals = Array.from(b.byDate.values()).filter(v => v > 0);
    const avgVal = totals.length > 0 ? round2(totals.reduce((a, v) => a + v, 0) / totals.length) : null;

    results.push({
      id: `reorder:${customerId}:${key}`,
      customerId,
      customerName,
      itemId: b.itemId,
      productLabel: b.label,
      category: b.category,
      source: b.source,
      purchaseCount: dates.length,
      averageIntervalDays: Math.round(avgInterval),
      minIntervalDays: minInterval,
      maxIntervalDays: maxInterval,
      lastPurchaseDate: lastDate,
      daysSinceLastPurchase: daysSince,
      expectedReorderWindow: { from: expectedFrom, to: expectedTo },
      windowStatus,
      averageOrderValue: avgVal,
      confidence,
      evidence: `${dates.length} distinct order dates (${dates.slice(-4).join(', ')}), avg cycle ${Math.round(avgInterval)}d (range ${minInterval}–${maxInterval}d), last ordered ${daysSince}d ago.`,
      recommendedAction:
        windowStatus === 'overdue_cycle'
          ? `Proactively check in about reordering "${b.label}" — past typical ${Math.round(avgInterval)}-day cycle (signal only, not guaranteed).`
          : windowStatus === 'due_soon'
          ? `Prepare reorder reminder or quotation for "${b.label}" ahead of expected window (${expectedFrom} to ${expectedTo}).`
          : `Monitor "${b.label}" for expected repeat demand around ${expectedFrom} to ${expectedTo}.`,
    });
  }

  const rank = { overdue_cycle: 0, due_soon: 1, upcoming: 2, normal: 3 };
  return results.sort((a, b) => rank[a.windowStatus] - rank[b.windowStatus] || b.purchaseCount - a.purchaseCount);
}

/**
 * Fetches distinct print product categories sold company-wide so cross-sell
 * opportunities only suggest categories the business actually supplies.
 */
async function getCompanyActiveCategories(tx: Transaction, companyId: number): Promise<Set<PrintProductCategory>> {
  const res = await tx.query<{ description: string }>(
    `SELECT DISTINCT description FROM invoice_lines WHERE company_id = $1 LIMIT 200`,
    [companyId]
  );
  const cats = new Set<PrintProductCategory>();
  for (const r of res.rows) {
    const c = classifyPrintCategory(r.description);
    if (c !== 'other') cats.add(c);
  }
  const jobRes = await tx.query<{ job_type: string; title: string }>(
    `SELECT DISTINCT job_type, title FROM printing_jobs WHERE company_id = $1 LIMIT 100`,
    [companyId]
  );
  for (const r of jobRes.rows) {
    const c = classifyPrintCategory(r.title, r.job_type);
    if (c !== 'other') cats.add(c);
  }
  return cats;
}

const RELATED_CATEGORY_MAP: Record<PrintProductCategory, PrintProductCategory[]> = {
  exam_paper: ['exercise_books', 'stationery'],
  exercise_books: ['exam_paper', 'stationery'],
  stationery: ['business_forms', 'custom_print'],
  business_forms: ['stationery', 'custom_print'],
  packaging: ['custom_print', 'business_forms'],
  custom_print: ['stationery', 'business_forms'],
  other: [],
};

const CATEGORY_LABEL: Record<PrintProductCategory, string> = {
  exam_paper: 'Examination Papers',
  exercise_books: 'Exercise Books',
  stationery: 'Stationery',
  business_forms: 'Business Forms & Receipt Books',
  packaging: 'Packaging & Labels',
  custom_print: 'Custom Print Jobs',
  other: 'Other',
};

interface AgingSummary {
  buckets: {
    current4: bigint;
    d1_30_4: bigint;
    d31_60_4: bigint;
    d61_90_4: bigint;
    d90plus4: bigint;
  };
  total4: bigint;
  unapplied4: bigint;
}

interface Customer360RawBundle {
  cust: any;
  exposure4: bigint;
  aging: AgingSummary;
  invRows: any[];
  allInvRows: any[];
  invLineRows: any[];
  histInvLineRows: any[];
  cmRows: any[];
  allCmRows: any[];
  qRows: any[];
  soRows: any[];
  payRows: any[];
  allocDelayRows: any[];
  advRows: any[];
  jobRows: any[];
  delRows: any[];
  dispRows: any[];
  commRows: any[];
  consentRows: any[];
  prefChannel: string | null;
  remRows: any[];
  ixRows: any[];
}

function groupRowsByCustomer<T extends { customer_id: number | string }>(rows: T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const r of rows) {
    const cid = Number(r.customer_id);
    let bucket = map.get(cid);
    if (!bucket) {
      bucket = [];
      map.set(cid, bucket);
    }
    bucket.push(r);
  }
  return map;
}

function computeAgingBucketsFromRows(
  allInvRows: any[],
  unapplied4: bigint,
  asOfDate: string
): AgingSummary {
  const openInvs = allInvRows
    .filter((r: any) => {
      if (r.is_sales_receipt) return false;
      const bal4 = parseDecimal4(r.balance_due || 0);
      const idate = isoDateOnly(r.invoice_date);
      return bal4 > 0n && idate !== null && idate <= asOfDate;
    })
    .sort((a: any, b: any) => {
      const da = isoDateOnly(a.due_date) || '';
      const db = isoDateOnly(b.due_date) || '';
      if (da !== db) return da.localeCompare(db);
      return Number(a.id) - Number(b.id);
    });

  let remainingCredit4 = unapplied4 > 0n ? unapplied4 : 0n;
  const buckets = {
    current4: 0n,
    d1_30_4: 0n,
    d31_60_4: 0n,
    d61_90_4: 0n,
    d90plus4: 0n,
  };

  for (const inv of openInvs) {
    const bal4 = parseDecimal4(inv.balance_due || 0);
    const applied4 = remainingCredit4 > 0n ? (remainingCredit4 < bal4 ? remainingCredit4 : bal4) : 0n;
    remainingCredit4 -= applied4;
    const net4 = bal4 - applied4;
    const due = isoDateOnly(inv.due_date) || asOfDate;
    const days = daysBetween(due, asOfDate);
    if (days <= 0) buckets.current4 += net4;
    else if (days <= 30) buckets.d1_30_4 += net4;
    else if (days <= 60) buckets.d31_60_4 += net4;
    else if (days <= 90) buckets.d61_90_4 += net4;
    else buckets.d90plus4 += net4;
  }

  return {
    buckets,
    total4:
      buckets.current4 +
      buckets.d1_30_4 +
      buckets.d31_60_4 +
      buckets.d61_90_4 +
      buckets.d90plus4,
    unapplied4,
  };
}

export async function getCustomer360Intelligence(
  tx: Transaction,
  companyId: number,
  customerId: number,
  options: IntelligenceOptions = {},
  preloadedCompanyCategories?: Set<PrintProductCategory>
): Promise<Customer360Intelligence> {
  const calculatedAt = new Date().toISOString();
  const asOfDate = sanitizeDateFilter(options.asOfDate) || calculatedAt.slice(0, 10);
  const dateFrom = sanitizeDateFilter(options.dateFrom);
  const dateTo = sanitizeDateFilter(options.dateTo);
  const inactiveDays = Math.max(15, Math.min(365, Number(options.inactiveDays || 90)));
  const includeCosts = options.includeCosts !== false;

  // 1. Customer master record
  const custRes = await tx.query<any>(
    `SELECT id, name, company_name, customer_code, customer_type, account_role,
            email, phone, currency_code, COALESCE(credit_limit, 0)::text AS credit_limit,
            customer_status, is_active, COALESCE(do_not_contact, FALSE) AS do_not_contact,
            notes, created_at::text AS created_at
       FROM customers
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const cust = custRes.rows[0];

  // 2. Authoritative credit exposure & AR aging from existing services
  const exposure = await getCustomerCreditExposure(tx, companyId, customerId);
  const aging = await getCustomerAgingBuckets(tx, companyId, customerId, asOfDate);

  // 3. Invoices (sequential queries — safe on single-connection PGlite tx)
  const invConds = [`company_id = $1`, `customer_id = $2`, `status NOT IN ('voided', 'draft')`];
  const invParams: unknown[] = [companyId, customerId];
  if (dateFrom) {
    invParams.push(dateFrom);
    invConds.push(`invoice_date >= $${invParams.length}::DATE`);
  }
  if (dateTo) {
    invParams.push(dateTo);
    invConds.push(`invoice_date <= $${invParams.length}::DATE`);
  }
  const invRes = await tx.query<any>(
    `SELECT id, invoice_number, invoice_date::text AS invoice_date, due_date::text AS due_date,
            status, is_sales_receipt,
            subtotal::text AS subtotal, tax_amount::text AS tax_amount, total::text AS total,
            ${includeCosts ? "COALESCE(total_cost, 0)::text AS total_cost," : "'0'::text AS total_cost,"}
            COALESCE(amount_paid, 0)::text AS amount_paid,
            COALESCE(balance_due, 0)::text AS balance_due
       FROM invoices
      WHERE ${invConds.join(' AND ')}
      ORDER BY invoice_date ASC, id ASC`,
    invParams
  );

  // Lifetime invoices (unfiltered by dateFrom/dateTo for recency, intervals, lifetime revenue & trend)
  const allInvRes =
    dateFrom || dateTo
      ? await tx.query<any>(
          `SELECT id, invoice_number, invoice_date::text AS invoice_date, due_date::text AS due_date,
                  status, is_sales_receipt, subtotal::text AS subtotal, total::text AS total,
                  COALESCE(balance_due, 0)::text AS balance_due
             FROM invoices
            WHERE company_id = $1 AND customer_id = $2 AND status NOT IN ('voided', 'draft')
            ORDER BY invoice_date ASC, id ASC`,
          [companyId, customerId]
        )
      : invRes;

  const invIds = invRes.rows.map((r: any) => Number(r.id));
  const invLinesRes =
    invIds.length > 0
      ? await tx.query<any>(
          `SELECT il.invoice_id, il.item_id, il.description,
                  il.quantity::text AS quantity, il.amount::text AS amount,
                  ${includeCosts ? "COALESCE(il.total_cost, 0)::text AS total_cost," : "'0'::text AS total_cost,"}
                  i.invoice_date::text AS invoice_date
             FROM invoice_lines il
             JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
            WHERE il.company_id = $1 AND il.invoice_id = ANY($2::BIGINT[])
            ORDER BY i.invoice_date ASC, il.id ASC`,
          [companyId, invIds]
        )
      : { rows: [] as any[] };

  // Also fetch historical invoice lines (for reorder detection even when date-filtered)
  const histInvLinesRes =
    dateFrom || dateTo
      ? await tx.query<any>(
          `SELECT il.item_id, il.description, il.quantity::text AS quantity,
                  il.amount::text AS amount, i.invoice_date::text AS invoice_date
             FROM invoice_lines il
             JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
            WHERE il.company_id = $1 AND i.customer_id = $2
              AND i.status NOT IN ('voided', 'draft')
            ORDER BY i.invoice_date ASC, il.id ASC`,
          [companyId, customerId]
        )
      : invLinesRes;

  // 4. Credit memos (revenue adjustments)
  const cmConds = [`company_id = $1`, `customer_id = $2`, `status <> 'voided'`];
  const cmParams: unknown[] = [companyId, customerId];
  if (dateFrom) {
    cmParams.push(dateFrom);
    cmConds.push(`credit_date >= $${cmParams.length}::DATE`);
  }
  if (dateTo) {
    cmParams.push(dateTo);
    cmConds.push(`credit_date <= $${cmParams.length}::DATE`);
  }
  const cmRes = await tx.query<any>(
    `SELECT id, credit_number, credit_date::text AS credit_date, status,
            subtotal::text AS subtotal, total::text AS total,
            COALESCE(remaining_credit, 0)::text AS remaining_credit
       FROM credit_memos
      WHERE ${cmConds.join(' AND ')}
      ORDER BY credit_date DESC, id DESC`,
    cmParams
  );
  const allCmRes =
    dateFrom || dateTo
      ? await tx.query<any>(
          `SELECT subtotal::text AS subtotal, total::text AS total
             FROM credit_memos
            WHERE company_id = $1 AND customer_id = $2 AND status <> 'voided'`,
          [companyId, customerId]
        )
      : cmRes;

  // 5. Quotes
  const qRes = await tx.query<any>(
    `SELECT id, quote_number, title, status, total::text AS total,
            valid_until::text AS valid_until, created_at::text AS created_at
       FROM quotes
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY created_at DESC, id DESC`,
    [companyId, customerId]
  );

  // 6. Sales orders
  const soRes = await tx.query<any>(
    `SELECT id, sales_order_number, status, total::text AS total, created_at::text AS created_at
       FROM sales_orders
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY created_at DESC, id DESC`,
    [companyId, customerId]
  );

  // 7. Payments & allocations (for real payment delay!)
  const payRes = await tx.query<any>(
    `SELECT id, payment_number, payment_date::text AS payment_date,
            amount::text AS amount, payment_method, is_voided
       FROM payments
      WHERE company_id = $1 AND customer_id = $2 AND COALESCE(is_voided, FALSE) = FALSE
      ORDER BY payment_date DESC, id DESC`,
    [companyId, customerId]
  );
  const allocDelayRes = await tx.query<any>(
    `SELECT pa.amount::text AS amount,
            p.payment_date::text AS payment_date,
            i.due_date::text AS due_date,
            i.invoice_number
       FROM payment_allocations pa
       JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
       JOIN invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
      WHERE pa.company_id = $1
        AND p.customer_id = $2
        AND COALESCE(p.is_voided, FALSE) = FALSE
        AND i.status <> 'voided'
        AND i.is_sales_receipt = FALSE`,
    [companyId, customerId]
  );

  // 8. Customer advances (unapplied deposits)
  const advRes = await tx.query<any>(
    `SELECT id, advance_number, status, amount::text AS amount,
            COALESCE(allocated_amount, 0)::text AS allocated_amount,
            COALESCE(refunded_amount, 0)::text AS refunded_amount
       FROM customer_advances
      WHERE company_id = $1 AND customer_id = $2 AND status <> 'reversed'`,
    [companyId, customerId]
  );

  // 9. Printing jobs (authoritative production costs & reprints)
  const jobRes = await tx.query<any>(
    `SELECT id, job_number, job_type, title, status, job_date::text AS job_date,
            invoice_id, reprint_of_job_id, reprint_reason, notes,
            ${
              includeCosts
                ? `COALESCE(paper_cost, 0)::text AS paper_cost,
                   COALESCE(toner_cost, 0)::text AS toner_cost,
                   COALESCE(extra_cost, 0)::text AS extra_cost,
                   COALESCE(actual_material_cost, 0)::text AS actual_material_cost,
                   COALESCE(actual_waste_cost, 0)::text AS actual_waste_cost,
                   COALESCE(actual_labour_cost, 0)::text AS actual_labour_cost,
                   COALESCE(actual_machine_cost, 0)::text AS actual_machine_cost,`
                : `'0'::text AS paper_cost,
                   '0'::text AS toner_cost,
                   '0'::text AS extra_cost,
                   '0'::text AS actual_material_cost,
                   '0'::text AS actual_waste_cost,
                   '0'::text AS actual_labour_cost,
                   '0'::text AS actual_machine_cost,`
            }
            COALESCE(manual_selling_price, 0)::text AS manual_selling_price
       FROM printing_jobs
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY job_date ASC, id ASC`,
    [companyId, customerId]
  );

  // 10. Delivery notes & disputes
  const delRes = await tx.query<any>(
    `SELECT id, delivery_number, status, dispatch_date::text AS dispatch_date,
            delivered_at::text AS delivered_at
       FROM delivery_notes
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY dispatch_date DESC, id DESC`,
    [companyId, customerId]
  );
  const dispRes = await tx.query<any>(
    `SELECT dd.id, dd.dispute_type, dd.status, dd.reason, dd.created_at::text AS created_at,
            dn.delivery_number
       FROM delivery_disputes dd
       JOIN delivery_notes dn ON dn.company_id = dd.company_id AND dn.id = dd.delivery_note_id
      WHERE dd.company_id = $1 AND dn.customer_id = $2
      ORDER BY dd.created_at DESC`,
    [companyId, customerId]
  );

  // 11. Engagement data (shared single-source tables with Communication Timeline!)
  const commRes = await tx.query<any>(
    `SELECT id, direction, channel, category, status, delivery_state,
            ai_metadata_json, created_at::text AS created_at
       FROM communications_messages
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY created_at DESC`,
    [companyId, customerId]
  );
  const consentRes = await tx.query<any>(
    `SELECT channel, consent_type, status, created_at::text AS created_at
       FROM communication_consents
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY created_at DESC, id DESC`,
    [companyId, customerId]
  );
  const prefRes = await tx.query<any>(
    `SELECT channel FROM communication_preferences
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY updated_at DESC LIMIT 1`,
    [companyId, customerId]
  );
  const remRes = await tx.query<any>(
    `SELECT id, title, status, due_date::text AS due_date, priority
       FROM communication_reminders
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY due_date ASC NULLS LAST, id DESC`,
    [companyId, customerId]
  );
  const ixRes = await tx.query<any>(
    `SELECT id, interaction_type, status, subject, follow_up_due_at::text AS follow_up_due_at
       FROM customer_interactions
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY created_at DESC`,
    [companyId, customerId]
  );

  const companyCats = preloadedCompanyCategories ?? (await getCompanyActiveCategories(tx, companyId));

  return buildCustomer360Intelligence(
    {
      cust,
      exposure4: exposure.exposure4,
      aging,
      invRows: invRes.rows,
      allInvRows: allInvRes.rows,
      invLineRows: invLinesRes.rows,
      histInvLineRows: histInvLinesRes.rows,
      cmRows: cmRes.rows,
      allCmRows: allCmRes.rows,
      qRows: qRes.rows,
      soRows: soRes.rows,
      payRows: payRes.rows,
      allocDelayRows: allocDelayRes.rows,
      advRows: advRes.rows,
      jobRows: jobRes.rows,
      delRows: delRes.rows,
      dispRows: dispRes.rows,
      commRows: commRes.rows,
      consentRows: consentRes.rows,
      prefChannel: prefRes.rows[0]?.channel ?? null,
      remRows: remRes.rows,
      ixRows: ixRes.rows,
    },
    { calculatedAt, asOfDate, dateFrom, dateTo, inactiveDays, includeCosts },
    companyCats
  );
}

function buildCustomer360Intelligence(
  bundle: Customer360RawBundle,
  ctx: {
    calculatedAt: string;
    asOfDate: string;
    dateFrom: string | null;
    dateTo: string | null;
    inactiveDays: number;
    includeCosts: boolean;
  },
  companyCats: Set<PrintProductCategory>
): Customer360Intelligence {
  const { calculatedAt, asOfDate, dateFrom, dateTo, inactiveDays, includeCosts } = ctx;
  const { cust, exposure4, aging } = bundle;
  const exposure = { exposure4 };
  const customerId = Number(cust.id);
  const customerName = cust.company_name || cust.name || `Customer #${customerId}`;
  const invRes = { rows: bundle.invRows };
  const allInvRes = { rows: bundle.allInvRows };
  const invLinesRes = { rows: bundle.invLineRows };
  const histInvLinesRes = { rows: bundle.histInvLineRows };
  const cmRes = { rows: bundle.cmRows };
  const allCmRes = { rows: bundle.allCmRows };
  const qRes = { rows: bundle.qRows };
  const soRes = { rows: bundle.soRows };
  const payRes = { rows: bundle.payRows };
  const allocDelayRes = { rows: bundle.allocDelayRows };
  const advRes = { rows: bundle.advRows };
  const jobRes = { rows: bundle.jobRows };
  const delRes = { rows: bundle.delRows };
  const dispRes = { rows: bundle.dispRows };
  const commRes = { rows: bundle.commRows };
  const consentRes = { rows: bundle.consentRows };
  const prefRes = { rows: bundle.prefChannel ? [{ channel: bundle.prefChannel }] : [] };
  const remRes = { rows: bundle.remRows };
  const ixRes = { rows: bundle.ixRows };

  // ─── Aggregate Commercial Metrics ───────────────────────────────────
  let invoicedTotal4 = 0n;
  let invoicedSubtotal4 = 0n;
  for (const r of invRes.rows) {
    invoicedTotal4 += parseDecimal4(r.total || 0);
    invoicedSubtotal4 += parseDecimal4(r.subtotal || 0);
  }
  let creditTotal4 = 0n;
  let creditSubtotal4 = 0n;
  for (const r of cmRes.rows) {
    creditTotal4 += parseDecimal4(r.total || 0);
    creditSubtotal4 += parseDecimal4(r.subtotal || 0);
  }
  let lifetimeInvTotal4 = 0n;
  for (const r of allInvRes.rows) lifetimeInvTotal4 += parseDecimal4(r.total || 0);
  let lifetimeCmTotal4 = 0n;
  for (const r of allCmRes.rows) lifetimeCmTotal4 += parseDecimal4(r.total || 0);

  const invoiceDates = allInvRes.rows
    .map((r: any) => isoDateOnly(r.invoice_date))
    .filter((d: string | null): d is string => Boolean(d))
    .sort();
  const lastTransactionDate = invoiceDates.length > 0 ? invoiceDates[invoiceDates.length - 1] : null;
  const daysSinceLastTransaction =
    lastTransactionDate !== null ? Math.max(0, daysBetween(lastTransactionDate, asOfDate)) : null;

  let avgPurchaseIntervalDays: number | null = null;
  let purchaseFrequencyPerMonth: number | null = null;
  const distinctInvDates = Array.from(new Set(invoiceDates));
  if (distinctInvDates.length >= 2) {
    let sumGap = 0;
    for (let i = 1; i < distinctInvDates.length; i++) {
      sumGap += Math.max(1, daysBetween(distinctInvDates[i - 1], distinctInvDates[i]));
    }
    avgPurchaseIntervalDays = round2(sumGap / (distinctInvDates.length - 1));
    const spanDays = Math.max(30, daysBetween(distinctInvDates[0], asOfDate));
    purchaseFrequencyPerMonth = round2((allInvRes.rows.length / spanDays) * 30);
  } else if (allInvRes.rows.length === 1 && lastTransactionDate) {
    purchaseFrequencyPerMonth = round2(allInvRes.rows.length / Math.max(1, Math.ceil(Math.max(30, daysBetween(lastTransactionDate, asOfDate)) / 30)));
  }

  const avgOrderValue =
    invRes.rows.length > 0 ? toMoneyNumber(invoicedTotal4 / BigInt(invRes.rows.length), 'HALF_UP') : null;

  // Sales trend: last 90d vs prior 90d (relative to asOfDate)
  const d90Start = addDaysIso(asOfDate, -90);
  const d180Start = addDaysIso(asOfDate, -180);
  let revLast90_4 = 0n;
  let revPrior90_4 = 0n;
  for (const r of allInvRes.rows) {
    const dt = isoDateOnly(r.invoice_date);
    if (!dt) continue;
    if (dt > d90Start && dt <= asOfDate) revLast90_4 += parseDecimal4(r.total || 0);
    else if (dt > d180Start && dt <= d90Start) revPrior90_4 += parseDecimal4(r.total || 0);
  }
  const revenueLast90d = toMoneyNumber(revLast90_4, 'HALF_UP');
  const revenuePrior90d = toMoneyNumber(revPrior90_4, 'HALF_UP');
  const salesTrendPct =
    revPrior90_4 > 0n
      ? round2(((Number(revLast90_4) - Number(revPrior90_4)) / Number(revPrior90_4)) * 100)
      : null;

  // Quotes aggregation
  let totalQuotesValue4 = 0n;
  let openQuotesCount = 0;
  let openQuotesValue4 = 0n;
  let expiringQuotesCount = 0;
  let acceptedQuotesCount = 0;
  let decidedQuotesCount = 0;
  const expiringCutoff = addDaysIso(asOfDate, 7);
  for (const q of qRes.rows) {
    const qt4 = parseDecimal4(q.total || 0);
    totalQuotesValue4 += qt4;
    if (q.status === 'draft' || q.status === 'sent') {
      openQuotesCount++;
      openQuotesValue4 += qt4;
      const vu = isoDateOnly(q.valid_until);
      if (vu && vu >= asOfDate && vu <= expiringCutoff) expiringQuotesCount++;
    } else if (q.status === 'accepted' || q.status === 'converted') {
      acceptedQuotesCount++;
      decidedQuotesCount++;
    } else if (q.status === 'rejected' || q.status === 'declined' || q.status === 'expired') {
      decidedQuotesCount++;
    }
  }
  const quoteConversionRatePct =
    decidedQuotesCount > 0 ? round2((acceptedQuotesCount / decidedQuotesCount) * 100) : null;

  // Sales orders aggregation
  let salesOrdersValue4 = 0n;
  for (const so of soRes.rows) {
    if (so.status !== 'cancelled') salesOrdersValue4 += parseDecimal4(so.total || 0);
  }

  // Top products & reorder feed
  const productMap = new Map<string, ProductPurchaseSummary>();
  const reorderPurchases: Array<{
    itemId: number | null;
    label: string;
    category: PrintProductCategory;
    source: 'invoice_line' | 'printing_job';
    date: string;
    amount: number;
  }> = [];

  for (const l of histInvLinesRes.rows) {
    const dt = isoDateOnly(l.invoice_date);
    const label = String(l.description || '').trim();
    if (!label || !dt) continue;
    const itemId = l.item_id ? Number(l.item_id) : null;
    const category = classifyPrintCategory(label);
    const amt = toMoneyNumber(parseDecimal4(l.amount || 0), 'HALF_UP');
    reorderPurchases.push({ itemId, label, category, source: 'invoice_line', date: dt, amount: amt });
  }

  for (const l of invLinesRes.rows) {
    const dt = isoDateOnly(l.invoice_date) || asOfDate;
    const label = String(l.description || '').trim();
    if (!label) continue;
    const itemId = l.item_id ? Number(l.item_id) : null;
    const key = normalizeProductKey(itemId, label);
    const amt = toMoneyNumber(parseDecimal4(l.amount || 0), 'HALF_UP');
    const qty = Number(l.quantity || 0);
    const existing = productMap.get(key);
    if (existing) {
      existing.orderCount += 1;
      existing.totalQuantity = round2(existing.totalQuantity + qty);
      existing.totalRevenue = round2(existing.totalRevenue + amt);
      if (dt > existing.lastPurchaseDate) existing.lastPurchaseDate = dt;
    } else {
      productMap.set(key, {
        key,
        itemId,
        label,
        category: classifyPrintCategory(label),
        source: 'invoice_line',
        orderCount: 1,
        totalQuantity: round2(qty),
        totalRevenue: amt,
        lastPurchaseDate: dt,
      });
    }
  }

  for (const j of jobRes.rows) {
    if (j.status === 'cancelled' || j.reprint_of_job_id) continue;
    const dt = isoDateOnly(j.job_date);
    if (!dt) continue;
    const cat = classifyPrintCategory(j.title, j.job_type);
    reorderPurchases.push({
      itemId: null,
      label: j.title,
      category: cat,
      source: 'printing_job',
      date: dt,
      amount: toMoneyNumber(parseDecimal4(j.manual_selling_price || 0), 'HALF_UP'),
    });
  }

  const topProducts = Array.from(productMap.values())
    .sort((a, b) => b.totalRevenue - a.totalRevenue || b.orderCount - a.orderCount)
    .slice(0, 8);

  const isInactive = daysSinceLastTransaction !== null ? daysSinceLastTransaction >= inactiveDays : false;

  // ─── Aggregate Financial Metrics ────────────────────────────────────
  let overdueInvoicesCount = 0;
  let overdueBalance4 = 0n;
  for (const r of allInvRes.rows) {
    if (r.is_sales_receipt) continue;
    const bal4 = parseDecimal4(r.balance_due || 0);
    const due = isoDateOnly(r.due_date);
    if (bal4 > 0n && r.status !== 'paid' && due && due < asOfDate) {
      overdueInvoicesCount++;
      overdueBalance4 += bal4;
    }
  }

  let totalPaid4 = 0n;
  for (const p of payRes.rows) totalPaid4 += parseDecimal4(p.amount || 0);

  let delaySum = 0;
  let delayCount = 0;
  let latePaymentsCount = 0;
  let onTimePaymentsCount = 0;
  for (const a of allocDelayRes.rows) {
    const pDate = isoDateOnly(a.payment_date);
    const dDate = isoDateOnly(a.due_date);
    if (!pDate || !dDate) continue;
    const delay = daysBetween(dDate, pDate); // > 0 means paid late
    delaySum += delay;
    delayCount++;
    if (delay > 0) latePaymentsCount++;
    else onTimePaymentsCount++;
  }
  const averagePaymentDelayDays = delayCount > 0 ? round2(delaySum / delayCount) : null;

  let paymentReliability: PaymentReliability = 'insufficient_data';
  if (delayCount > 0 || overdueInvoicesCount > 0) {
    const lateRatio = delayCount > 0 ? latePaymentsCount / delayCount : 0;
    const avgDelay = averagePaymentDelayDays ?? 0;
    if (overdueInvoicesCount === 0 && lateRatio === 0 && avgDelay <= 0) paymentReliability = 'excellent';
    else if (overdueInvoicesCount === 0 && lateRatio <= 0.25 && avgDelay <= 7) paymentReliability = 'good';
    else if (overdueInvoicesCount <= 1 && lateRatio <= 0.5 && avgDelay <= 21) paymentReliability = 'fair';
    else paymentReliability = 'poor';
  }

  let totalAdv4 = 0n;
  let unappliedAdv4 = 0n;
  for (const a of advRes.rows) {
    const amt4 = parseDecimal4(a.amount || 0);
    const alloc4 = parseDecimal4(a.allocated_amount || 0);
    const ref4 = parseDecimal4(a.refunded_amount || 0);
    totalAdv4 += amt4;
    const rem4 = amt4 - alloc4 - ref4;
    if (rem4 > 0n) unappliedAdv4 += rem4;
  }

  const creditLimit4 = parseDecimal4(cust.credit_limit || 0);
  const creditUtilizationPct =
    creditLimit4 > 0n ? round2((Number(exposure.exposure4) / Number(creditLimit4)) * 100) : null;

  // ─── Aggregate Operational Metrics ──────────────────────────────────
  let completedJobs = 0;
  let activeJobs = 0;
  let cancelledJobs = 0;
  let reprintJobsCount = 0;
  const freqJobsMap = new Map<string, { title: string; jobType: string; count: number; lastJobDate: string }>();
  const reqNotes: string[] = [];
  if (cust.notes && String(cust.notes).trim()) reqNotes.push(String(cust.notes).trim());

  for (const j of jobRes.rows) {
    if (j.reprint_of_job_id) reprintJobsCount++;
    if (j.status === 'completed' || j.status === 'delivered') completedJobs++;
    else if (j.status === 'cancelled') cancelledJobs++;
    else activeJobs++;
    if (j.notes && String(j.notes).trim() && reqNotes.length < 5) {
      reqNotes.push(`${j.job_number}: ${String(j.notes).trim().slice(0, 120)}`);
    }
    const k = `${j.job_type}:${String(j.title).toLowerCase().trim()}`;
    const jd = isoDateOnly(j.job_date) || asOfDate;
    const ex = freqJobsMap.get(k);
    if (ex) {
      ex.count++;
      if (jd > ex.lastJobDate) ex.lastJobDate = jd;
    } else {
      freqJobsMap.set(k, { title: j.title, jobType: j.job_type, count: 1, lastJobDate: jd });
    }
  }
  const frequentPrintProducts = Array.from(freqJobsMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  let deliveredCount = 0;
  let partialDeliveriesCount = 0;
  let cancelledDeliveriesCount = 0;
  let delLeadSum = 0;
  let delLeadCnt = 0;
  for (const d of delRes.rows) {
    if (d.status === 'delivered') deliveredCount++;
    else if (d.status === 'partial') partialDeliveriesCount++;
    else if (d.status === 'cancelled') cancelledDeliveriesCount++;
    const dd = isoDateOnly(d.dispatch_date);
    const da = isoDateOnly(d.delivered_at);
    if (dd && da) {
      delLeadSum += Math.max(0, daysBetween(dd, da));
      delLeadCnt++;
    }
  }

  let openDisputesCount = 0;
  let lateDeliveriesCount = 0;
  const disputesByType: Record<string, number> = {};
  for (const disp of dispRes.rows) {
    const t = String(disp.dispute_type || 'other');
    disputesByType[t] = (disputesByType[t] || 0) + 1;
    if (disp.status === 'open' || disp.status === 'investigating') openDisputesCount++;
    if (t === 'late_delivery') lateDeliveriesCount++;
  }

  // ─── Aggregate Engagement Metrics (Single Source) ───────────────────
  let totalOutboundMessages = 0;
  const outboundByChannel: Record<string, number> = {};
  const deliveryOutcomes = { queued: 0, sent: 0, delivered: 0, read: 0, failed: 0 };
  let inboundRepliesCount = 0;
  let unresolvedInboundCount = 0;
  let marketingMessagesSent = 0;
  let latestCommAt: string | null = null;
  for (const m of commRes.rows) {
    if (!latestCommAt && m.created_at) latestCommAt = String(m.created_at);
    if (m.direction === 'inbound') {
      inboundRepliesCount++;
      const aiMeta = m.ai_metadata_json || {};
      if (!aiMeta.resolvedAt) unresolvedInboundCount++;
    } else {
      totalOutboundMessages++;
      const ch = String(m.channel || 'other');
      outboundByChannel[ch] = (outboundByChannel[ch] || 0) + 1;
      if (m.category === 'marketing') marketingMessagesSent++;
      const st = String(m.status || 'queued');
      if (st === 'read') deliveryOutcomes.read++;
      else if (st === 'delivered') deliveryOutcomes.delivered++;
      else if (st === 'sent') deliveryOutcomes.sent++;
      else if (st === 'failed') deliveryOutcomes.failed++;
      else if (st === 'queued' || st === 'sending') deliveryOutcomes.queued++;
    }
  }

  // Resolve latest consent status per (channel, consent_type)
  const latestConsentByKey = new Map<string, string>();
  for (const c of consentRes.rows) {
    const k = `${c.channel}:${c.consent_type}`;
    if (!latestConsentByKey.has(k)) latestConsentByKey.set(k, c.status);
  }
  const marketingConsentActive = Array.from(latestConsentByKey.entries()).some(
    ([k, st]) => (k.endsWith(':marketing') || k.endsWith(':both')) && st === 'granted'
  );
  const transactionalConsentWithdrawn = Array.from(latestConsentByKey.entries()).some(
    ([k, st]) => (k.endsWith(':transactional') || k.endsWith(':both')) && st === 'withdrawn'
  );

  let openRemindersCount = 0;
  let overdueRemindersCount = 0;
  let completedRemindersCount = 0;
  for (const rem of remRes.rows) {
    if (rem.status === 'completed') completedRemindersCount++;
    else if (rem.status === 'pending' || rem.status === 'in_progress' || rem.status === 'snoozed') {
      openRemindersCount++;
      const dd = isoDateOnly(rem.due_date);
      if (dd && dd < asOfDate) overdueRemindersCount++;
    }
  }
  const openComplaintsCount = ixRes.rows.filter(
    (ix: any) => ix.interaction_type === 'complaint' && ix.status === 'open'
  ).length;

  // ─── Customer Profitability (Authoritative & Transparent) ───────────
  const netRevenue4 = invoicedSubtotal4 - creditSubtotal4;
  const recognisedRevenue = toMoneyNumber(invoicedSubtotal4, 'HALF_UP');
  const creditNoteAdjustments = toMoneyNumber(creditSubtotal4, 'HALF_UP');
  const netRevenue = toMoneyNumber(netRevenue4, 'HALF_UP');

  let profitability: CustomerProfitability;
  if (!includeCosts) {
    profitability = {
      costAccessGranted: false,
      costStatus: 'restricted',
      basisLabel: 'Internal cost & profit margin breakdown requires estimates:read_costs permission',
      recognisedRevenue,
      creditNoteAdjustments,
      netRevenue,
      revenueWithCostData: 0,
      revenueMissingCostData: recognisedRevenue,
      costCoveragePct: 0,
      directMaterialCost: null,
      productionLabourCost: null,
      productionMachineCost: null,
      reprintCost: null,
      wasteMemoCost: null,
      estimatedLegacyPrintCost: null,
      totalAttributedCost: null,
      grossProfit: null,
      grossMarginPct: null,
      outstandingReceivables: toMoneyNumber(aging.total4, 'HALF_UP'),
      paymentExposure: toMoneyNumber(exposure.exposure4, 'HALF_UP'),
      monthlyTrend: [],
      calculationSources: ['invoices.subtotal', 'credit_memos.subtotal'],
      limitations: [
        'Cost of goods sold, production costs, and gross margin are withheld for your role (missing estimates:read_costs).',
      ],
    };
  } else {
    // Attribute actual production job costs for this period
    const periodJobs = jobRes.rows.filter((j: any) => {
      if (j.status === 'cancelled') return false;
      const jd = isoDateOnly(j.job_date);
      if (dateFrom && jd && jd < dateFrom) return false;
      if (dateTo && jd && jd > dateTo) return false;
      return true;
    });

    let jobActualMaterial4 = 0n;
    let jobActualLabour4 = 0n;
    let jobActualMachine4 = 0n;
    let jobActualWaste4 = 0n;
    let jobReprintCost4 = 0n;
    let jobLegacyEst4 = 0n;
    const actualJobLinkedInvoiceIds = new Set<number>();
    const estJobLinkedInvoiceIds = new Set<number>();

    for (const j of periodJobs) {
      const mat4 = parseDecimal4(j.actual_material_cost || 0);
      const lab4 = parseDecimal4(j.actual_labour_cost || 0);
      const mac4 = parseDecimal4(j.actual_machine_cost || 0);
      const wst4 = parseDecimal4(j.actual_waste_cost || 0);
      const actualSum4 = mat4 + lab4 + mac4;
      const legacySum4 =
        parseDecimal4(j.paper_cost || 0) +
        parseDecimal4(j.toner_cost || 0) +
        parseDecimal4(j.extra_cost || 0);

      if (j.invoice_id && !j.reprint_of_job_id) {
        if (actualSum4 > 0n) actualJobLinkedInvoiceIds.add(Number(j.invoice_id));
        else if (legacySum4 > 0n) estJobLinkedInvoiceIds.add(Number(j.invoice_id));
      }
      if (j.reprint_of_job_id) {
        jobReprintCost4 += actualSum4 > 0n ? actualSum4 : legacySum4;
      } else if (actualSum4 > 0n) {
        jobActualMaterial4 += mat4;
        jobActualLabour4 += lab4;
        jobActualMachine4 += mac4;
        jobActualWaste4 += wst4;
      } else if (legacySum4 > 0n) {
        jobLegacyEst4 += legacySum4;
      }
    }

    // Invoice COGS coverage (per invoice)
    let revWithCost4 = 0n;
    let revMissingCost4 = 0n;
    let invoiceOnlyCogs4 = 0n;
    let usedInvoiceCogs = false;
    const monthlyMap = new Map<
      string,
      { rev4: bigint; cost4: bigint; revWithCost4: bigint; revMissing4: bigint; estCost4: bigint }
    >();

    for (const inv of invRes.rows) {
      const invId = Number(inv.id);
      const sub4 = parseDecimal4(inv.subtotal || 0);
      const cost4 = parseDecimal4(inv.total_cost || 0);
      const dt = isoDateOnly(inv.invoice_date) || asOfDate;
      const ym = dt.slice(0, 7);
      let m = monthlyMap.get(ym);
      if (!m) {
        m = { rev4: 0n, cost4: 0n, revWithCost4: 0n, revMissing4: 0n, estCost4: 0n };
        monthlyMap.set(ym, m);
      }
      m.rev4 += sub4;

      const linkedJobHasActual = actualJobLinkedInvoiceIds.has(invId);
      const linkedJobHasEstimate = estJobLinkedInvoiceIds.has(invId);
      if (cost4 > 0n) {
        revWithCost4 += sub4;
        m.revWithCost4 += sub4;
        if (!linkedJobHasActual) {
          invoiceOnlyCogs4 += cost4;
          usedInvoiceCogs = true;
          m.cost4 += cost4;
        }
      } else if (linkedJobHasActual || linkedJobHasEstimate) {
        revWithCost4 += sub4;
        m.revWithCost4 += sub4;
      } else {
        revMissingCost4 += sub4;
        m.revMissing4 += sub4;
      }
    }

    // Add job actuals/estimates to monthly trend
    for (const j of periodJobs) {
      const jd = isoDateOnly(j.job_date) || asOfDate;
      const ym = jd.slice(0, 7);
      let m = monthlyMap.get(ym);
      if (!m) {
        m = { rev4: 0n, cost4: 0n, revWithCost4: 0n, revMissing4: 0n, estCost4: 0n };
        monthlyMap.set(ym, m);
      }
      const actualSum4 =
        parseDecimal4(j.actual_material_cost || 0) +
        parseDecimal4(j.actual_labour_cost || 0) +
        parseDecimal4(j.actual_machine_cost || 0);
      const legacySum4 =
        parseDecimal4(j.paper_cost || 0) +
        parseDecimal4(j.toner_cost || 0) +
        parseDecimal4(j.extra_cost || 0);
      if (actualSum4 > 0n) m.cost4 += actualSum4;
      else if (legacySum4 > 0n) m.estCost4 += legacySum4;
    }

    const totalActualJobs4 = jobActualMaterial4 + jobActualLabour4 + jobActualMachine4 + jobReprintCost4;
    const totalAttributed4 = invoiceOnlyCogs4 + totalActualJobs4 + jobLegacyEst4;
    const coveragePct =
      invoicedSubtotal4 > 0n
        ? round2((Number(revWithCost4) / Number(invoicedSubtotal4)) * 100)
        : periodJobs.length > 0 && totalAttributed4 > 0n
        ? 100
        : 0;

    let costStatus: CostStatus;
    let basisLabel: string;
    const limitations: string[] = [];
    const sources: string[] = ['invoices.subtotal', 'credit_memos.subtotal'];
    if (usedInvoiceCogs) sources.push('invoices.total_cost (FIFO/authoritative COGS)');
    if (totalActualJobs4 > 0n) sources.push('printing_jobs.actual_material_cost / labour / machine / reprints');
    if (jobLegacyEst4 > 0n) sources.push('printing_jobs.paper_cost + toner_cost + extra_cost (estimated)');

    if (totalAttributed4 === 0n) {
      costStatus = 'unavailable';
      basisLabel = 'Cost data unavailable — no invoice COGS or production costs recorded';
      limitations.push(
        'No direct COGS or production costs are recorded for this customer in the selected period. Gross profit is intentionally withheld rather than treating revenue as 100% profit.'
      );
    } else if (revMissingCost4 > 0n) {
      costStatus = 'incomplete';
      basisLabel = `Incomplete cost data — ${coveragePct.toFixed(1)}% of invoiced revenue has recorded cost`;
      limitations.push(
        `${formatDecimal2(revMissingCost4)} of invoiced revenue lacks recorded COGS/production cost. Gross profit reflects only attributed costs (${coveragePct.toFixed(1)}% coverage) and is overstated relative to full cost.`
      );
    } else if (jobLegacyEst4 > 0n && totalActualJobs4 === 0n && !usedInvoiceCogs) {
      costStatus = 'estimated';
      basisLabel = 'Estimated profit — derived from printing job paper/toner/extra estimates';
      limitations.push('Uses estimated printing job costs rather than settled actual labour/machine/FIFO postings.');
    } else if (jobLegacyEst4 > 0n) {
      costStatus = 'estimated';
      basisLabel = 'Partially estimated — mixes actual COGS/production postings with estimated job costs';
      limitations.push('At least one printing job relies on paper/toner/extra cost estimates rather than actuals.');
    } else {
      costStatus = 'actual';
      basisLabel = 'Actual gross profit from authoritative invoice COGS and settled printing job costs';
    }

    if (periodJobs.length === 0 && invRes.rows.length > 0 && usedInvoiceCogs) {
      limitations.push('Indirect overhead (rent, admin payroll, delivery fuel) is not allocated to individual customers.');
    } else if (totalAttributed4 > 0n) {
      limitations.push('Indirect overhead (rent, admin payroll, utilities) is not allocated at customer level.');
    }

    // Only publish gross profit when cost data exists; compute cleanly against covered revenue when incomplete!
    const grossProfit4 =
      costStatus === 'unavailable'
        ? null
        : costStatus === 'incomplete'
        ? revWithCost4 - creditSubtotal4 - totalAttributed4
        : netRevenue4 - totalAttributed4;
    const marginBase4 = costStatus === 'incomplete' ? revWithCost4 - creditSubtotal4 : netRevenue4;
    const grossMarginPct =
      grossProfit4 !== null && marginBase4 > 0n
        ? round2((Number(grossProfit4) / Number(marginBase4)) * 100)
        : null;

    const monthlyTrend: ProfitabilityTrendPoint[] = Array.from(monthlyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, m]) => {
        const rev = toMoneyNumber(m.rev4, 'HALF_UP');
        const c4 = m.cost4 + m.estCost4;
        const st: CostStatus =
          c4 === 0n
            ? 'unavailable'
            : m.revMissing4 > 0n
            ? 'incomplete'
            : m.estCost4 > 0n
            ? 'estimated'
            : 'actual';
        const gp =
          st === 'unavailable'
            ? null
            : toMoneyNumber((st === 'incomplete' ? m.revWithCost4 : m.rev4) - c4, 'HALF_UP');
        const mBase = st === 'incomplete' ? m.revWithCost4 : m.rev4;
        return {
          month,
          revenue: rev,
          cost: c4 > 0n ? toMoneyNumber(c4, 'HALF_UP') : null,
          grossProfit: gp,
          grossMarginPct: gp !== null && mBase > 0n ? round2((gp / toMoneyNumber(mBase, 'HALF_UP')) * 100) : null,
          costStatus: st,
        };
      });

    profitability = {
      costAccessGranted: true,
      costStatus,
      basisLabel,
      recognisedRevenue,
      creditNoteAdjustments,
      netRevenue,
      revenueWithCostData: toMoneyNumber(revWithCost4, 'HALF_UP'),
      revenueMissingCostData: toMoneyNumber(revMissingCost4, 'HALF_UP'),
      costCoveragePct: coveragePct,
      directMaterialCost: totalAttributed4 > 0n ? toMoneyNumber(invoiceOnlyCogs4 + jobActualMaterial4, 'HALF_UP') : null,
      productionLabourCost: jobActualLabour4 > 0n ? toMoneyNumber(jobActualLabour4, 'HALF_UP') : null,
      productionMachineCost: jobActualMachine4 > 0n ? toMoneyNumber(jobActualMachine4, 'HALF_UP') : null,
      reprintCost: jobReprintCost4 > 0n ? toMoneyNumber(jobReprintCost4, 'HALF_UP') : null,
      wasteMemoCost: jobActualWaste4 > 0n ? toMoneyNumber(jobActualWaste4, 'HALF_UP') : null,
      estimatedLegacyPrintCost: jobLegacyEst4 > 0n ? toMoneyNumber(jobLegacyEst4, 'HALF_UP') : null,
      totalAttributedCost: totalAttributed4 > 0n ? toMoneyNumber(totalAttributed4, 'HALF_UP') : null,
      grossProfit: grossProfit4 !== null ? toMoneyNumber(grossProfit4, 'HALF_UP') : null,
      grossMarginPct,
      outstandingReceivables: toMoneyNumber(aging.total4, 'HALF_UP'),
      paymentExposure: toMoneyNumber(exposure.exposure4, 'HALF_UP'),
      monthlyTrend,
      calculationSources: sources,
      limitations,
    };
  }

  // ─── Explainable Deterministic Health Score ─────────────────────────
  const factors: HealthFactor[] = [];

  // Factor 1: Recency of purchases (20)
  if (daysSinceLastTransaction === null) {
    factors.push({
      key: 'recency',
      label: 'Purchase Recency',
      weight: 20,
      available: false,
      score: null,
      impact: 'unavailable',
      evidence: 'No posted invoices on record',
      reason: 'Excluded from scoring until at least one invoice is posted.',
    });
  } else {
    const score =
      daysSinceLastTransaction <= 30
        ? 100
        : daysSinceLastTransaction <= 60
        ? 85
        : daysSinceLastTransaction <= inactiveDays
        ? 60
        : daysSinceLastTransaction <= inactiveDays * 2
        ? 30
        : 10;
    factors.push({
      key: 'recency',
      label: 'Purchase Recency',
      weight: 20,
      available: true,
      score,
      impact: score >= 75 ? 'positive' : score >= 50 ? 'neutral' : 'negative',
      evidence: `Last posted invoice: ${lastTransactionDate} (${daysSinceLastTransaction}d ago)`,
      reason:
        daysSinceLastTransaction <= 60
          ? 'Active recent buyer.'
          : daysSinceLastTransaction >= inactiveDays
          ? `Exceeds ${inactiveDays}-day inactivity threshold.`
          : 'Moderately recent purchase activity.',
    });
  }

  // Factor 2: Frequency & Sales Trend (15)
  if (allInvRes.rows.length < 2 && revPrior90_4 === 0n) {
    factors.push({
      key: 'trend',
      label: 'Frequency & Sales Trend',
      weight: 15,
      available: false,
      score: null,
      impact: 'unavailable',
      evidence: `${allInvRes.rows.length} invoice(s), no prior 90d baseline`,
      reason: 'Requires ≥ 2 invoices or prior 90-day baseline to measure trend.',
    });
  } else {
    let score = 70;
    if (salesTrendPct !== null) {
      if (salesTrendPct >= 15) score = 95;
      else if (salesTrendPct >= -10) score = 80;
      else if (salesTrendPct >= -35) score = 50;
      else score = 20;
    } else if (allInvRes.rows.length >= 3) {
      score = 85;
    }
    factors.push({
      key: 'trend',
      label: 'Frequency & Sales Trend',
      weight: 15,
      available: true,
      score,
      impact: score >= 75 ? 'positive' : score >= 50 ? 'neutral' : 'negative',
      evidence:
        salesTrendPct !== null
          ? `Last 90d: ${revenueLast90d.toFixed(2)} vs prior 90d: ${revenuePrior90d.toFixed(2)} (${salesTrendPct > 0 ? '+' : ''}${salesTrendPct}%)`
          : `${allInvRes.rows.length} posted invoices (avg interval ${avgPurchaseIntervalDays ?? 'n/a'}d)`,
      reason:
        salesTrendPct !== null && salesTrendPct < -25
          ? 'Material drop in recent 90-day revenue.'
          : salesTrendPct !== null && salesTrendPct >= 15
          ? 'Growing sales momentum.'
          : 'Stable repeat buying pattern.',
    });
  }

  // Factor 3: Quotation Conversion (10)
  if (decidedQuotesCount === 0) {
    factors.push({
      key: 'quote_conversion',
      label: 'Quotation Conversion',
      weight: 10,
      available: false,
      score: null,
      impact: 'unavailable',
      evidence: `${qRes.rows.length} quote(s), 0 decided`,
      reason: 'Excluded until at least one quotation is accepted or declined/expired.',
    });
  } else {
    const rate = quoteConversionRatePct ?? 0;
    const score = rate >= 60 ? 95 : rate >= 40 ? 75 : rate >= 20 ? 45 : 20;
    factors.push({
      key: 'quote_conversion',
      label: 'Quotation Conversion',
      weight: 10,
      available: true,
      score,
      impact: score >= 70 ? 'positive' : score >= 45 ? 'neutral' : 'negative',
      evidence: `${acceptedQuotesCount}/${decidedQuotesCount} decided quotes accepted (${rate}%)`,
      reason: rate >= 60 ? 'Strong quote acceptance rate.' : rate < 35 ? 'Low quote conversion warrants review.' : 'Average quote conversion.',
    });
  }

  // Factor 4: Payment Reliability (20)
  if (delayCount === 0) {
    factors.push({
      key: 'payment_reliability',
      label: 'Payment Reliability',
      weight: 20,
      available: false,
      score: null,
      impact: 'unavailable',
      evidence: 'No allocated credit-invoice payments on record',
      reason: 'Excluded until payments are allocated against due dates.',
    });
  } else {
    const avgDelay = averagePaymentDelayDays ?? 0;
    const score =
      avgDelay <= 0 && latePaymentsCount === 0
        ? 100
        : avgDelay <= 7
        ? 80
        : avgDelay <= 21
        ? 55
        : avgDelay <= 45
        ? 30
        : 10;
    factors.push({
      key: 'payment_reliability',
      label: 'Payment Reliability',
      weight: 20,
      available: true,
      score,
      impact: score >= 75 ? 'positive' : score >= 50 ? 'neutral' : 'negative',
      evidence: `Avg delay ${avgDelay}d across ${delayCount} allocation(s) (${latePaymentsCount} late, ${onTimePaymentsCount} on time)`,
      reason: avgDelay <= 0 ? 'Consistently pays on or before due date.' : avgDelay > 14 ? 'Recurring late payment pattern.' : 'Minor payment delays observed.',
    });
  }

  // Factor 5: Overdue Exposure (15)
  const hasCreditInvoices = allInvRes.rows.some((r: any) => !r.is_sales_receipt);
  if (!hasCreditInvoices) {
    factors.push({
      key: 'overdue_exposure',
      label: 'Overdue Exposure',
      weight: 15,
      available: false,
      score: null,
      impact: 'unavailable',
      evidence: 'No credit invoices on record',
      reason: 'Excluded when customer has no credit-term invoices.',
    });
  } else {
    const overdueNum = toMoneyNumber(overdueBalance4, 'HALF_UP');
    const score =
      overdueInvoicesCount === 0
        ? 100
        : overdueInvoicesCount === 1 && aging.buckets.d90plus4 === 0n && aging.buckets.d61_90_4 === 0n
        ? 55
        : aging.buckets.d90plus4 > 0n
        ? 10
        : 30;
    factors.push({
      key: 'overdue_exposure',
      label: 'Overdue Exposure',
      weight: 15,
      available: true,
      score,
      impact: score >= 80 ? 'positive' : score >= 50 ? 'neutral' : 'negative',
      evidence: `${overdueInvoicesCount} overdue invoice(s), balance ${overdueNum.toFixed(2)}`,
      reason: overdueInvoicesCount === 0 ? 'No overdue receivables.' : 'Active overdue balance impacts financial health.',
    });
  }

  // Factor 6: Engagement & Conversations (10)
  const totalTouchpoints = totalOutboundMessages + inboundRepliesCount + ixRes.rows.length;
  if (totalTouchpoints === 0) {
    factors.push({
      key: 'engagement',
      label: 'Engagement & Service',
      weight: 10,
      available: false,
      score: null,
      impact: 'unavailable',
      evidence: 'No logged messages or CRM interactions',
      reason: 'Excluded until customer communications are logged.',
    });
  } else {
    let score = 75;
    if (inboundRepliesCount > 0) score += 15;
    if (openComplaintsCount > 0) score -= Math.min(45, openComplaintsCount * 25);
    if (unresolvedInboundCount > 0) score -= Math.min(20, unresolvedInboundCount * 10);
    if (overdueRemindersCount > 0) score -= Math.min(20, overdueRemindersCount * 10);
    score = Math.max(0, Math.min(100, score));
    factors.push({
      key: 'engagement',
      label: 'Engagement & Service',
      weight: 10,
      available: true,
      score,
      impact: score >= 75 ? 'positive' : score >= 50 ? 'neutral' : 'negative',
      evidence: `${totalOutboundMessages} outbound, ${inboundRepliesCount} inbound (${unresolvedInboundCount} unresolved), ${openComplaintsCount} open complaint(s)`,
      reason:
        openComplaintsCount > 0
          ? 'Open complaint(s) lower engagement score.'
          : unresolvedInboundCount > 0
          ? 'Unresolved customer reply(ies) awaiting response.'
          : 'Healthy communication cadence.',
    });
  }

  // Factor 7: Operational & Delivery Experience (10)
  if (delRes.rows.length === 0 && jobRes.rows.length === 0) {
    factors.push({
      key: 'operational',
      label: 'Delivery & Production',
      weight: 10,
      available: false,
      score: null,
      impact: 'unavailable',
      evidence: 'No delivery notes or production jobs linked',
      reason: 'Excluded until deliveries or print jobs are recorded.',
    });
  } else {
    let score = 95;
    if (openDisputesCount > 0) score -= Math.min(45, openDisputesCount * 25);
    if (lateDeliveriesCount > 0) score -= Math.min(25, lateDeliveriesCount * 12);
    if (reprintJobsCount > 0) score -= Math.min(25, reprintJobsCount * 12);
    score = Math.max(0, Math.min(100, score));
    factors.push({
      key: 'operational',
      label: 'Delivery & Production',
      weight: 10,
      available: true,
      score,
      impact: score >= 75 ? 'positive' : score >= 50 ? 'neutral' : 'negative',
      evidence: `${deliveredCount}/${delRes.rows.length} delivered, ${openDisputesCount} open dispute(s), ${reprintJobsCount} reprint job(s)`,
      reason:
        openDisputesCount > 0 || reprintJobsCount > 0
          ? 'Recorded disputes or reprints indicate service friction.'
          : 'Clean fulfillment and production record.',
    });
  }

  const totalWeight = factors.reduce((s, f) => s + f.weight, 0);
  const availableFactors = factors.filter(f => f.available && f.score !== null);
  const scorableWeight = availableFactors.reduce((s, f) => s + f.weight, 0);
  const dataCompletenessPct = totalWeight > 0 ? round2((scorableWeight / totalWeight) * 100) : 0;

  let healthScore: number | null = null;
  let healthBand: HealthBand = 'insufficient_data';
  if (scorableWeight > 0) {
    const weighted = availableFactors.reduce((s, f) => s + (f.score ?? 0) * f.weight, 0);
    healthScore = Math.round(weighted / scorableWeight);
    healthBand =
      healthScore >= 75
        ? 'healthy'
        : healthScore >= 55
        ? 'watch'
        : healthScore >= 35
        ? 'at_risk'
        : 'critical';
  }

  const healthConfidence: ConfidenceLevel =
    dataCompletenessPct >= 75 ? 'high' : dataCompletenessPct >= 45 ? 'medium' : 'low';

  const health: CustomerHealth = {
    score: healthScore,
    band: healthBand,
    dataCompletenessPct,
    confidence: healthConfidence,
    scorableWeight,
    totalWeight,
    factors,
    positiveContributors: availableFactors.filter(f => f.impact === 'positive').map(f => `${f.label}: ${f.reason}`),
    negativeContributors: availableFactors.filter(f => f.impact === 'negative').map(f => `${f.label}: ${f.reason}`),
    unavailableFactors: factors.filter(f => !f.available).map(f => f.label),
    calculatedAt,
  };

  // ─── Reorder Radar ──────────────────────────────────────────────────
  const reorders = computeReorderPredictions(customerId, customerName, asOfDate, reorderPurchases);

  // ─── Opportunity Radar (Strictly Evidence-Backed) ───────────────────
  const opportunities: CustomerOpportunity[] = [];

  for (const q of qRes.rows) {
    if (q.status === 'draft' || q.status === 'sent') {
      const val = toMoneyNumber(parseDecimal4(q.total || 0), 'HALF_UP');
      const vu = isoDateOnly(q.valid_until);
      const expiringSoon = Boolean(vu && vu >= asOfDate && vu <= expiringCutoff);
      opportunities.push({
        id: `opp:quote:${q.id}`,
        type: 'pending_quote',
        customerId,
        customerName,
        title: `Pending quote ${q.quote_number}: ${q.title}`,
        estimatedValue: val > 0 ? val : null,
        estimatedValueBasis: val > 0 ? `Authoritative quote total (${q.quote_number})` : null,
        evidence: `Quote ${q.quote_number} status is "${q.status}"${vu ? `, valid until ${vu}` : ''}.`,
        reasoning: expiringSoon
          ? 'Quotation expires within 7 days and needs timely follow-up.'
          : 'Open quotation awaiting customer decision.',
        priority: expiringSoon ? 'high' : 'medium',
        suggestedAction: 'Follow up with the customer contact to confirm questions or approval timeline.',
        sourceRecords: [{ type: 'quote', id: Number(q.id), reference: q.quote_number }],
      });
    }
  }

  if (qRes.rows.length >= 3 && quoteConversionRatePct !== null && quoteConversionRatePct < 35 && totalQuotesValue4 > 0n) {
    opportunities.push({
      id: `opp:low-conv:${customerId}`,
      type: 'low_quote_conversion',
      customerId,
      customerName,
      title: `Improve low quotation conversion (${quoteConversionRatePct}%)`,
      estimatedValue: toMoneyNumber(openQuotesValue4 > 0n ? openQuotesValue4 : totalQuotesValue4 / BigInt(qRes.rows.length), 'HALF_UP'),
      estimatedValueBasis: openQuotesValue4 > 0n ? 'Sum of currently open quotations' : 'Average historical quote value',
      evidence: `${acceptedQuotesCount} accepted out of ${decidedQuotesCount} decided quotations (total quoted ${formatDecimal2(totalQuotesValue4)}).`,
      reasoning: 'High quoting effort relative to won orders may indicate pricing, turnaround, or follow-up friction.',
      priority: 'high',
      suggestedAction: 'Review declined quote feedback and test adjusted packaging or volume pricing.',
      sourceRecords: qRes.rows.slice(0, 3).map((q: any) => ({ type: 'quote', id: Number(q.id), reference: q.quote_number })),
    });
  }

  if (salesTrendPct !== null && salesTrendPct <= -35 && revPrior90_4 > 0n) {
    opportunities.push({
      id: `opp:declining:${customerId}`,
      type: 'declining_activity',
      customerId,
      customerName,
      title: `Re-engage declining account (${salesTrendPct}% vs prior 90d)`,
      estimatedValue: round2(revenuePrior90d - revenueLast90d),
      estimatedValueBasis: '90-day revenue gap vs prior 90-day period',
      evidence: `Last 90d revenue ${revenueLast90d.toFixed(2)} compared to prior 90d revenue ${revenuePrior90d.toFixed(2)}.`,
      reasoning: 'Significant revenue contraction warrants a proactive relationship check.',
      priority: 'high',
      suggestedAction: 'Schedule an account review call to check upcoming requirements or competitor switching.',
      sourceRecords: [{ type: 'customer', id: customerId, reference: cust.customer_code || `CUST-${customerId}` }],
    });
  } else if (salesTrendPct !== null && salesTrendPct >= 25 && revLast90_4 > 0n) {
    opportunities.push({
      id: `opp:growing:${customerId}`,
      type: 'growing_account',
      customerId,
      customerName,
      title: `Expand growing account (+${salesTrendPct}% vs prior 90d)`,
      estimatedValue: null,
      estimatedValueBasis: null,
      evidence: `Last 90d revenue ${revenueLast90d.toFixed(2)} up from ${revenuePrior90d.toFixed(2)} in prior 90d.`,
      reasoning: 'Strong demand growth signals readiness for volume terms or recurring supply agreements.',
      priority: 'medium',
      suggestedAction: 'Discuss multi-term supply agreement or bundled pricing to lock in repeat volume.',
      sourceRecords: [{ type: 'customer', id: customerId, reference: cust.customer_code || `CUST-${customerId}` }],
    });
  }

  // Reorder-backed opportunities
  for (const r of reorders) {
    if (r.windowStatus === 'overdue_cycle' || r.windowStatus === 'due_soon') {
      opportunities.push({
        id: `opp:reorder:${r.id}`,
        type: 'reorder_window',
        customerId,
        customerName,
        title: `Repeat order signal: ${r.productLabel}`,
        estimatedValue: r.averageOrderValue,
        estimatedValueBasis: r.averageOrderValue !== null ? 'Historical average order value for this item' : null,
        evidence: r.evidence,
        reasoning: `Purchase cycle indicates potential repeat demand (${r.windowStatus.replace('_', ' ')}).`,
        priority: r.windowStatus === 'overdue_cycle' ? 'high' : 'medium',
        suggestedAction: r.recommendedAction,
        sourceRecords: [{ type: r.source, reference: r.productLabel }],
      });
    }
  }

  // Cross-sell gap (only categories this company actually sells!)
  const boughtCats = new Set<PrintProductCategory>(topProducts.map(p => p.category));
  for (const j of jobRes.rows) {
    if (j.status !== 'cancelled') boughtCats.add(classifyPrintCategory(j.title, j.job_type));
  }
  for (const cat of boughtCats) {
    const related = RELATED_CATEGORY_MAP[cat] || [];
    for (const rel of related) {
      if (!boughtCats.has(rel) && companyCats.has(rel)) {
        opportunities.push({
          id: `opp:cross-sell:${customerId}:${cat}:${rel}`,
          type: 'cross_sell_gap',
          customerId,
          customerName,
          title: `Cross-sell ${CATEGORY_LABEL[rel]}`,
          estimatedValue: null,
          estimatedValueBasis: null,
          evidence: `Customer purchases ${CATEGORY_LABEL[cat]}, while company also supplies ${CATEGORY_LABEL[rel]} with no recorded orders from this customer.`,
          reasoning: 'Natural product-line adjacency based on actual company catalog/sales history.',
          priority: 'low',
          suggestedAction: `Share ${CATEGORY_LABEL[rel]} catalog or bundle quote on next customer touchpoint.`,
          sourceRecords: [{ type: 'category_gap', reference: `${cat}->${rel}` }],
        });
        break;
      }
    }
  }

  // Recently completed jobs with no follow-up quote/order after job date
  const thirtyDaysAgo = addDaysIso(asOfDate, -30);
  const recentCompleted = jobRes.rows.filter((j: any) => {
    const jd = isoDateOnly(j.job_date);
    return (j.status === 'completed' || j.status === 'delivered') && jd && jd >= thirtyDaysAgo && !j.reprint_of_job_id;
  });
  for (const j of recentCompleted.slice(-2)) {
    const jd = isoDateOnly(j.job_date)!;
    const hasLaterQuote = qRes.rows.some((q: any) => {
      const qd = isoDateOnly(q.created_at);
      return qd && qd > jd;
    });
    if (!hasLaterQuote) {
      opportunities.push({
        id: `opp:job-followup:${j.id}`,
        type: 'completed_job_followup',
        customerId,
        customerName,
        title: `Post-completion follow-up for ${j.job_number}`,
        estimatedValue: Number(j.manual_selling_price || 0) > 0 ? round2(Number(j.manual_selling_price)) : null,
        estimatedValueBasis: Number(j.manual_selling_price || 0) > 0 ? `Completed job selling price (${j.job_number})` : null,
        evidence: `Job ${j.job_number} ("${j.title}") completed on ${jd} with no subsequent quotation recorded.`,
        reasoning: 'Satisfied print job completion is the highest-intent moment for confirming repeat needs.',
        priority: 'medium',
        suggestedAction: 'Confirm quality satisfaction and ask whether a follow-on run is needed.',
        sourceRecords: [{ type: 'printing_job', id: Number(j.id), reference: j.job_number }],
      });
    }
  }

  if (overdueRemindersCount > 0) {
    opportunities.push({
      id: `opp:overdue-rem:${customerId}`,
      type: 'overdue_commercial_followup',
      customerId,
      customerName,
      title: `${overdueRemindersCount} overdue follow-up reminder(s)`,
      estimatedValue: openQuotesValue4 > 0n ? toMoneyNumber(openQuotesValue4, 'HALF_UP') : null,
      estimatedValueBasis: openQuotesValue4 > 0n ? 'Open quotation value pending follow-up' : null,
      evidence: `${overdueRemindersCount} reminder(s) past due date in Reminders & Follow-ups.`,
      reasoning: 'Unresolved follow-ups risk slowing down active commercial conversions.',
      priority: 'high',
      suggestedAction: 'Complete or reschedule overdue reminders in the Reminders workspace.',
      sourceRecords: remRes.rows
        .filter((r: any) => {
          const dd = isoDateOnly(r.due_date);
          return (r.status === 'pending' || r.status === 'in_progress') && dd && dd < asOfDate;
        })
        .slice(0, 3)
        .map((r: any) => ({ type: 'reminder', id: Number(r.id), reference: r.title })),
    });
  }

  // ─── Risk Radar (Strictly Separated: Commercial vs Financial vs Service) ─
  const risks: CustomerRiskSignal[] = [];

  // Commercial risks
  if (isInactive && daysSinceLastTransaction !== null) {
    risks.push({
      id: `risk:commercial:inactive:${customerId}`,
      domain: 'commercial',
      code: 'inactivity',
      customerId,
      customerName,
      title: `Inactive for ${daysSinceLastTransaction} days`,
      severity: daysSinceLastTransaction >= inactiveDays * 2 ? 'high' : 'medium',
      evidence: `Last posted invoice: ${lastTransactionDate} (threshold: ${inactiveDays}d).`,
      explanation: 'No recent commercial transactions — retention check recommended.',
      sourceRecords: [{ type: 'customer', id: customerId, reference: cust.customer_code || `CUST-${customerId}` }],
    });
  }
  if (avgPurchaseIntervalDays !== null && daysSinceLastTransaction !== null && daysSinceLastTransaction > avgPurchaseIntervalDays * 1.8 && !isInactive) {
    risks.push({
      id: `risk:commercial:cycle:${customerId}`,
      domain: 'commercial',
      code: 'exceeded_normal_cycle',
      customerId,
      customerName,
      title: `Purchasing gap exceeds normal ${Math.round(avgPurchaseIntervalDays)}d cycle`,
      severity: 'medium',
      evidence: `Current gap ${daysSinceLastTransaction}d vs historical average ${Math.round(avgPurchaseIntervalDays)}d.`,
      explanation: 'Buying cadence has slowed significantly compared to the customer’s own baseline.',
      sourceRecords: [{ type: 'customer', id: customerId, reference: cust.customer_code || `CUST-${customerId}` }],
    });
  }
  if (salesTrendPct !== null && salesTrendPct <= -35 && revPrior90_4 > 0n) {
    risks.push({
      id: `risk:commercial:drop:${customerId}`,
      domain: 'commercial',
      code: 'sales_drop',
      customerId,
      customerName,
      title: `Sales dropped ${Math.abs(salesTrendPct)}% (90d vs prior 90d)`,
      severity: salesTrendPct <= -60 ? 'high' : 'medium',
      evidence: `Recent 90d ${revenueLast90d.toFixed(2)} vs prior 90d ${revenuePrior90d.toFixed(2)}.`,
      explanation: 'Commercial revenue contraction may signal churn or reduced demand.',
      sourceRecords: [{ type: 'customer', id: customerId, reference: cust.customer_code || `CUST-${customerId}` }],
    });
  }

  // Financial risks
  if (overdueInvoicesCount > 0) {
    risks.push({
      id: `risk:financial:overdue:${customerId}`,
      domain: 'financial',
      code: 'overdue_balance',
      customerId,
      customerName,
      title: `${overdueInvoicesCount} overdue invoice(s) totaling ${formatDecimal2(overdueBalance4)}`,
      severity: aging.buckets.d90plus4 > 0n ? 'critical' : aging.buckets.d61_90_4 > 0n ? 'high' : 'medium',
      evidence: `Aging 1-30d: ${formatDecimal2(aging.buckets.d1_30_4)}, 31-60d: ${formatDecimal2(aging.buckets.d31_60_4)}, 61-90d: ${formatDecimal2(aging.buckets.d61_90_4)}, 90+d: ${formatDecimal2(aging.buckets.d90plus4)}.`,
      explanation: 'Financial receivable risk — review collections before extending further credit (no automatic block applied).',
      sourceRecords: allInvRes.rows
        .filter((r: any) => !r.is_sales_receipt && parseDecimal4(r.balance_due || 0) > 0n && isoDateOnly(r.due_date)! < asOfDate)
        .slice(0, 3)
        .map((r: any) => ({ type: 'invoice', id: Number(r.id), reference: r.invoice_number })),
    });
  }
  if (latePaymentsCount >= 2 && averagePaymentDelayDays !== null && averagePaymentDelayDays > 10) {
    risks.push({
      id: `risk:financial:late-pay:${customerId}`,
      domain: 'financial',
      code: 'repeated_late_payments',
      customerId,
      customerName,
      title: `Repeated late payments (avg ${averagePaymentDelayDays}d past due)`,
      severity: averagePaymentDelayDays > 30 ? 'high' : 'medium',
      evidence: `${latePaymentsCount} of ${delayCount} allocated credit invoice payments settled after due date.`,
      explanation: 'Consistent payment delays increase working-capital exposure.',
      sourceRecords: [{ type: 'payments', reference: `${delayCount} allocations` }],
    });
  }
  if (creditUtilizationPct !== null && creditUtilizationPct >= 80) {
    risks.push({
      id: `risk:financial:credit-util:${customerId}`,
      domain: 'financial',
      code: 'high_credit_utilization',
      customerId,
      customerName,
      title: `High credit utilization (${creditUtilizationPct}%)`,
      severity: creditUtilizationPct >= 100 ? 'critical' : 'high',
      evidence: `Exposure ${formatDecimal2(exposure.exposure4)} against credit limit ${formatDecimal2(creditLimit4)}.`,
      explanation: 'Account is near or over its credit limit — management review advised.',
      sourceRecords: [{ type: 'customer', id: customerId, reference: cust.customer_code || `CUST-${customerId}` }],
    });
  }

  // Service / Operational risks
  if (openComplaintsCount > 0) {
    risks.push({
      id: `risk:service:complaint:${customerId}`,
      domain: 'service',
      code: 'unresolved_complaints',
      customerId,
      customerName,
      title: `${openComplaintsCount} unresolved customer complaint(s)`,
      severity: 'high',
      evidence: `${openComplaintsCount} open complaint interaction(s) logged in CRM.`,
      explanation: 'Unresolved service complaints materially elevate churn risk.',
      sourceRecords: ixRes.rows
        .filter((ix: any) => ix.interaction_type === 'complaint' && ix.status === 'open')
        .slice(0, 3)
        .map((ix: any) => ({ type: 'interaction', id: Number(ix.id), reference: ix.subject })),
    });
  }
  if (openDisputesCount > 0) {
    risks.push({
      id: `risk:service:dispute:${customerId}`,
      domain: 'service',
      code: 'open_delivery_disputes',
      customerId,
      customerName,
      title: `${openDisputesCount} open delivery dispute(s)`,
      severity: 'high',
      evidence: `Dispute breakdown: ${Object.entries(disputesByType).map(([k, v]) => `${k}: ${v}`).join(', ')}.`,
      explanation: 'Active fulfillment disputes require operational resolution before repeat orders.',
      sourceRecords: dispRes.rows
        .filter((d: any) => d.status === 'open' || d.status === 'investigating')
        .slice(0, 3)
        .map((d: any) => ({ type: 'delivery_dispute', id: Number(d.id), reference: d.delivery_number })),
    });
  }
  if (reprintJobsCount >= 2 || lateDeliveriesCount >= 2) {
    risks.push({
      id: `risk:service:quality:${customerId}`,
      domain: 'service',
      code: 'repeat_production_or_delivery_issues',
      customerId,
      customerName,
      title: `Repeated production/delivery issues (${reprintJobsCount} reprint, ${lateDeliveriesCount} late)`,
      severity: 'medium',
      evidence: `${reprintJobsCount} reprint job(s) and ${lateDeliveriesCount} late-delivery dispute(s) recorded.`,
      explanation: 'Recurring quality or schedule issues erode customer trust and compress job margins.',
      sourceRecords: jobRes.rows
        .filter((j: any) => Boolean(j.reprint_of_job_id))
        .slice(0, 3)
        .map((j: any) => ({ type: 'printing_job', id: Number(j.id), reference: j.job_number })),
    });
  }

  return {
    customer: {
      id: Number(cust.id),
      name: cust.name,
      companyName: cust.company_name ?? null,
      customerCode: cust.customer_code ?? null,
      customerType: cust.customer_type || 'individual',
      accountRole: cust.account_role || 'standalone',
      email: cust.email ?? null,
      phone: cust.phone ?? null,
      currencyCode: cust.currency_code || 'MWK',
      creditLimit: toMoneyNumber(creditLimit4, 'HALF_UP'),
      customerStatus: cust.customer_status || 'active',
      isActive: Boolean(cust.is_active),
      doNotContact: Boolean(cust.do_not_contact),
      notes: cust.notes ?? null,
      createdAt: cust.created_at ?? null,
    },
    period: {
      dateFrom,
      dateTo,
      asOfDate,
      inactiveThresholdDays: inactiveDays,
    },
    commercial: {
      totalInvoices: invRes.rows.length,
      invoicedRevenue: toMoneyNumber(invoicedTotal4, 'HALF_UP'),
      netLifetimeRevenue: toMoneyNumber(lifetimeInvTotal4 - lifetimeCmTotal4, 'HALF_UP'),
      totalCreditNotes: cmRes.rows.length,
      creditNotesValue: toMoneyNumber(creditTotal4, 'HALF_UP'),
      totalQuotes: qRes.rows.length,
      totalQuotesValue: toMoneyNumber(totalQuotesValue4, 'HALF_UP'),
      acceptedQuotesCount,
      openQuotesCount,
      openQuotesValue: toMoneyNumber(openQuotesValue4, 'HALF_UP'),
      expiringQuotesCount,
      quoteConversionRatePct,
      totalSalesOrders: soRes.rows.length,
      salesOrdersValue: toMoneyNumber(salesOrdersValue4, 'HALF_UP'),
      purchaseFrequencyPerMonth,
      averagePurchaseIntervalDays: avgPurchaseIntervalDays,
      averageOrderValue: avgOrderValue,
      lastTransactionDate,
      daysSinceLastTransaction,
      revenueLast90d,
      revenuePrior90d,
      salesTrendPct,
      isInactive,
      topProducts,
    },
    financial: {
      outstandingReceivables: toMoneyNumber(aging.total4, 'HALF_UP'),
      overdueBalance: toMoneyNumber(overdueBalance4, 'HALF_UP'),
      overdueInvoicesCount,
      agingBuckets: {
        current: toMoneyNumber(aging.buckets.current4, 'HALF_UP'),
        d1_30: toMoneyNumber(aging.buckets.d1_30_4, 'HALF_UP'),
        d31_60: toMoneyNumber(aging.buckets.d31_60_4, 'HALF_UP'),
        d61_90: toMoneyNumber(aging.buckets.d61_90_4, 'HALF_UP'),
        d90plus: toMoneyNumber(aging.buckets.d90plus4, 'HALF_UP'),
      },
      totalPaymentsCount: payRes.rows.length,
      totalPaidAmount: toMoneyNumber(totalPaid4, 'HALF_UP'),
      averagePaymentDelayDays,
      latePaymentsCount,
      onTimePaymentsCount,
      creditLimit: toMoneyNumber(creditLimit4, 'HALF_UP'),
      creditExposure: toMoneyNumber(exposure.exposure4, 'HALF_UP'),
      creditUtilizationPct,
      totalAdvancesAmount: toMoneyNumber(totalAdv4, 'HALF_UP'),
      unappliedAdvancesAmount: toMoneyNumber(unappliedAdv4, 'HALF_UP'),
      advancesCount: advRes.rows.length,
      creditMemosCount: cmRes.rows.length,
      creditMemosValue: toMoneyNumber(creditTotal4, 'HALF_UP'),
      paymentReliability,
    },
    operational: {
      totalProductionJobs: jobRes.rows.length,
      completedJobs,
      activeJobs,
      cancelledJobs,
      reprintJobsCount,
      totalDeliveries: delRes.rows.length,
      deliveredCount,
      partialDeliveriesCount,
      cancelledDeliveriesCount,
      avgDispatchToDeliveryDays: delLeadCnt > 0 ? round2(delLeadSum / delLeadCnt) : null,
      disputesCount: dispRes.rows.length,
      openDisputesCount,
      lateDeliveriesCount,
      disputesByType,
      frequentPrintProducts,
      productionRequirementsNotes: reqNotes,
    },
    engagement: {
      preferredChannel: prefRes.rows[0]?.channel || (cust.phone ? 'whatsapp' : cust.email ? 'email' : null),
      doNotContact: Boolean(cust.do_not_contact),
      consentsCount: consentRes.rows.length,
      marketingConsentActive,
      transactionalConsentWithdrawn,
      totalOutboundMessages,
      outboundByChannel,
      deliveryOutcomes,
      inboundRepliesCount,
      unresolvedInboundCount,
      openRemindersCount,
      overdueRemindersCount,
      completedRemindersCount,
      interactionsCount: ixRes.rows.length,
      openComplaintsCount,
      marketingMessagesSent,
      timelineViewNote: 'Sourced directly from the unified Customer Communication Timeline (no duplicate history).',
    },
    profitability,
    health,
    reorders,
    opportunities,
    risks,
    calculatedAt,
    sourceDataFreshness: {
      latestInvoiceDate: lastTransactionDate,
      latestPaymentDate: payRes.rows[0] ? isoDateOnly(payRes.rows[0].payment_date) : null,
      latestJobDate: jobRes.rows.length > 0 ? isoDateOnly(jobRes.rows[jobRes.rows.length - 1].job_date) : null,
      latestCommunicationAt: latestCommAt,
    },
  };
}

export async function saveCustomerIntelligenceSnapshot(
  tx: Transaction,
  companyId: number,
  customerId: number,
  intel: Customer360Intelligence,
  createdBy?: number | null
) {
  const res = await tx.query<any>(
    `INSERT INTO customer_intelligence_snapshots (
       company_id, customer_id, calculated_at, period_from, period_to,
       health_score, health_band, data_completeness_pct,
       net_revenue, gross_profit, gross_margin_pct, cost_status,
       overdue_exposure, risk_count, opportunity_count, reorder_signal_count,
       snapshot_json, created_by
     ) VALUES (
       $1, $2, $3::TIMESTAMPTZ, $4::DATE, $5::DATE,
       $6, $7, $8,
       $9, $10, $11, $12,
       $13, $14, $15, $16,
       $17::JSONB, $18
     ) RETURNING id, calculated_at::text AS calculated_at, health_score, health_band,
                 data_completeness_pct, net_revenue, gross_profit, gross_margin_pct,
                 cost_status, overdue_exposure, risk_count, opportunity_count, reorder_signal_count`,
    [
      companyId,
      customerId,
      intel.calculatedAt,
      intel.period.dateFrom,
      intel.period.dateTo,
      intel.health.score,
      intel.health.band,
      intel.health.dataCompletenessPct,
      intel.profitability.netRevenue,
      intel.profitability.grossProfit,
      intel.profitability.grossMarginPct,
      intel.profitability.costStatus,
      intel.financial.overdueBalance,
      intel.risks.length,
      intel.opportunities.length,
      intel.reorders.filter(r => r.windowStatus === 'overdue_cycle' || r.windowStatus === 'due_soon').length,
      JSON.stringify({
        health: {
          score: intel.health.score,
          band: intel.health.band,
          confidence: intel.health.confidence,
          positiveContributors: intel.health.positiveContributors,
          negativeContributors: intel.health.negativeContributors,
        },
        profitability: {
          costStatus: intel.profitability.costStatus,
          costCoveragePct: intel.profitability.costCoveragePct,
          basisLabel: intel.profitability.basisLabel,
        },
      }),
      createdBy ?? null,
    ]
  );
  return res.rows[0];
}

export async function listCustomerIntelligenceSnapshots(
  tx: Transaction,
  companyId: number,
  customerId: number,
  limit = 20
) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit || 20)));
  const res = await tx.query<any>(
    `SELECT id, calculated_at::text AS calculated_at, period_from::text AS period_from,
            period_to::text AS period_to, health_score, health_band,
            data_completeness_pct, net_revenue::text AS net_revenue,
            gross_profit::text AS gross_profit, gross_margin_pct, cost_status,
            overdue_exposure::text AS overdue_exposure,
            risk_count, opportunity_count, reorder_signal_count
       FROM customer_intelligence_snapshots
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY calculated_at DESC, id DESC
      LIMIT $3`,
    [companyId, customerId, safeLimit]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    calculatedAt: r.calculated_at,
    periodFrom: r.period_from,
    periodTo: r.period_to,
    healthScore: r.health_score !== null ? Number(r.health_score) : null,
    healthBand: r.health_band as HealthBand,
    dataCompletenessPct: Number(r.data_completeness_pct),
    netRevenue: Number(r.net_revenue),
    grossProfit: r.gross_profit !== null ? Number(r.gross_profit) : null,
    grossMarginPct: r.gross_margin_pct !== null ? Number(r.gross_margin_pct) : null,
    costStatus: r.cost_status as CostStatus,
    overdueExposure: Number(r.overdue_exposure),
    riskCount: Number(r.risk_count),
    opportunityCount: Number(r.opportunity_count),
    reorderSignalCount: Number(r.reorder_signal_count),
  }));
}

export async function getPortfolioIntelligenceDashboard(
  tx: Transaction,
  companyId: number,
  options: IntelligenceOptions & { limit?: number; offset?: number } = {}
) {
  const calculatedAt = new Date().toISOString();
  const asOfDate = sanitizeDateFilter(options.asOfDate) || calculatedAt.slice(0, 10);
  const dateFrom = sanitizeDateFilter(options.dateFrom);
  const dateTo = sanitizeDateFilter(options.dateTo);
  const inactiveDays = Math.max(15, Math.min(365, Number(options.inactiveDays || 90)));
  const includeCosts = options.includeCosts !== false;
  const maxCustomers = Math.min(200, Math.max(1, Number(options.limit || 100)));
  const offset = Math.max(0, Math.floor(Number(options.offset || 0)));

  const countRes = await tx.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM customers WHERE company_id = $1 AND is_active = TRUE`,
    [companyId]
  );
  const custList = await tx.query<any>(
    `SELECT c.id, c.name, c.company_name, c.customer_code, c.customer_type, c.account_role,
            c.email, c.phone, c.currency_code, COALESCE(c.credit_limit, 0)::text AS credit_limit,
            c.customer_status, c.is_active, COALESCE(c.do_not_contact, FALSE) AS do_not_contact,
            c.notes, c.created_at::text AS created_at,
            COALESCE(co.base_currency, 'MWK') AS base_currency
       FROM customers c
       JOIN companies co ON co.id = c.company_id
      WHERE c.company_id = $1 AND c.is_active = TRUE
      ORDER BY c.balance DESC, c.id ASC
      LIMIT $2 OFFSET $3`,
    [companyId, maxCustomers, offset]
  );
  const totalActiveCustomers = Number(countRes.rows[0]?.cnt ?? custList.rows.length);
  const customerIds = custList.rows.map((r: any) => Number(r.id));
  const companyCats = await getCompanyActiveCategories(tx, companyId);

  // Batch-load all per-customer datasets in a constant number of queries (O(1) query count).
  const profiles: Customer360Intelligence[] = [];
  if (customerIds.length > 0) {
    const allInvBatch = await tx.query<any>(
      `SELECT customer_id, id, invoice_number, invoice_date::text AS invoice_date,
              due_date::text AS due_date, status, is_sales_receipt, currency_code,
              subtotal::text AS subtotal, tax_amount::text AS tax_amount, total::text AS total,
              ${includeCosts ? "COALESCE(total_cost, 0)::text AS total_cost," : "'0'::text AS total_cost,"}
              COALESCE(amount_paid, 0)::text AS amount_paid,
              COALESCE(balance_due, 0)::text AS balance_due
         FROM invoices
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
          AND status NOT IN ('voided', 'draft')
        ORDER BY invoice_date ASC, id ASC`,
      [companyId, customerIds]
    );
    const allInvLinesBatch = await tx.query<any>(
      `SELECT i.customer_id, il.invoice_id, il.item_id, il.description,
              il.quantity::text AS quantity, il.amount::text AS amount,
              ${includeCosts ? "COALESCE(il.total_cost, 0)::text AS total_cost," : "'0'::text AS total_cost,"}
              i.invoice_date::text AS invoice_date
         FROM invoice_lines il
         JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
        WHERE il.company_id = $1 AND i.customer_id = ANY($2::BIGINT[])
          AND i.status NOT IN ('voided', 'draft')
        ORDER BY i.invoice_date ASC, il.id ASC`,
      [companyId, customerIds]
    );
    const allCmBatch = await tx.query<any>(
      `SELECT customer_id, id, credit_number, credit_date::text AS credit_date, status, currency_code,
              subtotal::text AS subtotal, total::text AS total,
              COALESCE(remaining_credit, 0)::text AS remaining_credit
         FROM credit_memos
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
          AND status <> 'voided'
        ORDER BY credit_date DESC, id DESC`,
      [companyId, customerIds]
    );
    const qBatch = await tx.query<any>(
      `SELECT customer_id, id, quote_number, title, status, total::text AS total,
              valid_until::text AS valid_until, created_at::text AS created_at
         FROM quotes
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY created_at DESC, id DESC`,
      [companyId, customerIds]
    );
    const soBatch = await tx.query<any>(
      `SELECT customer_id, id, sales_order_number, status, total::text AS total, created_at::text AS created_at
         FROM sales_orders
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY created_at DESC, id DESC`,
      [companyId, customerIds]
    );
    const payBatch = await tx.query<any>(
      `SELECT p.customer_id, p.id, p.payment_number, p.payment_date::text AS payment_date,
              p.amount::text AS amount, p.payment_method, p.is_voided, p.currency_code,
              (p.amount - COALESCE(alloc.alloc_sum, 0))::NUMERIC(19,4)::text AS unapplied_raw
         FROM payments p
         LEFT JOIN (
           SELECT payment_id, SUM(amount) AS alloc_sum
             FROM payment_allocations
            WHERE company_id = $1 AND reversed_at IS NULL
            GROUP BY payment_id
         ) alloc ON alloc.payment_id = p.id
        WHERE p.company_id = $1 AND p.customer_id = ANY($2::BIGINT[])
          AND COALESCE(p.is_voided, FALSE) = FALSE
        ORDER BY p.payment_date DESC, p.id DESC`,
      [companyId, customerIds]
    );
    const allocDelayBatch = await tx.query<any>(
      `SELECT p.customer_id, pa.amount::text AS amount,
              p.payment_date::text AS payment_date,
              i.due_date::text AS due_date,
              i.invoice_number
         FROM payment_allocations pa
         JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
         JOIN invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
        WHERE pa.company_id = $1
          AND p.customer_id = ANY($2::BIGINT[])
          AND COALESCE(p.is_voided, FALSE) = FALSE
          AND i.status <> 'voided'
          AND i.is_sales_receipt = FALSE`,
      [companyId, customerIds]
    );
    const advBatch = await tx.query<any>(
      `SELECT customer_id, id, advance_number, status, amount::text AS amount,
              COALESCE(allocated_amount, 0)::text AS allocated_amount,
              COALESCE(refunded_amount, 0)::text AS refunded_amount
         FROM customer_advances
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[]) AND status <> 'reversed'`,
      [companyId, customerIds]
    );
    const jobBatch = await tx.query<any>(
      `SELECT customer_id, id, job_number, job_type, title, status, job_date::text AS job_date,
              invoice_id, reprint_of_job_id, reprint_reason, notes,
              ${
                includeCosts
                  ? `COALESCE(paper_cost, 0)::text AS paper_cost,
                     COALESCE(toner_cost, 0)::text AS toner_cost,
                     COALESCE(extra_cost, 0)::text AS extra_cost,
                     COALESCE(actual_material_cost, 0)::text AS actual_material_cost,
                     COALESCE(actual_waste_cost, 0)::text AS actual_waste_cost,
                     COALESCE(actual_labour_cost, 0)::text AS actual_labour_cost,
                     COALESCE(actual_machine_cost, 0)::text AS actual_machine_cost,`
                  : `'0'::text AS paper_cost,
                     '0'::text AS toner_cost,
                     '0'::text AS extra_cost,
                     '0'::text AS actual_material_cost,
                     '0'::text AS actual_waste_cost,
                     '0'::text AS actual_labour_cost,
                     '0'::text AS actual_machine_cost,`
              }
              COALESCE(manual_selling_price, 0)::text AS manual_selling_price
         FROM printing_jobs
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY job_date ASC, id ASC`,
      [companyId, customerIds]
    );
    const delBatch = await tx.query<any>(
      `SELECT customer_id, id, delivery_number, status, dispatch_date::text AS dispatch_date,
              delivered_at::text AS delivered_at
         FROM delivery_notes
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY dispatch_date DESC, id DESC`,
      [companyId, customerIds]
    );
    const dispBatch = await tx.query<any>(
      `SELECT dn.customer_id, dd.id, dd.dispute_type, dd.status, dd.reason,
              dd.created_at::text AS created_at, dn.delivery_number
         FROM delivery_disputes dd
         JOIN delivery_notes dn ON dn.company_id = dd.company_id AND dn.id = dd.delivery_note_id
        WHERE dd.company_id = $1 AND dn.customer_id = ANY($2::BIGINT[])
        ORDER BY dd.created_at DESC`,
      [companyId, customerIds]
    );
    const commBatch = await tx.query<any>(
      `SELECT customer_id, id, direction, channel, category, status, delivery_state,
              ai_metadata_json, created_at::text AS created_at
         FROM communications_messages
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY created_at DESC`,
      [companyId, customerIds]
    );
    const consentBatch = await tx.query<any>(
      `SELECT customer_id, channel, consent_type, status, created_at::text AS created_at
         FROM communication_consents
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY created_at DESC, id DESC`,
      [companyId, customerIds]
    );
    const prefBatch = await tx.query<any>(
      `SELECT DISTINCT ON (customer_id) customer_id, channel
         FROM communication_preferences
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY customer_id, updated_at DESC`,
      [companyId, customerIds]
    );
    const remBatch = await tx.query<any>(
      `SELECT customer_id, id, title, status, due_date::text AS due_date, priority
         FROM communication_reminders
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY due_date ASC NULLS LAST, id DESC`,
      [companyId, customerIds]
    );
    const ixBatch = await tx.query<any>(
      `SELECT customer_id, id, interaction_type, status, subject, follow_up_due_at::text AS follow_up_due_at
         FROM customer_interactions
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY created_at DESC`,
      [companyId, customerIds]
    );

    const invByCust = groupRowsByCustomer(allInvBatch.rows);
    const invLinesByCust = groupRowsByCustomer(allInvLinesBatch.rows);
    const cmByCust = groupRowsByCustomer(allCmBatch.rows);
    const qByCust = groupRowsByCustomer(qBatch.rows);
    const soByCust = groupRowsByCustomer(soBatch.rows);
    const payByCust = groupRowsByCustomer(payBatch.rows);
    const allocDelayByCust = groupRowsByCustomer(allocDelayBatch.rows);
    const advByCust = groupRowsByCustomer(advBatch.rows);
    const jobByCust = groupRowsByCustomer(jobBatch.rows);
    const delByCust = groupRowsByCustomer(delBatch.rows);
    const dispByCust = groupRowsByCustomer(dispBatch.rows);
    const commByCust = groupRowsByCustomer(commBatch.rows);
    const consentByCust = groupRowsByCustomer(consentBatch.rows);
    const prefByCust = new Map<number, string>();
    for (const r of prefBatch.rows) prefByCust.set(Number(r.customer_id), String(r.channel));
    const remByCust = groupRowsByCustomer(remBatch.rows);
    const ixByCust = groupRowsByCustomer(ixBatch.rows);

    const inPeriod = (raw: unknown) => {
      if (!dateFrom && !dateTo) return true;
      const d = isoDateOnly(raw);
      if (!d) return false;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    };

    const buildCtx = { calculatedAt, asOfDate, dateFrom, dateTo, inactiveDays, includeCosts };

    for (const cust of custList.rows) {
      const cid = Number(cust.id);
      const baseCurr = String(cust.base_currency || 'MWK').trim().toUpperCase();
      const custCurr = String(cust.currency_code || baseCurr).trim().toUpperCase();
      const allInvRows = invByCust.get(cid) ?? [];
      const allCmRows = cmByCust.get(cid) ?? [];
      const payRows = payByCust.get(cid) ?? [];
      const invRows = dateFrom || dateTo ? allInvRows.filter((r: any) => inPeriod(r.invoice_date)) : allInvRows;
      const allLineRows = invLinesByCust.get(cid) ?? [];
      const invLineRows = dateFrom || dateTo ? allLineRows.filter((r: any) => inPeriod(r.invoice_date)) : allLineRows;
      const cmRows = dateFrom || dateTo ? allCmRows.filter((r: any) => inPeriod(r.credit_date)) : allCmRows;

      // Exact credit exposure in O(1) for base-currency customers; fall back to FX service only if multi-currency
      const hasForeignDoc =
        custCurr !== baseCurr ||
        allInvRows.some((r: any) => r.currency_code && String(r.currency_code).trim().toUpperCase() !== baseCurr) ||
        allCmRows.some((r: any) => r.currency_code && String(r.currency_code).trim().toUpperCase() !== baseCurr) ||
        payRows.some((r: any) => r.currency_code && String(r.currency_code).trim().toUpperCase() !== baseCurr);

      let exposure4 = 0n;
      if (hasForeignDoc) {
        exposure4 = (await getCustomerCreditExposure(tx, companyId, cid)).exposure4;
      } else {
        let openInvBal4 = 0n;
        for (const r of allInvRows) {
          if (!r.is_sales_receipt) openInvBal4 += parseDecimal4(r.balance_due || 0);
        }
        let unappliedCm4 = 0n;
        for (const r of allCmRows) unappliedCm4 += parseDecimal4(r.remaining_credit || 0);
        let unappliedPmt4 = 0n;
        for (const r of payRows) unappliedPmt4 += parseDecimal4(r.unapplied_raw || 0);
        exposure4 = openInvBal4 - unappliedCm4 - unappliedPmt4;
      }

      // Aging unapplied credits as of asOfDate
      let agingUnapplied4 = 0n;
      for (const r of payRows) {
        const pd = isoDateOnly(r.payment_date);
        if (pd && pd <= asOfDate) {
          const u4 = parseDecimal4(r.unapplied_raw || 0);
          if (u4 > 0n) agingUnapplied4 += u4;
        }
      }
      const aging = computeAgingBucketsFromRows(allInvRows, agingUnapplied4, asOfDate);

      profiles.push(
        buildCustomer360Intelligence(
          {
            cust,
            exposure4,
            aging,
            invRows,
            allInvRows,
            invLineRows,
            histInvLineRows: allLineRows,
            cmRows,
            allCmRows,
            qRows: qByCust.get(cid) ?? [],
            soRows: soByCust.get(cid) ?? [],
            payRows,
            allocDelayRows: allocDelayByCust.get(cid) ?? [],
            advRows: advByCust.get(cid) ?? [],
            jobRows: jobByCust.get(cid) ?? [],
            delRows: delByCust.get(cid) ?? [],
            dispRows: dispByCust.get(cid) ?? [],
            commRows: commByCust.get(cid) ?? [],
            consentRows: consentByCust.get(cid) ?? [],
            prefChannel: prefByCust.get(cid) ?? null,
            remRows: remByCust.get(cid) ?? [],
            ixRows: ixByCust.get(cid) ?? [],
          },
          buildCtx,
          companyCats
        )
      );
    }
  }

  // Portfolio-level KPI aggregations
  let activeCustomers = 0;
  let inactiveCustomers = 0;
  let noTransactionsYet = 0;
  let totalNetRevenue = 0;
  let totalOverdueExposure = 0;
  let totalOutstandingReceivables = 0;
  let totalOpenFollowUps = 0;
  let totalOverdueFollowUps = 0;

  let grossProfitSum = 0;
  let revWithCostSum = 0;
  let revTotalForCostSum = 0;
  let customersWithProfit = 0;
  let anyEstimated = false;
  let anyIncomplete = false;

  const healthDistribution: Record<HealthBand, number> = {
    healthy: 0,
    watch: 0,
    at_risk: 0,
    critical: 0,
    insufficient_data: 0,
  };

  for (const p of profiles) {
    healthDistribution[p.health.band]++;
    if (p.commercial.lastTransactionDate === null) noTransactionsYet++;
    else if (p.commercial.isInactive) inactiveCustomers++;
    else activeCustomers++;

    totalNetRevenue += p.profitability.netRevenue;
    totalOverdueExposure += p.financial.overdueBalance;
    totalOutstandingReceivables += p.financial.outstandingReceivables;
    totalOpenFollowUps += p.engagement.openRemindersCount;
    totalOverdueFollowUps += p.engagement.overdueRemindersCount;

    revTotalForCostSum += p.profitability.recognisedRevenue;
    revWithCostSum += p.profitability.revenueWithCostData;
    if (p.profitability.grossProfit !== null) {
      grossProfitSum += p.profitability.grossProfit;
      customersWithProfit++;
    }
    if (p.profitability.costStatus === 'estimated') anyEstimated = true;
    if (p.profitability.costStatus === 'incomplete') anyIncomplete = true;
  }

  const portfolioCostStatus: CostStatus = !includeCosts
    ? 'restricted'
    : customersWithProfit === 0
    ? 'unavailable'
    : anyIncomplete || (revTotalForCostSum > 0 && revWithCostSum < revTotalForCostSum)
    ? 'incomplete'
    : anyEstimated
    ? 'estimated'
    : 'actual';

  const costCoveragePct =
    includeCosts && revTotalForCostSum > 0 ? round2((revWithCostSum / revTotalForCostSum) * 100) : 0;

  // Concentration risk
  const sortedByRev = [...profiles].sort((a, b) => b.profitability.netRevenue - a.profitability.netRevenue);
  const top1Rev = sortedByRev[0]?.profitability.netRevenue ?? 0;
  const top3Rev = sortedByRev.slice(0, 3).reduce((s, p) => s + p.profitability.netRevenue, 0);
  const top1SharePct = totalNetRevenue > 0 ? round2((top1Rev / totalNetRevenue) * 100) : null;
  const top3SharePct = totalNetRevenue > 0 ? round2((top3Rev / totalNetRevenue) * 100) : null;

  const summaryRow = (p: Customer360Intelligence) => ({
    customerId: p.customer.id,
    customerName: p.customer.companyName || p.customer.name,
    customerCode: p.customer.customerCode,
    customerType: p.customer.customerType,
    currencyCode: p.customer.currencyCode,
    doNotContact: p.customer.doNotContact,
    netRevenue: p.profitability.netRevenue,
    grossProfit: p.profitability.grossProfit,
    grossMarginPct: p.profitability.grossMarginPct,
    costStatus: p.profitability.costStatus,
    costCoveragePct: p.profitability.costCoveragePct,
    outstandingReceivables: p.financial.outstandingReceivables,
    overdueBalance: p.financial.overdueBalance,
    overdueInvoicesCount: p.financial.overdueInvoicesCount,
    paymentReliability: p.financial.paymentReliability,
    healthScore: p.health.score,
    healthBand: p.health.band,
    dataCompletenessPct: p.health.dataCompletenessPct,
    salesTrendPct: p.commercial.salesTrendPct,
    lastTransactionDate: p.commercial.lastTransactionDate,
    daysSinceLastTransaction: p.commercial.daysSinceLastTransaction,
    isInactive: p.commercial.isInactive,
    openQuotesCount: p.commercial.openQuotesCount,
    openQuotesValue: p.commercial.openQuotesValue,
    openRemindersCount: p.engagement.openRemindersCount,
    overdueRemindersCount: p.engagement.overdueRemindersCount,
    riskCount: p.risks.length,
    riskDomains: Array.from(new Set(p.risks.map(r => r.domain))),
    topRiskReason: p.risks[0]?.title ?? null,
    opportunityCount: p.opportunities.length,
  });

  // Follow-ups requiring attention from authoritative communication_reminders
  const followUpsRes = await tx.query<any>(
    `SELECT r.id, r.customer_id, r.title, r.category, r.status, r.priority,
            r.due_date::text AS due_date, r.assigned_to_user_id,
            u.username AS assigned_to_username,
            COALESCE(c.company_name, c.name) AS customer_name
       FROM communication_reminders r
       LEFT JOIN customers c ON c.company_id = r.company_id AND c.id = r.customer_id
       LEFT JOIN users u ON u.id = r.assigned_to_user_id
      WHERE r.company_id = $1 AND r.status IN ('pending', 'in_progress', 'snoozed')
      ORDER BY r.due_date ASC NULLS LAST, r.id DESC
      LIMIT 30`,
    [companyId]
  );

  const freshnessRes = await tx.query<any>(
    `SELECT
       (SELECT MAX(invoice_date)::text FROM invoices WHERE company_id = $1 AND status NOT IN ('voided', 'draft')) AS latest_invoice,
       (SELECT MAX(payment_date)::text FROM payments WHERE company_id = $1 AND COALESCE(is_voided, FALSE) = FALSE) AS latest_payment,
       (SELECT MAX(job_date)::text FROM printing_jobs WHERE company_id = $1 AND status <> 'cancelled') AS latest_job,
       (SELECT MAX(created_at)::text FROM communications_messages WHERE company_id = $1) AS latest_comm`,
    [companyId]
  );

  const allReorders = profiles
    .flatMap(p => p.reorders.filter(r => r.windowStatus !== 'normal'))
    .sort((a, b) => {
      const ord = { overdue_cycle: 0, due_soon: 1, upcoming: 2, normal: 3 };
      return ord[a.windowStatus] - ord[b.windowStatus] || b.purchaseCount - a.purchaseCount;
    });

  const allOpportunities = profiles
    .flatMap(p => p.opportunities)
    .sort((a, b) => {
      const ord = { high: 0, medium: 1, low: 2 };
      return ord[a.priority] - ord[b.priority] || (b.estimatedValue ?? 0) - (a.estimatedValue ?? 0);
    });

  const allRisks = profiles
    .flatMap(p => p.risks)
    .sort((a, b) => {
      const ord = { critical: 0, high: 1, medium: 2, low: 3 };
      return ord[a.severity] - ord[b.severity];
    });

  return {
    calculatedAt,
    period: {
      dateFrom,
      dateTo,
      asOfDate,
      inactiveThresholdDays: inactiveDays,
    },
    costAccessGranted: includeCosts,
    pagination: {
      totalActiveCustomers,
      returnedCount: profiles.length,
      offset,
      limit: maxCustomers,
      hasMore: offset + profiles.length < totalActiveCustomers,
      isTruncated: offset > 0 || profiles.length < totalActiveCustomers,
    },
    kpis: {
      totalCustomers: profiles.length,
      activeCustomers,
      inactiveCustomers,
      noTransactionsYet,
      healthDistribution,
      totalNetRevenue: round2(totalNetRevenue),
      grossProfit: includeCosts && customersWithProfit > 0 ? round2(grossProfitSum) : null,
      grossMarginPct:
        includeCosts && customersWithProfit > 0 && revWithCostSum > 0
          ? round2((grossProfitSum / revWithCostSum) * 100)
          : null,
      portfolioCostStatus,
      costCoveragePct,
      totalOutstandingReceivables: round2(totalOutstandingReceivables),
      totalOverdueExposure: round2(totalOverdueExposure),
      openFollowUpsCount: totalOpenFollowUps,
      overdueFollowUpsCount: totalOverdueFollowUps,
      concentration: {
        top1CustomerName: sortedByRev[0] ? sortedByRev[0].customer.companyName || sortedByRev[0].customer.name : null,
        top1SharePct,
        top3SharePct,
        concentrationRisk:
          top1SharePct !== null && top1SharePct >= 40
            ? 'high'
            : top3SharePct !== null && top3SharePct >= 70
            ? 'medium'
            : top1SharePct === null
            ? 'insufficient_data'
            : 'low',
      },
      kpiDefinitions: {
        netRevenue: 'Posted non-voided/non-draft invoice subtotals minus non-voided credit memo subtotals',
        grossProfit: 'Authoritative invoice FIFO COGS & settled printing job costs only; missing costs are never assumed zero',
        overdueExposure: 'Open credit-invoice balance due where due_date < asOfDate (authoritative AR aging)',
        healthScore: 'Deterministic weighted score normalized strictly over available evidence domains',
      },
    },
    topCustomersByRevenue: sortedByRev.slice(0, 10).map(summaryRow),
    topCustomersByProfit: includeCosts
      ? [...profiles]
          .filter(p => p.profitability.grossProfit !== null)
          .sort((a, b) => (b.profitability.grossProfit ?? 0) - (a.profitability.grossProfit ?? 0))
          .slice(0, 10)
          .map(summaryRow)
      : [],
    decliningCustomers: profiles
      .filter(p => p.commercial.salesTrendPct !== null && p.commercial.salesTrendPct <= -20)
      .sort((a, b) => (a.commercial.salesTrendPct ?? 0) - (b.commercial.salesTrendPct ?? 0))
      .slice(0, 15)
      .map(summaryRow),
    retentionRiskCustomers: profiles
      .filter(p => p.health.band === 'at_risk' || p.health.band === 'critical' || p.risks.length > 0)
      .sort((a, b) => (a.health.score ?? 101) - (b.health.score ?? 101) || b.risks.length - a.risks.length)
      .slice(0, 20)
      .map(summaryRow),
    overdueExposureCustomers: profiles
      .filter(p => p.financial.overdueBalance > 0)
      .sort((a, b) => b.financial.overdueBalance - a.financial.overdueBalance)
      .slice(0, 20)
      .map(summaryRow),
    reorderRadar: allReorders.slice(0, 30),
    opportunityRadar: allOpportunities.slice(0, 30),
    riskRadar: allRisks.slice(0, 40),
    followUpsNeedingAttention: followUpsRes.rows.map((r: any) => ({
      id: Number(r.id),
      customerId: r.customer_id ? Number(r.customer_id) : null,
      customerName: r.customer_name || null,
      title: r.title,
      category: r.category,
      status: r.status,
      priority: r.priority,
      dueDate: isoDateOnly(r.due_date),
      isOverdue: Boolean(isoDateOnly(r.due_date) && isoDateOnly(r.due_date)! < asOfDate),
      assignedToUserId: r.assigned_to_user_id ? Number(r.assigned_to_user_id) : null,
      assignedToUsername: r.assigned_to_username ?? null,
    })),
    allCustomers: profiles.map(summaryRow),
    sourceDataFreshness: {
      latestInvoiceDate: isoDateOnly(freshnessRes.rows[0]?.latest_invoice),
      latestPaymentDate: isoDateOnly(freshnessRes.rows[0]?.latest_payment),
      latestJobDate: isoDateOnly(freshnessRes.rows[0]?.latest_job),
      latestCommunicationAt: freshnessRes.rows[0]?.latest_comm ?? null,
    },
  };
}
