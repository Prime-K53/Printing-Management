import { Transaction } from '@electric-sql/pglite';
import {
  formatDecimal2,
  formatDecimal4,
  parseDecimal4,
  roundDivHalfUp,
  SCALE4,
  toMoneyNumber,
} from '../../shared/decimal.ts';
import {
  applyPercent4,
  buildMonthlySalesForecast,
  computeChangeMetric,
  computePctString,
  diffDaysSigned,
  PeriodChangeMetric,
  resolveDueDateAgingBucket,
  resolveReportingPeriod,
  ResolvedReportingPeriod,
} from '../../shared/managementMath.ts';
import { AccountingError } from './accountingEngine.ts';
import type { CompanyRole } from '../permissions.ts';
import { writeAuditLog } from '../audit.ts';
import { getBalanceSheet, getProfitAndLoss } from './financialReports.ts';
import { getBudgetVsActualReport } from './financialManagementService.ts';
import { getFifoSubledgerValuation } from './fifoLotService.ts';
import { getCashFlowForecast, CashFlowForecast } from './biForecastingService.ts';
import {
  detectAnomalies,
  listAnomalyAlerts,
  setAnomalyStatus,
} from './aiService.ts';
import { runPredictiveChecks } from './predictiveService.ts';

export interface BranchScopeInput {
  allowedBranchIds: number[] | null;
  branchIdParam?: string | number | null;
}

export interface ResolvedBranchScope {
  /** null means all company data (unrestricted HQ) */
  mode: 'all' | 'head_office' | 'single' | 'subset';
  branchIds: number[] | null;
  selectedBranchId: number | null;
  isRestricted: boolean;
}

export function resolveBranchScope(input: BranchScopeInput): ResolvedBranchScope {
  const allowed = Array.isArray(input.allowedBranchIds) ? input.allowedBranchIds : null;
  const isRestricted = allowed !== null;
  const raw =
    input.branchIdParam === undefined || input.branchIdParam === null
      ? ''
      : String(input.branchIdParam).trim();

  if (!raw || raw === 'all') {
    if (isRestricted) {
      return {
        mode: 'subset',
        branchIds: allowed,
        selectedBranchId: null,
        isRestricted: true,
      };
    }
    return { mode: 'all', branchIds: null, selectedBranchId: null, isRestricted: false };
  }

  if (raw === 'head_office' || raw === 'hq' || raw === '0') {
    if (isRestricted) {
      throw new AccountingError(
        403,
        'Restricted branch users cannot access Head Office consolidated data.',
        'BRANCH_FORBIDDEN'
      );
    }
    return { mode: 'head_office', branchIds: [], selectedBranchId: null, isRestricted: false };
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AccountingError(400, 'Invalid branchId filter parameter.', 'INVALID_BRANCH_ID');
  }
  if (isRestricted && !allowed.includes(parsed)) {
    throw new AccountingError(
      403,
      `Access denied to branch ${parsed}.`,
      'BRANCH_FORBIDDEN'
    );
  }
  return { mode: 'single', branchIds: [parsed], selectedBranchId: parsed, isRestricted };
}

function buildBranchSqlClause(
  col: string,
  scope: ResolvedBranchScope,
  startIdx: number
): { clause: string; params: unknown[] } {
  if (scope.mode === 'all') return { clause: '', params: [] };
  if (scope.mode === 'head_office') return { clause: ` AND ${col} IS NULL`, params: [] };
  if (scope.mode === 'single' && scope.selectedBranchId !== null) {
    return { clause: ` AND ${col} = $${startIdx}`, params: [scope.selectedBranchId] };
  }
  if (scope.branchIds && scope.branchIds.length === 0) {
    return { clause: ' AND FALSE', params: [] };
  }
  return { clause: ` AND ${col} = ANY($${startIdx}::bigint[])`, params: [scope.branchIds] };
}

async function getDbTodayIso(tx: Transaction): Promise<string> {
  const res = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::text AS today`);
  return String(res.rows[0]?.today || new Date().toISOString().slice(0, 10)).slice(0, 10);
}

async function getCompanyFiscalStartMonth(tx: Transaction, companyId: number): Promise<number> {
  const res = await tx.query<{ fy_start: number | null }>(
    `SELECT fiscal_year_start_month::int AS fy_start
       FROM companies
      WHERE id = $1
      LIMIT 1`,
    [companyId]
  ).catch(() => ({ rows: [] as Array<{ fy_start: number | null }> }));
  const m = Number(res.rows[0]?.fy_start ?? 1);
  return m >= 1 && m <= 12 ? m : 1;
}

export interface AccessibleBranchOption {
  id: number | null;
  code: string;
  name: string;
  customerName: string | null;
  isHeadOffice: boolean;
}

export async function listAccessibleBranches(
  tx: Transaction,
  companyId: number,
  allowedBranchIds: number[] | null
): Promise<AccessibleBranchOption[]> {
  const restricted = Array.isArray(allowedBranchIds);
  if (restricted && allowedBranchIds.length === 0) {
    return [];
  }
  const params: unknown[] = [companyId];
  let whereExtra = '';
  if (restricted) {
    whereExtra = ` AND cb.id = ANY($2::bigint[])`;
    params.push(allowedBranchIds);
  }
  const res = await tx.query<{
    id: number;
    branch_code: string | null;
    branch_name: string;
    customer_name: string | null;
  }>(
    `SELECT cb.id, cb.branch_code, cb.branch_name,
            COALESCE(c.company_name, c.name) AS customer_name
       FROM customer_branches cb
       LEFT JOIN customers c ON c.company_id = cb.company_id AND c.id = cb.customer_id
      WHERE cb.company_id = $1${whereExtra}
      ORDER BY cb.branch_name ASC, cb.id ASC`,
    params
  );

  const items: AccessibleBranchOption[] = [];
  if (!restricted) {
    items.push({
      id: null,
      code: 'HQ',
      name: 'Head Office (Unassigned)',
      customerName: null,
      isHeadOffice: true,
    });
  }
  for (const r of res.rows) {
    items.push({
      id: Number(r.id),
      code: r.branch_code || `BR-${r.id}`,
      name: r.branch_name,
      customerName: r.customer_name,
      isHeadOffice: false,
    });
  }
  return items;
}

function classifyLiquidAccount(account: {
  bankKind: string | null;
  detailType: string | null;
  name: string;
}): 'cash' | 'bank' | 'mobile_money' | 'credit_card' {
  const bk = (account.bankKind || '').toLowerCase();
  const dt = (account.detailType || '').toLowerCase();
  const nm = account.name.toLowerCase();
  if (bk === 'mobile_money' || dt === 'mobile_money' || /airtel|mpamba|mobile money|m-pesa/.test(nm)) {
    return 'mobile_money';
  }
  if (bk === 'cash' || dt === 'cash_on_hand' || /\bcash\b|petty cash|till/.test(nm)) {
    return 'cash';
  }
  if (bk === 'credit_card') return 'credit_card';
  return 'bank';
}

function p4(v: string | number | null | undefined): bigint {
  if (v === null || v === undefined || v === '') return 0n;
  try {
    return parseDecimal4(v);
  } catch {
    return 0n;
  }
}

// ─── PHASE B: Executive Management Dashboard ────────────────────────────────

export type KpiProvenance = 'actual' | 'calculated' | 'estimated';

export interface ExecutiveKpiCard extends PeriodChangeMetric {
  key: string;
  label: string;
  unit: 'currency' | 'percent' | 'count' | 'unit';
  provenance: KpiProvenance;
  sourceLabel: string;
  drilldownRoute: string;
  periodLabel: string;
  hint?: string;
}

export interface ExecutiveManagementSummary {
  period: ResolvedReportingPeriod;
  scope: {
    mode: ResolvedBranchScope['mode'];
    selectedBranchId: number | null;
    isBranchRestricted: boolean;
    companyWideGlVisible: boolean;
    basis: 'accrual';
    note: string;
  };
  financialBasisDistinction: {
    accrualRevenue: string;
    accrualRevenueNumber: number;
    cashReceivedInPeriod: string;
    cashReceivedInPeriodNumber: number;
    accrualNetProfit: string;
    accrualNetProfitNumber: number;
    receivablesBalance: string;
    receivablesBalanceNumber: number;
    availableCashAndBank: string;
    availableCashAndBankNumber: number;
    customerAdvancesLiability: string;
    customerAdvancesLiabilityNumber: number;
    fifoInventoryValue: string;
    fifoInventoryValueNumber: number;
  };
  liquidBalances: {
    cash: string;
    cashNumber: number;
    bank: string;
    bankNumber: number;
    mobileMoney: string;
    mobileMoneyNumber: number;
    total: string;
    totalNumber: number;
    accounts: Array<{
      id: number;
      code: string;
      name: string;
      bucket: 'cash' | 'bank' | 'mobile_money' | 'credit_card';
      balance: string;
      balanceNumber: number;
    }>;
  };
  financialKpis: ExecutiveKpiCard[];
  operationalKpis: ExecutiveKpiCard[];
  glReconciliationOk: boolean;
  glReconciliationDiff: string;
}

export async function getExecutiveManagementSummary(
  tx: Transaction,
  companyId: number,
  options: {
    preset?: string;
    startDate?: string;
    endDate?: string;
    allowedBranchIds: number[] | null;
    branchIdParam?: string | number | null;
  }
): Promise<ExecutiveManagementSummary> {
  const scope = resolveBranchScope({
    allowedBranchIds: options.allowedBranchIds,
    branchIdParam: options.branchIdParam,
  });
  const today = await getDbTodayIso(tx);
  const fyStartMonth = await getCompanyFiscalStartMonth(tx, companyId);
  const period = resolveReportingPeriod({
    preset: options.preset,
    todayIso: today,
    startDate: options.startDate,
    endDate: options.endDate,
    fiscalYearStartMonth: fyStartMonth,
  });

  const companyWideGlVisible = scope.mode === 'all';
  const invBranch = buildBranchSqlClause('branch_id', scope, 4);
  const payBranch = buildBranchSqlClause('branch_id', scope, 4);
  const jobBranch = buildBranchSqlClause('branch_id', scope, 4);
  const soBranch = buildBranchSqlClause('branch_id', scope, 4);
  const dnBranch = buildBranchSqlClause('branch_id', scope, 2);
  const qtBranch = buildBranchSqlClause('branch_id', scope, 4);
  const advBranch = buildBranchSqlClause('receiving_branch_id', scope, 2);
  const invOpenBranch = buildBranchSqlClause('branch_id', scope, 2);

  // Authoritative GL reports for company-wide view; branch-scoped subledger view when filtered by branch.
  const [
    currPnl,
    prevPnl,
    bs,
    bankAccRes,
    advRes,
    cashRecCurr,
    cashRecPrev,
    branchRevCurr,
    branchRevPrev,
    arOpenRes,
    apOpenRes,
    fifo,
    ordersCurr,
    ordersPrev,
    ordersAwaitingProd,
    jobsInProd,
    jobsReadyAwaitingDeliv,
    openDeliveries,
    quotesCurr,
    quotesPrev,
    pendingPos,
    stockShortages,
    wastageCurr,
    wastagePrev,
    openAlertsRes,
    openDisputesRes,
  ] = await Promise.all([
    companyWideGlVisible
      ? getProfitAndLoss(tx, companyId, { startDate: period.startDate, endDate: period.endDate, basis: 'accrual' })
      : Promise.resolve(null),
    companyWideGlVisible
      ? getProfitAndLoss(tx, companyId, { startDate: period.prevStartDate, endDate: period.prevEndDate, basis: 'accrual' })
      : Promise.resolve(null),
    companyWideGlVisible
      ? getBalanceSheet(tx, companyId, { asOfDate: period.endDate, basis: 'accrual' })
      : Promise.resolve(null),
    tx.query<{ id: number; code: string | null; name: string; detail_type: string; bank_kind: string | null; balance: string }>(
      `SELECT id, code, name, detail_type, bank_kind, COALESCE(balance, 0)::NUMERIC(19,4)::text AS balance
         FROM accounts
        WHERE company_id = $1 AND is_active = TRUE AND account_type = 'Bank'
        ORDER BY code ASC NULLS LAST, id ASC`,
      [companyId]
    ),
    tx.query<{ unallocated: string; received: string; allocated: string; refunded: string }>(
      `SELECT COALESCE(SUM(GREATEST(amount - allocated_amount - refunded_amount, 0)), 0)::NUMERIC(19,4)::text AS unallocated,
              COALESCE(SUM(amount), 0)::NUMERIC(19,4)::text AS received,
              COALESCE(SUM(allocated_amount), 0)::NUMERIC(19,4)::text AS allocated,
              COALESCE(SUM(refunded_amount), 0)::NUMERIC(19,4)::text AS refunded
         FROM customer_advances
        WHERE company_id = $1
          AND status NOT IN ('refunded', 'reversed')${advBranch.clause}`,
      [companyId, ...advBranch.params]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount), 0)::NUMERIC(19,4)::text AS total
         FROM payments
        WHERE company_id = $1 AND is_voided = FALSE
          AND payment_date BETWEEN $2::date AND $3::date${payBranch.clause}`,
      [companyId, period.startDate, period.endDate, ...payBranch.params]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount), 0)::NUMERIC(19,4)::text AS total
         FROM payments
        WHERE company_id = $1 AND is_voided = FALSE
          AND payment_date BETWEEN $2::date AND $3::date${payBranch.clause}`,
      [companyId, period.prevStartDate, period.prevEndDate, ...payBranch.params]
    ),
    tx.query<{ rev: string; cogs: string }>(
      `SELECT COALESCE(SUM(subtotal), 0)::NUMERIC(19,4)::text AS rev,
              COALESCE(SUM(total_cost), 0)::NUMERIC(19,4)::text AS cogs
         FROM invoices
        WHERE company_id = $1 AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
          AND invoice_date BETWEEN $2::date AND $3::date${invBranch.clause}`,
      [companyId, period.startDate, period.endDate, ...invBranch.params]
    ),
    tx.query<{ rev: string; cogs: string }>(
      `SELECT COALESCE(SUM(subtotal), 0)::NUMERIC(19,4)::text AS rev,
              COALESCE(SUM(total_cost), 0)::NUMERIC(19,4)::text AS cogs
         FROM invoices
        WHERE company_id = $1 AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
          AND invoice_date BETWEEN $2::date AND $3::date${invBranch.clause}`,
      [companyId, period.prevStartDate, period.prevEndDate, ...invBranch.params]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(balance_due), 0)::NUMERIC(19,4)::text AS total
         FROM invoices
        WHERE company_id = $1 AND balance_due > 0
          AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')${invOpenBranch.clause}`,
      [companyId, ...invOpenBranch.params]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(balance_due), 0)::NUMERIC(19,4)::text AS total
         FROM bills
        WHERE company_id = $1 AND balance_due > 0
          AND status NOT IN ('voided', 'paid')`,
      [companyId]
    ),
    getFifoSubledgerValuation(tx, companyId),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM sales_orders
        WHERE company_id = $1 AND status <> 'cancelled'
          AND order_date BETWEEN $2::date AND $3::date${soBranch.clause}`,
      [companyId, period.startDate, period.endDate, ...soBranch.params]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM sales_orders
        WHERE company_id = $1 AND status <> 'cancelled'
          AND order_date BETWEEN $2::date AND $3::date${soBranch.clause}`,
      [companyId, period.prevStartDate, period.prevEndDate, ...soBranch.params]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM sales_orders
        WHERE company_id = $1 AND status IN ('confirmed', 'partially_fulfilled')${soBranch.clause.replace(/\$4/g, '$2')}`,
      [companyId, ...soBranch.params]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM printing_jobs
        WHERE company_id = $1 AND status IN ('queued', 'in_production', 'finishing', 'qc_pending')${invOpenBranch.clause}`,
      [companyId, ...invOpenBranch.params]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM printing_jobs
        WHERE company_id = $1 AND status = 'ready'${invOpenBranch.clause}`,
      [companyId, ...invOpenBranch.params]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM delivery_notes
        WHERE company_id = $1 AND status IN ('prepared', 'in_transit', 'partial')${dnBranch.clause}`,
      [companyId, ...dnBranch.params]
    ),
    tx.query<{ total: string; open_cnt: string; converted_cnt: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE status IN ('draft', 'sent', 'accepted'))::text AS open_cnt,
              COUNT(*) FILTER (WHERE status = 'converted')::text AS converted_cnt
         FROM quotes
        WHERE company_id = $1
          AND created_at::date BETWEEN $2::date AND $3::date${qtBranch.clause}`,
      [companyId, period.startDate, period.endDate, ...qtBranch.params]
    ),
    tx.query<{ total: string; converted_cnt: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE status = 'converted')::text AS converted_cnt
         FROM quotes
        WHERE company_id = $1
          AND created_at::date BETWEEN $2::date AND $3::date${qtBranch.clause}`,
      [companyId, period.prevStartDate, period.prevEndDate, ...qtBranch.params]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM purchase_orders
        WHERE company_id = $1 AND status IN ('open', 'partially_received')`,
      [companyId]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM inventory_items
        WHERE company_id = $1 AND is_active = TRUE
          AND item_type <> 'printing_service'
          AND reorder_point > 0
          AND GREATEST(on_hand - COALESCE(reserved_qty, 0), 0) <= reorder_point`,
      [companyId]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(actual_waste_cost), 0)::NUMERIC(19,4)::text AS total
         FROM printing_jobs
        WHERE company_id = $1 AND status <> 'cancelled'
          AND job_date BETWEEN $2::date AND $3::date${jobBranch.clause}`,
      [companyId, period.startDate, period.endDate, ...jobBranch.params]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(actual_waste_cost), 0)::NUMERIC(19,4)::text AS total
         FROM printing_jobs
        WHERE company_id = $1 AND status <> 'cancelled'
          AND job_date BETWEEN $2::date AND $3::date${jobBranch.clause}`,
      [companyId, period.prevStartDate, period.prevEndDate, ...jobBranch.params]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM ai_anomaly_alerts
        WHERE company_id = $1 AND status IN ('open', 'acknowledged')`,
      [companyId]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM delivery_disputes
        WHERE company_id = $1 AND status IN ('open', 'investigating')`,
      [companyId]
    ),
  ]);

  // Liquid balances split cleanly into Cash / Bank / Mobile Money
  let cashBal4 = 0n;
  let bankBal4 = 0n;
  let mobileBal4 = 0n;
  const liquidAccounts = bankAccRes.rows.map(r => {
    const b4 = p4(r.balance);
    const bucket = classifyLiquidAccount({
      bankKind: r.bank_kind,
      detailType: r.detail_type,
      name: r.name,
    });
    if (bucket === 'cash') cashBal4 += b4;
    else if (bucket === 'mobile_money') mobileBal4 += b4;
    else if (bucket === 'bank') bankBal4 += b4;
    return {
      id: Number(r.id),
      code: r.code || '',
      name: r.name,
      bucket,
      balance: formatDecimal4(b4),
      balanceNumber: toMoneyNumber(b4),
    };
  });
  const totalLiquid4 = cashBal4 + bankBal4 + mobileBal4;

  // Authoritative revenue / COGS / OPEX / profit
  const revCurr4 = companyWideGlVisible
    ? p4(currPnl?.totals.totalIncome)
    : p4(branchRevCurr.rows[0]?.rev);
  const revPrev4 = companyWideGlVisible
    ? p4(prevPnl?.totals.totalIncome)
    : p4(branchRevPrev.rows[0]?.rev);
  const cogsCurr4 = companyWideGlVisible
    ? p4(currPnl?.totals.totalCogs)
    : p4(branchRevCurr.rows[0]?.cogs);
  const cogsPrev4 = companyWideGlVisible
    ? p4(prevPnl?.totals.totalCogs)
    : p4(branchRevPrev.rows[0]?.cogs);
  const gpCurr4 = revCurr4 - cogsCurr4;
  const gpPrev4 = revPrev4 - cogsPrev4;
  const gmCurrStr = computePctString(gpCurr4, revCurr4) ?? '0.00';
  const gmPrevStr = computePctString(gpPrev4, revPrev4) ?? '0.00';
  const gmCurr4 = p4(gmCurrStr);
  const gmPrev4 = p4(gmPrevStr);

  const opexCurr4 = companyWideGlVisible ? p4(currPnl?.totals.totalOperatingExpenses) : 0n;
  const opexPrev4 = companyWideGlVisible ? p4(prevPnl?.totals.totalOperatingExpenses) : 0n;
  const opProfitCurr4 = companyWideGlVisible ? p4(currPnl?.totals.netOperatingIncome) : gpCurr4;
  const opProfitPrev4 = companyWideGlVisible ? p4(prevPnl?.totals.netOperatingIncome) : gpPrev4;
  const netProfitCurr4 = companyWideGlVisible ? p4(currPnl?.totals.netIncome) : gpCurr4;
  const netProfitPrev4 = companyWideGlVisible ? p4(prevPnl?.totals.netIncome) : gpPrev4;

  const cashRecCurr4 = p4(cashRecCurr.rows[0]?.total);
  const cashRecPrev4 = p4(cashRecPrev.rows[0]?.total);
  const ar4 = p4(arOpenRes.rows[0]?.total);
  const ap4 = p4(apOpenRes.rows[0]?.total);
  const adv4 = p4(advRes.rows[0]?.unallocated);
  const advReceived4 = p4(advRes.rows[0]?.received);
  const advAllocated4 = p4(advRes.rows[0]?.allocated);
  const advRefunded4 = p4(advRes.rows[0]?.refunded);
  const fifoVal4 = p4(fifo.totalSubledgerValue);
  const workingCap4 = bs
    ? p4(bs.totals.totalCurrentAssets) - p4(bs.totals.totalCurrentLiabilities)
    : 0n;

  const glRevenue4 = p4(currPnl?.totals.totalIncome);
  const invoiceSubtotalCurr4 = p4(branchRevCurr.rows[0]?.rev);
  const glReconDiff4 = companyWideGlVisible ? glRevenue4 - invoiceSubtotalCurr4 : 0n;

  const financialKpis: ExecutiveKpiCard[] = [
    {
      key: 'total_revenue',
      label: companyWideGlVisible ? 'Total Revenue (GL)' : 'Branch Revenue (Posted)',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: companyWideGlVisible ? 'General Ledger (4xxx Accrual)' : 'Posted Branch Invoices (Subtotal)',
      drilldownRoute: '#/workspace/invoices',
      periodLabel: period.label,
      ...computeChangeMetric(revCurr4, revPrev4),
    },
    {
      key: 'cogs',
      label: 'Cost of Goods Sold',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: companyWideGlVisible ? 'General Ledger (5xxx COGS)' : 'Branch Invoice Costs',
      drilldownRoute: '#/workspace/reports',
      periodLabel: period.label,
      ...computeChangeMetric(cogsCurr4, cogsPrev4),
    },
    {
      key: 'gross_profit',
      label: 'Gross Profit',
      unit: 'currency',
      provenance: 'calculated',
      sourceLabel: 'Revenue minus COGS',
      drilldownRoute: '#/workspace/reports',
      periodLabel: period.label,
      ...computeChangeMetric(gpCurr4, gpPrev4),
    },
    {
      key: 'gross_margin',
      label: 'Gross Profit Margin',
      unit: 'percent',
      provenance: 'calculated',
      sourceLabel: 'Gross Profit / Revenue',
      drilldownRoute: '#/workspace/reports',
      periodLabel: period.label,
      ...computeChangeMetric(gmCurr4, gmPrev4),
    },
    ...(companyWideGlVisible
      ? [
          {
            key: 'operating_expenses',
            label: 'Operating Expenses',
            unit: 'currency' as const,
            provenance: 'actual' as const,
            sourceLabel: 'General Ledger (6xxx Expenses)',
            drilldownRoute: '#/workspace/expenses',
            periodLabel: period.label,
            ...computeChangeMetric(opexCurr4, opexPrev4),
          },
          {
            key: 'operating_profit',
            label: 'Operating Profit',
            unit: 'currency' as const,
            provenance: 'calculated' as const,
            sourceLabel: 'Gross Profit minus Operating Expenses',
            drilldownRoute: '#/workspace/reports',
            periodLabel: period.label,
            ...computeChangeMetric(opProfitCurr4, opProfitPrev4),
          },
          {
            key: 'net_profit',
            label: 'Net Profit',
            unit: 'currency' as const,
            provenance: 'calculated' as const,
            sourceLabel: 'GL Profit & Loss (Accrual)',
            drilldownRoute: '#/workspace/reports',
            periodLabel: period.label,
            ...computeChangeMetric(netProfitCurr4, netProfitPrev4),
          },
          {
            key: 'working_capital',
            label: 'Working Capital',
            unit: 'currency' as const,
            provenance: 'calculated' as const,
            sourceLabel: 'Current Assets minus Current Liabilities',
            drilldownRoute: '#/workspace/reports',
            periodLabel: `As of ${period.endDate}`,
            ...computeChangeMetric(workingCap4, workingCap4),
          },
        ]
      : []),
    {
      key: 'cash_and_bank',
      label: 'Cash & Bank Balances',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: 'Active Cash & Bank GL Accounts',
      drilldownRoute: '#/workspace/accounts',
      periodLabel: `As of ${today}`,
      ...computeChangeMetric(cashBal4 + bankBal4, cashBal4 + bankBal4),
      hint: `Cash ${formatDecimal2(cashBal4)} · Bank ${formatDecimal2(bankBal4)}`,
    },
    {
      key: 'mobile_money',
      label: 'Mobile Money Balances',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: 'Airtel Money / TNM Mpamba GL Accounts',
      drilldownRoute: '#/workspace/accounts',
      periodLabel: `As of ${today}`,
      ...computeChangeMetric(mobileBal4, mobileBal4),
    },
    {
      key: 'cash_received',
      label: 'Cash Received (Not Revenue)',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: 'Posted Customer Payments',
      drilldownRoute: '#/workspace/payments',
      periodLabel: period.label,
      ...computeChangeMetric(cashRecCurr4, cashRecPrev4),
    },
    {
      key: 'accounts_receivable',
      label: 'Accounts Receivable',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: 'Open Posted Invoices (Excl. Void/Draft)',
      drilldownRoute: '#/workspace/invoices',
      periodLabel: `As of ${today}`,
      ...computeChangeMetric(ar4, ar4),
    },
    ...(companyWideGlVisible
      ? [
          {
            key: 'accounts_payable',
            label: 'Accounts Payable',
            unit: 'currency' as const,
            provenance: 'actual' as const,
            sourceLabel: 'Open Supplier Bills',
            drilldownRoute: '#/workspace/bills',
            periodLabel: `As of ${today}`,
            ...computeChangeMetric(ap4, ap4),
          },
        ]
      : []),
    {
      key: 'customer_advances',
      label: 'Unallocated Advances (2320)',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: 'Unallocated Deposits (Account 2320)',
      drilldownRoute: '#/workspace/customer-advances',
      periodLabel: `As of ${today}`,
      ...computeChangeMetric(adv4, adv4),
      hint: `Unearned liability (excluded from revenue) — of ${formatDecimal2(advReceived4)} received · ${formatDecimal2(advAllocated4)} allocated${advRefunded4 > 0n ? ` · ${formatDecimal2(advRefunded4)} refunded` : ''}`,
    },
    {
      key: 'inventory_valuation',
      label: 'Inventory Valuation (FIFO)',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: 'FIFO Lot Subledger',
      drilldownRoute: '#/workspace/inventory',
      periodLabel: `As of ${today}`,
      ...computeChangeMetric(fifoVal4, fifoVal4),
      hint: fifo.isReconciled ? 'Reconciled with GL' : `Subledger/GL variance ${fifo.varianceAmount}`,
    },
  ];

  const qtTotalCurr = Number(quotesCurr.rows[0]?.total ?? 0);
  const qtConvCurr = Number(quotesCurr.rows[0]?.converted_cnt ?? 0);
  const qtTotalPrev = Number(quotesPrev.rows[0]?.total ?? 0);
  const qtConvPrev = Number(quotesPrev.rows[0]?.converted_cnt ?? 0);
  const convRateCurr4 = qtTotalCurr > 0 ? roundDivHalfUp(BigInt(qtConvCurr) * 100n * SCALE4, BigInt(qtTotalCurr)) : 0n;
  const convRatePrev4 = qtTotalPrev > 0 ? roundDivHalfUp(BigInt(qtConvPrev) * 100n * SCALE4, BigInt(qtTotalPrev)) : 0n;

  const wastageCurr4 = p4(wastageCurr.rows[0]?.total);
  const wastagePrev4 = p4(wastagePrev.rows[0]?.total);

  const countMetric = (curr: number, prev: number) =>
    computeChangeMetric(BigInt(curr) * SCALE4, BigInt(prev) * SCALE4);

  const openExceptionsCount = Number(openAlertsRes.rows[0]?.cnt ?? 0) + Number(openDisputesRes.rows[0]?.cnt ?? 0);

  const operationalKpis: ExecutiveKpiCard[] = [
    {
      key: 'orders_received',
      label: 'Orders Received',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Sales Orders (Excl. Cancelled)',
      drilldownRoute: '#/workspace/invoices',
      periodLabel: period.label,
      ...countMetric(Number(ordersCurr.rows[0]?.cnt ?? 0), Number(ordersPrev.rows[0]?.cnt ?? 0)),
    },
    {
      key: 'orders_awaiting_production',
      label: 'Orders Awaiting Production',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Confirmed / Partial Sales Orders',
      drilldownRoute: '#/workspace/printing',
      periodLabel: `As of ${today}`,
      ...countMetric(Number(ordersAwaitingProd.rows[0]?.cnt ?? 0), Number(ordersAwaitingProd.rows[0]?.cnt ?? 0)),
    },
    {
      key: 'jobs_in_production',
      label: 'Jobs in Production',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Queued, Running, Finishing, QC',
      drilldownRoute: '#/workspace/printing',
      periodLabel: `As of ${today}`,
      ...countMetric(Number(jobsInProd.rows[0]?.cnt ?? 0), Number(jobsInProd.rows[0]?.cnt ?? 0)),
    },
    {
      key: 'jobs_awaiting_delivery',
      label: 'Completed Awaiting Delivery',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Printing Jobs (Ready)',
      drilldownRoute: '#/workspace/printing',
      periodLabel: `As of ${today}`,
      ...countMetric(Number(jobsReadyAwaitingDeliv.rows[0]?.cnt ?? 0), Number(jobsReadyAwaitingDeliv.rows[0]?.cnt ?? 0)),
    },
    {
      key: 'outstanding_deliveries',
      label: 'Outstanding Deliveries',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Prepared / In-Transit / Partial DNs',
      drilldownRoute: '#/workspace/printing',
      periodLabel: `As of ${today}`,
      ...countMetric(Number(openDeliveries.rows[0]?.cnt ?? 0), Number(openDeliveries.rows[0]?.cnt ?? 0)),
    },
    {
      key: 'open_quotations',
      label: 'Open Quotations',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Draft / Sent / Accepted Quotes',
      drilldownRoute: '#/workspace/quotes',
      periodLabel: period.label,
      ...countMetric(Number(quotesCurr.rows[0]?.open_cnt ?? 0), Number(quotesCurr.rows[0]?.open_cnt ?? 0)),
    },
    {
      key: 'quote_conversion_rate',
      label: 'Quotation Conversion Rate',
      unit: 'percent',
      provenance: 'calculated',
      sourceLabel: 'Converted / Total Quotes Created',
      drilldownRoute: '#/workspace/quotes',
      periodLabel: period.label,
      ...computeChangeMetric(convRateCurr4, convRatePrev4),
      hint: `${qtConvCurr}/${qtTotalCurr} converted`,
    },
    {
      key: 'pending_purchase_orders',
      label: 'Pending Purchase Orders',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Open / Partially Received POs',
      drilldownRoute: '#/workspace/purchase-orders',
      periodLabel: `As of ${today}`,
      ...countMetric(Number(pendingPos.rows[0]?.cnt ?? 0), Number(pendingPos.rows[0]?.cnt ?? 0)),
    },
    {
      key: 'stock_shortages',
      label: 'Stock Shortages',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Available Qty <= Reorder Point',
      drilldownRoute: '#/workspace/inventory',
      periodLabel: `As of ${today}`,
      ...countMetric(Number(stockShortages.rows[0]?.cnt ?? 0), Number(stockShortages.rows[0]?.cnt ?? 0)),
    },
    {
      key: 'production_wastage',
      label: 'Production Wastage Cost',
      unit: 'currency',
      provenance: 'actual',
      sourceLabel: 'Printing Job Actual Waste Cost',
      drilldownRoute: '#/workspace/printing',
      periodLabel: period.label,
      ...computeChangeMetric(wastageCurr4, wastagePrev4),
    },
    {
      key: 'unresolved_exceptions',
      label: 'Unresolved Exceptions',
      unit: 'count',
      provenance: 'actual',
      sourceLabel: 'Open Anomaly Alerts & Delivery Disputes',
      drilldownRoute: '#/workspace/bi-dashboard',
      periodLabel: `As of ${today}`,
      ...countMetric(openExceptionsCount, openExceptionsCount),
    },
  ];

  return {
    period,
    scope: {
      mode: scope.mode,
      selectedBranchId: scope.selectedBranchId,
      isBranchRestricted: scope.isRestricted,
      companyWideGlVisible,
      basis: 'accrual',
      note: companyWideGlVisible
        ? 'Financial P&L, Balance Sheet, Working Capital, and Liquid Balances come directly from authoritative General Ledger accrual accounts.'
        : 'Branch-filtered view shows posted branch subledger revenue, COGS, AR, advances, and operations. Shared company-wide GL overhead and AP are restricted from branch-only totals.',
    },
    financialBasisDistinction: {
      accrualRevenue: formatDecimal4(revCurr4),
      accrualRevenueNumber: toMoneyNumber(revCurr4),
      cashReceivedInPeriod: formatDecimal4(cashRecCurr4),
      cashReceivedInPeriodNumber: toMoneyNumber(cashRecCurr4),
      accrualNetProfit: formatDecimal4(netProfitCurr4),
      accrualNetProfitNumber: toMoneyNumber(netProfitCurr4),
      receivablesBalance: formatDecimal4(ar4),
      receivablesBalanceNumber: toMoneyNumber(ar4),
      availableCashAndBank: formatDecimal4(totalLiquid4),
      availableCashAndBankNumber: toMoneyNumber(totalLiquid4),
      customerAdvancesLiability: formatDecimal4(adv4),
      customerAdvancesLiabilityNumber: toMoneyNumber(adv4),
      fifoInventoryValue: formatDecimal4(fifoVal4),
      fifoInventoryValueNumber: toMoneyNumber(fifoVal4),
    },
    liquidBalances: {
      cash: formatDecimal4(cashBal4),
      cashNumber: toMoneyNumber(cashBal4),
      bank: formatDecimal4(bankBal4),
      bankNumber: toMoneyNumber(bankBal4),
      mobileMoney: formatDecimal4(mobileBal4),
      mobileMoneyNumber: toMoneyNumber(mobileBal4),
      total: formatDecimal4(totalLiquid4),
      totalNumber: toMoneyNumber(totalLiquid4),
      accounts: liquidAccounts,
    },
    financialKpis,
    operationalKpis,
    glReconciliationOk: companyWideGlVisible ? glReconDiff4 === 0n : true,
    glReconciliationDiff: formatDecimal4(glReconDiff4),
  };
}

// ─── PHASE C: Branch Performance Comparison ─────────────────────────────────

export interface BranchStatementRow {
  branchKey: string; // 'head_office' | 'branch:<id>' | 'consolidated'
  branchId: number | null;
  branchCode: string;
  branchName: string;
  isHeadOffice: boolean;
  revenue: string;
  revenueNumber: number;
  costOfSales: string;
  costOfSalesNumber: number;
  grossProfit: string;
  grossProfitNumber: number;
  grossMarginPct: string;
  operatingExpenses: string | null;
  operatingExpensesNumber: number | null;
  operatingProfit: string | null;
  operatingProfitNumber: number | null;
  invoiceCount: number;
  averageTransactionValue: string;
  averageTransactionValueNumber: number;
  cashCollected: string;
  cashCollectedNumber: number;
  outstandingReceivables: string;
  outstandingReceivablesNumber: number;
  collectionEfficiencyPct: string;
  customerCount: number;
  newCustomersInPeriod: number;
  jobsCompleted: number;
  wastageCost: string;
  wastageCostNumber: number;
  reprintCount: number;
  drilldownRoute: string;
}

export interface BranchPerformanceComparison {
  period: ResolvedReportingPeriod;
  isRestricted: boolean;
  headOffice: BranchStatementRow | null;
  branches: BranchStatementRow[];
  consolidated: BranchStatementRow | null;
  unallocatedCosts: {
    operatingExpenses: string;
    operatingExpensesNumber: number;
    note: string;
  } | null;
  rankings: {
    byRevenue: Array<{ branchName: string; value: number; formatted: string }>;
    byProfitability: Array<{ branchName: string; value: number; formatted: string }>;
    byCollectionEfficiency: Array<{ branchName: string; value: number; formatted: string }>;
    byProductionEfficiency: Array<{ branchName: string; jobsCompleted: number; wastageCost: number }>;
  };
  eliminationNote: string;
}

export async function getBranchPerformanceComparison(
  tx: Transaction,
  companyId: number,
  options: {
    preset?: string;
    startDate?: string;
    endDate?: string;
    allowedBranchIds: number[] | null;
  }
): Promise<BranchPerformanceComparison> {
  const today = await getDbTodayIso(tx);
  const fyStartMonth = await getCompanyFiscalStartMonth(tx, companyId);
  const period = resolveReportingPeriod({
    preset: options.preset,
    todayIso: today,
    startDate: options.startDate,
    endDate: options.endDate,
    fiscalYearStartMonth: fyStartMonth,
  });

  const allowed = Array.isArray(options.allowedBranchIds) ? options.allowedBranchIds : null;
  const isRestricted = allowed !== null;

  const branchRows = await listAccessibleBranches(tx, companyId, allowed);
  const realBranches = branchRows.filter(b => !b.isHeadOffice && b.id !== null);

  if (isRestricted && realBranches.length === 0) {
    return {
      period,
      isRestricted: true,
      headOffice: null,
      branches: [],
      consolidated: null,
      unallocatedCosts: null,
      rankings: { byRevenue: [], byProfitability: [], byCollectionEfficiency: [], byProductionEfficiency: [] },
      eliminationNote: 'No branches are assigned to your user profile.',
    };
  }

  const branchFilterClause = isRestricted
    ? ` AND branch_id = ANY($4::bigint[])`
    : '';
  const openFilterClause = isRestricted
    ? ` AND branch_id = ANY($2::bigint[])`
    : '';
  const rangeParams = isRestricted
    ? [companyId, period.startDate, period.endDate, allowed]
    : [companyId, period.startDate, period.endDate];
  const openParams = isRestricted ? [companyId, allowed] : [companyId];

  const [invAgg, arAgg, payAgg, jobAgg, pnl] = await Promise.all([
    tx.query<{
      branch_id: string | null;
      cnt: string;
      rev: string;
      cogs: string;
      cust_cnt: string;
      new_cust_cnt: string;
    }>(
      `SELECT i.branch_id::text AS branch_id,
              COUNT(*)::text AS cnt,
              COALESCE(SUM(i.subtotal), 0)::NUMERIC(19,4)::text AS rev,
              COALESCE(SUM(i.total_cost), 0)::NUMERIC(19,4)::text AS cogs,
              COUNT(DISTINCT i.customer_id)::text AS cust_cnt,
              COUNT(DISTINCT i.customer_id) FILTER (
                WHERE c.created_at::date BETWEEN $2::date AND $3::date
              )::text AS new_cust_cnt
         FROM invoices i
         LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
        WHERE i.company_id = $1
          AND i.status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
          AND i.invoice_date BETWEEN $2::date AND $3::date${branchFilterClause.replace(/branch_id/g, 'i.branch_id')}
        GROUP BY i.branch_id`,
      rangeParams
    ),
    tx.query<{ branch_id: string | null; ar: string }>(
      `SELECT branch_id::text AS branch_id,
              COALESCE(SUM(balance_due), 0)::NUMERIC(19,4)::text AS ar
         FROM invoices
        WHERE company_id = $1
          AND balance_due > 0
          AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')${openFilterClause}
        GROUP BY branch_id`,
      openParams
    ),
    tx.query<{ branch_id: string | null; paid: string }>(
      `SELECT branch_id::text AS branch_id,
              COALESCE(SUM(amount), 0)::NUMERIC(19,4)::text AS paid
         FROM payments
        WHERE company_id = $1
          AND is_voided = FALSE
          AND payment_date BETWEEN $2::date AND $3::date${branchFilterClause}
        GROUP BY branch_id`,
      rangeParams
    ),
    tx.query<{
      branch_id: string | null;
      completed_cnt: string;
      waste_cost: string;
      reprint_cnt: string;
    }>(
      `SELECT branch_id::text AS branch_id,
              COUNT(*) FILTER (WHERE status IN ('completed', 'delivered', 'ready'))::text AS completed_cnt,
              COALESCE(SUM(actual_waste_cost), 0)::NUMERIC(19,4)::text AS waste_cost,
              COUNT(*) FILTER (WHERE reprint_of_job_id IS NOT NULL)::text AS reprint_cnt
         FROM printing_jobs
        WHERE company_id = $1
          AND status <> 'cancelled'
          AND job_date BETWEEN $2::date AND $3::date${branchFilterClause}
        GROUP BY branch_id`,
      rangeParams
    ),
    isRestricted
      ? Promise.resolve(null)
      : getProfitAndLoss(tx, companyId, { startDate: period.startDate, endDate: period.endDate, basis: 'accrual' }),
  ]);

  const invMap = new Map(invAgg.rows.map(r => [r.branch_id ?? 'hq', r]));
  const arMap = new Map(arAgg.rows.map(r => [r.branch_id ?? 'hq', p4(r.ar)]));
  const payMap = new Map(payAgg.rows.map(r => [r.branch_id ?? 'hq', p4(r.paid)]));
  const jobMap = new Map(jobAgg.rows.map(r => [r.branch_id ?? 'hq', r]));

  const buildRow = (
    key: string,
    branchId: number | null,
    branchCode: string,
    branchName: string,
    isHeadOffice: boolean
  ): BranchStatementRow => {
    const iv = invMap.get(key);
    const jb = jobMap.get(key);
    const rev4 = p4(iv?.rev);
    const cogs4 = p4(iv?.cogs);
    const gp4 = rev4 - cogs4;
    const cnt = Number(iv?.cnt ?? 0);
    const atv4 = cnt > 0 ? roundDivHalfUp(rev4, BigInt(cnt)) : 0n;
    const paid4 = payMap.get(key) ?? 0n;
    const ar4 = arMap.get(key) ?? 0n;
    const collDenom4 = paid4 + ar4;
    const collEffStr = computePctString(paid4, collDenom4) ?? '0.00';
    const gmStr = computePctString(gp4, rev4) ?? '0.00';
    const waste4 = p4(jb?.waste_cost);

    return {
      branchKey: isHeadOffice ? 'head_office' : `branch:${branchId}`,
      branchId,
      branchCode,
      branchName,
      isHeadOffice,
      revenue: formatDecimal4(rev4),
      revenueNumber: toMoneyNumber(rev4),
      costOfSales: formatDecimal4(cogs4),
      costOfSalesNumber: toMoneyNumber(cogs4),
      grossProfit: formatDecimal4(gp4),
      grossProfitNumber: toMoneyNumber(gp4),
      grossMarginPct: gmStr,
      operatingExpenses: null,
      operatingExpensesNumber: null,
      operatingProfit: null,
      operatingProfitNumber: null,
      invoiceCount: cnt,
      averageTransactionValue: formatDecimal4(atv4),
      averageTransactionValueNumber: toMoneyNumber(atv4),
      cashCollected: formatDecimal4(paid4),
      cashCollectedNumber: toMoneyNumber(paid4),
      outstandingReceivables: formatDecimal4(ar4),
      outstandingReceivablesNumber: toMoneyNumber(ar4),
      collectionEfficiencyPct: collEffStr,
      customerCount: Number(iv?.cust_cnt ?? 0),
      newCustomersInPeriod: Number(iv?.new_cust_cnt ?? 0),
      jobsCompleted: Number(jb?.completed_cnt ?? 0),
      wastageCost: formatDecimal4(waste4),
      wastageCostNumber: toMoneyNumber(waste4),
      reprintCount: Number(jb?.reprint_cnt ?? 0),
      drilldownRoute: '#/workspace/invoices',
    };
  };

  const headOffice = isRestricted
    ? null
    : buildRow('hq', null, 'HQ', 'Head Office (Unassigned)', true);

  const branches = realBranches.map(b =>
    buildRow(String(b.id), b.id, b.code, b.name, false)
  );

  // Sum strictly across non-overlapping buckets (HQ + every distinct branchId)
  const allSegments = headOffice ? [headOffice, ...branches] : [...branches];
  let consRev4 = 0n;
  let consCogs4 = 0n;
  let consPaid4 = 0n;
  let consAr4 = 0n;
  let consWaste4 = 0n;
  let consCnt = 0;
  let consCust = 0;
  let consNewCust = 0;
  let consJobs = 0;
  let consReprints = 0;
  for (const s of allSegments) {
    consRev4 += p4(s.revenue);
    consCogs4 += p4(s.costOfSales);
    consPaid4 += p4(s.cashCollected);
    consAr4 += p4(s.outstandingReceivables);
    consWaste4 += p4(s.wastageCost);
    consCnt += s.invoiceCount;
    consCust += s.customerCount;
    consNewCust += s.newCustomersInPeriod;
    consJobs += s.jobsCompleted;
    consReprints += s.reprintCount;
  }

  const unallocOpex4 = pnl ? p4(pnl.totals.totalOperatingExpenses) : 0n;
  const consGp4 = consRev4 - consCogs4;
  const consOpProfit4 = consGp4 - unallocOpex4;
  const consolidated: BranchStatementRow | null = isRestricted
    ? null
    : {
        branchKey: 'consolidated',
        branchId: null,
        branchCode: 'ALL',
        branchName: 'Consolidated Company (HQ + Branches)',
        isHeadOffice: false,
        revenue: formatDecimal4(consRev4),
        revenueNumber: toMoneyNumber(consRev4),
        costOfSales: formatDecimal4(consCogs4),
        costOfSalesNumber: toMoneyNumber(consCogs4),
        grossProfit: formatDecimal4(consGp4),
        grossProfitNumber: toMoneyNumber(consGp4),
        grossMarginPct: computePctString(consGp4, consRev4) ?? '0.00',
        operatingExpenses: formatDecimal4(unallocOpex4),
        operatingExpensesNumber: toMoneyNumber(unallocOpex4),
        operatingProfit: formatDecimal4(consOpProfit4),
        operatingProfitNumber: toMoneyNumber(consOpProfit4),
        invoiceCount: consCnt,
        averageTransactionValue: formatDecimal4(consCnt > 0 ? roundDivHalfUp(consRev4, BigInt(consCnt)) : 0n),
        averageTransactionValueNumber: toMoneyNumber(consCnt > 0 ? roundDivHalfUp(consRev4, BigInt(consCnt)) : 0n),
        cashCollected: formatDecimal4(consPaid4),
        cashCollectedNumber: toMoneyNumber(consPaid4),
        outstandingReceivables: formatDecimal4(consAr4),
        outstandingReceivablesNumber: toMoneyNumber(consAr4),
        collectionEfficiencyPct: computePctString(consPaid4, consPaid4 + consAr4) ?? '0.00',
        customerCount: consCust,
        newCustomersInPeriod: consNewCust,
        jobsCompleted: consJobs,
        wastageCost: formatDecimal4(consWaste4),
        wastageCostNumber: toMoneyNumber(consWaste4),
        reprintCount: consReprints,
        drilldownRoute: '#/workspace/invoices',
      };

  const rankPool = allSegments;
  return {
    period,
    isRestricted,
    headOffice,
    branches,
    consolidated,
    unallocatedCosts: isRestricted
      ? null
      : {
          operatingExpenses: formatDecimal4(unallocOpex4),
          operatingExpensesNumber: toMoneyNumber(unallocOpex4),
          note: 'Company-level GL operating expenses have no branch tag and are reported explicitly as unallocated rather than silently spread across branches.',
        },
    rankings: {
      byRevenue: [...rankPool]
        .sort((a, b) => b.revenueNumber - a.revenueNumber)
        .map(r => ({ branchName: r.branchName, value: r.revenueNumber, formatted: formatDecimal2(p4(r.revenue)) })),
      byProfitability: [...rankPool]
        .sort((a, b) => b.grossProfitNumber - a.grossProfitNumber)
        .map(r => ({ branchName: r.branchName, value: r.grossProfitNumber, formatted: formatDecimal2(p4(r.grossProfit)) })),
      byCollectionEfficiency: [...rankPool]
        .sort((a, b) => Number(b.collectionEfficiencyPct) - Number(a.collectionEfficiencyPct))
        .map(r => ({ branchName: r.branchName, value: Number(r.collectionEfficiencyPct), formatted: `${r.collectionEfficiencyPct}%` })),
      byProductionEfficiency: [...rankPool]
        .sort((a, b) => (b.jobsCompleted - a.jobsCompleted) || (a.wastageCostNumber - b.wastageCostNumber))
        .map(r => ({ branchName: r.branchName, jobsCompleted: r.jobsCompleted, wastageCost: r.wastageCostNumber })),
    },
    eliminationNote:
      'Every invoice, payment, receivable, and job belongs to exactly one segment (either Head Office unassigned or a single customer_branches.id). Consolidated totals sum disjoint partitions without double-counting.',
  };
}

// ─── PHASE D: Product & Service Profitability ───────────────────────────────

export interface ProductProfitabilityRow {
  itemId: number;
  sku: string;
  name: string;
  itemType: 'raw_material' | 'printed_product' | 'stationery' | 'printing_service';
  unitsSold: number;
  salesRevenue: string;
  salesRevenueNumber: number;
  discounts: string;
  discountsNumber: number;
  returns: string;
  returnsNumber: number;
  actualMaterialAndCogs: string;
  actualMaterialAndCogsNumber: number;
  wastageAndReprintCost: string;
  wastageAndReprintCostNumber: number;
  directLabourAndMachineCost: string;
  directLabourAndMachineCostNumber: number;
  grossProfit: string;
  grossProfitNumber: number;
  grossMarginPct: string;
  netContribution: string;
  netContributionNumber: number;
  prevRevenueNumber: number;
  prevUnitCostNumber: number;
  currentUnitCostNumber: number;
  costBasis: 'fifo_actual' | 'invoice_line_cost' | 'job_actual';
  drilldownRoute: string;
}

export interface ProductProfitabilityReport {
  period: ResolvedReportingPeriod;
  summary: {
    totalRevenue: string;
    totalRevenueNumber: number;
    totalCogs: string;
    totalCogsNumber: number;
    totalGrossProfit: string;
    totalGrossProfitNumber: number;
    overallMarginPct: string;
    totalWastageAndReprint: string;
    totalWastageAndReprintNumber: number;
  };
  byItemType: Array<{
    itemType: string;
    revenue: number;
    cogs: number;
    grossProfit: number;
    marginPct: string;
    itemCount: number;
  }>;
  items: ProductProfitabilityRow[];
  insights: {
    mostProfitable: Array<{ itemId: number; name: string; value: number; drilldownRoute: string }>;
    highestRevenue: Array<{ itemId: number; name: string; value: number; drilldownRoute: string }>;
    lowMargin: Array<{ itemId: number; name: string; marginPct: string; drilldownRoute: string }>;
    lossMaking: Array<{ itemId: number; name: string; netContribution: number; drilldownRoute: string }>;
    increasingCosts: Array<{ itemId: number; name: string; prevUnitCost: number; currentUnitCost: number; drilldownRoute: string }>;
    fallingSales: Array<{ itemId: number; name: string; prevRevenue: number; currentRevenue: number; drilldownRoute: string }>;
    highWastage: Array<{ itemId: number; name: string; wastageCost: number; drilldownRoute: string }>;
  };
}

export async function getProductProfitability(
  tx: Transaction,
  companyId: number,
  options: {
    preset?: string;
    startDate?: string;
    endDate?: string;
    allowedBranchIds: number[] | null;
    branchIdParam?: string | number | null;
  }
): Promise<ProductProfitabilityReport> {
  const scope = resolveBranchScope({
    allowedBranchIds: options.allowedBranchIds,
    branchIdParam: options.branchIdParam,
  });
  const today = await getDbTodayIso(tx);
  const fyStartMonth = await getCompanyFiscalStartMonth(tx, companyId);
  const period = resolveReportingPeriod({
    preset: options.preset,
    todayIso: today,
    startDate: options.startDate,
    endDate: options.endDate,
    fiscalYearStartMonth: fyStartMonth,
  });
  const invBr = buildBranchSqlClause('i.branch_id', scope, 4);
  const cmBr = buildBranchSqlClause('cm.branch_id', scope, 4);

  const [currLines, prevLines, returnsRes, jobCostsRes] = await Promise.all([
    tx.query<{
      item_id: number;
      sku: string;
      name: string;
      item_type: ProductProfitabilityRow['itemType'];
      qty: string;
      revenue: string;
      cogs: string;
      discount_share: string;
    }>(
      `SELECT ii.id AS item_id,
              ii.sku,
              ii.name,
              ii.item_type,
              COALESCE(SUM(il.quantity), 0)::NUMERIC(19,6)::text AS qty,
              COALESCE(SUM(il.amount), 0)::NUMERIC(19,4)::text AS revenue,
              COALESCE(SUM(COALESCE(NULLIF(il.total_cost, 0), il.quantity * COALESCE(NULLIF(il.unit_cost, 0), 0))), 0)::NUMERIC(19,4)::text AS cogs,
              COALESCE(SUM(
                CASE WHEN (i.subtotal + COALESCE(i.discount_amount, 0) + COALESCE(i.referral_discount_amount, 0)) > 0
                  THEN (COALESCE(i.discount_amount, 0) + COALESCE(i.referral_discount_amount, 0))
                       * (il.amount / NULLIF(i.subtotal + COALESCE(i.discount_amount, 0) + COALESCE(i.referral_discount_amount, 0), 0))
                  ELSE 0 END
              ), 0)::NUMERIC(19,4)::text AS discount_share
         FROM invoice_lines il
         JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
         JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
        WHERE il.company_id = $1
          AND i.status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
          AND i.invoice_date BETWEEN $2::date AND $3::date${invBr.clause}
        GROUP BY ii.id, ii.sku, ii.name, ii.item_type
        ORDER BY revenue DESC`,
      [companyId, period.startDate, period.endDate, ...invBr.params]
    ),
    tx.query<{ item_id: number; qty: string; revenue: string; cogs: string }>(
      `SELECT il.item_id,
              COALESCE(SUM(il.quantity), 0)::NUMERIC(19,6)::text AS qty,
              COALESCE(SUM(il.amount), 0)::NUMERIC(19,4)::text AS revenue,
              COALESCE(SUM(COALESCE(NULLIF(il.total_cost, 0), il.quantity * COALESCE(NULLIF(il.unit_cost, 0), 0))), 0)::NUMERIC(19,4)::text AS cogs
         FROM invoice_lines il
         JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
        WHERE il.company_id = $1
          AND il.item_id IS NOT NULL
          AND i.status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
          AND i.invoice_date BETWEEN $2::date AND $3::date${invBr.clause}
        GROUP BY il.item_id`,
      [companyId, period.prevStartDate, period.prevEndDate, ...invBr.params]
    ),
    tx.query<{ item_id: number; ret_amt: string }>(
      `SELECT cml.item_id,
              COALESCE(SUM(cml.amount), 0)::NUMERIC(19,4)::text AS ret_amt
         FROM credit_memo_lines cml
         JOIN credit_memos cm ON cm.company_id = cml.company_id AND cm.id = cml.credit_memo_id
        WHERE cml.company_id = $1
          AND cml.item_id IS NOT NULL
          AND cm.status <> 'voided'
          AND cm.credit_date BETWEEN $2::date AND $3::date${cmBr.clause}
        GROUP BY cml.item_id`,
      [companyId, period.startDate, period.endDate, ...cmBr.params]
    ),
    tx.query<{
      item_id: number;
      waste_cost: string;
      labour_machine_cost: string;
    }>(
      `SELECT il.item_id,
              COALESCE(SUM(pj.actual_waste_cost), 0)::NUMERIC(19,4)::text AS waste_cost,
              COALESCE(SUM(COALESCE(pj.actual_labour_cost, 0) + COALESCE(pj.actual_machine_cost, 0)), 0)::NUMERIC(19,4)::text AS labour_machine_cost
         FROM printing_jobs pj
         JOIN invoice_lines il ON il.company_id = pj.company_id AND il.invoice_id = pj.invoice_id
        WHERE pj.company_id = $1
          AND il.item_id IS NOT NULL
          AND pj.status <> 'cancelled'
          AND pj.job_date BETWEEN $2::date AND $3::date${buildBranchSqlClause('pj.branch_id', scope, 4).clause}
        GROUP BY il.item_id`,
      [companyId, period.startDate, period.endDate, ...buildBranchSqlClause('pj.branch_id', scope, 4).params]
    ),
  ]);

  const prevMap = new Map(prevLines.rows.map(r => [Number(r.item_id), r]));
  const retMap = new Map(returnsRes.rows.map(r => [Number(r.item_id), p4(r.ret_amt)]));
  const jobMap = new Map(jobCostsRes.rows.map(r => [Number(r.item_id), r]));

  let totRev4 = 0n;
  let totCogs4 = 0n;
  let totWaste4 = 0n;

  const byTypeAcc = new Map<string, { rev4: bigint; cogs4: bigint; count: number }>();

  const items: ProductProfitabilityRow[] = currLines.rows.map(r => {
    const itemId = Number(r.item_id);
    const rev4 = p4(r.revenue);
    const disc4 = p4(r.discount_share);
    const ret4 = retMap.get(itemId) ?? 0n;
    const cogs4 = p4(r.cogs);
    const jb = jobMap.get(itemId);
    const waste4 = p4(jb?.waste_cost);
    const labMach4 = p4(jb?.labour_machine_cost);
    const netRev4 = rev4 - disc4 - ret4;
    const gp4 = netRev4 - cogs4;
    const netContrib4 = gp4 - waste4 - labMach4;
    const qty = Number(r.qty || 0);
    const prev = prevMap.get(itemId);
    const prevQty = Number(prev?.qty || 0);
    const prevRev4 = p4(prev?.revenue);
    const prevCogs4 = p4(prev?.cogs);
    const currUnitCost = qty > 0 ? toMoneyNumber(roundDivHalfUp(cogs4, BigInt(Math.max(1, Math.round(qty))))) : 0;
    const prevUnitCost = prevQty > 0 ? toMoneyNumber(roundDivHalfUp(prevCogs4, BigInt(Math.max(1, Math.round(prevQty))))) : 0;

    totRev4 += netRev4;
    totCogs4 += cogs4;
    totWaste4 += waste4;

    const bucket = byTypeAcc.get(r.item_type) || { rev4: 0n, cogs4: 0n, count: 0 };
    bucket.rev4 += netRev4;
    bucket.cogs4 += cogs4;
    bucket.count += 1;
    byTypeAcc.set(r.item_type, bucket);

    return {
      itemId,
      sku: r.sku,
      name: r.name,
      itemType: r.item_type,
      unitsSold: Math.round(qty * 100) / 100,
      salesRevenue: formatDecimal4(rev4),
      salesRevenueNumber: toMoneyNumber(rev4),
      discounts: formatDecimal4(disc4),
      discountsNumber: toMoneyNumber(disc4),
      returns: formatDecimal4(ret4),
      returnsNumber: toMoneyNumber(ret4),
      actualMaterialAndCogs: formatDecimal4(cogs4),
      actualMaterialAndCogsNumber: toMoneyNumber(cogs4),
      wastageAndReprintCost: formatDecimal4(waste4),
      wastageAndReprintCostNumber: toMoneyNumber(waste4),
      directLabourAndMachineCost: formatDecimal4(labMach4),
      directLabourAndMachineCostNumber: toMoneyNumber(labMach4),
      grossProfit: formatDecimal4(gp4),
      grossProfitNumber: toMoneyNumber(gp4),
      grossMarginPct: computePctString(gp4, netRev4) ?? '0.00',
      netContribution: formatDecimal4(netContrib4),
      netContributionNumber: toMoneyNumber(netContrib4),
      prevRevenueNumber: toMoneyNumber(prevRev4),
      prevUnitCostNumber: prevUnitCost,
      currentUnitCostNumber: currUnitCost,
      costBasis: waste4 > 0n || labMach4 > 0n ? 'job_actual' : 'invoice_line_cost',
      drilldownRoute: `#/workspace/inventory/${itemId}`,
    };
  });

  const totGp4 = totRev4 - totCogs4;
  return {
    period,
    summary: {
      totalRevenue: formatDecimal4(totRev4),
      totalRevenueNumber: toMoneyNumber(totRev4),
      totalCogs: formatDecimal4(totCogs4),
      totalCogsNumber: toMoneyNumber(totCogs4),
      totalGrossProfit: formatDecimal4(totGp4),
      totalGrossProfitNumber: toMoneyNumber(totGp4),
      overallMarginPct: computePctString(totGp4, totRev4) ?? '0.00',
      totalWastageAndReprint: formatDecimal4(totWaste4),
      totalWastageAndReprintNumber: toMoneyNumber(totWaste4),
    },
    byItemType: [...byTypeAcc.entries()].map(([itemType, v]) => ({
      itemType,
      revenue: toMoneyNumber(v.rev4),
      cogs: toMoneyNumber(v.cogs4),
      grossProfit: toMoneyNumber(v.rev4 - v.cogs4),
      marginPct: computePctString(v.rev4 - v.cogs4, v.rev4) ?? '0.00',
      itemCount: v.count,
    })),
    items,
    insights: {
      mostProfitable: [...items]
        .sort((a, b) => b.netContributionNumber - a.netContributionNumber)
        .slice(0, 5)
        .map(i => ({ itemId: i.itemId, name: i.name, value: i.netContributionNumber, drilldownRoute: i.drilldownRoute })),
      highestRevenue: [...items]
        .sort((a, b) => b.salesRevenueNumber - a.salesRevenueNumber)
        .slice(0, 5)
        .map(i => ({ itemId: i.itemId, name: i.name, value: i.salesRevenueNumber, drilldownRoute: i.drilldownRoute })),
      lowMargin: items
        .filter(i => i.salesRevenueNumber > 0 && Number(i.grossMarginPct) < 20 && Number(i.grossMarginPct) >= 0)
        .slice(0, 8)
        .map(i => ({ itemId: i.itemId, name: i.name, marginPct: i.grossMarginPct, drilldownRoute: i.drilldownRoute })),
      lossMaking: items
        .filter(i => i.netContributionNumber < 0)
        .slice(0, 8)
        .map(i => ({ itemId: i.itemId, name: i.name, netContribution: i.netContributionNumber, drilldownRoute: i.drilldownRoute })),
      increasingCosts: items
        .filter(i => i.prevUnitCostNumber > 0 && i.currentUnitCostNumber > i.prevUnitCostNumber * 1.1)
        .slice(0, 8)
        .map(i => ({
          itemId: i.itemId,
          name: i.name,
          prevUnitCost: i.prevUnitCostNumber,
          currentUnitCost: i.currentUnitCostNumber,
          drilldownRoute: i.drilldownRoute,
        })),
      fallingSales: items
        .filter(i => i.prevRevenueNumber > 0 && i.salesRevenueNumber < i.prevRevenueNumber * 0.8)
        .slice(0, 8)
        .map(i => ({
          itemId: i.itemId,
          name: i.name,
          prevRevenue: i.prevRevenueNumber,
          currentRevenue: i.salesRevenueNumber,
          drilldownRoute: i.drilldownRoute,
        })),
      highWastage: items
        .filter(i => i.wastageAndReprintCostNumber > 0)
        .sort((a, b) => b.wastageAndReprintCostNumber - a.wastageAndReprintCostNumber)
        .slice(0, 8)
        .map(i => ({
          itemId: i.itemId,
          name: i.name,
          wastageCost: i.wastageAndReprintCostNumber,
          drilldownRoute: i.drilldownRoute,
        })),
    },
  };
}

// ─── PHASE E: Customer Profitability & Payment Behaviour ────────────────────

export interface CustomerIntelligenceRow {
  customerId: number;
  customerName: string;
  customerType: string;
  invoicedRevenue: number;
  actualCogs: number;
  grossProfit: number;
  grossMarginPct: string;
  discounts: number;
  creditNotes: number;
  customerAdvances: number;
  netContribution: number;
  costCoverageComplete: boolean;
  totalReceived: number;
  outstandingBalance: number;
  overdueAmount: number;
  avgPaymentDelayDays: number | null;
  latePaymentCount: number;
  openDisputeCount: number;
  agingBuckets: {
    current: number;
    '1-30': number;
    '31-60': number;
    '61-90': number;
    '90+': number;
  };
  flags: Array<{ code: string; label: string; reason: string; tone: 'success' | 'warning' | 'danger' | 'info' }>;
  drilldownRoute: string;
}

export interface CustomerIntelligenceReport {
  period: ResolvedReportingPeriod;
  asOfDate: string;
  totals: {
    totalRevenue: number;
    totalCogs: number;
    totalGrossProfit: number;
    totalReceivables: number;
    totalOverdue: number;
    totalAdvances: number;
  };
  customers: CustomerIntelligenceRow[];
  policyNote: string;
}

export async function getCustomerProfitabilityAndBehaviour(
  tx: Transaction,
  companyId: number,
  options: {
    preset?: string;
    startDate?: string;
    endDate?: string;
    allowedBranchIds: number[] | null;
    branchIdParam?: string | number | null;
  }
): Promise<CustomerIntelligenceReport> {
  const scope = resolveBranchScope({
    allowedBranchIds: options.allowedBranchIds,
    branchIdParam: options.branchIdParam,
  });
  const today = await getDbTodayIso(tx);
  const fyStartMonth = await getCompanyFiscalStartMonth(tx, companyId);
  const period = resolveReportingPeriod({
    preset: options.preset,
    todayIso: today,
    startDate: options.startDate,
    endDate: options.endDate,
    fiscalYearStartMonth: fyStartMonth,
  });

  const invBr = buildBranchSqlClause('i.branch_id', scope, 4);
  const openBr = buildBranchSqlClause('i.branch_id', scope, 2);
  const payBr = buildBranchSqlClause('p.branch_id', scope, 4);
  const cmBr = buildBranchSqlClause('cm.branch_id', scope, 4);
  const advBr = buildBranchSqlClause('receiving_branch_id', scope, 2);

  const [invAgg, prevInvAgg, openInvRows, payAgg, cmAgg, advAgg, delayRows, disputeAgg] =
    await Promise.all([
      tx.query<{
        customer_id: number;
        customer_name: string;
        customer_type: string;
        rev: string;
        cogs: string;
        disc: string;
        cnt: string;
        missing_cost_cnt: string;
      }>(
        `SELECT c.id AS customer_id,
                COALESCE(NULLIF(c.company_name, ''), c.name) AS customer_name,
                c.customer_type,
                COALESCE(SUM(i.subtotal), 0)::NUMERIC(19,4)::text AS rev,
                COALESCE(SUM(i.total_cost), 0)::NUMERIC(19,4)::text AS cogs,
                COALESCE(SUM(COALESCE(i.discount_amount, 0) + COALESCE(i.referral_discount_amount, 0)), 0)::NUMERIC(19,4)::text AS disc,
                COUNT(*)::text AS cnt,
                COUNT(*) FILTER (WHERE i.total_cost = 0 AND i.subtotal > 0)::text AS missing_cost_cnt
           FROM invoices i
           JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
          WHERE i.company_id = $1
            AND i.status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
            AND i.invoice_date BETWEEN $2::date AND $3::date${invBr.clause}
          GROUP BY c.id, c.company_name, c.name, c.customer_type`,
        [companyId, period.startDate, period.endDate, ...invBr.params]
      ),
      tx.query<{ customer_id: number; rev: string }>(
        `SELECT i.customer_id,
                COALESCE(SUM(i.subtotal), 0)::NUMERIC(19,4)::text AS rev
           FROM invoices i
          WHERE i.company_id = $1
            AND i.status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
            AND i.invoice_date BETWEEN $2::date AND $3::date${invBr.clause}
          GROUP BY i.customer_id`,
        [companyId, period.prevStartDate, period.prevEndDate, ...invBr.params]
      ),
      tx.query<{ customer_id: number; due_date: string; balance_due: string }>(
        `SELECT i.customer_id,
                COALESCE(i.due_date, i.invoice_date)::text AS due_date,
                i.balance_due::NUMERIC(19,4)::text AS balance_due
           FROM invoices i
          WHERE i.company_id = $1
            AND i.balance_due > 0
            AND i.status NOT IN ('voided', 'draft', 'cancelled', 'written_off')${openBr.clause}`,
        [companyId, ...openBr.params]
      ),
      tx.query<{ customer_id: number; received: string }>(
        `SELECT p.customer_id,
                COALESCE(SUM(p.amount), 0)::NUMERIC(19,4)::text AS received
           FROM payments p
          WHERE p.company_id = $1
            AND p.is_voided = FALSE
            AND p.payment_date BETWEEN $2::date AND $3::date${payBr.clause}
          GROUP BY p.customer_id`,
        [companyId, period.startDate, period.endDate, ...payBr.params]
      ),
      tx.query<{ customer_id: number; cm_total: string }>(
        `SELECT cm.customer_id,
                COALESCE(SUM(cm.subtotal), 0)::NUMERIC(19,4)::text AS cm_total
           FROM credit_memos cm
          WHERE cm.company_id = $1
            AND cm.status <> 'voided'
            AND cm.credit_date BETWEEN $2::date AND $3::date${cmBr.clause}
          GROUP BY cm.customer_id`,
        [companyId, period.startDate, period.endDate, ...cmBr.params]
      ),
      tx.query<{ customer_id: number; adv_total: string }>(
        `SELECT customer_id,
                COALESCE(SUM(GREATEST(amount - allocated_amount - refunded_amount, 0)), 0)::NUMERIC(19,4)::text AS adv_total
           FROM customer_advances
          WHERE company_id = $1
            AND status NOT IN ('refunded', 'reversed')${advBr.clause}
          GROUP BY customer_id`,
        [companyId, ...advBr.params]
      ),
      tx.query<{ customer_id: number; payment_date: string; due_date: string }>(
        `SELECT p.customer_id,
                p.payment_date::text AS payment_date,
                COALESCE(i.due_date, i.invoice_date)::text AS due_date
           FROM payment_allocations pa
           JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
           JOIN invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
          WHERE pa.company_id = $1
            AND p.is_voided = FALSE
            AND p.payment_date BETWEEN $2::date AND $3::date${payBr.clause}`,
        [companyId, period.startDate, period.endDate, ...payBr.params]
      ),
      tx.query<{ customer_id: number; dispute_cnt: string }>(
        `SELECT dn.customer_id,
                COUNT(*)::text AS dispute_cnt
           FROM delivery_disputes dd
           JOIN delivery_notes dn ON dn.company_id = dd.company_id AND dn.id = dd.delivery_note_id
          WHERE dd.company_id = $1
            AND dd.status IN ('open', 'investigating')
          GROUP BY dn.customer_id`,
        [companyId]
      ),
    ]);

  const prevMap = new Map(prevInvAgg.rows.map(r => [Number(r.customer_id), p4(r.rev)]));
  const payMap = new Map(payAgg.rows.map(r => [Number(r.customer_id), p4(r.received)]));
  const cmMap = new Map(cmAgg.rows.map(r => [Number(r.customer_id), p4(r.cm_total)]));
  const advMap = new Map(advAgg.rows.map(r => [Number(r.customer_id), p4(r.adv_total)]));
  const dispMap = new Map(disputeAgg.rows.map(r => [Number(r.customer_id), Number(r.dispute_cnt)]));

  const agingMap = new Map<number, { current: bigint; '1-30': bigint; '31-60': bigint; '61-90': bigint; '90+': bigint }>();
  for (const row of openInvRows.rows) {
    const cid = Number(row.customer_id);
    const entry = agingMap.get(cid) || { current: 0n, '1-30': 0n, '31-60': 0n, '61-90': 0n, '90+': 0n };
    const { bucket } = resolveDueDateAgingBucket(row.due_date, today);
    entry[bucket] += p4(row.balance_due);
    agingMap.set(cid, entry);
  }

  const delayMap = new Map<number, { sum: number; count: number; lateCount: number }>();
  for (const row of delayRows.rows) {
    const cid = Number(row.customer_id);
    const diff = diffDaysSigned(row.due_date, row.payment_date);
    const entry = delayMap.get(cid) || { sum: 0, count: 0, lateCount: 0 };
    entry.sum += diff;
    entry.count += 1;
    if (diff > 0) entry.lateCount += 1;
    delayMap.set(cid, entry);
  }

  let totRev4 = 0n;
  let totCogs4 = 0n;
  let totAr4 = 0n;
  let totOverdue4 = 0n;
  let totAdv4 = 0n;

  const customers: CustomerIntelligenceRow[] = invAgg.rows
    .map(r => {
      const cid = Number(r.customer_id);
      const rev4 = p4(r.rev);
      const cogs4 = p4(r.cogs);
      const disc4 = p4(r.disc);
      const cm4 = cmMap.get(cid) ?? 0n;
      const adv4 = advMap.get(cid) ?? 0n;
      const paid4 = payMap.get(cid) ?? 0n;
      const gp4 = rev4 - cogs4;
      const netContrib4 = rev4 - cm4 - cogs4;
      const buckets = agingMap.get(cid) || { current: 0n, '1-30': 0n, '31-60': 0n, '61-90': 0n, '90+': 0n };
      const overdue4 = buckets['1-30'] + buckets['31-60'] + buckets['61-90'] + buckets['90+'];
      const totalAr4 = buckets.current + overdue4;
      const delay = delayMap.get(cid);
      const avgDelay = delay && delay.count > 0 ? Math.round((delay.sum / delay.count) * 10) / 10 : null;
      const lateCount = delay?.lateCount ?? 0;
      const openDisputes = dispMap.get(cid) ?? 0;
      const prevRev4 = prevMap.get(cid) ?? 0n;

      totRev4 += rev4;
      totCogs4 += cogs4;
      totAr4 += totalAr4;
      totOverdue4 += overdue4;
      totAdv4 += adv4;

      const flags: CustomerIntelligenceRow['flags'] = [];
      if (overdue4 > 0n && buckets['61-90'] + buckets['90+'] > 0n) {
        flags.push({
          code: 'collection_attention',
          label: 'Collection Attention',
          reason: `Overdue >60d balance of ${formatDecimal2(buckets['61-90'] + buckets['90+'])}.`,
          tone: 'danger',
        });
      }
      if (lateCount >= 2) {
        flags.push({
          code: 'repeated_late_payments',
          label: 'Repeated Late Payer',
          reason: `${lateCount} payments settled after invoice due date in this period.`,
          tone: 'warning',
        });
      }
      if (prevRev4 > 0n && rev4 < applyPercent4(prevRev4, 75)) {
        flags.push({
          code: 'declining_activity',
          label: 'Declining Activity',
          reason: `Revenue fell more than 25% vs prior equal period (${formatDecimal2(prevRev4)}).`,
          tone: 'warning',
        });
      }
      if (gp4 > 0n && Number(computePctString(gp4, rev4) ?? '0') >= 35) {
        flags.push({
          code: 'profitable',
          label: 'High Margin',
          reason: `Gross margin ${computePctString(gp4, rev4)}%.`,
          tone: 'success',
        });
      }
      if (openDisputes > 0) {
        flags.push({
          code: 'open_disputes',
          label: `${openDisputes} Dispute(s)`,
          reason: 'Open delivery dispute recorded; verify before collection follow-up.',
          tone: 'info',
        });
      }

      return {
        customerId: cid,
        customerName: r.customer_name,
        customerType: r.customer_type,
        invoicedRevenue: toMoneyNumber(rev4),
        actualCogs: toMoneyNumber(cogs4),
        grossProfit: toMoneyNumber(gp4),
        grossMarginPct: computePctString(gp4, rev4) ?? '0.00',
        discounts: toMoneyNumber(disc4),
        creditNotes: toMoneyNumber(cm4),
        customerAdvances: toMoneyNumber(adv4),
        netContribution: toMoneyNumber(netContrib4),
        costCoverageComplete: Number(r.missing_cost_cnt) === 0,
        totalReceived: toMoneyNumber(paid4),
        outstandingBalance: toMoneyNumber(totalAr4),
        overdueAmount: toMoneyNumber(overdue4),
        avgPaymentDelayDays: avgDelay,
        latePaymentCount: lateCount,
        openDisputeCount: openDisputes,
        agingBuckets: {
          current: toMoneyNumber(buckets.current),
          '1-30': toMoneyNumber(buckets['1-30']),
          '31-60': toMoneyNumber(buckets['31-60']),
          '61-90': toMoneyNumber(buckets['61-90']),
          '90+': toMoneyNumber(buckets['90+']),
        },
        flags,
        drilldownRoute: `#/workspace/customers/${cid}`,
      };
    })
    .sort((a, b) => b.invoicedRevenue - a.invoicedRevenue);

  return {
    period,
    asOfDate: today,
    totals: {
      totalRevenue: toMoneyNumber(totRev4),
      totalCogs: toMoneyNumber(totCogs4),
      totalGrossProfit: toMoneyNumber(totRev4 - totCogs4),
      totalReceivables: toMoneyNumber(totAr4),
      totalOverdue: toMoneyNumber(totOverdue4),
      totalAdvances: toMoneyNumber(totAdv4),
    },
    customers,
    policyNote:
      'Flags are explainable analytical indicators only. Customers are never automatically blocked, credit limits altered, or collection actions posted by analytics.',
  };
}

// ─── PHASE F: Sales Trends & Explainable Forecasting ────────────────────────

export interface SalesForecastReport {
  horizonMonths: number;
  branchScope: ResolvedBranchScope['mode'];
  funnel: {
    quotesTotal: number;
    quotesConverted: number;
    quoteToOrderRatePct: string;
    salesOrdersTotal: number;
    salesOrdersFulfilled: number;
    orderToInvoiceRatePct: string;
  };
  forecast: ReturnType<typeof buildMonthlySalesForecast>;
}

export async function getSalesForecastAndTrends(
  tx: Transaction,
  companyId: number,
  options: {
    horizonMonths?: number;
    allowedBranchIds: number[] | null;
    branchIdParam?: string | number | null;
  }
): Promise<SalesForecastReport> {
  const scope = resolveBranchScope({
    allowedBranchIds: options.allowedBranchIds,
    branchIdParam: options.branchIdParam,
  });
  const horizonMonths = Math.min(12, Math.max(1, Number(options.horizonMonths || 3)));
  const invBr = buildBranchSqlClause('branch_id', scope, 2);
  const qtBr = buildBranchSqlClause('branch_id', scope, 2);
  const soBr = buildBranchSqlClause('branch_id', scope, 2);

  const [histRes, qtRes, soRes] = await Promise.all([
    tx.query<{ ym: string; rev: string }>(
      `SELECT TO_CHAR(DATE_TRUNC('month', invoice_date), 'YYYY-MM') AS ym,
              COALESCE(SUM(subtotal), 0)::NUMERIC(19,4)::text AS rev
         FROM invoices
        WHERE company_id = $1
          AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
          AND invoice_date >= DATE_TRUNC('month', CURRENT_DATE - INTERVAL '18 months')${invBr.clause}
        GROUP BY 1
        ORDER BY 1 ASC`,
      [companyId, ...invBr.params]
    ),
    tx.query<{ total: string; converted: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE status = 'converted')::text AS converted
         FROM quotes
        WHERE company_id = $1${qtBr.clause}`,
      [companyId, ...qtBr.params]
    ),
    tx.query<{ total: string; fulfilled: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE status IN ('fulfilled', 'closed'))::text AS fulfilled
         FROM sales_orders
        WHERE company_id = $1 AND status <> 'cancelled'${soBr.clause}`,
      [companyId, ...soBr.params]
    ),
  ]);

  const historical = histRes.rows.map(r => ({
    period: r.ym,
    value: toMoneyNumber(p4(r.rev)),
  }));

  const qTotal = Number(qtRes.rows[0]?.total ?? 0);
  const qConv = Number(qtRes.rows[0]?.converted ?? 0);
  const soTotal = Number(soRes.rows[0]?.total ?? 0);
  const soFul = Number(soRes.rows[0]?.fulfilled ?? 0);

  return {
    horizonMonths,
    branchScope: scope.mode,
    funnel: {
      quotesTotal: qTotal,
      quotesConverted: qConv,
      quoteToOrderRatePct: qTotal > 0 ? computePctString(BigInt(qConv) * SCALE4, BigInt(qTotal) * SCALE4) ?? '0.00' : '0.00',
      salesOrdersTotal: soTotal,
      salesOrdersFulfilled: soFul,
      orderToInvoiceRatePct: soTotal > 0 ? computePctString(BigInt(soFul) * SCALE4, BigInt(soTotal) * SCALE4) ?? '0.00' : '0.00',
    },
    forecast: buildMonthlySalesForecast(historical, horizonMonths),
  };
}

// ─── PHASE G: Enhanced Cash-Flow Forecast ───────────────────────────────────

export interface EnhancedCashFlowForecast extends CashFlowForecast {
  collectionRateAssumptionPct: number;
  adjustedExpectedInflows: string;
  adjustedProjectedEndingCash: string;
  adjustedLowestProjectedCash: string;
  adjustedCashShortfallRisk: boolean;
  liquidBreakdown: {
    cash: string;
    bank: string;
    mobileMoney: string;
    total: string;
  };
  customerAdvancesLiabilityDisclosure: {
    unallocatedBalance: string;
    note: string;
  };
  postingSideEffects: 'none';
}

export async function getEnhancedCashFlowForecast(
  tx: Transaction,
  companyId: number,
  options: {
    horizonDays?: number;
    collectionRatePct?: number;
  }
): Promise<EnhancedCashFlowForecast> {
  const ratePct = Math.min(100, Math.max(10, Number(options.collectionRatePct ?? 100)));
  const [base, advRes] = await Promise.all([
    getCashFlowForecast(tx, companyId, options.horizonDays ?? 90),
    tx.query<{ unallocated: string }>(
      `SELECT COALESCE(SUM(GREATEST(amount - allocated_amount - refunded_amount, 0)), 0)::NUMERIC(19,4)::text AS unallocated
         FROM customer_advances
        WHERE company_id = $1 AND status NOT IN ('refunded', 'reversed')`,
      [companyId]
    ),
  ]);

  let cash4 = 0n;
  let bank4 = 0n;
  let mobile4 = 0n;
  for (const acc of base.bankAccounts) {
    const b4 = p4(acc.balance);
    const bucket = classifyLiquidAccount({
      bankKind: acc.bankKind,
      detailType: acc.detailType,
      name: acc.name,
    });
    if (bucket === 'cash') cash4 += b4;
    else if (bucket === 'mobile_money') mobile4 += b4;
    else if (bucket === 'bank') bank4 += b4;
  }

  const opening4 = p4(base.openingCash);
  const outflows4 = p4(base.totalExpectedOutflows);
  const baseWeightedIn4 = p4(base.totalExpectedInflowsWeighted);
  const adjIn4 = applyPercent4(baseWeightedIn4, ratePct);
  const adjEnding4 = opening4 + adjIn4 - outflows4;

  let running4 = opening4;
  let lowest4 = opening4;
  for (const wk of base.weeklyProjection) {
    const wkIn4 = applyPercent4(p4(wk.expectedInflowsWeighted), ratePct);
    const wkOut4 = p4(wk.expectedOutflows);
    running4 = running4 + wkIn4 - wkOut4;
    if (running4 < lowest4) lowest4 = running4;
  }

  return {
    ...base,
    collectionRateAssumptionPct: ratePct,
    adjustedExpectedInflows: formatDecimal4(adjIn4),
    adjustedProjectedEndingCash: formatDecimal4(adjEnding4),
    adjustedLowestProjectedCash: formatDecimal4(lowest4),
    adjustedCashShortfallRisk: lowest4 < 0n,
    liquidBreakdown: {
      cash: formatDecimal4(cash4),
      bank: formatDecimal4(bank4),
      mobileMoney: formatDecimal4(mobile4),
      total: formatDecimal4(cash4 + bank4 + mobile4),
    },
    customerAdvancesLiabilityDisclosure: {
      unallocatedBalance: formatDecimal4(p4(advRes.rows[0]?.unallocated)),
      note: 'Unallocated customer deposits (Account 2320) are cash already received and held as unearned liabilities — they are NOT counted as earned revenue or expected future inflows.',
    },
    postingSideEffects: 'none',
  };
}

// ─── PHASE H: Stock Investment & Slow-Moving Intelligence ───────────────────

export interface StockInvestmentReport {
  asOfDate: string;
  totals: {
    totalValue: number;
    rawMaterialValue: number;
    finishedGoodsValue: number;
    stationeryValue: number;
    reservedValueEstimate: number;
    fifoIsReconciled: boolean;
    fifoGlVariance: string;
  };
  byCategory: Array<{ categoryName: string; itemCount: number; value: number }>;
  items: Array<{
    itemId: number;
    sku: string;
    name: string;
    itemType: string;
    categoryName: string;
    usageUnit: string;
    onHand: number;
    reservedQty: number;
    availableQty: number;
    reorderPoint: number;
    incomingPoQty: number;
    suggestedReorderQty: number;
    unitCost: number;
    fifoValue: number;
    lastMovementDate: string | null;
    daysSinceMovement: number | null;
    isSlowMoving: boolean;
    isStrategicRawMaterial: boolean;
    isOverstocked: boolean;
    needsReorder: boolean;
    oldestLotDate: string | null;
    expiringLotCount: number;
    drilldownRoute: string;
  }>;
  expiringLots: Array<{
    lotId: number;
    itemId: number;
    itemName: string;
    lotNumber: string;
    receiptDate: string | null;
    expiryDate: string;
    qtyOnHand: number;
    daysToExpiry: number;
  }>;
  reorderPolicyNote: string;
}

export async function getStockInvestmentIntelligence(
  tx: Transaction,
  companyId: number
): Promise<StockInvestmentReport> {
  const today = await getDbTodayIso(tx);
  const [fifo, itemsRes, movRes, poRes, lotRes] = await Promise.all([
    getFifoSubledgerValuation(tx, companyId),
    tx.query<{
      id: number;
      sku: string;
      name: string;
      item_type: string;
      category_name: string | null;
      usage_unit: string;
      on_hand: string;
      reserved_qty: string;
      reorder_point: string;
      avg_cost: string;
      unit_cost: string;
    }>(
      `SELECT ii.id, ii.sku, ii.name, ii.item_type,
              COALESCE(ms.material_category, ii.item_type) AS category_name,
              COALESCE(ii.usage_unit, 'Unit') AS usage_unit,
              ii.on_hand::text,
              COALESCE(ii.reserved_qty, 0)::text AS reserved_qty,
              COALESCE(ii.reorder_point, 0)::text AS reorder_point,
              COALESCE(ii.avg_cost, 0)::text AS avg_cost,
              COALESCE(ii.unit_cost, 0)::text AS unit_cost
         FROM inventory_items ii
         LEFT JOIN material_specifications ms ON ms.company_id = ii.company_id AND ms.inventory_item_id = ii.id
        WHERE ii.company_id = $1 AND ii.is_active = TRUE AND ii.item_type <> 'printing_service'
        ORDER BY ii.name ASC`,
      [companyId]
    ),
    tx.query<{ item_id: number; last_mov: string }>(
      `SELECT item_id, MAX(movement_at)::date::text AS last_mov
         FROM inventory_movements
        WHERE company_id = $1
        GROUP BY item_id`,
      [companyId]
    ),
    tx.query<{ item_id: number; incoming_qty: string }>(
      `SELECT pol.item_id,
              COALESCE(SUM(GREATEST(pol.quantity - pol.received_qty, 0)), 0)::NUMERIC(19,6)::text AS incoming_qty
         FROM purchase_order_lines pol
         JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
        WHERE pol.company_id = $1
          AND pol.item_id IS NOT NULL
          AND po.status IN ('open', 'partially_received')
        GROUP BY pol.item_id`,
      [companyId]
    ),
    tx.query<{
      id: number;
      item_id: number;
      item_name: string;
      lot_number: string;
      receipt_date: string | null;
      expiry_date: string | null;
      quantity_on_hand: string;
    }>(
      `SELECT il.id, il.item_id, ii.name AS item_name, il.lot_number,
              il.receipt_date::text AS receipt_date,
              il.expiry_date::text AS expiry_date,
              il.quantity_on_hand::text
         FROM inventory_lots il
         JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
        WHERE il.company_id = $1 AND il.quantity_on_hand > 0
        ORDER BY il.receipt_date ASC NULLS LAST, il.id ASC`,
      [companyId]
    ),
  ]);

  const fifoByItem = new Map(fifo.items.map(it => [it.itemId, it]));
  const movMap = new Map(movRes.rows.map(r => [Number(r.item_id), String(r.last_mov).slice(0, 10)]));
  const poMap = new Map(poRes.rows.map(r => [Number(r.item_id), Number(r.incoming_qty)]));

  const oldestLotMap = new Map<number, string>();
  const expiringCountMap = new Map<number, number>();
  const expiringLots: StockInvestmentReport['expiringLots'] = [];
  for (const lot of lotRes.rows) {
    const iid = Number(lot.item_id);
    if (lot.receipt_date && !oldestLotMap.has(iid)) {
      oldestLotMap.set(iid, lot.receipt_date.slice(0, 10));
    }
    if (lot.expiry_date) {
      const exp = lot.expiry_date.slice(0, 10);
      const dte = diffDaysSigned(today, exp);
      if (dte <= 90) {
        expiringCountMap.set(iid, (expiringCountMap.get(iid) ?? 0) + 1);
        expiringLots.push({
          lotId: Number(lot.id),
          itemId: iid,
          itemName: lot.item_name,
          lotNumber: lot.lot_number,
          receiptDate: lot.receipt_date ? lot.receipt_date.slice(0, 10) : null,
          expiryDate: exp,
          qtyOnHand: Number(lot.quantity_on_hand),
          daysToExpiry: dte,
        });
      }
    }
  }

  let totalVal4 = 0n;
  let rawVal4 = 0n;
  let fgVal4 = 0n;
  let statVal4 = 0n;
  let resVal4 = 0n;
  const catAcc = new Map<string, { itemCount: number; val4: bigint }>();

  const items = itemsRes.rows.map(r => {
    const itemId = Number(r.id);
    const onHand = Number(r.on_hand || 0);
    const reservedQty = Number(r.reserved_qty || 0);
    const availableQty = Math.max(0, onHand - reservedQty);
    const reorderPoint = Number(r.reorder_point || 0);
    const incomingPoQty = poMap.get(itemId) ?? 0;

    const fifoIt = fifoByItem.get(itemId);
    const fifoVal4 = fifoIt ? p4(fifoIt.fifoTotalValue) : 0n;
    const unitCost4 = fifoIt && p4(fifoIt.fifoWeightedAvgUnitCostBase) > 0n
      ? p4(fifoIt.fifoWeightedAvgUnitCostBase)
      : (p4(r.avg_cost) > 0n ? p4(r.avg_cost) : p4(r.unit_cost));
    const effectiveVal4 = fifoVal4 > 0n
      ? fifoVal4
      : roundDivHalfUp(p4(onHand.toFixed(4)) * unitCost4, SCALE4);

    totalVal4 += effectiveVal4;
    if (r.item_type === 'raw_material') rawVal4 += effectiveVal4;
    else if (r.item_type === 'printed_product') fgVal4 += effectiveVal4;
    else if (r.item_type === 'stationery') statVal4 += effectiveVal4;
    resVal4 += roundDivHalfUp(p4(reservedQty.toFixed(4)) * unitCost4, SCALE4);

    const catName = r.category_name || 'Uncategorised';
    const cEntry = catAcc.get(catName) || { itemCount: 0, val4: 0n };
    cEntry.itemCount += 1;
    cEntry.val4 += effectiveVal4;
    catAcc.set(catName, cEntry);

    const lastMov = movMap.get(itemId) ?? null;
    const daysSince = lastMov ? Math.max(0, diffDaysSigned(lastMov, today)) : null;
    const isSlowMoving = onHand > 0 && (daysSince === null || daysSince >= 90);
    const isOverstocked = reorderPoint > 0 && onHand > reorderPoint * 3;
    const needsReorder = reorderPoint > 0 && (availableQty + incomingPoQty) <= reorderPoint;
    const suggestedReorderQty = needsReorder
      ? Math.max(0, Math.ceil(reorderPoint * 2 - (availableQty + incomingPoQty)))
      : 0;

    return {
      itemId,
      sku: r.sku,
      name: r.name,
      itemType: r.item_type,
      categoryName: catName,
      usageUnit: r.usage_unit,
      onHand: Math.round(onHand * 100) / 100,
      reservedQty: Math.round(reservedQty * 100) / 100,
      availableQty: Math.round(availableQty * 100) / 100,
      reorderPoint: Math.round(reorderPoint * 100) / 100,
      incomingPoQty: Math.round(incomingPoQty * 100) / 100,
      suggestedReorderQty,
      unitCost: toMoneyNumber(unitCost4),
      fifoValue: toMoneyNumber(effectiveVal4),
      lastMovementDate: lastMov,
      daysSinceMovement: daysSince,
      isSlowMoving,
      isStrategicRawMaterial: r.item_type === 'raw_material',
      isOverstocked,
      needsReorder,
      oldestLotDate: oldestLotMap.get(itemId) ?? null,
      expiringLotCount: expiringCountMap.get(itemId) ?? 0,
      drilldownRoute: `#/workspace/inventory/${itemId}`,
    };
  });

  return {
    asOfDate: today,
    totals: {
      totalValue: toMoneyNumber(totalVal4),
      rawMaterialValue: toMoneyNumber(rawVal4),
      finishedGoodsValue: toMoneyNumber(fgVal4),
      stationeryValue: toMoneyNumber(statVal4),
      reservedValueEstimate: toMoneyNumber(resVal4),
      fifoIsReconciled: fifo.isReconciled,
      fifoGlVariance: fifo.varianceAmount,
    },
    byCategory: [...catAcc.entries()]
      .map(([categoryName, v]) => ({ categoryName, itemCount: v.itemCount, value: toMoneyNumber(v.val4) }))
      .sort((a, b) => b.value - a.value),
    items: items.sort((a, b) => b.fifoValue - a.fifoValue),
    expiringLots: expiringLots.sort((a, b) => a.daysToExpiry - b.daysToExpiry),
    reorderPolicyNote:
      'Slow-moving raw materials are flagged as strategic stock rather than obsolete. Reorder suggestions are advisory only — purchase orders are never automatically generated.',
  };
}

// ─── PHASE I: Production Efficiency & Wastage Intelligence ──────────────────

export interface ProductionWastageReport {
  period: ResolvedReportingPeriod;
  summary: {
    jobsReceived: number;
    jobsCompleted: number;
    jobsDelayed: number;
    avgTurnaroundDays: number | null;
    turnaroundIsEstimated: boolean;
    turnaroundBasisNote: string;
    totalMaterialCost: number;
    totalWasteCost: number;
    reprintCount: number;
    reprintCostInternal: number;
    reprintCostCustomerCharged: number;
    reprintCostUnclassified: number;
  };
  materialVarianceByUnit: Array<{
    itemId: number;
    itemName: string;
    materialRole: string;
    usageUnit: string;
    plannedQty: number;
    issuedQty: number;
    actualGoodQty: number;
    wasteQty: number;
    varianceQty: number;
    wastePct: string;
  }>;
  wastageByReason: Array<{ reason: string; jobCount: number; wasteCost: number }>;
  wastageByBranch: Array<{ branchName: string; jobCount: number; wasteCost: number }>;
  flaggedJobs: Array<{
    jobId: number;
    jobNumber: string;
    title: string;
    status: string;
    dueDate: string | null;
    isDelayed: boolean;
    isReprint: boolean;
    reprintChargeType: string | null;
    totalCost: number;
    wasteCost: number;
    revenue: number;
    marginPct: string;
    drilldownRoute: string;
  }>;
  unitIntegrityNote: string;
}

export async function getProductionWastageIntelligence(
  tx: Transaction,
  companyId: number,
  options: {
    preset?: string;
    startDate?: string;
    endDate?: string;
    allowedBranchIds: number[] | null;
    branchIdParam?: string | number | null;
  }
): Promise<ProductionWastageReport> {
  const scope = resolveBranchScope({
    allowedBranchIds: options.allowedBranchIds,
    branchIdParam: options.branchIdParam,
  });
  const today = await getDbTodayIso(tx);
  const fyStartMonth = await getCompanyFiscalStartMonth(tx, companyId);
  const period = resolveReportingPeriod({
    preset: options.preset,
    todayIso: today,
    startDate: options.startDate,
    endDate: options.endDate,
    fiscalYearStartMonth: fyStartMonth,
  });
  const pjBr = buildBranchSqlClause('pj.branch_id', scope, 4);

  const [jobsRes, matRes, reasonRes, branchWasteRes] = await Promise.all([
    tx.query<{
      id: number;
      job_number: string;
      title: string;
      status: string;
      job_date: string;
      due_date: string | null;
      completed_at: string | null;
      reprint_of_job_id: string | null;
      reprint_charge_type: string | null;
      actual_material_cost: string;
      actual_waste_cost: string;
      actual_labour_cost: string;
      actual_machine_cost: string;
      total_cost: string;
      revenue: string;
    }>(
      `SELECT pj.id, pj.job_number, pj.title, pj.status,
              pj.job_date::text AS job_date,
              pj.due_date::text AS due_date,
              CASE WHEN pj.status IN ('delivered', 'completed', 'ready') THEN pj.updated_at::date::text ELSE NULL END AS completed_at,
              pj.reprint_of_job_id::text,
              pj.reprint_charge_type,
              COALESCE(pj.actual_material_cost, 0)::NUMERIC(19,4)::text AS actual_material_cost,
              COALESCE(pj.actual_waste_cost, 0)::NUMERIC(19,4)::text AS actual_waste_cost,
              COALESCE(pj.actual_labour_cost, 0)::NUMERIC(19,4)::text AS actual_labour_cost,
              COALESCE(pj.actual_machine_cost, 0)::NUMERIC(19,4)::text AS actual_machine_cost,
              COALESCE(pj.total_cost, 0)::NUMERIC(19,4)::text AS total_cost,
              COALESCE(inv.subtotal, pj.manual_selling_price, 0)::NUMERIC(19,4)::text AS revenue
         FROM printing_jobs pj
         LEFT JOIN invoices inv ON inv.company_id = pj.company_id AND inv.id = pj.invoice_id
        WHERE pj.company_id = $1
          AND pj.status <> 'cancelled'
          AND pj.job_date BETWEEN $2::date AND $3::date${pjBr.clause}
        ORDER BY pj.id DESC`,
      [companyId, period.startDate, period.endDate, ...pjBr.params]
    ),
    tx.query<{
      item_id: number;
      item_name: string;
      material_role: string;
      usage_unit: string;
      planned_qty: string;
      issued_qty: string;
      good_qty: string;
      waste_qty: string;
    }>(
      `SELECT jmr.raw_material_item_id AS item_id,
              ii.name AS item_name,
              jmr.material_role,
              jmr.usage_unit,
              COALESCE(SUM(jmr.planned_usage_qty), 0)::NUMERIC(19,6)::text AS planned_qty,
              COALESCE(SUM(jmr.issued_usage_qty), 0)::NUMERIC(19,6)::text AS issued_qty,
              COALESCE(SUM(jmr.actual_good_usage_qty), 0)::NUMERIC(19,6)::text AS good_qty,
              COALESCE(SUM(jmr.waste_usage_qty), 0)::NUMERIC(19,6)::text AS waste_qty
         FROM job_material_requirements jmr
         JOIN printing_jobs pj ON pj.company_id = jmr.company_id AND pj.id = jmr.printing_job_id
         JOIN inventory_items ii ON ii.company_id = jmr.company_id AND ii.id = jmr.raw_material_item_id
        WHERE jmr.company_id = $1
          AND pj.status <> 'cancelled'
          AND pj.job_date BETWEEN $2::date AND $3::date${pjBr.clause}
        GROUP BY jmr.raw_material_item_id, ii.name, jmr.material_role, jmr.usage_unit
        ORDER BY waste_qty DESC, ii.name ASC`,
      [companyId, period.startDate, period.endDate, ...pjBr.params]
    ),
    tx.query<{ reason: string; job_cnt: string; waste_cost: string }>(
      `SELECT COALESCE(NULLIF(TRIM(jmr.waste_reason), ''), 'Unspecified Process Waste') AS reason,
              COUNT(DISTINCT jmr.printing_job_id)::text AS job_cnt,
              COALESCE(SUM(jmr.waste_usage_qty * jmr.issued_avg_unit_cost), 0)::NUMERIC(19,4)::text AS waste_cost
         FROM job_material_requirements jmr
         JOIN printing_jobs pj ON pj.company_id = jmr.company_id AND pj.id = jmr.printing_job_id
        WHERE jmr.company_id = $1
          AND jmr.waste_usage_qty > 0
          AND pj.job_date BETWEEN $2::date AND $3::date${pjBr.clause}
        GROUP BY 1
        ORDER BY waste_cost DESC`,
      [companyId, period.startDate, period.endDate, ...pjBr.params]
    ),
    tx.query<{ branch_name: string; job_cnt: string; waste_cost: string }>(
      `SELECT COALESCE(cb.branch_name, 'Head Office (Unassigned)') AS branch_name,
              COUNT(*)::text AS job_cnt,
              COALESCE(SUM(pj.actual_waste_cost), 0)::NUMERIC(19,4)::text AS waste_cost
         FROM printing_jobs pj
         LEFT JOIN customer_branches cb ON cb.company_id = pj.company_id AND cb.id = pj.branch_id
        WHERE pj.company_id = $1
          AND pj.status <> 'cancelled'
          AND pj.actual_waste_cost > 0
          AND pj.job_date BETWEEN $2::date AND $3::date${pjBr.clause}
        GROUP BY 1
        ORDER BY waste_cost DESC`,
      [companyId, period.startDate, period.endDate, ...pjBr.params]
    ),
  ]);

  let completed = 0;
  let delayed = 0;
  let turnaroundSum = 0;
  let turnaroundCnt = 0;
  let totMat4 = 0n;
  let totWaste4 = 0n;
  let reprintCount = 0;
  let repInt4 = 0n;
  let repCust4 = 0n;
  let repUncl4 = 0n;

  const flaggedJobs: ProductionWastageReport['flaggedJobs'] = [];

  for (const j of jobsRes.rows) {
    const isCompleted = ['completed', 'delivered', 'ready'].includes(j.status);
    if (isCompleted) {
      completed += 1;
      if (j.completed_at) {
        const dt = Math.max(0, diffDaysSigned(j.job_date.slice(0, 10), j.completed_at.slice(0, 10)));
        turnaroundSum += dt;
        turnaroundCnt += 1;
      }
    }
    const isDelayed = Boolean(j.due_date && !isCompleted && j.due_date.slice(0, 10) < today);
    if (isDelayed) delayed += 1;

    const actSum4 =
      p4(j.actual_material_cost) +
      p4(j.actual_waste_cost) +
      p4(j.actual_labour_cost) +
      p4(j.actual_machine_cost);
    const totalCost4 = actSum4 > 0n ? actSum4 : p4(j.total_cost);
    const waste4 = p4(j.actual_waste_cost);
    const rev4 = p4(j.revenue);
    totMat4 += p4(j.actual_material_cost) > 0n ? p4(j.actual_material_cost) : p4(j.total_cost);
    totWaste4 += waste4;

    const isReprint = j.reprint_of_job_id !== null;
    if (isReprint) {
      reprintCount += 1;
      if (j.reprint_charge_type === 'internal_error') repInt4 += totalCost4;
      else if (j.reprint_charge_type === 'customer_charged') repCust4 += totalCost4;
      else repUncl4 += totalCost4;
    }

    const marginStr = computePctString(rev4 - totalCost4, rev4) ?? '0.00';
    if (isDelayed || isReprint || waste4 > 0n || (rev4 > 0n && Number(marginStr) < 15)) {
      flaggedJobs.push({
        jobId: Number(j.id),
        jobNumber: j.job_number,
        title: j.title,
        status: j.status,
        dueDate: j.due_date ? j.due_date.slice(0, 10) : null,
        isDelayed,
        isReprint,
        reprintChargeType: j.reprint_charge_type,
        totalCost: toMoneyNumber(totalCost4),
        wasteCost: toMoneyNumber(waste4),
        revenue: toMoneyNumber(rev4),
        marginPct: marginStr,
        drilldownRoute: '#/workspace/printing',
      });
    }
  }

  return {
    period,
    summary: {
      jobsReceived: jobsRes.rows.length,
      jobsCompleted: completed,
      jobsDelayed: delayed,
      avgTurnaroundDays: turnaroundCnt > 0 ? Math.round((turnaroundSum / turnaroundCnt) * 10) / 10 : null,
      turnaroundIsEstimated: true,
      turnaroundBasisNote:
        'Estimated from printing_jobs.updated_at because printing_jobs has no dedicated completed_at timestamp.',
      totalMaterialCost: toMoneyNumber(totMat4),
      totalWasteCost: toMoneyNumber(totWaste4),
      reprintCount,
      reprintCostInternal: toMoneyNumber(repInt4),
      reprintCostCustomerCharged: toMoneyNumber(repCust4),
      reprintCostUnclassified: toMoneyNumber(repUncl4),
    },
    materialVarianceByUnit: matRes.rows.map(m => {
      const planned = Number(m.planned_qty || 0);
      const issued = Number(m.issued_qty || 0);
      const good = Number(m.good_qty || 0);
      const waste = Number(m.waste_qty || 0);
      return {
        itemId: Number(m.item_id),
        itemName: m.item_name,
        materialRole: m.material_role,
        usageUnit: m.usage_unit,
        plannedQty: Math.round(planned * 100) / 100,
        issuedQty: Math.round(issued * 100) / 100,
        actualGoodQty: Math.round(good * 100) / 100,
        wasteQty: Math.round(waste * 100) / 100,
        varianceQty: Math.round((good + waste - planned) * 100) / 100,
        wastePct: issued > 0 ? ((waste / issued) * 100).toFixed(2) : '0.00',
      };
    }),
    wastageByReason: reasonRes.rows.map(r => ({
      reason: r.reason,
      jobCount: Number(r.job_cnt),
      wasteCost: toMoneyNumber(p4(r.waste_cost)),
    })),
    wastageByBranch: branchWasteRes.rows.map(r => ({
      branchName: r.branch_name,
      jobCount: Number(r.job_cnt),
      wasteCost: toMoneyNumber(p4(r.waste_cost)),
    })),
    flaggedJobs: flaggedJobs.slice(0, 50),
    unitIntegrityNote:
      'Material consumption and wastage variances are grouped strictly by (material_role, usage_unit). Paper reams, converted sheets, and press impressions are never added together.',
  };
}

// ─── PHASE J: Budget vs Actual Performance ──────────────────────────────────

export interface BudgetVsActualIntelligence {
  fiscalYear: number;
  startMonth: number;
  endMonth: number;
  startDate: string;
  endDate: string;
  basis: 'accrual';
  summary: {
    budgetedRevenue: number;
    actualRevenue: number;
    revenueVariancePct: string | null;
    budgetedExpenses: number;
    actualExpenses: number;
    expenseVariancePct: string | null;
    budgetedGrossProfit: number;
    actualGrossProfit: number;
    budgetedOperatingProfit: number;
    actualOperatingProfit: number;
    utilizationPct: string | null;
  };
  lines: Array<{
    accountId: number;
    code: string;
    name: string;
    accountType: string;
    budget: number;
    actual: number;
    variance: number;
    variancePct: string | null;
    utilizationPct: string | null;
    favorable: boolean;
    exceptionFlag: 'none' | 'overspending' | 'underperforming_revenue' | 'budget_exhaustion';
  }>;
  exceptions: Array<{ code: string; accountName: string; message: string; severity: 'warning' | 'critical' }>;
  branchBudgetScopeNote: string;
}

export async function getBudgetVsActualIntelligence(
  tx: Transaction,
  companyId: number,
  options: { fiscalYear?: number; startMonth?: number; endMonth?: number }
): Promise<BudgetVsActualIntelligence> {
  const today = await getDbTodayIso(tx);
  const fy = Number(options.fiscalYear) || Number(today.slice(0, 4));
  const startMonth = Math.min(12, Math.max(1, Number(options.startMonth || 1)));
  const endMonth = Math.min(12, Math.max(startMonth, Number(options.endMonth || 12)));

  const base = await getBudgetVsActualReport(tx, companyId, fy, startMonth, endMonth);

  let budRev4 = 0n;
  let actRev4 = 0n;
  let budCogs4 = 0n;
  let actCogs4 = 0n;
  let budOpex4 = 0n;
  let actOpex4 = 0n;
  const exceptions: BudgetVsActualIntelligence['exceptions'] = [];

  const lines = base.lines.map(l => {
    const b4 = p4(l.budget);
    const a4 = p4(l.actual);
    const v4 = a4 - b4;
    const isIncome = l.accountType === 'Income' || l.accountType === 'OtherIncome';
    const isCogs = l.accountType === 'CostOfGoodsSold';
    if (isIncome) {
      budRev4 += b4;
      actRev4 += a4;
    } else if (isCogs) {
      budCogs4 += b4;
      actCogs4 += a4;
    } else {
      budOpex4 += b4;
      actOpex4 += a4;
    }

    const variancePct = b4 !== 0n ? computePctString(v4, b4 < 0n ? -b4 : b4) : null;
    const utilizationPct = b4 > 0n ? computePctString(a4, b4) : null;
    let exceptionFlag: BudgetVsActualIntelligence['lines'][number]['exceptionFlag'] = 'none';
    if (!isIncome && b4 > 0n && a4 > b4) {
      exceptionFlag = 'overspending';
      exceptions.push({
        code: 'overspending',
        accountName: `${l.code} ${l.name}`.trim(),
        message: `Actual ${formatDecimal2(a4)} exceeds approved budget ${formatDecimal2(b4)} (${variancePct}% over).`,
        severity: a4 > applyPercent4(b4, 100) + roundDivHalfUp(b4 * 15n, 100n) ? 'critical' : 'warning',
      });
    } else if (!isIncome && b4 > 0n && a4 >= applyPercent4(b4, 90)) {
      exceptionFlag = 'budget_exhaustion';
      exceptions.push({
        code: 'budget_exhaustion',
        accountName: `${l.code} ${l.name}`.trim(),
        message: `Budget utilization at ${utilizationPct}% (${formatDecimal2(a4)} / ${formatDecimal2(b4)}).`,
        severity: 'warning',
      });
    } else if (isIncome && b4 > 0n && a4 < applyPercent4(b4, 80)) {
      exceptionFlag = 'underperforming_revenue';
      exceptions.push({
        code: 'underperforming_revenue',
        accountName: `${l.code} ${l.name}`.trim(),
        message: `Revenue actual ${formatDecimal2(a4)} is below 80% of budget ${formatDecimal2(b4)}.`,
        severity: 'warning',
      });
    }

    return {
      ...l,
      variancePct,
      utilizationPct,
      exceptionFlag,
    };
  });

  const budExp4 = budCogs4 + budOpex4;
  const actExp4 = actCogs4 + actOpex4;

  return {
    fiscalYear: base.fiscalYear,
    startMonth: base.startMonth,
    endMonth: base.endMonth,
    startDate: base.startDate,
    endDate: base.endDate,
    basis: 'accrual',
    summary: {
      budgetedRevenue: toMoneyNumber(budRev4),
      actualRevenue: toMoneyNumber(actRev4),
      revenueVariancePct: budRev4 > 0n ? computePctString(actRev4 - budRev4, budRev4) : null,
      budgetedExpenses: toMoneyNumber(budExp4),
      actualExpenses: toMoneyNumber(actExp4),
      expenseVariancePct: budExp4 > 0n ? computePctString(actExp4 - budExp4, budExp4) : null,
      budgetedGrossProfit: toMoneyNumber(budRev4 - budCogs4),
      actualGrossProfit: toMoneyNumber(actRev4 - actCogs4),
      budgetedOperatingProfit: toMoneyNumber(budRev4 - budCogs4 - budOpex4),
      actualOperatingProfit: toMoneyNumber(actRev4 - actCogs4 - actOpex4),
      utilizationPct: budExp4 > 0n ? computePctString(actExp4, budExp4) : null,
    },
    lines,
    exceptions,
    branchBudgetScopeNote:
      'Existing budgets table stores company-level account budgets by fiscal year/month (and optional class_id). Branch-level budget variance is not invented where no branch budget exists; approved budgets are never auto-modified.',
  };
}

// ─── PHASE K: Consolidated Management Exception Centre ──────────────────────

export interface ManagementExceptionItem {
  id: string;
  alertId: number | null;
  category: 'financial' | 'inventory' | 'production' | 'sales' | 'operations';
  severity: 'critical' | 'high' | 'medium' | 'low';
  title: string;
  description: string;
  evidence: string;
  impact: string;
  recommendedAction: string;
  detectedAt: string;
  status: 'open' | 'acknowledged' | 'resolved' | 'dismissed';
  drilldownRoute: string;
  source: 'persisted_alert' | 'live_check';
}

export async function getManagementExceptions(
  tx: Transaction,
  companyId: number,
  options: {
    status?: string;
    category?: string;
    allowedBranchIds: number[] | null;
  }
): Promise<{
  counts: { critical: number; high: number; medium: number; low: number; total: number };
  exceptions: ManagementExceptionItem[];
  supportedStatuses: string[];
}> {
  const today = await getDbTodayIso(tx);
  const statusFilter = options.status && options.status !== 'all' ? options.status : undefined;
  const alerts = await listAnomalyAlerts(tx, companyId, statusFilter);

  const items: ManagementExceptionItem[] = [];
  const seenKeys = new Set<string>();

  const mapSeverity = (s: string): ManagementExceptionItem['severity'] => {
    const low = (s || '').toLowerCase();
    if (low === 'critical') return 'critical';
    if (low === 'high' || low === 'error') return 'high';
    if (low === 'medium' || low === 'warning') return 'medium';
    return 'low';
  };
  const mapCategory = (t: string): ManagementExceptionItem['category'] => {
    if (/overdue|receivable|cash|budget|expense|margin|reconcil/i.test(t)) return 'financial';
    if (/stock|inventory|fifo|lot|reorder|slow/i.test(t)) return 'inventory';
    if (/job|print|waste|reprint|delay/i.test(t)) return 'production';
    if (/quote|customer|discount|sale/i.test(t)) return 'sales';
    return 'operations';
  };
  const mapRoute = (cat: ManagementExceptionItem['category'], entityType?: string | null, entityId?: string | number | null): string => {
    if (entityType === 'invoice' && entityId) return `#/workspace/invoices/${entityId}`;
    if (entityType === 'customer' && entityId) return `#/workspace/customers/${entityId}`;
    if (entityType === 'inventory_item' && entityId) return `#/workspace/inventory/${entityId}`;
    if (cat === 'financial') return '#/workspace/invoices';
    if (cat === 'inventory') return '#/workspace/inventory';
    if (cat === 'production') return '#/workspace/printing';
    if (cat === 'sales') return '#/workspace/quotes';
    return '#/workspace/printing';
  };

  for (const a of alerts) {
    const cat = mapCategory(a.anomalyType);
    const dedupKey = `alert:${a.anomalyType}:${a.entityType || ''}:${a.entityId || ''}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    items.push({
      id: `alert-${a.id}`,
      alertId: a.id,
      category: cat,
      severity: mapSeverity(a.severity),
      title: a.anomalyType.replace(/_/g, ' '),
      description: a.description,
      evidence: typeof a.evidence === 'string' ? a.evidence : JSON.stringify(a.evidence || {}),
      impact: a.impactSummary || 'Review source record for financial or operational impact.',
      recommendedAction: a.recommendedAction || 'Inspect underlying record and update status.',
      detectedAt: String(a.lastSeenAt || a.createdAt || today).slice(0, 10),
      status: (['open', 'acknowledged', 'resolved', 'dismissed'].includes(a.status)
        ? a.status
        : 'open') as ManagementExceptionItem['status'],
      drilldownRoute: mapRoute(cat, a.entityType, a.entityId),
      source: 'persisted_alert',
    });
  }

  // Augment with live checks when viewing open or all
  if (!statusFilter || statusFilter === 'open') {
    const [overdueAr, lowStock, delayedJobs, openDisputes] = await Promise.all([
      tx.query<{ cnt: string; total: string }>(
        `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(balance_due), 0)::NUMERIC(19,4)::text AS total
           FROM invoices
          WHERE company_id = $1 AND balance_due > 0
            AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')
            AND COALESCE(due_date, invoice_date) < CURRENT_DATE - 30`,
        [companyId]
      ),
      tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM inventory_items
          WHERE company_id = $1 AND is_active = TRUE
            AND item_type <> 'printing_service' AND reorder_point > 0
            AND GREATEST(on_hand - COALESCE(reserved_qty, 0), 0) <= reorder_point`,
        [companyId]
      ),
      tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM printing_jobs
          WHERE company_id = $1
            AND status IN ('queued', 'in_production', 'finishing', 'qc_pending')
            AND due_date IS NOT NULL AND due_date < CURRENT_DATE`,
        [companyId]
      ),
      tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM delivery_disputes
          WHERE company_id = $1 AND status IN ('open', 'investigating')`,
        [companyId]
      ),
    ]);

    const overdueCnt = Number(overdueAr.rows[0]?.cnt ?? 0);
    if (overdueCnt > 0 && !seenKeys.has('live:overdue_ar_30')) {
      items.push({
        id: 'live-overdue-ar',
        alertId: null,
        category: 'financial',
        severity: overdueCnt >= 5 ? 'critical' : 'high',
        title: 'Overdue Receivables (>30 Days)',
        description: `${overdueCnt} posted invoice(s) are more than 30 days past due date.`,
        evidence: `Total overdue balance: ${formatDecimal2(p4(overdueAr.rows[0]?.total))}`,
        impact: 'Directly ties up working capital and increases bad-debt exposure.',
        recommendedAction: 'Review aged invoices and coordinate collection follow-up with account owners.',
        detectedAt: today,
        status: 'open',
        drilldownRoute: '#/workspace/invoices',
        source: 'live_check',
      });
    }
    const lowStockCnt = Number(lowStock.rows[0]?.cnt ?? 0);
    if (lowStockCnt > 0) {
      items.push({
        id: 'live-low-stock',
        alertId: null,
        category: 'inventory',
        severity: 'high',
        title: 'Stock Shortages Below Reorder Point',
        description: `${lowStockCnt} active item(s) have available stock (on-hand minus reserved) at or below reorder point.`,
        evidence: `Threshold: available_qty <= reorder_point`,
        impact: 'Risk of production delays or unfulfilled customer orders.',
        recommendedAction: 'Open Stock Investment tab to review incoming POs and authorized reorder quantities.',
        detectedAt: today,
        status: 'open',
        drilldownRoute: '#/workspace/inventory',
        source: 'live_check',
      });
    }
    const delayedCnt = Number(delayedJobs.rows[0]?.cnt ?? 0);
    if (delayedCnt > 0) {
      items.push({
        id: 'live-delayed-jobs',
        alertId: null,
        category: 'production',
        severity: delayedCnt >= 3 ? 'high' : 'medium',
        title: 'Delayed Printing Jobs',
        description: `${delayedCnt} active production job(s) have passed their scheduled due date.`,
        evidence: `Checked against printing_jobs.due_date < ${today}`,
        impact: 'May trigger customer disputes or contract SLA penalties.',
        recommendedAction: 'Prioritise overdue jobs on the press schedule and notify affected customers.',
        detectedAt: today,
        status: 'open',
        drilldownRoute: '#/workspace/printing',
        source: 'live_check',
      });
    }
    const disputeCnt = Number(openDisputes.rows[0]?.cnt ?? 0);
    if (disputeCnt > 0) {
      items.push({
        id: 'live-open-disputes',
        alertId: null,
        category: 'operations',
        severity: 'medium',
        title: 'Open Delivery Disputes',
        description: `${disputeCnt} delivery dispute(s) remain open or under investigation.`,
        evidence: 'Source: delivery_disputes table',
        impact: 'May delay invoice collection or require replacement/credit memo review.',
        recommendedAction: 'Resolve disputes in Dispatch/Deliveries before escalating collections.',
        detectedAt: today,
        status: 'open',
        drilldownRoute: '#/workspace/printing',
        source: 'live_check',
      });
    }
  }

  const filtered = options.category && options.category !== 'all'
    ? items.filter(it => it.category === options.category)
    : items;

  const sevRank: Record<ManagementExceptionItem['severity'], number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
  };
  filtered.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);

  return {
    counts: {
      critical: filtered.filter(i => i.severity === 'critical').length,
      high: filtered.filter(i => i.severity === 'high').length,
      medium: filtered.filter(i => i.severity === 'medium').length,
      low: filtered.filter(i => i.severity === 'low').length,
      total: filtered.length,
    },
    exceptions: filtered,
    supportedStatuses: ['open', 'acknowledged', 'resolved', 'dismissed'],
  };
}

export async function refreshManagementExceptions(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string; role: CompanyRole }
): Promise<{ refreshedAlerts: number }> {
  const alerts = await detectAnomalies(tx, companyId);
  await runPredictiveChecks(tx, companyId);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BI_EXCEPTIONS_REFRESHED',
    tableName: 'ai_anomaly_alerts',
    recordId: companyId,
    newValues: { openAlerts: alerts.length },
  });
  return { refreshedAlerts: alerts.length };
}

export async function updateManagementExceptionStatus(
  tx: Transaction,
  companyId: number,
  actor: { userId: number; username: string; role: CompanyRole },
  alertId: number,
  status: string
) {
  const updated = await setAnomalyStatus(
    tx,
    companyId,
    { userId: actor.userId, username: actor.username, role: actor.role },
    alertId,
    status
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BI_EXCEPTION_STATUS_UPDATED',
    tableName: 'ai_anomaly_alerts',
    recordId: alertId,
    newValues: { status },
  });
  return updated;
}

// ─── PHASE 2: Customer Retention & Sales Growth Intelligence ────────────────

export interface CustomerRetentionRow {
  customerId: number;
  companyName: string;
  customerType: string;
  totalOrders: number;
  lifetimeRevenue: number;
  averageOrderValue: number;
  lastOrderDate: string | null;
  daysSinceLastOrder: number | null;
  ordersLast90d: number;
  ordersPrev90d: number;
  isRepeatCustomer: boolean;
  isInactive: boolean;
  isDecliningFrequency: boolean;
  openQuotesCount: number;
  openQuotesValue: number;
  recommendedDraftAction: string | null;
}

export interface CustomerRetentionAndGrowthReport {
  asOfDate: string;
  inactiveThresholdDays: number;
  lifetimeRevenueDefinition: string;
  summary: {
    activeOrderingCustomers: number;
    repeatCustomers: number;
    repeatRatePct: string | null;
    retentionRate90dPct: string | null;
    inactiveCustomersCount: number;
    decliningFrequencyCount: number;
    averageOrderValue: number;
    totalLifetimeRevenue: number;
    openQuoteOpportunitiesCount: number;
    openQuoteOpportunitiesValue: number;
  };
  salesByProductCategory: Array<{
    itemType: string;
    revenue: number;
    invoiceLines: number;
  }>;
  customers: CustomerRetentionRow[];
  governanceNote: string;
}

export async function getCustomerRetentionAndGrowthBI(
  tx: Transaction,
  companyId: number,
  options: { inactiveDays?: number; allowedBranchIds?: number[] | null; branchIdParam?: string | null } = {}
): Promise<CustomerRetentionAndGrowthReport> {
  const inactiveDays = Math.max(30, Math.min(365, Number(options.inactiveDays || 90)));
  const asOfDate = await getDbTodayIso(tx);
  const scope = resolveBranchScope({
    allowedBranchIds: options.allowedBranchIds ?? null,
    branchIdParam: options.branchIdParam ?? null,
  });

  const branchCondInv =
    scope.branchIds === null
      ? ''
      : scope.selectedBranchId !== null
      ? ` AND i.branch_id = ${Number(scope.selectedBranchId)}`
      : scope.mode === 'head_office'
      ? ` AND i.branch_id IS NULL`
      : '';

  const custRes = await tx.query<any>(
    `WITH inv_agg AS (
       SELECT i.customer_id,
              COUNT(*) FILTER (WHERE i.status NOT IN ('voided', 'draft'))::int AS total_orders,
              COALESCE(SUM(i.total) FILTER (WHERE i.status NOT IN ('voided', 'draft')), 0)::text AS gross_billed,
              MAX(i.invoice_date) FILTER (WHERE i.status NOT IN ('voided', 'draft'))::text AS last_order_date,
              COUNT(*) FILTER (WHERE i.status NOT IN ('voided', 'draft') AND i.invoice_date >= CURRENT_DATE - 90)::int AS orders_90d,
              COUNT(*) FILTER (WHERE i.status NOT IN ('voided', 'draft') AND i.invoice_date >= CURRENT_DATE - 180 AND i.invoice_date < CURRENT_DATE - 90)::int AS orders_prev_90d
         FROM invoices i
        WHERE i.company_id = $1${branchCondInv}
        GROUP BY i.customer_id
     ),
     cm_agg AS (
       SELECT cm.customer_id,
              COALESCE(SUM(cm.total), 0)::text AS credit_total
         FROM credit_memos cm
        WHERE cm.company_id = $1 AND cm.status <> 'voided'
        GROUP BY cm.customer_id
     ),
     q_agg AS (
       SELECT q.customer_id,
              COUNT(DISTINCT q.id)::int AS open_quotes,
              COALESCE(SUM(q.total), 0)::text AS open_quotes_value
         FROM quotes q
        WHERE q.company_id = $1 AND q.status IN ('draft', 'sent')
        GROUP BY q.customer_id
     )
     SELECT c.id AS customer_id, c.company_name, c.customer_type,
            COALESCE(ia.total_orders, 0) AS total_orders,
            COALESCE(ia.gross_billed, '0') AS gross_billed,
            ia.last_order_date,
            COALESCE(ia.orders_90d, 0) AS orders_90d,
            COALESCE(ia.orders_prev_90d, 0) AS orders_prev_90d,
            COALESCE(cm.credit_total, '0') AS credit_total,
            COALESCE(qa.open_quotes, 0) AS open_quotes,
            COALESCE(qa.open_quotes_value, '0') AS open_quotes_value
       FROM customers c
       LEFT JOIN inv_agg ia ON ia.customer_id = c.id
       LEFT JOIN cm_agg cm ON cm.customer_id = c.id
       LEFT JOIN q_agg qa ON qa.customer_id = c.id
      WHERE c.company_id = $1 AND c.is_active = TRUE
        AND (COALESCE(ia.total_orders, 0) > 0 OR COALESCE(qa.open_quotes, 0) > 0)
      ORDER BY COALESCE(ia.total_orders, 0) DESC, c.id ASC
      LIMIT 200`,
    [companyId]
  );

  let activeOrderingCustomers = 0;
  let repeatCustomers = 0;
  let retainedFromPrev90 = 0;
  let activeInPrev90 = 0;
  let inactiveCustomersCount = 0;
  let decliningFrequencyCount = 0;
  let totalOrdersAll = 0;
  let totalLifetimeRev4 = 0n;
  let openQuoteOpportunitiesCount = 0;
  let openQuoteOpportunitiesValue4 = 0n;

  const customers: CustomerRetentionRow[] = custRes.rows.map(r => {
    const totalOrders = Number(r.total_orders || 0);
    const ltv4 = p4(r.gross_billed || 0) - p4(r.credit_total || 0);
    const safeLtv4 = ltv4 > 0n ? ltv4 : 0n;
    const aov4 = totalOrders > 0 ? roundDivHalfUp(safeLtv4, BigInt(totalOrders)) : 0n;
    const lastOrderDate = r.last_order_date ? String(r.last_order_date).slice(0, 10) : null;
    const daysSinceLastOrder = lastOrderDate ? Math.max(0, diffDaysSigned(lastOrderDate, asOfDate)) : null;
    const ordersLast90d = Number(r.orders_90d || 0);
    const ordersPrev90d = Number(r.orders_prev_90d || 0);
    const openQuotesCount = Number(r.open_quotes || 0);
    const openQuotesVal4 = p4(r.open_quotes_value || 0);

    const isRepeatCustomer = totalOrders >= 2;
    const isInactive = daysSinceLastOrder !== null && daysSinceLastOrder >= inactiveDays;
    const isDecliningFrequency = ordersPrev90d > 0 && ordersLast90d < ordersPrev90d;

    if (totalOrders > 0) {
      activeOrderingCustomers += 1;
      totalOrdersAll += totalOrders;
      totalLifetimeRev4 += safeLtv4;
      if (isRepeatCustomer) repeatCustomers += 1;
      if (isInactive) inactiveCustomersCount += 1;
      if (isDecliningFrequency) decliningFrequencyCount += 1;
    }
    if (ordersPrev90d > 0) {
      activeInPrev90 += 1;
      if (ordersLast90d > 0) retainedFromPrev90 += 1;
    }
    openQuoteOpportunitiesCount += openQuotesCount;
    openQuoteOpportunitiesValue4 += openQuotesVal4;

    let recommendedDraftAction: string | null = null;
    if (openQuotesCount > 0) {
      recommendedDraftAction = `Draft follow-up on ${openQuotesCount} open quotation(s) (human review required).`;
    } else if (isInactive && isRepeatCustomer) {
      recommendedDraftAction = `Draft check-in message for returning customer inactive ${daysSinceLastOrder} days.`;
    } else if (isDecliningFrequency) {
      recommendedDraftAction = `Review declining order cadence (${ordersPrev90d} → ${ordersLast90d} orders / 90d).`;
    }

    return {
      customerId: Number(r.customer_id),
      companyName: r.company_name,
      customerType: r.customer_type,
      totalOrders,
      lifetimeRevenue: toMoneyNumber(safeLtv4),
      averageOrderValue: toMoneyNumber(aov4),
      lastOrderDate,
      daysSinceLastOrder,
      ordersLast90d,
      ordersPrev90d,
      isRepeatCustomer,
      isInactive,
      isDecliningFrequency,
      openQuotesCount,
      openQuotesValue: toMoneyNumber(openQuotesVal4),
      recommendedDraftAction,
    };
  });

  customers.sort((a, b) => b.lifetimeRevenue - a.lifetimeRevenue);

  const catRes = await tx.query<{ item_type: string; revenue: string; lines: string }>(
    `SELECT COALESCE(it.item_type, 'unlinked_service') AS item_type,
            COALESCE(SUM(il.amount), 0)::text AS revenue,
            COUNT(il.id)::text AS lines
       FROM invoice_lines il
       JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
       LEFT JOIN inventory_items it ON it.company_id = il.company_id AND it.id = il.item_id
      WHERE il.company_id = $1 AND i.status NOT IN ('voided', 'draft')${branchCondInv}
      GROUP BY 1
      ORDER BY SUM(il.amount) DESC`,
    [companyId]
  ).catch(() => ({ rows: [] as any[] }));

  const overallAov4 =
    totalOrdersAll > 0 ? roundDivHalfUp(totalLifetimeRev4, BigInt(totalOrdersAll)) : 0n;

  return {
    asOfDate,
    inactiveThresholdDays: inactiveDays,
    lifetimeRevenueDefinition:
      'Cumulative posted non-voided, non-draft invoice totals minus non-voided credit memos (BigInt SCALE4 HALF_UP).',
    summary: {
      activeOrderingCustomers,
      repeatCustomers,
      repeatRatePct:
        activeOrderingCustomers > 0
          ? computePctString(BigInt(repeatCustomers), BigInt(activeOrderingCustomers))
          : null,
      retentionRate90dPct:
        activeInPrev90 > 0
          ? computePctString(BigInt(retainedFromPrev90), BigInt(activeInPrev90))
          : null,
      inactiveCustomersCount,
      decliningFrequencyCount,
      averageOrderValue: toMoneyNumber(overallAov4),
      totalLifetimeRevenue: toMoneyNumber(totalLifetimeRev4),
      openQuoteOpportunitiesCount,
      openQuoteOpportunitiesValue: toMoneyNumber(openQuoteOpportunitiesValue4),
    },
    salesByProductCategory: catRes.rows.map(r => ({
      itemType: r.item_type,
      revenue: toMoneyNumber(p4(r.revenue || 0)),
      invoiceLines: Number(r.lines || 0),
    })),
    customers,
    governanceNote:
      'All metrics come from authoritative posted records; open quote opportunities are deduplicated by distinct quote id. Draft recommendations never auto-contact customers or post financials.',
  };
}

