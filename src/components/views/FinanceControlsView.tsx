import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { appDialog } from '../../design-system';
import {
  AlertTriangle,
  Ban,
  Banknote,
  Bell,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileText,
  Gauge,
  Pause,
  Pencil,
  Play,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  FormField,
  formatCompactTxnDate,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  MobileRecordCard,
  PageHeader,
  Tabs,
} from '../common/ui';
import { OperationalControlSummaryPanel } from '../reports/OperationalControlSummaryPanel';
import {
  FinancialAccountSelector,
  classifyFinancialAccountCategory,
} from '../common/FinancialAccountSelector';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  ApprovalPolicy,
  ApprovalRequest,
  DashboardAlerts,
  PeriodChecklist,
  ReportSchedule,
  financeControlsApi,
} from '../../services/financeControlsApi';
import { ApiBankAccount, commercialApi } from '../../services/commercialApi';
import { accountingApi, ApiAccount } from '../../services/accountingApi';
import { formatCurrency } from '../../utils/currency';
import { ExpenseDetailsWorkspace } from '../documents/ExpenseDetailsWorkspace';
import {
  OPEN_VIEW_TAB_EVENT,
  consumePendingViewTabTarget,
  openInventoryRecord,
  openInvoiceRecord,
  openJobRecord,
  openQuoteRecord,
  type ViewTabTarget,
} from '../../services/recordNavigation';
import { parseWorkspaceLocation } from '../../routing/workspaceRoutes';

type TabKey = 'approvals' | 'periods' | 'reports' | 'schedules' | 'alerts' | 'expenses' | 'accountingControls';

const TABS: Array<{ key: TabKey; label: string; icon: React.ElementType }> = [
  { key: 'approvals', label: 'Approvals', icon: ShieldCheck },
  { key: 'periods', label: 'Period Close', icon: ClipboardCheck },
  { key: 'reports', label: 'Operational Reports', icon: Gauge },
  { key: 'schedules', label: 'Scheduled Reports', icon: CalendarClock },
  { key: 'alerts', label: 'Alerts', icon: Bell },
  { key: 'expenses', label: 'Expense Claims', icon: FileText },
  { key: 'accountingControls', label: 'Accounting Controls', icon: ShieldCheck },
];

const REPORT_OPTIONS = [
  { key: 'operationalControlSummary', label: 'Operational Control Summary' },
  { key: 'jobProfitability', label: 'Printing Job Profitability' },
  { key: 'wipAging', label: 'WIP Aging' },
  { key: 'spoilage', label: 'Printing Spoilage' },
  { key: 'estimateVsActual', label: 'Estimate vs Actual' },
  { key: 'inventoryValuation', label: 'Inventory Valuation' },
  { key: 'cogsReconciliation', label: 'COGS Reconciliation' },
];

/** Backend schedule keys (snake_case) for the fallback schedule dropdown. */
const SCHEDULE_KEY_BY_REPORT: Record<string, string> = {
  jobProfitability: 'job_profitability',
  wipAging: 'wip_aging',
  spoilage: 'printing_spoilage',
  estimateVsActual: 'estimate_vs_actual',
  inventoryValuation: 'inventory_valuation',
  cogsReconciliation: 'cogs_reconciliation',
};

type ReportColumnFormat = 'money' | 'pct' | 'text';
interface ReportColumnDef {
  key: string;
  label: string;
  format?: ReportColumnFormat;
}

/** Ordered, formatted columns per operational report (money fields first). */
const REPORT_COLUMNS: Record<string, ReportColumnDef[]> = {
  jobProfitability: [
    { key: 'jobNumber', label: 'Job' },
    { key: 'customerName', label: 'Customer' },
    { key: 'status', label: 'Status' },
    { key: 'jobDate', label: 'Date' },
    { key: 'invoicedRevenue', label: 'Revenue', format: 'money' },
    { key: 'actualCost', label: 'Actual cost', format: 'money' },
    { key: 'realizedProfit', label: 'Profit', format: 'money' },
    { key: 'realizedMarginPct', label: 'Margin %', format: 'pct' },
    { key: 'budgetVariance', label: 'Budget variance', format: 'money' },
    { key: 'quotedPrice', label: 'Quoted', format: 'money' },
    { key: 'actualMaterialCost', label: 'Material', format: 'money' },
    { key: 'actualLabourCost', label: 'Labour', format: 'money' },
    { key: 'actualMachineCost', label: 'Machine', format: 'money' },
    { key: 'actualWasteCost', label: 'Waste', format: 'money' },
    { key: 'invoiceNumber', label: 'Invoice' },
    { key: 'orderedQty', label: 'Ordered' },
    { key: 'invoicedQty', label: 'Invoiced qty' },
    { key: 'deliveredQty', label: 'Delivered' },
  ],
  wipAging: [
    { key: 'jobNumber', label: 'Job' },
    { key: 'customerName', label: 'Customer' },
    { key: 'status', label: 'Status' },
    { key: 'jobDate', label: 'Date' },
    { key: 'ageDays', label: 'Age (days)' },
    { key: 'wipBalance', label: 'WIP balance', format: 'money' },
    { key: 'wipAccumulated', label: 'Accumulated', format: 'money' },
    { key: 'wipRelieved', label: 'Relieved', format: 'money' },
    { key: 'title', label: 'Title' },
  ],
  spoilage: [
    { key: 'jobNumber', label: 'Job' },
    { key: 'status', label: 'Status' },
    { key: 'spoilagePct', label: 'Spoilage %', format: 'pct' },
    { key: 'totalSpoilageCost', label: 'Spoilage cost', format: 'money' },
    { key: 'spoilageMaterialCost', label: 'Material cost', format: 'money' },
    { key: 'machineClickCost', label: 'Click cost', format: 'money' },
    { key: 'wasteCost', label: 'Waste cost', format: 'money' },
    { key: 'paperCost', label: 'Paper cost', format: 'money' },
    { key: 'spoilageSheets', label: 'Spoilage sheets' },
    { key: 'goodSheets', label: 'Good sheets' },
    { key: 'wasteUsageQty', label: 'Waste qty' },
    { key: 'sheetsUsed', label: 'Sheets used' },
  ],
  estimateVsActual: [
    { key: 'estimateNumber', label: 'Estimate' },
    { key: 'title', label: 'Customer / title' },
    { key: 'estimateStatus', label: 'Status' },
    { key: 'jobNumber', label: 'Job' },
    { key: 'estimatedCost', label: 'Estimated', format: 'money' },
    { key: 'actualCost', label: 'Actual', format: 'money' },
    { key: 'costVariance', label: 'Variance', format: 'money' },
    { key: 'estimatedProfit', label: 'Est. profit', format: 'money' },
    { key: 'actualProfit', label: 'Actual profit', format: 'money' },
    { key: 'quotedPrice', label: 'Quoted', format: 'money' },
    { key: 'invoicedRevenue', label: 'Invoiced', format: 'money' },
    { key: 'invoiceNumber', label: 'Invoice' },
    { key: 'estimateDate', label: 'Date' },
  ],
  inventoryValuation: [
    { key: 'sku', label: 'SKU' },
    { key: 'name', label: 'Name' },
    { key: 'itemType', label: 'Type' },
    { key: 'onHand', label: 'On hand' },
    { key: 'reservedQty', label: 'Reserved' },
    { key: 'avgCost', label: 'Unit cost', format: 'money' },
    { key: 'value', label: 'Value', format: 'money' },
    { key: 'openLotCount', label: 'Open lots' },
    { key: 'oldestOpenLotCost', label: 'Oldest lot cost', format: 'money' },
    { key: 'assetAccountCode', label: 'GL account' },
  ],
  cogsReconciliation: [],
};

function humanizeReportKey(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, c => c.toUpperCase())
    .trim();
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === 'approved' || status === 'complete' || status === 'reimbursed'
      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
      : status === 'rejected' || status === 'cancelled' || status === 'voided'
      ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
      : status === 'submitted'
      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
      : status === 'waived'
      ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-semibold ${tone}`}>
      {status}
    </span>
  );
}

function panelClass(): string {
  return 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';
}

export const FinanceControlsView: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;
  const { hasPermission, user } = useAuth();
  const { openSettingsDestination, companyProfile, setCurrentView } = useAccounting();
  const currency = companyProfile.currency || 'MWK';
  const canReadApprovals = hasPermission('approvals:read');
  const canDecideApprovals = hasPermission('approvals:decide');
  // Maker-checker: the requester can never approve their own request, so the
  // queue must not offer Approve/Reject to them.
  const isOwnApprovalRequest = (request: ApprovalRequest) => request.requested_by === user?.id;
  const canClosePeriods = hasPermission('periods:close');
  const canScheduleReports = hasPermission('reports:schedule');
  const canReadReports = hasPermission('reports:read');
  const canWriteExpenses = hasPermission('expenses:write');
  const canReimburseExpenses = hasPermission('expenses:reimburse');
  const [activeTab, setActiveTab] = useState<TabKey>(() => {
    const pending = consumePendingViewTabTarget('finance-controls');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqTab = pending?.tab ?? urlQuery?.tab;
    if (
      reqTab === 'approvals' ||
      reqTab === 'periods' ||
      reqTab === 'reports' ||
      reqTab === 'schedules' ||
      reqTab === 'alerts' ||
      reqTab === 'expenses' ||
      reqTab === 'accountingControls'
    ) {
      return reqTab;
    }
    return 'approvals';
  });

  useEffect(() => {
    const onTab = (e: Event) => {
      const detail = (e as CustomEvent<ViewTabTarget>).detail;
      if (!detail || detail.view !== 'finance-controls') return;
      if (
        detail.tab === 'approvals' ||
        detail.tab === 'periods' ||
        detail.tab === 'reports' ||
        detail.tab === 'schedules' ||
        detail.tab === 'alerts' ||
        detail.tab === 'expenses' ||
        detail.tab === 'accountingControls'
      ) {
        setActiveTab(detail.tab);
      }
    };
    window.addEventListener(OPEN_VIEW_TAB_EVENT, onTab);
    return () => window.removeEventListener(OPEN_VIEW_TAB_EVENT, onTab);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [policies, setPolicies] = useState<ApprovalPolicy[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [approvalStatus, setApprovalStatus] = useState('pending');

  const [periods, setPeriods] = useState<
    Array<{ id: number; period_name: string; start_date: string; end_date: string; status: string }>
  >([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<number | null>(null);
  const [checklist, setChecklist] = useState<PeriodChecklist | null>(null);

  const [reportKey, setReportKey] = useState('operationalControlSummary');
  const [report, setReport] = useState<any>(null);
  const [reportStartDate, setReportStartDate] = useState('');
  const [reportEndDate, setReportEndDate] = useState('');

  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [editingSchedule, setEditingSchedule] = useState<ReportSchedule | null>(null);
  const [editScheduleName, setEditScheduleName] = useState('');
  const [editScheduleFreq, setEditScheduleFreq] = useState('monthly');
  const [editScheduleDay, setEditScheduleDay] = useState('1');
  const [editScheduleRecipients, setEditScheduleRecipients] = useState('');
  const [availableReports, setAvailableReports] = useState<Array<{ key: string; label: string }>>([]);
  const [scheduleName, setScheduleName] = useState('');
  const [scheduleReport, setScheduleReport] = useState('trial_balance');
  const [scheduleFrequency, setScheduleFrequency] = useState('monthly');
  const [scheduleDay, setScheduleDay] = useState('1');
  const [scheduleRecipients, setScheduleRecipients] = useState('');

  const [alerts, setAlerts] = useState<DashboardAlerts | null>(null);
  const [loading, setLoading] = useState(false);
  const [expenseClaims, setExpenseClaims] = useState<any[]>([]);
  const [expenseSearch, setExpenseSearch] = useState('');
  const [expenseStatusFilter, setExpenseStatusFilter] = useState<string>('all');
  const [expenseAccounts, setExpenseAccounts] = useState<ApiAccount[]>([]);
  const [bankAccounts, setBankAccounts] = useState<ApiBankAccount[]>([]);
  const [isNewClaimOpen, setIsNewClaimOpen] = useState(false);
  const [newClaimantName, setNewClaimantName] = useState('');
  const [newClaimDate, setNewClaimDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [newClaimCategory, setNewClaimCategory] = useState('general');
  const [newClaimAccountId, setNewClaimAccountId] = useState('');
  const [newClaimAmount, setNewClaimAmount] = useState('');
  const [newClaimDescription, setNewClaimDescription] = useState('');
  const [newClaimNotes, setNewClaimNotes] = useState('');
  const [reimburseTarget, setReimburseTarget] = useState<any | null>(null);
  const [reimburseBankGlId, setReimburseBankGlId] = useState('');
  const [reimburseExpenseAcctId, setReimburseExpenseAcctId] = useState('');
  const [reimburseDate, setReimburseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reimburseMethod, setReimburseMethod] = useState('bank_transfer');
  const [reimburseRef, setReimburseRef] = useState('');
  const [expenseOpenId, setExpenseOpenId] = useState<number | null>(null);
  const [expenseWorkspace, setExpenseWorkspace] = useState<any | null>(null);
  const [expenseWorkspaceLoading, setExpenseWorkspaceLoading] = useState(false);
  const [expenseWorkspaceError, setExpenseWorkspaceError] = useState<string | null>(null);
  const expenseClickGuardRef = React.useRef<{ id: number; at: number } | null>(null);
  const [controlEvents, setControlEvents] = useState<any[]>([]);

  const openExpenseWorkspace = useCallback(async (claimId: number, force = false) => {
    const now = Date.now();
    if (
      !force &&
      expenseClickGuardRef.current &&
      expenseClickGuardRef.current.id === claimId &&
      now - expenseClickGuardRef.current.at < 450
    ) {
      return;
    }
    expenseClickGuardRef.current = { id: claimId, at: now };
    setExpenseOpenId(claimId);
    setExpenseWorkspaceLoading(true);
    setExpenseWorkspaceError(null);
    try {
      const ws = await commercialApi.getExpenseClaimWorkspace(claimId);
      setExpenseWorkspace(ws);
    } catch (err) {
      setExpenseWorkspaceError(errText(err));
    } finally {
      setExpenseWorkspaceLoading(false);
    }
  }, []);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(errText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadApprovals = useCallback(async () => {
    const [p, q] = await Promise.all([
      financeControlsApi.listPolicies(),
      financeControlsApi.listApprovals(approvalStatus),
    ]);
    setPolicies(p);
    setApprovals(q);
  }, [approvalStatus]);

  useEffect(() => {
    if (activeTab === 'approvals') void run(async () => loadApprovals());
  }, [activeTab, run, loadApprovals]);

  useEffect(() => {
    if (activeTab === 'periods') {
      void run(async () => {
        const list = await financeControlsApi.listPeriods();
        setPeriods(list);
        if (!selectedPeriodId && list.length > 0) setSelectedPeriodId(list[0].id);
      });
    }
  }, [activeTab, run]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeTab === 'periods' && selectedPeriodId) {
      void run(async () => {
        setChecklist(await financeControlsApi.getChecklist(selectedPeriodId));
      });
    }
  }, [activeTab, run, selectedPeriodId]);

  useEffect(() => {
    if (activeTab === 'alerts') {
      void run(async () => setAlerts(await financeControlsApi.dashboardAlerts()));
    }
  }, [activeTab, run]);

  const loadExpenseClaimsData = useCallback(async () => {
    const [claims, accts, banks] = await Promise.all([
      commercialApi.listExpenseClaims(),
      accountingApi.listAccounts(true).catch(() => [] as ApiAccount[]),
      commercialApi.listBankAccounts().catch(() => [] as ApiBankAccount[]),
    ]);
    setExpenseClaims(claims);
    const expOnly = accts.filter(a => ['Expense', 'CostOfGoodsSold', 'OtherExpense'].includes(a.account_type));
    setExpenseAccounts(expOnly);
    setBankAccounts(banks);
    if (expOnly.length > 0) {
      setNewClaimAccountId(prev => prev || String(expOnly[0].id));
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'expenses') {
      void run(async () => loadExpenseClaimsData());
    }
  }, [activeTab, run, loadExpenseClaimsData]);

  useEffect(() => {
    if (activeTab === 'accountingControls') {
      void run(async () => setControlEvents(await commercialApi.listAccountingControlEvents(100)));
    }
  }, [activeTab, run]);

  useEffect(() => {
    if (activeTab === 'schedules') {
      void run(async () => {
        const data = await financeControlsApi.listSchedules();
        setSchedules(data.schedules);
        setAvailableReports(data.availableReports);
      });
    }
  }, [activeTab, run]);

  const decide = async (request: ApprovalRequest, action: 'approve' | 'reject') => {
    const note = await appDialog.prompt({
      title: action === 'reject' ? `Reject Request #${request.id}` : `Approve Request #${request.id}`,
      message:
        action === 'reject'
          ? 'Enter a rejection note explaining why this approval request is declined.'
          : 'Enter an optional approval note.',
      label: action === 'reject' ? 'Rejection note' : 'Approval note (optional)',
      required: action === 'reject',
      destructive: action === 'reject',
      confirmLabel: action === 'reject' ? 'Reject Request' : 'Approve Request',
      multiline: true,
    });
    if (note === null) return;
    if (action === 'reject' && !note.trim()) return;
    await run(async () => {
      if (action === 'approve') await financeControlsApi.approve(request.id, note);
      else await financeControlsApi.reject(request.id, note);
      await loadApprovals();
      setNotice(`Request #${request.id} ${action}d.`);
    });
  };

  const cancelApproval = async (request: ApprovalRequest) => {
    const ok = await appDialog.confirm({
      title: `Cancel Approval Request #${request.id}`,
      message: `Cancel approval request #${request.id}? The requested transaction will not proceed.`,
      confirmLabel: 'Cancel Request',
      destructive: true,
    });
    if (!ok) return;
    await run(async () => {
      await financeControlsApi.cancelApproval(request.id);
      await loadApprovals();
      setNotice(`Request #${request.id} cancelled.`);
    });
  };

  const toggleScheduleActive = async (schedule: ReportSchedule) => {
    await run(async () => {
      await financeControlsApi.updateSchedule(schedule.id, { isActive: !schedule.is_active });
      const data = await financeControlsApi.listSchedules();
      setSchedules(data.schedules);
      setNotice(`Schedule "${schedule.name}" ${schedule.is_active ? 'paused' : 'resumed'}.`);
    });
  };

  const deleteSchedule = async (schedule: ReportSchedule) => {
    const ok = await appDialog.confirm({
      title: 'Delete Scheduled Report',
      message: `Delete the scheduled report "${schedule.name}"? This cannot be undone.`,
      confirmLabel: 'Delete Schedule',
      destructive: true,
    });
    if (!ok) return;
    await run(async () => {
      await financeControlsApi.deleteSchedule(schedule.id);
      const data = await financeControlsApi.listSchedules();
      setSchedules(data.schedules);
      setNotice(`Schedule "${schedule.name}" deleted.`);
    });
  };

  const loadReport = async (key: string) => {
    setReportKey(key);
    if (key === 'operationalControlSummary') {
      setReport(null);
      return;
    }
    await run(async () =>
      setReport(
        await financeControlsApi.getReport(key, {
          startDate: reportStartDate || undefined,
          endDate: reportEndDate || undefined,
        })
      )
    );
  };

  // Auto-load the selected operational report when the tab is opened
  // (including via the Reports-view deep link).
  useEffect(() => {
    if (activeTab === 'reports' && reportKey !== 'operationalControlSummary' && !report) {
      void loadReport(reportKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const formatReportValue = (col: ReportColumnDef, value: unknown): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (col.format === 'money') {
      const n = Number(value);
      return Number.isFinite(n) ? formatCurrency(n, currency) : String(value);
    }
    if (col.format === 'pct') {
      const n = Number(value);
      return Number.isFinite(n) ? `${n.toFixed(1)}%` : String(value);
    }
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  };

  const formatTotalValue = (key: string, value: unknown): string => {
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (value === null || value === undefined) return '—';
    if (/Pct$/.test(key)) {
      const n = Number(value);
      return Number.isFinite(n) ? `${n.toFixed(1)}%` : String(value);
    }
    if (/Count$/.test(key) || key === 'movementCount') {
      const n = Number(value);
      return Number.isFinite(n) ? n.toLocaleString() : String(value);
    }
    const n = Number(value);
    return Number.isFinite(n) ? formatCurrency(n, currency) : String(value);
  };

  /** Drill-down link for first-column/record cells, or null when not drillable. */
  const renderReportDrill = (colKey: string, row: any, display: string): React.ReactNode => {
    const linkClass = 'font-semibold text-brand-700 hover:underline dark:text-brand-300';
    if ((reportKey === 'jobProfitability' || reportKey === 'wipAging' || reportKey === 'spoilage') && colKey === 'jobNumber' && row.jobNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openJobRecord({ recordId: Number(row.jobId) || undefined, recordNumber: String(row.jobNumber) });
            setCurrentView('production-schedule');
          }}
        >
          {display}
        </button>
      );
    }
    if (reportKey === 'estimateVsActual' && colKey === 'estimateNumber' && row.estimateNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openQuoteRecord({ recordId: Number(row.estimateId) || undefined, recordNumber: String(row.estimateNumber) });
            setCurrentView('quotes');
          }}
        >
          {display}
        </button>
      );
    }
    if (reportKey === 'estimateVsActual' && colKey === 'jobNumber' && row.jobNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openJobRecord({ recordNumber: String(row.jobNumber) });
            setCurrentView('production-schedule');
          }}
        >
          {display}
        </button>
      );
    }
    if (reportKey === 'inventoryValuation' && colKey === 'sku' && row.sku) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openInventoryRecord({ recordId: Number(row.itemId) || undefined, recordNumber: String(row.sku) });
            setCurrentView('inventory');
          }}
        >
          {display}
        </button>
      );
    }
    if (colKey === 'invoiceNumber' && row.invoiceNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openInvoiceRecord({ invoiceNumber: String(row.invoiceNumber), tab: 'invoices', mode: 'highlight' });
            setCurrentView('invoices');
          }}
        >
          {display}
        </button>
      );
    }
    return display;
  };

  const rowsForExport: any[] = Array.isArray(report?.rows) ? report.rows : [];

  const exportReportCsv = () => {
    if (!report) return;
    const escape = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    let csv = '';
    if (reportKey === 'cogsReconciliation' && Array.isArray(report.lines)) {
      csv =
        'Account,Code,COGS,Spoilage5100\n' +
        report.lines.map((l: any) => [escape(l.accountName), escape(l.accountCode ?? ''), escape(l.cogs), escape(l.isSpoilage5100 ? 'Yes' : 'No')].join(',')).join('\n');
    } else {
      const cols = REPORT_COLUMNS[reportKey] ?? [];
      csv =
        cols.map(c => escape(c.label)).join(',') +
        '\n' +
        rowsForExport.map((row: any) => cols.map(c => escape(row[c.key] ?? '')).join(',')).join('\n');
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `operational-report-${reportKey}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const createSchedule = async () => {
    const recipients = scheduleRecipients
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    await run(async () => {
      await financeControlsApi.createSchedule({
        name: scheduleName.trim(),
        reportKey: scheduleReport,
        frequency: scheduleFrequency,
        dayOfMonth: Number(scheduleDay) || 1,
        recipients,
      });
      setScheduleName('');
      setScheduleRecipients('');
      const data = await financeControlsApi.listSchedules();
      setSchedules(data.schedules);
      setAvailableReports(data.availableReports);
      setNotice('Report schedule created.');
    });
  };

  const renderApprovals = () => (
    <div className="space-y-4">
      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Maker-checker policies</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Transactions at or above the threshold return 202 and require a different user to approve. Thresholds are configured in Master Settings.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openSettingsDestination('approvals_workflows')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Settings size={13} />
            Edit Thresholds in Master Settings (#30)
          </button>
        </div>
        {isMobileLayout ? (
          <div className="space-y-2">
            {policies.length === 0 ? (
              <p className="py-3 text-xs text-slate-500">No approval policies loaded.</p>
            ) : (
              policies.map(p => (
                <MobileRecordCard
                  key={p.id}
                  title={p.action_type.replace(/_/g, ' ')}
                  badge={<StatusBadge status={p.is_enabled ? 'approved' : 'disabled'} />}
                  amount={Number(p.threshold_amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  amountLabel="Threshold"
                />
              ))
            )}
          </div>
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Threshold</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {policies.map(p => (
                    <tr key={p.id}>
                      <td className="font-medium capitalize text-slate-700 dark:text-slate-200">
                        {p.action_type.replace(/_/g, ' ')}
                      </td>
                      <td className="numeric-cell font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {Number(p.threshold_amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td>
                        <StatusBadge status={p.is_enabled ? 'approved' : 'disabled'} />
                      </td>
                    </tr>
                  ))}
                  {policies.length === 0 && (
                    <tr>
                      <td className="text-slate-500" colSpan={3}>No approval policies loaded.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">Approval queue</h3>
          <div className="flex flex-wrap items-center gap-2 w-full min-[600px]:w-auto">
            <select
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950 flex-1 min-[600px]:flex-initial"
              value={approvalStatus}
              onChange={e => setApprovalStatus(e.target.value)}
            >
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <button
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
              onClick={() => void run(async () => loadApprovals())}
            >
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        </div>
        {isMobileLayout ? (
          <div className="compact-txn-list">
            {approvals.length === 0 ? (
              <p className="py-4 text-xs text-slate-500">No approval requests in this status.</p>
            ) : (
              approvals.map(r => (
                <CompactTransactionCard
                  key={r.id}
                  muted={r.status === 'cancelled'}
                  primaryId={`#${r.id}`}
                  badge={
                    <CompactStatusPill
                      tone={
                        r.status === 'approved'
                          ? 'paid'
                          : r.status === 'pending'
                          ? 'open'
                          : r.status === 'rejected'
                          ? 'danger'
                          : 'neutral'
                      }
                    >
                      {r.status}
                    </CompactStatusPill>
                  }
                  amount={Number(r.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  amountTone={
                    r.status === 'approved' || r.status === 'cancelled'
                      ? 'paid'
                      : r.status === 'pending'
                      ? 'open'
                      : r.status === 'rejected'
                      ? 'danger'
                      : 'neutral'
                  }
                  subtitle={r.requested_by_name || r.requested_by}
                  meta={
                    <CompactTxnMeta
                      items={[formatCompactTxnDate(r.business_date), r.action_type.replace(/_/g, ' ')]}
                    />
                  }
                  actions={
                    r.status === 'pending' ? (
                      <div className="flex flex-wrap gap-1.5">
                        {isOwnApprovalRequest(r) ? (
                          <span className="text-2xs text-slate-500 dark:text-slate-400">
                            Requested by you — awaiting another approver
                          </span>
                        ) : (
                          canDecideApprovals && (
                            <>
                              <button
                                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-2xs font-semibold text-white"
                                onClick={() => void decide(r, 'approve')}
                              >
                                <CheckCircle2 size={12} /> Approve
                              </button>
                              <button
                                className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-2xs font-semibold text-white"
                                onClick={() => void decide(r, 'reject')}
                              >
                                <XCircle size={12} /> Reject
                              </button>
                            </>
                          )
                        )}
                        {isOwnApprovalRequest(r) && (
                          <button
                            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-2xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                            onClick={() => void cancelApproval(r)}
                            title="Cancel this approval request"
                          >
                            <Ban size={12} /> Cancel
                          </button>
                        )}
                      </div>
                    ) : undefined
                  }
                />
              ))
            )}
          </div>
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Action</th>
                    <th className="text-right">Amount</th>
                    <th>Requested by</th>
                    <th>Status</th>
                    <th>Date</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {approvals.map(r => (
                    <tr key={r.id}>
                      <td className="font-mono tabular-nums">{r.id}</td>
                      <td className="capitalize">{r.action_type.replace(/_/g, ' ')}</td>
                      <td className="text-right font-mono tabular-nums font-semibold">
                        {Number(r.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td>{r.requested_by_name || r.requested_by}</td>
                      <td><StatusBadge status={r.status} /></td>
                      <td className="font-mono tabular-nums">{r.business_date}</td>
                      <td className="text-right">
                        {r.status === 'pending' && (
                          <div className="flex justify-end gap-1">
                            {isOwnApprovalRequest(r) ? (
                              <span className="text-2xs text-slate-500 dark:text-slate-400">
                                Requested by you — awaiting another approver
                              </span>
                            ) : (
                              canDecideApprovals && (
                                <>
                                  <button
                                    className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-2xs font-semibold text-white"
                                    onClick={() => void decide(r, 'approve')}
                                  >
                                    <CheckCircle2 size={12} /> Approve
                                  </button>
                                  <button
                                    className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-2xs font-semibold text-white"
                                    onClick={() => void decide(r, 'reject')}
                                  >
                                    <XCircle size={12} /> Reject
                                  </button>
                                </>
                              )
                            )}
                            {isOwnApprovalRequest(r) && (
                              <button
                                className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-2xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                                onClick={() => void cancelApproval(r)}
                                title="Cancel this approval request"
                              >
                                <Ban size={12} /> Cancel
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {approvals.length === 0 && (
                    <tr>
                      <td className="text-slate-500" colSpan={7}>No approval requests in this status.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const renderPeriods = () => (
    <div className="space-y-4">
      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Period close checklist</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Automatic tasks are derived from ledger evidence; manual tasks require sign-off.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full min-[600px]:w-auto">
            <select
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950 flex-1 min-[600px]:flex-initial"
              value={selectedPeriodId ?? ''}
              onChange={e => setSelectedPeriodId(Number(e.target.value))}
            >
              <option value="">Select period</option>
              {periods.map(p => (
                <option key={p.id} value={p.id}>
                  {p.period_name} ({p.start_date} → {p.end_date})
                </option>
              ))}
            </select>
            <button
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
              disabled={!selectedPeriodId}
              onClick={() => {
                if (!selectedPeriodId) return;
                void run(async () => setChecklist(await financeControlsApi.getChecklist(selectedPeriodId)));
              }}
            >
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        </div>
        {checklist ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <StatusBadge status={checklist.period.status} />
              <span className={checklist.allRequiredComplete ? 'text-emerald-600' : 'text-amber-600'}>
                {checklist.allRequiredComplete ? 'All required tasks complete' : 'Required tasks incomplete'}
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                Close gate:
                <StatusBadge status={checklist.enforced ? 'complete' : 'waived'} />
                <span>{checklist.enforced ? 'Checklist enforced before close' : 'Checklist advisory only'}</span>
              </span>
              <button
                type="button"
                onClick={() => openSettingsDestination('financial_years')}
                className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-2xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Settings size={11} />
                Configure Period Rules (#04)
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {checklist.tasks.map(task => (
                <div key={task.task_key} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{task.label}</span>
                      <StatusBadge status={task.status} />
                      {task.is_required && <span className="text-2xs font-bold uppercase text-rose-500">Required</span>}
                      {task.is_manual && <span className="text-2xs font-bold uppercase text-slate-400">Manual</span>}
                    </div>
                    {Object.keys(task.evidence_json || {}).length > 0 && (
                      <pre className="mt-1 max-w-full overflow-x-auto text-2xs text-slate-500 dark:text-slate-400">
                        {JSON.stringify(task.evidence_json)}
                      </pre>
                    )}
                    {task.notes && <p className="mt-1 text-2xs text-slate-500">{task.notes}</p>}
                  </div>
                  {task.is_manual && task.status === 'pending' && selectedPeriodId && canClosePeriods && (
                    <button
                      className="rounded bg-slate-900 px-3 py-1 text-xs font-semibold text-white dark:bg-slate-100 dark:text-slate-900"
                      onClick={() => {
                        void (async () => {
                          const notes = await appDialog.prompt({
                            title: `Complete Task — ${task.task_key}`,
                            message: 'Provide a completion note for the period-close audit record.',
                            label: 'Completion note',
                            required: true,
                            multiline: true,
                          });
                          if (!notes?.trim()) return;
                          await run(async () => {
                            const updated = await financeControlsApi.completeTask(selectedPeriodId, task.task_key, notes);
                            setChecklist({
                              ...checklist,
                              tasks: checklist.tasks.map(t => (t.task_key === updated.task_key ? updated : t)),
                            });
                            setNotice(`Task ${task.task_key} completed.`);
                          });
                        })();
                      }}
                    >
                      Complete
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Select a fiscal period to view its close checklist.</p>
        )}
      </div>
    </div>
  );

  const renderReports = () => {
    const rows: any[] = Array.isArray(report?.rows) ? report.rows : [];
    const configuredColumns = REPORT_COLUMNS[reportKey] ?? [];
    const columns: ReportColumnDef[] =
      configuredColumns.length > 0
        ? configuredColumns
        : rows.length > 0
          ? Object.keys(rows[0]).slice(0, 12).map(k => ({ key: k, label: humanizeReportKey(k) }))
          : [];
    return (
      <div className="space-y-4">
        <div className={panelClass()}>
          <div className="flex flex-wrap gap-2">
            {REPORT_OPTIONS.map(opt => (
              <button
                key={opt.key}
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  reportKey === opt.key
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'border border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                }`}
                onClick={() => void loadReport(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {reportKey !== 'operationalControlSummary' && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                From
                <input
                  type="date"
                  value={reportStartDate}
                  onChange={e => setReportStartDate(e.target.value)}
                  className="ml-1.5 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  aria-label="Report start date"
                />
              </label>
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                To
                <input
                  type="date"
                  value={reportEndDate}
                  onChange={e => setReportEndDate(e.target.value)}
                  className="ml-1.5 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  aria-label="Report end date"
                />
              </label>
              <button
                type="button"
                className="rounded border border-slate-300 px-2 py-1 text-xs font-semibold dark:border-slate-700"
                onClick={() => void loadReport(reportKey)}
              >
                Apply range
              </button>
              <span className="text-2xs text-slate-500">
                Blank = current year to date. WIP aging &amp; inventory valuation are as-of today.
              </span>
            </div>
          )}
        </div>
        {reportKey === 'operationalControlSummary' && (
          <OperationalControlSummaryPanel
            initialStartDate={reportStartDate}
            initialEndDate={reportEndDate}
          />
        )}
        {reportKey !== 'operationalControlSummary' && report && (
          <div className={panelClass()}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                {REPORT_OPTIONS.find(o => o.key === reportKey)?.label}
                {report.totals && report.totals.reconciled !== undefined && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-2xs font-bold ${
                      report.totals.reconciled
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                        : 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                    }`}
                  >
                    {report.totals.reconciled ? 'Reconciled' : 'Out of balance'}
                  </span>
                )}
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
                  onClick={exportReportCsv}
                  aria-label="Export CSV"
                >
                  <Download size={13} /> Export CSV
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
                  onClick={() => window.print()}
                  aria-label="Print report"
                >
                  <Printer size={13} /> Print
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
                  onClick={() => void loadReport(reportKey)}
                >
                  <RefreshCw size={13} /> Refresh
                </button>
              </div>
            </div>
            {report.totals && (
              <div className="mb-3 grid grid-cols-2 gap-2 min-[600px]:grid-cols-4" aria-label="Report totals">
                {Object.entries(report.totals).map(([k, v]) => (
                  <div key={k} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                    <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500">
                      {humanizeReportKey(k)}
                    </div>
                    <div
                      className={`font-mono text-sm font-bold tabular-nums ${
                        k === 'reconciled' || k.startsWith('reconciled')
                          ? v
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-rose-700 dark:text-rose-300'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {formatTotalValue(k, v)}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {report.buckets && (
              <div className="mb-3 grid grid-cols-2 gap-2 min-[600px]:grid-cols-5" aria-label="WIP aging buckets">
                {Object.entries(report.buckets).map(([bucket, amount]) => (
                  <div key={bucket} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                    <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500">{bucket} days</div>
                    <div className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(Number(amount), currency)}
                    </div>
                  </div>
                ))}
                {report.totalWip !== undefined && (
                  <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                    <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500">Total WIP</div>
                    <div className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(Number(report.totalWip), currency)}
                    </div>
                  </div>
                )}
              </div>
            )}
            {Array.isArray(report.lines) && report.lines.length > 0 && (
              <div className="mb-3 surface overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th>Account</th>
                        <th>Code</th>
                        <th className="text-right">COGS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.lines.map((line: any, i: number) => (
                        <tr key={i}>
                          <td className="font-medium text-slate-800 dark:text-slate-100">
                            {line.accountName}
                            {line.isSpoilage5100 ? ' (spoilage)' : ''}
                          </td>
                          <td className="font-mono tabular-nums">{line.accountCode ?? ''}</td>
                          <td className="text-right font-mono tabular-nums">
                            {formatCurrency(Number(line.cogs), currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {rows.length > 0 ? (
              <>
                <p className="mb-2 text-2xs text-slate-500">
                  {rows.length} row{rows.length === 1 ? '' : 's'}
                  {report.startDate && report.endDate ? ` · ${report.startDate} to ${report.endDate}` : ''}
                </p>
                {isMobileLayout ? (
                  <div className="space-y-2">
                    {rows.map((row, i) => (
                      <MobileRecordCard
                        key={i}
                        title={renderReportDrill(
                          columns[0]?.key ?? '',
                          row,
                          columns[0] ? formatReportValue(columns[0], row[columns[0].key]) : `Row #${i + 1}`
                        )}
                        fields={columns.slice(1).map(c => ({
                          label: c.label,
                          value: formatReportValue(c, row[c.key]),
                        }))}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="surface overflow-hidden">
                    <div className="max-h-[520px] overflow-auto">
                      <table className="data-table data-table-compact">
                        <thead className="sticky top-0 z-10">
                          <tr>
                            {columns.map(c => <th key={c.key}>{c.label}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row, i) => (
                            <tr key={i}>
                              {columns.map(c => (
                                <td key={c.key}>
                                  {renderReportDrill(c.key, row, formatReportValue(c, row[c.key]))}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-slate-500">No rows returned for this range.</p>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderSchedules = () => (
    <div className="space-y-4">
      <div className={panelClass()}>
        <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">Create report schedule</h3>
        <div className="grid gap-2 min-[600px]:grid-cols-2">
          <input
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            placeholder="Schedule name"
            value={scheduleName}
            onChange={e => setScheduleName(e.target.value)}
          />
          <select
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            value={scheduleReport}
            onChange={e => setScheduleReport(e.target.value)}
          >
            {(availableReports.length ? availableReports : REPORT_OPTIONS.map(o => ({ key: SCHEDULE_KEY_BY_REPORT[o.key] ?? o.key, label: o.label }))).map(r => (
              <option key={r.key} value={r.key}>{r.label}</option>
            ))}
          </select>
          <select
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            value={scheduleFrequency}
            onChange={e => setScheduleFrequency(e.target.value)}
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
          </select>
          <input
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            placeholder="Day of month (1-28)"
            value={scheduleDay}
            onChange={e => setScheduleDay(e.target.value)}
          />
          <input
            className="rounded border border-slate-300 px-2 py-1 text-xs min-[600px]:col-span-2 dark:border-slate-700 dark:bg-slate-950"
            placeholder="Recipients (comma separated)"
            value={scheduleRecipients}
            onChange={e => setScheduleRecipients(e.target.value)}
          />
        </div>
        <button
          className="mt-3 inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white dark:bg-slate-100 dark:text-slate-900 disabled:opacity-50"
          disabled={!canScheduleReports}
          onClick={() => void createSchedule()}
        >
          <Plus size={13} /> Create schedule
        </button>
      </div>
      <div className={panelClass()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">Schedules</h3>
          {canScheduleReports && (
            <button
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
              onClick={() =>
                void run(async () => {
                  const res = await financeControlsApi.runDueSchedules();
                  setNotice(`Ran ${res.results.length} due schedule(s).`);
                  const data = await financeControlsApi.listSchedules();
                  setSchedules(data.schedules);
                })
              }
            >
              <Play size={13} /> Run due
            </button>
          )}
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {schedules.map(s => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{s.name}</p>
                <p className="text-2xs text-slate-500">
                  {s.report_key} · {s.frequency} · next {new Date(s.next_run_at).toLocaleString()} · {s.recipients.length} recipient(s)
                </p>
              </div>
              {canScheduleReports && (
                <div className="flex items-center gap-1">
                  <button
                    className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-1 text-2xs font-semibold text-white dark:bg-slate-100 dark:text-slate-900"
                    onClick={() =>
                      void run(async () => {
                        const res = await financeControlsApi.runSchedule(s.id);
                        setNotice(`Schedule ran (${res.run.status}) for ${res.run.recipientsCount} recipient(s).`);
                        const data = await financeControlsApi.listSchedules();
                        setSchedules(data.schedules);
                      })
                    }
                  >
                    <Play size={11} /> Run now
                  </button>
                  <button
                    className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-2xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                    onClick={() => void toggleScheduleActive(s)}
                    title={s.is_active ? 'Pause this schedule' : 'Resume this schedule'}
                  >
                    {s.is_active ? <Pause size={11} /> : <Play size={11} />}
                    {s.is_active ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-2xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                    onClick={() => {
                      setEditingSchedule(s);
                      setEditScheduleName(s.name);
                      setEditScheduleFreq(s.frequency);
                      setEditScheduleDay(String(s.day_of_month ?? 1));
                      setEditScheduleRecipients(s.recipients.join(', '));
                    }}
                    title="Edit this schedule"
                  >
                    <Pencil size={11} /> Edit
                  </button>
                  <button
                    className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-1 text-2xs font-semibold text-rose-700 dark:border-rose-900 dark:text-rose-300"
                    onClick={() => void deleteSchedule(s)}
                    title="Delete this schedule"
                  >
                    <Trash2 size={11} /> Delete
                  </button>
                </div>
              )}
            </div>
          ))}
          {schedules.length === 0 && <p className="py-3 text-xs text-slate-500">No schedules configured.</p>}
        </div>
      </div>
    </div>
  );

  const openNewClaimModal = () => {
    setNewClaimantName(user?.username || '');
    setNewClaimDate(new Date().toISOString().slice(0, 10));
    setNewClaimCategory('general');
    setNewClaimAmount('');
    setNewClaimDescription('');
    setNewClaimNotes('');
    if (!newClaimAccountId && expenseAccounts.length > 0) {
      setNewClaimAccountId(String(expenseAccounts[0].id));
    }
    setIsNewClaimOpen(true);
  };

  const openReimburseModal = (claim: any) => {
    setReimburseTarget(claim);
    setReimburseDate(new Date().toISOString().slice(0, 10));
    setReimburseMethod('bank_transfer');
    setReimburseRef(claim.claimNumber || claim.claim_number || '');
    setReimburseExpenseAcctId(
      claim.expenseAccountId
        ? String(claim.expenseAccountId)
        : expenseAccounts[0]
          ? String(expenseAccounts[0].id)
          : ''
    );
    setReimburseBankGlId('');
  };

  const renderExpenses = () => {
    if (expenseOpenId != null) {
      return (
        <ExpenseDetailsWorkspace
          workspace={expenseWorkspace}
          loading={expenseWorkspaceLoading}
          error={expenseWorkspaceError}
          onBack={() => {
            setExpenseOpenId(null);
            setExpenseWorkspace(null);
            setExpenseWorkspaceError(null);
          }}
          onRefresh={() => void openExpenseWorkspace(expenseOpenId, true)}
          onSubmit={(id) =>
            void run(async () => {
              await commercialApi.submitExpenseClaim(id);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              await openExpenseWorkspace(id, true);
              setNotice('Claim submitted for approval');
            })
          }
          onApprove={(id) =>
            void run(async () => {
              const fallbackAcct = expenseWorkspace?.expense?.expenseAccountId ?? (expenseAccounts[0]?.id || undefined);
              await commercialApi.approveExpenseClaim(id, fallbackAcct ? { expenseAccountId: Number(fallbackAcct) } : {});
              setExpenseClaims(await commercialApi.listExpenseClaims());
              await openExpenseWorkspace(id, true);
              setNotice('Claim approved');
            })
          }
          onReject={(id) =>
            void run(async () => {
              const reason = await appDialog.prompt({
                title: `Reject Claim ${expenseWorkspace?.expense?.claimNumber || id}`,
                message: 'Provide a reason for rejecting this expense claim.',
                label: 'Rejection reason',
                defaultValue: 'Rejected',
                required: true,
                destructive: true,
              });
              if (!reason) return;
              await commercialApi.rejectExpenseClaim(id, reason);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              await openExpenseWorkspace(id, true);
              setNotice('Claim rejected');
            })
          }
          onReimburse={() => {
            if (expenseWorkspace?.expense) {
              openReimburseModal(expenseWorkspace.expense);
            }
          }}
        />
      );
    }

    const q = expenseSearch.trim().toLowerCase();
    const filteredClaims = expenseClaims.filter((c: any) => {
      if (expenseStatusFilter !== 'all' && c.status !== expenseStatusFilter) return false;
      if (!q) return true;
      const num = String(c.claimNumber || c.claim_number || c.id || '').toLowerCase();
      const claimant = String(c.claimantName || c.claimant_name || '').toLowerCase();
      const cat = String(c.category || '').toLowerCase();
      const desc = String(c.description || '').toLowerCase();
      const acct = String(c.expenseAccountName || '').toLowerCase();
      return num.includes(q) || claimant.includes(q) || cat.includes(q) || desc.includes(q) || acct.includes(q);
    });

    const pendingTotal = expenseClaims
      .filter((c: any) => c.status === 'submitted' || c.status === 'approved')
      .reduce((s: number, c: any) => s + Number(c.amount ?? c.total_amount ?? 0), 0);
    const reimbursedTotal = expenseClaims
      .filter((c: any) => c.status === 'reimbursed')
      .reduce((s: number, c: any) => s + Number(c.amount ?? c.total_amount ?? 0), 0);

    return (
      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Staff Expense Claims &amp; Reimbursements
            </h3>
            <p className="text-2xs text-slate-500 dark:text-slate-400">
              Pending settlement: <span className="font-mono tabular-nums font-semibold">{formatCurrency(pendingTotal, currency)}</span>
              {' · '}
              Reimbursed: <span className="font-mono tabular-nums font-semibold">{formatCurrency(reimbursedTotal, currency)}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-secondary px-2.5 py-1.5 text-2xs whitespace-nowrap"
              onClick={() => void run(async () => loadExpenseClaimsData())}
            >
              <RefreshCw size={12} className="inline mr-1" />
              Refresh
            </button>
            {canWriteExpenses && (
              <Button size="sm" variant="primary" onClick={openNewClaimModal}>
                <Plus size={13} />
                New Expense Claim
              </Button>
            )}
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={expenseSearch}
              onChange={e => setExpenseSearch(e.target.value)}
              placeholder="Search claim #, claimant, category, account…"
              className="app-input h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
            {(['all', 'draft', 'submitted', 'approved', 'reimbursed', 'rejected'] as const).map(st => (
              <button
                key={st}
                type="button"
                onClick={() => setExpenseStatusFilter(st)}
                className={`rounded-md px-2.5 py-1 text-2xs font-medium capitalize transition-colors whitespace-nowrap ${
                  expenseStatusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {isMobileLayout ? (
          <div className="compact-txn-list">
            {filteredClaims.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                {expenseClaims.length === 0
                  ? 'No expense claims submitted yet. Create a new claim to get started.'
                  : 'No expense claims match your current filter.'}
              </div>
            ) : (
              filteredClaims.map((c: any) => {
                const claimNo = c.claimNumber || c.claim_number || `#${c.id}`;
                const claimant = c.claimantName || c.claimant_name || '-';
                const dateVal = String(c.claimDate || c.claim_date || '').slice(0, 10) || '—';
                const amt = Number(c.amount ?? c.total_amount ?? c.totalAmount ?? 0);
                const expAccountLabel = c.expenseAccountCode
                  ? `${c.expenseAccountCode} · ${c.expenseAccountName}`
                  : c.expenseAccountName || 'Unassigned';
                return (
                  <CompactTransactionCard
                    key={c.id}
                    muted={c.status === 'cancelled'}
                    onClick={() => void openExpenseWorkspace(Number(c.id))}
                    primaryId={claimNo}
                    badge={
                      <CompactStatusPill
                        tone={
                          c.status === 'approved' || c.status === 'reimbursed'
                            ? 'paid'
                            : c.status === 'submitted'
                            ? 'info'
                            : c.status === 'rejected'
                            ? 'danger'
                            : c.status === 'cancelled'
                            ? 'neutral'
                            : 'open'
                        }
                      >
                        {c.status || 'draft'}
                      </CompactStatusPill>
                    }
                    currencyTag={c.currencyCode && c.currencyCode !== currency ? c.currencyCode : null}
                    amount={formatCurrency(amt, c.currencyCode || currency)}
                    amountTone={
                      c.status === 'approved' || c.status === 'reimbursed' || c.status === 'cancelled'
                        ? 'paid'
                        : c.status === 'rejected'
                        ? 'danger'
                        : 'open'
                    }
                    subtitle={claimant}
                    meta={
                      <CompactTxnMeta
                        items={[
                          formatCompactTxnDate(dateVal),
                          `${c.category || 'general'} (${expAccountLabel})`,
                          c.description
                            ? c.description.length > 48
                              ? `${c.description.slice(0, 47)}…`
                              : c.description
                            : null,
                        ]}
                      />
                    }
                    actions={
                      <div className="flex flex-wrap gap-2">
                        {c.status === 'draft' && canWriteExpenses && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                              void run(async () => {
                                await commercialApi.submitExpenseClaim(Number(c.id));
                                setExpenseClaims(await commercialApi.listExpenseClaims());
                                setNotice(`Claim ${claimNo} submitted`);
                              })
                            }
                          >
                            Submit
                          </Button>
                        )}
                        {c.status === 'submitted' && canWriteExpenses && (
                          <>
                            <Button
                              variant="emerald"
                              size="sm"
                              onClick={() =>
                                void run(async () => {
                                  const acctId = c.expenseAccountId || expenseAccounts[0]?.id;
                                  await commercialApi.approveExpenseClaim(
                                    Number(c.id),
                                    acctId ? { expenseAccountId: Number(acctId) } : {}
                                  );
                                  setExpenseClaims(await commercialApi.listExpenseClaims());
                                  setNotice(`Claim ${claimNo} approved`);
                                })
                              }
                            >
                              Approve
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() =>
                                void run(async () => {
                                  const reason = await appDialog.prompt({
                                    title: `Reject Claim ${claimNo}`,
                                    message: 'Provide a reason for rejecting this expense claim.',
                                    label: 'Rejection reason',
                                    defaultValue: 'Rejected',
                                    required: true,
                                    destructive: true,
                                  });
                                  if (!reason) return;
                                  await commercialApi.rejectExpenseClaim(Number(c.id), reason);
                                  setExpenseClaims(await commercialApi.listExpenseClaims());
                                  setNotice(`Claim ${claimNo} rejected`);
                                })
                              }
                            >
                              Reject
                            </Button>
                          </>
                        )}
                        {c.status === 'approved' && canReimburseExpenses && (
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => openReimburseModal(c)}
                          >
                            Reimburse
                          </Button>
                        )}
                      </div>
                    }
                  />
                );
              })
            )}
          </div>
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Claim #</th>
                    <th>Date</th>
                    <th>Claimant</th>
                    <th>Category &amp; Account</th>
                    <th>Description</th>
                    <th>Status</th>
                    <th className="text-right">Amount</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredClaims.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-400">
                        {expenseClaims.length === 0
                          ? 'No expense claims submitted yet. Create a new claim to get started.'
                          : 'No expense claims match your current filter.'}
                      </td>
                    </tr>
                  ) : (
                    filteredClaims.map((c: any) => {
                      const claimNo = c.claimNumber || c.claim_number || `#${c.id}`;
                      const claimant = c.claimantName || c.claimant_name || '-';
                      const dateVal = String(c.claimDate || c.claim_date || '').slice(0, 10) || '—';
                      const amt = Number(c.amount ?? c.total_amount ?? c.totalAmount ?? 0);
                      const expAccountLabel = c.expenseAccountCode
                        ? `${c.expenseAccountCode} · ${c.expenseAccountName}`
                        : c.expenseAccountName || 'Unassigned';
                      return (
                        <tr
                          key={c.id}
                          onClick={() => void openExpenseWorkspace(Number(c.id))}
                          className="cursor-pointer"
                        >
                          <td className="font-mono font-semibold text-blue-700 hover:underline dark:text-blue-400 whitespace-nowrap">
                            {claimNo}
                          </td>
                          <td className="font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {dateVal}
                          </td>
                          <td className="font-medium text-slate-900 dark:text-slate-100">{claimant}</td>
                          <td>
                            <div className="capitalize text-slate-800 dark:text-slate-200">{c.category || 'general'}</div>
                            <div className="text-2xs text-slate-500 dark:text-slate-400">{expAccountLabel}</div>
                          </td>
                          <td className="max-w-[220px] truncate text-slate-600 dark:text-slate-300" title={c.description || ''}>
                            {c.description || '—'}
                          </td>
                          <td><StatusBadge status={c.status || 'draft'} /></td>
                          <td className="text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                            {formatCurrency(amt, c.currencyCode || currency)}
                          </td>
                          <td className="text-right space-x-2 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            {c.status === 'draft' && canWriteExpenses && (
                              <button
                                type="button"
                                className="text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                                onClick={() =>
                                  void run(async () => {
                                    await commercialApi.submitExpenseClaim(Number(c.id));
                                    setExpenseClaims(await commercialApi.listExpenseClaims());
                                    setNotice(`Claim ${claimNo} submitted`);
                                  })
                                }
                              >
                                Submit
                              </button>
                            )}
                            {c.status === 'submitted' && canWriteExpenses && (
                              <>
                                <button
                                  type="button"
                                  className="text-2xs font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
                                  onClick={() =>
                                    void run(async () => {
                                      const acctId = c.expenseAccountId || expenseAccounts[0]?.id;
                                      await commercialApi.approveExpenseClaim(
                                        Number(c.id),
                                        acctId ? { expenseAccountId: Number(acctId) } : {}
                                      );
                                      setExpenseClaims(await commercialApi.listExpenseClaims());
                                      setNotice(`Claim ${claimNo} approved`);
                                    })
                                  }
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  className="text-2xs font-semibold text-rose-600 hover:underline dark:text-rose-400"
                                  onClick={() =>
                                    void run(async () => {
                                      const reason = await appDialog.prompt({
                                        title: `Reject Claim ${claimNo}`,
                                        message: 'Provide a reason for rejecting this expense claim.',
                                        label: 'Rejection reason',
                                        defaultValue: 'Rejected',
                                        required: true,
                                        destructive: true,
                                      });
                                      if (!reason) return;
                                      await commercialApi.rejectExpenseClaim(Number(c.id), reason);
                                      setExpenseClaims(await commercialApi.listExpenseClaims());
                                      setNotice(`Claim ${claimNo} rejected`);
                                    })
                                  }
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {c.status === 'approved' && canReimburseExpenses && (
                              <button
                                type="button"
                                className="text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                                onClick={() => openReimburseModal(c)}
                              >
                                Reimburse
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderAccountingControls = () => (
    <div className={panelClass()}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Accounting Control Events</h3>
        <button className="btn-secondary px-2 py-1 text-2xs" onClick={() => void run(async () => setControlEvents(await commercialApi.listAccountingControlEvents(100)))}><RefreshCw size={12} className="inline mr-1" />Refresh</button>
      </div>
      {isMobileLayout ? (
        <div className="space-y-2 max-h-[460px] overflow-y-auto">
          {controlEvents.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-400">No control events.</div>
          ) : (
            controlEvents.map((e: any) => (
              <MobileRecordCard
                key={e.id}
                title={e.event_type || e.eventType}
                subtitle={`${String(e.created_at || e.createdAt || '').slice(0, 19).replace('T', ' ')} · ${e.actor_username || e.actorUsername || '-'}`}
                fields={[
                  { label: 'Entity', value: `${e.entity_type || e.entityType} #${e.entity_id || e.entityId || '-'}`, mono: true },
                  ...(e.note || e.reason ? [{ label: 'Note', value: e.note || e.reason, fullWidth: true }] : []),
                ]}
              />
            ))
          )}
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-auto max-h-[420px]">
            <table className="data-table data-table-compact">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th>Time</th>
                  <th>Type</th>
                  <th>Entity</th>
                  <th>Actor</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {controlEvents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-400">No control events.</td>
                  </tr>
                ) : (
                  controlEvents.map((e: any) => (
                    <tr key={e.id}>
                      <td className="font-mono text-2xs whitespace-nowrap">{String(e.created_at || e.createdAt || '').slice(0, 19).replace('T', ' ')}</td>
                      <td>{e.event_type || e.eventType}</td>
                      <td className="font-mono">{e.entity_type || e.entityType} #{e.entity_id || e.entityId || '-'}</td>
                      <td>{e.actor_username || e.actorUsername || '-'}</td>
                      <td className="text-slate-500">{e.note || e.reason || '-'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );

  const renderAlerts = () => (
    <div className="space-y-3">
      {!alerts && <p className="text-xs text-slate-500">Loading alerts…</p>}
      {alerts && alerts.alerts.length === 0 && (
        <div className={panelClass()}>
          <p className="text-sm font-semibold text-emerald-600">No active alerts.</p>
        </div>
      )}
      {alerts?.alerts.map(a => (
        <div key={a.key} className={panelClass()}>
          <div className="flex items-start gap-3">
            {a.severity === 'critical' ? (
              <XCircle className="mt-0.5 text-rose-500" size={20} />
            ) : a.severity === 'warning' ? (
              <AlertTriangle className="mt-0.5 text-amber-500" size={20} />
            ) : (
              <Bell className="mt-0.5 text-blue-500" size={20} />
            )}
            <div>
              <p className="text-sm font-bold text-slate-900 dark:text-white">{a.title}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {a.count !== undefined ? `${a.count} item(s)` : ''}
                {a.amount ? ` · ${Number(a.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}
                {a.detail ? ` · ${a.detail}` : ''}
              </p>
              {Array.isArray(a.items) && a.items.length > 0 && (
                <pre className="mt-2 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-2xs text-slate-600 dark:bg-slate-950 dark:text-slate-300">
                  {JSON.stringify(a.items, null, 2)}
                </pre>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PageHeader
          title="Finance Controls & Reporting"
          subtitle="Maker-checker approvals, period close evidence, operational reports, scheduled delivery, and alerts."
          icon={<FileText className="h-5 w-5" />}
        />
        <div className="flex items-center gap-2">
          {loading && <RefreshCw className="animate-spin text-slate-400" size={16} />}
          <span className="text-2xs text-slate-500">Company-scoped · server-enforced</span>
          <button
            type="button"
            onClick={() => openSettingsDestination('approvals_workflows')}
            className="btn btn-secondary btn-sm whitespace-nowrap shrink-0"
          >
            <Settings className="h-3.5 w-3.5" />
            Configure in Master Settings Centre
          </button>
        </div>
      </div>

      <div className="mb-4">
        <Tabs
          tabs={TABS.map(t => ({ id: t.key, label: t.label, icon: t.icon ? React.createElement(t.icon, { size: 14 }) : undefined }))}
          value={activeTab}
          onChange={setActiveTab}
        />
      </div>

      {error && (
        <div className="mb-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {activeTab === 'approvals' && renderApprovals()}
      {activeTab === 'periods' && renderPeriods()}
      {activeTab === 'reports' && renderReports()}
      {activeTab === 'schedules' && renderSchedules()}
      {activeTab === 'alerts' && renderAlerts()}
      {activeTab === 'expenses' && renderExpenses()}
      {activeTab === 'accountingControls' && renderAccountingControls()}
      <ModalShell
        open={Boolean(editingSchedule)}
        onClose={() => setEditingSchedule(null)}
        size="md"
        titleId="edit-schedule-title"
      >
        <ModalHeader
          titleId="edit-schedule-title"
          title="Edit Report Schedule"
          subtitle={editingSchedule?.name}
          icon={<CalendarClock className="h-4 w-4" />}
          tone="brand"
          onClose={() => setEditingSchedule(null)}
        />
        {editingSchedule && (
          <div className="flex min-h-0 flex-1 flex-col">
            <ModalBody className="space-y-3 text-body">
              <div>
                <label htmlFor="schedule-name" className="app-label">Schedule name</label>
                <input
                  id="schedule-name"
                  className="app-input"
                  value={editScheduleName}
                  onChange={e => setEditScheduleName(e.target.value)}
                  placeholder="Name"
                />
              </div>
              <div>
                <label htmlFor="schedule-frequency" className="app-label">Frequency</label>
                <select
                  id="schedule-frequency"
                  className="app-input"
                  value={editScheduleFreq}
                  onChange={e => setEditScheduleFreq(e.target.value)}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                </select>
              </div>
              <div>
                <label htmlFor="schedule-day" className="app-label">Day of month</label>
                <input
                  id="schedule-day"
                  className="app-input font-mono"
                  value={editScheduleDay}
                  onChange={e => setEditScheduleDay(e.target.value)}
                  placeholder="1–28"
                />
              </div>
              <div>
                <label htmlFor="schedule-recipients" className="app-label">Recipients</label>
                <input
                  id="schedule-recipients"
                  className="app-input"
                  value={editScheduleRecipients}
                  onChange={e => setEditScheduleRecipients(e.target.value)}
                  placeholder="Comma-separated email addresses"
                />
              </div>
            </ModalBody>
            <ModalFooter
              left={<span className="modal-status">Recipients receive the report automatically</span>}
              right={
                <div className="flex w-full min-[600px]:w-auto items-center gap-2.5">
                  <Button
                    variant="secondary"
                    onClick={() => setEditingSchedule(null)}
                    className="flex-1 min-[600px]:flex-initial"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    className="flex-1 min-[600px]:flex-initial"
                    onClick={() =>
                      void run(async () => {
                        await financeControlsApi.updateSchedule(editingSchedule.id, {
                          name: editScheduleName.trim(),
                          frequency: editScheduleFreq as any,
                          dayOfMonth: Number(editScheduleDay) || 1,
                          recipients: editScheduleRecipients.split(',').map(s => s.trim()).filter(Boolean),
                        });
                        setEditingSchedule(null);
                        const data = await financeControlsApi.listSchedules();
                        setSchedules(data.schedules);
                        setNotice('Schedule updated.');
                      })
                    }
                  >
                    Save Schedule
                  </Button>
                </div>
              }
            />
          </div>
        )}
      </ModalShell>
      {/* New Expense Claim Modal */}
      <ModalShell
        open={isNewClaimOpen}
        onClose={() => setIsNewClaimOpen(false)}
        size="lg"
        titleId="new-expense-claim-title"
      >
        <ModalHeader
          titleId="new-expense-claim-title"
          title="New Expense Claim"
          subtitle="Record an out-of-pocket staff expense claim for approval and reimbursement"
          icon={<Receipt className="h-4 w-4" />}
          tone="brand"
          onClose={() => setIsNewClaimOpen(false)}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsedAmt = parseFloat(newClaimAmount);
            if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
              setError('Please enter a claim amount greater than zero.');
              return;
            }
            void run(async () => {
              const created = await commercialApi.createExpenseClaim({
                claimantName: newClaimantName.trim() || user?.username || 'Staff',
                claimDate: newClaimDate,
                category: newClaimCategory,
                expenseAccountId: newClaimAccountId ? Number(newClaimAccountId) : undefined,
                amount: parsedAmt,
                description: newClaimDescription.trim(),
                notes: newClaimNotes.trim() || undefined,
              });
              setIsNewClaimOpen(false);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              setNotice(`Expense claim ${created.claimNumber} created as draft.`);
            });
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <ModalBody className="space-y-4">
            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
              <FormField label="Claimant Name" required>
                <input
                  type="text"
                  value={newClaimantName}
                  onChange={e => setNewClaimantName(e.target.value)}
                  className="app-input"
                  placeholder="Employee name"
                  required
                />
              </FormField>
              <FormField label="Claim Date" required>
                <input
                  type="date"
                  value={newClaimDate}
                  onChange={e => setNewClaimDate(e.target.value)}
                  className="app-input font-mono"
                  required
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
              <FormField label="Category" required>
                <select
                  value={newClaimCategory}
                  onChange={e => setNewClaimCategory(e.target.value)}
                  className="app-input"
                >
                  <option value="general">General Operating</option>
                  <option value="travel">Travel &amp; Fuel</option>
                  <option value="supplies">Office &amp; Print Supplies</option>
                  <option value="courier">Courier &amp; Delivery</option>
                  <option value="utilities">Utilities &amp; Telecom</option>
                  <option value="maintenance">Press Maintenance</option>
                  <option value="meals">Staff Meals</option>
                </select>
              </FormField>
              <FormField label="Expense Account (GL)" required>
                <select
                  value={newClaimAccountId}
                  onChange={e => setNewClaimAccountId(e.target.value)}
                  className="app-input"
                  required
                >
                  {expenseAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
            <FormField label={`Amount (${currency})`} required>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={newClaimAmount}
                onChange={e => setNewClaimAmount(e.target.value)}
                className="app-input font-mono tabular-nums"
                placeholder="0.00"
                required
              />
            </FormField>
            <FormField label="Description" required>
              <input
                type="text"
                value={newClaimDescription}
                onChange={e => setNewClaimDescription(e.target.value)}
                className="app-input"
                placeholder="e.g. Emergency toner purchase or delivery fuel"
                required
              />
            </FormField>
            <FormField label="Notes (optional)">
              <textarea
                rows={2}
                value={newClaimNotes}
                onChange={e => setNewClaimNotes(e.target.value)}
                className="app-input"
                placeholder="Receipt reference or approval context"
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setIsNewClaimOpen(false)}
            submitLabel="Save Draft Claim"
            disabled={loading}
            busy={loading}
            tone="brand"
          />
        </form>
      </ModalShell>

      {/* Reimburse Expense Claim Modal */}
      <ModalShell
        open={Boolean(reimburseTarget)}
        onClose={() => setReimburseTarget(null)}
        size="md"
        titleId="reimburse-claim-title"
      >
        <ModalHeader
          titleId="reimburse-claim-title"
          title={`Reimburse ${reimburseTarget?.claimNumber || reimburseTarget?.claim_number || 'Expense Claim'}`}
          subtitle={
            reimburseTarget
              ? `${reimburseTarget.claimantName || reimburseTarget.claimant_name || 'Employee'} · ${formatCurrency(Number(reimburseTarget.amount ?? 0), reimburseTarget.currencyCode || currency)}`
              : undefined
          }
          icon={<Banknote className="h-4 w-4" />}
          tone="emerald"
          onClose={() => setReimburseTarget(null)}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!reimburseTarget || !reimburseBankGlId || !reimburseExpenseAcctId) return;
            const claimId = Number(reimburseTarget.id);
            void run(async () => {
              await commercialApi.reimburseExpenseClaim(claimId, {
                bankAccountId: Number(reimburseBankGlId),
                expenseAccountId: Number(reimburseExpenseAcctId),
                paymentDate: reimburseDate,
                method: reimburseMethod,
                reference: reimburseRef.trim() || undefined,
                idempotencyKey: `reimburse-${claimId}-${Date.now()}`,
              });
              setReimburseTarget(null);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              if (expenseOpenId === claimId) {
                await openExpenseWorkspace(claimId, true);
              }
              setNotice('Expense claim reimbursed and synced to General Ledger & Check Register.');
            });
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <ModalBody className="space-y-4">
            <FormField label="Payment Method" required>
              <FinancialAccountSelector
                accounts={bankAccounts}
                value={reimburseBankGlId}
                onChange={val => {
                  setReimburseBankGlId(val);
                  const acct = bankAccounts.find(b => String(b.glAccountId) === val);
                  const cat = acct
                    ? classifyFinancialAccountCategory({
                        code: acct.accountCode,
                        name: acct.accountName,
                        accountType: acct.accountType,
                        detailType: acct.detailType,
                        bankKind: acct.bankKind,
                        accountCategory: acct.accountCategory,
                      })
                    : null;
                  if (cat === 'cash' || cat === 'undeposited') setReimburseMethod('cash');
                  else if (cat === 'mobile_money') setReimburseMethod('mobile_money');
                  else setReimburseMethod('bank_transfer');
                }}
                includeCreditCard
                className="app-input"
                ariaLabel="Payment Method"
                required
              />
            </FormField>
            <FormField label="Debit Expense Account (GL)" required>
              <select
                value={reimburseExpenseAcctId}
                onChange={e => setReimburseExpenseAcctId(e.target.value)}
                className="app-input"
                required
              >
                {expenseAccounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
            </FormField>
            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
              <FormField label="Payment Date" required>
                <input
                  type="date"
                  value={reimburseDate}
                  onChange={e => setReimburseDate(e.target.value)}
                  className="app-input font-mono"
                  required
                />
              </FormField>
              <FormField label="Payment Reference">
                <input
                  type="text"
                  value={reimburseRef}
                  onChange={e => setReimburseRef(e.target.value)}
                  className="app-input font-mono"
                  placeholder="Voucher / transfer reference"
                />
              </FormField>
            </div>
          </ModalBody>
          <ModalFooter
            onCancel={() => setReimburseTarget(null)}
            submitLabel="Post Reimbursement"
            disabled={loading || !reimburseBankGlId || !reimburseExpenseAcctId}
            busy={loading}
            tone="emerald"
          />
        </form>
      </ModalShell>
    </div>
  );
};