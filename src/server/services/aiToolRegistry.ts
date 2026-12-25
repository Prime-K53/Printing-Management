/**
 * Prime Intelligence — Typed, RBAC-gated, RLS-scoped Tool Registry.
 *
 * Wraps real Prime ERP services and parameterized PostgreSQL queries so
 * natural-language investigations, specialist agents, workflows, and
 * automations all share ONE authoritative, permission-checked execution layer.
 */
import type { Transaction } from '@electric-sql/pglite';
import { hasPermission, isValidCompanyRole, type CompanyRole, type Permission } from '../permissions.ts';
import { getCashFlowForecast, getCustomerPurchasingTrends, getMachineUtilisationAndEfficiency, getProductionDemandForecast, getSupplierPerformance } from './biForecastingService.ts';
import { getProductionPlanningOverview } from './productionPlanningService.ts';
import { getEstimateVsActualReport, getPrintingJobProfitability } from './operationalReports.ts';
import { getConfiguredAiSettings } from './settingsService.ts';
import { createHash } from 'node:crypto';
import {
  buildSpecialistFindings,
  detectAndResolveSpecialistConflicts,
  getSpecialistForTool,
  selectSpecialistsForTools,
  type SpecialistConflict,
  type SpecialistFinding,
} from './aiSpecialistAgents.ts';

export type AuthorityLevel = 'observe' | 'recommend' | 'prepare' | 'execute';

export interface AiEntityContext {
  moduleName?: string | null;
  entityType?: string | null;
  entityId?: number | string | null;
  label?: string | null;
}

export interface ToolCitation {
  kind: string;
  id: number | string;
  label: string;
  routeViewId?: string;
}

export interface ToolKpiCard {
  label: string;
  value: string;
  detail?: string;
  tone?: 'default' | 'success' | 'warning' | 'danger';
}

export interface ToolTable {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
}

export interface ToolResult {
  toolId: string;
  title: string;
  summary: string;
  kpis: ToolKpiCard[];
  tables: ToolTable[];
  citations: ToolCitation[];
  data: Record<string, unknown>;
  warnings: string[];
}

export interface AiToolDefinition {
  id: string;
  name: string;
  domain: 'finance' | 'printing' | 'inventory' | 'procurement' | 'commercial' | 'predictive' | 'documents';
  authorityLevel: AuthorityLevel;
  requiredPermissions: Permission[];
  description: string;
  execute: (tx: Transaction, companyId: number, params: Record<string, unknown>) => Promise<ToolResult>;
}

function money(v: unknown): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function num(v: unknown, digits = 1): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function monthRange(offsetMonths = 0): { start: string; end: string; label: string } {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + offsetMonths;
  const start = new Date(Date.UTC(y, m, 1));
  const end = new Date(Date.UTC(y, m + 1, 0));
  return {
    start: isoDate(start),
    end: isoDate(end),
    label: start.toISOString().slice(0, 7),
  };
}

export const AI_TOOLS: AiToolDefinition[] = [
  {
    id: 'period_comparison',
    name: 'Month-over-Month Financial Comparison',
    domain: 'finance',
    authorityLevel: 'observe',
    requiredPermissions: ['reports:read'],
    description: 'Compares this month vs last month invoiced revenue, billed expenses, gross collections, and net variance.',
    execute: async (tx, companyId) => {
      const cur = monthRange(0);
      const prev = monthRange(-1);
      const [curInv, prevInv, curBill, prevBill, curPay, prevPay] = await Promise.all([
        tx.query<{ total: string; count: number }>(
          `SELECT COALESCE(SUM(total),0)::text AS total, COUNT(*)::int AS count FROM invoices
            WHERE company_id = $1 AND status <> 'voided' AND invoice_date BETWEEN $2::date AND $3::date`,
          [companyId, cur.start, cur.end]
        ),
        tx.query<{ total: string; count: number }>(
          `SELECT COALESCE(SUM(total),0)::text AS total, COUNT(*)::int AS count FROM invoices
            WHERE company_id = $1 AND status <> 'voided' AND invoice_date BETWEEN $2::date AND $3::date`,
          [companyId, prev.start, prev.end]
        ),
        tx.query<{ total: string; count: number }>(
          `SELECT COALESCE(SUM(total),0)::text AS total, COUNT(*)::int AS count FROM bills
            WHERE company_id = $1 AND status <> 'voided' AND bill_date BETWEEN $2::date AND $3::date`,
          [companyId, cur.start, cur.end]
        ),
        tx.query<{ total: string; count: number }>(
          `SELECT COALESCE(SUM(total),0)::text AS total, COUNT(*)::int AS count FROM bills
            WHERE company_id = $1 AND status <> 'voided' AND bill_date BETWEEN $2::date AND $3::date`,
          [companyId, prev.start, prev.end]
        ),
        tx.query<{ total: string }>(
          `SELECT COALESCE(SUM(amount),0)::text AS total FROM payments
            WHERE company_id = $1 AND is_voided = FALSE AND payment_date BETWEEN $2::date AND $3::date`,
          [companyId, cur.start, cur.end]
        ).catch(() => ({ rows: [{ total: '0' }] })),
        tx.query<{ total: string }>(
          `SELECT COALESCE(SUM(amount),0)::text AS total FROM payments
            WHERE company_id = $1 AND is_voided = FALSE AND payment_date BETWEEN $2::date AND $3::date`,
          [companyId, prev.start, prev.end]
        ).catch(() => ({ rows: [{ total: '0' }] })),
      ]);

      const cRev = Number(curInv.rows[0]?.total ?? 0);
      const pRev = Number(prevInv.rows[0]?.total ?? 0);
      const cExp = Number(curBill.rows[0]?.total ?? 0);
      const pExp = Number(prevBill.rows[0]?.total ?? 0);
      const cCol = Number(curPay.rows[0]?.total ?? 0);
      const pCol = Number(prevPay.rows[0]?.total ?? 0);
      const revDelta = cRev - pRev;
      const revPct = pRev > 0 ? ((revDelta / pRev) * 100) : null;
      const cNet = cRev - cExp;
      const pNet = pRev - pExp;

      return {
        toolId: 'period_comparison',
        title: `Performance Comparison (${cur.label} vs ${prev.label})`,
        summary: `Invoiced revenue is ${money(cRev)} in ${cur.label} vs ${money(pRev)} in ${prev.label}${revPct !== null ? ` (${revPct >= 0 ? '+' : ''}${revPct.toFixed(1)}%)` : ''}. Billed expenses are ${money(cExp)} vs ${money(pExp)}, leaving an operating invoice-minus-bill margin of ${money(cNet)} (prior: ${money(pNet)}).`,
        kpis: [
          { label: `Revenue (${cur.label})`, value: money(cRev), detail: `Prior: ${money(pRev)}`, tone: revDelta >= 0 ? 'success' : 'warning' },
          { label: `Billed Expenses (${cur.label})`, value: money(cExp), detail: `Prior: ${money(pExp)}`, tone: cExp <= pExp ? 'success' : 'warning' },
          { label: 'Operating Spread', value: money(cNet), detail: `Prior: ${money(pNet)}`, tone: cNet >= 0 ? 'success' : 'danger' },
          { label: 'Customer Collections', value: money(cCol), detail: `Prior: ${money(pCol)}` },
        ],
        tables: [{
          title: 'Monthly Comparison',
          columns: ['Metric', prev.label, cur.label, 'Variance'],
          rows: [
            ['Invoiced Revenue', money(pRev), money(cRev), money(revDelta)],
            ['Billed Expenses', money(pExp), money(cExp), money(cExp - pExp)],
            ['Operating Spread', money(pNet), money(cNet), money(cNet - pNet)],
            ['Collections', money(pCol), money(cCol), money(cCol - pCol)],
          ],
        }],
        citations: [{ kind: 'report', id: 'profit_and_loss', label: `P&L / Invoices ${cur.label} vs ${prev.label}`, routeViewId: 'reports' }],
        data: { currentPeriod: cur, previousPeriod: prev, cRev, pRev, cExp, pExp, cCol, pCol, cNet, pNet },
        warnings: pRev === 0 && cRev === 0 ? ['No posted invoice activity found in either month.'] : [],
      };
    },
  },
  {
    id: 'ar_overdue_analysis',
    name: 'Overdue Customer Receivables Analysis',
    domain: 'finance',
    authorityLevel: 'observe',
    requiredPermissions: ['invoices:read', 'customers:read'],
    description: 'Identifies overdue customer balances, aging buckets, invoice counts, and credit exposure using configured grace period.',
    execute: async (tx, companyId) => {
      const settings = await getConfiguredAiSettings(tx, companyId);
      const graceDays = settings.anomalyOverdueDaysThreshold;
      const res = await tx.query<any>(
        `SELECT c.id AS customer_id, c.company_name,
                COUNT(i.id)::int AS invoice_count,
                COALESCE(SUM(i.balance_due), 0)::text AS overdue_balance,
                MAX((CURRENT_DATE - i.due_date))::int AS max_days_overdue,
                COALESCE(c.credit_limit, 0)::text AS credit_limit
           FROM invoices i
           JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
          WHERE i.company_id = $1 AND i.balance_due > 0
            AND i.status <> 'paid' AND i.status <> 'voided'
            AND i.due_date < CURRENT_DATE - ($2 || ' days')::INTERVAL
          GROUP BY c.id, c.company_name, c.credit_limit
          ORDER BY SUM(i.balance_due) DESC
          LIMIT 25`,
        [companyId, String(graceDays)]
      );
      const totalOverdue = res.rows.reduce((s: number, r: any) => s + Number(r.overdue_balance || 0), 0);
      const totalInvoices = res.rows.reduce((s: number, r: any) => s + Number(r.invoice_count || 0), 0);
      return {
        toolId: 'ar_overdue_analysis',
        title: `Overdue Customer Balances (>${graceDays}d grace)`,
        summary: res.rows.length > 0
          ? `${res.rows.length} customer(s) hold ${totalInvoices} overdue invoice(s) totalling ${money(totalOverdue)}.`
          : `No customer invoices exceed the configured ${graceDays}-day overdue grace period.`,
        kpis: [
          { label: 'Total Overdue AR', value: money(totalOverdue), tone: totalOverdue > 0 ? 'warning' : 'success' },
          { label: 'Overdue Customers', value: String(res.rows.length) },
          { label: 'Overdue Invoices', value: String(totalInvoices) },
          { label: 'Grace Threshold', value: `${graceDays}d` },
        ],
        tables: res.rows.length > 0 ? [{
          title: 'Top Overdue Customers',
          columns: ['Customer', 'Invoices', 'Overdue Balance', 'Max Days Past Due', 'Credit Limit'],
          rows: res.rows.map((r: any) => [
            r.company_name,
            Number(r.invoice_count),
            money(r.overdue_balance),
            `${r.max_days_overdue}d`,
            Number(r.credit_limit) > 0 ? money(r.credit_limit) : '—',
          ]),
        }] : [],
        citations: res.rows.slice(0, 10).map((r: any) => ({
          kind: 'customer',
          id: Number(r.customer_id),
          label: `${r.company_name} (${money(r.overdue_balance)})`,
          routeViewId: 'customers',
        })),
        data: { graceDays, totalOverdue, totalInvoices, customers: res.rows },
        warnings: [],
      };
    },
  },
  {
    id: 'cashbook_gl_reconciliation',
    name: 'Cashbook vs General Ledger Check',
    domain: 'finance',
    authorityLevel: 'observe',
    requiredPermissions: ['banking:read', 'accounts:read'],
    description: 'Compares active bank account ledger balances against posted journal line totals to surface reconciliation differences.',
    execute: async (tx, companyId) => {
      const res = await tx.query<any>(
        `SELECT a.id, a.code, a.name,
                COALESCE(a.balance, 0)::numeric(19,4)::text AS cached_balance,
                COALESCE((
                  SELECT SUM(jl.debit - jl.credit)
                    FROM journal_lines jl
                    JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
                   WHERE jl.company_id = a.company_id AND jl.account_id = a.id
                     AND jt.is_posted = TRUE AND jl.basis IN ('both', 'accrual')
                ), 0)::numeric(19,4)::text AS gl_balance
           FROM accounts a
          WHERE a.company_id = $1 AND a.account_type = 'Bank' AND a.is_active = TRUE
          ORDER BY a.code NULLS LAST, a.id`,
        [companyId]
      );
      const rows = res.rows.map((r: any) => {
        const cached = Number(r.cached_balance || 0);
        const gl = Number(r.gl_balance || 0);
        return { ...r, diff: cached - gl, cached, gl };
      });
      const discrepancies = rows.filter((r) => Math.abs(r.diff) > 0.01);
      const totalDiff = discrepancies.reduce((s, r) => s + Math.abs(r.diff), 0);
      return {
        toolId: 'cashbook_gl_reconciliation',
        title: 'Cashbook vs General Ledger Reconciliation',
        summary: discrepancies.length > 0
          ? `${discrepancies.length} bank account(s) show cached-vs-GL differences totalling ${money(totalDiff)} absolute variance. Never force-adjust entries — inspect unposted/manual journals first.`
          : `All ${rows.length} active bank account(s) match posted General Ledger journal totals.`,
        kpis: [
          { label: 'Bank Accounts Checked', value: String(rows.length) },
          { label: 'Discrepancies', value: String(discrepancies.length), tone: discrepancies.length > 0 ? 'danger' : 'success' },
          { label: 'Abs Variance', value: money(totalDiff), tone: totalDiff > 0 ? 'warning' : 'success' },
        ],
        tables: rows.length > 0 ? [{
          title: 'Bank Account vs Posted GL Totals',
          columns: ['Account', 'Cashbook / Account Balance', 'Posted GL Sum', 'Difference'],
          rows: rows.map((r) => [`${r.code || ''} ${r.name}`.trim(), money(r.cached), money(r.gl), money(r.diff)]),
        }] : [],
        citations: rows.slice(0, 10).map((r) => ({
          kind: 'account',
          id: Number(r.id),
          label: `${r.code || ''} ${r.name}`.trim(),
          routeViewId: 'banking',
        })),
        data: { accounts: rows, discrepancyCount: discrepancies.length, totalDiff },
        warnings: discrepancies.length > 0 ? ['Review unposted drafts, opening balances, or manual journals before rebuilding balances.'] : [],
      };
    },
  },
  {
    id: 'unusual_financial_transactions',
    name: 'Unusual Transactions & Duplicate Detection',
    domain: 'finance',
    authorityLevel: 'observe',
    requiredPermissions: ['bills:read', 'journals:read'],
    description: 'Detects duplicate supplier bills, 3x outlier expenses, and unusually large posted journal entries.',
    execute: async (tx, companyId) => {
      const [dupBills, outliers, bigJournals] = await Promise.all([
        tx.query<any>(
          `SELECT vendor_id, bill_date::text AS d, total::text AS total, COUNT(*)::int AS c,
                  array_agg(bill_number ORDER BY bill_number) AS bills
             FROM bills WHERE company_id = $1 AND status <> 'voided'
            GROUP BY vendor_id, bill_date, total HAVING COUNT(*) > 1 LIMIT 20`,
          [companyId]
        ),
        tx.query<any>(
          `SELECT b.id, b.bill_number, b.total::text AS total, v.company_name,
                  (SELECT AVG(b2.total) FROM bills b2
                    WHERE b2.company_id = b.company_id AND b2.vendor_id = b.vendor_id AND b2.id <> b.id AND b2.status <> 'voided') AS avg_total
             FROM bills b
             JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
            WHERE b.company_id = $1 AND b.status <> 'voided'`,
          [companyId]
        ),
        tx.query<any>(
          `SELECT jt.id, jt.entry_number, jt.txn_date::text AS txn_date, jt.description,
                  COALESCE(SUM(jl.debit), 0)::text AS amount
             FROM journal_transactions jt
             JOIN journal_lines jl ON jl.company_id = jt.company_id AND jl.transaction_id = jt.id
            WHERE jt.company_id = $1 AND jt.status = 'posted' AND jl.basis IN ('both', 'accrual')
            GROUP BY jt.id, jt.entry_number, jt.txn_date, jt.description
            ORDER BY SUM(jl.debit) DESC LIMIT 10`,
          [companyId]
        ).catch(() => ({ rows: [] as any[] })),
      ]);
      const outlierRows = outliers.rows.filter((r: any) => Number(r.avg_total) > 0 && Number(r.total) > Number(r.avg_total) * 3);
      const dupExposure = dupBills.rows.reduce((s: number, r: any) => s + Number(r.total || 0) * (Number(r.c) - 1), 0);
      return {
        toolId: 'unusual_financial_transactions',
        title: 'Unusual Transactions & Duplicate Review',
        summary: `Found ${dupBills.rows.length} potential duplicate bill group(s) (exposure ${money(dupExposure)}) and ${outlierRows.length} outlier supplier expense(s) (>3x vendor average). These are review signals only.`,
        kpis: [
          { label: 'Duplicate Bill Groups', value: String(dupBills.rows.length), tone: dupBills.rows.length > 0 ? 'warning' : 'success' },
          { label: 'Dup Exposure', value: money(dupExposure), tone: dupExposure > 0 ? 'danger' : 'success' },
          { label: 'Outlier Expenses', value: String(outlierRows.length), tone: outlierRows.length > 0 ? 'warning' : 'success' },
          { label: 'Top Journals Reviewed', value: String(bigJournals.rows.length) },
        ],
        tables: [
          ...(dupBills.rows.length > 0 ? [{
            title: 'Potential Duplicate Bills',
            columns: ['Date', 'Amount', 'Count', 'Bill Numbers'],
            rows: dupBills.rows.map((r: any) => [r.d, money(r.total), Number(r.c), (r.bills || []).join(', ')]),
          }] : []),
          ...(outlierRows.length > 0 ? [{
            title: 'Supplier Expenses > 3x Average',
            columns: ['Bill', 'Supplier', 'Amount', 'Historical Avg'],
            rows: outlierRows.slice(0, 10).map((r: any) => [r.bill_number, r.company_name, money(r.total), money(r.avg_total)]),
          }] : []),
        ],
        citations: bigJournals.rows.slice(0, 5).map((j: any) => ({
          kind: 'journal',
          id: Number(j.id),
          label: `${j.entry_number || `JE-${j.id}`} (${money(j.amount)})`,
          routeViewId: 'journals',
        })),
        data: { duplicateBills: dupBills.rows, outlierBills: outlierRows, dupExposure, topJournals: bigJournals.rows },
        warnings: ['Automated flags indicate statistical review signals, not confirmed errors or fraud.'],
      };
    },
  },
  {
    id: 'printing_job_profitability',
    name: 'Printing Job Profitability & Variance',
    domain: 'printing',
    authorityLevel: 'observe',
    requiredPermissions: ['printing:read'],
    description: 'Analyses printing job margins, unprofitable jobs, estimated vs actual cost variances, and waste drivers.',
    execute: async (tx, companyId, params) => {
      const targetJobId = params.entityId ? Number(params.entityId) : null;
      const [jp, eva] = await Promise.all([
        getPrintingJobProfitability(tx, companyId),
        getEstimateVsActualReport(tx, companyId).catch(() => ({ rows: [] as any[], totals: {} as any })),
      ]);
      const allRows = jp.rows || [];
      const focusRows = targetJobId ? allRows.filter((r: any) => Number(r.jobId || r.id) === targetJobId) : allRows;
      const unprofitable = allRows.filter((r: any) => Number(r.realizedMarginPct) < 0);
      return {
        toolId: 'printing_job_profitability',
        title: targetJobId ? `Job Cost & Profitability (#${targetJobId})` : 'Printing Job Profitability & Cost Variance',
        summary: `Analysed ${allRows.length} printing job(s): total realized profit ${money(jp.totals.realizedProfit)} (${jp.totals.realizedMarginPct}% margin). ${unprofitable.length} job(s) show negative realized margin.`,
        kpis: [
          { label: 'Jobs Analysed', value: String(jp.totals.jobCount) },
          { label: 'Invoiced Revenue', value: money(jp.totals.invoicedRevenue) },
          { label: 'Actual Cost', value: money(jp.totals.actualCost) },
          { label: 'Unprofitable Jobs', value: String(unprofitable.length), tone: unprofitable.length > 0 ? 'danger' : 'success' },
        ],
        tables: [
          ...(unprofitable.length > 0 || focusRows.length > 0 ? [{
            title: targetJobId ? 'Selected Job Breakdown' : 'Lowest-Margin / Unprofitable Jobs',
            columns: ['Job', 'Actual Cost', 'Revenue', 'Profit', 'Margin %'],
            rows: (focusRows.length > 0 && targetJobId ? focusRows : [...allRows].sort((a: any, b: any) => Number(a.realizedMarginPct) - Number(b.realizedMarginPct)).slice(0, 10))
              .map((r: any) => [r.jobNumber || r.title || `#${r.jobId}`, money(r.actualCost), money(r.invoicedRevenue), money(r.realizedProfit), `${r.realizedMarginPct}%`]),
          }] : []),
          ...(eva.rows?.length > 0 ? [{
            title: 'Top Estimate vs Actual Variances',
            columns: ['Job', 'Estimated', 'Actual', 'Variance'],
            rows: eva.rows.slice(0, 8).map((r: any) => [r.jobNumber || r.title || `#${r.jobId}`, money(r.estimatedCost), money(r.actualCost), money(r.variance || (Number(r.actualCost) - Number(r.estimatedCost)))]),
          }] : []),
        ],
        citations: unprofitable.slice(0, 8).map((r: any) => ({
          kind: 'printing_job',
          id: Number(r.jobId || r.id || 0),
          label: `${r.jobNumber || r.title} (${r.realizedMarginPct}%)`,
          routeViewId: 'printing-jobs',
        })),
        data: { totals: jp.totals, unprofitableCount: unprofitable.length, jobs: focusRows.slice(0, 20), estimateVsActual: (eva.rows || []).slice(0, 15) },
        warnings: allRows.length === 0 ? ['No printing jobs recorded yet for profitability analysis.'] : [],
      };
    },
  },
  {
    id: 'production_capacity_bottlenecks',
    name: 'Press Capacity, Bottlenecks & Deadline Risk',
    domain: 'printing',
    authorityLevel: 'observe',
    requiredPermissions: ['printing:read'],
    description: 'Runs finite-capacity press planning over the next 14–30 days to surface bottlenecks, machine utilisation, and late job risks.',
    execute: async (tx, companyId, params) => {
      const horizonDays = Math.min(60, Math.max(7, Number(params.horizonDays || 14)));
      const planning = await getProductionPlanningOverview(tx, companyId, { horizonDays });
      const lateJobs = planning.jobForecasts.filter((j) => j.delayRisk === 'late');
      return {
        toolId: 'production_capacity_bottlenecks',
        title: `Finite-Capacity Press Planning (${planning.horizonDays}d Horizon)`,
        summary: `${planning.bottlenecks.length} machine bottleneck(s) and ${lateJobs.length} job(s) projected to finish late across ${planning.machines.length} active press(es).`,
        kpis: [
          { label: 'Active Machines', value: String(planning.machines.length) },
          { label: 'Bottlenecks', value: String(planning.bottlenecks.length), tone: planning.bottlenecks.length > 0 ? 'danger' : 'success' },
          { label: 'Late-Risk Jobs', value: String(lateJobs.length), tone: lateJobs.length > 0 ? 'warning' : 'success' },
          { label: 'Horizon', value: `${planning.horizonDays}d` },
        ],
        tables: [
          ...(planning.machines.length > 0 ? [{
            title: 'Machine Utilisation & Capacity',
            columns: ['Machine', 'Available Hrs', 'Required Hrs', 'Utilisation %', 'Status'],
            rows: planning.machines.slice(0, 10).map((m) => [
              `${m.machineCode} ${m.name}`,
              num(m.netAvailableHours, 1),
              num(m.totalRequiredHours, 1),
              `${num(m.utilisationPct, 1)}%`,
              m.isBottleneck ? m.bottleneckSeverity : 'OK',
            ]),
          }] : []),
          ...(lateJobs.length > 0 ? [{
            title: 'Jobs at Risk of Missing Deadline',
            columns: ['Job', 'Title', 'Due Date', 'Est. Finish', 'Variance Hrs'],
            rows: lateJobs.slice(0, 10).map((j) => [j.jobNumber, j.title, j.dueDate || '—', j.estimatedCompletionAt?.slice(0, 10) || '—', num(j.varianceHours, 1)]),
          }] : []),
        ],
        citations: lateJobs.slice(0, 8).map((j) => ({
          kind: 'printing_job',
          id: j.jobId,
          label: `${j.jobNumber} (due ${j.dueDate || 'N/A'})`,
          routeViewId: 'production-planning',
        })),
        data: { horizonDays: planning.horizonDays, bottlenecks: planning.bottlenecks, lateJobs },
        warnings: [],
      };
    },
  },
  {
    id: 'material_requirements_30d',
    name: '30-Day Confirmed Production Material Plan',
    domain: 'inventory',
    authorityLevel: 'observe',
    requiredPermissions: ['inventory:read'],
    description: 'Compares stock on hand, reserved quantities, incoming POs, and confirmed job requirements over the next 30 days to identify shortages and reorder needs.',
    execute: async (tx, companyId) => {
      const res = await tx.query<any>(
        `SELECT i.id, i.name, i.sku, i.item_type,
                COALESCE(i.on_hand, 0)::text AS on_hand,
                COALESCE(i.reserved_qty, 0)::text AS reserved_qty,
                COALESCE(i.reorder_point, 0)::text AS reorder_point,
                COALESCE(i.conversion_factor, 1)::text AS conversion_factor,
                COALESCE(i.lead_time_days, 0)::int AS lead_time_days,
                COALESCE(NULLIF(i.avg_cost, 0), i.unit_cost, 0)::text AS unit_cost,
                COALESCE((
                  SELECT SUM(GREATEST(0, jmr.planned_usage_qty - jmr.issued_usage_qty))
                    FROM job_material_requirements jmr
                   WHERE jmr.company_id = i.company_id AND jmr.raw_material_item_id = i.id
                ), 0)::text AS open_job_demand,
                COALESCE((
                  SELECT SUM(GREATEST(0, pol.quantity - pol.received_qty))
                    FROM purchase_order_lines pol
                    JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
                   WHERE pol.company_id = i.company_id AND pol.item_id = i.id
                     AND po.status IN ('open', 'partially_received')
                ), 0)::text AS incoming_po_qty
           FROM inventory_items i
          WHERE i.company_id = $1 AND i.is_active = TRUE
          ORDER BY i.name
          LIMIT 150`,
        [companyId]
      );
      const rows = res.rows.map((r: any) => {
        const conv = Math.max(1, Number(r.conversion_factor || 1));
        const onHand = Number(r.on_hand || 0);
        const reserved = Number(r.reserved_qty || 0);
        const demand = Number(r.open_job_demand || 0);
        const incoming = Number(r.incoming_po_qty || 0) * conv;
        const projectedNet = onHand - reserved + incoming - demand;
        const reorderPoint = Number(r.reorder_point || 0);
        const deficit = projectedNet < 0 ? Math.abs(projectedNet) : (reorderPoint > 0 && projectedNet < reorderPoint ? reorderPoint - projectedNet : 0);
        return {
          itemId: Number(r.id),
          name: r.name,
          sku: r.sku,
          itemType: r.item_type,
          onHand,
          reserved,
          incoming,
          demand,
          projectedNet,
          reorderPoint,
          recommendedOrderQty: Math.ceil(deficit / conv),
          unitCost: Number(r.unit_cost || 0),
          leadTimeDays: Number(r.lead_time_days || 0),
        };
      });
      const shortages = rows.filter((r) => r.projectedNet < 0 || (r.reorderPoint > 0 && r.projectedNet <= r.reorderPoint));
      const rawMaterials = shortages.filter((r) => String(r.itemType || '').toLowerCase().includes('raw'));
      return {
        toolId: 'material_requirements_30d',
        title: '30-Day Material Availability & Reorder Plan',
        summary: shortages.length > 0
          ? `${shortages.length} active item(s) show projected shortages or fall below reorder point (${rawMaterials.length} raw material line(s)) against confirmed job requirements and incoming POs.`
          : `Current inventory and open purchase orders cover all ${rows.length} tracked active items against open job requirements.`,
        kpis: [
          { label: 'Items Analysed', value: String(rows.length) },
          { label: 'Projected Shortages', value: String(shortages.length), tone: shortages.length > 0 ? 'warning' : 'success' },
          { label: 'Raw Material Risks', value: String(rawMaterials.length), tone: rawMaterials.length > 0 ? 'danger' : 'success' },
        ],
        tables: shortages.length > 0 ? [{
          title: 'Recommended Material Replenishments',
          columns: ['Item', 'Type', 'On Hand', 'Open Demand', 'Incoming PO', 'Net Projected', 'Order Qty'],
          rows: shortages.slice(0, 15).map((r) => [
            `${r.name} (${r.sku || '—'})`,
            r.itemType || 'item',
            num(r.onHand, 1),
            num(r.demand, 1),
            num(r.incoming, 1),
            num(r.projectedNet, 1),
            r.recommendedOrderQty > 0 ? String(r.recommendedOrderQty) : 'Monitor',
          ]),
        }] : [],
        citations: shortages.slice(0, 8).map((r) => ({
          kind: 'inventory_item',
          id: r.itemId,
          label: `${r.name} (net ${num(r.projectedNet, 1)})`,
          routeViewId: 'inventory',
        })),
        data: { shortages, analyzedCount: rows.length },
        warnings: ['Item types (raw materials, printed products, stationery, printing services) are preserved separately.'],
      };
    },
  },
  {
    id: 'supplier_price_changes',
    name: 'Supplier Price Trends & Performance',
    domain: 'procurement',
    authorityLevel: 'observe',
    requiredPermissions: ['bills:read', 'vendors:read'],
    description: 'Scores suppliers using deterministic delivery performance and detects historical purchase price increases.',
    execute: async (tx, companyId) => {
      const [perf, priceRes] = await Promise.all([
        getSupplierPerformance(tx, companyId),
        tx.query<any>(
          `SELECT v.id AS vendor_id, v.company_name,
                  COUNT(b.id)::int AS bill_count,
                  MIN(b.total)::text AS min_bill,
                  MAX(b.total)::text AS max_bill,
                  AVG(b.total)::text AS avg_bill
             FROM bills b
             JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
            WHERE b.company_id = $1 AND b.status <> 'voided'
              AND b.bill_date >= CURRENT_DATE - INTERVAL '180 days'
            GROUP BY v.id, v.company_name
           HAVING COUNT(b.id) >= 2
            ORDER BY (MAX(b.total) - MIN(b.total)) DESC
            LIMIT 12`,
          [companyId]
        ).catch(() => ({ rows: [] as any[] })),
      ]);
      const risky = perf.suppliers.filter((s) => s.tier === 'D' || s.overduePoCount > 0);
      return {
        toolId: 'supplier_price_changes',
        title: 'Supplier Performance & Price Variance (180d)',
        summary: `Evaluated ${perf.suppliers.length} supplier(s); ${risky.length} flagged for overdue POs or low reliability tier. Tracked ${priceRes.rows.length} active suppliers with multi-bill spend variance.`,
        kpis: [
          { label: 'Suppliers Scored', value: String(perf.suppliers.length) },
          { label: 'At-Risk Suppliers', value: String(risky.length), tone: risky.length > 0 ? 'warning' : 'success' },
        ],
        tables: [
          ...(perf.suppliers.length > 0 ? [{
            title: 'Supplier Scorecard',
            columns: ['Supplier', 'Tier', 'Score', 'Overdue POs'],
            rows: perf.suppliers.slice(0, 10).map((s) => [s.vendorName, s.tier, String(s.overallScore), String(s.overduePoCount)]),
          }] : []),
          ...(priceRes.rows.length > 0 ? [{
            title: 'Supplier Bill Range (180d)',
            columns: ['Supplier', 'Bills', 'Min', 'Avg', 'Max'],
            rows: priceRes.rows.slice(0, 8).map((r: any) => [r.company_name, Number(r.bill_count), money(r.min_bill), money(r.avg_bill), money(r.max_bill)]),
          }] : []),
        ],
        citations: risky.slice(0, 6).map((s) => ({
          kind: 'vendor',
          id: s.vendorId,
          label: `${s.vendorName} (Tier ${s.tier})`,
          routeViewId: 'vendors',
        })),
        data: { suppliers: perf.suppliers.slice(0, 20), billSpread: priceRes.rows },
        warnings: [],
      };
    },
  },
  {
    id: 'top_customers_profit',
    name: 'Top Customers & Commercial Activity',
    domain: 'commercial',
    authorityLevel: 'observe',
    requiredPermissions: ['customers:read', 'invoices:read'],
    description: 'Ranks customers by invoiced revenue/trends and flags unconverted quotations and declining accounts.',
    execute: async (tx, companyId) => {
      const [trends, openQuotes] = await Promise.all([
        getCustomerPurchasingTrends(tx, companyId),
        tx.query<{ count: number; total: string }>(
          `SELECT COUNT(*)::int AS count, COALESCE(SUM(total), 0)::text AS total
             FROM quotes WHERE company_id = $1 AND status IN ('draft', 'sent')`,
          [companyId]
        ).catch(() => ({ rows: [{ count: 0, total: '0' }] })),
      ]);
      const rows = (trends.customers || []).slice(0, 12);
      const qCount = Number(openQuotes.rows[0]?.count ?? 0);
      const qTotal = Number(openQuotes.rows[0]?.total ?? 0);
      return {
        toolId: 'top_customers_profit',
        title: 'Customer Intelligence & Unconverted Pipeline',
        summary: `Analysed ${trends.customers?.length ?? 0} customer account(s). ${qCount} open/unconverted quotation(s) represent ${money(qTotal)} in pending revenue.`,
        kpis: [
          { label: 'Active Accounts', value: String(trends.customers?.length ?? 0) },
          { label: 'Open Quotations', value: String(qCount) },
          { label: 'Quote Pipeline', value: money(qTotal) },
        ],
        tables: rows.length > 0 ? [{
          title: 'Top Customer Activity',
          columns: ['Customer', 'Segment', 'Lifetime Spend', 'Orders', 'Trend'],
          rows: rows.map((c: any) => [
            c.customerName,
            c.segment || '—',
            money(c.totalSpend ?? c.lifetimeValue ?? 0),
            String(c.orderCount ?? c.invoiceCount ?? 0),
            c.trend || c.riskFlag || 'stable',
          ]),
        }] : [],
        citations: rows.slice(0, 6).map((c: any) => ({
          kind: 'customer',
          id: Number(c.customerId || 0),
          label: c.customerName,
          routeViewId: 'customers',
        })),
        data: { customers: rows, openQuoteCount: qCount, openQuoteTotal: qTotal },
        warnings: [],
      };
    },
  },
  {
    id: 'forecast_bundle',
    name: 'Predictive Statistical Forecasts',
    domain: 'predictive',
    authorityLevel: 'observe',
    requiredPermissions: ['bi:read'],
    description: 'Returns deterministic statistical forecasts (cash flow, production demand, machine efficiency, customer trends) with assumptions and uncertainty.',
    execute: async (tx, companyId) => {
      const [cash, demand, machines, historyRes] = await Promise.all([
        getCashFlowForecast(tx, companyId, 90),
        getProductionDemandForecast(tx, companyId, 90),
        getMachineUtilisationAndEfficiency(tx, companyId),
        tx.query<{ inv_days: number; bill_days: number; inv_count: number }>(
          `SELECT
             COALESCE((CURRENT_DATE - MIN(invoice_date)), 0)::int AS inv_days,
             COALESCE((SELECT (CURRENT_DATE - MIN(bill_date)) FROM bills WHERE company_id = $1 AND status <> 'voided'), 0)::int AS bill_days,
             COUNT(*)::int AS inv_count
           FROM invoices WHERE company_id = $1 AND status <> 'voided'`,
          [companyId]
        ).catch(() => ({ rows: [{ inv_days: 0, bill_days: 0, inv_count: 0 }] })),
      ]);
      const hist = historyRes.rows[0] || { inv_days: 0, bill_days: 0, inv_count: 0 };
      const historicalDays = Math.max(Number(hist.inv_days || 0), Number(hist.bill_days || 0));
      const invCount = Number(hist.inv_count || 0);
      const sufficientData = invCount >= 3 && historicalDays >= 30;
      const uncertainty: 'low' | 'medium' | 'high' =
        invCount >= 12 && historicalDays >= 90 ? 'low' : sufficientData ? 'medium' : 'high';
      const forecastPeriod = {
        horizonDays: 90,
        startDate: new Date().toISOString().slice(0, 10),
        endDate: new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10),
      };
      const historicalCoverage = {
        daysCovered: historicalDays,
        invoiceRecords: invCount,
        upcomingScheduledItems: cash.upcomingItems.length,
      };
      const assumptions = [
        'Collection weighting: 100% current, 85% (1–30d overdue), 70% (31–60d), 50% (>60d).',
        'Statistical forecasts only — excludes unrecorded contracts, tax changes, or ad-hoc capex.',
      ];
      const limitations = [
        ...(!sufficientData ? ['Insufficient historical invoice depth (<30 days or <3 invoices); treat projection as directional only.'] : []),
        ...(cash.upcomingItems.length === 0 ? ['No scheduled upcoming AR/AP maturities inside the 90-day window.'] : []),
        'Does not model seasonality shifts, unplanned press downtime, or foreign-exchange revaluation.',
      ];
      return {
        toolId: 'forecast_bundle',
        title: '90-Day Predictive Intelligence Summary',
        summary: `Projected ending cash is ${money(cash.projectedEndingCash)} (lowest: ${money(cash.lowestProjectedCash)} on ${cash.lowestProjectedDate}). Shortfall risk: ${cash.cashShortfallRisk ? 'YES' : 'No'}. Uncertainty: ${uncertainty.toUpperCase()}.`,
        kpis: [
          { label: 'Opening Cash', value: money(cash.openingCash) },
          { label: '90d Projected Cash', value: money(cash.projectedEndingCash), tone: cash.cashShortfallRisk ? 'danger' : 'success' },
          { label: 'Lowest Cash Point', value: money(cash.lowestProjectedCash), detail: cash.lowestProjectedDate },
          { label: 'Shortfall Risk', value: cash.cashShortfallRisk ? 'Flagged' : 'Clear', tone: cash.cashShortfallRisk ? 'danger' : 'success' },
        ],
        tables: cash.buckets.length > 0 ? [{
          title: 'Cash-Flow Horizon Buckets',
          columns: ['Horizon', 'Expected Inflows (Weighted)', 'Expected Outflows', 'Net Cash Flow'],
          rows: cash.buckets.map((b) => [b.bucket, money(b.expectedReceiptsWeighted), money(b.expectedPayments), money(b.netCashFlow)]),
        }] : [],
        citations: [{ kind: 'report', id: 'cash_flow_forecast', label: '90-Day Cash-Flow Forecast', routeViewId: 'bi-dashboard' }],
        data: {
          cash,
          demand,
          machines,
          forecastPeriod,
          historicalCoverage,
          sufficientData,
          uncertainty,
          assumptions,
          limitations,
        },
        warnings: [
          ...(!sufficientData ? ['Limited historical data — forecast uncertainty is high.'] : []),
          ...(cash.upcomingItems.length === 0 ? ['Limited open AR/AP history — confidence is low.'] : []),
        ],
      };
    },
  },
  {
    id: 'document_intelligence_summary',
    name: 'Document Intelligence Status',
    domain: 'documents',
    authorityLevel: 'observe',
    requiredPermissions: ['smart_ops:read'],
    description: 'Summarizes recent OCR extractions, low-confidence review items, transcriptions, and exam paper redesigns.',
    execute: async (tx, companyId) => {
      const [ocr, trans, red] = await Promise.all([
        tx.query<any>(
          `SELECT status, COUNT(*)::int AS count FROM ocr_extractions WHERE company_id = $1 GROUP BY status`,
          [companyId]
        ).catch(() => ({ rows: [] as any[] })),
        tx.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count FROM transcriptions WHERE company_id = $1`,
          [companyId]
        ).catch(() => ({ rows: [{ count: 0 }] })),
        tx.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count FROM exam_redesigns WHERE company_id = $1`,
          [companyId]
        ).catch(() => ({ rows: [{ count: 0 }] })),
      ]);
      const ocrTotal = ocr.rows.reduce((s: number, r: any) => s + Number(r.count || 0), 0);
      const needsReview = ocr.rows.filter((r: any) => r.status === 'needs_review').reduce((s: number, r: any) => s + Number(r.count || 0), 0);
      return {
        toolId: 'document_intelligence_summary',
        title: 'Document Processing Pipeline Status',
        summary: `${ocrTotal} OCR extraction(s) (${needsReview} pending review), ${trans.rows[0]?.count ?? 0} transcription(s), and ${red.rows[0]?.count ?? 0} exam redesign(s).`,
        kpis: [
          { label: 'OCR Extractions', value: String(ocrTotal) },
          { label: 'Needs Review', value: String(needsReview), tone: needsReview > 0 ? 'warning' : 'success' },
          { label: 'Transcriptions', value: String(trans.rows[0]?.count ?? 0) },
          { label: 'Exam Redesigns', value: String(red.rows[0]?.count ?? 0) },
        ],
        tables: [],
        citations: [{ kind: 'module', id: 'smart-ops', label: 'Smart Operations & Redesign', routeViewId: 'smart-ops' }],
        data: { ocrByStatus: ocr.rows, transcriptions: Number(trans.rows[0]?.count ?? 0), redesigns: Number(red.rows[0]?.count ?? 0) },
        warnings: [],
      };
    },
  },
  {
    id: 'finance_cashflow_split',
    name: 'Cash-Flow Outlook (Posted vs Forecast)',
    domain: 'finance',
    authorityLevel: 'observe',
    requiredPermissions: ['bi:read', 'reports:read'],
    description: 'Strictly separates posted cash & bank balances from confirmed open AR/AP commitments, confidence-weighted expected receipts, and 90-day projections.',
    execute: async (tx, companyId) => {
      const { getCashFlowOutlook } = await import('./enterpriseIntelligenceService.ts');
      const o = await getCashFlowOutlook(tx, companyId, 90);
      return {
        toolId: 'finance_cashflow_split',
        title: `Cash-Flow Outlook (${o.horizonDays}d — Actual vs Forecast)`,
        summary: `Posted Cash & Bank balance (GL actual): ${o.postedBalances.totalCashAndBank}. Open AR gross: ${o.confirmedFutureTransactions.openReceivablesGross}, open AP: ${o.confirmedFutureTransactions.openPayablesTotal}, weighted expected receipts: ${o.expectedReceiptsWeighted.total}. 90d projected ending cash: ${o.forecasts.projectedEndingCash} (forecast only — not an accounting balance).`,
        kpis: [
          { label: 'Posted Cash (Actual)', value: o.postedBalances.totalCashAndBank },
          { label: 'Open AR (Gross)', value: o.confirmedFutureTransactions.openReceivablesGross },
          { label: 'Open AP (Obligations)', value: o.confirmedFutureTransactions.openPayablesTotal },
          { label: '90d Forecast Cash', value: o.forecasts.projectedEndingCash, tone: o.forecasts.cashShortfallRisk ? 'danger' : 'success' },
        ],
        tables: [{
          title: 'Actual vs Forecast Breakdown',
          columns: ['Layer', 'Amount', 'Accounting Nature'],
          rows: [
            ['Posted Cash & Bank', o.postedBalances.totalCashAndBank, 'Posted Actual (GL)'],
            ['Open Receivables (Gross)', o.confirmedFutureTransactions.openReceivablesGross, 'Confirmed Future Inflow'],
            ['Confirmed Sales Orders', o.confirmedFutureTransactions.confirmedSalesOrders, 'Confirmed Uninvoiced'],
            ['Open Payables (Bills)', o.confirmedFutureTransactions.openPayablesTotal, 'Confirmed Future Outflow'],
            ['Open PO Commitments', o.confirmedFutureTransactions.openPurchaseCommitments, 'Confirmed Commitment'],
            ['Expected Receipts (Weighted)', o.expectedReceiptsWeighted.total, 'Weighted Estimate'],
            ['90d Projected Ending Cash', o.forecasts.projectedEndingCash, 'Forecast (Not GL Balance)'],
          ],
        }],
        citations: [{ kind: 'report', id: 'cash_flow_outlook', label: 'Enterprise Cash-Flow Outlook', routeViewId: 'ai-agent' }],
        data: o as unknown as Record<string, unknown>,
        warnings: [...o.assumptions, ...o.limitations],
      };
    },
  },
  {
    id: 'inventory_forecast_detail',
    name: 'Inventory Shortage & Replenishment Forecast',
    domain: 'inventory',
    authorityLevel: 'observe',
    requiredPermissions: ['inventory:read'],
    description: 'Forecasts projected stock positions, expected stockout dates, days of cover, and recommended replenishment quantities from consumption, open jobs, incoming POs, and supplier lead times.',
    execute: async (tx, companyId) => {
      const { getInventoryForecast } = await import('./enterpriseIntelligenceService.ts');
      const f = await getInventoryForecast(tx, companyId, 30);
      const risky = f.items.filter((i) => i.riskLevel !== 'ok');
      return {
        toolId: 'inventory_forecast_detail',
        title: `Material Shortage Forecast (${f.horizonDays}d Horizon)`,
        summary: `${f.shortageCount} of ${f.totalItemsEvaluated} active item(s) show shortage risk (${f.criticalCount} critical, ${f.warningCount} warning). Estimated replenishment cost: ${money(f.totalEstimatedReplenishmentCost)}.`,
        kpis: [
          { label: 'Items Evaluated', value: String(f.totalItemsEvaluated) },
          { label: 'Critical Shortages', value: String(f.criticalCount), tone: f.criticalCount > 0 ? 'danger' : 'success' },
          { label: 'Warning Items', value: String(f.warningCount), tone: f.warningCount > 0 ? 'warning' : 'success' },
          { label: 'Est. Replenishment', value: money(f.totalEstimatedReplenishmentCost) },
        ],
        tables: risky.length > 0 ? [{
          title: 'Projected Stockouts & Recommended Replenishment',
          columns: ['Item', 'Available', 'Incoming PO', 'Open Job Demand', 'Days Cover', 'Stockout Date', 'Order Qty'],
          rows: risky.slice(0, 15).map((i) => [
            i.name,
            num(i.availableQty, 1),
            num(i.incomingPoQty, 1),
            num(i.openJobDemandQty, 1),
            i.daysOfCover != null ? `${i.daysOfCover}d` : '—',
            i.expectedShortageDate || '—',
            num(i.recommendedReplenishmentQty, 1),
          ]),
        }] : [],
        citations: risky.slice(0, 8).map((i) => ({
          kind: 'inventory_item',
          id: i.itemId,
          label: `${i.name} (${i.riskLevel})`,
          routeViewId: 'inventory',
        })),
        data: f as unknown as Record<string, unknown>,
        warnings: [...f.assumptions, ...f.limitations],
      };
    },
  },
  {
    id: 'enterprise_operational_overview',
    name: 'Enterprise Operational Risk Snapshot',
    domain: 'predictive',
    authorityLevel: 'observe',
    requiredPermissions: ['bi:read'],
    description: 'Summarizes active findings across Finance, Inventory, Production, Purchasing, Commercial, Communications, and People with prioritized next actions.',
    execute: async (tx, companyId, params) => {
      const { getEnterpriseDashboard } = await import('./enterpriseIntelligenceService.ts');
      const role = typeof params.__role === 'string' && params.__role ? params.__role : 'Read-Only';
      const d = await getEnterpriseDashboard(tx, companyId, role);
      const oh = d.operationalHealth;
      return {
        toolId: 'enterprise_operational_overview',
        title: 'Enterprise Operational Risk Snapshot',
        summary: `${oh.totalActiveFindings} active finding(s) (${oh.criticalFindings} critical): ${oh.productionDeadlineRisks} late-risk job(s), ${oh.inventoryShortages} inventory shortage(s), ${oh.procurementDelays} overdue PO(s), ${oh.unresolvedFinancialExceptions} finance exception(s), ${oh.outstandingApprovals} approval(s) awaiting review.`,
        kpis: [
          { label: 'Active Findings', value: String(oh.totalActiveFindings), tone: oh.criticalFindings > 0 ? 'danger' : 'warning' },
          { label: 'Critical Findings', value: String(oh.criticalFindings), tone: oh.criticalFindings > 0 ? 'danger' : 'success' },
          { label: 'Late-Risk Jobs', value: String(oh.productionDeadlineRisks), tone: oh.productionDeadlineRisks > 0 ? 'warning' : 'success' },
          { label: 'Pending Approvals', value: String(oh.outstandingApprovals) },
        ],
        tables: [{
          title: 'Active Findings by Business Hub',
          columns: ['Business Hub', 'Active', 'Critical', 'High Priority'],
          rows: Object.entries(oh.findingsByHub).map(([hub, c]) => [hub, c.active, c.critical, c.high]),
        }],
        citations: [{ kind: 'module', id: 'ai-agent', label: 'Enterprise AI Action Centre', routeViewId: 'ai-agent' }],
        data: d as unknown as Record<string, unknown>,
        warnings: !d.monitoring.enabled ? ['Enterprise monitoring kill switch is currently OFF.'] : [],
      };
    },
  },
];

export function listAuthorizedTools(role: string): AiToolDefinition[] {
  const validRole: CompanyRole | null = isValidCompanyRole(role) ? role : null;
  if (!validRole) return [];
  return AI_TOOLS.filter((tool) => tool.requiredPermissions.every((p) => hasPermission(validRole, p)));
}

export function getToolById(toolId: string): AiToolDefinition | undefined {
  return AI_TOOLS.find((t) => t.id === toolId);
}

/** Route a natural-language question to one or more relevant authorized tools. */
export function selectToolsForQuestion(question: string, role: string, context?: AiEntityContext): string[] {
  const authorized = new Set(listAuthorizedTools(role).map((t) => t.id));
  const q = question.toLowerCase();
  const picked: string[] = [];
  const add = (id: string) => {
    if (authorized.has(id) && !picked.includes(id)) picked.push(id);
  };

  if (/(month|compare|comparison|gross profit|revenue|performance|last month|mom)/.test(q)) add('period_comparison');
  if (/(overdue|receivable|aging|late customer|follow[- ]?up|balance)/.test(q)) add('ar_overdue_analysis');
  if (/(cash declin|cash.*sales|liquidity|actual.*forecast|cash outlook|cash flow|cashflow)/.test(q)) add('finance_cashflow_split');
  if (/(cashbook|reconcil|bank|general ledger|gl differ)/.test(q)) add('cashbook_gl_reconciliation');
  if (/(unusual|duplicate|outlier|fraud|suspicious|investigat)/.test(q)) add('unusual_financial_transactions');
  if (/(job|print|profit|unprofitable|margin|variance|exceed|cost|waste|wastage|estimat|backlog)/.test(q) || context?.entityType === 'printing_job') {
    add('printing_job_profitability');
  }
  if (/(capacity|bottleneck|machine|press|deadline|delay|schedule|exam|backlog)/.test(q)) add('production_capacity_bottlenecks');
  if (/(inventory|stock|material|shortage|reorder|30 day|30-day|confirmed job|paper|ink|toner|stop production|next week)/.test(q)) {
    add('inventory_forecast_detail');
    add('material_requirements_30d');
  }
  if (/(supplier|vendor|price increase|procurement|purchase order)/.test(q)) add('supplier_price_changes');
  if (/(customer|top customer|quote|unconverted|pipeline|declin)/.test(q)) add('top_customers_profit');
  if (/(forecast|predict|cash flow|cashflow|projection|90 day|90-day)/.test(q)) add('forecast_bundle');
  if (/(ocr|scan|transcri|redesign|document)/.test(q)) add('document_intelligence_summary');
  if (/(biggest.*risk|operational risk|today|prioriti[sz]e|enterprise|overview|what is happening)/.test(q)) add('enterprise_operational_overview');

  if (picked.length === 0) {
    // Broad executive snapshot using authorized tools.
    add('enterprise_operational_overview');
    add('period_comparison');
    add('ar_overdue_analysis');
    add('inventory_forecast_detail');
  }
  return picked.slice(0, 5);
}

export type EvidenceCompleteness = 'complete' | 'partial' | 'insufficient_evidence';

export interface InvestigationPhase {
  phase: number;
  label: string;
  toolIds: string[];
  parallel: boolean;
  condition?: string;
}

export interface InvestigationPlan {
  intent: string;
  question: string;
  phases: InvestigationPhase[];
  conditionalFollowUps: Array<{ triggerToolId: string; followUpToolId: string; reason: string }>;
  specialistIds: string[];
  modelTier: 'fast' | 'balanced' | 'deep';
}

export interface InvestigationTraceStep {
  phase: number;
  toolId: string;
  toolName: string;
  specialistId: string | null;
  status: 'completed' | 'failed' | 'cached' | 'skipped';
  durationMs: number;
  detail?: string;
}

export interface InvestigationResponse {
  question: string;
  specialistIds: string[];
  asOf: string;
  summary: string;
  kpis: ToolKpiCard[];
  tables: ToolTable[];
  citations: ToolCitation[];
  toolResults: ToolResult[];
  suggestedActions: Array<{ label: string; kind: 'workflow' | 'navigate'; target: string }>;
  warnings: string[];
  // Phase 2 evidence-backed orchestration fields
  completeness?: EvidenceCompleteness;
  modelTier?: 'fast' | 'balanced' | 'deep';
  verifiedFacts?: string[];
  calculatedResults?: string[];
  interpretations?: string[];
  hypotheses?: string[];
  recommendations?: string[];
  evidenceLimitations?: string[];
  specialistFindings?: SpecialistFinding[];
  conflicts?: SpecialistConflict[];
  trace?: InvestigationTraceStep[];
  entitySnapshot?: Record<string, unknown> | null;
  evidenceHash?: string;
}

export type InvestigationStreamEvent =
  | { type: 'plan'; intent: string; phases: InvestigationPhase[]; specialists: string[]; modelTier: string }
  | { type: 'step_start'; phase: number; toolId: string; toolName: string; specialistName: string | null }
  | { type: 'step_done'; phase: number; toolId: string; status: 'completed' | 'cached' | 'failed'; durationMs: number; summary?: string }
  | { type: 'conflict'; conflict: SpecialistConflict }
  | { type: 'delta'; text: string }
  | { type: 'complete'; result: InvestigationResponse }
  | { type: 'error'; message: string };

// ─── TTL observe-tool cache (company + tool + entity scoped) ────────────────
const TOOL_CACHE_TTL_MS = 30_000;
const toolCache = new Map<string, { expiresAt: number; result: ToolResult }>();

export function clearToolCache(companyId?: number): void {
  if (companyId === undefined) {
    toolCache.clear();
    return;
  }
  const prefix = `${companyId}:`;
  for (const key of toolCache.keys()) {
    if (key.startsWith(prefix)) toolCache.delete(key);
  }
}

export function selectModelTier(question: string, toolCount: number): 'fast' | 'balanced' | 'deep' {
  const q = question.toLowerCase();
  if (/(why|root cause|investigat|declin|reconcil|conflict|strategy|variance|profitability)/.test(q) || toolCount >= 4) {
    return 'deep';
  }
  if (toolCount >= 2 || /(compare|forecast|shortage|bottleneck|risk)/.test(q)) {
    return 'balanced';
  }
  return 'fast';
}

/**
 * Fetch a concise read-only snapshot for the ERP record currently in view so
 * contextual AI answers reflect live database figures.
 */
export async function fetchEntityContextSnapshot(
  tx: Transaction,
  companyId: number,
  context?: AiEntityContext
): Promise<Record<string, unknown> | null> {
  if (!context?.entityType || context.entityId == null || context.entityId === '') return null;
  const type = String(context.entityType).toLowerCase();
  const id = Number(context.entityId);
  if (!Number.isFinite(id) || id <= 0) return null;

  try {
    switch (type) {
      case 'customer': {
        const r = await tx.query<any>(
          `SELECT id, company_name, status, credit_limit::text AS credit_limit, currency_code FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'invoice': {
        const r = await tx.query<any>(
          `SELECT id, invoice_number, status, total::text AS total, balance_due::text AS balance_due, due_date::text AS due_date FROM invoices WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'quote': {
        const r = await tx.query<any>(
          `SELECT id, quote_number, status, total::text AS total, valid_until::text AS valid_until FROM quotes WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'sales_order': {
        const r = await tx.query<any>(
          `SELECT id, order_number, status, total::text AS total FROM sales_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'bill': {
        const r = await tx.query<any>(
          `SELECT id, bill_number, status, total::text AS total, balance_due::text AS balance_due, due_date::text AS due_date FROM bills WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'vendor': {
        const r = await tx.query<any>(
          `SELECT id, company_name, status, terms_label FROM vendors WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'inventory_item': {
        const r = await tx.query<any>(
          `SELECT id, sku, name, item_type, on_hand::text AS on_hand, reserved_qty::text AS reserved_qty, reorder_point::text AS reorder_point FROM inventory_items WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'printing_job': {
        const r = await tx.query<any>(
          `SELECT id, job_number, title, status, due_date::text AS due_date FROM printing_jobs WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      case 'account': {
        const r = await tx.query<any>(
          `SELECT id, code, name, account_type, balance::text AS balance FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [companyId, id]
        );
        return r.rows[0] ? { entityType: type, ...r.rows[0] } : null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export function planDynamicInvestigation(
  question: string,
  role: string,
  context?: AiEntityContext,
  explicitToolIds?: string[]
): InvestigationPlan {
  const authorized = new Set(listAuthorizedTools(role).map((t) => t.id));
  const q = question.toLowerCase();
  const baseIds = (explicitToolIds && explicitToolIds.length > 0
    ? explicitToolIds.filter((id) => authorized.has(id))
    : selectToolsForQuestion(question, role, context));

  // Detect root-cause / multi-module intent and enrich with relevant authorized tools
  const expanded = [...baseIds];
  const pushIfAuth = (id: string) => {
    if (authorized.has(id) && !expanded.includes(id)) expanded.push(id);
  };

  let intent = 'operational_query';
  if (/(profitab|margin|declin|why.*profit|root cause)/.test(q)) {
    intent = 'profitability_root_cause';
    pushIfAuth('period_comparison');
    pushIfAuth('printing_job_profitability');
    pushIfAuth('supplier_price_changes');
    pushIfAuth('production_capacity_bottlenecks');
  } else if (/(cash|shortfall|runway|liquidity)/.test(q)) {
    intent = 'cash_liquidity_analysis';
    pushIfAuth('cashbook_gl_reconciliation');
    pushIfAuth('ar_overdue_analysis');
    pushIfAuth('forecast_bundle');
  } else if (/(exam|batch|readiness|production plan|schedule)/.test(q)) {
    intent = 'production_readiness';
    pushIfAuth('material_requirements_30d');
    pushIfAuth('production_capacity_bottlenecks');
    pushIfAuth('printing_job_profitability');
  } else if (/(audit|anomal|duplicate|suspicious|reconcil)/.test(q)) {
    intent = 'financial_control_investigation';
    pushIfAuth('unusual_financial_transactions');
    pushIfAuth('cashbook_gl_reconciliation');
    pushIfAuth('period_comparison');
  }

  const finalIds = expanded.slice(0, 6);
  const phase1Ids: string[] = [];
  const phase2Ids: string[] = [];
  for (const id of finalIds) {
    if (['period_comparison', 'printing_job_profitability', 'material_requirements_30d', 'ar_overdue_analysis', 'cashbook_gl_reconciliation', 'document_intelligence_summary'].includes(id)) {
      phase1Ids.push(id);
    } else {
      phase2Ids.push(id);
    }
  }

  const phases: InvestigationPhase[] = [];
  if (phase1Ids.length > 0) {
    phases.push({ phase: 1, label: 'Gather primary ERP evidence', toolIds: phase1Ids, parallel: true });
  }
  if (phase2Ids.length > 0) {
    phases.push({ phase: phases.length + 1, label: 'Run dependent diagnostic & forecast tools', toolIds: phase2Ids, parallel: true });
  }
  if (phases.length === 0 && finalIds.length > 0) {
    phases.push({ phase: 1, label: 'Gather authorized ERP evidence', toolIds: finalIds, parallel: true });
  }

  const conditionalFollowUps: InvestigationPlan['conditionalFollowUps'] = [];
  if (finalIds.includes('material_requirements_30d') && !finalIds.includes('supplier_price_changes') && authorized.has('supplier_price_changes')) {
    conditionalFollowUps.push({
      triggerToolId: 'material_requirements_30d',
      followUpToolId: 'supplier_price_changes',
      reason: 'Shortages detected — check supplier reliability & bill price variance.',
    });
  }
  if (finalIds.includes('ar_overdue_analysis') && !finalIds.includes('forecast_bundle') && authorized.has('forecast_bundle')) {
    conditionalFollowUps.push({
      triggerToolId: 'ar_overdue_analysis',
      followUpToolId: 'forecast_bundle',
      reason: 'Overdue receivables detected — assess 90-day cash shortfall risk.',
    });
  }
  if (finalIds.includes('period_comparison') && !finalIds.includes('unusual_financial_transactions') && authorized.has('unusual_financial_transactions')) {
    conditionalFollowUps.push({
      triggerToolId: 'period_comparison',
      followUpToolId: 'unusual_financial_transactions',
      reason: 'Negative operating spread detected — inspect duplicate bills or outlier expenses.',
    });
  }

  const specialists = selectSpecialistsForTools(finalIds);
  return {
    intent,
    question,
    phases,
    conditionalFollowUps,
    specialistIds: specialists.map((s) => s.id),
    modelTier: selectModelTier(question, finalIds.length),
  };
}

function shouldTriggerFollowUp(triggerResult: ToolResult, followUpToolId: string): boolean {
  if (triggerResult.toolId === 'material_requirements_30d' && followUpToolId === 'supplier_price_changes') {
    return Array.isArray(triggerResult.data.shortages) && triggerResult.data.shortages.length > 0;
  }
  if (triggerResult.toolId === 'ar_overdue_analysis' && followUpToolId === 'forecast_bundle') {
    return Number(triggerResult.data.totalOverdue ?? 0) > 0;
  }
  if (triggerResult.toolId === 'period_comparison' && followUpToolId === 'unusual_financial_transactions') {
    return Number(triggerResult.data.cNet ?? 0) < 0 || Number(triggerResult.data.cExp ?? 0) > Number(triggerResult.data.pExp ?? 0);
  }
  return false;
}

export async function runCoordinatedInvestigation(
  tx: Transaction,
  companyId: number,
  role: string,
  question: string,
  opts: {
    toolIds?: string[];
    context?: AiEntityContext;
    bypassCache?: boolean;
    onEvent?: (event: InvestigationStreamEvent) => void;
  } = {}
): Promise<InvestigationResponse> {
  const authorizedMap = new Map(listAuthorizedTools(role).map((t) => [t.id, t]));
  const plan = planDynamicInvestigation(question, role, opts.context, opts.toolIds);
  const emit = opts.onEvent;

  emit?.({
    type: 'plan',
    intent: plan.intent,
    phases: plan.phases,
    specialists: plan.specialistIds,
    modelTier: plan.modelTier,
  });

  const entitySnapshot = await fetchEntityContextSnapshot(tx, companyId, opts.context);
  const toolResults: ToolResult[] = [];
  const warnings: string[] = [];
  const trace: InvestigationTraceStep[] = [];
  const executedSet = new Set<string>();
  let failedTools = 0;

  const execOne = async (phase: number, id: string) => {
    const tool = authorizedMap.get(id);
    if (!tool || executedSet.has(id)) return;
    executedSet.add(id);
    const spec = getSpecialistForTool(id);
    emit?.({ type: 'step_start', phase, toolId: id, toolName: tool.name, specialistName: spec?.name ?? null });
    const cacheKey = `${companyId}:${role}:${id}:${opts.context?.entityType ?? ''}:${opts.context?.entityId ?? ''}`;
    const started = Date.now();
    if (!opts.bypassCache && tool.authorityLevel === 'observe') {
      const hit = toolCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        const dur = Date.now() - started;
        toolResults.push(hit.result);
        warnings.push(...hit.result.warnings);
        trace.push({ phase, toolId: id, toolName: tool.name, specialistId: spec?.id ?? null, status: 'cached', durationMs: dur });
        emit?.({ type: 'step_done', phase, toolId: id, status: 'cached', durationMs: dur, summary: hit.result.summary });
        return;
      }
    }
    try {
      const r = await tool.execute(tx, companyId, {
        entityType: opts.context?.entityType ?? null,
        entityId: opts.context?.entityId ?? null,
        question,
        __role: role,
      });
      const dur = Date.now() - started;
      if (tool.authorityLevel === 'observe') {
        toolCache.set(cacheKey, { expiresAt: Date.now() + TOOL_CACHE_TTL_MS, result: r });
      }
      toolResults.push(r);
      warnings.push(...r.warnings);
      trace.push({ phase, toolId: id, toolName: tool.name, specialistId: spec?.id ?? null, status: 'completed', durationMs: dur });
      emit?.({ type: 'step_done', phase, toolId: id, status: 'completed', durationMs: dur, summary: r.summary });
    } catch (err: any) {
      failedTools++;
      const dur = Date.now() - started;
      const msg = String(err?.message || 'unable to execute');
      warnings.push(`${tool.name}: ${msg}`);
      trace.push({ phase, toolId: id, toolName: tool.name, specialistId: spec?.id ?? null, status: 'failed', durationMs: dur, detail: msg });
      emit?.({ type: 'step_done', phase, toolId: id, status: 'failed', durationMs: dur });
    }
  };

  // Run phases sequentially; within each phase run safely on PGlite sequentially
  // (avoids transaction interleaving errors on a single PGlite connection while
  // preserving phase semantics and dependency ordering).
  for (const phase of plan.phases) {
    for (const tid of phase.toolIds) {
      await execOne(phase.phase, tid);
    }
  }

  // Conditional follow-ups based on live results
  const followUpPhase = plan.phases.length + 1;
  for (const fu of plan.conditionalFollowUps) {
    if (executedSet.has(fu.followUpToolId)) continue;
    const trigger = toolResults.find((r) => r.toolId === fu.triggerToolId);
    if (trigger && shouldTriggerFollowUp(trigger, fu.followUpToolId)) {
      await execOne(followUpPhase, fu.followUpToolId);
    }
  }

  const specialistFindings = buildSpecialistFindings(toolResults);
  const conflicts = detectAndResolveSpecialistConflicts(toolResults);
  for (const c of conflicts) {
    emit?.({ type: 'conflict', conflict: c });
  }

  const verifiedFacts: string[] = [];
  const calculatedResults: string[] = [];
  const interpretations: string[] = [];
  const hypotheses: string[] = [];
  const recommendations: string[] = [];
  const evidenceLimitations: string[] = [];

  for (const r of toolResults) {
    verifiedFacts.push(`${r.title}: ${r.summary}`);
    for (const k of r.kpis) {
      calculatedResults.push(`${k.label} = ${k.value}${k.detail ? ` (${k.detail})` : ''}`);
    }
    if (r.toolId === 'forecast_bundle' && Array.isArray(r.data.limitations)) {
      evidenceLimitations.push(...(r.data.limitations as string[]));
    }
    if (r.warnings.length > 0) {
      evidenceLimitations.push(...r.warnings);
    }
  }

  for (const c of conflicts) {
    interpretations.push(`[${c.priority.toUpperCase()}] ${c.topic}: ${c.tension}`);
    recommendations.push(c.resolution);
  }
  if (toolResults.some((r) => r.toolId === 'printing_job_profitability' && Number(r.data.unprofitableCount ?? 0) > 0)) {
    hypotheses.push('Negative job margins may stem from under-estimated paper wastage, press setup overrun, or unbilled substrate upgrades.');
    recommendations.push('Compare estimate-vs-actual substrate and press hours on the lowest-margin jobs before revising pricing templates.');
  }
  if (toolResults.some((r) => r.toolId === 'ar_overdue_analysis' && Number(r.data.totalOverdue ?? 0) > 0)) {
    recommendations.push('Launch the Overdue Customer Follow-Up workflow to prepare prioritized payment reminders for review.');
  }
  if (toolResults.some((r) => r.toolId === 'material_requirements_30d' && Array.isArray(r.data.shortages) && r.data.shortages.length > 0)) {
    recommendations.push('Verify confirmed job material reservations and stage replenishment POs for raw material items below reorder point.');
  }
  if (toolResults.some((r) => r.toolId === 'cashbook_gl_reconciliation' && Number(r.data.discrepancyCount ?? 0) > 0)) {
    hypotheses.push('Cashbook-vs-GL differences commonly arise from unposted drafts, opening balance offsets, or direct manual journals.');
    recommendations.push('Inspect unposted journals and bank reconciliations before making any adjusting entry.');
  }

  const completeness: EvidenceCompleteness =
    toolResults.length === 0
      ? 'insufficient_evidence'
      : failedTools > 0 || evidenceLimitations.length > 0
        ? 'partial'
        : 'complete';

  const kpis: ToolKpiCard[] = toolResults.flatMap((r) => r.kpis).slice(0, 8);
  const tables: ToolTable[] = toolResults.flatMap((r) => r.tables);
  const citations: ToolCitation[] = toolResults.flatMap((r) => r.citations);
  const summary = toolResults.length > 0
    ? toolResults.map((r) => `**${r.title}:** ${r.summary}`).join('\n\n')
    : 'You do not have permission to inspect ERP modules matching this question.';

  const suggestedActions: InvestigationResponse['suggestedActions'] = [];
  if (executedSet.has('production_capacity_bottlenecks') || executedSet.has('material_requirements_30d')) {
    suggestedActions.push({ label: 'Run Exam Production Prep Workflow', kind: 'workflow', target: 'prepare_exam_production' });
  }
  if (executedSet.has('unusual_financial_transactions') || executedSet.has('cashbook_gl_reconciliation')) {
    suggestedActions.push({ label: 'Run Financial Investigation Workflow', kind: 'workflow', target: 'investigate_financial_anomalies' });
  }
  if (executedSet.has('ar_overdue_analysis')) {
    suggestedActions.push({ label: 'Run Overdue Customer Follow-Up Workflow', kind: 'workflow', target: 'review_overdue_customers' });
  }

  const evidenceHash = createHash('sha256')
    .update(JSON.stringify({ q: question, tools: toolResults.map((t) => ({ id: t.toolId, s: t.summary })) }))
    .digest('hex')
    .slice(0, 16);

  const response: InvestigationResponse = {
    question,
    specialistIds: toolResults.map((r) => r.toolId),
    asOf: new Date().toISOString().slice(0, 10),
    summary,
    kpis,
    tables,
    citations,
    toolResults,
    suggestedActions,
    warnings: [...new Set(warnings)],
    completeness,
    modelTier: plan.modelTier,
    verifiedFacts,
    calculatedResults: calculatedResults.slice(0, 16),
    interpretations,
    hypotheses,
    recommendations: [...new Set(recommendations)],
    evidenceLimitations: [...new Set(evidenceLimitations)],
    specialistFindings,
    conflicts,
    trace,
    entitySnapshot,
    evidenceHash,
  };

  emit?.({ type: 'complete', result: response });
  return response;
}

export async function runCrossModuleInvestigation(
  tx: Transaction,
  companyId: number,
  role: string,
  question: string,
  opts: { toolIds?: string[]; context?: AiEntityContext } = {}
): Promise<InvestigationResponse> {
  return runCoordinatedInvestigation(tx, companyId, role, question, opts);
}
