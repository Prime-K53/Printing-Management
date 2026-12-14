import { Transaction } from '@electric-sql/pglite';
import { readMasterSettingsBundle } from './settingsService.ts';

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round1(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function addDaysIso(baseIso: string, days: number): string {
  const d = new Date(`${baseIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${toIso.slice(0, 10)}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

// ─── 1. Cash-Flow Forecast ────────────────────────────────────────────────────

export interface CashFlowAccountBalance {
  accountId: number;
  code: string;
  name: string;
  detailType: string;
  bankKind: string | null;
  balance: string;
}

export interface CashFlowHorizonBucket {
  bucket: 'overdue' | '0-30d' | '31-60d' | '61-90d' | '90d+';
  expectedReceiptsGross: string;
  expectedReceiptsWeighted: string;
  expectedPayments: string;
  netCashFlow: string;
  receiptCount: number;
  paymentCount: number;
}

export interface CashFlowWeeklyPoint {
  weekIndex: number;
  weekStart: string;
  weekEnd: string;
  expectedInflowsGross: string;
  expectedInflowsWeighted: string;
  expectedOutflows: string;
  netFlowWeighted: string;
  projectedCashGross: string;
  projectedCashWeighted: string;
}

export interface CashFlowLineItem {
  direction: 'inflow' | 'outflow';
  sourceType: 'invoice' | 'sales_order' | 'contract_milestone' | 'bill' | 'purchase_order' | 'payroll_estimate';
  reference: string;
  counterparty: string;
  dueDate: string;
  amount: string;
  weightedAmount: string;
  confidencePct: number;
  daysFromToday: number;
}

export interface CashFlowForecast {
  asOfDate: string;
  horizonDays: number;
  openingCash: string;
  bankAccounts: CashFlowAccountBalance[];
  totalExpectedInflowsGross: string;
  totalExpectedInflowsWeighted: string;
  totalExpectedOutflows: string;
  projectedNetCashFlow: string;
  projectedEndingCash: string;
  lowestProjectedCash: string;
  lowestProjectedDate: string;
  cashShortfallRisk: boolean;
  historical90dInflowRunRatePerWeek: string;
  historical90dOutflowRunRatePerWeek: string;
  estimatedMonthlyPayroll: string;
  buckets: CashFlowHorizonBucket[];
  weeklyProjection: CashFlowWeeklyPoint[];
  upcomingItems: CashFlowLineItem[];
}

function collectionConfidence(daysFromToday: number): number {
  if (daysFromToday >= 0) return 1.0;
  const overdue = Math.abs(daysFromToday);
  if (overdue <= 30) return 0.85;
  if (overdue <= 60) return 0.7;
  return 0.5;
}

export async function getCashFlowForecast(
  tx: Transaction,
  companyId: number,
  horizonDaysRaw = 90
): Promise<CashFlowForecast> {
  const horizonDays = Math.min(180, Math.max(30, Math.round(horizonDaysRaw || 90)));
  const todayRes = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::text AS today`);
  const today = String(todayRes.rows[0]?.today || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const horizonEnd = addDaysIso(today, horizonDays);

  const [bankRes, arRes, soRes, milestoneRes, apRes, poRes, histInRes, histOutRes, payrollRes] =
    await Promise.all([
      tx.query<{ id: number; code: string | null; name: string; detail_type: string; bank_kind: string | null; balance: string }>(
        `SELECT id, code, name, detail_type, bank_kind, COALESCE(balance, 0)::NUMERIC(19,4)::text AS balance
           FROM accounts
          WHERE company_id = $1 AND is_active = TRUE AND account_type = 'Bank'
          ORDER BY code ASC NULLS LAST, id ASC`,
        [companyId]
      ),
      tx.query<{ id: number; invoice_number: string; due_date: string; balance_due: string; customer_name: string }>(
        `SELECT i.id, i.invoice_number, i.due_date::text AS due_date, i.balance_due::text AS balance_due,
                COALESCE(c.company_name, c.name, 'Customer') AS customer_name
           FROM invoices i
           LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
          WHERE i.company_id = $1 AND i.balance_due > 0 AND i.status NOT IN ('voided', 'draft')
          ORDER BY i.due_date ASC, i.id ASC`,
        [companyId]
      ),
      tx.query<{
        id: number;
        sales_order_number: string;
        due_date: string;
        uninvoiced_amount: string;
        customer_name: string;
      }>(
        `SELECT so.id, so.sales_order_number,
                COALESCE(so.due_date, (so.order_date + INTERVAL '14 days')::date)::text AS due_date,
                COALESCE(SUM(GREATEST(0, sol.quantity - sol.qty_invoiced - sol.qty_cancelled) * sol.rate), 0)::NUMERIC(19,4)::text AS uninvoiced_amount,
                COALESCE(c.company_name, c.name, 'Customer') AS customer_name
           FROM sales_orders so
           JOIN sales_order_lines sol ON sol.company_id = so.company_id AND sol.sales_order_id = so.id
           LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
          WHERE so.company_id = $1 AND so.status IN ('confirmed', 'partially_fulfilled')
          GROUP BY so.id, so.sales_order_number, so.due_date, so.order_date, c.company_name, c.name
         HAVING COALESCE(SUM(GREATEST(0, sol.quantity - sol.qty_invoiced - sol.qty_cancelled) * sol.rate), 0) > 0`,
        [companyId]
      ),
      tx.query<{
        id: number;
        contract_number: string;
        label: string;
        scheduled_date: string;
        agreed_amount: string;
        customer_name: string;
      }>(
        `SELECT cam.id, pc.contract_number, cam.label, cam.scheduled_date::text AS scheduled_date,
                cam.agreed_amount::text AS agreed_amount,
                COALESCE(c.company_name, c.name, 'School') AS customer_name
           FROM contract_assessment_milestones cam
           JOIN printing_contracts pc ON pc.company_id = cam.company_id AND pc.id = cam.contract_id
           LEFT JOIN customers c ON c.company_id = pc.company_id AND c.id = pc.school_customer_id
          WHERE cam.company_id = $1 AND pc.status = 'active' AND cam.status = 'pending'
            AND cam.linked_invoice_id IS NULL
            AND cam.scheduled_date <= $2::date
          ORDER BY cam.scheduled_date ASC`,
        [companyId, horizonEnd]
      ),
      tx.query<{ id: number; bill_number: string; due_date: string; balance_due: string; vendor_name: string }>(
        `SELECT b.id, b.bill_number, b.due_date::text AS due_date, b.balance_due::text AS balance_due,
                COALESCE(v.company_name, v.name, 'Supplier') AS vendor_name
           FROM bills b
           LEFT JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
          WHERE b.company_id = $1 AND b.balance_due > 0 AND b.status <> 'voided'
          ORDER BY b.due_date ASC, b.id ASC`,
        [companyId]
      ),
      tx.query<{
        id: number;
        po_number: string;
        expected_date: string;
        unbilled_amount: string;
        vendor_name: string;
      }>(
        `SELECT po.id, po.po_number,
                COALESCE(po.expected_date, (po.po_date + INTERVAL '14 days')::date)::text AS expected_date,
                GREATEST(0, po.total - COALESCE(SUM(pol.billed_amount), 0))::NUMERIC(19,4)::text AS unbilled_amount,
                COALESCE(v.company_name, v.name, 'Supplier') AS vendor_name
           FROM purchase_orders po
           LEFT JOIN purchase_order_lines pol ON pol.company_id = po.company_id AND pol.purchase_order_id = po.id
           LEFT JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
          WHERE po.company_id = $1 AND po.status IN ('open', 'partially_received')
          GROUP BY po.id, po.po_number, po.expected_date, po.po_date, po.total, v.company_name, v.name
         HAVING GREATEST(0, po.total - COALESCE(SUM(pol.billed_amount), 0)) > 0`,
        [companyId]
      ),
      tx.query<{ total: string }>(
        `SELECT COALESCE(SUM(amount), 0)::text AS total
           FROM payments
          WHERE company_id = $1 AND is_voided = FALSE AND payment_date >= CURRENT_DATE - 90`,
        [companyId]
      ),
      tx.query<{ total: string }>(
        `SELECT COALESCE(SUM(amount), 0)::text AS total
           FROM bill_payments
          WHERE company_id = $1 AND is_voided = FALSE AND payment_date >= CURRENT_DATE - 90`,
        [companyId]
      ),
      tx.query<{ avg_payroll: string }>(
        `SELECT COALESCE(AVG(total_net + total_employee_taxes + total_employer_taxes), 0)::text AS avg_payroll
           FROM pay_runs
          WHERE company_id = $1 AND status = 'processed' AND pay_date >= CURRENT_DATE - 180`,
        [companyId]
      ),
    ]);

  const bankAccounts: CashFlowAccountBalance[] = bankRes.rows.map(r => ({
    accountId: Number(r.id),
    code: r.code || '',
    name: r.name,
    detailType: r.detail_type,
    bankKind: r.bank_kind,
    balance: round2(toNum(r.balance)).toFixed(2),
  }));
  const openingCash = round2(bankAccounts.reduce((s, a) => s + toNum(a.balance), 0));

  const items: CashFlowLineItem[] = [];

  for (const r of arRes.rows) {
    const due = String(r.due_date).slice(0, 10);
    const diff = daysBetween(today, due);
    if (diff > horizonDays) continue;
    const amt = toNum(r.balance_due);
    const conf = collectionConfidence(diff);
    items.push({
      direction: 'inflow',
      sourceType: 'invoice',
      reference: r.invoice_number,
      counterparty: r.customer_name,
      dueDate: due,
      amount: round2(amt).toFixed(2),
      weightedAmount: round2(amt * conf).toFixed(2),
      confidencePct: Math.round(conf * 100),
      daysFromToday: diff,
    });
  }

  for (const r of soRes.rows) {
    const due = String(r.due_date).slice(0, 10);
    const diff = daysBetween(today, due);
    if (diff > horizonDays) continue;
    const amt = toNum(r.uninvoiced_amount);
    const conf = 0.8; // Confirmed sales order not yet invoiced
    items.push({
      direction: 'inflow',
      sourceType: 'sales_order',
      reference: r.sales_order_number,
      counterparty: r.customer_name,
      dueDate: due,
      amount: round2(amt).toFixed(2),
      weightedAmount: round2(amt * conf).toFixed(2),
      confidencePct: Math.round(conf * 100),
      daysFromToday: diff,
    });
  }

  for (const r of milestoneRes.rows) {
    const due = String(r.scheduled_date).slice(0, 10);
    const diff = daysBetween(today, due);
    if (diff > horizonDays) continue;
    const amt = toNum(r.agreed_amount);
    const conf = 0.9; // Active contract milestone
    items.push({
      direction: 'inflow',
      sourceType: 'contract_milestone',
      reference: `${r.contract_number} · ${r.label}`,
      counterparty: r.customer_name,
      dueDate: due,
      amount: round2(amt).toFixed(2),
      weightedAmount: round2(amt * conf).toFixed(2),
      confidencePct: Math.round(conf * 100),
      daysFromToday: diff,
    });
  }

  for (const r of apRes.rows) {
    const due = String(r.due_date).slice(0, 10);
    const diff = daysBetween(today, due);
    if (diff > horizonDays) continue;
    const amt = toNum(r.balance_due);
    items.push({
      direction: 'outflow',
      sourceType: 'bill',
      reference: r.bill_number,
      counterparty: r.vendor_name,
      dueDate: due,
      amount: round2(amt).toFixed(2),
      weightedAmount: round2(amt).toFixed(2),
      confidencePct: 100,
      daysFromToday: diff,
    });
  }

  for (const r of poRes.rows) {
    const due = String(r.expected_date).slice(0, 10);
    const diff = daysBetween(today, due);
    if (diff > horizonDays) continue;
    const amt = toNum(r.unbilled_amount);
    items.push({
      direction: 'outflow',
      sourceType: 'purchase_order',
      reference: r.po_number,
      counterparty: r.vendor_name,
      dueDate: due,
      amount: round2(amt).toFixed(2),
      weightedAmount: round2(amt).toFixed(2),
      confidencePct: 95,
      daysFromToday: diff,
    });
  }

  const estimatedMonthlyPayroll = round2(toNum(payrollRes.rows[0]?.avg_payroll));
  if (estimatedMonthlyPayroll > 0) {
    const monthsCount = Math.floor(horizonDays / 30);
    for (let m = 1; m <= monthsCount; m++) {
      const due = addDaysIso(today, m * 30 - 2);
      const diff = daysBetween(today, due);
      if (diff <= horizonDays) {
        items.push({
          direction: 'outflow',
          sourceType: 'payroll_estimate',
          reference: `PAYROLL-M${m}`,
          counterparty: 'Projected Monthly Payroll & Statutory',
          dueDate: due,
          amount: estimatedMonthlyPayroll.toFixed(2),
          weightedAmount: estimatedMonthlyPayroll.toFixed(2),
          confidencePct: 95,
          daysFromToday: diff,
        });
      }
    }
  }

  const bucketDefs: Array<{
    bucket: CashFlowHorizonBucket['bucket'];
    minDay: number;
    maxDay: number;
  }> = [
    { bucket: 'overdue', minDay: -Infinity, maxDay: -1 },
    { bucket: '0-30d', minDay: 0, maxDay: 30 },
    { bucket: '31-60d', minDay: 31, maxDay: 60 },
    { bucket: '61-90d', minDay: 61, maxDay: 90 },
    { bucket: '90d+', minDay: 91, maxDay: Infinity },
  ];

  const buckets: CashFlowHorizonBucket[] = bucketDefs
    .filter(b => b.minDay <= horizonDays)
    .map(b => {
      const matching = items.filter(it => it.daysFromToday >= b.minDay && it.daysFromToday <= b.maxDay);
      const inflows = matching.filter(m => m.direction === 'inflow');
      const outflows = matching.filter(m => m.direction === 'outflow');
      const gIn = inflows.reduce((s, x) => s + toNum(x.amount), 0);
      const wIn = inflows.reduce((s, x) => s + toNum(x.weightedAmount), 0);
      const out = outflows.reduce((s, x) => s + toNum(x.weightedAmount), 0);
      return {
        bucket: b.bucket,
        expectedReceiptsGross: round2(gIn).toFixed(2),
        expectedReceiptsWeighted: round2(wIn).toFixed(2),
        expectedPayments: round2(out).toFixed(2),
        netCashFlow: round2(wIn - out).toFixed(2),
        receiptCount: inflows.length,
        paymentCount: outflows.length,
      };
    });

  // Weekly projection curve (Week 0 captures overdue / immediate balance adjustment into Week 1)
  const totalWeeks = Math.ceil(horizonDays / 7);
  const weeklyProjection: CashFlowWeeklyPoint[] = [];
  let runningGross = openingCash;
  let runningWeighted = openingCash;
  let lowestProjectedCash = openingCash;
  let lowestProjectedDate = today;

  for (let w = 0; w < totalWeeks; w++) {
    const startDay = w * 7;
    const endDay = Math.min(horizonDays, startDay + 6);
    const weekStart = addDaysIso(today, startDay);
    const weekEnd = addDaysIso(today, endDay);
    const inWeek = items.filter(it =>
      w === 0
        ? it.daysFromToday <= endDay
        : it.daysFromToday >= startDay && it.daysFromToday <= endDay
    );
    const gIn = inWeek.filter(i => i.direction === 'inflow').reduce((s, x) => s + toNum(x.amount), 0);
    const wIn = inWeek.filter(i => i.direction === 'inflow').reduce((s, x) => s + toNum(x.weightedAmount), 0);
    const out = inWeek.filter(i => i.direction === 'outflow').reduce((s, x) => s + toNum(x.weightedAmount), 0);
    runningGross = round2(runningGross + gIn - out);
    runningWeighted = round2(runningWeighted + wIn - out);
    if (runningWeighted < lowestProjectedCash) {
      lowestProjectedCash = runningWeighted;
      lowestProjectedDate = weekEnd;
    }
    weeklyProjection.push({
      weekIndex: w + 1,
      weekStart,
      weekEnd,
      expectedInflowsGross: round2(gIn).toFixed(2),
      expectedInflowsWeighted: round2(wIn).toFixed(2),
      expectedOutflows: round2(out).toFixed(2),
      netFlowWeighted: round2(wIn - out).toFixed(2),
      projectedCashGross: runningGross.toFixed(2),
      projectedCashWeighted: runningWeighted.toFixed(2),
    });
  }

  const totalInGross = items.filter(i => i.direction === 'inflow').reduce((s, x) => s + toNum(x.amount), 0);
  const totalInWeighted = items.filter(i => i.direction === 'inflow').reduce((s, x) => s + toNum(x.weightedAmount), 0);
  const totalOut = items.filter(i => i.direction === 'outflow').reduce((s, x) => s + toNum(x.weightedAmount), 0);
  const netFlow = round2(totalInWeighted - totalOut);
  const endingCash = round2(openingCash + netFlow);

  const histIn90 = toNum(histInRes.rows[0]?.total);
  const histOut90 = toNum(histOutRes.rows[0]?.total);

  const upcomingItems = [...items]
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || toNum(b.amount) - toNum(a.amount))
    .slice(0, 30);

  return {
    asOfDate: today,
    horizonDays,
    openingCash: openingCash.toFixed(2),
    bankAccounts,
    totalExpectedInflowsGross: round2(totalInGross).toFixed(2),
    totalExpectedInflowsWeighted: round2(totalInWeighted).toFixed(2),
    totalExpectedOutflows: round2(totalOut).toFixed(2),
    projectedNetCashFlow: netFlow.toFixed(2),
    projectedEndingCash: endingCash.toFixed(2),
    lowestProjectedCash: lowestProjectedCash.toFixed(2),
    lowestProjectedDate,
    cashShortfallRisk: lowestProjectedCash < 0,
    historical90dInflowRunRatePerWeek: round2(histIn90 / (90 / 7)).toFixed(2),
    historical90dOutflowRunRatePerWeek: round2(histOut90 / (90 / 7)).toFixed(2),
    estimatedMonthlyPayroll: estimatedMonthlyPayroll.toFixed(2),
    buckets,
    weeklyProjection,
    upcomingItems,
  };
}

// ─── 2. Production Demand Forecasting ─────────────────────────────────────────

export interface ProductionDemandByType {
  jobType: string;
  historicalJobs: number;
  historicalSheets: string;
  historicalImpressions: string;
  backlogJobs: number;
  projectedJobsNextHorizon: number;
  projectedSheetsNextHorizon: string;
  projectedImpressionsNextHorizon: string;
}

export interface ProductionDemandPoint {
  weekStart: string;
  kind: 'actual' | 'forecast';
  jobs: number;
  sheets: number;
  impressions: number;
  committedMilestoneImpressions: number;
}

export interface ProductionMaterialForecast {
  itemId: number;
  sku: string;
  name: string;
  usageUnit: string;
  onHand: string;
  trailing30dDailyRate: string;
  projectedHorizonDemand: string;
  committedMilestoneDemand: string;
  totalProjectedRequired: string;
  projectedGap: string;
  daysCover: string | null;
  status: 'sufficient' | 'tight' | 'shortfall';
}

export interface ProductionDemandForecast {
  horizonDays: number;
  quoteConversionRatePct: string;
  summary: {
    historicalWeeklyJobs: string;
    historicalWeeklyImpressions: string;
    committedBacklogJobs: number;
    committedBacklogImpressions: string;
    pipelineQuotesCount: number;
    pipelineExpectedJobs: string;
    scheduledMilestonesCount: number;
    projectedJobsNextHorizon: number;
    projectedSheetsNextHorizon: string;
    projectedImpressionsNextHorizon: string;
  };
  byJobType: ProductionDemandByType[];
  weeklyTimeline: ProductionDemandPoint[];
  materialDemand: ProductionMaterialForecast[];
}

export async function getProductionDemandForecast(
  tx: Transaction,
  companyId: number,
  horizonDaysRaw = 60
): Promise<ProductionDemandForecast> {
  const horizonDays = Math.min(180, Math.max(14, Math.round(horizonDaysRaw || 60)));
  const todayRes = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::text AS today`);
  const today = String(todayRes.rows[0]?.today || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const horizonEnd = addDaysIso(today, horizonDays);

  const [histWeekRes, byTypeRes, backlogRes, milestonesRes, quoteConvRes, openQuotesRes, matRes] =
    await Promise.all([
      tx.query<{ week_start: string; jobs: string; sheets: string; impressions: string }>(
        `SELECT DATE_TRUNC('week', job_date)::date::text AS week_start,
                COUNT(*)::text AS jobs,
                COALESCE(SUM(sheets_used), 0)::text AS sheets,
                COALESCE(SUM(impressions_used), 0)::text AS impressions
           FROM printing_jobs
          WHERE company_id = $1 AND status <> 'cancelled'
            AND job_date >= CURRENT_DATE - 84
          GROUP BY 1
          ORDER BY 1 ASC`,
        [companyId]
      ),
      tx.query<{
        job_type: string;
        hist_jobs: string;
        hist_sheets: string;
        hist_impressions: string;
        backlog_jobs: string;
        backlog_sheets: string;
        backlog_impressions: string;
      }>(
        `SELECT job_type,
                COUNT(*) FILTER (WHERE job_date >= CURRENT_DATE - 90)::text AS hist_jobs,
                COALESCE(SUM(sheets_used) FILTER (WHERE job_date >= CURRENT_DATE - 90), 0)::text AS hist_sheets,
                COALESCE(SUM(impressions_used) FILTER (WHERE job_date >= CURRENT_DATE - 90), 0)::text AS hist_impressions,
                COUNT(*) FILTER (WHERE status IN ('queued', 'in_production', 'finishing', 'qc_pending'))::text AS backlog_jobs,
                COALESCE(SUM(sheets_used) FILTER (WHERE status IN ('queued', 'in_production', 'finishing', 'qc_pending')), 0)::text AS backlog_sheets,
                COALESCE(SUM(impressions_used) FILTER (WHERE status IN ('queued', 'in_production', 'finishing', 'qc_pending')), 0)::text AS backlog_impressions
           FROM printing_jobs
          WHERE company_id = $1 AND status <> 'cancelled'
          GROUP BY job_type
          ORDER BY COUNT(*) DESC`,
        [companyId]
      ),
      tx.query<{ cnt: string; sheets: string; impressions: string }>(
        `SELECT COUNT(*)::text AS cnt,
                COALESCE(SUM(sheets_used), 0)::text AS sheets,
                COALESCE(SUM(impressions_used), 0)::text AS impressions
           FROM printing_jobs
          WHERE company_id = $1 AND status IN ('queued', 'in_production', 'finishing', 'qc_pending')`,
        [companyId]
      ),
      tx.query<{
        scheduled_date: string;
        estimated_sheets: string;
        estimated_impressions: string;
        raw_paper_item_id: number | null;
        raw_toner_item_id: number | null;
      }>(
        `SELECT cam.scheduled_date::text AS scheduled_date,
                cam.estimated_sheets::text AS estimated_sheets,
                cam.estimated_impressions::text AS estimated_impressions,
                cam.raw_paper_item_id,
                cam.raw_toner_item_id
           FROM contract_assessment_milestones cam
           JOIN printing_contracts pc ON pc.company_id = cam.company_id AND pc.id = cam.contract_id
          WHERE cam.company_id = $1 AND pc.status = 'active' AND cam.status = 'pending'
            AND cam.scheduled_date <= $2::date`,
        [companyId, horizonEnd]
      ),
      tx.query<{ converted: string; decided: string }>(
        `SELECT COUNT(*) FILTER (WHERE status IN ('accepted', 'converted'))::text AS converted,
                COUNT(*) FILTER (WHERE status IN ('accepted', 'converted', 'declined', 'expired'))::text AS decided
           FROM quotes
          WHERE company_id = $1`,
        [companyId]
      ),
      tx.query<{ cnt: string; total: string }>(
        `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(total), 0)::text AS total
           FROM quotes
          WHERE company_id = $1 AND status IN ('sent', 'accepted')`,
        [companyId]
      ),
      tx.query<{
        id: number;
        sku: string;
        name: string;
        usage_unit: string;
        on_hand: string;
        reorder_point: string;
        consumed_30d: string;
      }>(
        `SELECT ii.id, ii.sku, ii.name, COALESCE(ii.usage_unit, 'Unit') AS usage_unit,
                ii.on_hand::text AS on_hand, ii.reorder_point::text AS reorder_point,
                COALESCE((
                  SELECT SUM(jmr.actual_good_usage_qty + jmr.waste_usage_qty)
                    FROM job_material_requirements jmr
                   WHERE jmr.company_id = ii.company_id AND jmr.raw_material_item_id = ii.id
                     AND jmr.created_at >= NOW() - INTERVAL '30 days'
                ), 0)::text AS consumed_30d
           FROM inventory_items ii
          WHERE ii.company_id = $1 AND ii.is_active = TRUE AND ii.item_type = 'raw_material'
          ORDER BY ii.name ASC`,
        [companyId]
      ),
    ]);

  const converted = toNum(quoteConvRes.rows[0]?.converted);
  const decided = toNum(quoteConvRes.rows[0]?.decided);
  const convRate = decided > 0 ? Math.min(1, Math.max(0.2, converted / decided)) : 0.35;
  const openQuotesCount = Number(openQuotesRes.rows[0]?.cnt ?? 0);
  const pipelineExpectedJobs = round1(openQuotesCount * convRate);

  const histWeeks = histWeekRes.rows;
  const weeksSampled = Math.max(1, histWeeks.length || 12);
  const totalHistJobs84 = histWeeks.reduce((s, r) => s + Number(r.jobs), 0);
  const totalHistSheets84 = histWeeks.reduce((s, r) => s + toNum(r.sheets), 0);
  const totalHistImpressions84 = histWeeks.reduce((s, r) => s + toNum(r.impressions), 0);

  const avgWeeklyJobs = totalHistJobs84 / weeksSampled;
  const avgWeeklySheets = totalHistSheets84 / weeksSampled;
  const avgWeeklyImpressions = totalHistImpressions84 / weeksSampled;

  const forecastWeeks = Math.ceil(horizonDays / 7);
  const backlogJobs = Number(backlogRes.rows[0]?.cnt ?? 0);
  const backlogSheets = toNum(backlogRes.rows[0]?.sheets);
  const backlogImpressions = toNum(backlogRes.rows[0]?.impressions);

  const milestoneSheetsByItem = new Map<number, number>();
  const milestoneImpsByItem = new Map<number, number>();
  for (const m of milestonesRes.rows) {
    if (m.raw_paper_item_id) {
      const id = Number(m.raw_paper_item_id);
      milestoneSheetsByItem.set(id, (milestoneSheetsByItem.get(id) ?? 0) + toNum(m.estimated_sheets));
    }
    if (m.raw_toner_item_id) {
      const id = Number(m.raw_toner_item_id);
      milestoneImpsByItem.set(id, (milestoneImpsByItem.get(id) ?? 0) + toNum(m.estimated_impressions));
    }
  }

  const weeklyTimeline: ProductionDemandPoint[] = histWeeks.map(w => ({
    weekStart: String(w.week_start).slice(0, 10),
    kind: 'actual',
    jobs: Number(w.jobs),
    sheets: Math.round(toNum(w.sheets)),
    impressions: Math.round(toNum(w.impressions)),
    committedMilestoneImpressions: 0,
  }));

  for (let w = 0; w < forecastWeeks; w++) {
    const wStart = addDaysIso(today, w * 7);
    const wEnd = addDaysIso(wStart, 6);
    const weekMilestones = milestonesRes.rows.filter(m => {
      const sd = String(m.scheduled_date).slice(0, 10);
      return w === 0 ? sd <= wEnd : sd >= wStart && sd <= wEnd;
    });
    const mJobs = weekMilestones.length;
    const mSheets = weekMilestones.reduce((s, m) => s + toNum(m.estimated_sheets), 0);
    const mImps = weekMilestones.reduce((s, m) => s + toNum(m.estimated_impressions), 0);

    // Spread backlog into week 1 + open pipeline evenly over first 4 weeks
    const weekBacklogJobs = w === 0 ? backlogJobs : 0;
    const weekBacklogSheets = w === 0 ? backlogSheets : 0;
    const weekBacklogImps = w === 0 ? backlogImpressions : 0;
    const pipelineSpread = w < 4 ? pipelineExpectedJobs / Math.min(4, forecastWeeks) : 0;

    weeklyTimeline.push({
      weekStart: wStart,
      kind: 'forecast',
      jobs: Math.round(avgWeeklyJobs + weekBacklogJobs + mJobs + pipelineSpread),
      sheets: Math.round(avgWeeklySheets + weekBacklogSheets + mSheets),
      impressions: Math.round(avgWeeklyImpressions + weekBacklogImps + mImps),
      committedMilestoneImpressions: Math.round(mImps),
    });
  }

  const horizonWeeksFactor = horizonDays / 7;
  const totalMilestoneSheets = milestonesRes.rows.reduce((s, m) => s + toNum(m.estimated_sheets), 0);
  const totalMilestoneImps = milestonesRes.rows.reduce((s, m) => s + toNum(m.estimated_impressions), 0);

  const byJobType: ProductionDemandByType[] = byTypeRes.rows.map(r => {
    const histJobs = Number(r.hist_jobs);
    const histSheets = toNum(r.hist_sheets);
    const histImps = toNum(r.hist_impressions);
    const bJobs = Number(r.backlog_jobs);
    const bSheets = toNum(r.backlog_sheets);
    const bImps = toNum(r.backlog_impressions);
    const rateMultiplier = horizonDays / 90;
    return {
      jobType: r.job_type,
      historicalJobs: histJobs,
      historicalSheets: Math.round(histSheets).toString(),
      historicalImpressions: Math.round(histImps).toString(),
      backlogJobs: bJobs,
      projectedJobsNextHorizon: Math.round(histJobs * rateMultiplier + bJobs),
      projectedSheetsNextHorizon: Math.round(histSheets * rateMultiplier + bSheets).toString(),
      projectedImpressionsNextHorizon: Math.round(histImps * rateMultiplier + bImps).toString(),
    };
  });

  const projectedJobsNextHorizon = Math.round(
    avgWeeklyJobs * horizonWeeksFactor + backlogJobs + milestonesRes.rows.length + pipelineExpectedJobs
  );
  const projectedSheetsNextHorizon = Math.round(
    avgWeeklySheets * horizonWeeksFactor + backlogSheets + totalMilestoneSheets
  );
  const projectedImpressionsNextHorizon = Math.round(
    avgWeeklyImpressions * horizonWeeksFactor + backlogImpressions + totalMilestoneImps
  );

  const materialDemand: ProductionMaterialForecast[] = matRes.rows.map(m => {
    const id = Number(m.id);
    const onHand = toNum(m.on_hand);
    const consumed30 = toNum(m.consumed_30d);
    const dailyRate = consumed30 / 30;
    const runRateDemand = dailyRate * horizonDays;
    const milestoneReq = (milestoneSheetsByItem.get(id) ?? 0) + (milestoneImpsByItem.get(id) ?? 0);
    const totalReq = runRateDemand + milestoneReq;
    const gap = onHand - totalReq;
    const daysCover = dailyRate > 0 ? round1(onHand / dailyRate) : null;
    const status: ProductionMaterialForecast['status'] =
      gap < 0 ? 'shortfall' : gap < toNum(m.reorder_point) ? 'tight' : 'sufficient';
    return {
      itemId: id,
      sku: m.sku,
      name: m.name,
      usageUnit: m.usage_unit,
      onHand: round2(onHand).toString(),
      trailing30dDailyRate: round2(dailyRate).toString(),
      projectedHorizonDemand: round2(runRateDemand).toString(),
      committedMilestoneDemand: round2(milestoneReq).toString(),
      totalProjectedRequired: round2(totalReq).toString(),
      projectedGap: round2(gap).toString(),
      daysCover: daysCover !== null ? daysCover.toFixed(1) : null,
      status,
    };
  });

  return {
    horizonDays,
    quoteConversionRatePct: round1(convRate * 100).toFixed(1),
    summary: {
      historicalWeeklyJobs: round1(avgWeeklyJobs).toFixed(1),
      historicalWeeklyImpressions: Math.round(avgWeeklyImpressions).toString(),
      committedBacklogJobs: backlogJobs,
      committedBacklogImpressions: Math.round(backlogImpressions).toString(),
      pipelineQuotesCount: openQuotesCount,
      pipelineExpectedJobs: pipelineExpectedJobs.toFixed(1),
      scheduledMilestonesCount: milestonesRes.rows.length,
      projectedJobsNextHorizon,
      projectedSheetsNextHorizon: projectedSheetsNextHorizon.toString(),
      projectedImpressionsNextHorizon: projectedImpressionsNextHorizon.toString(),
    },
    byJobType,
    weeklyTimeline,
    materialDemand,
  };
}

// ─── 3. Customer Purchasing Trends ────────────────────────────────────────────

export interface CustomerSegmentSummary {
  segment: string;
  customerCount: number;
  activeBuyers: number;
  totalRevenue: string;
  totalMargin: string;
  marginPct: string;
  revenueSharePct: string;
}

export interface CustomerPurchasingTrendRow {
  customerId: number;
  customerName: string;
  customerType: string;
  invoiceCount: number;
  totalSpend: string;
  totalMargin: string;
  marginPct: string;
  avgOrderValue: string;
  firstOrderDate: string | null;
  lastOrderDate: string | null;
  daysSinceLastOrder: number | null;
  avgReorderDays: number | null;
  recentPeriodSpend: string;
  priorPeriodSpend: string;
  growthPct: string | null;
  trend: 'growing' | 'stable' | 'declining' | 'new' | 'dormant';
}

export interface MonthlyCustomerActivity {
  month: string;
  activeCustomers: number;
  repeatCustomers: number;
  revenue: string;
}

export interface CustomerPurchasingTrends {
  months: number;
  summary: {
    totalActiveCustomers: number;
    buyersInWindow: number;
    repeatBuyerRatePct: string;
    averageOrderValue: string;
    topCustomerConcentrationPct: string;
    growingCount: number;
    decliningOrDormantCount: number;
  };
  bySegment: CustomerSegmentSummary[];
  customers: CustomerPurchasingTrendRow[];
  monthlyActivity: MonthlyCustomerActivity[];
}

export async function getCustomerPurchasingTrends(
  tx: Transaction,
  companyId: number,
  monthsRaw = 12
): Promise<CustomerPurchasingTrends> {
  const months = Math.min(36, Math.max(3, Math.round(monthsRaw || 12)));
  const halfMonths = Math.max(1, Math.floor(months / 2));

  const [custRes, monthlyRes] = await Promise.all([
    tx.query<{
      id: number;
      customer_name: string;
      customer_type: string;
      invoice_count: string;
      total_spend: string;
      total_cost: string;
      first_date: string | null;
      last_date: string | null;
      days_since_last: string | null;
      recent_spend: string;
      prior_spend: string;
    }>(
      `SELECT c.id,
              COALESCE(c.company_name, c.name) AS customer_name,
              c.customer_type,
              COUNT(i.id)::text AS invoice_count,
              COALESCE(SUM(i.total), 0)::text AS total_spend,
              COALESCE(SUM(i.total_cost), 0)::text AS total_cost,
              MIN(i.invoice_date)::text AS first_date,
              MAX(i.invoice_date)::text AS last_date,
              (CURRENT_DATE - MAX(i.invoice_date))::text AS days_since_last,
              COALESCE(SUM(i.total) FILTER (WHERE i.invoice_date >= CURRENT_DATE - ($2::int * 30)), 0)::text AS recent_spend,
              COALESCE(SUM(i.total) FILTER (
                WHERE i.invoice_date < CURRENT_DATE - ($2::int * 30)
                  AND i.invoice_date >= CURRENT_DATE - ($3::int * 30)
              ), 0)::text AS prior_spend
         FROM customers c
         LEFT JOIN invoices i
           ON i.company_id = c.company_id
          AND i.customer_id = c.id
          AND i.status NOT IN ('voided', 'draft')
          AND i.invoice_date >= CURRENT_DATE - ($3::int * 30)
        WHERE c.company_id = $1 AND c.is_active = TRUE
        GROUP BY c.id, c.company_name, c.name, c.customer_type
        ORDER BY COALESCE(SUM(i.total), 0) DESC, c.id ASC`,
      [companyId, halfMonths, months]
    ),
    tx.query<{
      month: string;
      active_customers: string;
      repeat_customers: string;
      revenue: string;
    }>(
      `WITH cust_first AS (
         SELECT customer_id, MIN(invoice_date) AS first_ever
           FROM invoices
          WHERE company_id = $1 AND status NOT IN ('voided', 'draft')
          GROUP BY customer_id
       )
       SELECT TO_CHAR(DATE_TRUNC('month', i.invoice_date), 'YYYY-MM') AS month,
              COUNT(DISTINCT i.customer_id)::text AS active_customers,
              COUNT(DISTINCT i.customer_id) FILTER (WHERE cf.first_ever < DATE_TRUNC('month', i.invoice_date))::text AS repeat_customers,
              COALESCE(SUM(i.total), 0)::text AS revenue
         FROM invoices i
         JOIN cust_first cf ON cf.customer_id = i.customer_id
        WHERE i.company_id = $1 AND i.status NOT IN ('voided', 'draft')
          AND i.invoice_date >= DATE_TRUNC('month', CURRENT_DATE) - ($2::int || ' months')::interval
        GROUP BY 1
        ORDER BY 1 ASC`,
      [companyId, months]
    ),
  ]);

  const customers: CustomerPurchasingTrendRow[] = custRes.rows.map(r => {
    const cnt = Number(r.invoice_count);
    const spend = toNum(r.total_spend);
    const cost = toNum(r.total_cost);
    const margin = spend - cost;
    const marginPct = spend > 0 ? (margin / spend) * 100 : 0;
    const aov = cnt > 0 ? spend / cnt : 0;
    const firstDate = r.first_date ? String(r.first_date).slice(0, 10) : null;
    const lastDate = r.last_date ? String(r.last_date).slice(0, 10) : null;
    const daysSinceLast = r.days_since_last !== null ? Number(r.days_since_last) : null;
    const avgReorderDays =
      cnt > 1 && firstDate && lastDate
        ? Math.max(1, Math.round(daysBetween(firstDate, lastDate) / (cnt - 1)))
        : null;
    const recent = toNum(r.recent_spend);
    const prior = toNum(r.prior_spend);
    const growthPct = prior > 0 ? ((recent - prior) / prior) * 100 : null;

    let trend: CustomerPurchasingTrendRow['trend'] = 'stable';
    if (cnt === 0 || (daysSinceLast !== null && daysSinceLast > 90 && recent === 0)) {
      trend = 'dormant';
    } else if (prior === 0 && recent > 0) {
      trend = 'new';
    } else if (growthPct !== null && growthPct >= 15) {
      trend = 'growing';
    } else if (growthPct !== null && growthPct <= -15) {
      trend = 'declining';
    }

    return {
      customerId: Number(r.id),
      customerName: r.customer_name,
      customerType: r.customer_type,
      invoiceCount: cnt,
      totalSpend: round2(spend).toFixed(2),
      totalMargin: round2(margin).toFixed(2),
      marginPct: round1(marginPct).toFixed(1),
      avgOrderValue: round2(aov).toFixed(2),
      firstOrderDate: firstDate,
      lastOrderDate: lastDate,
      daysSinceLastOrder: daysSinceLast,
      avgReorderDays,
      recentPeriodSpend: round2(recent).toFixed(2),
      priorPeriodSpend: round2(prior).toFixed(2),
      growthPct: growthPct !== null ? round1(growthPct).toFixed(1) : null,
      trend,
    };
  });

  const totalRevenueAll = customers.reduce((s, c) => s + toNum(c.totalSpend), 0);
  const totalInvoicesAll = customers.reduce((s, c) => s + c.invoiceCount, 0);
  const buyers = customers.filter(c => c.invoiceCount > 0);
  const repeatBuyers = buyers.filter(c => c.invoiceCount > 1);
  const topSpend = buyers.length > 0 ? toNum(buyers[0].totalSpend) : 0;

  const segMap = new Map<
    string,
    { customerCount: number; activeBuyers: number; revenue: number; margin: number }
  >();
  for (const c of customers) {
    const cur = segMap.get(c.customerType) || {
      customerCount: 0,
      activeBuyers: 0,
      revenue: 0,
      margin: 0,
    };
    cur.customerCount += 1;
    if (c.invoiceCount > 0) cur.activeBuyers += 1;
    cur.revenue += toNum(c.totalSpend);
    cur.margin += toNum(c.totalMargin);
    segMap.set(c.customerType, cur);
  }

  const bySegment: CustomerSegmentSummary[] = Array.from(segMap.entries())
    .map(([segment, s]) => ({
      segment,
      customerCount: s.customerCount,
      activeBuyers: s.activeBuyers,
      totalRevenue: round2(s.revenue).toFixed(2),
      totalMargin: round2(s.margin).toFixed(2),
      marginPct: (s.revenue > 0 ? round1((s.margin / s.revenue) * 100) : 0).toFixed(1),
      revenueSharePct: (totalRevenueAll > 0 ? round1((s.revenue / totalRevenueAll) * 100) : 0).toFixed(1),
    }))
    .sort((a, b) => toNum(b.totalRevenue) - toNum(a.totalRevenue));

  return {
    months,
    summary: {
      totalActiveCustomers: customers.length,
      buyersInWindow: buyers.length,
      repeatBuyerRatePct: (buyers.length > 0 ? round1((repeatBuyers.length / buyers.length) * 100) : 0).toFixed(1),
      averageOrderValue: (totalInvoicesAll > 0 ? round2(totalRevenueAll / totalInvoicesAll) : 0).toFixed(2),
      topCustomerConcentrationPct: (totalRevenueAll > 0 ? round1((topSpend / totalRevenueAll) * 100) : 0).toFixed(1),
      growingCount: customers.filter(c => c.trend === 'growing' || c.trend === 'new').length,
      decliningOrDormantCount: customers.filter(c => c.trend === 'declining' || c.trend === 'dormant').length,
    },
    bySegment,
    customers,
    monthlyActivity: monthlyRes.rows.map(m => ({
      month: m.month,
      activeCustomers: Number(m.active_customers),
      repeatCustomers: Number(m.repeat_customers),
      revenue: round2(toNum(m.revenue)).toFixed(2),
    })),
  };
}

// ─── 4. Supplier Performance Scoring ──────────────────────────────────────────

export interface SupplierPerformanceRow {
  vendorId: number;
  vendorCode: string | null;
  vendorName: string;
  category: string;
  status: string;
  isPreferred: boolean;
  poCount: number;
  totalPoValue: string;
  totalBilledValue: string;
  openBalance: string;
  overduePoCount: number;
  onTimeDeliveryPct: number | null;
  fulfillmentRatePct: number | null;
  billingAccuracyPct: number | null;
  avgDeliveryDelayDays: number | null;
  anomalyFlags: number;
  overallScore: number | null;
  tier: 'A' | 'B' | 'C' | 'D' | 'Unrated';
}

export interface SupplierPerformanceSummary {
  summary: {
    totalActiveSuppliers: number;
    ratedSuppliers: number;
    averageScore: string | null;
    preferredCount: number;
    atRiskCount: number;
    overduePoCount: number;
  };
  suppliers: SupplierPerformanceRow[];
}

export async function getSupplierPerformance(
  tx: Transaction,
  companyId: number
): Promise<SupplierPerformanceSummary> {
  const [vendorRes, poAggRes, receiptRes, billRes, alertRes] = await Promise.all([
    tx.query<{
      id: number;
      vendor_code: string | null;
      company_name: string;
      name: string;
      vendor_category: string;
      status: string;
      is_preferred: boolean;
      balance: string;
    }>(
      `SELECT id, vendor_code, COALESCE(company_name, name) AS company_name, name,
              COALESCE(vendor_category, 'goods') AS vendor_category,
              COALESCE(status, 'active') AS status,
              COALESCE(is_preferred, FALSE) AS is_preferred,
              COALESCE(balance, 0)::text AS balance
         FROM vendors
        WHERE company_id = $1 AND is_active = TRUE
        ORDER BY is_preferred DESC, company_name ASC`,
      [companyId]
    ),
    tx.query<{
      vendor_id: number;
      po_count: string;
      po_total: string;
      overdue_pos: string;
      ordered_qty: string;
      received_qty: string;
      billed_from_po: string;
    }>(
      `SELECT po.vendor_id,
              COUNT(DISTINCT po.id)::text AS po_count,
              COALESCE(SUM(DISTINCT_PO.total), 0)::text AS po_total,
              COUNT(DISTINCT po.id) FILTER (
                WHERE po.status IN ('open', 'partially_received')
                  AND po.expected_date IS NOT NULL
                  AND po.expected_date < CURRENT_DATE
              )::text AS overdue_pos,
              COALESCE(SUM(pol.quantity), 0)::text AS ordered_qty,
              COALESCE(SUM(pol.received_qty), 0)::text AS received_qty,
              COALESCE(SUM(pol.billed_amount), 0)::text AS billed_from_po
         FROM purchase_orders po
         JOIN (SELECT id, total FROM purchase_orders WHERE company_id = $1) DISTINCT_PO ON DISTINCT_PO.id = po.id
         LEFT JOIN purchase_order_lines pol ON pol.company_id = po.company_id AND pol.purchase_order_id = po.id
        WHERE po.company_id = $1 AND po.status <> 'cancelled'
        GROUP BY po.vendor_id`,
      [companyId]
    ),
    tx.query<{
      vendor_id: number;
      receipt_count: string;
      on_time_count: string;
      avg_delay_days: string | null;
    }>(
      `SELECT gr.vendor_id,
              COUNT(*)::text AS receipt_count,
              COUNT(*) FILTER (WHERE po.expected_date IS NULL OR gr.receipt_date <= po.expected_date)::text AS on_time_count,
              AVG(CASE WHEN po.expected_date IS NOT NULL THEN (gr.receipt_date - po.expected_date) ELSE 0 END)::text AS avg_delay_days
         FROM goods_receipts gr
         JOIN purchase_orders po ON po.company_id = gr.company_id AND po.id = gr.purchase_order_id
        WHERE gr.company_id = $1 AND gr.status = 'received'
        GROUP BY gr.vendor_id`,
      [companyId]
    ),
    tx.query<{
      vendor_id: number;
      bill_count: string;
      billed_total: string;
      overdue_bills: string;
    }>(
      `SELECT vendor_id,
              COUNT(*)::text AS bill_count,
              COALESCE(SUM(total), 0)::text AS billed_total,
              COUNT(*) FILTER (WHERE balance_due > 0 AND due_date < CURRENT_DATE)::text AS overdue_bills
         FROM bills
        WHERE company_id = $1 AND status <> 'voided'
        GROUP BY vendor_id`,
      [companyId]
    ),
    tx.query<{ anomaly_type: string; evidence: any }>(
      `SELECT anomaly_type, evidence
         FROM ai_anomaly_alerts
        WHERE company_id = $1 AND status = 'open'
          AND anomaly_type IN ('duplicate_payment', 'unusual_expense')`,
      [companyId]
    ),
  ]);

  const poMap = new Map(poAggRes.rows.map(r => [Number(r.vendor_id), r]));
  const recMap = new Map(receiptRes.rows.map(r => [Number(r.vendor_id), r]));
  const billMap = new Map(billRes.rows.map(r => [Number(r.vendor_id), r]));

  const alertCountByVendorId = new Map<number, number>();
  const alertCountByName = new Map<string, number>();
  for (const al of alertRes.rows) {
    const examples: any[] = Array.isArray(al.evidence?.examples) ? al.evidence.examples : [];
    for (const ex of examples) {
      if (ex?.vendor_id) {
        const vid = Number(ex.vendor_id);
        alertCountByVendorId.set(vid, (alertCountByVendorId.get(vid) ?? 0) + 1);
      } else if (ex?.vendor) {
        const vname = String(ex.vendor).toLowerCase();
        alertCountByName.set(vname, (alertCountByName.get(vname) ?? 0) + 1);
      }
    }
  }

  const suppliers: SupplierPerformanceRow[] = vendorRes.rows.map(v => {
    const vid = Number(v.id);
    const po = poMap.get(vid);
    const rec = recMap.get(vid);
    const bill = billMap.get(vid);

    const poCount = Number(po?.po_count ?? 0);
    const totalPoValue = toNum(po?.po_total ?? 0);
    const overduePoCount = Number(po?.overdue_pos ?? 0);
    const orderedQty = toNum(po?.ordered_qty ?? 0);
    const receivedQty = toNum(po?.received_qty ?? 0);
    const billedTotal = toNum(bill?.billed_total ?? 0);
    const billCount = Number(bill?.bill_count ?? 0);
    const anomalyFlags =
      (alertCountByVendorId.get(vid) ?? 0) +
      (alertCountByName.get(v.company_name.toLowerCase()) ?? 0);

    const receiptCount = Number(rec?.receipt_count ?? 0);
    const onTimeCount = Number(rec?.on_time_count ?? 0);
    const avgDelay = rec?.avg_delay_days !== null && rec?.avg_delay_days !== undefined
      ? round1(toNum(rec.avg_delay_days))
      : null;

    let onTimeDeliveryPct: number | null = null;
    if (receiptCount > 0 || overduePoCount > 0) {
      const denom = receiptCount + overduePoCount;
      onTimeDeliveryPct = round1((onTimeCount / denom) * 100);
    }

    const fulfillmentRatePct: number | null =
      orderedQty > 0 ? round1(Math.min(100, (receivedQty / orderedQty) * 100)) : null;

    let billingAccuracyPct: number | null = null;
    if (billCount > 0 || poCount > 0) {
      const poBilled = toNum(po?.billed_from_po ?? 0);
      let variancePenalty = 0;
      if (totalPoValue > 0 && poBilled > totalPoValue) {
        variancePenalty = Math.min(40, ((poBilled - totalPoValue) / totalPoValue) * 100);
      }
      const alertPenalty = Math.min(40, anomalyFlags * 15);
      billingAccuracyPct = round1(Math.max(0, 100 - variancePenalty - alertPenalty));
    }

    const hasActivity = poCount > 0 || billCount > 0;
    let overallScore: number | null = null;
    let tier: SupplierPerformanceRow['tier'] = 'Unrated';
    if (hasActivity) {
      const dScore = onTimeDeliveryPct ?? 85;
      const fScore = fulfillmentRatePct ?? 85;
      const bScore = billingAccuracyPct ?? 90;
      overallScore = round1(dScore * 0.4 + fScore * 0.35 + bScore * 0.25);
      if (v.status === 'blocked') overallScore = Math.min(overallScore, 35);
      else if (v.status === 'on_hold') overallScore = Math.min(overallScore, 55);

      tier =
        overallScore >= 85
          ? 'A'
          : overallScore >= 70
          ? 'B'
          : overallScore >= 55
          ? 'C'
          : 'D';
    }

    return {
      vendorId: vid,
      vendorCode: v.vendor_code,
      vendorName: v.company_name,
      category: v.vendor_category,
      status: v.status,
      isPreferred: Boolean(v.is_preferred),
      poCount,
      totalPoValue: round2(totalPoValue).toFixed(2),
      totalBilledValue: round2(billedTotal).toFixed(2),
      openBalance: round2(toNum(v.balance)).toFixed(2),
      overduePoCount,
      onTimeDeliveryPct,
      fulfillmentRatePct,
      billingAccuracyPct,
      avgDeliveryDelayDays: avgDelay,
      anomalyFlags,
      overallScore,
      tier,
    };
  });

  const rated = suppliers.filter(s => s.overallScore !== null);
  const avgScore =
    rated.length > 0
      ? round1(rated.reduce((sum, s) => sum + (s.overallScore ?? 0), 0) / rated.length).toFixed(1)
      : null;

  return {
    summary: {
      totalActiveSuppliers: suppliers.length,
      ratedSuppliers: rated.length,
      averageScore: avgScore,
      preferredCount: suppliers.filter(s => s.isPreferred).length,
      atRiskCount: suppliers.filter(s => s.tier === 'C' || s.tier === 'D' || s.overduePoCount > 0).length,
      overduePoCount: suppliers.reduce((sum, s) => sum + s.overduePoCount, 0),
    },
    suppliers,
  };
}

// ─── 5. Machine Utilisation & Production Efficiency ───────────────────────────

export interface MachineEfficiencyRow {
  machineId: number;
  machineCode: string;
  name: string;
  machineType: string;
  status: string;
  speedPpm: number | null;
  clickCostPerImp: string;
  meterImpressions: number;
  jobsProcessed: number;
  impressionsProcessed: number;
  sheetsProcessed: number;
  activeHours: string;
  availableHours: string;
  downtimeHours: string;
  downtimeEvents: number;
  topDowntimeReason: string | null;
  utilisationPct: string;
  utilisationBasis: 'logged_hours' | 'throughput_capacity';
  availabilityPct: string;
  goodSheets: number;
  spoilageSheets: number;
  materialYieldPct: string;
  qcInspections: number;
  qcPassRatePct: string | null;
  machineRevenue: string;
  machineCost: string;
  revenuePerHour: string;
  oeePct: string;
}

export interface MachineUtilisationSummary {
  lookbackDays: number;
  availableHoursPerMachine: string;
  summary: {
    totalMachines: number;
    activeMachines: number;
    avgUtilisationPct: string;
    avgOeePct: string;
    totalDowntimeHours: string;
    overallMaterialYieldPct: string;
    overallQcPassRatePct: string | null;
    totalImpressionsInWindow: number;
  };
  machines: MachineEfficiencyRow[];
}

export async function getMachineUtilisationAndEfficiency(
  tx: Transaction,
  companyId: number,
  lookbackDaysRaw = 30
): Promise<MachineUtilisationSummary> {
  const lookbackDays = Math.min(365, Math.max(7, Math.round(lookbackDaysRaw || 30)));
  const workingDays = Math.max(1, Math.round(lookbackDays * (5 / 7)));
  const availableHoursPerMachine = workingDays * 8;

  const [machinesRes, jobsRes, opsRes, downRes, qcRes] = await Promise.all([
    tx.query<{
      id: number;
      machine_code: string;
      name: string;
      machine_type: string;
      status: string;
      speed_ppm: number | null;
      click_cost_per_imp: string;
      meter_impressions: string;
    }>(
      `SELECT id, machine_code, name, machine_type, status, speed_ppm,
              COALESCE(click_cost_per_imp, 0)::text AS click_cost_per_imp,
              COALESCE(meter_impressions, 0)::text AS meter_impressions
         FROM printing_machines
        WHERE company_id = $1
        ORDER BY machine_code ASC`,
      [companyId]
    ),
    tx.query<{
      machine_id: number;
      jobs_count: string;
      impressions: string;
      sheets: string;
      revenue: string;
      machine_cost: string;
    }>(
      `SELECT machine_id,
              COUNT(*)::text AS jobs_count,
              COALESCE(SUM(impressions_used), 0)::text AS impressions,
              COALESCE(SUM(sheets_used), 0)::text AS sheets,
              COALESCE(SUM(manual_selling_price), 0)::text AS revenue,
              COALESCE(SUM(actual_machine_cost), 0)::text AS machine_cost
         FROM printing_jobs
        WHERE company_id = $1 AND machine_id IS NOT NULL AND status <> 'cancelled'
          AND job_date >= CURRENT_DATE - $2::int
        GROUP BY machine_id`,
      [companyId, lookbackDays]
    ),
    tx.query<{
      machine_id: number;
      actual_hours: string;
      good_sheets: string;
      spoilage_sheets: string;
      op_machine_cost: string;
    }>(
      `SELECT po.machine_id,
              COALESCE(SUM(
                CASE
                  WHEN po.actual_hours > 0 THEN po.actual_hours
                  WHEN po.started_at IS NOT NULL AND po.completed_at IS NOT NULL
                    THEN EXTRACT(EPOCH FROM (po.completed_at - po.started_at)) / 3600.0
                  ELSE 0
                END
              ), 0)::text AS actual_hours,
              COALESCE(SUM(po.good_sheets), 0)::text AS good_sheets,
              COALESCE(SUM(po.spoilage_sheets), 0)::text AS spoilage_sheets,
              COALESCE(SUM(po.machine_cost), 0)::text AS op_machine_cost
         FROM production_operations po
         JOIN printing_jobs pj ON pj.company_id = po.company_id AND pj.id = po.printing_job_id
        WHERE po.company_id = $1 AND po.machine_id IS NOT NULL
          AND pj.job_date >= CURRENT_DATE - $2::int
        GROUP BY po.machine_id`,
      [companyId, lookbackDays]
    ),
    tx.query<{
      machine_id: number;
      downtime_events: string;
      downtime_minutes: string;
      top_reason: string | null;
    }>(
      `SELECT machine_id,
              COUNT(*)::text AS downtime_events,
              COALESCE(SUM(
                CASE
                  WHEN downtime_minutes IS NOT NULL THEN downtime_minutes
                  WHEN ended_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (ended_at - started_at)) / 60.0)
                  ELSE 0
                END
              ), 0)::text AS downtime_minutes,
              (ARRAY_AGG(COALESCE(reason_code, reason) ORDER BY started_at DESC))[1] AS top_reason
         FROM machine_downtime_events
        WHERE company_id = $1 AND started_at >= NOW() - ($2::int || ' days')::interval
        GROUP BY machine_id`,
      [companyId, lookbackDays]
    ),
    tx.query<{
      machine_id: number;
      inspections: string;
      approved: string;
    }>(
      `SELECT pj.machine_id,
              COUNT(qc.id)::text AS inspections,
              COUNT(qc.id) FILTER (WHERE qc.disposition = 'approved')::text AS approved
         FROM quality_control_inspections qc
         JOIN printing_jobs pj ON pj.company_id = qc.company_id AND pj.id = qc.printing_job_id
        WHERE qc.company_id = $1 AND pj.machine_id IS NOT NULL
          AND qc.inspected_at >= NOW() - ($2::int || ' days')::interval
        GROUP BY pj.machine_id`,
      [companyId, lookbackDays]
    ),
  ]);

  const jobMap = new Map(jobsRes.rows.map(r => [Number(r.machine_id), r]));
  const opMap = new Map(opsRes.rows.map(r => [Number(r.machine_id), r]));
  const downMap = new Map(downRes.rows.map(r => [Number(r.machine_id), r]));
  const qcMap = new Map(qcRes.rows.map(r => [Number(r.machine_id), r]));

  const machines: MachineEfficiencyRow[] = machinesRes.rows.map(m => {
    const mid = Number(m.id);
    const j = jobMap.get(mid);
    const op = opMap.get(mid);
    const dn = downMap.get(mid);
    const qc = qcMap.get(mid);

    const jobsProcessed = Number(j?.jobs_count ?? 0);
    const impressionsProcessed = Math.round(toNum(j?.impressions ?? 0));
    const sheetsProcessed = Math.round(toNum(j?.sheets ?? 0));
    const loggedHours = toNum(op?.actual_hours ?? 0);
    const downtimeHours = toNum(dn?.downtime_minutes ?? 0) / 60;
    const downtimeEvents = Number(dn?.downtime_events ?? 0);

    const speedPpm = m.speed_ppm ? Number(m.speed_ppm) : null;
    // Estimate active hours from throughput if press operators did not record explicit start/end timestamps
    const estimatedRunHours =
      loggedHours > 0
        ? loggedHours
        : speedPpm && speedPpm > 0 && impressionsProcessed > 0
        ? impressionsProcessed / (speedPpm * 60)
        : 0;
    const basis: MachineEfficiencyRow['utilisationBasis'] =
      loggedHours > 0 ? 'logged_hours' : 'throughput_capacity';

    const netAvailable = Math.max(1, availableHoursPerMachine - downtimeHours);
    const utilisationPct = Math.min(100, (estimatedRunHours / availableHoursPerMachine) * 100);
    const availabilityPct = Math.max(0, Math.min(100, (netAvailable / availableHoursPerMachine) * 100));

    const goodSheets = Math.round(toNum(op?.good_sheets ?? sheetsProcessed));
    const spoilageSheets = Math.round(toNum(op?.spoilage_sheets ?? 0));
    const totalProduced = goodSheets + spoilageSheets;
    const materialYieldPct = totalProduced > 0 ? (goodSheets / totalProduced) * 100 : 100;

    const qcInspections = Number(qc?.inspections ?? 0);
    const qcApproved = Number(qc?.approved ?? 0);
    const qcPassRatePct = qcInspections > 0 ? (qcApproved / qcInspections) * 100 : null;

    const qualityFactor = (qcPassRatePct ?? materialYieldPct) / 100;
    const oeePct = (availabilityPct / 100) * (utilisationPct / 100) * qualityFactor * 100;

    const revenue = toNum(j?.revenue ?? 0);
    const clickCost = impressionsProcessed * toNum(m.click_cost_per_imp);
    const recordedMachineCost = Math.max(toNum(j?.machine_cost ?? 0), toNum(op?.op_machine_cost ?? 0));
    const machineCost = recordedMachineCost > 0 ? recordedMachineCost : clickCost;
    const revenuePerHour = estimatedRunHours > 0 ? revenue / estimatedRunHours : 0;

    return {
      machineId: mid,
      machineCode: m.machine_code,
      name: m.name,
      machineType: m.machine_type,
      status: m.status,
      speedPpm,
      clickCostPerImp: toNum(m.click_cost_per_imp).toFixed(4),
      meterImpressions: Number(m.meter_impressions ?? 0),
      jobsProcessed,
      impressionsProcessed,
      sheetsProcessed,
      activeHours: round1(estimatedRunHours).toFixed(1),
      availableHours: availableHoursPerMachine.toFixed(1),
      downtimeHours: round1(downtimeHours).toFixed(1),
      downtimeEvents,
      topDowntimeReason: dn?.top_reason ?? null,
      utilisationPct: round1(utilisationPct).toFixed(1),
      utilisationBasis: basis,
      availabilityPct: round1(availabilityPct).toFixed(1),
      goodSheets,
      spoilageSheets,
      materialYieldPct: round1(materialYieldPct).toFixed(1),
      qcInspections,
      qcPassRatePct: qcPassRatePct !== null ? round1(qcPassRatePct).toFixed(1) : null,
      machineRevenue: round2(revenue).toFixed(2),
      machineCost: round2(machineCost).toFixed(2),
      revenuePerHour: round2(revenuePerHour).toFixed(2),
      oeePct: round1(oeePct).toFixed(1),
    };
  });

  const activeMachines = machines.filter(m => m.status === 'active');
  const avgUtil =
    machines.length > 0
      ? machines.reduce((s, m) => s + toNum(m.utilisationPct), 0) / machines.length
      : 0;
  const avgOee =
    machines.length > 0
      ? machines.reduce((s, m) => s + toNum(m.oeePct), 0) / machines.length
      : 0;
  const totalDowntime = machines.reduce((s, m) => s + toNum(m.downtimeHours), 0);
  const sumGood = machines.reduce((s, m) => s + m.goodSheets, 0);
  const sumSpoil = machines.reduce((s, m) => s + m.spoilageSheets, 0);
  const overallYield = sumGood + sumSpoil > 0 ? (sumGood / (sumGood + sumSpoil)) * 100 : 100;
  const qcTotal = machines.reduce((s, m) => s + m.qcInspections, 0);
  const qcApprovedWeighted = machines.reduce(
    (s, m) => s + (m.qcPassRatePct !== null ? (toNum(m.qcPassRatePct) / 100) * m.qcInspections : 0),
    0
  );

  return {
    lookbackDays,
    availableHoursPerMachine: availableHoursPerMachine.toFixed(1),
    summary: {
      totalMachines: machines.length,
      activeMachines: activeMachines.length,
      avgUtilisationPct: round1(avgUtil).toFixed(1),
      avgOeePct: round1(avgOee).toFixed(1),
      totalDowntimeHours: round1(totalDowntime).toFixed(1),
      overallMaterialYieldPct: round1(overallYield).toFixed(1),
      overallQcPassRatePct: qcTotal > 0 ? round1((qcApprovedWeighted / qcTotal) * 100).toFixed(1) : null,
      totalImpressionsInWindow: machines.reduce((s, m) => s + m.impressionsProcessed, 0),
    },
    machines,
  };
}

// ─── 6. Scenario Modelling for Pricing & Profitability ────────────────────────

export interface PricingScenarioInput {
  lookbackDays?: number;
  priceChangePct?: number;
  volumeChangePct?: number;
  paperCostChangePct?: number;
  tonerCostChangePct?: number;
  labourOverheadChangePct?: number;
  wasteReductionPct?: number;
  targetGrossMarginPct?: number;
  jobTypeFilter?: string;
}

export interface ScenarioSnapshot {
  revenue: string;
  paperCost: string;
  tonerCost: string;
  wasteCost: string;
  labourAndMachineCost: string;
  otherCogs: string;
  totalCogs: string;
  grossProfit: string;
  grossMarginPct: string;
  operatingExpenses: string;
  netOperatingProfit: string;
  netMarginPct: string;
  breakEvenRevenue: string;
  jobCount: number;
}

export interface ScenarioSensitivityCell {
  priceChangePct: number;
  materialCostChangePct: number;
  projectedGrossMarginPct: string;
  projectedNetProfit: string;
}

export interface ScenarioJobTypeBreakdown {
  jobType: string;
  jobCount: number;
  baselineRevenue: string;
  projectedRevenue: string;
  baselineMarginPct: string;
  projectedMarginPct: string;
  belowMarginFloor: boolean;
}

export interface PricingProfitabilityScenarioResult {
  lookbackDays: number;
  minimumMarginFloorPct: string;
  defaultMarkupPct: string;
  inputs: Required<Omit<PricingScenarioInput, 'lookbackDays' | 'jobTypeFilter'>> & {
    jobTypeFilter: string;
  };
  baseline: ScenarioSnapshot;
  projected: ScenarioSnapshot;
  deltas: {
    revenueDelta: string;
    grossProfitDelta: string;
    grossMarginPtsDelta: string;
    netProfitDelta: string;
  };
  requiredPriceChangeForTargetMarginPct: string | null;
  sensitivityMatrix: ScenarioSensitivityCell[];
  byJobType: ScenarioJobTypeBreakdown[];
}

export async function runPricingProfitabilityScenario(
  tx: Transaction,
  companyId: number,
  input: PricingScenarioInput = {}
): Promise<PricingProfitabilityScenarioResult> {
  const lookbackDays = input.lookbackDays !== undefined
    ? Math.min(730, Math.max(0, Math.round(input.lookbackDays)))
    : 365;
  const priceChangePct = Math.min(100, Math.max(-50, toNum(input.priceChangePct, 0)));
  const volumeChangePct = Math.min(200, Math.max(-60, toNum(input.volumeChangePct, 0)));
  const paperCostChangePct = Math.min(150, Math.max(-50, toNum(input.paperCostChangePct, 0)));
  const tonerCostChangePct = Math.min(150, Math.max(-50, toNum(input.tonerCostChangePct, 0)));
  const labourOverheadChangePct = Math.min(100, Math.max(-50, toNum(input.labourOverheadChangePct, 0)));
  const wasteReductionPct = Math.min(90, Math.max(-100, toNum(input.wasteReductionPct, 0)));
  const targetGrossMarginPct = Math.min(90, Math.max(1, toNum(input.targetGrossMarginPct, 35)));
  const jobTypeFilter = (input.jobTypeFilter || 'all').trim();

  const dateFilter = lookbackDays > 0 ? `AND i.invoice_date >= CURRENT_DATE - $2::int` : '';
  const jobDateFilter = lookbackDays > 0 ? `AND pj.job_date >= CURRENT_DATE - $2::int` : '';
  const glDateFilter = lookbackDays > 0 ? `AND jt.txn_date >= CURRENT_DATE - $2::int` : '';
  const params = lookbackDays > 0 ? [companyId, lookbackDays] : [companyId];

  const [invRes, jobRes, jobTypeRes, opexRes, settingsBundle] = await Promise.all([
    tx.query<{ revenue: string; total_cost: string; cnt: string }>(
      `SELECT COALESCE(SUM(i.subtotal), 0)::text AS revenue,
              COALESCE(SUM(i.total_cost), 0)::text AS total_cost,
              COUNT(*)::text AS cnt
         FROM invoices i
        WHERE i.company_id = $1 AND i.status NOT IN ('voided', 'draft') ${dateFilter}`,
      params
    ),
    tx.query<{
      cnt: string;
      revenue: string;
      paper_cost: string;
      toner_cost: string;
      waste_cost: string;
      labour_machine_cost: string;
      extra_cost: string;
    }>(
      `SELECT COUNT(*)::text AS cnt,
              COALESCE(SUM(pj.manual_selling_price), 0)::text AS revenue,
              COALESCE(SUM(pj.paper_cost), 0)::text AS paper_cost,
              COALESCE(SUM(pj.toner_cost), 0)::text AS toner_cost,
              COALESCE(SUM(pj.actual_waste_cost), 0)::text AS waste_cost,
              COALESCE(SUM(pj.actual_labour_cost + pj.actual_machine_cost), 0)::text AS labour_machine_cost,
              COALESCE(SUM(pj.extra_cost), 0)::text AS extra_cost
         FROM printing_jobs pj
        WHERE pj.company_id = $1 AND pj.status <> 'cancelled' ${jobDateFilter}
          ${jobTypeFilter !== 'all' ? `AND pj.job_type = '${jobTypeFilter.replace(/[^a-z_]/g, '')}'` : ''}`,
      params
    ),
    tx.query<{
      job_type: string;
      cnt: string;
      revenue: string;
      paper_cost: string;
      toner_cost: string;
      waste_cost: string;
      labour_machine_cost: string;
      extra_cost: string;
    }>(
      `SELECT pj.job_type,
              COUNT(*)::text AS cnt,
              COALESCE(SUM(pj.manual_selling_price), 0)::text AS revenue,
              COALESCE(SUM(pj.paper_cost), 0)::text AS paper_cost,
              COALESCE(SUM(pj.toner_cost), 0)::text AS toner_cost,
              COALESCE(SUM(pj.actual_waste_cost), 0)::text AS waste_cost,
              COALESCE(SUM(pj.actual_labour_cost + pj.actual_machine_cost), 0)::text AS labour_machine_cost,
              COALESCE(SUM(pj.extra_cost), 0)::text AS extra_cost
         FROM printing_jobs pj
        WHERE pj.company_id = $1 AND pj.status <> 'cancelled' ${jobDateFilter}
        GROUP BY pj.job_type
        ORDER BY COALESCE(SUM(pj.manual_selling_price), 0) DESC`,
      params
    ),
    tx.query<{ opex: string }>(
      `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS opex
         FROM journal_lines jl
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND jt.is_posted = TRUE
          AND a.account_type IN ('Expense', 'OtherExpense') ${glDateFilter}`,
      params
    ),
    readMasterSettingsBundle(tx, companyId),
  ]);

  const settings = settingsBundle.settings;
  const minFloorPct = toNum(settings.pricingRules?.defaultMinimumMarginPct, 15);
  const defaultMarkupPct = toNum(settings.profitMarkups?.defaultGlobalMarkupPct, 35);

  const invRev = toNum(invRes.rows[0]?.revenue);
  const invCost = toNum(invRes.rows[0]?.total_cost);
  const invCnt = Number(invRes.rows[0]?.cnt ?? 0);

  const jRev = toNum(jobRes.rows[0]?.revenue);
  const jPaper = toNum(jobRes.rows[0]?.paper_cost);
  const jToner = toNum(jobRes.rows[0]?.toner_cost);
  const jWaste = toNum(jobRes.rows[0]?.waste_cost);
  const jLabMach = toNum(jobRes.rows[0]?.labour_machine_cost);
  const jExtra = toNum(jobRes.rows[0]?.extra_cost);
  const jCnt = Number(jobRes.rows[0]?.cnt ?? 0);

  // Anchor to authoritative invoice totals for 'all', unless only printing_jobs has data;
  // allocate unlinked non-job COGS (e.g. retail stationery/books) into otherCogs.
  const baseRevenue = jobTypeFilter === 'all' ? Math.max(invRev, jRev) : jRev;
  const baseTotalCogs =
    jobTypeFilter === 'all'
      ? Math.max(invCost, jPaper + jToner + jWaste + jLabMach + jExtra)
      : jPaper + jToner + jWaste + jLabMach + jExtra;
  const knownJobCogs = jPaper + jToner + jWaste + jLabMach + jExtra;
  const baseOtherCogs = Math.max(0, baseTotalCogs - knownJobCogs);
  const baseOpex = toNum(opexRes.rows[0]?.opex);

  function evaluate(
    pChg: number,
    vChg: number,
    paperChg: number,
    tonerChg: number,
    labChg: number,
    wRed: number
  ): ScenarioSnapshot {
    const volMult = 1 + vChg / 100;
    const rev = baseRevenue * (1 + pChg / 100) * volMult;
    const paper = jPaper * (1 + paperChg / 100) * volMult;
    const toner = jToner * (1 + tonerChg / 100) * volMult;
    const waste = jWaste * (1 - wRed / 100) * volMult;
    const labMach = jLabMach * (1 + labChg / 100) * volMult;
    const other = baseOtherCogs * ((1 + (paperChg + tonerChg) / 200)) * volMult;
    const totalCogs = paper + toner + waste + labMach + other;
    const gp = rev - totalCogs;
    const gmPct = rev > 0 ? (gp / rev) * 100 : 0;
    const opex = baseOpex * (1 + labChg / 100);
    const net = gp - opex;
    const netPct = rev > 0 ? (net / rev) * 100 : 0;
    const cmRatio = rev > 0 ? gp / rev : 0;
    const breakEven = cmRatio > 0.001 ? opex / cmRatio : 0;
    return {
      revenue: round2(rev).toFixed(2),
      paperCost: round2(paper).toFixed(2),
      tonerCost: round2(toner).toFixed(2),
      wasteCost: round2(waste).toFixed(2),
      labourAndMachineCost: round2(labMach).toFixed(2),
      otherCogs: round2(other).toFixed(2),
      totalCogs: round2(totalCogs).toFixed(2),
      grossProfit: round2(gp).toFixed(2),
      grossMarginPct: round1(gmPct).toFixed(1),
      operatingExpenses: round2(opex).toFixed(2),
      netOperatingProfit: round2(net).toFixed(2),
      netMarginPct: round1(netPct).toFixed(1),
      breakEvenRevenue: round2(breakEven).toFixed(2),
      jobCount: jobTypeFilter === 'all' ? Math.max(invCnt, jCnt) : jCnt,
    };
  }

  const baseline = evaluate(0, 0, 0, 0, 0, 0);
  const projected = evaluate(
    priceChangePct,
    volumeChangePct,
    paperCostChangePct,
    tonerCostChangePct,
    labourOverheadChangePct,
    wasteReductionPct
  );

  const projCogs = toNum(projected.totalCogs);
  const volMult = 1 + volumeChangePct / 100;
  let requiredPriceChangeForTargetMarginPct: string | null = null;
  if (baseRevenue * volMult > 0 && targetGrossMarginPct < 99) {
    const requiredRev = projCogs / (1 - targetGrossMarginPct / 100);
    const reqPct = (requiredRev / (baseRevenue * volMult) - 1) * 100;
    requiredPriceChangeForTargetMarginPct = round1(reqPct).toFixed(1);
  }

  const priceSteps = [-10, -5, 0, 5, 10];
  const matSteps = [-10, 0, 10, 20];
  const sensitivityMatrix: ScenarioSensitivityCell[] = [];
  for (const ps of priceSteps) {
    for (const ms of matSteps) {
      const cell = evaluate(ps, volumeChangePct, ms, ms, labourOverheadChangePct, wasteReductionPct);
      sensitivityMatrix.push({
        priceChangePct: ps,
        materialCostChangePct: ms,
        projectedGrossMarginPct: cell.grossMarginPct,
        projectedNetProfit: cell.netOperatingProfit,
      });
    }
  }

  const byJobType: ScenarioJobTypeBreakdown[] = jobTypeRes.rows.map(r => {
    const rev = toNum(r.revenue);
    const paper = toNum(r.paper_cost);
    const toner = toNum(r.toner_cost);
    const waste = toNum(r.waste_cost);
    const lab = toNum(r.labour_machine_cost);
    const extra = toNum(r.extra_cost);
    const baseCost = paper + toner + waste + lab + extra;
    const baseMargin = rev > 0 ? ((rev - baseCost) / rev) * 100 : 0;

    const pRev = rev * (1 + priceChangePct / 100) * volMult;
    const pCost =
      (paper * (1 + paperCostChangePct / 100) +
        toner * (1 + tonerCostChangePct / 100) +
        waste * (1 - wasteReductionPct / 100) +
        lab * (1 + labourOverheadChangePct / 100) +
        extra) *
      volMult;
    const pMargin = pRev > 0 ? ((pRev - pCost) / pRev) * 100 : 0;

    return {
      jobType: r.job_type,
      jobCount: Number(r.cnt),
      baselineRevenue: round2(rev).toFixed(2),
      projectedRevenue: round2(pRev).toFixed(2),
      baselineMarginPct: round1(baseMargin).toFixed(1),
      projectedMarginPct: round1(pMargin).toFixed(1),
      belowMarginFloor: pRev > 0 && pMargin < minFloorPct,
    };
  });

  return {
    lookbackDays,
    minimumMarginFloorPct: round1(minFloorPct).toFixed(1),
    defaultMarkupPct: round1(defaultMarkupPct).toFixed(1),
    inputs: {
      priceChangePct,
      volumeChangePct,
      paperCostChangePct,
      tonerCostChangePct,
      labourOverheadChangePct,
      wasteReductionPct,
      targetGrossMarginPct,
      jobTypeFilter,
    },
    baseline,
    projected,
    deltas: {
      revenueDelta: round2(toNum(projected.revenue) - toNum(baseline.revenue)).toFixed(2),
      grossProfitDelta: round2(toNum(projected.grossProfit) - toNum(baseline.grossProfit)).toFixed(2),
      grossMarginPtsDelta: round1(
        toNum(projected.grossMarginPct) - toNum(baseline.grossMarginPct)
      ).toFixed(1),
      netProfitDelta: round2(
        toNum(projected.netOperatingProfit) - toNum(baseline.netOperatingProfit)
      ).toFixed(2),
    },
    requiredPriceChangeForTargetMarginPct,
    sensitivityMatrix,
    byJobType,
  };
}
