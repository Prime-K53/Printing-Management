import React, { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  Wallet,
  TrendingUp,
  Package,
  Printer,
  Users,
  Target,
  ChevronDown,
  Gauge,
  Layers,
  Award,
  Sliders,
  Building2,
  ShieldAlert,
} from 'lucide-react';
import {
  biApi,
  AccessibleBranchOption,
  ArAgeingBucket,
  ExecutiveManagementSummary,
  GroupedSalesTrend,
  KpiScorecard,
  KpiTarget,
  PayrollCostSummary,
  PrintingJobEfficiency,
  RevenueDrilldownRow,
  SalesSplit,
  SalesTrend,
  StockValuationItem,
} from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import {
  InlineAlert,
  PageHeader,
  PageShell,
  Panel,
  StatCard,
  StatusBadge,
  Tabs,
  TabOption,
} from '../common/ui';
import { AnimatedCounter, AnimatedHorizontalBar, PageTransition } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { CashFlowForecastPanel } from './CashFlowForecastPanel';
import { ProductionDemandPanel } from './ProductionDemandPanel';
import { CustomerTrendsPanel } from './CustomerTrendsPanel';
import { SupplierPerformancePanel } from './SupplierPerformancePanel';
import { MachineEfficiencyPanel } from './MachineEfficiencyPanel';
import { PricingScenarioPanel } from './PricingScenarioPanel';
import { ExecutiveOverviewPanel } from './ExecutiveOverviewPanel';
import { BranchComparisonPanel } from './BranchComparisonPanel';
import { ProductProfitabilityPanel } from './ProductProfitabilityPanel';
import { StockIntelligencePanel } from './StockIntelligencePanel';
import { ProductionWastagePanel } from './ProductionWastagePanel';
import { BudgetVsActualPanel } from './BudgetVsActualPanel';
import { ManagementExceptionsPanel } from './ManagementExceptionsPanel';
import { SalesForecastPanel } from './SalesForecastPanel';
import { CustomerRetentionPanel } from './CustomerRetentionPanel';

type TrendPeriod = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
type ReportingPreset = 'today' | 'week' | 'month' | 'quarter' | 'fy' | 'previous_period' | 'custom';
type GroupBy = 'product' | 'category' | 'customer';
type BiTab =
  | 'overview'
  | 'branches'
  | 'products'
  | 'cashflow'
  | 'stock'
  | 'production'
  | 'demand'
  | 'customers'
  | 'retention'
  | 'budget'
  | 'exceptions'
  | 'suppliers'
  | 'machines'
  | 'scenario';

const BI_TABS: ReadonlyArray<TabOption<BiTab>> = [
  { id: 'overview', label: 'Executive Overview', icon: <TrendingUp className="h-3.5 w-3.5" /> },
  { id: 'branches', label: 'Branch Comparison', icon: <Building2 className="h-3.5 w-3.5" /> },
  { id: 'products', label: 'Product Profitability', icon: <Package className="h-3.5 w-3.5" /> },
  { id: 'customers', label: 'Customer Trends', icon: <Users className="h-3.5 w-3.5" /> },
  { id: 'retention', label: 'Retention & Growth', icon: <Users className="h-3.5 w-3.5" /> },
  { id: 'cashflow', label: 'Cash-Flow Forecast', icon: <Wallet className="h-3.5 w-3.5" /> },
  { id: 'stock', label: 'Stock Intelligence', icon: <Package className="h-3.5 w-3.5" /> },
  { id: 'production', label: 'Production & Wastage', icon: <Printer className="h-3.5 w-3.5" /> },
  { id: 'budget', label: 'Budget vs Actual', icon: <Target className="h-3.5 w-3.5" /> },
  { id: 'exceptions', label: 'Exceptions', icon: <ShieldAlert className="h-3.5 w-3.5" /> },
  { id: 'demand', label: 'Production Demand', icon: <Layers className="h-3.5 w-3.5" /> },
  { id: 'suppliers', label: 'Supplier Scoring', icon: <Award className="h-3.5 w-3.5" /> },
  { id: 'machines', label: 'Machine Efficiency', icon: <Gauge className="h-3.5 w-3.5" /> },
  { id: 'scenario', label: 'Pricing Simulator', icon: <Sliders className="h-3.5 w-3.5" /> },
];

/**
 * WS-8 — business intelligence & deterministic forecasting/planning suite.
 *
 * Every figure comes from the authoritative records (GL and subledgers) and the
 * KPI tiles carry a drill-down so the number can always be traced back to the
 * transactions behind it.
 */
export const BiDashboard: React.FC = () => {
  const { companyProfile, triggerShortcutNotice } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';

  const [activeTab, setActiveTab] = useState<BiTab>('overview');
  const [period, setPeriod] = useState<TrendPeriod>('monthly');
  const [groupBy, setGroupBy] = useState<GroupBy | ''>('');
  const [preset, setPreset] = useState<ReportingPreset>('fy');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [branchId, setBranchId] = useState<string>('');
  const [branches, setBranches] = useState<AccessibleBranchOption[]>([]);
  const [execSummary, setExecSummary] = useState<ExecutiveManagementSummary | null>(null);

  const cachedOverview = getViewCache<{
    kpis: KpiScorecard;
    ageing: ArAgeingBucket[];
    split: SalesSplit | null;
    stock: StockValuationItem[];
    jobs: PrintingJobEfficiency[];
    payrollCost: PayrollCostSummary | null;
    targets: KpiTarget[];
  }>('bi:overview', activeCompany?.id);
  const trendCacheKey = `bi:trends:${groupBy || 'all'}:${period}`;
  const cachedTrend = getViewCache<{ trends: SalesTrend[]; grouped: GroupedSalesTrend[] }>(trendCacheKey, activeCompany?.id);

  const [kpis, setKpis] = useState<KpiScorecard | null>(() => cachedOverview?.kpis ?? null);
  const [trends, setTrends] = useState<SalesTrend[]>(() => cachedTrend?.trends ?? []);
  const [grouped, setGrouped] = useState<GroupedSalesTrend[]>(() => cachedTrend?.grouped ?? []);
  const [ageing, setAgeing] = useState<ArAgeingBucket[]>(() => cachedOverview?.ageing ?? []);
  const [split, setSplit] = useState<SalesSplit | null>(() => cachedOverview?.split ?? null);
  const [stock, setStock] = useState<StockValuationItem[]>(() => cachedOverview?.stock ?? []);
  const [jobs, setJobs] = useState<PrintingJobEfficiency[]>(() => cachedOverview?.jobs ?? []);
  const [payrollCost, setPayrollCost] = useState<PayrollCostSummary | null>(() => cachedOverview?.payrollCost ?? null);
  const [targets, setTargets] = useState<KpiTarget[]>(() => cachedOverview?.targets ?? []);
  const [drilldown, setDrilldown] = useState<RevenueDrilldownRow[] | null>(null);

  const [loading, setLoading] = useState(() => !cachedOverview);
  const [error, setError] = useState<string | null>(null);

  const [newTargetKey, setNewTargetKey] = useState('revenue');
  const [newTargetValue, setNewTargetValue] = useState('');

  useEffect(() => {
    if (!biApi.branches) return;
    biApi
      .branches()
      .then(res => setBranches(res.branches || []))
      .catch(() => {});
  }, [activeCompany?.id]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const dateParams =
        preset === 'custom' && customStart && customEnd
          ? { startDate: customStart, endDate: customEnd }
          : {};
      const [k, a, s, st, j, p, t, ex] = await Promise.all([
        biApi.kpiScorecard(dateParams),
        branchId ? biApi.arAgeing({ branchId }) : biApi.arAgeing(),
        biApi.salesSplit(dateParams),
        biApi.stockValuation(),
        biApi.jobEfficiency(),
        biApi.payrollCost(),
        biApi.kpiTargets(),
        biApi.executiveSummary
          ? biApi
              .executiveSummary({
                preset,
                ...dateParams,
                ...(branchId ? { branchId } : {}),
              })
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      const payload = {
        kpis: k.kpis,
        ageing: a.buckets || [],
        split: s,
        stock: st.items || [],
        jobs: j.jobs || [],
        payrollCost: p,
        targets: t.targets || [],
      };
      setKpis(payload.kpis);
      setAgeing(payload.ageing);
      setSplit(payload.split);
      setStock(payload.stock);
      setJobs(payload.jobs);
      setPayrollCost(payload.payrollCost);
      setTargets(payload.targets);
      setExecSummary(ex);
      setViewCache('bi:overview', payload, activeCompany?.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to load BI data');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, preset, customStart, customEnd, branchId]);

  const loadTrends = useCallback(async () => {
    const cached = getViewCache<{ trends: SalesTrend[]; grouped: GroupedSalesTrend[] }>(trendCacheKey);
    if (cached) {
      setTrends(cached.trends);
      setGrouped(cached.grouped);
    }
    try {
      if (groupBy) {
        const res = await biApi.salesTrendsGrouped(groupBy, period);
        const rows = res.trends || [];
        setGrouped(rows);
        setTrends([]);
        setViewCache(trendCacheKey, { trends: [], grouped: rows });
      } else {
        const res = await biApi.salesTrends(period);
        const rows = res.trends || [];
        setTrends(rows);
        setGrouped([]);
        setViewCache(trendCacheKey, { trends: rows, grouped: [] });
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load sales trends');
    }
  }, [period, groupBy, trendCacheKey]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    loadTrends();
  }, [loadTrends]);

  const addTarget = async () => {
    const value = Number(newTargetValue);
    if (!newTargetKey || !Number.isFinite(value)) {
      triggerShortcutNotice('KPI key and target value are required', 'error');
      return;
    }
    try {
      await biApi.upsertKpiTarget({ kpiKey: newTargetKey, targetValue: value });
      setNewTargetValue('');
      const res = await biApi.kpiTargets();
      setTargets(res.targets || []);
      triggerShortcutNotice('KPI target saved');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save target', 'error');
    }
  };

  const toggleDrilldown = async () => {
    if (drilldown) {
      setDrilldown(null);
      return;
    }
    try {
      const res = await biApi.drilldownRevenue(50);
      setDrilldown(res.rows || []);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Drill-down failed', 'error');
    }
  };

  const stockValue = stock.reduce((sum, i) => sum + Number(i.totalValue), 0);
  const stockUnits = stock.reduce((sum, i) => sum + Number(i.onHand), 0);

  const trendRows = groupBy ? grouped : trends;
  const maxTrendValue = Math.max(
    1,
    ...trendRows.map(r => Number((r as any).revenue || 0))
  );

  return (
    <PageShell>
      <PageHeader
        title="Business Intelligence & Forecasting"
        subtitle="GL-reconciled scorecards alongside deterministic cash-flow, demand, customer, supplier, machine efficiency, and pricing scenario models."
        icon={<TrendingUp className="h-5 w-5" />}
        actions={
          activeTab === 'overview' ? (
            <button type="button" onClick={loadAll} disabled={loading} className="btn btn-secondary">
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          ) : undefined
        }
      />

      <Tabs
        tabs={BI_TABS}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel="Business Intelligence Modules"
      />

      {/* Unified Reporting Period & Branch Filter Bar */}
      {['overview', 'branches', 'products', 'customers', 'production'].includes(activeTab) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200/80 bg-[#faf8f4] px-3.5 py-2 text-xs dark:border-white/[0.07] dark:bg-slate-900/50">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="bi-period-preset" className="font-semibold uppercase tracking-wide text-slate-500">
              Period
            </label>
            <select
              id="bi-period-preset"
              aria-label="Reporting period preset"
              value={preset}
              onChange={e => setPreset(e.target.value as ReportingPreset)}
              className="h-8 rounded-lg border border-slate-300/80 bg-white px-2.5 text-xs font-medium text-slate-800 shadow-2xs outline-none transition focus:border-[#0f4c4a] focus:ring-2 focus:ring-[#0f4c4a]/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="today">Today</option>
              <option value="week">This Week</option>
              <option value="month">This Month (MTD)</option>
              <option value="quarter">This Quarter (QTD)</option>
              <option value="fy">Financial Year (YTD)</option>
              <option value="previous_period">Previous Month</option>
              <option value="custom">Custom Range</option>
            </select>
            {preset === 'custom' && (
              <>
                <input
                  type="date"
                  aria-label="Custom start date"
                  value={customStart}
                  onChange={e => setCustomStart(e.target.value)}
                  className="h-8 rounded-lg border border-slate-300/80 bg-white px-2 text-xs text-slate-800 outline-none focus:border-[#0f4c4a] focus:ring-2 focus:ring-[#0f4c4a]/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="date"
                  aria-label="Custom end date"
                  value={customEnd}
                  onChange={e => setCustomEnd(e.target.value)}
                  className="h-8 rounded-lg border border-slate-300/80 bg-white px-2 text-xs text-slate-800 outline-none focus:border-[#0f4c4a] focus:ring-2 focus:ring-[#0f4c4a]/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                />
              </>
            )}
          </div>
          {activeTab !== 'branches' && branches.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="bi-branch-filter" className="font-semibold uppercase tracking-wide text-slate-500">
                Branch
              </label>
              <select
                id="bi-branch-filter"
                aria-label="Branch filter"
                value={branchId}
                onChange={e => setBranchId(e.target.value)}
                className="h-8 max-w-[260px] rounded-lg border border-slate-300/80 bg-white px-2.5 text-xs font-medium text-slate-800 shadow-2xs outline-none transition focus:border-[#0f4c4a] focus:ring-2 focus:ring-[#0f4c4a]/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="">All Accessible</option>
                {branches.map(b => (
                  <option key={b.isHeadOffice ? 'head_office' : String(b.id)} value={b.isHeadOffice ? 'head_office' : String(b.id)}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      <PageTransition viewKey={activeTab} yOffset={6} className="space-y-5">
      {activeTab === 'branches' && (
        <BranchComparisonPanel
          preset={preset}
          startDate={customStart || undefined}
          endDate={customEnd || undefined}
        />
      )}
      {activeTab === 'products' && (
        <ProductProfitabilityPanel
          preset={preset}
          startDate={customStart || undefined}
          endDate={customEnd || undefined}
          branchId={branchId || undefined}
        />
      )}
      {activeTab === 'cashflow' && <CashFlowForecastPanel />}
      {activeTab === 'stock' && <StockIntelligencePanel />}
      {activeTab === 'production' && (
        <ProductionWastagePanel
          preset={preset}
          startDate={customStart || undefined}
          endDate={customEnd || undefined}
          branchId={branchId || undefined}
        />
      )}
      {activeTab === 'budget' && <BudgetVsActualPanel />}
      {activeTab === 'exceptions' && <ManagementExceptionsPanel />}
      {activeTab === 'demand' && <ProductionDemandPanel />}
      {activeTab === 'customers' && (
        <CustomerTrendsPanel
          preset={preset}
          startDate={customStart || undefined}
          endDate={customEnd || undefined}
          branchId={branchId || undefined}
        />
      )}
      {activeTab === 'retention' && (
        <CustomerRetentionPanel currency={currency} branchId={branchId || undefined} />
      )}
      {activeTab === 'suppliers' && <SupplierPerformancePanel />}
      {activeTab === 'machines' && <MachineEfficiencyPanel />}
      {activeTab === 'scenario' && <PricingScenarioPanel />}

      {activeTab === 'overview' && (
        <>
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      <ExecutiveOverviewPanel
        summary={execSummary}
        currency={currency}
        loading={loading}
      />

      <SalesForecastPanel branchId={branchId || undefined} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          animationIndex={0}
          label="Revenue"
          value={<AnimatedCounter value={Number(kpis?.totalRevenue || 0)} formatter={v => formatCurrency(v, currency)} />}
          hint={`${kpis?.totalInvoices ?? 0} invoices`}
          icon={<TrendingUp className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !kpis}
        />
        <StatCard
          animationIndex={1}
          label="Gross profit"
          value={<AnimatedCounter value={Number(kpis?.grossProfit || 0)} delayMs={70} formatter={v => formatCurrency(v, currency)} />}
          hint={`${kpis?.grossMargin || '0.00'}% margin`}
          icon={<Wallet className="h-4 w-4" />}
          tone="blue"
          loading={loading && !kpis}
        />
        <StatCard
          animationIndex={2}
          label="Outstanding receivables"
          value={<AnimatedCounter value={Number(kpis?.outstandingReceivables || split?.outstanding || 0)} delayMs={140} formatter={v => formatCurrency(v, currency)} />}
          hint={`${kpis?.totalCustomers ?? 0} customers`}
          icon={<Users className="h-4 w-4" />}
          tone="amber"
          loading={loading && !kpis}
        />
        <StatCard
          animationIndex={3}
          label="Stock on hand"
          value={<AnimatedCounter value={stockValue} delayMs={210} formatter={v => formatCurrency(v, currency)} />}
          hint={`${kpis?.totalInventoryItems ?? stock.length} items · ${stockUnits.toLocaleString()} units`}
          icon={<Package className="h-4 w-4" />}
          tone="neutral"
          loading={loading && !kpis && stock.length === 0}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Revenue drill-down
        </span>
        <button
          type="button"
          onClick={toggleDrilldown}
          className="btn btn-secondary py-1.5 text-xs"
        >
          <ChevronDown className={`h-3.5 w-3.5 ${drilldown ? 'rotate-180' : ''}`} />
          {drilldown ? 'Hide transactions' : 'Show underlying transactions'}
        </button>
        {kpis?.revenueTarget != null && (
          <StatusBadge tone={Number(kpis.revenueVariance) >= 0 ? 'success' : 'warning'}>
            Target {formatCurrency(Number(kpis.revenueTarget), currency)} · variance{' '}
            {formatCurrency(Number(kpis.revenueVariance || 0), currency)}
          </StatusBadge>
        )}
      </div>

      {drilldown && (
        <Panel title="Revenue drill-down" icon={<TrendingUp className="h-4 w-4 text-emerald-600" />}>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Number</th>
                  <th>Customer</th>
                  <th>Date</th>
                  <th className="text-right">Total</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {drilldown.map(r => (
                  <tr key={r.id}>
                    <td className="font-mono">{r.number}</td>
                    <td>{r.customer}</td>
                    <td className="whitespace-nowrap text-xs text-slate-500">{r.date}</td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(r.total), currency)}
                    </td>
                    <td>
                      <StatusBadge tone="info">{r.status}</StatusBadge>
                    </td>
                  </tr>
                ))}
                {drilldown.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-xs text-slate-500">
                      No revenue rows.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Panel
        title="Sales trends"
        description="Revenue, cost and margin over time, optionally grouped by product, category or customer."
        icon={<TrendingUp className="h-4 w-4 text-brand-600" />}
        actions={
          <div className="flex flex-wrap gap-2">
            <select
              value={period}
              onChange={e => setPeriod(e.target.value as TrendPeriod)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              {(['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as TrendPeriod[]).map(p => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              value={groupBy}
              onChange={e => setGroupBy(e.target.value as GroupBy | '')}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">Over time</option>
              <option value="product">By product</option>
              <option value="category">By category</option>
              <option value="customer">By customer</option>
            </select>
          </div>
        }
      >
        {trendRows.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">No sales data yet.</p>
        ) : groupBy ? (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th className="text-right">Invoices</th>
                  <th className="text-right">Revenue</th>
                  <th className="text-right">Cost</th>
                  <th className="text-right">Margin</th>
                </tr>
              </thead>
              <tbody>
                {grouped.map(g => (
                  <tr key={g.groupKey}>
                    <td className="font-medium">{g.groupLabel}</td>
                    <td className="text-right font-mono tabular-nums">{g.invoiceCount}</td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(g.revenue), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(g.cost), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums text-emerald-600">
                      {formatCurrency(Number(g.margin), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-2">
            {trends.map((t, idx) => {
              const revenue = Number(t.revenue);
              return (
                <div key={t.period} className="flex items-center gap-3">
                  <span className="w-28 shrink-0 truncate font-mono text-xs text-slate-500">
                    {t.period}
                  </span>
                  <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
                    <AnimatedHorizontalBar
                      className="h-full rounded-full bg-brand-500"
                      percent={Math.max(2, (revenue / maxTrendValue) * 100)}
                      index={idx}
                    />
                  </div>
                  <span className="w-24 shrink-0 text-right font-mono text-xs tabular-nums">
                    {formatCurrency(revenue, currency)}
                  </span>
                  <span className="w-24 shrink-0 text-right font-mono text-xs tabular-nums text-emerald-600">
                    {formatCurrency(Number(t.margin), currency)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Receivables ageing"
          description="Outstanding balances by age bucket."
          icon={<Users className="h-4 w-4 text-amber-600" />}
        >
          <div className="space-y-2">
            {ageing.map(b => (
              <div key={b.bucket} className="flex items-center justify-between text-sm">
                <span className="text-slate-600 dark:text-slate-300">{b.bucket}</span>
                <span className="font-mono tabular-nums">
                  {formatCurrency(Number(b.amount), currency)}{' '}
                  <span className="text-xs text-slate-400">({b.count})</span>
                </span>
              </div>
            ))}
            {ageing.length === 0 && (
              <p className="py-4 text-center text-xs text-slate-500">No outstanding balances.</p>
            )}
          </div>
          {split && (
            <div className="mt-3 flex gap-4 border-t border-slate-200 pt-3 text-xs dark:border-white/[0.07]">
              <span>
                Settled{' '}
                <strong className="font-mono tabular-nums">
                  {formatCurrency(Number(split.settled), currency)}
                </strong>
              </span>
              <span>
                Outstanding{' '}
                <strong className="font-mono tabular-nums">
                  {formatCurrency(Number(split.outstanding), currency)}
                </strong>
              </span>
            </div>
          )}
        </Panel>

        <Panel
          title="Payroll cost"
          description="Aggregate statutory payroll cost across all runs."
          icon={<Users className="h-4 w-4 text-indigo-600" />}
        >
          {payrollCost ? (
            <div className="grid grid-cols-2 gap-3 text-sm">
              {[
                ['Gross', payrollCost.totalGross],
                ['PAYE', payrollCost.totalPAYE],
                ['Pension (employee)', payrollCost.totalPensionEmployee],
                ['Pension (employer)', payrollCost.totalPensionEmployer],
                ['Other deductions', payrollCost.totalOtherDeductions],
                ['Net pay', payrollCost.totalNet],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-slate-50 p-2.5 dark:bg-white/[0.04]">
                  <div className="text-2xs uppercase text-slate-400">{label}</div>
                  <div className="font-mono font-semibold tabular-nums">
                    {formatCurrency(Number(value), currency)}
                  </div>
                </div>
              ))}
              <div className="col-span-2 text-xs text-slate-500">
                Headcount: {payrollCost.headcount}
              </div>
            </div>
          ) : (
            <p className="py-4 text-center text-xs text-slate-500">No payroll data.</p>
          )}
        </Panel>
      </div>

      <Panel
        title="Stock valuation"
        description="On-hand quantity valued at unit cost."
        icon={<Package className="h-4 w-4 text-emerald-600" />}
      >
        {stock.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">No inventory items.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Name</th>
                  <th className="text-right">On hand</th>
                  <th className="text-right">Unit cost</th>
                  <th className="text-right">Value</th>
                </tr>
              </thead>
              <tbody>
                {stock.map(i => (
                  <tr key={i.itemId}>
                    <td className="font-mono">{i.sku}</td>
                    <td>{i.name}</td>
                    <td className="text-right font-mono tabular-nums">{i.onHand}</td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(i.unitCost), currency)}
                    </td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {formatCurrency(Number(i.totalValue), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel
        title="Printing job efficiency"
        description="Revenue, cost and margin per job — the same figures the profitability report uses."
        icon={<Printer className="h-4 w-4 text-slate-500" />}
      >
        {jobs.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">No printing jobs yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Status</th>
                  <th className="text-right">Revenue</th>
                  <th className="text-right">Cost</th>
                  <th className="text-right">Margin</th>
                  <th className="text-right">Margin %</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map(j => (
                  <tr key={j.jobId}>
                    <td className="font-mono">{j.jobNumber}</td>
                    <td>
                      <StatusBadge tone="neutral">{j.status}</StatusBadge>
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(j.totalRevenue), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(j.totalCost), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(j.margin), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">{j.marginPct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel
        title="KPI targets"
        description="Targets and variance. Variance is actual minus target; positive is ahead."
        icon={<Target className="h-4 w-4 text-purple-600" />}
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300">KPI key</span>
            <input
              value={newTargetKey}
              onChange={e => setNewTargetKey(e.target.value)}
              className="mt-1 w-48 rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300">Target</span>
            <input
              type="number"
              value={newTargetValue}
              onChange={e => setNewTargetValue(e.target.value)}
              className="mt-1 w-32 rounded-md border border-slate-300 bg-white px-3 py-2 tabular-nums dark:border-slate-700 dark:bg-slate-900"
            />
          </label>
          <button type="button" onClick={addTarget} className="btn btn-primary">
            Save target
          </button>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>KPI</th>
                <th className="text-right">Target</th>
                <th>Period</th>
                <th>Effective from</th>
              </tr>
            </thead>
            <tbody>
              {targets.map(t => (
                <tr key={t.id}>
                  <td className="font-mono">{t.kpiKey}</td>
                  <td className="text-right font-mono tabular-nums">
                    {formatCurrency(Number(t.targetValue), currency)}
                  </td>
                  <td className="text-xs text-slate-500">{t.period}</td>
                  <td className="text-xs text-slate-500">{t.effectiveFrom}</td>
                </tr>
              ))}
              {targets.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-xs text-slate-500">
                    No KPI targets set.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
        </>
      )}
      </PageTransition>
    </PageShell>
  );
};