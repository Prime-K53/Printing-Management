import React, { useCallback, useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { ApiBankTransaction, commercialApi } from '../../services/commercialApi';
import { financeControlsApi } from '../../services/financeControlsApi';
import type { DashboardAlerts } from '../../services/financeControlsApi';
import { ExpenseBreakdownDonut } from '../charts/FinancialCharts';
import { SalesOverviewChart } from '../charts/SalesOverviewChart';
import { Button, EmptyState, InlineAlert, PageHeader, PageShell, StatCard } from '../common/ui';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  TrendingUp,
  DollarSign,
  FileText,
  Receipt,
  ArrowUpRight,
  ArrowDownRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Landmark,
  BarChart3,
  PieChart,
  AlertTriangle,
  RefreshCw,
  History,
  Calendar,
} from 'lucide-react';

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
  const { activeCompany, hasPermission } = useAuth();
  const currency = getCurrencySymbol(companyProfile.currency);
  const canReadReports = hasPermission('reports:read');

  const [overview, setOverview] = useState<any | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [recentBankTxns, setRecentBankTxns] = useState<ApiBankTransaction[]>([]);
  const [alerts, setAlerts] = useState<DashboardAlerts | null>(null);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { isPhone } = useResponsiveHeader();
  const [showMobileAnalytics, setShowMobileAnalytics] = useState(false);

  const fyStartDate =
    activeFinancialYearId === 'all'
      ? '2000-01-01'
      : activeFinancialYear?.startDate;
  const fyEndDate =
    activeFinancialYearId === 'all'
      ? '2099-12-31'
      : activeFinancialYear?.endDate;

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setAlertsError(null);
    try {
      const ovPromise =
        fyStartDate && fyEndDate
          ? commercialApi.getAnalyticsOverview({ startDate: fyStartDate, endDate: fyEndDate })
          : commercialApi.getAnalyticsOverview();
      const [ov, txns, alertFeed] = await Promise.all([
        ovPromise.catch(err => { setOverviewError(err?.message || 'Dashboard data unavailable'); return null; }),
        commercialApi.listBankTransactions({ status: 'posted' }).catch(() => []),
        canReadReports
          ? financeControlsApi.dashboardAlerts().catch(err => {
              setAlertsError(err?.message || 'Operational alerts unavailable');
              return null;
            })
          : Promise.resolve(null),
      ]);
      if (ov) { setOverview(ov); setOverviewError(null); }
      const filteredTxns = activeFinancialYear
        ? txns.filter(
            (t: ApiBankTransaction) =>
              t.date >= activeFinancialYear.startDate && t.date <= activeFinancialYear.endDate
          )
        : txns;
      setRecentBankTxns(filteredTxns.slice(0, 6));
      setAlerts(alertFeed);
      setLastUpdated(new Date().toLocaleTimeString());
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, canReadReports, fyStartDate, fyEndDate, activeFinancialYear]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    const onUpdated = () => loadDashboard();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [loadDashboard]);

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

  const expenseSlices = [
    {
      label: 'Cost of Goods Sold',
      amount: Math.max(0, totalCogs),
      color: '#146b60',
      strokeClass: 'stroke-brand-600',
      dotClass: 'bg-brand-600',
    },
    {
      label: 'Operating Expenses',
      amount: Math.max(0, totalExpenses),
      color: '#d99a3f',
      strokeClass: 'stroke-amber-500',
      dotClass: 'bg-amber-500',
    },
    {
      label: 'Credit Card & Short-Term Debt',
      amount: Math.max(0, Number(kpis.creditCardDebt || 0)),
      color: '#b5493f',
      strokeClass: 'stroke-rose-600',
      dotClass: 'bg-rose-600',
    },
  ].filter(s => s.amount > 0);

  const topDebtors: Array<{ customerId: number; name: string; balance: number }> = overview?.topDebtors || [];
  const topCreditors: Array<{ vendorId: number; name: string; balance: number }> = overview?.topCreditors || [];

  return (
    <PageShell>
      {/* View Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
            <h1 className="section-title">
              {`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, Chanda`}
            </h1>
          </div>
          <p className="text-2xs font-medium text-slate-500 dark:text-slate-400">
            {new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })} ·{' '}
            {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
          </p>
          <p className="text-body text-slate-600 dark:text-slate-400">
            Live operational exceptions, cash position and printing contract pipeline.
          </p>
        </div>
        <div className="flex w-full min-[600px]:w-auto flex-wrap items-center gap-2">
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
          <Button variant="secondary" size="sm" className="flex-1 min-[600px]:flex-initial" onClick={() => setIsEnterBillOpen(true)}>
            + Enter Bill
          </Button>
          <Button variant="secondary" size="sm" className="flex-1 min-[600px]:flex-initial" onClick={() => setIsNewInvoiceOpen(true)}>
            + Create Invoice
          </Button>
          <Button variant="primary" size="sm" className="w-full min-[600px]:w-auto rounded-full px-4" onClick={() => setCurrentView('reports')}>
            View Detailed Reports
          </Button>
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

      {/* PrimeERP Signature Hero Row: Single-column KPIs on mobile, 2x2 Grid + Trend Chart */}
      <div className="dashboard-grid dashboard-grid-hero">
        <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 min-[600px]:gap-4">
          <StatCard
            variant="glass"
            label={
              activeFinancialYear
                ? `Total Revenue (${activeFinancialYear.code})`
                : activeFinancialYearId === 'all'
                  ? 'Total Revenue (All Years)'
                  : 'Total Revenue (YTD)'
            }
            tone="emerald"
            icon={<TrendingUp className="w-4 h-4" />}
            loading={loading && !overview}
            value={formatCurrency(totalIncome, currency)}
            progressPct={totalIncome > 0 ? Math.max(0, Math.min(100, (grossProfit / totalIncome) * 100)) : 0}
            trend={{
              direction: grossProfit > 0 ? 'up' : 'neutral',
              value: `${totalIncome > 0 ? ((grossProfit / totalIncome) * 100).toFixed(1) : '0.0'}% GM`,
            }}
            hint="Posted revenue"
            footer={
              <div className="kpi-meta-row">
                <span>Gross Profit</span>
                <span className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100">
                  {formatCurrency(grossProfit, currency)}
                </span>
              </div>
            }
          />

          <StatCard
            variant="glass"
            label="Cost of Goods Sold"
            tone="amber"
            icon={<Receipt className="w-4 h-4" />}
            loading={loading && !overview}
            value={formatCurrency(totalCogs, currency)}
            progressPct={totalIncome > 0 ? Math.max(0, Math.min(100, (totalCogs / totalIncome) * 100)) : 0}
            hint="BOM & material cost"
            footer={
              <div className="kpi-meta-row">
                <span>Operating Expenses</span>
                <span className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100">
                  {formatCurrency(totalExpenses, currency)}
                </span>
              </div>
            }
          />

          <StatCard
            variant="glass"
            label="Net Operating Income"
            tone={netIncome >= 0 ? 'blue' : 'rose'}
            icon={<DollarSign className="w-4 h-4" />}
            loading={loading && !overview}
            value={formatCurrency(netIncome, currency)}
            progressPct={netIncome > 0 ? Math.max(0, Math.min(100, netMargin)) : 0}
            trend={{
              direction: netIncome > 0 ? 'up' : netIncome < 0 ? 'down' : 'neutral',
              value: `${netMargin.toFixed(1)}% Net`,
            }}
            hint="After COGS & OpEx"
            footer={
              <div className="kpi-meta-row">
                <span>Total Outflows</span>
                <span className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100">
                  {formatCurrency(totalCogs + totalExpenses, currency)}
                </span>
              </div>
            }
          />

          <StatCard
            variant="glass"
            label="Liquid Bank Cash"
            tone="neutral"
            icon={<Landmark className="w-4 h-4" />}
            loading={loading && !overview}
            value={formatCurrency(totalCash, currency)}
            hint={`${(overview?.cashAccounts || []).length} active cash GLs`}
            footer={
              <div className="kpi-meta-row">
                <span>Net Liquid Cash</span>
                <span className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100">
                  {formatCurrency(kpis.netLiquidCash, currency)}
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
            reportLabel="Open P&L Report →"
            currency={currency}
            startDate={fyStartDate}
            endDate={fyEndDate}
            onOpenReport={() => setCurrentView('reports')}
            className="h-full"
          />
        )}
      </div>

      {/* Operational alert feed from /api/dashboard/alerts */}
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

      {/* Alerts + Cost & Expense Mix Row */}
      <div className="dashboard-grid dashboard-grid-alerts">
        {alerts && alerts.alerts.length > 0 ? (
          <section className="surface dashboard-panel" aria-label="Operational risk alerts">
            <div className="dashboard-panel-header">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />
                <h2 className="section-title">Operational Alerts</h2>
                <span className="dashboard-panel-meta font-mono tabular-nums">{alerts.alerts.length} active</span>
              </div>
              <button
                type="button"
                onClick={() => setCurrentView('finance-controls')}
                className="btn btn-ghost btn-sm text-brand-600 dark:text-brand-400"
              >
                Open alert center →
              </button>
            </div>
            <div className="dashboard-panel-body alerts-list">
              {alerts.alerts.slice(0, 6).map(a => {
                const key = String(a.key || '').toLowerCase();
                const target = key.includes('pay')
                  ? 'bills'
                  : key.includes('receiv') || key.includes('invoice')
                  ? 'invoices'
                  : key.includes('stock') || key.includes('inventory')
                  ? 'inventory'
                  : key.includes('bank') || key.includes('recon')
                  ? 'reconciliation'
                  : 'reports';
                const critical = a.severity === 'critical';
                const warning = a.severity === 'warning';
                const dotClass = critical
                  ? 'bg-rose-500 dark:bg-rose-400'
                  : warning
                  ? 'bg-amber-500 dark:bg-amber-400'
                  : 'bg-brand-500 dark:bg-brand-400';
                const hasAmount = a.amount !== undefined && Number(a.amount) > 0;
                return (
                  <button
                    key={a.key}
                    type="button"
                    onClick={() => setCurrentView(target)}
                    className="alert-row"
                    title={a.detail ?? a.title}
                  >
                    <span className="alert-row-dot" aria-hidden="true">
                      <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                    </span>
                    <span className="alert-row-copy">
                      <span className="alert-row-title">{a.title}</span>
                      {a.detail && <span className="alert-row-detail">{a.detail}</span>}
                    </span>
                    <span className="alert-row-amount tabular-nums">
                      {hasAmount ? (
                        <span className="alert-row-value">{formatCurrency(Number(a.amount), currency)}</span>
                      ) : typeof a.count === 'number' ? (
                        <span className="alert-row-count">{a.count} item{a.count === 1 ? '' : 's'}</span>
                      ) : null}
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-300 dark:text-slate-600" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </section>
        ) : (
          <section className="surface dashboard-panel" aria-label="Operational risk alerts">
            <div className="dashboard-panel-header">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <h2 className="section-title">Operational Controls</h2>
              </div>
              <span className="dashboard-panel-meta">All clear</span>
            </div>
            <div className="dashboard-panel-body flex flex-1 items-center text-xs text-slate-600 dark:text-slate-300">
              No operational alerts. Receivables, payables, stock and period controls are clear.
            </div>
          </section>
        )}

        {!isPhone && (
          <section className="surface dashboard-panel">
            <div className="dashboard-panel-header">
              <div className="flex items-center gap-2">
                <PieChart className="w-4 h-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                <h2 className="section-title">Cost &amp; Operating Expense Mix</h2>
              </div>
              <span className="dashboard-panel-meta font-mono">
                {activeFinancialYear ? activeFinancialYear.code : activeFinancialYearId === 'all' ? 'ALL FY' : 'YTD GL'}
              </span>
            </div>

            <div className="dashboard-panel-body flex flex-1 items-center">
              <div className="w-full">
                <ExpenseBreakdownDonut slices={expenseSlices} currency={currency} />
              </div>
            </div>
          </section>
        )}
      </div>

      {/* Collapsible Secondary Analytics Drawer on Mobile (< 600px) */}
      {isPhone && (
        <section className="surface dashboard-panel" aria-label="Secondary analytics">
          <button
            type="button"
            onClick={() => setShowMobileAnalytics(v => !v)}
            aria-expanded={showMobileAnalytics}
            className="dashboard-panel-header w-full text-left"
          >
            <div className="flex items-center gap-2">
              <PieChart className="w-4 h-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
              <div>
                <h2 className="section-title">Charts &amp; Expense Analytics</h2>
                <p className="text-2xs text-slate-500 dark:text-slate-400">
                  {showMobileAnalytics ? 'Hide revenue trend and cost breakdown' : 'Expand revenue trend and expense mix'}
                </p>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${showMobileAnalytics ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          {showMobileAnalytics && (
            <div className="dashboard-panel-body space-y-4">
              <SalesOverviewChart
                title={
                  activeFinancialYear
                    ? `Revenue & Cost Trend (${activeFinancialYear.code})`
                    : 'Revenue & Cost Trend'
                }
                reportLabel="Open P&L Report →"
                currency={currency}
                startDate={fyStartDate}
                endDate={fyEndDate}
                onOpenReport={() => setCurrentView('reports')}
              />
              <div className="surface p-3.5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h3 className="section-title">Cost &amp; Operating Expense Mix</h3>
                  <span className="dashboard-panel-meta font-mono">
                    {activeFinancialYear ? activeFinancialYear.code : activeFinancialYearId === 'all' ? 'ALL FY' : 'YTD GL'}
                  </span>
                </div>
                <ExpenseBreakdownDonut slices={expenseSlices} currency={currency} />
              </div>
            </div>
          )}
        </section>
      )}

      {/* Two-Column Operational Ledger Split */}
      <div className="grid grid-cols-1 min-[900px]:grid-cols-2 gap-4">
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
                  {formatCurrency(totalAr, currency)}
                </span>
                <div className="mt-1 kpi-progress-track" aria-hidden="true">
                  <div
                    className="kpi-progress-fill bg-brand-600 dark:bg-brand-400"
                    style={{ width: `${Math.min(100, (totalAr / (totalAr + totalAp || 1)) * 100)}%` }}
                  />
                </div>
              </div>

              <div className="breakdown-tile">
                <span className="breakdown-tile-label">
                  <span className="breakdown-dot bg-amber-500 dark:bg-amber-400" aria-hidden="true" />
                  Open Payables (A/P)
                </span>
                <span className="breakdown-tile-value text-amber-700 dark:text-amber-300">
                  {formatCurrency(totalAp, currency)}
                </span>
                <div className="mt-1 kpi-progress-track" aria-hidden="true">
                  <div
                    className="kpi-progress-fill bg-amber-500 dark:bg-amber-400"
                    style={{ width: `${Math.min(100, (totalAp / (totalAr + totalAp || 1)) * 100)}%` }}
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
                {formatCurrency(totalAr - totalAp, currency, { showSign: true })}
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
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200">Cash Accounts Summary</div>
              <div className="text-2xs text-slate-600 dark:text-slate-400 truncate">
                {(overview?.cashAccounts || []).length} active cash/card GL accounts tracked
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('reconciliation')}
            >
              Reconcile Bank
            </Button>
          </div>
        </section>
      </div>
    </PageShell>
  );
};


