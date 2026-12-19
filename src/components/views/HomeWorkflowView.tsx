import React, { useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { STOCKED_ITEM_TYPES } from '../../types/accounting';
import type { HeaderActionId } from '../../config/navigation';
import { formatCurrency } from '../../utils/currency';
import { Button, MetricTile, PageShell, Panel } from '../common/ui';
import { AnimatedCounter } from '../animation';
import { WelcomeBand } from '../dashboard/WelcomeBand';
import { AlertsPanel } from '../dashboard/AlertsPanel';
import { QuickActionsPanel } from '../dashboard/QuickActionsPanel';
import { WorkflowStepper, type WorkflowStage } from '../dashboard/WorkflowStepper';
import { SalesOverviewChart } from '../charts/SalesOverviewChart';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  ArrowUpRight,
  Banknote,
  BarChart3,
  BookOpen,
  Building2,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CreditCard,
  DollarSign,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  GitMerge,
  Landmark,
  Package,
  PenLine,
  Printer,
  Receipt,
  Scale,
  Users,
} from 'lucide-react';

/* ---------------------------------------------------------------------------
   Flow primitives — shared node/connector/tile building blocks so every
   stage of the navigator reads the same way (visual only, no logic).
   --------------------------------------------------------------------------- */

type FlowTone = 'brand' | 'cyan' | 'indigo' | 'emerald' | 'amber' | 'rose' | 'slate';

const TONE_ICON: Record<FlowTone, string> = {
  brand: 'bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300',
  cyan: 'bg-cyan-50 text-cyan-600 dark:bg-cyan-500/15 dark:text-cyan-300',
  indigo: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300',
  emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300',
  amber: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
  rose: 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
  slate: 'bg-slate-100 text-slate-600 dark:bg-white/[0.08] dark:text-slate-300',
};

const TONE_BORDER: Record<FlowTone, string> = {
  brand: 'hover:border-brand-400 dark:hover:border-brand-500/60',
  cyan: 'hover:border-cyan-400 dark:hover:border-cyan-500/60',
  indigo: 'hover:border-indigo-400 dark:hover:border-indigo-500/60',
  emerald: 'hover:border-emerald-400 dark:hover:border-emerald-500/60',
  amber: 'hover:border-amber-400 dark:hover:border-amber-500/60',
  rose: 'hover:border-rose-400 dark:hover:border-rose-500/60',
  slate: 'hover:border-slate-400 dark:hover:border-white/25',
};

const TONE_FEATURED: Record<FlowTone, string> = {
  brand: 'border-brand-500/70 bg-brand-50/60 ring-1 ring-brand-500/25 dark:bg-brand-500/[0.08] dark:ring-brand-500/30',
  cyan: 'border-cyan-500/70 bg-cyan-50/60 ring-1 ring-cyan-500/25 dark:bg-cyan-500/[0.08] dark:ring-cyan-500/30',
  indigo: 'border-indigo-500/70 bg-indigo-50/60 ring-1 ring-indigo-500/25 dark:bg-indigo-500/[0.08] dark:ring-indigo-500/30',
  emerald: 'border-emerald-500/70 bg-emerald-50/60 ring-1 ring-emerald-500/25 dark:bg-emerald-500/[0.08] dark:ring-emerald-500/30',
  amber: 'border-amber-500/70 bg-amber-50/60 ring-1 ring-amber-500/25 dark:bg-amber-500/[0.08] dark:ring-amber-500/30',
  rose: 'border-rose-500/70 bg-rose-50/60 ring-1 ring-rose-500/25 dark:bg-rose-500/[0.08] dark:ring-rose-500/30',
  slate: 'border-slate-400 bg-slate-100/70 ring-1 ring-slate-400/25 dark:bg-white/[0.06] dark:ring-white/15',
};

const FlowNode: React.FC<{
  icon: React.ReactNode;
  label: string;
  meta: React.ReactNode;
  onClick: () => void;
  tone?: FlowTone;
  featured?: boolean;
  shortcut?: string;
  alert?: boolean;
}> = ({ icon, label, meta, onClick, tone = 'slate', featured = false, shortcut, alert = false }) => (
  <button
    type="button"
    onClick={onClick}
    className={`group flex min-h-[112px] min-w-[124px] flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border px-3 py-3.5 text-center transition-all duration-150 hover:-translate-y-0.5 hover:shadow-card-hover active:scale-[0.98] ${
      featured ? TONE_FEATURED[tone] : `border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900 ${TONE_BORDER[tone]}`
    }`}
  >
    <span
      className={`flex h-10 w-10 items-center justify-center rounded-lg transition-transform duration-150 group-hover:scale-110 ${TONE_ICON[tone]}`}
      aria-hidden="true"
    >
      {icon}
    </span>
    <span
      className={`leading-tight ${
        featured ? 'text-[13px] font-extrabold text-slate-900 dark:text-white' : 'text-[12.5px] font-bold text-slate-900 dark:text-white'
      }`}
    >
      {label}
    </span>
    <span
      className={`text-2xs font-mono ${
        alert ? 'font-semibold text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'
      }`}
    >
      {meta}
    </span>
    {shortcut && <kbd className="menu-kbd">{shortcut}</kbd>}
  </button>
);

const CONNECTOR: Record<'brand' | 'amber' | 'emerald' | 'slate', { stroke: string; fill: string }> = {
  brand: { stroke: 'stroke-brand-400 dark:stroke-brand-500', fill: 'fill-brand-500 dark:fill-brand-500' },
  amber: { stroke: 'stroke-amber-400 dark:stroke-amber-500', fill: 'fill-amber-500 dark:fill-amber-500' },
  emerald: { stroke: 'stroke-emerald-400 dark:stroke-emerald-500', fill: 'fill-emerald-500 dark:fill-emerald-500' },
  slate: { stroke: 'stroke-slate-300 dark:stroke-slate-600', fill: 'fill-slate-400 dark:fill-slate-500' },
};

const FlowConnector: React.FC<{ tone?: keyof typeof CONNECTOR }> = ({ tone = 'brand' }) => {
  const c = CONNECTOR[tone];
  return (
    <div className="flex shrink-0 items-center justify-center py-0.5 lg:w-10 lg:py-0" aria-hidden="true">
      <svg className="hidden lg:block" width="40" height="16" viewBox="0 0 40 16" fill="none">
        <path d="M1 8h27" strokeWidth="2" strokeLinecap="round" className={`${c.stroke} flow-connector-animated`} />
        <path d="M27 3.5 36 8l-9 4.5z" className={c.fill} />
      </svg>
      <svg className="lg:hidden" width="14" height="18" viewBox="0 0 14 18" fill="none">
        <path d="M7 1v11" strokeWidth="2" strokeLinecap="round" className={`${c.stroke} flow-connector-animated`} />
        <path d="M2.5 10.5 7 16l4.5-5.5z" className={c.fill} />
      </svg>
    </div>
  );
};

const FlowCanvas: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="bg-workbench-grid rounded-lg border border-slate-200/80 p-3 dark:border-white/[0.06] sm:p-4">
    <div className="flex flex-col gap-1.5 lg:flex-row lg:items-center lg:gap-0">{children}</div>
  </div>
);

const FlowTile: React.FC<{
  icon: React.ReactNode;
  title: string;
  meta: React.ReactNode;
  tone: FlowTone;
  onClick: () => void;
}> = ({ icon, title, meta, tone, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`group flex items-start gap-3 rounded-lg border border-slate-200 bg-white p-4 text-left transition-all duration-150 hover:-translate-y-0.5 hover:shadow-card-hover active:scale-[0.99] dark:border-white/10 dark:bg-slate-900 ${TONE_BORDER[tone]}`}
  >
    <span
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-transform duration-150 group-hover:scale-110 ${TONE_ICON[tone]}`}
      aria-hidden="true"
    >
      {icon}
    </span>
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-1 text-[13px] font-bold text-slate-900 dark:text-white">
        {title}
        <ArrowUpRight
          className="h-3.5 w-3.5 shrink-0 text-slate-400 opacity-0 transition-opacity group-hover:opacity-100 dark:text-slate-500"
          aria-hidden="true"
        />
      </span>
      <span className="mt-1 block text-2xs leading-relaxed text-slate-500 dark:text-slate-400">{meta}</span>
    </span>
  </button>
);

const QUICK_KEYS: Array<{ label: string; key: string }> = [
  { label: 'New invoice', key: 'Alt+N' },
  { label: 'Enter bill', key: 'Alt+B' },
  { label: 'Create quote', key: 'Alt+Q' },
  { label: 'Payroll', key: 'Alt+P' },
  { label: 'Reports', key: 'Alt+R' },
  { label: 'Command palette', key: 'Ctrl+K' },
];

/* ---------------------------------------------------------------------------
   Flow Navigator
   --------------------------------------------------------------------------- */

export const HomeWorkflowView: React.FC = () => {
  const {
    setCurrentView,
    setIsNewInvoiceOpen,
    setNewInvoiceMode,
    setIsReceivePaymentOpen,
    setIsEnterBillOpen,
    setIsPayBillsOpen,
    setIsWriteCheckOpen,
    setIsOcrScannerOpen,
    setIsPosModalOpen,
    setIsJournalEntryOpen,
    invoices,
    bills,
    accounts,
    employees,
    inventoryItems,
    quickPrintJobs,
    examPapers,
    printingContracts,
    companyProfile,
    financialData,
    refreshFinancialData,
  } = useAccounting();
  const { user } = useAuth();
  const currency = companyProfile.currency || 'K';
  const [showFlowMap, setShowFlowMap] = useState(false);
  const [showMobileChart, setShowMobileChart] = useState(false);
  const { isNarrow } = useResponsiveHeader();

  const todayKey = new Date().toISOString().slice(0, 10);
  const unpaidInvoices = invoices.filter(i => i.balanceDue > 0);
  const overdueInvoicesCount = unpaidInvoices.filter(i => i.dueDate && i.dueDate < todayKey).length;
  const totalAr = unpaidInvoices.reduce((sum, i) => sum + i.balanceDue, 0);

  const unpaidBills = bills.filter(b => b.balanceDue > 0);
  const overdueBillsCount = unpaidBills.filter(b => b.dueDate && b.dueDate < todayKey).length;
  const totalAp = unpaidBills.reduce((sum, b) => sum + b.balanceDue, 0);

  const lowStockCount = inventoryItems.filter(
    i => STOCKED_ITEM_TYPES.includes(i.type) && i.onHand <= i.reorderPoint
  ).length;
  const readyExamsCount = examPapers.filter(p => p.status === 'completed').length;
  const deliveredExamsCount = examPapers.filter(p => p.status === 'delivered').length;
  const postedInvoicesCount = invoices.filter(i => i.status === 'paid').length;
  const activeContractsCount = printingContracts.filter(c => c.status === 'active').length;

  const bankAccounts = accounts.filter(a => a.type === 'Bank');
  const operatingAccount = accounts.find(a => a.id === companyProfile.defaultBankAccountId);
  const cashOnHand = operatingAccount ? operatingAccount.balance : 0;
  const totalBankBalances = bankAccounts.reduce((sum, a) => sum + (Number(a.balance) || 0), 0);

  const build7DaySpark = <T,>(items: T[], getDate: (item: T) => string | undefined, getValue: (item: T) => number): number[] | undefined => {
    const now = new Date();
    const series: number[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const prefix = d.toISOString().slice(0, 10);
      const total = items.reduce((s, item) => {
        const raw = getDate(item);
        return raw && raw.startsWith(prefix) ? s + getValue(item) : s;
      }, 0);
      series.push(total);
    }
    return series.some(v => v > 0) ? series : undefined;
  };

  const arSpark = build7DaySpark(unpaidInvoices, i => i.date, i => Number(i.balanceDue) || 0);
  const apSpark = build7DaySpark(unpaidBills, b => b.date, b => Number(b.balanceDue) || 0);

  const financialStates = Object.values(financialData);
  const lastLoadedAt = financialStates.reduce<string | null>((acc, d) => {
    if (!d.loadedAt) return acc;
    return !acc || d.loadedAt > acc ? d.loadedAt : acc;
  }, null);
  const isSyncing = financialStates.some(d => d.status === 'loading');

  const runAction = (action: HeaderActionId) => {
    switch (action) {
      case 'activities.pos':
        setIsPosModalOpen(true);
        return;
      case 'activities.invoice':
        setIsNewInvoiceOpen(true);
        return;
      case 'activities.quote':
        setNewInvoiceMode('quote');
        setIsNewInvoiceOpen(true);
        return;
      case 'activities.receive-payment':
        setIsReceivePaymentOpen(true);
        return;
      case 'activities.enter-bill':
        setIsEnterBillOpen(true);
        return;
      case 'activities.write-check':
        setIsWriteCheckOpen(true);
        return;
      case 'activities.payroll':
        setCurrentView('payroll');
        return;
      case 'ai.ocr':
        setIsOcrScannerOpen(true);
        return;
      case 'banking.reconcile':
        setCurrentView('reconciliation');
        return;
      case 'edit.journal':
        setIsJournalEntryOpen(true);
        return;
      default:
        return;
    }
  };

  const workflowStages: WorkflowStage[] = [
    {
      id: 'quote',
      label: 'Quote',
      count: quickPrintJobs.length,
      state: quickPrintJobs.length > 0 ? 'active' : 'pending',
      view: 'quick-print',
      icon: Calculator,
    },
    {
      id: 'invoice',
      label: 'Invoice',
      count: unpaidInvoices.length,
      state: unpaidInvoices.length > 0 ? 'active' : 'pending',
      view: 'invoices',
      icon: FileText,
    },
    {
      id: 'production',
      label: 'Production Complete',
      count: readyExamsCount,
      state: readyExamsCount > 0 ? 'completed' : 'pending',
      view: 'examinations',
      icon: Printer,
    },
    {
      id: 'delivery',
      label: 'Delivery',
      count: deliveredExamsCount,
      state: deliveredExamsCount > 0 ? 'completed' : 'pending',
      view: 'examinations',
      icon: Package,
    },
    {
      id: 'posted',
      label: 'Invoice Posted',
      count: postedInvoicesCount,
      state: postedInvoicesCount > 0 ? 'completed' : 'pending',
      view: 'invoices',
      icon: FileCheck2,
    },
  ];

  return (
    <PageShell>
      <WelcomeBand
        name={user?.displayName}
        lastSyncedAt={lastLoadedAt}
        syncing={isSyncing}
        onSync={refreshFinancialData}
        onOpenReports={() => setCurrentView('dashboard')}
      />

      {/* PrimeERP frosted KPI grid */}
      <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[600px]:gap-4 min-[1200px]:grid-cols-4">
        <button type="button" onClick={() => setCurrentView('banking')} className="block w-full rounded-[20px] text-left">
          <MetricTile
            label="Operating Cash"
            value={<AnimatedCounter value={cashOnHand} formatter={v => formatCurrency(v, currency)} />}
            hint={operatingAccount ? `${operatingAccount.code} · ${operatingAccount.name}` : 'Set default bank in Settings'}
            icon={<Landmark className="h-4 w-4" />}
            tone="emerald"
            trend={
              <span className="kpi-trend-pill is-up">
                {bankAccounts.length} Bank GL{bankAccounts.length === 1 ? '' : 's'}
              </span>
            }
            footer={
              <div className="kpi-meta-row">
                <span>All Bank Accounts</span>
                <span className="font-mono font-bold tabular-nums text-slate-800 dark:text-slate-100">
                  <AnimatedCounter value={totalBankBalances} delayMs={90} formatter={v => formatCurrency(v, currency)} />
                </span>
              </div>
            }
          />
        </button>
        <button type="button" onClick={() => setCurrentView('invoices')} className="block w-full rounded-[20px] text-left">
          <MetricTile
            label="Open Receivables (A/R)"
            value={<AnimatedCounter value={totalAr} delayMs={70} formatter={v => formatCurrency(v, currency)} />}
            hint={`${unpaidInvoices.length} unpaid invoice${unpaidInvoices.length === 1 ? '' : 's'}`}
            icon={<FileText className="h-4 w-4" />}
            tone="blue"
            sparkData={arSpark}
            trend={
              overdueInvoicesCount > 0 ? (
                <span className="kpi-trend-pill is-down">{overdueInvoicesCount} overdue</span>
              ) : (
                <span className="kpi-trend-pill is-neutral">Current</span>
              )
            }
            footer={
              <div className="kpi-meta-row">
                <span>Collected Invoices</span>
                <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                  {postedInvoicesCount} paid
                </span>
              </div>
            }
          />
        </button>
        <button type="button" onClick={() => setCurrentView('bills')} className="block w-full rounded-[20px] text-left">
          <MetricTile
            label="Open Payables (A/P)"
            value={<AnimatedCounter value={totalAp} delayMs={140} formatter={v => formatCurrency(v, currency)} />}
            hint={`${unpaidBills.length} pending supplier bill${unpaidBills.length === 1 ? '' : 's'}`}
            icon={<Receipt className="h-4 w-4" />}
            tone="rose"
            sparkData={apSpark}
            trend={
              overdueBillsCount > 0 ? (
                <span className="kpi-trend-pill is-down">{overdueBillsCount} due past</span>
              ) : (
                <span className="kpi-trend-pill is-neutral">On track</span>
              )
            }
            footer={
              <div className="kpi-meta-row">
                <span>Net AR − AP Position</span>
                <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                  <AnimatedCounter value={totalAr - totalAp} delayMs={180} formatter={v => formatCurrency(v, currency, { showSign: true })} />
                </span>
              </div>
            }
          />
        </button>
        <button type="button" onClick={() => setCurrentView('examinations')} className="block w-full rounded-[20px] text-left">
          <MetricTile
            label="Ready to Bill"
            value={<AnimatedCounter value={readyExamsCount} delayMs={210} formatter={v => Math.round(v).toString()} />}
            hint="Completed exam papers awaiting invoice"
            icon={<FileCheck2 className="h-4 w-4" />}
            tone="amber"
            progressPct={
              examPapers.length > 0 ? Math.round((readyExamsCount / examPapers.length) * 100) : 0
            }
            trend={
              <span className="kpi-trend-pill is-neutral">
                {deliveredExamsCount} delivered
              </span>
            }
            footer={
              <div className="kpi-meta-row">
                <span>Active Contracts</span>
                <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                  {activeContractsCount} in force
                </span>
              </div>
            }
          />
        </button>
      </div>

      {/* Alerts (7) + Quick Actions (5) */}
      <div className="dashboard-grid dashboard-grid-alerts">
        <AlertsPanel onNavigate={setCurrentView} currency={currency} />
        <QuickActionsPanel onAction={runAction} />
      </div>

      {/* Business workflow stepper (full width) */}
      <WorkflowStepper stages={workflowStages} onNavigate={setCurrentView} />

      {/* Sales overview (8) + Operational Launchpad (4) */}
      <div className="dashboard-grid dashboard-grid-analytics">
        {isNarrow ? (
          <section className="surface dashboard-panel" aria-label="Sales overview chart toggle">
            <button
              type="button"
              onClick={() => setShowMobileChart(v => !v)}
              aria-expanded={showMobileChart}
              className="dashboard-panel-header w-full text-left"
            >
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                <div>
                  <h2 className="section-title">Sales Overview Chart</h2>
                  <p className="text-2xs text-slate-500 dark:text-slate-400">
                    {showMobileChart ? 'Hide revenue & expense trend' : 'Tap to view revenue & cost trend'}
                  </p>
                </div>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${showMobileChart ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
            {showMobileChart && (
              <div className="dashboard-panel-body">
                <SalesOverviewChart currency={currency} onOpenReport={() => setCurrentView('reports')} />
              </div>
            )}
          </section>
        ) : (
          <SalesOverviewChart currency={currency} onOpenReport={() => setCurrentView('reports')} className="h-full" />
        )}

        <section className="surface dashboard-panel h-full" aria-label="Operational shortcuts">
          <div className="dashboard-panel-header">
            <div className="flex items-center gap-2">
              <GitMerge className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
              <h2 className="section-title">Module Launchpad</h2>
            </div>
            <span className="dashboard-panel-meta">{activeContractsCount} contracts</span>
          </div>

          <div className="dashboard-panel-body flex flex-1 flex-col justify-between gap-3">
            <div className="alerts-list p-0">
              {[
                { label: 'Customer Center', meta: `${unpaidInvoices.length} open A/R`, view: 'customers', icon: Users },
                { label: 'Printing Contracts', meta: `${activeContractsCount} active retainers`, view: 'contracts', icon: FileSpreadsheet },
                { label: 'Vendor & Payables', meta: `${unpaidBills.length} open bills`, view: 'vendors', icon: Building2 },
                { label: 'Inventory & Stock', meta: lowStockCount > 0 ? `${lowStockCount} low stock` : `${inventoryItems.length} SKUs`, view: 'inventory', icon: Package },
                { label: 'Executive Financial View', meta: 'P&L, COGS & liquidity', view: 'dashboard', icon: BarChart3 },
              ].map(item => {
                const ItemIcon = item.icon;
                return (
                  <button
                    key={item.view}
                    type="button"
                    className="alert-row"
                    onClick={() => setCurrentView(item.view)}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300" aria-hidden="true">
                      <ItemIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </span>
                    <span className="alert-row-copy">
                      <span className="alert-row-title">{item.label}</span>
                      <span className="alert-row-detail">{item.meta}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-300 dark:text-slate-600" aria-hidden="true" />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowFlowMap(v => !v)}
              aria-expanded={showFlowMap}
              className="btn btn-secondary btn-sm w-full justify-between"
            >
              <span>{showFlowMap ? 'Hide detailed process flow map' : 'Show detailed process flow map (4 modules)'}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${showFlowMap ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </section>
      </div>

      {showFlowMap && (
        <>

      {/* 01. Customers & Accounts Receivable */}
      <Panel
        title="01 · Customers & Accounts Receivable"
        description="Job intake → invoicing → cash application."
        icon={<Users className="h-4 w-4 text-brand-600 dark:text-brand-400" />}
        actions={
          <Button size="sm" variant="secondary" icon={<Users className="h-3.5 w-3.5" />} onClick={() => setCurrentView('customers')}>
            Customer Center
          </Button>
        }
        bodyClassName="p-4"
      >
        <FlowCanvas>
          <FlowNode
            icon={<Calculator className="h-5 w-5" />}
            label="Quick Print Desk"
            meta={`${quickPrintJobs.length} jobs logged`}
            tone="cyan"
            onClick={() => setCurrentView('quick-print')}
          />
          <FlowConnector tone="brand" />
          <FlowNode
            icon={<Printer className="h-5 w-5" />}
            label="Examination Print"
            meta={`${readyExamsCount} ready to bill`}
            tone="indigo"
            onClick={() => setCurrentView('examinations')}
          />
          <FlowConnector tone="brand" />
          <FlowNode
            icon={<FileSpreadsheet className="h-5 w-5" />}
            label="Printing Contracts"
            meta={`${activeContractsCount} active retainers`}
            tone="brand"
            onClick={() => setCurrentView('contracts')}
          />
          <FlowConnector tone="brand" />
          <FlowNode
            icon={<FileText className="h-5 w-5" />}
            label="Create Invoices"
            meta={`${unpaidInvoices.length} open`}
            tone="brand"
            featured
            shortcut="Alt+N"
            onClick={() => setIsNewInvoiceOpen(true)}
          />
          <FlowConnector tone="brand" />
          <FlowNode
            icon={<DollarSign className="h-5 w-5" />}
            label="Receive Payments"
            meta="Apply to A/R"
            tone="emerald"
            onClick={() => setIsReceivePaymentOpen(true)}
          />
        </FlowCanvas>
      </Panel>

      {/* 02. Vendors, Inventory & Payables */}
      <Panel
        title="02 · Vendors, Perpetual Inventory & Payables"
        description="Purchase stock → capture supplier bills → disburse cash."
        icon={<Building2 className="h-4 w-4 text-amber-600 dark:text-amber-400" />}
        actions={
          <Button size="sm" variant="secondary" icon={<Building2 className="h-3.5 w-3.5" />} onClick={() => setCurrentView('vendors')}>
            Vendor Center
          </Button>
        }
        bodyClassName="p-4"
      >
        <FlowCanvas>
          <FlowNode
            icon={<Package className="h-5 w-5" />}
            label="Receive Stock"
            meta={lowStockCount > 0 ? `${lowStockCount} low stock` : `${inventoryItems.length} SKUs`}
            tone="amber"
            alert={lowStockCount > 0}
            onClick={() => setCurrentView('inventory')}
          />
          <FlowConnector tone="amber" />
          <FlowNode
            icon={<Receipt className="h-5 w-5" />}
            label="Enter Bills"
            meta={`${unpaidBills.length} open`}
            tone="amber"
            featured
            shortcut="Alt+B"
            onClick={() => setIsEnterBillOpen(true)}
          />
          <FlowConnector tone="amber" />
          <FlowNode
            icon={<CreditCard className="h-5 w-5" />}
            label="Pay Bills"
            meta="Batch disbursement"
            tone="rose"
            onClick={() => setIsPayBillsOpen(true)}
          />
          <FlowConnector tone="amber" />
          <FlowNode
            icon={<PenLine className="h-5 w-5" />}
            label="Write Checks"
            meta="Manual disbursement"
            tone="brand"
            onClick={() => setIsWriteCheckOpen(true)}
          />
        </FlowCanvas>
      </Panel>

      {/* 03. Employees & US Payroll */}
      <Panel
        title="03 · Employees & US Payroll Engine"
        description="Capture hours → run payroll → stay ahead of filings."
        icon={<Banknote className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
        actions={
          <Button size="sm" variant="secondary" icon={<Banknote className="h-3.5 w-3.5" />} onClick={() => setCurrentView('payroll')}>
            Payroll Center
          </Button>
        }
        bodyClassName="p-4"
      >
        <FlowCanvas>
          <FlowNode
            icon={<Clock className="h-5 w-5" />}
            label="Employee Hours"
            meta={`${employees.length} active staff`}
            tone="emerald"
            onClick={() => setCurrentView('payroll')}
          />
          <FlowConnector tone="emerald" />
          <FlowNode
            icon={<DollarSign className="h-5 w-5" />}
            label="Pay Employees"
            meta="FIT · FICA · deductions"
            tone="emerald"
            featured
            shortcut="Alt+P"
            onClick={() => setCurrentView('payroll')}
          />
          <FlowConnector tone="emerald" />
          <FlowNode
            icon={<FileCheck2 className="h-5 w-5" />}
            label="Tax Forms & Filings"
            meta="941 · 940 · W-2 · 1099"
            tone="indigo"
            onClick={() => setCurrentView('tax-forms')}
          />
        </FlowCanvas>
      </Panel>

      {/* 04. Banking, GL & Statements */}
      <Panel
        title="04 · Banking, General Ledger & Statements"
        description="Register, reconcile, and report — the books close here."
        icon={<CheckCircle2 className="h-4 w-4 text-slate-600 dark:text-slate-400" />}
        actions={
          <Button size="sm" variant="secondary" icon={<BarChart3 className="h-3.5 w-3.5" />} onClick={() => setCurrentView('reports')}>
            Report Center (Alt+R)
          </Button>
        }
        bodyClassName="p-4"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <FlowTile
            icon={<BookOpen className="h-4.5 w-4.5" />}
            title="Chart of Accounts"
            meta={`${accounts.length} GAAP accounts & journal lines`}
            tone="indigo"
            onClick={() => setCurrentView('accounts')}
          />
          <FlowTile
            icon={<Landmark className="h-4.5 w-4.5" />}
            title="Check Register"
            meta="Real-time cleared transaction register"
            tone="brand"
            onClick={() => setCurrentView('banking')}
          />
          <FlowTile
            icon={<Scale className="h-4.5 w-4.5" />}
            title="Reconcile Accounts"
            meta={`Balance statement delta to ${formatCurrency(0, currency)}`}
            tone="emerald"
            onClick={() => setCurrentView('reconciliation')}
          />
          <FlowTile
            icon={<BarChart3 className="h-4.5 w-4.5" />}
            title="Financial Statements"
            meta="Accrual & Cash P&L, Balance Sheet"
            tone="amber"
            onClick={() => setCurrentView('reports')}
          />
        </div>
      </Panel>

      {/* Shortcut legend */}
      <div className="surface flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Quick keys</span>
          {QUICK_KEYS.map(k => (
            <span key={k.label} className="inline-flex items-center gap-1.5 text-2xs text-slate-600 dark:text-slate-300">
              {k.label}
              <kbd className="menu-kbd">{k.key}</kbd>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-1.5 text-2xs font-mono text-slate-500 dark:text-slate-400">
          <span>Server-backed ledger</span>
          <span aria-hidden="true">·</span>
          <span>{companyProfile.accountingMethod === 'accrual' ? 'Accrual basis' : 'Cash basis'}</span>
        </div>
      </div>
      </>
      )}
    </PageShell>
  );
};
