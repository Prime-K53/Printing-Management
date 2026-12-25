import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { WORKSPACE_READY_EVENT } from '../../services/workspaceEvents';
import { ApiBankTransaction, commercialApi } from '../../services/commercialApi';
import { financeControlsApi } from '../../services/financeControlsApi';
import type { DashboardAlerts } from '../../services/financeControlsApi';
import { SalesOverviewChart } from '../charts/SalesOverviewChart';
import { Button, EmptyState, InlineAlert, MetricTile, PageHeader, PageShell, StatCard } from '../common/ui';
import { AnimatedCounter, AnimatedHorizontalBar } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { useNavigationBadges } from '../../hooks/useNavigationBadges';
import {
  TrendingUp,
  Scale,
  FileText,
  Receipt,
  ArrowUpRight,
  ArrowDownRight,
  CheckCircle2,
  ChevronRight,
  Landmark,
  BarChart3,
  AlertTriangle,
  RefreshCw,
  History,
  Calendar,
  Calculator,
  Factory,
  FileCheck2,
  Printer,
  Package,
} from 'lucide-react';

/** Compact mobile KPI money: K222.5k / K1.2M style (exact value stays in reports). */
function formatCompactMoney(value: number, symbol: string): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const trim = (s: string) => s.replace(/\.0$/, '');
  if (abs >= 1_000_000) return `${sign}${symbol}${trim((abs / 1_000_000).toFixed(1))}M`;
  if (abs >= 1_000) return `${sign}${symbol}${trim((abs / 1_000).toFixed(1))}k`;
  return `${sign}${symbol}${Math.round(abs)}`;
}

function truncateName(value: string, max = 24): string {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export const DashboardView: React.FC = () => {
  const {
    companyProfile,
    setCurrentView,
    setIsNewInvoiceOpen,
    setIsEnterBillOpen,
    activeFinancialYear,
    activeFinancialYearId,
    financialYears,
    setActiveFinancialYearId,
    openSettingsDestination,
  } = useAccounting();
  const { activeCompany, hasPermission, user } = useAuth();
  const currency = getCurrencySymbol(companyProfile.currency);
  const canReadReports = hasPermission('reports:read');
  const canReadInvoices = hasPermission('invoices:read');
  const canCreateInvoice = hasPermission('invoices:write');
  const canEnterBill = hasPermission('bills:write');
  const greetingName = (user?.displayName?.trim().split(/\s+/)[0] || user?.username || 'Team').trim();

  // Live clock so the greeting/date never go stale across hour boundaries.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const fyStartDate =
    activeFinancialYearId === 'all'
      ? '2000-01-01'
      : activeFinancialYear?.startDate;
  const fyEndDate =
    activeFinancialYearId === 'all'
      ? '2099-12-31'
      : activeFinancialYear?.endDate;
  const dashboardCacheKey = `dashboard:${activeFinancialYearId ?? 'default'}:${fyStartDate ?? ''}:${fyEndDate ?? ''}`;
  const cachedDash = getViewCache<{
    overview: any;
    recentBankTxns: ApiBankTransaction[];
    alerts: DashboardAlerts | null;
    lastUpdated: string | null;
  }>(dashboardCacheKey, activeCompany?.id);

  const [overview, setOverview] = useState<any | null>(() => cachedDash?.overview ?? null);
  // Badge counts for the mobile alert banner; refetched whenever the
  // dashboard reloads (lastUpdated changes on every load).
  const [lastUpdatedTick, setLastUpdatedTick] = useState<string | undefined>(undefined);
  const navBadges = useNavigationBadges(lastUpdatedTick);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [recentBankTxns, setRecentBankTxns] = useState<ApiBankTransaction[]>(() => cachedDash?.recentBankTxns ?? []);
  const [alerts, setAlerts] = useState<DashboardAlerts | null>(() => cachedDash?.alerts ?? null);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(() => cachedDash?.lastUpdated ?? null);
  const [loading, setLoading] = useState(() => !cachedDash?.overview);
  const [docTab, setDocTab] = useState<'invoices' | 'sales-orders' | 'quotes'>('invoices');
  const { isPhone } = useResponsiveHeader();

  useEffect(() => {
    const nextCached = getViewCache<{
      overview: any;
      recentBankTxns: ApiBankTransaction[];
      alerts: DashboardAlerts | null;
      lastUpdated: string | null;
    }>(dashboardCacheKey, activeCompany?.id);
    if (nextCached?.overview) {
      setOverview(nextCached.overview);
      setRecentBankTxns(nextCached.recentBankTxns);
      setAlerts(nextCached.alerts);
      setLastUpdated(nextCached.lastUpdated);
      setLoading(false);
    } else {
      // No cached snapshot for this company/FY: clear any previous
      // company/FY figures so stale numbers are never shown under the new
      // context while the fresh load is in flight.
      setOverview(null);
      setRecentBankTxns([]);
      setAlerts(null);
      setAlertsError(null);
      setOverviewError(null);
      setLastUpdated(null);
      setLoading(true);
    }
  }, [dashboardCacheKey, activeCompany?.id]);

  // Monotonic request sequence: only the latest load may apply state, so a
  // slow response for a previous company/FY (or an earlier refresh) cannot
  // overwrite newer dashboard data.
  const dashboardLoadSeqRef = useRef(0);

  const loadDashboard = useCallback(async () => {
    const seq = ++dashboardLoadSeqRef.current;
    const isCurrent = () => dashboardLoadSeqRef.current === seq;
    setLoading(true);
    setAlertsError(null);
    try {
      const ovPromise =
        fyStartDate && fyEndDate
          ? commercialApi.getAnalyticsOverview({ startDate: fyStartDate, endDate: fyEndDate })
          : commercialApi.getAnalyticsOverview();
      const [ov, txns, alertFeed] = await Promise.all([
        ovPromise.catch(err => {
          if (isCurrent()) setOverviewError(err?.message || 'Dashboard data unavailable');
          return null;
        }),
        // Bounded recent feed: newest-first, FY-scoped, max 6 rows instead of
        // downloading the full posted history. Client filter below stays as a
        // defensive no-op when the server honours the params.
        commercialApi
          .listBankTransactions({
            status: 'posted',
            limit: 6,
            ...(fyStartDate && fyEndDate ? { fromDate: fyStartDate, toDate: fyEndDate } : {}),
          })
          .catch(() => []),
        canReadReports
          ? financeControlsApi.dashboardAlerts().catch(err => {
              if (isCurrent()) setAlertsError(err?.message || 'Operational alerts unavailable');
              return null;
            })
          : Promise.resolve(null),
      ]);
      if (!isCurrent()) return;
      const updatedStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const filteredTxns = activeFinancialYear
        ? txns.filter(
            (t: ApiBankTransaction) =>
              t.date >= activeFinancialYear.startDate && t.date <= activeFinancialYear.endDate
          )
        : txns;
      const slicedTxns = filteredTxns.slice(0, 6);
      if (ov) {
        setOverview(ov);
        setOverviewError(null);
        setViewCache(
          dashboardCacheKey,
          {
            overview: ov,
            recentBankTxns: slicedTxns,
            alerts: alertFeed,
            lastUpdated: updatedStr,
          },
          activeCompany?.id
        );
      }
      // One clock format everywhere on this page (matches the status bar).
      setLastUpdated(updatedStr);
      setLastUpdatedTick(new Date().toISOString());
      setRecentBankTxns(slicedTxns);
      setAlerts(alertFeed);
    } finally {
      if (dashboardLoadSeqRef.current === seq) setLoading(false);
    }
  }, [activeCompany?.id, canReadReports, fyStartDate, fyEndDate, activeFinancialYear, dashboardCacheKey]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    const onUpdated = () => loadDashboard();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [loadDashboard]);

  // Signal the app-level splash gate that the dashboard's initial load has
  // settled (data loaded or handled error shown). Once per mount: later
  // refreshes are ordinary in-page reloads and must not resurrect the splash.
  const initialLoadSignalledRef = useRef(false);
  useEffect(() => {
    if (loading || initialLoadSignalledRef.current) return;
    initialLoadSignalledRef.current = true;
    window.dispatchEvent(new Event(WORKSPACE_READY_EVENT));
  }, [loading]);

  const kpis = overview?.kpis || {
    ytdRevenue: 0,
    ytdCogs: 0,
    ytdExpenses: 0,
    ytdNetIncome: 0,
    netProfitMarginPct: 0,
    totalBankCash: 0,
    creditCardDebt: 0,
    netLiquidCash: 0,
    totalArOutstanding: 0,
    totalApOutstanding: 0,
  };

  const totalIncome = Number(kpis.ytdRevenue || 0);
  const totalCogs = Number(kpis.ytdCogs || 0);
  const totalExpenses = Number(kpis.ytdExpenses || 0);
  const grossProfit = totalIncome - totalCogs;
  const netIncome = Number(kpis.ytdNetIncome || 0);
  const netMargin = Number(kpis.netProfitMarginPct || 0);
  const totalCash = Number(kpis.totalBankCash || 0);
  const totalAr = Number(kpis.totalArOutstanding || 0);
  const totalAp = Number(kpis.totalApOutstanding || 0);
  const unpaidInvoicesTotal =
    kpis.unpaidInvoicesTotal !== undefined && kpis.unpaidInvoicesTotal !== null
      ? Number(kpis.unpaidInvoicesTotal)
      : totalAr;
  const unpaidInvoicesCount =
    typeof kpis.unpaidInvoicesCount === 'number'
      ? kpis.unpaidInvoicesCount
      : navBadges.openInvoices;
  const unpaidOverdueCount =
    typeof kpis.overdueInvoicesCount === 'number'
      ? kpis.overdueInvoicesCount
      : (alerts?.counts?.overdueInvoices ?? navBadges.overdueInvoices ?? 0);
  const overdueAlertAmount = alerts?.alerts?.find(a => a.key === 'overdue_receivables')?.amount;
  const overdueInvoicesTotal =
    kpis.overdueInvoicesTotal !== undefined && kpis.overdueInvoicesTotal !== null
      ? Number(kpis.overdueInvoicesTotal)
      : overdueAlertAmount !== undefined
        ? Number(overdueAlertAmount)
        : null;
  // Most recent invoice that still has an open balance, surfaced in the KPI
  // footer so it shows a concrete customer + amount instead of a total that
  // can read as zero when the aggregate alone is not meaningful.
  const latestUnpaidInvoice = overview?.latestUnpaidInvoice ?? null;
  const unpaidInvoicesHint =
    typeof unpaidInvoicesCount === 'number'
      ? unpaidOverdueCount > 0
        ? `${unpaidInvoicesCount} open · ${unpaidOverdueCount} overdue`
        : `${unpaidInvoicesCount} unpaid invoice${unpaidInvoicesCount === 1 ? '' : 's'}`
      : 'Open accounts receivable';
  const unpaidBarPct =
    totalIncome > 0
      ? Math.min(100, (unpaidInvoicesTotal / totalIncome) * 100)
      : unpaidInvoicesTotal > 0
        ? 100
        : 0;

  const topProducts: Array<{ key: string; name: string; sku: string | null; quantity: number; amount: number }> =
    overview?.topProducts || [];
  const topProductMaxQty = topProducts.reduce((max, item) => Math.max(max, Number(item.quantity || 0)), 0);

  const recentDocuments: {
    invoices: Array<{ id: number; number: string; customerName: string; date: string; dueDate?: string | null; status: string; total: number; balanceDue?: number }>;
    salesOrders: Array<{ id: number; number: string; customerName: string; date: string; status: string; total: number }>;
    quotes: Array<{ id: number; number: string; customerName: string; title?: string | null; date: string; validUntil?: string | null; status: string; total: number }>;
  } = overview?.recentDocuments || { invoices: [], salesOrders: [], quotes: [] };

  const formatDocStatus = (status: string) =>
    String(status || '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase());

  const getDocStatusTone = (status: string) => {
    const s = String(status || '').toLowerCase();
    if (['paid', 'accepted', 'fulfilled', 'converted', 'invoiced'].includes(s)) {
      return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300';
    }
    if (['overdue', 'rejected', 'expired', 'voided', 'cancelled'].includes(s)) {
      return 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300';
    }
    if (['sent', 'confirmed', 'partial', 'partially_paid', 'in_progress'].includes(s)) {
      return 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300';
    }
    return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  };

  const formatQty = (value: number) =>
    Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });

  const topDebtors: Array<{ customerId: number; name: string; balance: number }> = overview?.topDebtors || [];
  const topCreditors: Array<{ vendorId: number; name: string; balance: number }> = overview?.topCreditors || [];

  // GL monthly trend from the same overview payload as the KPIs, so the
  // chart reconciles exactly: revenue = YTD revenue, expenses = COGS + OpEx.
  const glTrends = (overview?.monthlyTrend || []).map((m: { month: string; revenue: number; expenses: number }) => ({
    period: m.month.length === 7 ? `${m.month}-01` : m.month,
    revenue: String(m.revenue),
    cost: String(m.expenses),
    margin: String(Number(m.revenue) - Number(m.expenses)),
    invoiceCount: 0,
  }));

  const creditCardDebt = Number(kpis.creditCardDebt || 0);
  // A margin beyond ±100% (tiny revenue vs huge expenses) is not meaningful
  // as a percentage — show "n/m" and explain via the anomaly banner instead.
  const marginMeaningful = totalIncome > 0 && Math.abs(netMargin) <= 100;
  const opexMultiple = totalIncome > 0 ? totalExpenses / totalIncome : null;
  const showExpenseAnomaly =
    overview !== null &&
    ((opexMultiple !== null && opexMultiple > 2 && totalExpenses > 0) || (totalIncome <= 0 && totalExpenses > 0));
  const apMultiple = totalIncome > 0 ? totalAp / totalIncome : null;
  const showApAnomaly = overview !== null && apMultiple !== null && apMultiple > 10 && totalAp > 0;

  const pipeline = overview?.pipeline as { quoted: number; inProduction: number; delivered: number } | undefined;

  // Printing pipeline stages, in flow order. Each stage keeps its own basis
  // (open stock for quotes/WIP, period throughput for delivered), so the
  // redesign presents them as a connected flow rather than parts of a whole.
  const pipelineStages = pipeline
    ? [
        {
          label: 'Open Quotes / Contracts',
          count: pipeline.quoted,
          description: 'Draft, sent or accepted quotes',
          mobileHint: 'Draft / sent / accepted',
          tone: 'amber' as const,
          icon: FileText,
          onSelect: () => setCurrentView('contracts'),
        },
        {
          label: 'In Production',
          count: pipeline.inProduction,
          description: 'Work orders & printing jobs in progress',
          mobileHint: 'Jobs in progress',
          tone: 'blue' as const,
          icon: Factory,
          onSelect: () => setCurrentView('production-schedule'),
        },
        {
          label: 'Delivered (Period)',
          count: pipeline.delivered,
          description: 'Delivery notes delivered in period',
          mobileHint: 'Delivered this period',
          tone: 'emerald' as const,
          icon: FileCheck2,
          onSelect: () => setCurrentView('contracts'),
        },
      ]
    : [];
  // Mobile pipeline progress bars scale to the largest stage (visual
  // comparison only — stages keep their own bases, see above).
  const pipelineMaxCount = pipelineStages.reduce((max, s) => Math.max(max, s.count), 0);

  // --- Mobile & Tablet (<1200px) dashboard design ---------------------------
  const grossMarginPct = totalIncome > 0 ? (grossProfit / totalIncome) * 100 : null;
  const pctOfRevenue = (v: number) => (totalIncome > 0 ? (v / totalIncome) * 100 : 0);
  const pctHint = (v: number) => {
    if (totalIncome <= 0) return v > 0 ? 'No revenue recorded' : 'No revenue';
    const pct = pctOfRevenue(v);
    if (pct > 100) return '>100% of revenue';
    return `${pct.toFixed(1)}% of revenue`;
  };
  const grossHint =
    grossMarginPct !== null && Math.abs(grossMarginPct) <= 100
      ? `${grossMarginPct.toFixed(1)}% of revenue`
      : totalIncome > 0
        ? 'Margin over 100% of revenue'
        : 'No revenue recorded';
  const overdueCount = navBadges.overdueInvoices ?? 0;
  const lowStockCount = navBadges.lowStock ?? 0;
  const alertBannerParts: string[] = [];
  if (overdueCount > 0) alertBannerParts.push(`${overdueCount} overdue invoice${overdueCount === 1 ? '' : 's'}`);
  if (lowStockCount > 0) alertBannerParts.push(`${lowStockCount} low-stock item${lowStockCount === 1 ? '' : 's'}`);
  const alertBannerText =
    alertBannerParts.join(' · ') ||
    (alerts?.alerts.slice(0, 2).map(a => a.title).join(' · ') ?? '');


  // Mobile KPI cards mirror the Examination Printing MetricTile design:
  // horizontal tile with tone left bar, icon tile, label/value/hint column,
  // and the progress bar as a secondary row underneath.
  const mobileKpiCard = (
    label: string,
    value: number,
    barPct: number,
    hint: string,
    tone: React.ComponentProps<typeof MetricTile>['tone'],
    icon: React.ReactNode,
    onClick?: () => void,
    index = 0
  ) => {
    const tileLoading = !overview && !overviewError;
    return (
    <button
      type="button"
      onClick={onClick ?? (canReadReports ? () => setCurrentView('reports') : undefined)}
      className="block w-full text-left"
      aria-label={tileLoading ? `${label}: loading` : `${label}: ${formatCurrency(value, currency)}`}
    >
      <MetricTile
        loading={tileLoading}
        label={label}
        value={
          <AnimatedCounter
            value={value}
            delayMs={index * 70}
            formatter={v => formatCompactMoney(v, currency)}
          />
        }
        hint={hint}
        icon={icon}
        tone={tone}
        compact
        progressPct={barPct}
      />
    </button>
    );
  };


  const mobileDashboard = (
    <>
      {/* Simple Revenue & Cost Trend chart (same GL series as desktop) */}
      <SalesOverviewChart
        compact
        title={
          activeFinancialYear
            ? `Revenue & Cost Trend (${activeFinancialYear.code})`
            : 'Revenue & Cost Trend'
        }
        subtitle="GL revenue vs COGS + operating expenses"
        reportLabel="Open P&L Report →"
        currency={currency}
        startDate={fyStartDate}
        endDate={fyEndDate}
        fixedTrends={overview ? glTrends : overviewError ? [] : undefined}
        fixedLoading={!overview && !overviewError}
        onOpenReport={() => setCurrentView('reports')}
      />

      {/* Alert banner (overdue invoices / low stock, else top alert titles) */}
      {alertBannerText && (
        <button
          type="button"
          onClick={() => setCurrentView('finance-controls')}
          className="flex w-full items-center gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-left dark:border-amber-500/30 dark:bg-amber-500/15"
          aria-label={`Operational alerts: ${alertBannerText}`}
        >
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <span className="min-w-0 text-[13px] font-semibold text-amber-900 dark:text-amber-100">
            {alertBannerText}
          </span>
          <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
        </button>
      )}

      {/* Compact 2x2 KPI cards (Examination MetricTile design) */}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
        {mobileKpiCard('Revenue', totalIncome, 100, 'Posted revenue', 'emerald', <TrendingUp className="h-4 w-4" />, undefined, 0)}
        {mobileKpiCard(
          'Gross Profit',
          grossProfit,
          grossMarginPct ?? 0,
          grossHint,
          'blue',
          <Scale className="h-4 w-4" />,
          undefined,
          1
        )}
        {mobileKpiCard(
          'Unpaid Invoices',
          unpaidInvoicesTotal,
          unpaidBarPct,
          unpaidInvoicesHint,
          'amber',
          <FileText className="h-4 w-4" />,
          canReadInvoices ? () => setCurrentView('invoices') : undefined,
          2
        )}
        {mobileKpiCard('Operating Exp.', totalExpenses, pctOfRevenue(totalExpenses), pctHint(totalExpenses), 'neutral', <Calculator className="h-4 w-4" />, undefined, 3)}
      </div>

      {/* Printing Pipeline KPIs — same compact MetricTile design as the
          money KPI cards above (tone bar, icon tile, progress row) */}
      {pipeline && (
        <section className="surface dashboard-panel" aria-label="Printing contract pipeline">
          <div className="dashboard-panel-header">
            <div className="flex items-center gap-2">
              <Printer className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
              <h2 className="section-title">Printing Pipeline</h2>
            </div>
            <span className="dashboard-panel-meta font-mono">
              {activeFinancialYear ? activeFinancialYear.code : 'Current period'}
            </span>
          </div>
          <div className="dashboard-panel-body">
            <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 min-[900px]:grid-cols-3">
              {pipelineStages.map((stage, stageIndex) => (
                <button
                  key={stage.label}
                  type="button"
                  onClick={stage.onSelect}
                  className={`block w-full text-left ${stageIndex === pipelineStages.length - 1 ? 'min-[360px]:col-span-2 min-[900px]:col-span-1' : ''}`}
                  aria-label={`${stage.label}: ${stage.count}. ${stage.description}`}
                >
                  <MetricTile
                    label={stage.label}
                    value={
                      <AnimatedCounter
                        value={stage.count}
                        delayMs={stageIndex * 70}
                        formatter={v => Math.round(v).toString()}
                      />
                    }
                    hint={stage.mobileHint}
                    icon={<stage.icon className="h-4 w-4" />}
                    tone={stage.tone}
                    compact
                    progressPct={pipelineMaxCount > 0 ? (stage.count / pipelineMaxCount) * 100 : 0}
                  />
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

    </>
  );

  return (
    <PageShell>
      {/* View Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          {isPhone ? (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[19px] min-[600px]:text-[22px] font-bold tracking-tight text-slate-900 dark:text-white">
                  {`Good ${now.getHours() < 12 ? 'morning' : now.getHours() < 17 ? 'afternoon' : 'evening'}, ${greetingName}`}
                </h1>
                <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  {now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ·{' '}
                  {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </p>
              </div>
              {overview && (
                <span
                  className={`mt-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    overview.ledgerBalanced === false
                      ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                      : 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {overview.ledgerBalanced === false ? 'Ledger differs' : 'Ledger balanced'}
                </span>
              )}
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                  {`Good ${now.getHours() < 12 ? 'morning' : now.getHours() < 17 ? 'afternoon' : 'evening'}, ${greetingName}`}
                </h1>
              </div>
              <p className="text-2xs font-medium text-slate-500 dark:text-slate-400">
                {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ·{' '}
                {now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
              </p>
              <p className="text-body text-slate-600 dark:text-slate-400">
                Live operational exceptions, cash position and printing contract pipeline.
              </p>
            </>
          )}
        </div>
        <div className="hidden w-full flex-wrap items-center gap-2 min-[600px]:flex min-[600px]:w-auto">
          {lastUpdated && (
            <span className="hidden sm:inline text-2xs font-medium text-slate-600 dark:text-slate-400 font-mono tabular-nums">
              Updated {lastUpdated}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={loadDashboard}
            disabled={loading}
            aria-label="Refresh dashboard"
            title="Refresh dashboard"
            className="flex-1 min-[600px]:flex-initial"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} aria-hidden="true" />}
          >
            Refresh
          </Button>
          {canEnterBill && (
            <Button
              variant="secondary"
              size="sm"
              className="flex-1 min-[600px]:flex-initial"
              icon={<Receipt className="w-3.5 h-3.5" strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => setIsEnterBillOpen(true)}
            >
              Enter Bill
            </Button>
          )}
          {canCreateInvoice && (
            <Button
              variant="primary"
              size="sm"
              className="flex-1 min-[600px]:flex-initial"
              icon={<FileText className="w-3.5 h-3.5" strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => setIsNewInvoiceOpen(true)}
            >
              Create Invoice
            </Button>
          )}
        </div>
      </div>

      {/* Active Financial Year Context Banner */}
      {activeFinancialYear && !activeFinancialYear.isCurrent && (
        <InlineAlert
          tone="warning"
          action={
            <div className="flex flex-wrap items-center gap-1.5">
              {financialYears.find(fy => fy.isCurrent) && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const current = financialYears.find(fy => fy.isCurrent);
                    if (current) setActiveFinancialYearId(current.id);
                  }}
                >
                  Return to Current Year
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openSettingsDestination('financial_years')}
              >
                Manage Years
              </Button>
            </div>
          }
        >
          <span className="inline-flex items-center gap-1.5">
            <History className="h-3.5 w-3.5 shrink-0" />
            <span>
              <strong>Historical Year View:</strong> Showing performance for{' '}
              <strong>{activeFinancialYear.label}</strong> ({activeFinancialYear.startDate} to{' '}
              {activeFinancialYear.endDate}).
            </span>
          </span>
        </InlineAlert>
      )}

      {activeFinancialYearId === 'all' && financialYears.length > 0 && (
        <div className="surface px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <Calendar className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
            Viewing cumulative multi-year metrics across all {financialYears.length} financial years.
          </span>
          {financialYears.find(fy => fy.isCurrent) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const current = financialYears.find(fy => fy.isCurrent);
                if (current) setActiveFinancialYearId(current.id);
              }}
            >
              Switch to {financialYears.find(fy => fy.isCurrent)?.code}
            </Button>
          )}
        </div>
      )}

      {/* Load errors surface above the KPIs so zeros are never mistaken for data. */}
      {overviewError && (
        <InlineAlert
          tone="error"
          action={
            <Button variant="secondary" size="sm" onClick={() => loadDashboard()} disabled={loading}>
              Retry
            </Button>
          }
        >
          {overviewError} — the figures below are shown as zero rather than a partial total.
        </InlineAlert>
      )}

      {alertsError && (
        <InlineAlert
          tone="warning"
          action={
            <Button variant="secondary" size="sm" onClick={() => loadDashboard()} disabled={loading}>
              Retry
            </Button>
          }
        >
          {alertsError}
        </InlineAlert>
      )}

      {(showExpenseAnomaly || showApAnomaly) && (
        <InlineAlert
          tone="warning"
          action={
            canReadReports ? (
              <Button variant="secondary" size="sm" onClick={() => setCurrentView('reports')}>
                Inspect P&amp;L
              </Button>
            ) : undefined
          }
        >
          <strong>Figures need review:</strong>
          {showExpenseAnomaly && (
            <>
              {' '}Operating expenses of {formatCurrency(totalExpenses, currency)}
              {opexMultiple !== null && opexMultiple > 0
                ? ` are ${Math.round(opexMultiple)}× revenue (${formatCurrency(totalIncome, currency)})`
                : ' with no revenue recorded'}
              {' '}— likely opening balances or miscoded journals. Check the largest expense accounts in the P&amp;L before relying on the net margin.
            </>
          )}
          {showApAnomaly && (
            <>
              {' '}Open payables of {formatCurrency(totalAp, currency)} are {apMultiple !== null ? `${Math.round(apMultiple)}×` : 'many times'} revenue.
            </>
          )}
        </InlineAlert>
      )}

      {/* Mobile phones (<600px) use the compact hero design; tablets and
          desktops render the 2x2 KPI grid + trend chart hero below. */}
      {isPhone ? (
        mobileDashboard
      ) : (
      <>
      {/* PrimeERP Signature Hero Row: 2x2 KPI Grid + Trend Chart */}
      <div className="dashboard-grid dashboard-grid-hero">
        <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 min-[600px]:gap-4">
          <StatCard
            variant="glass"
            animationIndex={0}
            label="Total Revenue"
            ariaValueLabel={formatCurrency(totalIncome, currency)}
            tone="emerald"
            icon={<TrendingUp className="w-4 h-4" />}
            loading={loading && !overview}
            value={
              <span title={formatCurrency(totalIncome, currency)}>
                <AnimatedCounter
                  value={totalIncome}
                  formatter={v => formatCompactMoney(v, currency)}
                />
              </span>
            }
            onClick={canReadReports ? () => setCurrentView('reports') : undefined}
            hint={
              activeFinancialYear
                ? `Posted revenue · ${activeFinancialYear.code}`
                : activeFinancialYearId === 'all'
                  ? 'Posted revenue · All Years'
                  : 'Posted revenue · YTD'
            }
            footer={
              <div className="kpi-meta-row">
                <span>Gross Profit{totalIncome > 0 ? ` (${((grossProfit / totalIncome) * 100).toFixed(1)}% margin)` : ''}</span>
                <span
                  title={formatCurrency(grossProfit, currency)}
                  className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100"
                >
                  <AnimatedCounter
                    value={grossProfit}
                    delayMs={90}
                    formatter={v => formatCompactMoney(v, currency)}
                  />
                </span>
              </div>
            }
          />

          <StatCard
            variant="glass"
            animationIndex={1}
            label="Unpaid Invoices"
            ariaValueLabel={formatCurrency(unpaidInvoicesTotal, currency)}
            tone="rose"
            icon={<FileText className="w-4 h-4" />}
            loading={loading && !overview}
            value={
              <span title={formatCurrency(unpaidInvoicesTotal, currency)}>
                <AnimatedCounter
                  value={unpaidInvoicesTotal}
                  delayMs={70}
                  formatter={v => formatCompactMoney(v, currency)}
                />
              </span>
            }
            onClick={canReadInvoices ? () => setCurrentView('invoices') : undefined}
            hint={unpaidInvoicesHint}
            footer={
              <div className="kpi-meta-row">
                {latestUnpaidInvoice ? (
                  <>
                    <span
                      className="min-w-0 truncate"
                      title={`Last unpaid: ${latestUnpaidInvoice.invoiceNumber} — ${latestUnpaidInvoice.customerName} (due ${latestUnpaidInvoice.dueDate})`}
                    >
                      {latestUnpaidInvoice.customerName}
                    </span>
                    <span
                      title={formatCurrency(latestUnpaidInvoice.balanceDue, currency)}
                      className="shrink-0 font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100"
                    >
                      <AnimatedCounter
                        value={latestUnpaidInvoice.balanceDue}
                        delayMs={150}
                        formatter={v => formatCompactMoney(v, currency)}
                      />
                    </span>
                  </>
                ) : (
                  <>
                    <span>{overdueInvoicesTotal !== null ? 'Overdue Balance' : 'Open Receivables (A/R)'}</span>
                    <span
                      title={formatCurrency(overdueInvoicesTotal ?? totalAr, currency)}
                      className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100"
                    >
                      <AnimatedCounter
                        value={overdueInvoicesTotal ?? totalAr}
                        delayMs={150}
                        formatter={v => formatCompactMoney(v, currency)}
                      />
                    </span>
                  </>
                )}
              </div>
            }
          />

          <StatCard
            variant="glass"
            animationIndex={2}
            label="Net Operating Income"
            ariaValueLabel={formatCurrency(netIncome, currency)}
            tone="amber"
            icon={<Scale className="w-4 h-4" />}
            loading={loading && !overview}
            value={
              <span title={formatCurrency(netIncome, currency)}>
                <AnimatedCounter
                  value={netIncome}
                  delayMs={140}
                  formatter={v => formatCompactMoney(v, currency)}
                />
              </span>
            }
            onClick={canReadReports ? () => setCurrentView('reports') : undefined}
            trend={
              marginMeaningful
                ? {
                    direction: netIncome > 0 ? 'up' : netIncome < 0 ? 'down' : 'neutral',
                    value: `${netMargin.toFixed(1)}% margin`,
                  }
                : undefined
            }
            hint={marginMeaningful ? 'After COGS & OpEx' : 'After COGS & OpEx · margin n/m'}
            footer={
              <div className="kpi-meta-row">
                <span>Total Outflows</span>
                <span
                  title={formatCurrency(totalCogs + totalExpenses, currency)}
                  className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100"
                >
                  <AnimatedCounter
                    value={totalCogs + totalExpenses}
                    delayMs={210}
                    formatter={v => formatCompactMoney(v, currency)}
                  />
                </span>
              </div>
            }
          />

          <StatCard
            variant="glass"
            animationIndex={3}
            label="Liquid Business Funds"
            ariaValueLabel={formatCurrency(totalCash, currency)}
            tone="neutral"
            icon={<Landmark className="w-4 h-4" />}
            loading={loading && !overview}
            value={
              <span title={formatCurrency(totalCash, currency)}>
                <AnimatedCounter
                  value={totalCash}
                  delayMs={210}
                  formatter={v => formatCompactMoney(v, currency)}
                />
              </span>
            }
            onClick={() => setCurrentView('banking')}
            hint={(() => {
              const rows: any[] = overview?.cashAccounts || [];
              const sumCat = (cat: string) =>
                rows
                  .filter(a => {
                    const k = String(a.accountCategory || a.bankKind || a.detailType || '').toLowerCase();
                    if (cat === 'cash') return k === 'cash';
                    if (cat === 'mobile_money') return k === 'mobile_money';
                    return k === 'bank' || k === 'clearing' || (!k && a.type === 'Bank');
                  })
                  .reduce((s, a) => s + Number(a.balance || 0), 0);
              const cashVal = Number(kpis.totalCash ?? sumCat('cash'));
              const bankVal = Number(kpis.totalBank ?? sumCat('bank'));
              const momoVal = Number(kpis.totalMobileMoney ?? sumCat('mobile_money'));
              return `Cash ${formatCompactMoney(cashVal, currency)} · Bank ${formatCompactMoney(bankVal, currency)} · MoMo ${formatCompactMoney(momoVal, currency)}`;
            })()}
            footer={
              <div className="kpi-meta-row">
                <span>Less: Card / Short-Term Debt</span>
                <span
                  title={formatCurrency(creditCardDebt, currency)}
                  className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100"
                >
                  <AnimatedCounter
                    value={creditCardDebt}
                    delayMs={270}
                    formatter={v => formatCompactMoney(v, currency)}
                  />
                </span>
              </div>
            }
          />
        </div>

        {!isPhone && (
          <SalesOverviewChart
            title={
              activeFinancialYear
                ? `Revenue & Cost Trend (${activeFinancialYear.code})`
                : 'Revenue & Cost Trend'
            }
            subtitle="GL revenue vs COGS + operating expenses"
            reportLabel="Open P&L Report →"
            currency={currency}
            startDate={fyStartDate}
            endDate={fyEndDate}
            fixedTrends={overview ? glTrends : overviewError ? [] : undefined}
            fixedLoading={!overview && !overviewError}
            onOpenReport={() => setCurrentView('reports')}
            className="h-full"
          />
        )}
      </div>
      </>
      )}

      {/* Printing pipeline strip (backend overview.pipeline) — tablet & desktop */}
      {pipeline && !isPhone && (
        <section className="surface dashboard-panel" aria-label="Printing contract pipeline">
          <div className="dashboard-panel-header">
            <div className="flex items-center gap-2">
              <Printer className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
              <h2 className="section-title">Printing Pipeline</h2>
            </div>
            <span className="dashboard-panel-meta font-mono">
              {activeFinancialYear ? activeFinancialYear.code : 'Current period'}
            </span>
          </div>
          <div className="dashboard-panel-body">
            <div className="grid grid-cols-2 gap-3 min-[900px]:flex min-[900px]:items-stretch min-[900px]:gap-2">
              {pipelineStages.map((stage, stageIndex) => (
                <React.Fragment key={stage.label}>
                  {stageIndex > 0 && (
                    <ChevronRight
                      className="hidden h-5 w-5 shrink-0 self-center text-slate-300 dark:text-slate-600 min-[900px]:block"
                      aria-hidden="true"
                    />
                  )}
                  <button
                    type="button"
                    onClick={stage.onSelect}
                    className="block min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                    aria-label={`${stage.label}: ${stage.count}. ${stage.description}`}
                  >
                  <MetricTile
                    label={stage.label}
                    value={
                      <AnimatedCounter
                        value={stage.count}
                        delayMs={stageIndex * 70}
                        formatter={v => Math.round(v).toString()}
                      />
                    }
                    hint={stage.description}
                    icon={<stage.icon className="h-4 w-4" />}
                    tone={stage.tone}
                    compact
                    progressPct={pipelineMaxCount > 0 ? (stage.count / pipelineMaxCount) * 100 : 0}
                  />
                  </button>
                </React.Fragment>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Invoices, Sales Orders & Quotations + Top Products Row */}
      <div className={isPhone ? 'dashboard-grid' : 'dashboard-grid dashboard-grid-alerts'}>
        <section className="surface dashboard-panel" aria-label="Invoices, Sales Orders, and Quotations">
          <div className="dashboard-panel-header flex-wrap gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="h-4 w-4 text-brand-600 dark:text-brand-400 shrink-0" aria-hidden="true" />
              <h2 className="section-title truncate">Invoices, Sales Orders &amp; Quotations</h2>
            </div>
            <button
              type="button"
              onClick={() => setCurrentView(docTab)}
              className="btn btn-ghost btn-sm text-brand-600 dark:text-brand-400 whitespace-nowrap"
            >
              {docTab === 'invoices'
                ? 'View invoices →'
                : docTab === 'sales-orders'
                  ? 'View sales orders →'
                  : 'View quotations →'}
            </button>
          </div>
          <div className="px-4 pt-2.5 min-[600px]:px-5 flex items-center gap-1 border-b border-slate-100 dark:border-slate-800 overflow-x-auto">
            {(
              [
                { id: 'invoices' as const, label: 'Invoices', count: recentDocuments.invoices.length },
                { id: 'sales-orders' as const, label: 'Sales Orders', count: recentDocuments.salesOrders.length },
                { id: 'quotes' as const, label: 'Quotations', count: recentDocuments.quotes.length },
              ] as const
            ).map(tab => {
              const active = docTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDocTab(tab.id)}
                  className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                    active
                      ? 'border-brand-600 text-brand-700 dark:border-brand-400 dark:text-brand-300'
                      : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                  aria-pressed={active}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-[11px] opacity-75 tabular-nums">{tab.count}</span>
                </button>
              );
            })}
          </div>
          <div className="dashboard-panel-body divide-y divide-slate-100 dark:divide-slate-800">
            {(() => {
              const activeRows =
                docTab === 'invoices'
                  ? recentDocuments.invoices
                  : docTab === 'sales-orders'
                    ? recentDocuments.salesOrders
                    : recentDocuments.quotes;
              if (activeRows.length === 0) {
                return (
                  <EmptyState
                    title={
                      docTab === 'invoices'
                        ? 'No invoices yet'
                        : docTab === 'sales-orders'
                          ? 'No sales orders yet'
                          : 'No quotations yet'
                    }
                    description={
                      docTab === 'invoices'
                        ? 'Create an invoice to track receivables here.'
                        : docTab === 'sales-orders'
                          ? 'Convert an accepted quotation to a sales order to track fulfilment here.'
                          : 'Create a quotation to start tracking customer proposals.'
                    }
                    icon={<FileText className="w-5 h-5" strokeWidth={1.75} />}
                  />
                );
              }
              return activeRows.slice(0, 6).map(row => (
                <button
                  key={`${docTab}-${row.id}`}
                  type="button"
                  onClick={() => setCurrentView(docTab)}
                  className="w-full py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 dark:hover:bg-white/[0.03] rounded-md px-1 -mx-1 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs font-bold text-slate-900 dark:text-white shrink-0">
                        {row.number}
                      </span>
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate">
                        {row.customerName}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-2xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums">{row.date}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${getDocStatusTone(row.status)}`}>
                        {formatDocStatus(row.status)}
                      </span>
                    </div>
                  </div>
                  <div className="text-right shrink-0 flex items-center gap-2">
                    <span className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(Number(row.total || 0), currency)}
                    </span>
                    <ChevronRight className="h-4 w-4 text-slate-300 dark:text-slate-600" aria-hidden="true" />
                  </div>
                </button>
              ));
            })()}
          </div>
        </section>

        {!isPhone && (
          <section className="surface dashboard-panel" aria-label="Top products ranked by quantity">
            <div className="dashboard-panel-header">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                <h2 className="section-title">Top Products</h2>
              </div>
              <span className="dashboard-panel-meta font-mono">
                By qty · {activeFinancialYear ? activeFinancialYear.code : activeFinancialYearId === 'all' ? 'ALL FY' : 'YTD'}
              </span>
            </div>

            <div className="dashboard-panel-body flex flex-1 flex-col justify-center">
              {topProducts.length === 0 ? (
                <EmptyState
                  title="No product sales or orders yet"
                  description="Invoiced and ordered item quantities for this period will rank here."
                  icon={<Package className="w-5 h-5" strokeWidth={1.75} />}
                />
              ) : (
                <div className="space-y-3">
                  {topProducts.slice(0, 6).map((item, idx) => {
                    const pct = topProductMaxQty > 0 ? Math.min(100, (Number(item.quantity || 0) / topProductMaxQty) * 100) : 0;
                    return (
                      <div key={item.key || `${item.name}-${idx}`} className="space-y-1">
                        <div className="flex items-center justify-between gap-3 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[11px] font-bold text-slate-500 dark:text-slate-400 w-5 shrink-0 tabular-nums">
                              #{idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-800 dark:text-slate-100 truncate" title={item.name}>
                                {item.name}
                              </div>
                              {item.sku && (
                                <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                  {item.sku}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-mono font-bold tabular-nums text-brand-700 dark:text-brand-300">
                              {formatQty(Number(item.quantity || 0))} qty
                            </div>
                            <div className="font-mono text-[10px] tabular-nums text-slate-500 dark:text-slate-400">
                              {formatCurrency(Number(item.amount || 0), currency)}
                            </div>
                          </div>
                        </div>
                        <div className="kpi-progress-track" aria-hidden="true">
                          <AnimatedHorizontalBar
                            className="kpi-progress-fill bg-brand-600 dark:bg-brand-400"
                            index={idx}
                            percent={pct}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      {/* Two-Column Operational Ledger Split */}
      <div className="grid grid-cols-1 min-[900px]:grid-cols-2 gap-4">
        {!isPhone && (
        <section className="surface dashboard-panel">
          <div className="dashboard-panel-header">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
              <h2 className="section-title">Receivables (A/R) vs Payables (A/P)</h2>
            </div>
            <button
              type="button"
              onClick={() => setCurrentView('reports')}
              className="btn btn-ghost btn-sm text-brand-600 dark:text-brand-400 whitespace-nowrap"
            >
              Full Aging Report →
            </button>
          </div>
          <div className="dashboard-panel-body space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="breakdown-tile">
                <span className="breakdown-tile-label">
                  <span className="breakdown-dot bg-brand-600 dark:bg-brand-400" aria-hidden="true" />
                  Open Receivables (A/R)
                </span>
                <span className="breakdown-tile-value text-brand-700 dark:text-brand-300">
                  <AnimatedCounter value={totalAr} formatter={v => formatCurrency(v, currency)} />
                </span>
                <div className="mt-1 kpi-progress-track" aria-hidden="true">
                  <AnimatedHorizontalBar
                    className="kpi-progress-fill bg-brand-600 dark:bg-brand-400"
                    percent={Math.min(100, (totalAr / (totalAr + totalAp || 1)) * 100)}
                  />
                </div>
              </div>

              <div className="breakdown-tile">
                <span className="breakdown-tile-label">
                  <span className="breakdown-dot bg-amber-500 dark:bg-amber-400" aria-hidden="true" />
                  Open Payables (A/P)
                </span>
                <span className="breakdown-tile-value text-amber-700 dark:text-amber-300">
                  <AnimatedCounter value={totalAp} delayMs={80} formatter={v => formatCurrency(v, currency)} />
                </span>
                <div className="mt-1 kpi-progress-track" aria-hidden="true">
                  <AnimatedHorizontalBar
                    className="kpi-progress-fill bg-amber-500 dark:bg-amber-400"
                    index={1}
                    percent={Math.min(100, (totalAp / (totalAr + totalAp || 1)) * 100)}
                  />
                </div>
              </div>
            </div>

            <div className="breakdown-tile flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span>Net AR − AP Working Capital Delta</span>
              </div>
              <span className="font-mono text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                <AnimatedCounter
                  value={totalAr - totalAp}
                  delayMs={140}
                  formatter={v => formatCurrency(v, currency, { showSign: true })}
                />
              </span>
            </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-400 mb-2">Top Debtors (AR)</div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {topDebtors.length === 0 ? (
                  <div className="text-slate-600 dark:text-slate-400 py-2">No open receivables</div>
                ) : (
                  topDebtors.map(c => (
                    <div key={c.customerId} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-slate-800 dark:text-slate-200">{c.name}</span>
                      <span className="font-mono font-bold text-brand-700 dark:text-brand-400 tabular-nums shrink-0">
                        {formatCurrency(c.balance, currency)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-400 mb-2">Top Creditors (AP)</div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {topCreditors.length === 0 ? (
                  <div className="text-slate-600 dark:text-slate-400 py-2">No open payables</div>
                ) : (
                  topCreditors.map(v => (
                    <div key={v.vendorId} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-slate-800 dark:text-slate-200">{v.name}</span>
                      <span className="font-mono font-bold text-rose-700 dark:text-rose-400 tabular-nums shrink-0">
                        {formatCurrency(v.balance, currency)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
          </div>
        </section>
        )}

        {/* Right Column: Recent Bank Register Feed */}
        <section className="surface dashboard-panel flex flex-col justify-between">
          <div>
            <div className="dashboard-panel-header">
              <h2 className="section-title flex items-center gap-2">
                <Landmark className="w-4 h-4 text-brand-600 dark:text-brand-400" />
                <span>Recent Check Register &amp; Bank Feed</span>
              </h2>
              <button
                type="button"
                onClick={() => setCurrentView('banking')}
                className="btn btn-ghost btn-sm text-brand-600 dark:text-brand-400 whitespace-nowrap"
              >
                Open Register →
              </button>
            </div>

            <div className="dashboard-panel-body divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {recentBankTxns.length === 0 ? (
                <EmptyState
                  title="No posted bank transactions yet"
                  description="Record checks, deposits, or payments in Banking to see activity here."
                  icon={<Landmark className="w-5 h-5" strokeWidth={1.75} />}
                />
              ) : (
                recentBankTxns.map(tx => (
                  <div key={tx.id} className="py-2.5 first:pt-0 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
                          tx.amount > 0
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                            : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                        }`}
                        aria-hidden="true"
                      >
                        {tx.amount > 0 ? <ArrowDownRight className="w-4 h-4" strokeWidth={1.75} /> : <ArrowUpRight className="w-4 h-4" strokeWidth={1.75} />}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">{tx.payee}</div>
                        <div className="text-2xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                          <span className="font-mono tabular-nums">{tx.date}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono truncate">{tx.refNumber || tx.type}</span>
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`font-mono font-bold tabular-nums ${
                          tx.amount > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {formatCurrency(tx.amount, currency, { showSign: true })}
                      </div>
                      <div className="text-2xs text-slate-600 dark:text-slate-400 font-mono">
                        {tx.cleared ? 'Cleared ✓' : 'Uncleared'}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="px-4 py-3.5 min-[600px]:px-5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/60 dark:bg-white/[0.02]">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200">Financial Accounts Summary (Cash, Bank &amp; Mobile Money)</div>
              <div className="text-2xs text-slate-600 dark:text-slate-400 truncate font-mono tabular-nums">
                {(() => {
                  const rows: any[] = overview?.cashAccounts || [];
                  const cashCnt = rows.filter(a => (a.accountCategory || a.bankKind || a.detailType) === 'cash').length;
                  const momoCnt = rows.filter(a => (a.accountCategory || a.bankKind || a.detailType) === 'mobile_money').length;
                  const bankCnt = rows.filter(a => {
                    const k = a.accountCategory || a.bankKind || a.detailType;
                    return (k === 'bank' || k === 'clearing' || (!k && a.type === 'Bank'));
                  }).length;
                  return `${cashCnt} Cash · ${bankCnt} Bank · ${momoCnt} Mobile Money account(s)`;
                })()}
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('reconciliation')}
            >
              Reconcile Accounts
            </Button>
          </div>
        </section>
      </div>
    </PageShell>
  );
};


