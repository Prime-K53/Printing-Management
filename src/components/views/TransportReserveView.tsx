import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  History,
  Paperclip,
  Percent,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  ShieldAlert,
  Tag,
  Truck,
  Upload,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import {
  Button,
  DataTableShell,
  EmptyState,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  MetricTile,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  Panel,
  Select,
  StatusBadge,
  Tabs,
  Textarea,
  type TabOption,
  type Tone,
} from '../common/ui';
import { appDialog } from '../../design-system';
import { formatCurrency } from '../../utils/currency';
import {
  transportReserveApi,
  type CreateTransportExpenseInput,
  type TransportExpenseCategoryRecord,
  type TransportExpenseLinkOptions,
  type TransportExpenseRecord,
  type TransportLedgerTxnType,
  type TransportReserveDashboardResponse,
  type TransportReserveLedgerRecord,
  type TransportReserveMonthlyPoint,
  type TransportReserveRateHistoryRecord,
  type TransportReserveReportType,
  type TransportReserveSettingsRecord,
} from '../../services/transportReserveApi';
import { exportTransportReserveReportPdf } from '../../pdf/transportReservePdf';

type MainTab = 'dashboard' | 'ledger' | 'expenses' | 'reports' | 'settings';

const TXN_TYPE_LABELS: Record<TransportLedgerTxnType, string> = {
  sales_contribution: 'Sales Contribution',
  transport_expense: 'Transport Expense',
  invoice_reversal: 'Invoice Reversal',
  credit_memo_reversal: 'Credit Memo Reversal',
  manual_addition: 'Manual Addition',
  manual_adjustment: 'Manual Adjustment',
};

const TXN_TYPE_TONE: Record<TransportLedgerTxnType, Tone> = {
  sales_contribution: 'success',
  transport_expense: 'warning',
  invoice_reversal: 'danger',
  credit_memo_reversal: 'danger',
  manual_addition: 'info',
  manual_adjustment: 'purple',
};

const EXPENSE_STATUS_TONE: Record<'pending' | 'approved' | 'rejected', Tone> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
};

const REPORT_CARDS: ReadonlyArray<{
  id: TransportReserveReportType;
  label: string;
  description: string;
}> = [
  {
    id: 'fund-statement',
    label: 'Fund Statement',
    description: 'Complete ledger activity with running balance, source references, and totals.',
  },
  {
    id: 'monthly-summary',
    label: 'Monthly Summary',
    description: 'Month-by-month sales contributions, reversals, manual entries, and spend.',
  },
  {
    id: 'expense-details',
    label: 'Expense Details',
    description: 'Filtered transport expense records, approval status, categories, and linked docs.',
  },
  {
    id: 'sales-contributions',
    label: 'Sales Contributions',
    description: 'Invoice-by-invoice reserve calculations and proportional reversals.',
  },
];

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/* ---------------------------------------------------------------------------
   SVG Monthly Reserve Cashflow Chart (Responsive, Theme-aware)
   --------------------------------------------------------------------------- */

const MonthlyReserveTrendChart: React.FC<{
  points: TransportReserveMonthlyPoint[];
  currency: string;
}> = ({ points, currency }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!points || points.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-500 dark:border-white/10 dark:text-slate-400">
        No monthly ledger movements recorded yet.
      </div>
    );
  }

  const maxVal = Math.max(
    ...points.map(p => Math.max(p.netContributions + Math.max(0, p.manualAdditions), p.expenses, 0)),
    100
  ) * 1.15;

  const width = 600;
  const height = 210;
  const padLeft = 56;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const groupW = plotW / points.length;
  const barW = Math.max(6, Math.min(18, groupW * 0.28));
  const yFor = (val: number) => padTop + plotH - (Math.max(0, val) / maxVal) * plotH;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-4 text-2xs font-medium text-slate-600 dark:text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-xs bg-emerald-500" />
            <span>Net Sales Contributions</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-xs bg-amber-500" />
            <span>Approved Expenses</span>
          </span>
        </div>
        <div className="min-h-4 font-mono text-2xs tabular-nums text-slate-600 dark:text-slate-300">
          {hoverIdx !== null && points[hoverIdx] ? (
            <span>
              <strong>{points[hoverIdx].month}:</strong> In{' '}
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                {formatCurrency(points[hoverIdx].netContributions, currency)}
              </span>{' '}
              · Out{' '}
              <span className="font-semibold text-amber-600 dark:text-amber-400">
                {formatCurrency(points[hoverIdx].expenses, currency)}
              </span>
            </span>
          ) : (
            <span className="text-slate-400">Hover a month to inspect totals</span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-52 overflow-visible select-none"
        role="img"
        aria-label="Monthly transport reserve contributions versus approved expenses"
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t, idx) => {
          const val = maxVal * t;
          const y = yFor(val);
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.1}
                strokeDasharray="3 3"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[9px] font-mono"
              >
                {val >= 1000 ? `${Math.round(val / 1000)}k` : Math.round(val)}
              </text>
            </g>
          );
        })}

        {points.map((pt, i) => {
          const gx = padLeft + i * groupW + groupW / 2;
          const inY = yFor(Math.max(0, pt.netContributions));
          const expY = yFor(pt.expenses);
          const baseY = yFor(0);
          return (
            <g
              key={pt.month}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={gx - barW - 2}
                y={inY}
                width={barW}
                height={Math.max(2, baseY - inY)}
                rx={2}
                className="fill-emerald-500/90 hover:fill-emerald-500 transition-colors"
              />
              <rect
                x={gx + 2}
                y={expY}
                width={barW}
                height={Math.max(2, baseY - expY)}
                rx={2}
                className="fill-amber-500/90 hover:fill-amber-500 transition-colors"
              />
              <text
                x={gx}
                y={height - 8}
                textAnchor="middle"
                className="fill-slate-500 text-[9px] font-mono dark:fill-slate-400"
              >
                {pt.month}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* ---------------------------------------------------------------------------
   Main View Component
   --------------------------------------------------------------------------- */

export const TransportReserveView: React.FC = () => {
  const { user, hasPermission } = useAuth();
  const { companyProfile, triggerShortcutNotice } = useAccounting();

  const canWrite = hasPermission('transport_reserve:write');
  const canApprove = hasPermission('transport_reserve:approve');
  const canManage = hasPermission('transport_reserve:manage');
  const canUpload = hasPermission('attachments:write');

  const [activeTab, setActiveTab] = useState<MainTab>('dashboard');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Core state
  const [dashboard, setDashboard] = useState<TransportReserveDashboardResponse | null>(null);
  const [categories, setCategories] = useState<TransportExpenseCategoryRecord[]>([]);
  const [linkOptions, setLinkOptions] = useState<TransportExpenseLinkOptions | null>(null);

  // Settings state
  const [settingsData, setSettingsData] = useState<{
    settings: TransportReserveSettingsRecord;
    history: TransportReserveRateHistoryRecord[];
  } | null>(null);
  const [rateInput, setRateInput] = useState('');
  const [effectiveDateInput, setEffectiveDateInput] = useState(todayIso);
  const [rateNotesInput, setRateNotesInput] = useState('');
  const [savingRate, setSavingRate] = useState(false);

  // Category modal state
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<TransportExpenseCategoryRecord | null>(null);
  const [catNameInput, setCatNameInput] = useState('');
  const [catDescInput, setCatDescInput] = useState('');
  const [savingCategory, setSavingCategory] = useState(false);

  // Ledger state
  const [ledgerRows, setLedgerRows] = useState<TransportReserveLedgerRecord[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerOffset, setLedgerOffset] = useState(0);
  const [ledgerFilters, setLedgerFilters] = useState({
    startDate: '',
    endDate: '',
    txnType: '',
    direction: '',
    search: '',
  });
  const [loadingLedger, setLoadingLedger] = useState(false);

  // Expenses state
  const [expenseRows, setExpenseRows] = useState<TransportExpenseRecord[]>([]);
  const [expenseTotal, setExpenseTotal] = useState(0);
  const [expenseTotals, setExpenseTotals] = useState({
    pendingAmount: 0,
    approvedAmount: 0,
    rejectedAmount: 0,
  });
  const [expenseOffset, setExpenseOffset] = useState(0);
  const [expenseFilters, setExpenseFilters] = useState({
    status: 'all',
    categoryId: '',
    startDate: '',
    endDate: '',
    search: '',
  });
  const [loadingExpenses, setLoadingExpenses] = useState(false);

  // Record / Edit Expense modal state
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<TransportExpenseRecord | null>(null);
  const [expenseForm, setExpenseForm] = useState({
    expenseDate: todayIso(),
    categoryId: '',
    amount: '',
    description: '',
    vendorId: '',
    transporterName: '',
    purchaseOrderId: '',
    billId: '',
    salesOrderId: '',
    deliveryNoteId: '',
    referenceNumber: '',
    notes: '',
  });
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [savingExpense, setSavingExpense] = useState(false);

  // Expense Detail & Attachments modal
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [detailData, setDetailData] = useState<{
    expense: TransportExpenseRecord;
    attachments: any[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [uploadingDetailFile, setUploadingDetailFile] = useState(false);

  // Reject Expense modal
  const [rejectTarget, setRejectTarget] = useState<TransportExpenseRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [actionBusyId, setActionBusyId] = useState<number | null>(null);

  // Manual Adjustment modal
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualForm, setManualForm] = useState<{
    entryType: 'manual_addition' | 'manual_adjustment';
    direction: 'credit' | 'debit';
    amount: string;
    txnDate: string;
    reason: string;
    sourceReference: string;
  }>({
    entryType: 'manual_addition',
    direction: 'credit',
    amount: '',
    txnDate: todayIso(),
    reason: '',
    sourceReference: '',
  });
  const [savingManual, setSavingManual] = useState(false);

  // Reports state
  const [reportType, setReportType] = useState<TransportReserveReportType>('fund-statement');
  const [reportFilters, setReportFilters] = useState({
    startDate: '',
    endDate: '',
    search: '',
    categoryId: '',
    status: 'all',
    txnType: '',
  });
  const [reportData, setReportData] = useState<any | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const currency = dashboard?.currency || companyProfile.currency || 'MWK';

  const loadCore = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [dash, cats, settingsRes, links] = await Promise.all([
        transportReserveApi.getDashboard(),
        transportReserveApi.listCategories(true),
        transportReserveApi.getSettings(),
        transportReserveApi.getLinkOptions(),
      ]);
      setDashboard(dash);
      setCategories(cats.categories);
      setSettingsData(settingsRes);
      setRateInput(String(settingsRes.settings.reservePercentage));
      setLinkOptions(links);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load Transport Reserve workspace');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLedger = useCallback(async (offset = ledgerOffset) => {
    setLoadingLedger(true);
    try {
      const res = await transportReserveApi.listLedger({
        startDate: ledgerFilters.startDate || undefined,
        endDate: ledgerFilters.endDate || undefined,
        txnType: ledgerFilters.txnType || undefined,
        direction: ledgerFilters.direction || undefined,
        search: ledgerFilters.search || undefined,
        limit: 25,
        offset,
      });
      setLedgerRows(res.entries);
      setLedgerTotal(res.pagination.total);
      setLedgerOffset(offset);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load fund ledger', 'error');
    } finally {
      setLoadingLedger(false);
    }
  }, [ledgerFilters, ledgerOffset, triggerShortcutNotice]);

  const loadExpenses = useCallback(async (offset = expenseOffset) => {
    setLoadingExpenses(true);
    try {
      const res = await transportReserveApi.listExpenses({
        status: expenseFilters.status !== 'all' ? expenseFilters.status : undefined,
        categoryId: expenseFilters.categoryId ? Number(expenseFilters.categoryId) : undefined,
        startDate: expenseFilters.startDate || undefined,
        endDate: expenseFilters.endDate || undefined,
        search: expenseFilters.search || undefined,
        limit: 25,
        offset,
      });
      setExpenseRows(res.expenses);
      setExpenseTotal(res.pagination.total);
      setExpenseTotals(res.totals);
      setExpenseOffset(offset);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load transport expenses', 'error');
    } finally {
      setLoadingExpenses(false);
    }
  }, [expenseFilters, expenseOffset, triggerShortcutNotice]);

  const loadReport = useCallback(async () => {
    setLoadingReport(true);
    try {
      const res = await transportReserveApi.getReport(reportType, {
        startDate: reportFilters.startDate || undefined,
        endDate: reportFilters.endDate || undefined,
        search: reportFilters.search || undefined,
        categoryId: reportFilters.categoryId ? Number(reportFilters.categoryId) : undefined,
        status: reportFilters.status !== 'all' ? reportFilters.status : undefined,
        txnType: reportFilters.txnType || undefined,
        limit: 100,
        offset: 0,
      });
      setReportData(res);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load report', 'error');
    } finally {
      setLoadingReport(false);
    }
  }, [reportType, reportFilters, triggerShortcutNotice]);

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  useEffect(() => {
    if (activeTab === 'ledger') void loadLedger(0);
    if (activeTab === 'expenses') void loadExpenses(0);
    if (activeTab === 'reports') void loadReport();
  }, [activeTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshAll = useCallback(async () => {
    await loadCore();
    if (activeTab === 'ledger') await loadLedger(ledgerOffset);
    if (activeTab === 'expenses') await loadExpenses(expenseOffset);
    if (activeTab === 'reports') await loadReport();
  }, [activeTab, expenseOffset, ledgerOffset, loadCore, loadExpenses, loadLedger, loadReport]);

  const openCreateExpenseModal = () => {
    const firstActive = categories.find(c => c.isActive);
    setEditingExpense(null);
    setExpenseForm({
      expenseDate: todayIso(),
      categoryId: firstActive ? String(firstActive.id) : '',
      amount: '',
      description: '',
      vendorId: '',
      transporterName: '',
      purchaseOrderId: '',
      billId: '',
      salesOrderId: '',
      deliveryNoteId: '',
      referenceNumber: '',
      notes: '',
    });
    setPendingUploadFile(null);
    setExpenseModalOpen(true);
  };

  const openEditExpenseModal = (exp: TransportExpenseRecord) => {
    setEditingExpense(exp);
    setExpenseForm({
      expenseDate: exp.expenseDate,
      categoryId: String(exp.categoryId),
      amount: String(exp.amount),
      description: exp.description,
      vendorId: exp.vendorId ? String(exp.vendorId) : '',
      transporterName: exp.transporterName || '',
      purchaseOrderId: exp.purchaseOrderId ? String(exp.purchaseOrderId) : '',
      billId: exp.billId ? String(exp.billId) : '',
      salesOrderId: exp.salesOrderId ? String(exp.salesOrderId) : '',
      deliveryNoteId: exp.deliveryNoteId ? String(exp.deliveryNoteId) : '',
      referenceNumber: exp.referenceNumber || '',
      notes: exp.notes || '',
    });
    setPendingUploadFile(null);
    setExpenseModalOpen(true);
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expenseForm.categoryId) {
      triggerShortcutNotice('Select a transport expense category', 'warning');
      return;
    }
    const payload: CreateTransportExpenseInput = {
      expenseDate: expenseForm.expenseDate,
      categoryId: Number(expenseForm.categoryId),
      amount: expenseForm.amount,
      description: expenseForm.description.trim(),
      vendorId: expenseForm.vendorId ? Number(expenseForm.vendorId) : null,
      transporterName: expenseForm.transporterName.trim() || null,
      purchaseOrderId: expenseForm.purchaseOrderId ? Number(expenseForm.purchaseOrderId) : null,
      billId: expenseForm.billId ? Number(expenseForm.billId) : null,
      salesOrderId: expenseForm.salesOrderId ? Number(expenseForm.salesOrderId) : null,
      deliveryNoteId: expenseForm.deliveryNoteId ? Number(expenseForm.deliveryNoteId) : null,
      referenceNumber: expenseForm.referenceNumber.trim() || null,
      notes: expenseForm.notes.trim() || null,
    };

    setSavingExpense(true);
    try {
      let saved: TransportExpenseRecord;
      if (editingExpense) {
        const res = await transportReserveApi.updateExpense(editingExpense.id, payload);
        saved = res.expense;
      } else {
        const res = await transportReserveApi.createExpense(payload);
        saved = res.expense;
      }

      if (pendingUploadFile && canUpload) {
        try {
          await transportReserveApi.uploadExpenseAttachment(saved.id, pendingUploadFile);
        } catch (upErr: any) {
          triggerShortcutNotice(
            `Expense ${saved.expenseNumber} saved, but attachment upload failed: ${upErr?.message || 'Error'}`,
            'warning'
          );
        }
      }

      triggerShortcutNotice(
        editingExpense
          ? `Transport expense ${saved.expenseNumber} updated.`
          : `Transport expense ${saved.expenseNumber} submitted for approval.`,
        'success'
      );
      setExpenseModalOpen(false);
      await refreshAll();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save transport expense', 'error');
    } finally {
      setSavingExpense(false);
    }
  };

  const openExpenseDetails = async (expenseId: number) => {
    setDetailModalOpen(true);
    setDetailLoading(true);
    try {
      const res = await transportReserveApi.getExpense(expenseId);
      setDetailData(res);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load expense details', 'error');
      setDetailModalOpen(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleUploadInDetail = async (file: File) => {
    if (!detailData) return;
    setUploadingDetailFile(true);
    try {
      await transportReserveApi.uploadExpenseAttachment(detailData.expense.id, file);
      const updated = await transportReserveApi.getExpense(detailData.expense.id);
      setDetailData(updated);
      triggerShortcutNotice(`Attached "${file.name}" to ${detailData.expense.expenseNumber}`, 'success');
      await refreshAll();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to upload attachment', 'error');
    } finally {
      setUploadingDetailFile(false);
    }
  };

  const handleApproveExpense = async (exp: TransportExpenseRecord) => {
    const curBalance = dashboard?.summary.availableBalance ?? 0;
    const projectedBalance = curBalance - exp.amount;
    const willShortfall = projectedBalance < 0;

    const confirmed = await appDialog.confirm({
      title: `Approve ${exp.expenseNumber}?`,
      message: willShortfall
        ? `Approving ${formatCurrency(exp.amount, currency)} exceeds the current available balance (${formatCurrency(curBalance, currency)}) and will put the Transport Reserve Fund into a shortfall of ${formatCurrency(Math.abs(projectedBalance), currency)}. Proceed with approval?`
        : `Approve ${exp.expenseNumber} for ${formatCurrency(exp.amount, currency)}? This will immediately deduct the amount from the Transport Reserve Fund.`,
      confirmLabel: willShortfall ? 'Approve With Shortfall' : 'Approve Expense',
      destructive: willShortfall,
      tone: willShortfall ? 'rose' : 'emerald',
    });
    if (!confirmed) return;

    setActionBusyId(exp.id);
    try {
      const res = await transportReserveApi.approveExpense(exp.id);
      triggerShortcutNotice(
        res.isShortfall
          ? `${exp.expenseNumber} approved. Fund is now in shortfall (${formatCurrency(res.shortfallAmount, currency)}).`
          : `${exp.expenseNumber} approved and deducted from fund.`,
        res.isShortfall ? 'warning' : 'success'
      );
      if (detailData?.expense.id === exp.id) {
        const refreshed = await transportReserveApi.getExpense(exp.id);
        setDetailData(refreshed);
      }
      await refreshAll();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to approve expense', 'error');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setActionBusyId(rejectTarget.id);
    try {
      await transportReserveApi.rejectExpense(rejectTarget.id, rejectReason.trim() || 'Rejected by administrator');
      triggerShortcutNotice(`Expense ${rejectTarget.expenseNumber} rejected.`, 'info');
      setRejectTarget(null);
      setRejectReason('');
      if (detailData?.expense.id === rejectTarget.id) {
        const refreshed = await transportReserveApi.getExpense(rejectTarget.id);
        setDetailData(refreshed);
      }
      await refreshAll();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to reject expense', 'error');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSaveManualAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingManual(true);
    try {
      const res = await transportReserveApi.recordManualAdjustment({
        entryType: manualForm.entryType,
        direction: manualForm.entryType === 'manual_addition' ? 'credit' : manualForm.direction,
        amount: manualForm.amount,
        txnDate: manualForm.txnDate,
        reason: manualForm.reason.trim(),
        sourceReference: manualForm.sourceReference.trim() || undefined,
      });
      triggerShortcutNotice(
        `Recorded ${res.entry.txnReference}. Available balance: ${formatCurrency(res.availableBalance, currency)}`,
        'success'
      );
      setManualModalOpen(false);
      setManualForm({
        entryType: 'manual_addition',
        direction: 'credit',
        amount: '',
        txnDate: todayIso(),
        reason: '',
        sourceReference: '',
      });
      await refreshAll();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to record manual fund entry', 'error');
    } finally {
      setSavingManual(false);
    }
  };

  const handleSaveReserveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(rateInput);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      triggerShortcutNotice('Reserve percentage must be between 0 and 100.', 'warning');
      return;
    }

    const ok = await appDialog.confirm({
      title: `Set Transport Reserve Rate to ${num}%?`,
      message:
        'Changing the reserve percentage applies ONLY to new sales invoices created after this change. Previously created invoices and contributions will not be recalculated.',
      confirmLabel: 'Save New Percentage',
      tone: 'brand',
    });
    if (!ok) return;

    setSavingRate(true);
    try {
      const updated = await transportReserveApi.updateSettings({
        reservePercentage: rateInput,
        effectiveDate: effectiveDateInput,
        notes: rateNotesInput.trim() || undefined,
      });
      setSettingsData(updated);
      setRateNotesInput('');
      triggerShortcutNotice(`Reserve percentage updated to ${updated.settings.reservePercentage}%`, 'success');
      await loadCore();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update reserve percentage', 'error');
    } finally {
      setSavingRate(false);
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCategory(true);
    try {
      if (editingCategory) {
        await transportReserveApi.updateCategory(editingCategory.id, {
          name: catNameInput.trim(),
          description: catDescInput.trim() || null,
        });
        triggerShortcutNotice('Transport expense category updated.', 'success');
      } else {
        await transportReserveApi.createCategory({
          name: catNameInput.trim(),
          description: catDescInput.trim() || undefined,
        });
        triggerShortcutNotice('Transport expense category added.', 'success');
      }
      setCategoryModalOpen(false);
      await loadCore();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save category', 'error');
    } finally {
      setSavingCategory(false);
    }
  };

  const handleToggleCategoryActive = async (cat: TransportExpenseCategoryRecord) => {
    try {
      await transportReserveApi.updateCategory(cat.id, { isActive: !cat.isActive });
      triggerShortcutNotice(
        cat.isActive
          ? `Category "${cat.name}" deactivated (historical records preserved).`
          : `Category "${cat.name}" reactivated.`,
        'success'
      );
      await loadCore();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update category status', 'error');
    }
  };

  const handleExportExcel = async () => {
    setExportingExcel(true);
    try {
      await transportReserveApi.exportReportExcel(reportType, {
        startDate: reportFilters.startDate || undefined,
        endDate: reportFilters.endDate || undefined,
        search: reportFilters.search || undefined,
        categoryId: reportFilters.categoryId ? Number(reportFilters.categoryId) : undefined,
        status: reportFilters.status !== 'all' ? reportFilters.status : undefined,
        txnType: reportFilters.txnType || undefined,
      });
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to export Excel workbook', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  const handleExportPdf = async () => {
    if (!reportData) return;
    setExportingPdf(true);
    try {
      await exportTransportReserveReportPdf({
        reportType,
        companyName: companyProfile.name || 'Company',
        currency,
        startDate: reportFilters.startDate || undefined,
        endDate: reportFilters.endDate || undefined,
        reportData,
      });
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to generate PDF report', 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  const tabs: TabOption<MainTab>[] = useMemo(
    () => [
      { id: 'dashboard', label: 'Overview', icon: <Truck className="h-3.5 w-3.5" /> },
      { id: 'ledger', label: 'Fund Statement', icon: <Wallet className="h-3.5 w-3.5" /> },
      {
        id: 'expenses',
        label: 'Expenses & Approvals',
        icon: <Clock className="h-3.5 w-3.5" />,
        badge: dashboard?.summary.pendingApprovalCount ? dashboard.summary.pendingApprovalCount : undefined,
      },
      { id: 'reports', label: 'Reports & Exports', icon: <FileSpreadsheet className="h-3.5 w-3.5" /> },
      { id: 'settings', label: 'Reserve Settings', icon: <SettingsIcon className="h-3.5 w-3.5" /> },
    ],
    [dashboard?.summary.pendingApprovalCount]
  );

  const canEditExpense = (exp: TransportExpenseRecord) =>
    exp.status === 'pending' && canWrite && (canManage || (user?.id != null && exp.createdBy === user.id));

  if (loading && !dashboard) {
    return (
      <PageShell>
        <LoadingState message="Loading Transport Reserve & Allocation..." />
      </PageShell>
    );
  }

  if (errorMsg && !dashboard) {
    return (
      <PageShell>
        <ErrorState title="Could not load Transport Reserve" message={errorMsg} onRetry={loadCore} />
      </PageShell>
    );
  }

  const summary = dashboard?.summary;
  const activeSettings = dashboard?.settings;

  return (
    <PageShell>
      <PageHeader
        title="Transport Reserve & Allocation"
        subtitle="Reserve a configured percentage of sales excluding tax to fund approved internal and third-party transport expenses."
        icon={<Truck className="h-5 w-5" />}
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => void refreshAll()}
            >
              Refresh
            </Button>
            {canManage && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Wallet className="h-3.5 w-3.5" />}
                onClick={() => setManualModalOpen(true)}
              >
                Manual Fund Entry
              </Button>
            )}
            {canWrite && (
              <Button
                variant="primary"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={openCreateExpenseModal}
              >
                Record Transport Expense
              </Button>
            )}
          </>
        }
      />

      {summary?.isShortfall && (
        <InlineAlert
          tone="error"
          action={
            canManage ? (
              <Button variant="secondary" size="sm" onClick={() => setManualModalOpen(true)}>
                Record Manual Addition
              </Button>
            ) : undefined
          }
        >
          <strong>Transport Reserve Shortfall Detected:</strong> Approved transport expenses exceed accumulated reserves
          by <strong className="font-mono">{formatCurrency(summary.shortfallAmount, currency)}</strong>. Available
          balance is currently{' '}
          <strong className="font-mono">{formatCurrency(summary.availableBalance, currency)}</strong>.
        </InlineAlert>
      )}

      <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} ariaLabel="Transport Reserve Sections" />

      {/* =================================================================== */}
      {/* TAB 1: DASHBOARD OVERVIEW                                           */}
      {/* =================================================================== */}
      {activeTab === 'dashboard' && dashboard && summary && activeSettings && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <MetricTile
              label={summary.isShortfall ? 'Available Balance (Shortfall)' : 'Available Fund Balance'}
              value={
                <span className={summary.isShortfall ? 'text-rose-600 dark:text-rose-400' : ''}>
                  {formatCurrency(summary.availableBalance, currency)}
                </span>
              }
              hint={
                summary.isShortfall
                  ? `Shortfall of ${formatCurrency(summary.shortfallAmount, currency)}`
                  : 'Accumulated contributions less approved spend'
              }
              tone={summary.isShortfall ? 'rose' : 'emerald'}
              icon={<Wallet className="h-5 w-5" />}
            />
            <MetricTile
              label="Net Sales Contributions"
              value={formatCurrency(summary.netContributions, currency)}
              hint={
                summary.totalReversals > 0
                  ? `${formatCurrency(summary.totalContributions, currency)} gross − ${formatCurrency(summary.totalReversals, currency)} reversed`
                  : 'Calculated automatically on sales subtotal excl. tax'
              }
              tone="blue"
              icon={<ArrowUpRight className="h-5 w-5" />}
            />
            <MetricTile
              label="Approved Transport Spend"
              value={formatCurrency(summary.totalApprovedExpenses, currency)}
              hint={`${summary.approvedExpenseCount} approved expense${summary.approvedExpenseCount === 1 ? '' : 's'}`}
              tone="amber"
              icon={<ArrowDownRight className="h-5 w-5" />}
            />
            <MetricTile
              label="Awaiting Approval"
              value={formatCurrency(summary.pendingApprovalAmount, currency)}
              hint={`${summary.pendingApprovalCount} pending request${summary.pendingApprovalCount === 1 ? '' : 's'}`}
              tone={summary.pendingApprovalCount > 0 ? 'amber' : 'neutral'}
              icon={<Clock className="h-5 w-5" />}
            />
            <MetricTile
              label="Active Reserve Rate"
              value={`${activeSettings.reservePercentage}%`}
              hint={`Effective ${activeSettings.effectiveDate}`}
              tone="neutral"
              icon={<Percent className="h-5 w-5" />}
            />
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Panel
              className="lg:col-span-7"
              title="Monthly Contributions vs. Approved Expenses"
              description="Net sales reserve inflows compared against approved transport disbursements."
              icon={<FileSpreadsheet className="h-4 w-4" />}
            >
              <MonthlyReserveTrendChart points={dashboard.monthlyTrend} currency={currency} />
            </Panel>

            <Panel
              className="lg:col-span-5"
              title="Approved Spend by Category"
              description="Distribution of approved transport expenses across categories."
              icon={<Tag className="h-4 w-4" />}
            >
              {dashboard.categoryBreakdown.length === 0 ? (
                <div className="flex h-48 items-center justify-center text-xs text-slate-500 dark:text-slate-400">
                  No approved transport expenses recorded yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {dashboard.categoryBreakdown.map(cat => {
                    const maxCat = Math.max(...dashboard.categoryBreakdown.map(c => c.totalAmount), 1);
                    const pct = Math.max(4, Math.round((cat.totalAmount / maxCat) * 100));
                    return (
                      <div key={cat.categoryId} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-700 dark:text-slate-200 truncate pr-2">
                            {cat.categoryName}{' '}
                            <span className="text-2xs text-slate-400">({cat.count})</span>
                          </span>
                          <span className="font-mono font-semibold text-slate-900 dark:text-white shrink-0">
                            {formatCurrency(cat.totalAmount, currency)}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
                          <div
                            className="h-full rounded-full bg-brand-600 dark:bg-brand-400"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Panel
              className="lg:col-span-5"
              title="Pending Expense Approvals"
              description="Pending expenses do not reduce the available balance until approved."
              icon={<Clock className="h-4 w-4" />}
              actions={
                <Button variant="ghost" size="sm" onClick={() => setActiveTab('expenses')}>
                  View All
                </Button>
              }
            >
              {dashboard.pendingExpenses.length === 0 ? (
                <EmptyState
                  title="No pending expenses"
                  description="All submitted transport expenses have been reviewed."
                  icon={<CheckCircle2 className="h-5 w-5" />}
                />
              ) : (
                <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                  {dashboard.pendingExpenses.map(exp => (
                    <div key={exp.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void openExpenseDetails(exp.id)}
                            className="font-mono text-xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                          >
                            {exp.expenseNumber}
                          </button>
                          <StatusBadge tone="warning">Pending</StatusBadge>
                          <span className="text-2xs text-slate-500 dark:text-slate-400">{exp.expenseDate}</span>
                        </div>
                        <p className="mt-0.5 truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                          {exp.description}
                        </p>
                        <p className="text-2xs text-slate-500 dark:text-slate-400">
                          {exp.categoryName} · {exp.transporterName || exp.vendorName || 'Internal'} ·{' '}
                          {exp.createdByUsername || 'staff'}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                          {formatCurrency(exp.amount, currency)}
                        </span>
                        {canApprove && (
                          <div className="flex items-center gap-1">
                            <Button
                              variant="emerald"
                              size="sm"
                              loading={actionBusyId === exp.id}
                              onClick={() => void handleApproveExpense(exp)}
                            >
                              Approve
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={actionBusyId === exp.id}
                              onClick={() => {
                                setRejectTarget(exp);
                                setRejectReason('');
                              }}
                            >
                              Reject
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>

            <Panel
              className="lg:col-span-7"
              title="Recent Fund Ledger Transactions"
              description="Latest immutable contributions, reversals, manual entries, and approved disbursements."
              icon={<History className="h-4 w-4" />}
              actions={
                <Button variant="ghost" size="sm" onClick={() => setActiveTab('ledger')}>
                  Full Statement
                </Button>
              }
            >
              {dashboard.recentTransactions.length === 0 ? (
                <EmptyState
                  title="No ledger entries yet"
                  description="Create a sales invoice (with reserve % > 0) or record a manual addition to begin accumulating reserve funds."
                />
              ) : (
                <DataTableShell>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
                        <th className="py-2 pr-3">Ref</th>
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Description</th>
                        <th className="py-2 pr-3 text-right">Impact</th>
                        <th className="py-2 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {dashboard.recentTransactions.map(row => (
                        <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                          <td className="py-2.5 pr-3 font-mono font-semibold text-slate-700 dark:text-slate-300">
                            {row.txnReference}
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap text-slate-600 dark:text-slate-400">
                            {row.txnDate}
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap">
                            <StatusBadge tone={TXN_TYPE_TONE[row.txnType]}>
                              {TXN_TYPE_LABELS[row.txnType]}
                            </StatusBadge>
                          </td>
                          <td className="py-2.5 pr-3 max-w-xs truncate text-slate-700 dark:text-slate-300">
                            {row.description}
                          </td>
                          <td
                            className={`py-2.5 pr-3 text-right font-mono font-semibold whitespace-nowrap ${
                              row.direction === 'credit'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {row.direction === 'credit' ? '+' : '-'}
                            {formatCurrency(row.amount, currency)}
                          </td>
                          <td
                            className={`py-2.5 text-right font-mono font-bold whitespace-nowrap ${
                              row.runningBalance < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {formatCurrency(row.runningBalance, currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: FUND STATEMENT / LEDGER                                      */}
      {/* =================================================================== */}
      {activeTab === 'ledger' && (
        <div className="space-y-4">
          <Panel
            title="Transport Reserve Fund Statement"
            description="Authoritative, append-only transaction history showing every contribution, reversal, manual entry, and approved expense."
            icon={<Wallet className="h-4 w-4" />}
            actions={
              canManage ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setManualModalOpen(true)}
                >
                  Manual Addition / Adjustment
                </Button>
              ) : undefined
            }
          >
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <FormField label="From Date">
                <Input
                  type="date"
                  value={ledgerFilters.startDate}
                  onChange={e => setLedgerFilters(f => ({ ...f, startDate: e.target.value }))}
                />
              </FormField>
              <FormField label="To Date">
                <Input
                  type="date"
                  value={ledgerFilters.endDate}
                  onChange={e => setLedgerFilters(f => ({ ...f, endDate: e.target.value }))}
                />
              </FormField>
              <FormField label="Transaction Type">
                <Select
                  value={ledgerFilters.txnType}
                  onChange={e => setLedgerFilters(f => ({ ...f, txnType: e.target.value }))}
                >
                  <option value="">All Types</option>
                  <option value="sales_contribution">Sales Contribution</option>
                  <option value="transport_expense">Transport Expense</option>
                  <option value="invoice_reversal">Invoice Reversal</option>
                  <option value="credit_memo_reversal">Credit Memo Reversal</option>
                  <option value="manual_addition">Manual Addition</option>
                  <option value="manual_adjustment">Manual Adjustment</option>
                </Select>
              </FormField>
              <FormField label="Direction">
                <Select
                  value={ledgerFilters.direction}
                  onChange={e => setLedgerFilters(f => ({ ...f, direction: e.target.value }))}
                >
                  <option value="">All</option>
                  <option value="credit">Credits (+)</option>
                  <option value="debit">Debits (-)</option>
                </Select>
              </FormField>
              <FormField label="Search">
                <Input
                  placeholder="Ref, invoice, expense..."
                  value={ledgerFilters.search}
                  onChange={e => setLedgerFilters(f => ({ ...f, search: e.target.value }))}
                />
              </FormField>
              <div className="flex items-end gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Filter className="h-3.5 w-3.5" />}
                  onClick={() => void loadLedger(0)}
                >
                  Apply
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setLedgerFilters({ startDate: '', endDate: '', txnType: '', direction: '', search: '' });
                    setTimeout(() => void loadLedger(0), 0);
                  }}
                >
                  Reset
                </Button>
              </div>
            </div>

            {loadingLedger ? (
              <LoadingState message="Loading fund ledger..." />
            ) : ledgerRows.length === 0 ? (
              <EmptyState
                title="No ledger transactions found"
                description="No fund movements match your current filter criteria."
              />
            ) : (
              <>
                <DataTableShell>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
                        <th className="py-2.5 pr-3">Reference</th>
                        <th className="py-2.5 pr-3">Date</th>
                        <th className="py-2.5 pr-3">Type</th>
                        <th className="py-2.5 pr-3">Source Ref</th>
                        <th className="py-2.5 pr-3">Description</th>
                        <th className="py-2.5 pr-3 text-right">Rate %</th>
                        <th className="py-2.5 pr-3 text-right">Credit (+)</th>
                        <th className="py-2.5 pr-3 text-right">Debit (-)</th>
                        <th className="py-2.5 pr-3 text-right">Running Balance</th>
                        <th className="py-2.5">User</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {ledgerRows.map(row => (
                        <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                          <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                            {row.txnReference}
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap text-slate-600 dark:text-slate-400">
                            {row.txnDate}
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap">
                            <StatusBadge tone={TXN_TYPE_TONE[row.txnType]}>
                              {TXN_TYPE_LABELS[row.txnType]}
                            </StatusBadge>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-2xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {row.invoiceNumber || row.expenseNumber || row.creditNumber || row.sourceReference || '—'}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300">
                            <div>{row.description}</div>
                            {row.reason && (
                              <div className="text-2xs text-slate-500 dark:text-slate-400">
                                Reason: {row.reason}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono text-slate-600 dark:text-slate-400">
                            {row.ratePercent != null ? `${row.ratePercent}%` : '—'}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                            {row.direction === 'credit' ? formatCurrency(row.amount, currency) : '—'}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono font-semibold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                            {row.direction === 'debit' ? formatCurrency(row.amount, currency) : '—'}
                          </td>
                          <td
                            className={`py-2.5 pr-3 text-right font-mono font-bold whitespace-nowrap ${
                              row.runningBalance < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {formatCurrency(row.runningBalance, currency)}
                          </td>
                          <td className="py-2.5 text-2xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {row.createdByUsername || 'system'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    Showing {ledgerOffset + 1}–{Math.min(ledgerOffset + ledgerRows.length, ledgerTotal)} of{' '}
                    {ledgerTotal} ledger entries
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={ledgerOffset === 0}
                      onClick={() => void loadLedger(Math.max(0, ledgerOffset - 25))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={ledgerOffset + 25 >= ledgerTotal}
                      onClick={() => void loadLedger(ledgerOffset + 25)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              </>
            )}
          </Panel>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: TRANSPORT EXPENSES & APPROVALS                               */}
      {/* =================================================================== */}
      {activeTab === 'expenses' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <MetricTile
              label="Pending Approval"
              value={formatCurrency(expenseTotals.pendingAmount, currency)}
              tone="amber"
              icon={<Clock className="h-5 w-5" />}
            />
            <MetricTile
              label="Approved Expenses"
              value={formatCurrency(expenseTotals.approvedAmount, currency)}
              tone="emerald"
              icon={<CheckCircle2 className="h-5 w-5" />}
            />
            <MetricTile
              label="Rejected Expenses"
              value={formatCurrency(expenseTotals.rejectedAmount, currency)}
              tone="rose"
              icon={<XCircle className="h-5 w-5" />}
            />
          </div>

          <Panel
            title="Transport Expenses & Approval Queue"
            description="Record transport disbursements, attach supporting receipts, link POs/bills/sales orders/deliveries, and process Administrator approvals."
            icon={<Truck className="h-4 w-4" />}
            actions={
              canWrite ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={openCreateExpenseModal}
                >
                  Record Expense
                </Button>
              ) : undefined
            }
          >
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <FormField label="Status">
                <Select
                  value={expenseFilters.status}
                  onChange={e => setExpenseFilters(f => ({ ...f, status: e.target.value }))}
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending Approval</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </Select>
              </FormField>
              <FormField label="Category">
                <Select
                  value={expenseFilters.categoryId}
                  onChange={e => setExpenseFilters(f => ({ ...f, categoryId: e.target.value }))}
                >
                  <option value="">All Categories</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="From Date">
                <Input
                  type="date"
                  value={expenseFilters.startDate}
                  onChange={e => setExpenseFilters(f => ({ ...f, startDate: e.target.value }))}
                />
              </FormField>
              <FormField label="To Date">
                <Input
                  type="date"
                  value={expenseFilters.endDate}
                  onChange={e => setExpenseFilters(f => ({ ...f, endDate: e.target.value }))}
                />
              </FormField>
              <FormField label="Search">
                <Input
                  placeholder="Expense #, transporter, ref..."
                  value={expenseFilters.search}
                  onChange={e => setExpenseFilters(f => ({ ...f, search: e.target.value }))}
                />
              </FormField>
              <div className="flex items-end gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Search className="h-3.5 w-3.5" />}
                  onClick={() => void loadExpenses(0)}
                >
                  Filter
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setExpenseFilters({ status: 'all', categoryId: '', startDate: '', endDate: '', search: '' });
                    setTimeout(() => void loadExpenses(0), 0);
                  }}
                >
                  Reset
                </Button>
              </div>
            </div>

            {loadingExpenses ? (
              <LoadingState message="Loading transport expenses..." />
            ) : expenseRows.length === 0 ? (
              <EmptyState
                title="No transport expenses found"
                description="Record a transport expense or adjust your filters."
                action={
                  canWrite ? (
                    <Button variant="primary" size="sm" onClick={openCreateExpenseModal}>
                      Record Transport Expense
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <>
                <DataTableShell>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
                        <th className="py-2.5 pr-3">Expense #</th>
                        <th className="py-2.5 pr-3">Date</th>
                        <th className="py-2.5 pr-3">Category</th>
                        <th className="py-2.5 pr-3">Description &amp; Transporter</th>
                        <th className="py-2.5 pr-3">Linked ERP Docs</th>
                        <th className="py-2.5 pr-3 text-right">Amount</th>
                        <th className="py-2.5 pr-3">Status</th>
                        <th className="py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {expenseRows.map(exp => (
                        <tr key={exp.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                          <td className="py-2.5 pr-3 font-mono font-semibold whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void openExpenseDetails(exp.id)}
                              className="text-brand-600 hover:underline dark:text-brand-400"
                            >
                              {exp.expenseNumber}
                            </button>
                            {exp.attachmentCount > 0 && (
                              <span
                                className="ml-1.5 inline-flex items-center gap-0.5 text-2xs text-slate-500"
                                title={`${exp.attachmentCount} attachment(s)`}
                              >
                                <Paperclip className="h-3 w-3" />
                                {exp.attachmentCount}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap text-slate-600 dark:text-slate-400">
                            {exp.expenseDate}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300">{exp.categoryName}</td>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-slate-800 dark:text-slate-200">{exp.description}</div>
                            <div className="text-2xs text-slate-500 dark:text-slate-400">
                              {exp.transporterName || exp.vendorName || 'No vendor/transporter'}
                              {exp.referenceNumber ? ` · Ref: ${exp.referenceNumber}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 text-2xs text-slate-600 dark:text-slate-400">
                            {[
                              exp.poNumber ? `PO: ${exp.poNumber}` : null,
                              exp.billNumber ? `Bill: ${exp.billNumber}` : null,
                              exp.salesOrderNumber ? `SO: ${exp.salesOrderNumber}` : null,
                              exp.deliveryNumber ? `DN: ${exp.deliveryNumber}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
                            {formatCurrency(exp.amount, currency)}
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap">
                            <div className="flex flex-col gap-1">
                              <StatusBadge tone={EXPENSE_STATUS_TONE[exp.status]} showIcon>
                                {exp.status.charAt(0).toUpperCase() + exp.status.slice(1)}
                              </StatusBadge>
                              {exp.approvedWithShortfall && (
                                <StatusBadge tone="danger">Shortfall Approved</StatusBadge>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={<Eye className="h-3.5 w-3.5" />}
                                onClick={() => void openExpenseDetails(exp.id)}
                              >
                                Details
                              </Button>
                              {canEditExpense(exp) && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  icon={<Edit3 className="h-3.5 w-3.5" />}
                                  onClick={() => openEditExpenseModal(exp)}
                                >
                                  Edit
                                </Button>
                              )}
                              {exp.status === 'pending' && canApprove && (
                                <>
                                  <Button
                                    variant="emerald"
                                    size="sm"
                                    loading={actionBusyId === exp.id}
                                    onClick={() => void handleApproveExpense(exp)}
                                  >
                                    Approve
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    disabled={actionBusyId === exp.id}
                                    onClick={() => {
                                      setRejectTarget(exp);
                                      setRejectReason('');
                                    }}
                                  >
                                    Reject
                                  </Button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    Showing {expenseOffset + 1}–{Math.min(expenseOffset + expenseRows.length, expenseTotal)} of{' '}
                    {expenseTotal} expenses
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={expenseOffset === 0}
                      onClick={() => void loadExpenses(Math.max(0, expenseOffset - 25))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={expenseOffset + 25 >= expenseTotal}
                      onClick={() => void loadExpenses(expenseOffset + 25)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              </>
            )}
          </Panel>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: DEDICATED REPORTS & EXPORTS                                  */}
      {/* =================================================================== */}
      {activeTab === 'reports' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {REPORT_CARDS.map(card => {
              const selected = reportType === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => setReportType(card.id)}
                  className={`rounded-xl border p-4 text-left transition-all ${
                    selected
                      ? 'border-brand-600 bg-brand-50/70 ring-1 ring-brand-600 dark:border-brand-400 dark:bg-brand-500/10'
                      : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-slate-900'
                  }`}
                >
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">{card.label}</div>
                  <p className="mt-1 text-2xs leading-relaxed text-slate-500 dark:text-slate-400">
                    {card.description}
                  </p>
                </button>
              );
            })}
          </div>

          <Panel
            title={REPORT_CARDS.find(r => r.id === reportType)?.label || 'Report'}
            description="Filter by date range, search criteria, or category and export directly to Excel (.xlsx) or PDF."
            icon={<FileSpreadsheet className="h-4 w-4" />}
            actions={
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Download className="h-3.5 w-3.5" />}
                  loading={exportingExcel}
                  onClick={() => void handleExportExcel()}
                >
                  Export Excel (.xlsx)
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<FileText className="h-3.5 w-3.5" />}
                  loading={exportingPdf}
                  disabled={!reportData}
                  onClick={() => void handleExportPdf()}
                >
                  Export PDF
                </Button>
              </>
            }
          >
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <FormField label="From Date">
                <Input
                  type="date"
                  value={reportFilters.startDate}
                  onChange={e => setReportFilters(f => ({ ...f, startDate: e.target.value }))}
                />
              </FormField>
              <FormField label="To Date">
                <Input
                  type="date"
                  value={reportFilters.endDate}
                  onChange={e => setReportFilters(f => ({ ...f, endDate: e.target.value }))}
                />
              </FormField>
              {reportType === 'expense-details' && (
                <>
                  <FormField label="Status">
                    <Select
                      value={reportFilters.status}
                      onChange={e => setReportFilters(f => ({ ...f, status: e.target.value }))}
                    >
                      <option value="all">All Statuses</option>
                      <option value="pending">Pending</option>
                      <option value="approved">Approved</option>
                      <option value="rejected">Rejected</option>
                    </Select>
                  </FormField>
                  <FormField label="Category">
                    <Select
                      value={reportFilters.categoryId}
                      onChange={e => setReportFilters(f => ({ ...f, categoryId: e.target.value }))}
                    >
                      <option value="">All Categories</option>
                      {categories.map(c => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </>
              )}
              {reportType === 'fund-statement' && (
                <FormField label="Transaction Type">
                  <Select
                    value={reportFilters.txnType}
                    onChange={e => setReportFilters(f => ({ ...f, txnType: e.target.value }))}
                  >
                    <option value="">All Types</option>
                    <option value="sales_contribution">Sales Contribution</option>
                    <option value="transport_expense">Transport Expense</option>
                    <option value="invoice_reversal">Invoice Reversal</option>
                    <option value="credit_memo_reversal">Credit Memo Reversal</option>
                    <option value="manual_addition">Manual Addition</option>
                    <option value="manual_adjustment">Manual Adjustment</option>
                  </Select>
                </FormField>
              )}
              <FormField label="Search">
                <Input
                  placeholder="Invoice, customer, expense..."
                  value={reportFilters.search}
                  onChange={e => setReportFilters(f => ({ ...f, search: e.target.value }))}
                />
              </FormField>
              <div className="flex items-end gap-2">
                <Button variant="primary" size="sm" onClick={() => void loadReport()}>
                  Run Report
                </Button>
              </div>
            </div>

            {loadingReport ? (
              <LoadingState message="Generating report..." />
            ) : !reportData || !Array.isArray(reportData.rows) || reportData.rows.length === 0 ? (
              <EmptyState title="No report rows" description="No records match the selected report parameters." />
            ) : (
              <div className="space-y-4">
                {reportType === 'fund-statement' && reportData.overallSummary && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                    <MetricTile
                      compact
                      label="Net Contributions"
                      value={formatCurrency(reportData.overallSummary.netContributions, currency)}
                      tone="blue"
                    />
                    <MetricTile
                      compact
                      label="Manual Add / Adj."
                      value={formatCurrency(reportData.overallSummary.netManualAdjustments, currency)}
                      tone="neutral"
                    />
                    <MetricTile
                      compact
                      label="Approved Expenses"
                      value={formatCurrency(reportData.overallSummary.totalApprovedExpenses, currency)}
                      tone="amber"
                    />
                    <MetricTile
                      compact
                      label={reportData.overallSummary.isShortfall ? 'Fund Shortfall' : 'Available Balance'}
                      value={formatCurrency(reportData.overallSummary.availableBalance, currency)}
                      tone={reportData.overallSummary.isShortfall ? 'rose' : 'emerald'}
                    />
                  </div>
                )}

                {reportType === 'monthly-summary' && (
                  <DataTableShell>
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                          <th className="py-2 pr-3">Month</th>
                          <th className="py-2 pr-3 text-right">Invoices</th>
                          <th className="py-2 pr-3 text-right">Expenses #</th>
                          <th className="py-2 pr-3 text-right">Contributions</th>
                          <th className="py-2 pr-3 text-right">Reversals</th>
                          <th className="py-2 pr-3 text-right">Manual Add/Adj</th>
                          <th className="py-2 pr-3 text-right">Approved Spend</th>
                          <th className="py-2 text-right">Net Change</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                        {reportData.rows.map((r: any) => (
                          <tr key={r.month}>
                            <td className="py-2 pr-3 font-mono font-semibold">{r.month}</td>
                            <td className="py-2 pr-3 text-right font-mono">{r.invoiceCount}</td>
                            <td className="py-2 pr-3 text-right font-mono">{r.expenseCount}</td>
                            <td className="py-2 pr-3 text-right font-mono text-emerald-600">
                              {formatCurrency(r.contributions, currency)}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono text-rose-600">
                              {formatCurrency(r.reversals, currency)}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono">
                              {formatCurrency((r.manualAdditions || 0) + (r.manualAdjustments || 0), currency)}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono text-amber-600">
                              {formatCurrency(r.approvedExpenses, currency)}
                            </td>
                            <td className="py-2 text-right font-mono font-bold">
                              {formatCurrency(r.netChange, currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableShell>
                )}

                {reportType === 'fund-statement' && (
                  <DataTableShell>
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                          <th className="py-2 pr-3">Ref</th>
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Type</th>
                          <th className="py-2 pr-3">Description</th>
                          <th className="py-2 pr-3 text-right">Credit</th>
                          <th className="py-2 pr-3 text-right">Debit</th>
                          <th className="py-2 text-right">Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                        {reportData.rows.map((r: TransportReserveLedgerRecord) => (
                          <tr key={r.id}>
                            <td className="py-2 pr-3 font-mono font-semibold">{r.txnReference}</td>
                            <td className="py-2 pr-3">{r.txnDate}</td>
                            <td className="py-2 pr-3">{TXN_TYPE_LABELS[r.txnType]}</td>
                            <td className="py-2 pr-3">{r.description}</td>
                            <td className="py-2 pr-3 text-right font-mono text-emerald-600">
                              {r.direction === 'credit' ? formatCurrency(r.amount, currency) : '—'}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono text-rose-600">
                              {r.direction === 'debit' ? formatCurrency(r.amount, currency) : '—'}
                            </td>
                            <td
                              className={`py-2 text-right font-mono font-bold ${
                                r.runningBalance < 0 ? 'text-rose-600' : ''
                              }`}
                            >
                              {formatCurrency(r.runningBalance, currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableShell>
                )}

                {reportType === 'expense-details' && (
                  <DataTableShell>
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                          <th className="py-2 pr-3">Expense #</th>
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Category</th>
                          <th className="py-2 pr-3">Description</th>
                          <th className="py-2 pr-3">Supplier / Transporter</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                        {reportData.rows.map((r: TransportExpenseRecord) => (
                          <tr key={r.id}>
                            <td className="py-2 pr-3 font-mono font-semibold">{r.expenseNumber}</td>
                            <td className="py-2 pr-3">{r.expenseDate}</td>
                            <td className="py-2 pr-3">{r.categoryName}</td>
                            <td className="py-2 pr-3">{r.description}</td>
                            <td className="py-2 pr-3">{r.transporterName || r.vendorName || '—'}</td>
                            <td className="py-2 pr-3">
                              <StatusBadge tone={EXPENSE_STATUS_TONE[r.status]}>{r.status}</StatusBadge>
                            </td>
                            <td className="py-2 text-right font-mono font-bold">
                              {formatCurrency(r.amount, currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableShell>
                )}

                {reportType === 'sales-contributions' && (
                  <DataTableShell>
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                          <th className="py-2 pr-3">Ref</th>
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Type</th>
                          <th className="py-2 pr-3">Invoice #</th>
                          <th className="py-2 pr-3">Customer</th>
                          <th className="py-2 pr-3 text-right">Subtotal Excl. Tax</th>
                          <th className="py-2 pr-3 text-right">Rate %</th>
                          <th className="py-2 text-right">Contribution</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                        {reportData.rows.map((r: any) => (
                          <tr key={r.id}>
                            <td className="py-2 pr-3 font-mono font-semibold">{r.txnReference}</td>
                            <td className="py-2 pr-3">{r.txnDate}</td>
                            <td className="py-2 pr-3">{TXN_TYPE_LABELS[r.txnType as TransportLedgerTxnType]}</td>
                            <td className="py-2 pr-3 font-mono">{r.invoiceNumber || r.sourceReference || '—'}</td>
                            <td className="py-2 pr-3">{r.customerName || '—'}</td>
                            <td className="py-2 pr-3 text-right font-mono">
                              {r.invoiceSubtotalExclTax != null
                                ? formatCurrency(r.invoiceSubtotalExclTax, currency)
                                : '—'}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono">
                              {r.ratePercent != null ? `${r.ratePercent}%` : '—'}
                            </td>
                            <td
                              className={`py-2 text-right font-mono font-bold ${
                                r.signedAmount >= 0 ? 'text-emerald-600' : 'text-rose-600'
                              }`}
                            >
                              {formatCurrency(r.signedAmount, currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableShell>
                )}
              </div>
            )}
          </Panel>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 5: RESERVE SETTINGS & CATEGORIES                                */}
      {/* =================================================================== */}
      {activeTab === 'settings' && settingsData && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Panel
              className="lg:col-span-5"
              title="Sales Reserve Percentage"
              description="Configured uniform percentage reserved from every sales invoice subtotal excluding tax."
              icon={<Percent className="h-4 w-4" />}
            >
              {!canManage && (
                <div className="mb-4">
                  <InlineAlert tone="info">
                    Only Administrators may change the transport reserve percentage. You have read-only access.
                  </InlineAlert>
                </div>
              )}
              <form onSubmit={e => void handleSaveReserveRate(e)} className="space-y-4">
                <FormField
                  label="Reserve Percentage (%)"
                  hint="Enter a value from 0 to 100. Applies only to future sales invoices created after saving."
                  required
                >
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    disabled={!canManage}
                    value={rateInput}
                    onChange={e => setRateInput(e.target.value)}
                  />
                </FormField>

                <FormField label="Effective Date" required>
                  <Input
                    type="date"
                    disabled={!canManage}
                    value={effectiveDateInput}
                    onChange={e => setEffectiveDateInput(e.target.value)}
                  />
                </FormField>

                <FormField label="Change Reason / Audit Note">
                  <Textarea
                    rows={2}
                    disabled={!canManage}
                    placeholder="Reason for adjusting reserve percentage..."
                    value={rateNotesInput}
                    onChange={e => setRateNotesInput(e.target.value)}
                  />
                </FormField>

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-400">
                  <div>
                    <strong>Active Rate:</strong> {settingsData.settings.reservePercentage}% (effective{' '}
                    {settingsData.settings.effectiveDate})
                  </div>
                  <div>
                    <strong>Formula:</strong> Invoice Subtotal (Excl. Tax) × {settingsData.settings.reservePercentage}%
                  </div>
                </div>

                {canManage && (
                  <Button type="submit" variant="primary" loading={savingRate}>
                    Save Reserve Percentage
                  </Button>
                )}
              </form>
            </Panel>

            <Panel
              className="lg:col-span-7"
              title="Reserve Rate Change History"
              description="Immutable audit log of all administrator percentage updates."
              icon={<History className="h-4 w-4" />}
            >
              {settingsData.history.length === 0 ? (
                <EmptyState
                  title="No percentage changes recorded"
                  description="Updates to the reserve percentage will appear here with user, date, and effective date."
                />
              ) : (
                <DataTableShell>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                        <th className="py-2 pr-3">Recorded At</th>
                        <th className="py-2 pr-3">Effective Date</th>
                        <th className="py-2 pr-3 text-right">Previous %</th>
                        <th className="py-2 pr-3 text-right">New %</th>
                        <th className="py-2 pr-3">Changed By</th>
                        <th className="py-2">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {settingsData.history.map(h => (
                        <tr key={h.id}>
                          <td className="py-2 pr-3 whitespace-nowrap text-slate-500">
                            {h.createdAt.slice(0, 16).replace('T', ' ')}
                          </td>
                          <td className="py-2 pr-3 font-mono">{h.effectiveDate}</td>
                          <td className="py-2 pr-3 text-right font-mono">
                            {h.previousPercentage != null ? `${h.previousPercentage}%` : '—'}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono font-bold text-brand-600 dark:text-brand-400">
                            {h.newPercentage}%
                          </td>
                          <td className="py-2 pr-3">{h.changedByUsername || 'system'}</td>
                          <td className="py-2 text-slate-600 dark:text-slate-400">{h.notes || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>
          </div>

          <Panel
            title="Transport Expense Categories"
            description="Manage categories available when recording transport expenses. Deactivating preserves historical expense records."
            icon={<Tag className="h-4 w-4" />}
            actions={
              canManage ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setEditingCategory(null);
                    setCatNameInput('');
                    setCatDescInput('');
                    setCategoryModalOpen(true);
                  }}
                >
                  Add Category
                </Button>
              ) : undefined
            }
          >
            <DataTableShell>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                    <th className="py-2 pr-3">Category Name</th>
                    <th className="py-2 pr-3">Description</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Expenses Used</th>
                    {canManage && <th className="py-2 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                  {categories.map(cat => (
                    <tr key={cat.id}>
                      <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-white">
                        {cat.name}{' '}
                        {cat.isDefault && (
                          <span className="ml-1 text-2xs text-slate-400">(Default)</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-600 dark:text-slate-400">{cat.description || '—'}</td>
                      <td className="py-2.5 pr-3">
                        <StatusBadge tone={cat.isActive ? 'success' : 'neutral'}>
                          {cat.isActive ? 'Active' : 'Inactive'}
                        </StatusBadge>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono">{cat.usageCount}</td>
                      {canManage && (
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setEditingCategory(cat);
                                setCatNameInput(cat.name);
                                setCatDescInput(cat.description || '');
                                setCategoryModalOpen(true);
                              }}
                            >
                              Edit
                            </Button>
                            <Button
                              variant={cat.isActive ? 'ghost' : 'emerald'}
                              size="sm"
                              onClick={() => void handleToggleCategoryActive(cat)}
                            >
                              {cat.isActive ? 'Deactivate' : 'Reactivate'}
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          </Panel>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: RECORD / EDIT TRANSPORT EXPENSE                              */}
      {/* =================================================================== */}
      <ModalShell open={expenseModalOpen} onClose={() => setExpenseModalOpen(false)} size="2xl">
        <ModalHeader
          title={editingExpense ? `Edit ${editingExpense.expenseNumber}` : 'Record Transport Expense'}
          subtitle="Pending transport expenses require Administrator approval before reducing the fund balance."
          icon={<Truck className="h-4 w-4" />}
          onClose={() => setExpenseModalOpen(false)}
        />
        <form id="tr-expense-form" onSubmit={e => void handleSaveExpense(e)}>
          <ModalBody columns={2}>
            <FormField label="Expense Date" required>
              <Input
                type="date"
                required
                value={expenseForm.expenseDate}
                onChange={e => setExpenseForm(f => ({ ...f, expenseDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Category" required>
              <Select
                required
                value={expenseForm.categoryId}
                onChange={e => setExpenseForm(f => ({ ...f, categoryId: e.target.value }))}
              >
                <option value="">Select category...</option>
                {categories
                  .filter(c => c.isActive || String(c.id) === expenseForm.categoryId)
                  .map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {!c.isActive ? ' (Inactive)' : ''}
                    </option>
                  ))}
              </Select>
            </FormField>
            <FormField label={`Amount (${currency})`} required>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                required
                placeholder="0.00"
                value={expenseForm.amount}
                onChange={e => setExpenseForm(f => ({ ...f, amount: e.target.value }))}
              />
            </FormField>
            <FormField label="Receipt / Waybill Ref #">
              <Input
                placeholder="e.g. FUEL-8841, WB-204"
                value={expenseForm.referenceNumber}
                onChange={e => setExpenseForm(f => ({ ...f, referenceNumber: e.target.value }))}
              />
            </FormField>

            <div className="sm:col-span-2">
              <FormField label="Description / Purpose" required>
                <Input
                  required
                  placeholder="e.g. Diesel for Lilongwe paper pickup or courier delivery to school"
                  value={expenseForm.description}
                  onChange={e => setExpenseForm(f => ({ ...f, description: e.target.value }))}
                />
              </FormField>
            </div>

            <FormField label="ERP Supplier / Vendor (Optional)">
              <Select
                value={expenseForm.vendorId}
                onChange={e => setExpenseForm(f => ({ ...f, vendorId: e.target.value }))}
              >
                <option value="">None selected</option>
                {linkOptions?.vendors.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Transporter / Payee Name (Optional)">
              <Input
                placeholder="e.g. Swift Logistics / Fuel Station"
                value={expenseForm.transporterName}
                onChange={e => setExpenseForm(f => ({ ...f, transporterName: e.target.value }))}
              />
            </FormField>

            <FormField label="Linked Purchase Order (Optional)">
              <Select
                value={expenseForm.purchaseOrderId}
                onChange={e => setExpenseForm(f => ({ ...f, purchaseOrderId: e.target.value }))}
              >
                <option value="">None</option>
                {linkOptions?.purchaseOrders.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.poNumber} {p.vendorName ? `— ${p.vendorName}` : ''}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Linked Supplier Bill (Optional)">
              <Select
                value={expenseForm.billId}
                onChange={e => setExpenseForm(f => ({ ...f, billId: e.target.value }))}
              >
                <option value="">None</option>
                {linkOptions?.bills.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.billNumber} {b.vendorName ? `— ${b.vendorName}` : ''}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Linked Sales Order (Optional)">
              <Select
                value={expenseForm.salesOrderId}
                onChange={e => setExpenseForm(f => ({ ...f, salesOrderId: e.target.value }))}
              >
                <option value="">None</option>
                {linkOptions?.salesOrders.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.salesOrderNumber} {s.customerName ? `— ${s.customerName}` : ''}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Linked Delivery Note (Optional)">
              <Select
                value={expenseForm.deliveryNoteId}
                onChange={e => setExpenseForm(f => ({ ...f, deliveryNoteId: e.target.value }))}
              >
                <option value="">None</option>
                {linkOptions?.deliveryNotes.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.deliveryNumber} {d.customerName ? `— ${d.customerName}` : ''}
                  </option>
                ))}
              </Select>
            </FormField>

            <div className="sm:col-span-2">
              <FormField label="Notes">
                <Textarea
                  rows={2}
                  placeholder="Additional trip, route, or justification details..."
                  value={expenseForm.notes}
                  onChange={e => setExpenseForm(f => ({ ...f, notes: e.target.value }))}
                />
              </FormField>
            </div>

            {canUpload && (
              <div className="sm:col-span-2">
                <FormField
                  label="Supporting Document (PDF, PNG, JPEG)"
                  hint="Optional receipt or waybill uploaded directly to the company document vault."
                >
                  <Input
                    type="file"
                    accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
                    onChange={e => setPendingUploadFile(e.target.files?.[0] ?? null)}
                  />
                </FormField>
              </div>
            )}
          </ModalBody>
          <ModalFooter
            onCancel={() => setExpenseModalOpen(false)}
            form="tr-expense-form"
            submitLabel={editingExpense ? 'Save Changes' : 'Submit Expense'}
            busy={savingExpense}
          />
        </form>
      </ModalShell>

      {/* =================================================================== */}
      {/* MODAL: EXPENSE DETAIL & ATTACHMENTS                                 */}
      {/* =================================================================== */}
      <ModalShell open={detailModalOpen} onClose={() => setDetailModalOpen(false)} size="xl">
        <ModalHeader
          title={detailData ? `Transport Expense ${detailData.expense.expenseNumber}` : 'Expense Details'}
          subtitle={detailData ? `${detailData.expense.categoryName} · ${detailData.expense.expenseDate}` : undefined}
          icon={<Truck className="h-4 w-4" />}
          onClose={() => setDetailModalOpen(false)}
        />
        <ModalBody>
          {detailLoading || !detailData ? (
            <LoadingState message="Loading expense details..." />
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="flex items-center gap-2">
                  <StatusBadge tone={EXPENSE_STATUS_TONE[detailData.expense.status]} showIcon>
                    {detailData.expense.status.toUpperCase()}
                  </StatusBadge>
                  {detailData.expense.approvedWithShortfall && (
                    <StatusBadge tone="danger">Approved With Shortfall</StatusBadge>
                  )}
                </div>
                <span className="font-mono text-base font-bold text-slate-900 dark:text-white">
                  {formatCurrency(detailData.expense.amount, currency)}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <span className="text-2xs uppercase text-slate-500">Description</span>
                  <p className="font-medium text-slate-900 dark:text-white">{detailData.expense.description}</p>
                </div>
                <div>
                  <span className="text-2xs uppercase text-slate-500">Vendor / Transporter</span>
                  <p className="font-medium text-slate-900 dark:text-white">
                    {detailData.expense.transporterName || detailData.expense.vendorName || '—'}
                  </p>
                </div>
                <div>
                  <span className="text-2xs uppercase text-slate-500">Submitted By</span>
                  <p>{detailData.expense.createdByUsername || 'staff'}</p>
                </div>
                <div>
                  <span className="text-2xs uppercase text-slate-500">Reference Number</span>
                  <p className="font-mono">{detailData.expense.referenceNumber || '—'}</p>
                </div>
                <div>
                  <span className="text-2xs uppercase text-slate-500">Linked Purchasing / Sales Docs</span>
                  <p>
                    {[
                      detailData.expense.poNumber ? `PO ${detailData.expense.poNumber}` : null,
                      detailData.expense.billNumber ? `Bill ${detailData.expense.billNumber}` : null,
                      detailData.expense.salesOrderNumber ? `SO ${detailData.expense.salesOrderNumber}` : null,
                      detailData.expense.deliveryNumber ? `DN ${detailData.expense.deliveryNumber}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'None'}
                  </p>
                </div>
                {detailData.expense.status === 'approved' && (
                  <div>
                    <span className="text-2xs uppercase text-slate-500">Approved By</span>
                    <p>{detailData.expense.approvedByUsername || 'Administrator'}</p>
                  </div>
                )}
                {detailData.expense.status === 'rejected' && (
                  <div>
                    <span className="text-2xs uppercase text-slate-500">Rejection Reason</span>
                    <p className="text-rose-600 dark:text-rose-400">
                      {detailData.expense.rejectionReason} ({detailData.expense.rejectedByUsername})
                    </p>
                  </div>
                )}
              </div>

              {detailData.expense.notes && (
                <div>
                  <span className="text-2xs uppercase text-slate-500">Notes</span>
                  <p className="mt-0.5 whitespace-pre-wrap rounded border border-slate-200 p-2 dark:border-white/10">
                    {detailData.expense.notes}
                  </p>
                </div>
              )}

              <div className="border-t border-slate-200 pt-3 dark:border-white/10">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    Supporting Documents ({detailData.attachments.length})
                  </span>
                  {canUpload && detailData.expense.status === 'pending' && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-2xs font-semibold hover:bg-slate-50 dark:border-white/10 dark:hover:bg-white/5">
                      <Upload className="h-3 w-3" />
                      {uploadingDetailFile ? 'Uploading...' : 'Attach File'}
                      <input
                        type="file"
                        className="hidden"
                        disabled={uploadingDetailFile}
                        accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
                        onChange={e => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadInDetail(file);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  )}
                </div>
                {detailData.attachments.length === 0 ? (
                  <p className="text-2xs text-slate-500">No supporting documents attached.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {detailData.attachments.map((att: any) => (
                      <li
                        key={att.id}
                        className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 dark:border-white/10"
                      >
                        <span className="truncate font-medium">{att.originalName || att.original_name}</span>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Download className="h-3.5 w-3.5" />}
                          onClick={() =>
                            void transportReserveApi.downloadAttachment(
                              Number(att.id),
                              att.originalName || att.original_name || 'attachment'
                            )
                          }
                        >
                          Download
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </ModalBody>
        <ModalFooter
          left={
            detailData && detailData.expense.status === 'pending' && canApprove ? (
              <div className="flex items-center gap-2">
                <Button
                  variant="emerald"
                  size="sm"
                  icon={<Check className="h-3.5 w-3.5" />}
                  loading={actionBusyId === detailData.expense.id}
                  onClick={() => void handleApproveExpense(detailData.expense)}
                >
                  Approve
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  icon={<X className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setRejectTarget(detailData.expense);
                    setRejectReason('');
                  }}
                >
                  Reject
                </Button>
              </div>
            ) : undefined
          }
          right={
            <Button variant="secondary" onClick={() => setDetailModalOpen(false)}>
              Close
            </Button>
          }
        />
      </ModalShell>

      {/* =================================================================== */}
      {/* MODAL: REJECT EXPENSE                                               */}
      {/* =================================================================== */}
      <ModalShell open={Boolean(rejectTarget)} onClose={() => setRejectTarget(null)} size="md" centered>
        <ModalHeader
          title={`Reject ${rejectTarget?.expenseNumber || 'Expense'}`}
          subtitle="Rejected expenses do not affect the Transport Reserve Fund balance."
          tone="rose"
          icon={<ShieldAlert className="h-4 w-4" />}
          onClose={() => setRejectTarget(null)}
        />
        <form id="tr-reject-form" onSubmit={e => void handleRejectSubmit(e)}>
          <ModalBody>
            <FormField label="Rejection Reason" required>
              <Textarea
                rows={3}
                required
                placeholder="Explain why this transport expense was rejected..."
                value={rejectReason}
                onChange={e => setRejectReason(e.target.value)}
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setRejectTarget(null)}
            form="tr-reject-form"
            submitLabel="Confirm Rejection"
            tone="rose"
            busy={actionBusyId === rejectTarget?.id}
          />
        </form>
      </ModalShell>

      {/* =================================================================== */}
      {/* MODAL: MANUAL FUND ADDITION / ADJUSTMENT                            */}
      {/* =================================================================== */}
      <ModalShell open={manualModalOpen} onClose={() => setManualModalOpen(false)} size="lg">
        <ModalHeader
          title="Manual Fund Addition / Adjustment"
          subtitle="Administrator-only entry recorded directly in the immutable fund ledger and audit log."
          icon={<Wallet className="h-4 w-4" />}
          onClose={() => setManualModalOpen(false)}
        />
        <form id="tr-manual-form" onSubmit={e => void handleSaveManualAdjustment(e)}>
          <ModalBody columns={2}>
            <FormField label="Entry Type" required>
              <Select
                value={manualForm.entryType}
                onChange={e =>
                  setManualForm(f => ({
                    ...f,
                    entryType: e.target.value as 'manual_addition' | 'manual_adjustment',
                    direction: e.target.value === 'manual_addition' ? 'credit' : f.direction,
                  }))
                }
              >
                <option value="manual_addition">Manual Addition (Top-up +)</option>
                <option value="manual_adjustment">Manual Adjustment (+/-)</option>
              </Select>
            </FormField>
            <FormField label="Direction" required>
              <Select
                disabled={manualForm.entryType === 'manual_addition'}
                value={manualForm.entryType === 'manual_addition' ? 'credit' : manualForm.direction}
                onChange={e =>
                  setManualForm(f => ({ ...f, direction: e.target.value as 'credit' | 'debit' }))
                }
              >
                <option value="credit">Credit — Increase Reserve (+)</option>
                <option value="debit">Debit — Reduce Reserve (-)</option>
              </Select>
            </FormField>
            <FormField label={`Amount (${currency})`} required>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                required
                placeholder="0.00"
                value={manualForm.amount}
                onChange={e => setManualForm(f => ({ ...f, amount: e.target.value }))}
              />
            </FormField>
            <FormField label="Transaction Date" required>
              <Input
                type="date"
                required
                value={manualForm.txnDate}
                onChange={e => setManualForm(f => ({ ...f, txnDate: e.target.value }))}
              />
            </FormField>
            <div className="sm:col-span-2">
              <FormField label="Source Reference (Optional)">
                <Input
                  placeholder="e.g. Opening Balance Transfer, Board Top-up Memo #12"
                  value={manualForm.sourceReference}
                  onChange={e => setManualForm(f => ({ ...f, sourceReference: e.target.value }))}
                />
              </FormField>
            </div>
            <div className="sm:col-span-2">
              <FormField label="Reason / Justification" required>
                <Textarea
                  rows={2}
                  required
                  placeholder="Provide clear audit reason for this fund entry..."
                  value={manualForm.reason}
                  onChange={e => setManualForm(f => ({ ...f, reason: e.target.value }))}
                />
              </FormField>
            </div>
          </ModalBody>
          <ModalFooter
            onCancel={() => setManualModalOpen(false)}
            form="tr-manual-form"
            submitLabel="Post Ledger Entry"
            busy={savingManual}
          />
        </form>
      </ModalShell>

      {/* =================================================================== */}
      {/* MODAL: ADD / EDIT CATEGORY                                          */}
      {/* =================================================================== */}
      <ModalShell open={categoryModalOpen} onClose={() => setCategoryModalOpen(false)} size="md" centered>
        <ModalHeader
          title={editingCategory ? 'Edit Transport Category' : 'New Transport Category'}
          icon={<Tag className="h-4 w-4" />}
          onClose={() => setCategoryModalOpen(false)}
        />
        <form id="tr-cat-form" onSubmit={e => void handleSaveCategory(e)}>
          <ModalBody>
            <FormField label="Category Name" required>
              <Input
                required
                placeholder="e.g. Weighbridge fees"
                value={catNameInput}
                onChange={e => setCatNameInput(e.target.value)}
              />
            </FormField>
            <FormField label="Description">
              <Textarea
                rows={2}
                placeholder="Optional description of expenses covered by this category..."
                value={catDescInput}
                onChange={e => setCatDescInput(e.target.value)}
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setCategoryModalOpen(false)}
            form="tr-cat-form"
            submitLabel={editingCategory ? 'Save Category' : 'Create Category'}
            busy={savingCategory}
          />
        </form>
      </ModalShell>
    </PageShell>
  );
};

export default TransportReserveView;
