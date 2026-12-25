import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  Landmark,
  Mail,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Send,
  ShieldCheck,
  Undo2,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  Button,
  CompactSelectAllBar,
  CompactStatusPill,
  CompactTransactionCard,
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
  SummaryRow,
  Tabs,
  Textarea,
  formatCompactTxnDate,
  type TabOption,
  type Tone,
} from '../common/ui';
import { TableSelectionBar } from '../common/TableSelectionBar';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';
import { AdvanceDetailsWorkspace } from './AdvanceDetailsWorkspace';
import { resolveActions, isActionExecutable } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import {
  TransactionActionMenu,
  TransactionContextMenu,
  TransactionSelectionProvider,
  useTransactionSelection,
} from '../../transaction-interaction';
import {
  OPEN_ADVANCE_EVENT,
  consumePendingAdvanceTarget,
} from '../../services/recordNavigation';
import { confirmActionModal } from '../../design-system';
import {
  customerAdvancesApi,
  type AdvanceAllocationRecord,
  type AdvanceDestType,
  type AdvanceDetailResponse,
  type AdvanceOptionsResponse,
  type AdvanceOverview,
  type AdvanceReconciliationResponse,
  type AdvanceRecord,
  type AdvanceRefundRecord,
  type AdvanceReportResponse,
  type AdvanceReportType,
  type AdvanceSourceType,
  type AdvanceSuggestion,
  type AdvanceTransferRecord,
} from '../../services/customerAdvancesApi';

type TabId = 'overview' | 'receipts' | 'allocations' | 'transfers' | 'refunds' | 'reports' | 'reconciliation';

const REPORT_DEFINITIONS: Array<{ id: AdvanceReportType; label: string; description: string }> = [
  { id: 'register', label: 'Customer Advance Register', description: 'Complete register of all advance receipts with original, allocated, refunded, and available balances.' },
  { id: 'available', label: 'Available / Unallocated Advances', description: 'Active advances holding remaining unallocated liability balance.' },
  { id: 'partially_allocated', label: 'Partially Allocated Advances', description: 'Advances partially applied with remaining carry-forward balances.' },
  { id: 'fully_allocated', label: 'Fully Allocated Advances', description: 'Advances completely applied with zero available balance remaining.' },
  { id: 'allocation_history', label: 'Allocation History', description: 'Append-only history of invoice/contract allocations and reversals.' },
  { id: 'refunds', label: 'Refunds Report', description: 'All pending, approved, rejected, and disbursed customer advance refunds.' },
  { id: 'liability_summary', label: 'Liability Summary', description: 'Status breakdown of Customer Advances Liability (GL 2320).' },
  { id: 'ageing', label: 'Advance Ageing', description: 'Open unallocated advance balances aged 0–30, 31–60, 61–90, and 91+ days.' },
  { id: 'customer_balances', label: 'Customer-Level Balances', description: 'Aggregated advance totals and liability balances per customer.' },
  { id: 'invoice_reconciliation', label: 'Advance-to-Invoice Reconciliation', description: 'Invoice-level reconciliation of gross, reversed, and net applied advances.' },
];

const PAYMENT_METHODS = [
  'Bank Transfer',
  'Cash',
  'Cheque',
  'Mobile Money',
  'Card',
  'Other',
];

function statusTone(status: string): Tone {
  switch (status) {
    case 'posted':
      return 'info';
    case 'allocated':
    case 'approved':
    case 'disbursed':
    case 'reconciled':
      return 'success';
    case 'partially_allocated':
    case 'partially_refunded':
    case 'pending_approval':
    case 'unreconciled':
      return 'warning';
    case 'reversed':
    case 'rejected':
    case 'cancelled':
      return 'danger';
    case 'refunded':
      return 'neutral';
    default:
      return 'neutral';
  }
}

function statusLabel(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatDateTime(raw?: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw).slice(0, 16);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function safeHref(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

const CustomerAdvancesViewInner: React.FC = () => {
  const { user, hasPermission, permissions } = useAuth();
  const { openPrimePreview } = useAccounting();
  const { width: viewportWidth } = useResponsiveHeader();
  const isCompactCardLayout = viewportWidth < 1200;
  const selection = useTransactionSelection();
  const currentUserId = user?.id ?? null;

  const canCreate = hasPermission('customer_advances:create');
  const canAllocate = hasPermission('customer_advances:allocate');
  const canRequestTransfer = hasPermission('customer_advances:request_transfers');
  const canApproveTransfer = hasPermission('customer_advances:approve_transfers');
  const canRequestRefund = hasPermission('customer_advances:request_refunds');
  const canApproveRefund = hasPermission('customer_advances:approve_refunds');
  const canDisburseRefund = hasPermission('customer_advances:disburse_refunds');
  const canReverseAllocation = hasPermission('customer_advances:reverse_allocations');
  const canViewAudit = hasPermission('customer_advances:view_audit');
  const canViewReports = hasPermission('customer_advances:view_reports');
  const canReconcile = hasPermission('customer_advances:reconcile');

  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  const [overview, setOverview] = useState<AdvanceOverview | null>(null);
  const [advances, setAdvances] = useState<AdvanceRecord[]>([]);
  const [allocations, setAllocations] = useState<AdvanceAllocationRecord[]>([]);
  const [transfers, setTransfers] = useState<AdvanceTransferRecord[]>([]);
  const [refunds, setRefunds] = useState<AdvanceRefundRecord[]>([]);
  const [reconciliation, setReconciliation] = useState<AdvanceReconciliationResponse | null>(null);
  const [options, setOptions] = useState<AdvanceOptionsResponse | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [allocationStatusFilter, setAllocationStatusFilter] = useState('');
  const [startDateFilter, setStartDateFilter] = useState('');
  const [endDateFilter, setEndDateFilter] = useState('');

  // Reports Tab State
  const [reportType, setReportType] = useState<AdvanceReportType>('register');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportData, setReportData] = useState<AdvanceReportResponse | null>(null);
  const [reportStartDate, setReportStartDate] = useState('');
  const [reportEndDate, setReportEndDate] = useState('');
  const [reportCustomerId, setReportCustomerId] = useState('');
  const [reportStatus, setReportStatus] = useState('');
  const [reportPaymentMethod, setReportPaymentMethod] = useState('');
  const [reportAccountId, setReportAccountId] = useState('');
  const [reportAllocStatus, setReportAllocStatus] = useState('');

  // Detail Drawer / Selection / Context Menu
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailRecord, setDetailRecord] = useState<AdvanceRecord | null>(null);
  const [detailData, setDetailData] = useState<AdvanceDetailResponse | null>(null);
  const [selectedAdvanceId, setSelectedAdvanceId] = useState<number | null>(null);
  const [highlightedAdvanceId, setHighlightedAdvanceId] = useState<number | null>(null);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const [rowContextMenu, setRowContextMenu] = useState<{
    x: number;
    y: number;
    record: AdvanceRecord;
  } | null>(null);
  const [sendDoc, setSendDoc] = useState<SendDocumentPayload | null>(null);

  // Record Receipt Modal (defaults to standalone unallocated advance)
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formCustomerId, setFormCustomerId] = useState('');
  const [formBranchId, setFormBranchId] = useState('');
  const [formSourceType, setFormSourceType] = useState<AdvanceSourceType>('unallocated');
  const [formSourceId, setFormSourceId] = useState('');
  const [formPaymentDate, setFormPaymentDate] = useState(todayIso());
  const [formPaymentMethod, setFormPaymentMethod] = useState('Bank Transfer');
  const [formRefNumber, setFormRefNumber] = useState('');
  const [formExternalPaymentRef, setFormExternalPaymentRef] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formRelatedQuoteId, setFormRelatedQuoteId] = useState('');
  const [formRelatedSoId, setFormRelatedSoId] = useState('');
  const [formRelatedContractId, setFormRelatedContractId] = useState('');
  const [formRelatedInvoiceId, setFormRelatedInvoiceId] = useState('');
  const [formAccountId, setFormAccountId] = useState('');
  const [formAmount, setFormAmount] = useState('');
  const [formEvidenceNote, setFormEvidenceNote] = useState('');
  const [formEvidenceUrl, setFormEvidenceUrl] = useState('');
  const [formMemo, setFormMemo] = useState('');

  // Reverse Receipt Modal
  const [reverseTarget, setReverseTarget] = useState<AdvanceRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Reverse Allocation Modal
  const [reverseAllocTarget, setReverseAllocTarget] = useState<AdvanceAllocationRecord | null>(null);
  const [reverseAllocReason, setReverseAllocReason] = useState('');

  // Reallocate Modal
  const [reallocTarget, setReallocTarget] = useState<AdvanceAllocationRecord | null>(null);
  const [reallocLines, setReallocLines] = useState<Array<{ invoiceId: string; amount: string }>>([
    { invoiceId: '', amount: '' },
  ]);
  const [reallocReason, setReallocReason] = useState('');

  // Allocations: suggestions for selected invoice
  const [selectedInvoiceId, setSelectedInvoiceId] = useState('');
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsData, setSuggestionsData] = useState<{
    invoiceId: number;
    invoiceNumber: string;
    balanceDue: number;
    suggestions: AdvanceSuggestion[];
  } | null>(null);
  const [suggestedAmounts, setSuggestedAmounts] = useState<Record<number, string>>({});

  // Multi-invoice allocation modal
  const [multiAllocOpen, setMultiAllocOpen] = useState(false);
  const [multiAdvId, setMultiAdvId] = useState('');
  const [multiLines, setMultiLines] = useState<Array<{ invoiceId: string; amount: string }>>([
    { invoiceId: '', amount: '' },
  ]);
  const [multiReason, setMultiReason] = useState('');

  // Transfer Request Modal
  const [xferOpen, setXferOpen] = useState(false);
  const [xferAdvanceId, setXferAdvanceId] = useState('');
  const [xferSourceBucket, setXferSourceBucket] = useState('');
  const [xferDestType, setXferDestType] = useState<AdvanceDestType>('quote');
  const [xferDestId, setXferDestId] = useState('');
  const [xferAmount, setXferAmount] = useState('');
  const [xferReason, setXferReason] = useState('');

  // Decision Modal (Transfer or Refund Approve/Reject)
  const [decisionModal, setDecisionModal] = useState<{
    kind: 'transfer' | 'refund';
    decision: 'approve' | 'reject';
    id: number;
    label: string;
  } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');

  // Refund Request Modal
  const [rfdOpen, setRfdOpen] = useState(false);
  const [rfdAdvanceId, setRfdAdvanceId] = useState('');
  const [rfdAmount, setRfdAmount] = useState('');
  const [rfdReason, setRfdReason] = useState('');
  const [rfdMethod, setRfdMethod] = useState('Bank Transfer');
  const [rfdEvidenceNote, setRfdEvidenceNote] = useState('');
  const [rfdEvidenceUrl, setRfdEvidenceUrl] = useState('');

  // Refund Disburse Modal
  const [disbTarget, setDisbTarget] = useState<AdvanceRefundRecord | null>(null);
  const [disbAccountId, setDisbAccountId] = useState('');
  const [disbMethod, setDisbMethod] = useState('Bank Transfer');
  const [disbDate, setDisbDate] = useState(todayIso());
  const [disbRef, setDisbRef] = useState('');
  const [disbEvidenceNote, setDisbEvidenceNote] = useState('');
  const [disbEvidenceUrl, setDisbEvidenceUrl] = useState('');

  const loadAll = useCallback(
    async (quiet = false) => {
      if (quiet) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [ov, advRes, allocRes, xferRes, rfdRes, optRes, reconRes] = await Promise.all([
          customerAdvancesApi.getOverview(),
          customerAdvancesApi.listAdvances({
            status: statusFilter || undefined,
            sourceType: sourceFilter || undefined,
            customerId: customerFilter ? Number(customerFilter) : undefined,
            paymentMethod: paymentMethodFilter || undefined,
            depositToAccountId: accountFilter ? Number(accountFilter) : undefined,
            allocationStatus: allocationStatusFilter || undefined,
            startDate: startDateFilter || undefined,
            endDate: endDateFilter || undefined,
            search: search.trim() || undefined,
          }),
          customerAdvancesApi.listAllocations(),
          customerAdvancesApi.listTransfers(),
          customerAdvancesApi.listRefunds(),
          customerAdvancesApi.getOptions(),
          canReconcile ? customerAdvancesApi.getReconciliation().catch(() => null) : Promise.resolve(null),
        ]);
        setOverview(ov);
        setAdvances(advRes.advances);
        setAllocations(allocRes.allocations);
        setTransfers(xferRes.transfers);
        setRefunds(rfdRes.refunds);
        setOptions(optRes);
        setReconciliation(reconRes);
        if (!formAccountId && optRes.financialAccounts.length > 0) {
          setFormAccountId(String(optRes.financialAccounts[0].id));
        }
        if (!disbAccountId && optRes.financialAccounts.length > 0) {
          setDisbAccountId(String(optRes.financialAccounts[0].id));
        }
      } catch (err: any) {
        setError(err?.message || 'Failed to load customer advances data.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [
      canReconcile,
      search,
      sourceFilter,
      statusFilter,
      customerFilter,
      paymentMethodFilter,
      accountFilter,
      allocationStatusFilter,
      startDateFilter,
      endDateFilter,
      formAccountId,
      disbAccountId,
    ]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const loadReport = useCallback(async () => {
    if (!canViewReports) return;
    setReportLoading(true);
    try {
      const res = await customerAdvancesApi.getReport(reportType, {
        startDate: reportStartDate || undefined,
        endDate: reportEndDate || undefined,
        customerId: reportCustomerId ? Number(reportCustomerId) : undefined,
        status: reportStatus || undefined,
        paymentMethod: reportPaymentMethod || undefined,
        depositToAccountId: reportAccountId ? Number(reportAccountId) : undefined,
        allocationStatus: reportAllocStatus || undefined,
      });
      setReportData(res);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to generate advance report.' });
    } finally {
      setReportLoading(false);
    }
  }, [
    canViewReports,
    reportType,
    reportStartDate,
    reportEndDate,
    reportCustomerId,
    reportStatus,
    reportPaymentMethod,
    reportAccountId,
    reportAllocStatus,
  ]);

  useEffect(() => {
    if (activeTab === 'reports' && canViewReports) {
      void loadReport();
    }
  }, [activeTab, canViewReports, loadReport]);

  useEffect(() => {
    selection.setOrderedIds(advances.map(a => a.id));
  }, [advances, selection]);

  const openDetails = useCallback(
    async (advanceId: number, recordHint?: AdvanceRecord) => {
      setSelectedAdvanceId(advanceId);
      setDetailRecord(recordHint || advances.find(a => a.id === advanceId) || null);
      setDetailOpen(true);
      setDetailLoading(true);
      setDetailData(null);
      try {
        const data = await customerAdvancesApi.getAdvanceDetails(advanceId);
        setDetailData(data);
        setDetailRecord(data.advance);
      } catch (err: any) {
        setBanner({ tone: 'error', text: err?.message || 'Could not load advance details.' });
        setDetailOpen(false);
      } finally {
        setDetailLoading(false);
      }
    },
    [advances]
  );

  useEffect(() => {
    const applyTarget = (target: { recordId?: number; recordNumber?: string } | null) => {
      if (!target) return;
      const match =
        (target.recordId ? advances.find(a => a.id === target.recordId) : undefined) ||
        (target.recordNumber
          ? advances.find(a => a.advanceNumber.toLowerCase() === target.recordNumber!.toLowerCase())
          : undefined);
      if (match) {
        setActiveTab('receipts');
        setHighlightedAdvanceId(match.id);
        setSelectedAdvanceId(match.id);
        void openDetails(match.id, match);
      } else if (target.recordId) {
        setActiveTab('receipts');
        setHighlightedAdvanceId(target.recordId);
        setSelectedAdvanceId(target.recordId);
        void openDetails(target.recordId);
      }
    };
    if (advances.length > 0) {
      applyTarget(consumePendingAdvanceTarget());
    }
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ recordId?: number; recordNumber?: string }>).detail;
      applyTarget(detail);
    };
    window.addEventListener(OPEN_ADVANCE_EVENT, handler);
    return () => window.removeEventListener(OPEN_ADVANCE_EVENT, handler);
  }, [advances, openDetails]);

  const handlePrintAdvance = useCallback(
    async (advanceId: number, advanceNumber?: string) => {
      try {
        const raw = await documentsApi.getDocumentPreview('advance_payment_receipt', advanceId);
        const model = mapApiPreviewToModel(raw);
        const mapped = mapPreviewModelToPrimeDoc(model);
        if (!mapped) {
          setBanner({ tone: 'error', text: 'Advance receipt template could not be mapped.' });
          return;
        }
        openPrimePreview(
          mapped.type,
          mapped.data,
          `Advance Payment Receipt ${advanceNumber || model.documentNumber || ''}`
        );
      } catch (err: any) {
        setBanner({ tone: 'error', text: err?.message || 'Failed to load advance payment receipt PDF.' });
      }
    },
    [openPrimePreview]
  );

  const notifyBanner = useCallback(
    (msg: string, tone: 'success' | 'error' | 'warning' | 'info' = 'info') => {
      setBanner({ tone, text: msg });
    },
    []
  );

  const buildAdvanceActionContext = useCallback(
    (a: AdvanceRecord, pendingId: string | null): ActionEligibilityContext<AdvanceRecord> => ({
      record: a,
      recordStatus: a.status,
      authenticated: Boolean(user),
      permissions: permissions || [],
      role: null,
      companyId: null,
      pendingActionIds: pendingId ? [pendingId] : [],
    }),
    [user, permissions]
  );

  const buildAdvanceActionDefinitions = useCallback(
    (a: AdvanceRecord): AdvancedActionDefinition<AdvanceRecord>[] => [
      {
        id: 'view_details',
        label: 'View Details',
        moduleKey: 'customer_advances',
        entityType: 'customer_advance',
        icon: <Eye className="w-3.5 h-3.5" />,
        group: 'view',
        isEnabled: () => true,
        execute: async () => {
          await openDetails(a.id, a);
        },
      },
      {
        id: 'print_receipt',
        label: 'Print / Preview PDF',
        moduleKey: 'customer_advances',
        entityType: 'customer_advance',
        icon: <Printer className="w-3.5 h-3.5" />,
        group: 'print_export',
        isEnabled: () => true,
        execute: async () => {
          await handlePrintAdvance(a.id, a.advanceNumber);
        },
      },
      {
        id: 'send_receipt',
        label: 'Send Receipt',
        moduleKey: 'customer_advances',
        entityType: 'customer_advance',
        icon: <Mail className="w-3.5 h-3.5" />,
        group: 'communication',
        isEnabled: () => ({
          enabled: a.status !== 'reversed',
          reason: a.status === 'reversed' ? 'Reversed advances cannot be sent' : undefined,
        }),
        execute: async () => {
          setSendDoc({
            documentType: 'Advance Payment Receipt',
            documentNumber: a.advanceNumber,
            documentKind: 'advance_payment_receipt',
            documentId: a.id,
            customerId: a.customerId,
            sourceModule: 'customer_advances_table',
            recipientName: a.customerName,
            amountLabel: formatCurrency(a.amount, a.currencyCode || 'MWK'),
            statusLabel: statusLabel(a.status),
            dateLabel: a.paymentDate,
            summaryText: `Advance ${a.advanceNumber} · Available: ${formatCurrency(a.availableBalance, a.currencyCode || 'MWK')}`,
          });
        },
      },
      {
        id: 'allocate_invoice',
        label: 'Allocate to Invoice',
        moduleKey: 'customer_advances',
        entityType: 'customer_advance',
        icon: <ArrowRight className="w-3.5 h-3.5" />,
        group: 'process',
        requiredPermissions: ['customer_advances:allocate'],
        isEnabled: () => ({
          enabled: a.status !== 'reversed' && a.availableBalance > 0,
          reason:
            a.status === 'reversed'
              ? 'Reversed advance cannot be allocated'
              : a.availableBalance <= 0
                ? 'No unallocated balance remaining'
                : undefined,
        }),
        execute: async () => {
          setDetailOpen(false);
          setMultiAdvId(String(a.id));
          setMultiLines([{ invoiceId: '', amount: '' }]);
          setMultiReason('');
          setMultiAllocOpen(true);
        },
      },
      {
        id: 'request_transfer',
        label: 'Request Transfer',
        moduleKey: 'customer_advances',
        entityType: 'customer_advance',
        icon: <ArrowLeftRight className="w-3.5 h-3.5" />,
        group: 'process',
        requiredPermissions: ['customer_advances:request_transfers'],
        isEnabled: () => ({
          enabled: a.status !== 'reversed' && a.availableBalance > 0,
          reason:
            a.status === 'reversed'
              ? 'Reversed advance cannot be transferred'
              : a.availableBalance <= 0
                ? 'No available balance to transfer'
                : undefined,
        }),
        execute: async () => {
          setDetailOpen(false);
          setXferAdvanceId(String(a.id));
          setXferSourceBucket('');
          setXferDestType('quote');
          setXferDestId('');
          setXferAmount('');
          setXferReason('');
          setXferOpen(true);
        },
      },
      {
        id: 'request_refund',
        label: 'Request Refund',
        moduleKey: 'customer_advances',
        entityType: 'customer_advance',
        icon: <Undo2 className="w-3.5 h-3.5" />,
        group: 'process',
        requiredPermissions: ['customer_advances:request_refunds'],
        isEnabled: () => ({
          enabled: a.status !== 'reversed' && a.refundableBalance > 0,
          reason:
            a.status === 'reversed'
              ? 'Reversed advance cannot be refunded'
              : a.refundableBalance <= 0
                ? 'No refundable balance remaining'
                : undefined,
        }),
        execute: async () => {
          setDetailOpen(false);
          setRfdAdvanceId(String(a.id));
          setRfdAmount(String(a.refundableBalance));
          setRfdReason('');
          setRfdMethod('Bank Transfer');
          setRfdEvidenceNote('');
          setRfdEvidenceUrl('');
          setRfdOpen(true);
        },
      },
      {
        id: 'reverse_receipt',
        label: 'Reverse Receipt',
        moduleKey: 'customer_advances',
        entityType: 'customer_advance',
        icon: <RotateCcw className="w-3.5 h-3.5" />,
        group: 'danger',
        destructive: true,
        requiredPermissions: ['customer_advances:create'],
        isEnabled: () => ({
          enabled: a.status === 'posted' && a.allocatedAmount === 0 && a.refundedAmount === 0,
          reason:
            a.status !== 'posted'
              ? 'Only posted unallocated advances can be reversed'
              : a.allocatedAmount > 0 || a.refundedAmount > 0
                ? 'Cannot reverse an advance with allocations or refunds'
                : undefined,
        }),
        execute: async () => {
          setDetailOpen(false);
          setReverseTarget(a);
          setReverseReason('');
        },
      },
    ],
    [openDetails, handlePrintAdvance]
  );

  const selectedAdvanceRows = useMemo(
    () => advances.filter(a => selection.isSelected(a.id)),
    [advances, selection]
  );
  const allAdvancesSelected = advances.length > 0 && advances.every(a => selection.isSelected(a.id));

  const exportSelectedAdvances = useCallback(() => {
    downloadSafeCsv(
      'customer-advances-selection.csv',
      ['Advance #', 'Customer', 'Department', 'Source Doc', 'Branch', 'Date', 'Original', 'Allocated', 'Unallocated', 'Status'],
      selectedAdvanceRows.map(a => [
        a.advanceNumber,
        a.customerName,
        a.departmentCode || statusLabel(a.customerAccountRole),
        a.sourceNumber || 'Unallocated',
        a.receivingBranchName || '',
        a.paymentDate,
        a.amount,
        a.allocatedAmount,
        a.availableBalance,
        a.status,
      ])
    );
    notifyBanner(`Exported ${selectedAdvanceRows.length} advance receipt(s)`, 'success');
  }, [selectedAdvanceRows, notifyBanner]);

  const resetCreateForm = () => {
    setFormCustomerId('');
    setFormBranchId('');
    setFormSourceType('unallocated');
    setFormSourceId('');
    setFormPaymentDate(todayIso());
    setFormPaymentMethod('Bank Transfer');
    setFormRefNumber('');
    setFormExternalPaymentRef('');
    setFormDescription('');
    setFormRelatedQuoteId('');
    setFormRelatedSoId('');
    setFormRelatedContractId('');
    setFormRelatedInvoiceId('');
    setFormAmount('');
    setFormEvidenceNote('');
    setFormEvidenceUrl('');
    setFormMemo('');
    if (options?.financialAccounts.length) {
      setFormAccountId(String(options.financialAccounts[0].id));
    }
  };

  const filteredBranches = useMemo(() => {
    if (!options || !formCustomerId) return [];
    const cid = Number(formCustomerId);
    return options.branches.filter(b => b.customerId === cid);
  }, [options, formCustomerId]);

  const filteredQuotesForReceipt = useMemo(() => {
    if (!options || !formCustomerId) return [];
    const cid = Number(formCustomerId);
    return options.eligibleQuotes.filter(q => q.customerId === cid);
  }, [options, formCustomerId]);

  const filteredSosForReceipt = useMemo(() => {
    if (!options || !formCustomerId) return [];
    const cid = Number(formCustomerId);
    return options.eligibleSalesOrders.filter(so => so.customerId === cid);
  }, [options, formCustomerId]);

  const filteredContractsForReceipt = useMemo(() => {
    if (!options || !formCustomerId) return [];
    const cid = Number(formCustomerId);
    return (options.eligibleContracts || []).filter(c => c.customerId === cid);
  }, [options, formCustomerId]);

  const filteredInvoicesForReceipt = useMemo(() => {
    if (!options || !formCustomerId) return [];
    const cid = Number(formCustomerId);
    return options.openInvoices.filter(inv => inv.customerId === cid);
  }, [options, formCustomerId]);

  const eligibleInvoicesForRealloc = useMemo(() => {
    if (!options || !reallocTarget) return [];
    const targetAdv = advances.find(a => a.id === reallocTarget.advanceId) || detailData?.advance || null;
    const custId = reallocTarget.customerId ?? targetAdv?.customerId;
    if (!custId) return [];
    return options.openInvoices.filter(
      inv =>
        inv.customerId === custId &&
        (!targetAdv ||
          targetAdv.receivingBranchId === null ||
          inv.branchId === null ||
          inv.branchId === targetAdv.receivingBranchId)
    );
  }, [options, reallocTarget, advances, detailData]);

  const selectedTransferAdvance = useMemo(
    () => advances.find(a => String(a.id) === xferAdvanceId) || null,
    [advances, xferAdvanceId]
  );

  const transferDestOptions = useMemo(() => {
    if (!options || !selectedTransferAdvance) return [];
    const deptId = selectedTransferAdvance.departmentCustomerId;
    if (xferDestType === 'quote') {
      return options.eligibleQuotes
        .filter(q => q.customerId === deptId)
        .filter(q => !(selectedTransferAdvance.sourceType === 'quote' && selectedTransferAdvance.sourceId === q.id))
        .map(q => ({
          id: q.id,
          label: `${q.quoteNumber} (${formatCurrency(q.total, 'MWK')}) — ${q.status}`,
        }));
    }
    return options.eligibleSalesOrders
      .filter(so => so.customerId === deptId)
      .filter(so => !(selectedTransferAdvance.sourceType === 'sales_order' && selectedTransferAdvance.sourceId === so.id))
      .map(so => ({
        id: so.id,
        label: `${so.salesOrderNumber} (${formatCurrency(so.total, 'MWK')}) — ${so.status}`,
      }));
  }, [options, selectedTransferAdvance, xferDestType]);

  const selectedMultiAdvance = useMemo(
    () => advances.find(a => String(a.id) === multiAdvId) || null,
    [advances, multiAdvId]
  );

  const eligibleInvoicesForMulti = useMemo(() => {
    if (!options || !selectedMultiAdvance) return [];
    return options.openInvoices.filter(
      inv =>
        inv.customerId === selectedMultiAdvance.customerId &&
        (selectedMultiAdvance.receivingBranchId === null ||
          inv.branchId === null ||
          inv.branchId === selectedMultiAdvance.receivingBranchId)
    );
  }, [options, selectedMultiAdvance]);

  const selectedRefundAdvance = useMemo(
    () => advances.find(a => String(a.id) === rfdAdvanceId) || null,
    [advances, rfdAdvanceId]
  );

  const handleCreateReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    if (!formCustomerId || !formAccountId || !formAmount) {
      setBanner({ tone: 'error', text: 'Customer, deposit account, and amount are required.' });
      return;
    }
    if (formSourceType !== 'unallocated' && !formSourceId) {
      setBanner({ tone: 'error', text: `Select an eligible ${formSourceType === 'quote' ? 'quotation' : 'sales order'}.` });
      return;
    }
    setSaving(true);
    try {
      const res = await customerAdvancesApi.createReceipt({
        customerId: Number(formCustomerId),
        receivingBranchId: formBranchId ? Number(formBranchId) : null,
        sourceType: formSourceType,
        sourceId: formSourceType === 'unallocated' ? null : Number(formSourceId),
        paymentDate: formPaymentDate,
        paymentMethod: formPaymentMethod,
        referenceNumber: formRefNumber.trim() || null,
        externalPaymentReference: formExternalPaymentRef.trim() || null,
        description: formDescription.trim() || null,
        relatedQuoteId: formRelatedQuoteId ? Number(formRelatedQuoteId) : null,
        relatedSalesOrderId: formRelatedSoId ? Number(formRelatedSoId) : null,
        relatedContractId: formRelatedContractId ? Number(formRelatedContractId) : null,
        relatedInvoiceId: formRelatedInvoiceId ? Number(formRelatedInvoiceId) : null,
        depositToAccountId: Number(formAccountId),
        amount: formAmount.trim(),
        supportingEvidenceNote: formEvidenceNote.trim() || null,
        supportingEvidenceUrl: formEvidenceUrl.trim() || null,
        memo: formMemo.trim() || null,
      });
      const excessNote =
        res.excessAmount > 0
          ? ` Excess of ${formatCurrency(res.excessAmount, 'MWK')} retained as unallocated liability.`
          : '';
      setBanner({
        tone: 'success',
        text: `Advance receipt ${res.advance.advanceNumber} posted to liability account (GL 2320).${excessNote}`,
      });
      setCreateOpen(false);
      resetCreateForm();
      await loadAll(true);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to record advance receipt.' });
    } finally {
      setSaving(false);
    }
  };

  const handleReverseReceipt = async () => {
    if (!reverseTarget || !reverseReason.trim()) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.reverseReceipt(reverseTarget.id, reverseReason.trim());
      setBanner({
        tone: 'success',
        text: `Advance ${res.advance.advanceNumber} reversed with controlled reversal journal.`,
      });
      setReverseTarget(null);
      setReverseReason('');
      await loadAll(true);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to reverse advance receipt.' });
    } finally {
      setSaving(false);
    }
  };

  const handleReverseAllocation = async () => {
    if (!reverseAllocTarget || !reverseAllocReason.trim()) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.reverseAllocation(
        reverseAllocTarget.id,
        reverseAllocReason.trim()
      );
      setBanner({
        tone: 'success',
        text: `Allocation reversed (${formatCurrency(res.restoredAmount, 'MWK')}) and restored to ${res.advanceNumber}.`,
      });
      const refreshId = detailData?.advance?.id ?? reverseAllocTarget.advanceId;
      setReverseAllocTarget(null);
      setReverseAllocReason('');
      await loadAll(true);
      if (detailOpen && refreshId) {
        await openDetails(refreshId);
      }
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to reverse allocation.' });
    } finally {
      setSaving(false);
    }
  };

  const handleReallocateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reallocTarget || !reallocReason.trim()) return;
    const cleanLines = reallocLines
      .filter(l => l.invoiceId && l.amount.trim())
      .map(l => ({ invoiceId: Number(l.invoiceId), amount: l.amount.trim() }));
    if (cleanLines.length === 0) {
      setBanner({ tone: 'error', text: 'Add at least one destination invoice line.' });
      return;
    }
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.reallocate(reallocTarget.advanceId, {
        reverseAllocationId: reallocTarget.id,
        allocations: cleanLines,
        reason: reallocReason.trim(),
      });
      setBanner({
        tone: 'success',
        text: `Reallocated ${formatCurrency(res.reallocated?.allocatedTotal ?? reallocTarget.amount, 'MWK')} atomically to ${cleanLines.length} invoice(s).`,
      });
      const refreshId = reallocTarget.advanceId;
      setReallocTarget(null);
      setReallocReason('');
      setReallocLines([{ invoiceId: '', amount: '' }]);
      await loadAll(true);
      if (detailOpen && refreshId) {
        await openDetails(refreshId);
      }
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to reallocate customer advance.' });
    } finally {
      setSaving(false);
    }
  };

  const loadSuggestions = async (invoiceIdStr: string) => {
    setSelectedInvoiceId(invoiceIdStr);
    setSuggestionsData(null);
    setSuggestedAmounts({});
    if (!invoiceIdStr) return;
    setSuggestionsLoading(true);
    try {
      const data = await customerAdvancesApi.getSuggestionsForInvoice(Number(invoiceIdStr));
      setSuggestionsData(data);
      const init: Record<number, string> = {};
      for (const s of data.suggestions) {
        init[s.advanceId] = s.suggestedAmount > 0 ? s.suggestedAmount.toFixed(2) : '';
      }
      setSuggestedAmounts(init);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Could not load allocation suggestions.' });
    } finally {
      setSuggestionsLoading(false);
    }
  };

  const handleApplySuggestion = async (s: AdvanceSuggestion) => {
    if (!suggestionsData) return;
    const raw = (suggestedAmounts[s.advanceId] || '').trim();
    const amt = Number(raw);
    if (!raw || Number.isNaN(amt) || amt <= 0) {
      setBanner({ tone: 'error', text: 'Enter an allocation amount greater than zero.' });
      return;
    }
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.allocate(s.advanceId, {
        allocations: [
          {
            invoiceId: suggestionsData.invoiceId,
            amount: raw,
            sourceDocType: s.sourceDocType,
            sourceDocId: s.sourceDocId,
          },
        ],
        reason: `Allocated from suggestion for ${suggestionsData.invoiceNumber}`,
      });
      setBanner({
        tone: 'success',
        text: `Allocated ${formatCurrency(res.allocatedTotal, 'MWK')} from ${res.advanceNumber} to ${suggestionsData.invoiceNumber}.`,
      });
      await loadAll(true);
      await loadSuggestions(String(suggestionsData.invoiceId));
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to allocate customer advance.' });
    } finally {
      setSaving(false);
    }
  };

  const handleMultiAllocate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!multiAdvId) return;
    const cleanLines = multiLines
      .filter(l => l.invoiceId && l.amount.trim())
      .map(l => ({ invoiceId: Number(l.invoiceId), amount: l.amount.trim() }));
    if (cleanLines.length === 0) {
      setBanner({ tone: 'error', text: 'Add at least one invoice allocation line.' });
      return;
    }
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.allocate(Number(multiAdvId), {
        allocations: cleanLines,
        reason: multiReason.trim() || 'Multi-invoice advance allocation',
      });
      setBanner({
        tone: 'success',
        text: `Posted ${res.allocations.length} allocation(s) totaling ${formatCurrency(res.allocatedTotal, 'MWK')} from ${res.advanceNumber}.`,
      });
      setMultiAllocOpen(false);
      setMultiAdvId('');
      setMultiLines([{ invoiceId: '', amount: '' }]);
      setMultiReason('');
      await loadAll(true);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Multi-invoice allocation failed.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRequestTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTransferAdvance || !xferDestId || !xferAmount.trim() || !xferReason.trim()) {
      setBanner({ tone: 'error', text: 'Complete all required transfer fields.' });
      return;
    }
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.requestTransfer({
        advanceId: selectedTransferAdvance.id,
        sourceDocType: selectedTransferAdvance.sourceType,
        sourceDocId: selectedTransferAdvance.sourceId,
        destDocType: xferDestType,
        destDocId: Number(xferDestId),
        amount: xferAmount.trim(),
        reason: xferReason.trim(),
      });
      setBanner({
        tone: 'success',
        text: `Transfer request ${res.transfer.transferNumber} submitted for independent approval.`,
      });
      setXferOpen(false);
      setXferAdvanceId('');
      setXferDestId('');
      setXferAmount('');
      setXferReason('');
      setXferSourceBucket('');
      await loadAll(true);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to submit transfer request.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRequestRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rfdAdvanceId || !rfdAmount.trim() || !rfdReason.trim()) {
      setBanner({ tone: 'error', text: 'Select an advance, enter amount, and provide a reason.' });
      return;
    }
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.requestRefund({
        advanceId: Number(rfdAdvanceId),
        amount: rfdAmount.trim(),
        reason: rfdReason.trim(),
        paymentMethod: rfdMethod,
        supportingEvidenceNote: rfdEvidenceNote.trim() || null,
        supportingEvidenceUrl: rfdEvidenceUrl.trim() || null,
      });
      setBanner({
        tone: 'success',
        text: `Refund request ${res.refund.refundNumber} submitted for independent approval.`,
      });
      setRfdOpen(false);
      setRfdAdvanceId('');
      setRfdAmount('');
      setRfdReason('');
      setRfdEvidenceNote('');
      setRfdEvidenceUrl('');
      await loadAll(true);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to submit refund request.' });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDecision = async () => {
    if (!decisionModal) return;
    setSaving(true);
    setBanner(null);
    try {
      if (decisionModal.kind === 'transfer') {
        const res = await customerAdvancesApi.decideTransfer(
          decisionModal.id,
          decisionModal.decision,
          decisionNote.trim()
        );
        setBanner({
          tone: 'success',
          text: `Transfer ${res.transfer.transferNumber} ${res.transfer.status}.`,
        });
      } else {
        const res = await customerAdvancesApi.decideRefund(
          decisionModal.id,
          decisionModal.decision,
          decisionNote.trim()
        );
        setBanner({
          tone: 'success',
          text:
            res.refund.status === 'approved'
              ? `Refund ${res.refund.refundNumber} approved. Separate disbursement is still required.`
              : `Refund ${res.refund.refundNumber} rejected.`,
        });
      }
      setDecisionModal(null);
      setDecisionNote('');
      await loadAll(true);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to record decision.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDisburseRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disbTarget || !disbAccountId || !disbDate) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await customerAdvancesApi.disburseRefund(disbTarget.id, {
        payoutAccountId: Number(disbAccountId),
        paymentMethod: disbMethod,
        disbursementDate: disbDate,
        referenceNumber: disbRef.trim() || null,
        supportingEvidenceNote: disbEvidenceNote.trim() || null,
        supportingEvidenceUrl: disbEvidenceUrl.trim() || null,
      });
      setBanner({
        tone: 'success',
        text: `Refund ${res.refund.refundNumber} disbursed via ${res.refund.paymentMethod} and posted to bank & general ledger.`,
      });
      setDisbTarget(null);
      setDisbRef('');
      setDisbEvidenceNote('');
      setDisbEvidenceUrl('');
      await loadAll(true);
    } catch (err: any) {
      setBanner({ tone: 'error', text: err?.message || 'Failed to disburse refund.' });
    } finally {
      setSaving(false);
    }
  };

  const tabs: TabOption<TabId>[] = useMemo(() => {
    const list: TabOption<TabId>[] = [
      { id: 'overview', label: 'Overview', icon: <Wallet className="h-3.5 w-3.5" /> },
      { id: 'receipts', label: 'Advance Receipts', icon: <Landmark className="h-3.5 w-3.5" />, badge: overview?.activeReceiptCount || undefined },
      { id: 'allocations', label: 'Allocations', icon: <FileSpreadsheet className="h-3.5 w-3.5" /> },
      {
        id: 'transfers',
        label: 'Transfers',
        icon: <ArrowLeftRight className="h-3.5 w-3.5" />,
        badge: overview?.pendingTransferApprovals || undefined,
      },
      {
        id: 'refunds',
        label: 'Refunds',
        icon: <Undo2 className="h-3.5 w-3.5" />,
        badge:
          overview && overview.pendingRefundApprovals + overview.outstandingRefundDisbursements > 0
            ? overview.pendingRefundApprovals + overview.outstandingRefundDisbursements
            : undefined,
      },
    ];
    if (canViewReports) {
      list.push({ id: 'reports', label: 'Reports', icon: <BarChart3 className="h-3.5 w-3.5" /> });
    }
    if (canReconcile) {
      list.push({ id: 'reconciliation', label: 'Reconciliation', icon: <Scale className="h-3.5 w-3.5" /> });
    }
    return list;
  }, [canReconcile, canViewReports, overview]);

  const availableAdvances = useMemo(
    () => advances.filter(a => a.status !== 'reversed' && a.refundableBalance > 0),
    [advances]
  );

  if (loading) {
    return (
      <PageShell>
        <LoadingState label="Loading customer advances…" />
      </PageShell>
    );
  }

  if (error && !overview) {
    return (
      <PageShell>
        <ErrorState message={error} onRetry={() => void loadAll(false)} />
      </PageShell>
    );
  }

  return (
    <PageShell>
      {detailOpen ? (
        <AdvanceDetailsWorkspace
          detail={detailData}
          recordHint={detailRecord}
          loading={detailLoading}
          onBack={() => {
            setDetailOpen(false);
            setDetailData(null);
            setDetailRecord(null);
          }}
          onRefresh={() => {
            const id = detailData?.advance?.id ?? detailRecord?.id;
            if (id) void openDetails(id, detailData?.advance ?? detailRecord ?? undefined);
          }}
          onPrint={(adv) => void handlePrintAdvance(adv.id, adv.advanceNumber)}
          onSend={(adv) =>
            setSendDoc({
              documentType: 'Advance Payment Receipt',
              documentNumber: adv.advanceNumber,
              documentKind: 'advance_payment_receipt',
              documentId: adv.id,
              customerId: adv.customerId,
              sourceModule: 'customer_advances_workspace',
              recipientName: adv.customerName,
              amountLabel: formatCurrency(adv.amount, adv.currencyCode || 'MWK'),
              statusLabel: statusLabel(adv.status),
              dateLabel: adv.paymentDate,
              summaryText: `Advance ${adv.advanceNumber} · Available: ${formatCurrency(adv.availableBalance, adv.currencyCode || 'MWK')}`,
            })
          }
          canReverseAllocation={canReverseAllocation}
          canViewAudit={canViewAudit}
          onReverseAllocation={(al) => {
            setReverseAllocTarget(al);
            setReverseAllocReason('');
          }}
          onReallocate={(al) => {
            setReallocTarget(al);
            setReallocLines([{ invoiceId: '', amount: al.amount.toFixed(2) }]);
            setReallocReason(`Reallocated from ${al.invoiceNumber}`);
          }}
          actionsSlot={
            (detailData?.advance ?? detailRecord)
              ? (() => {
                  const rec = (detailData?.advance ?? detailRecord)!;
                  const ctx = buildAdvanceActionContext(rec, pendingActionId);
                  const resolved = resolveActions(buildAdvanceActionDefinitions(rec), ctx).filter(
                    (r) => !['view_details', 'print_receipt', 'send_receipt'].includes(r.definition.id)
                  );
                  return (
                    <>
                      {resolved.map((action) => {
                        const executable = isActionExecutable(action);
                        return (
                          <Button
                            key={action.definition.id}
                            size="sm"
                            variant={action.definition.destructive ? 'danger' : 'secondary'}
                            disabled={!executable}
                            title={!executable ? action.evaluation.reason : undefined}
                            onClick={() => void action.definition.execute?.(ctx, { notify: notifyBanner })}
                          >
                            {action.definition.icon}
                            {action.definition.label}
                          </Button>
                        );
                      })}
                    </>
                  );
                })()
              : undefined
          }
        />
      ) : (
        <>
      <PageHeader
        title="Customer Advances"
        subtitle="Manage verified pre-invoice receipts, liability accounting, invoice allocations, same-department transfers, and controlled refunds."
        icon={<Wallet className="h-4 w-4" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadAll(true)}
              disabled={refreshing}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canCreate && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  resetCreateForm();
                  setCreateOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Record Advance Receipt
              </Button>
            )}
          </div>
        }
      />

      {banner && (
        <div className="mb-3">
          <InlineAlert tone={banner.tone} onDismiss={() => setBanner(null)}>
            {banner.text}
          </InlineAlert>
        </div>
      )}

      <div className="mb-4">
        <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} ariaLabel="Customer advances sections" />
      </div>

      {/* ── OVERVIEW TAB ───────────────────────────────────────────────────── */}
      {activeTab === 'overview' && overview && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <MetricTile
              label="Total Received"
              value={formatCurrency(overview.totalAdvancesReceived, 'MWK')}
              hint={`${overview.activeReceiptCount} active receipt(s)`}
              tone="blue"
              icon={<Landmark className="h-4 w-4" />}
            />
            <MetricTile
              label="Available / Unallocated"
              value={formatCurrency(overview.totalUnallocated, 'MWK')}
              hint={`${overview.unallocatedCount ?? 0} unallocated receipt(s)`}
              tone="neutral"
              icon={<Wallet className="h-4 w-4" />}
            />
            <MetricTile
              label="Partially Allocated"
              value={formatCurrency(overview.partiallyAllocatedAmount ?? 0, 'MWK')}
              hint={`${overview.partiallyAllocatedCount ?? 0} receipt(s) carrying balance`}
              tone="amber"
              icon={<FileSpreadsheet className="h-4 w-4" />}
            />
            <MetricTile
              label="Fully Allocated"
              value={formatCurrency(overview.fullyAllocatedAmount ?? overview.totalAllocated, 'MWK')}
              hint={`${overview.fullyAllocatedCount ?? 0} receipt(s) fully applied`}
              tone="emerald"
              icon={<CheckCircle2 className="h-4 w-4" />}
            />
            <MetricTile
              label="Total Refunded"
              value={formatCurrency(overview.totalRefunded, 'MWK')}
              hint={`${overview.outstandingRefundDisbursements} awaiting payout`}
              tone={overview.totalRefunded > 0 ? 'rose' : 'neutral'}
              icon={<Undo2 className="h-4 w-4" />}
            />
            <MetricTile
              label={`Outstanding Liability (GL ${overview.liabilityAccountCode || '2320'})`}
              value={formatCurrency(overview.outstandingLiability ?? overview.totalUnallocated, 'MWK')}
              hint={`${overview.liabilityAccountName || 'Customer Advances Liability'} · ${formatCurrency(overview.totalUnallocated, 'MWK')} unallocated (subledger)`}
              tone="blue"
              icon={<Scale className="h-4 w-4" />}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <MetricTile
              label="Pending Transfer Approvals"
              value={String(overview.pendingTransferApprovals)}
              hint={formatCurrency(overview.pendingTransferAmount, 'MWK')}
              tone={overview.pendingTransferApprovals > 0 ? 'amber' : 'neutral'}
              icon={<ArrowLeftRight className="h-4 w-4" />}
            />
            <MetricTile
              label="Pending Refund Approvals"
              value={String(overview.pendingRefundApprovals)}
              hint={formatCurrency(overview.pendingRefundAmount, 'MWK')}
              tone={overview.pendingRefundApprovals > 0 ? 'amber' : 'neutral'}
              icon={<ShieldCheck className="h-4 w-4" />}
            />
            <MetricTile
              label="Approved Refunds Awaiting Payout"
              value={String(overview.outstandingRefundDisbursements)}
              hint={formatCurrency(overview.outstandingRefundDisbursementAmount, 'MWK')}
              tone={overview.outstandingRefundDisbursements > 0 ? 'rose' : 'neutral'}
              icon={<Send className="h-4 w-4" />}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel
              title="Recent Advance Receipts"
              description="Distinct from contract retainers (2300), invoice payments, and customer wallets (2310) — posted to GL 2320."
              actions={
                <Button variant="ghost" size="sm" onClick={() => setActiveTab('receipts')}>
                  View All
                </Button>
              }
            >
              {advances.length === 0 ? (
                <EmptyState
                  title="No customer advances yet"
                  description="Record a manually verified pre-invoice advance receipt to get started."
                />
              ) : (
                <DataTableShell>
                  <table className="table w-full text-xs">
                    <thead>
                      <tr>
                        <th>Advance #</th>
                        <th>Customer</th>
                        <th>Source</th>
                        <th className="text-right">Unallocated</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {advances.slice(0, 6).map(a => {
                        const isSelected = selection.isSelected(a.id);
                        const isHighlighted = highlightedAdvanceId === a.id || selectedAdvanceId === a.id;
                        return (
                          <tr
                            key={a.id}
                            className={`cursor-pointer ${
                              a.status === 'reversed' ? 'opacity-60' : ''
                            } ${
                              isHighlighted || isSelected
                                ? 'bg-blue-50/70 dark:bg-blue-900/20'
                                : ''
                            }`}
                            onClick={() => void openDetails(a.id, a)}
                            onContextMenu={e => {
                              e.preventDefault();
                              setSelectedAdvanceId(a.id);
                              setRowContextMenu({ x: e.clientX, y: e.clientY, record: a });
                            }}
                          >
                            <td className="font-mono font-medium">{a.advanceNumber}</td>
                            <td>{a.customerName}</td>
                            <td>{a.sourceNumber || 'Unallocated'}</td>
                            <td className="text-right font-mono">{formatCurrency(a.availableBalance, 'MWK')}</td>
                            <td>
                              <StatusBadge tone={statusTone(a.status)}>{statusLabel(a.status)}</StatusBadge>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>

            <Panel
              title="Control & Approval Summary"
              description="Key workflow safeguards enforced on server and database."
              actions={
                canReconcile ? (
                  <Button variant="ghost" size="sm" onClick={() => setActiveTab('reconciliation')}>
                    Open Reconciliation
                  </Button>
                ) : undefined
              }
            >
              <div className="space-y-2 text-xs">
                <SummaryRow label="Total Refunded (Disbursed)" value={formatCurrency(overview.totalRefunded, 'MWK')} />
                <SummaryRow label="Pending Transfer Requests" value={`${overview.pendingTransferApprovals} (${formatCurrency(overview.pendingTransferAmount, 'MWK')})`} />
                <SummaryRow label="Pending Refund Approvals" value={`${overview.pendingRefundApprovals} (${formatCurrency(overview.pendingRefundAmount, 'MWK')})`} />
                <SummaryRow label="Approved Refunds Awaiting Payout" value={`${overview.outstandingRefundDisbursements} (${formatCurrency(overview.outstandingRefundDisbursementAmount, 'MWK')})`} />
                {reconciliation && (
                  <div className="mt-3 flex items-center justify-between rounded-lg border border-border bg-surface-muted px-3 py-2">
                    <span className="font-medium text-text-primary">GL {reconciliation.liabilityAccount.code || '2320'} Reconciliation</span>
                    <StatusBadge tone={reconciliation.isReconciled ? 'success' : 'danger'}>
                      {reconciliation.isReconciled
                        ? 'Reconciled'
                        : `Variance ${formatCurrency(reconciliation.variance, 'MWK')}`}
                    </StatusBadge>
                  </div>
                )}
              </div>
            </Panel>
          </div>
        </div>
      )}

      {/* ── RECEIPTS TAB ───────────────────────────────────────────────────── */}
      {activeTab === 'receipts' && (
        <Panel
          title="Advance Receipts"
          description="Immutable verified receipts linked to accepted quotations, confirmed sales orders, or unallocated departmental ownership."
        >
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative lg:col-span-2">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-text-muted" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search advance #, reference, external ref, description, customer…"
                className="pl-8"
              />
            </div>
            <Select value={customerFilter} onChange={e => setCustomerFilter(e.target.value)}>
              <option value="">All Customers</option>
              {(options?.customers || []).map(c => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All Statuses</option>
              <option value="posted">Posted</option>
              <option value="partially_allocated">Partially Allocated</option>
              <option value="allocated">Allocated</option>
              <option value="partially_refunded">Partially Refunded</option>
              <option value="refunded">Refunded</option>
              <option value="reversed">Reversed</option>
            </Select>
            <Select value={allocationStatusFilter} onChange={e => setAllocationStatusFilter(e.target.value)}>
              <option value="">All Allocation States</option>
              <option value="unallocated">Unallocated</option>
              <option value="partially_allocated">Partially Allocated</option>
              <option value="fully_allocated">Fully Allocated</option>
            </Select>
            <Select value={paymentMethodFilter} onChange={e => setPaymentMethodFilter(e.target.value)}>
              <option value="">All Methods</option>
              {PAYMENT_METHODS.map(m => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
            <Select value={accountFilter} onChange={e => setAccountFilter(e.target.value)}>
              <option value="">All Cash / Bank Accounts</option>
              {(options?.financialAccounts || []).map(acc => (
                <option key={acc.id} value={String(acc.id)}>
                  {acc.code ? `${acc.code} — ` : ''}{acc.name}
                </option>
              ))}
            </Select>
            <Select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}>
              <option value="">All Source Types</option>
              <option value="unallocated">Standalone / Unallocated</option>
              <option value="quote">Accepted Quotation</option>
              <option value="sales_order">Confirmed Sales Order</option>
              <option value="printing_contract">Printing Contract</option>
            </Select>
            <Input type="date" value={startDateFilter} onChange={e => setStartDateFilter(e.target.value)} aria-label="From date" />
            <Input type="date" value={endDateFilter} onChange={e => setEndDateFilter(e.target.value)} aria-label="To date" />
            {(search || statusFilter || sourceFilter || customerFilter || paymentMethodFilter || accountFilter || allocationStatusFilter || startDateFilter || endDateFilter) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('');
                  setSourceFilter('');
                  setCustomerFilter('');
                  setPaymentMethodFilter('');
                  setAccountFilter('');
                  setAllocationStatusFilter('');
                  setStartDateFilter('');
                  setEndDateFilter('');
                }}
              >
                Clear Filters
              </Button>
            )}
          </div>

          <TableSelectionBar
            count={selectedAdvanceRows.length}
            onExportCsv={exportSelectedAdvances}
            onClear={() => selection.clear()}
          />

          {advances.length === 0 ? (
            <EmptyState
              title="No matching advance receipts"
              description="Adjust filters or record a new verified customer advance receipt."
            />
          ) : isCompactCardLayout ? (
            <>
              <CompactSelectAllBar
                checked={allAdvancesSelected}
                onToggle={() =>
                  allAdvancesSelected ? selection.clear() : selection.selectAll(advances.map(a => a.id))
                }
                label="Select all advance receipts"
              />
              <div className="compact-txn-list">
                {advances.map(a => {
                  const ctx = buildAdvanceActionContext(a, pendingActionId);
                  const resolved = resolveActions(buildAdvanceActionDefinitions(a), ctx);
                  const isSelected = selection.isSelected(a.id);
                  const isHighlighted = highlightedAdvanceId === a.id || selectedAdvanceId === a.id;
                  return (
                    <CompactTransactionCard
                      key={a.id}
                      recordId={`advance-${a.id}`}
                      selected={isSelected}
                      highlighted={isHighlighted}
                      onToggleSelect={() => selection.toggle(a.id)}
                      selectLabel={`Select ${a.advanceNumber}`}
                      muted={a.status === 'reversed'}
                      onClick={() => {
                        setHighlightedAdvanceId(null);
                        void openDetails(a.id, a);
                      }}
                      onContextMenu={e => {
                        e.preventDefault();
                        setSelectedAdvanceId(a.id);
                        setRowContextMenu({ x: e.clientX, y: e.clientY, record: a });
                      }}
                      primaryId={a.advanceNumber}
                      badge={
                        <CompactStatusPill tone={a.status === 'reversed' ? 'neutral' : a.availableBalance > 0 ? 'open' : 'paid'}>
                          {statusLabel(a.status)}
                        </CompactStatusPill>
                      }
                      amount={formatCurrency(a.amount, a.currencyCode || 'MWK')}
                      amountTone={a.status === 'reversed' ? 'paid' : 'positive'}
                      subtitle={`${a.customerName} · ${a.paymentMethod}${a.sourceNumber ? ` (${a.sourceNumber})` : ''}`}
                      meta={
                        <>
                          <span>{formatCompactTxnDate(a.paymentDate)}</span>
                          <span aria-hidden="true">·</span>
                          <span>Avail: {formatCurrency(a.availableBalance, a.currencyCode || 'MWK')}</span>
                        </>
                      }
                      actions={
                        resolved.length > 0 ? (
                          <TransactionActionMenu
                            label={`Actions for ${a.advanceNumber}`}
                            actions={resolved}
                            executionContext={ctx}
                            idempotencyRecordKey={a.id}
                            notify={notifyBanner}
                            triggerVariant="ghost"
                          />
                        ) : undefined
                      }
                    />
                  );
                })}
              </div>
            </>
          ) : (
            <DataTableShell>
              <table className="table w-full text-xs">
                <thead>
                  <tr>
                    <th className="w-8">
                      <input
                        type="checkbox"
                        aria-label="Select all advance receipts"
                        checked={allAdvancesSelected}
                        onChange={() =>
                          allAdvancesSelected ? selection.clear() : selection.selectAll(advances.map(a => a.id))
                        }
                      />
                    </th>
                    <th>Receipt Ref</th>
                    <th>Customer</th>
                    <th>Method</th>
                    <th>Source / Ref</th>
                    <th>Date</th>
                    <th className="text-right">Original</th>
                    <th className="text-right">Allocated</th>
                    <th className="text-right">Refunded</th>
                    <th className="text-right">Available</th>
                    <th>Created By</th>
                    <th>Status</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {advances.map(a => {
                    const ctx = buildAdvanceActionContext(a, pendingActionId);
                    const resolved = resolveActions(buildAdvanceActionDefinitions(a), ctx);
                    const isSelected = selection.isSelected(a.id);
                    const isHighlighted = highlightedAdvanceId === a.id;
                    const isRowSelected = selectedAdvanceId === a.id;
                    return (
                      <tr
                        key={a.id}
                        data-record-id={`advance-${a.id}`}
                        data-highlighted={isHighlighted ? 'true' : undefined}
                        onClick={() => {
                          setHighlightedAdvanceId(null);
                          void openDetails(a.id, a);
                        }}
                        onContextMenu={e => {
                          e.preventDefault();
                          setSelectedAdvanceId(a.id);
                          setRowContextMenu({ x: e.clientX, y: e.clientY, record: a });
                        }}
                        className={`cursor-pointer ${
                          a.status === 'reversed' ? 'opacity-60' : ''
                        } ${
                          isHighlighted
                            ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80'
                            : isSelected
                              ? 'bg-blue-50/70 dark:bg-blue-900/20'
                              : isRowSelected
                                ? 'bg-blue-50/70 dark:bg-blue-900/20 ring-1 ring-inset ring-blue-200 dark:ring-blue-800'
                                : ''
                        }`}
                      >
                        <td className="align-top" onClick={e => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${a.advanceNumber}`}
                            checked={isSelected}
                            onChange={e =>
                              selection.toggle(a.id, { shiftKey: (e.nativeEvent as MouseEvent).shiftKey })
                            }
                          />
                        </td>
                        <td>
                          <div className="font-mono font-medium">{a.advanceNumber}</div>
                          {a.referenceNumber && <div className="text-text-muted">{a.referenceNumber}</div>}
                          {a.externalPaymentReference && (
                            <div className="font-mono text-[10px] text-text-muted">Ext: {a.externalPaymentReference}</div>
                          )}
                        </td>
                        <td>
                          <div>{a.customerName}</div>
                          {a.receivingBranchName && <div className="text-[10px] text-text-muted">{a.receivingBranchName}</div>}
                        </td>
                        <td>{a.paymentMethod}</td>
                        <td>
                          {a.sourceNumber ? (
                            <span>
                              {a.sourceType === 'quote' ? 'Quote' : a.sourceType === 'printing_contract' ? 'Contract' : 'SO'}: <span className="font-mono">{a.sourceNumber}</span>
                            </span>
                          ) : a.relatedQuoteNumber || a.relatedSalesOrderNumber || a.relatedContractNumber || a.relatedInvoiceNumber ? (
                            <span className="font-mono text-[11px] text-text-muted">
                              {a.relatedQuoteNumber || a.relatedSalesOrderNumber || a.relatedContractNumber || a.relatedInvoiceNumber}
                            </span>
                          ) : (
                            <span className="text-text-muted">Standalone</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap">{a.paymentDate}</td>
                        <td className="text-right font-mono">{formatCurrency(a.amount, 'MWK')}</td>
                        <td className="text-right font-mono">{formatCurrency(a.allocatedAmount, 'MWK')}</td>
                        <td className="text-right font-mono">{formatCurrency(a.refundedAmount, 'MWK')}</td>
                        <td className="text-right font-mono font-medium">{formatCurrency(a.availableBalance, 'MWK')}</td>
                        <td className="text-text-muted">{a.createdByUsername || '—'}</td>
                        <td>
                          <StatusBadge tone={statusTone(a.status)}>{statusLabel(a.status)}</StatusBadge>
                        </td>
                        <td className="text-right" onClick={e => e.stopPropagation()}>
                          {resolved.length > 0 && (
                            <TransactionActionMenu
                              label={`Actions for ${a.advanceNumber}`}
                              actions={resolved}
                              executionContext={ctx}
                              idempotencyRecordKey={a.id}
                              notify={notifyBanner}
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </Panel>
      )}

      {/* ── ALLOCATIONS TAB ────────────────────────────────────────────────── */}
      {activeTab === 'allocations' && (
        <div className="space-y-4">
          <Panel
            title="Suggested Invoice Allocations"
            description="Select an open invoice to see eligible customer advances in priority order. Adjust amounts and confirm before posting."
            actions={
              canAllocate ? (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setMultiAdvId(availableAdvances[0] ? String(availableAdvances[0].id) : '');
                    setMultiLines([{ invoiceId: '', amount: '' }]);
                    setMultiReason('');
                    setMultiAllocOpen(true);
                  }}
                  disabled={availableAdvances.length === 0}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Allocate Across Multiple Invoices
                </Button>
              ) : undefined
            }
          >
            <div className="mb-3 max-w-md">
              <FormField label="Open Invoice">
                <Select value={selectedInvoiceId} onChange={e => void loadSuggestions(e.target.value)}>
                  <option value="">Choose an open invoice…</option>
                  {(options?.openInvoices || []).map(inv => (
                    <option key={inv.id} value={String(inv.id)}>
                      {inv.invoiceNumber} — {inv.customerName} (Due {formatCurrency(inv.balanceDue, 'MWK')})
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            {suggestionsLoading && <LoadingState label="Finding eligible advances…" />}

            {!suggestionsLoading && suggestionsData && (
              <div className="space-y-2">
                <div className="text-xs text-text-muted">
                  Invoice <span className="font-mono font-medium text-text-primary">{suggestionsData.invoiceNumber}</span> balance due:{' '}
                  <span className="font-mono font-medium text-text-primary">{formatCurrency(suggestionsData.balanceDue, 'MWK')}</span>
                </div>
                {suggestionsData.suggestions.length === 0 ? (
                  <EmptyState
                    title="No eligible advances found"
                    description="No unallocated advances match this invoice's customer and branch ownership."
                  />
                ) : (
                  <DataTableShell>
                    <table className="table w-full text-xs">
                      <thead>
                        <tr>
                          <th>Advance #</th>
                          <th>Source Bucket</th>
                          <th>Match Priority</th>
                          <th className="text-right">Available</th>
                          <th className="text-right">Suggested</th>
                          <th className="text-right">Confirmed Amount</th>
                          <th className="text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {suggestionsData.suggestions.map(s => (
                          <tr key={`${s.advanceId}-${s.sourceDocType}-${s.sourceDocId ?? 0}`}>
                            <td className="font-mono font-medium">{s.advanceNumber}</td>
                            <td>{s.sourceDocNumber || statusLabel(s.sourceDocType)}</td>
                            <td>
                              <StatusBadge tone="info">{statusLabel(s.matchPriority)}</StatusBadge>
                            </td>
                            <td className="text-right font-mono">{formatCurrency(s.availableBalance, 'MWK')}</td>
                            <td className="text-right font-mono">{formatCurrency(s.suggestedAmount, 'MWK')}</td>
                            <td className="text-right">
                              <Input
                                type="number"
                                step="0.01"
                                min="0.01"
                                max={Math.min(s.availableBalance, suggestionsData.balanceDue)}
                                value={suggestedAmounts[s.advanceId] ?? ''}
                                onChange={e =>
                                  setSuggestedAmounts(prev => ({ ...prev, [s.advanceId]: e.target.value }))
                                }
                                className="ml-auto w-32 text-right font-mono"
                              />
                            </td>
                            <td className="text-right">
                              {canAllocate ? (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={saving}
                                  onClick={() => void handleApplySuggestion(s)}
                                >
                                  Confirm &amp; Post
                                </Button>
                              ) : (
                                <span className="text-text-muted">View only</span>
                              )}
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

          <Panel
            title="Allocation & Reversal History"
            description="Append-only ledger of invoice allocations and automatic cancellation reversals."
          >
            {allocations.length === 0 ? (
              <EmptyState title="No allocation history yet" description="Posted allocations and reversals will appear here." />
            ) : (
              <DataTableShell>
                <table className="table w-full text-xs">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Type</th>
                      <th>Advance #</th>
                      <th>Customer</th>
                      <th>Invoice #</th>
                      <th className="text-right">Amount</th>
                      <th className="text-right">Inv Balance</th>
                      <th>By</th>
                      <th>Reason</th>
                      {canReverseAllocation && <th className="text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {allocations.map(al => {
                      const canAct =
                        canReverseAllocation &&
                        al.entryType === 'allocation' &&
                        al.destinationType !== 'printing_contract' &&
                        !al.isReversed;
                      return (
                        <tr key={al.id}>
                          <td className="whitespace-nowrap">{formatDateTime(al.createdAt)}</td>
                          <td>
                            <StatusBadge tone={al.entryType === 'reversal' ? 'warning' : al.isReversed ? 'neutral' : 'success'}>
                              {al.isReversed ? 'Reversed' : statusLabel(al.entryType)}
                            </StatusBadge>
                          </td>
                          <td className="font-mono font-medium">{al.advanceNumber}</td>
                          <td>{al.customerName}</td>
                          <td className="font-mono">{al.invoiceNumber || al.contractNumber || '—'}</td>
                          <td className="text-right font-mono">{formatCurrency(al.amount, 'MWK')}</td>
                          <td className="text-right font-mono">{formatCurrency(al.invoiceBalanceDue, 'MWK')}</td>
                          <td>{al.createdByUsername || '—'}</td>
                          <td className="max-w-xs truncate">{al.reason || '—'}</td>
                          {canReverseAllocation && (
                            <td className="text-right whitespace-nowrap">
                              {canAct ? (
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                      setReallocTarget(al);
                                      setReallocLines([{ invoiceId: '', amount: al.amount.toFixed(2) }]);
                                      setReallocReason(`Reallocated from ${al.invoiceNumber}`);
                                    }}
                                  >
                                    Reallocate
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    onClick={() => {
                                      setReverseAllocTarget(al);
                                      setReverseAllocReason('');
                                    }}
                                  >
                                    Reverse
                                  </Button>
                                </div>
                              ) : (
                                <span className="text-text-muted">—</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableShell>
            )}
          </Panel>
        </div>
      )}

      {/* ── TRANSFERS TAB ──────────────────────────────────────────────────── */}
      {activeTab === 'transfers' && (
        <Panel
          title="Same-Department Advance Transfers"
          description="Controlled liability reclassifications within the same customer department. Cross-department transfers are prohibited and require independent approval."
          actions={
            canRequestTransfer ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  const first = availableAdvances[0];
                  setXferAdvanceId(first ? String(first.id) : '');
                  setXferDestType('quote');
                  setXferDestId('');
                  setXferAmount('');
                  setXferReason('');
                  setXferSourceBucket('');
                  setXferOpen(true);
                }}
                disabled={availableAdvances.length === 0}
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                Request Transfer
              </Button>
            ) : undefined
          }
        >
          {transfers.length === 0 ? (
            <EmptyState
              title="No transfer requests"
              description="Submit a transfer to move an eligible advance balance between documents belonging to the same department."
            />
          ) : (
            <DataTableShell>
              <table className="table w-full text-xs">
                <thead>
                  <tr>
                    <th>Transfer #</th>
                    <th>Source Advance</th>
                    <th>From Doc</th>
                    <th>Destination Doc</th>
                    <th className="text-right">Amount</th>
                    <th>Reason</th>
                    <th>Requester</th>
                    <th>Status</th>
                    <th>Approver / Ref</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {transfers.map(t => {
                    const isSelf = currentUserId !== null && t.requestedByUserId === currentUserId;
                    return (
                      <tr key={t.id}>
                        <td className="font-mono font-medium">{t.transferNumber}</td>
                        <td>
                          <div className="font-mono">{t.advanceNumber}</div>
                          <div className="text-text-muted">{t.customerName}</div>
                        </td>
                        <td>{t.sourceDocNumber || statusLabel(t.sourceDocType)}</td>
                        <td>
                          {t.destDocType === 'quote' ? 'Quote' : 'SO'}: <span className="font-mono">{t.destDocNumber}</span>
                        </td>
                        <td className="text-right font-mono font-medium">{formatCurrency(t.amount, 'MWK')}</td>
                        <td className="max-w-xs truncate">{t.reason}</td>
                        <td>{t.requestedByUsername || '—'}</td>
                        <td>
                          <StatusBadge tone={statusTone(t.status)}>{statusLabel(t.status)}</StatusBadge>
                        </td>
                        <td>
                          <div>{t.approvedByUsername || '—'}</div>
                          {t.postingRef && <div className="font-mono text-text-muted">{t.postingRef}</div>}
                        </td>
                        <td className="text-right">
                          {t.status === 'pending_approval' && canApproveTransfer ? (
                            isSelf ? (
                              <span className="text-text-muted">Self-approval blocked</span>
                            ) : (
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  variant="emerald"
                                  size="sm"
                                  onClick={() => {
                                    setDecisionNote('');
                                    setDecisionModal({
                                      kind: 'transfer',
                                      decision: 'approve',
                                      id: t.id,
                                      label: `${t.transferNumber} (${formatCurrency(t.amount, 'MWK')})`,
                                    });
                                  }}
                                >
                                  Approve
                                </Button>
                                <Button
                                  variant="danger"
                                  size="sm"
                                  onClick={() => {
                                    setDecisionNote('');
                                    setDecisionModal({
                                      kind: 'transfer',
                                      decision: 'reject',
                                      id: t.id,
                                      label: `${t.transferNumber} (${formatCurrency(t.amount, 'MWK')})`,
                                    });
                                  }}
                                >
                                  Reject
                                </Button>
                              </div>
                            )
                          ) : (
                            <span className="text-text-muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </Panel>
      )}

      {/* ── REFUNDS TAB ────────────────────────────────────────────────────── */}
      {activeTab === 'refunds' && (
        <Panel
          title="Customer Advance Refunds"
          description="Three-stage lifecycle: request → independent approval → actual disbursement (posts outgoing GL & bank transaction)."
          actions={
            canRequestRefund ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setRfdAdvanceId(availableAdvances[0] ? String(availableAdvances[0].id) : '');
                  setRfdAmount('');
                  setRfdReason('');
                  setRfdMethod('Bank Transfer');
                  setRfdEvidenceNote('');
                  setRfdEvidenceUrl('');
                  setRfdOpen(true);
                }}
                disabled={availableAdvances.length === 0}
              >
                <Undo2 className="h-3.5 w-3.5" />
                Request Refund
              </Button>
            ) : undefined
          }
        >
          {refunds.length === 0 ? (
            <EmptyState
              title="No refund requests"
              description="Submit a refund request for an eligible unallocated advance balance."
            />
          ) : (
            <DataTableShell>
              <table className="table w-full text-xs">
                <thead>
                  <tr>
                    <th>Refund #</th>
                    <th>Advance #</th>
                    <th className="text-right">Amount</th>
                    <th>Reason</th>
                    <th>Status</th>
                    <th>Method</th>
                    <th>Disbursement Info</th>
                    <th>Recon</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {refunds.map(r => {
                    const isSelf = currentUserId !== null && r.requestedByUserId === currentUserId;
                    return (
                      <tr key={r.id}>
                        <td className="font-mono font-medium">{r.refundNumber}</td>
                        <td>
                          <div className="font-mono">{r.advanceNumber}</div>
                          <div className="text-text-muted">{r.customerName}</div>
                        </td>
                        <td className="text-right font-mono font-medium">{formatCurrency(r.amount, 'MWK')}</td>
                        <td className="max-w-xs truncate">{r.reason}</td>
                        <td>
                          <StatusBadge tone={statusTone(r.status)}>{statusLabel(r.status)}</StatusBadge>
                        </td>
                        <td>{r.paymentMethod || '—'}</td>
                        <td>
                          {r.disbursementDate ? (
                            <div>
                              <div>{r.disbursementDate}</div>
                              <div className="font-mono text-text-muted">{r.referenceNumber || r.payoutAccountName || '—'}</div>
                            </div>
                          ) : r.status === 'approved' ? (
                            <span className="text-text-muted">Awaiting payout</span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          <StatusBadge tone={statusTone(r.reconciliationStatus)}>
                            {statusLabel(r.reconciliationStatus)}
                          </StatusBadge>
                        </td>
                        <td className="text-right">
                          <div className="inline-flex items-center gap-1">
                            {r.status === 'pending_approval' && canApproveRefund && (
                              isSelf ? (
                                <span className="text-text-muted">Self-approval blocked</span>
                              ) : (
                                <>
                                  <Button
                                    variant="emerald"
                                    size="sm"
                                    onClick={() => {
                                      setDecisionNote('');
                                      setDecisionModal({
                                        kind: 'refund',
                                        decision: 'approve',
                                        id: r.id,
                                        label: `${r.refundNumber} (${formatCurrency(r.amount, 'MWK')})`,
                                      });
                                    }}
                                  >
                                    Approve
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    onClick={() => {
                                      setDecisionNote('');
                                      setDecisionModal({
                                        kind: 'refund',
                                        decision: 'reject',
                                        id: r.id,
                                        label: `${r.refundNumber} (${formatCurrency(r.amount, 'MWK')})`,
                                      });
                                    }}
                                  >
                                    Reject
                                  </Button>
                                </>
                              )
                            )}
                            {r.status === 'approved' && canDisburseRefund && (
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => {
                                  setDisbTarget(r);
                                  setDisbMethod(r.paymentMethod || 'Bank Transfer');
                                  setDisbDate(todayIso());
                                  setDisbRef('');
                                  setDisbEvidenceNote('');
                                  setDisbEvidenceUrl('');
                                }}
                              >
                                <Send className="h-3.5 w-3.5" />
                                Disburse
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </Panel>
      )}

      {/* ── REPORTS TAB ───────────────────────────────────────────────────── */}
      {activeTab === 'reports' && canViewReports && (() => {
        const activeDef = REPORT_DEFINITIONS.find(d => d.id === reportType) || REPORT_DEFINITIONS[0];
        const rows = reportData?.rows || [];
        const advanceReportCols = ['advanceNumber', 'customerName', 'paymentDate', 'paymentMethod', 'referenceNumber', 'depositToAccountName', 'sourceType', 'sourceNumber', 'amount', 'allocatedAmount', 'refundedAmount', 'availableBalance', 'status'];
        const columns: string[] = rows.length === 0
          ? []
          : ['register', 'available', 'partially_allocated', 'fully_allocated'].includes(reportType)
            ? advanceReportCols.filter(k => k in rows[0])
            : Object.keys(rows[0]).filter(k => k !== 'advanceId' && k !== 'customerId' && k !== 'invoiceId' && k !== 'journalTxnId' && k !== 'bankTxnId' && k !== 'departmentCustomerId' && k !== 'parentSchoolCustomerId' && k !== 'receivingBranchId' && k !== 'depositToAccountId' && k !== 'liabilityAccountId' && k !== 'originalLiabilityAccountId' && k !== 'reclassifiedToAccountId' && k !== 'reclassificationJournalTxnId' && k !== 'createdByUserId' && k !== 'reversalJournalTxnId' && k !== 'sourceId' && k !== 'relatedQuoteId' && k !== 'relatedSalesOrderId' && k !== 'relatedContractId' && k !== 'relatedPrintingJobId' && k !== 'relatedInvoiceId' && k !== 'exchangeRate' && k !== 'amount4' && k !== 'allocatedAmount4' && k !== 'refundedAmount4' && k !== 'availableBalance4' && k !== 'supportingEvidenceUrl' && k !== 'memo' && k !== 'reversedAt' && k !== 'reversedByUsername' && k !== 'reversalReason' && k !== 'updatedAt' && k !== 'payoutAccountId' && k !== 'requestedByUserId' && k !== 'approvedByUserId' && k !== 'disbursedByUserId' && k !== 'reversesAllocationId' && k !== 'reversedByAllocationId' && k !== 'printingContractId' && k !== 'sourceDocId').slice(0, 12);
        const handleExportReport = () => {
          if (!rows.length) return;
          downloadSafeCsv(
            `customer-advances-${reportType}-${reportData?.asOfDate || todayIso()}.csv`,
            columns.map(c => c.replace(/([A-Z])/g, ' $1').replace(/^./, s => s.toUpperCase())),
            rows.map(row => columns.map(c => {
              const v = row[c];
              return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v;
            }))
          );
          notifyBanner(`Exported ${rows.length} row(s) from ${activeDef.label}`, 'success');
        };
        const moneyKeys = /amount|balance|total|received|allocated|refunded|due|bucket|gross|net|reversed|liability/i;
        return (
          <div className="space-y-4">
            <Panel
              title={activeDef.label}
              description={activeDef.description}
              actions={
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="sm" onClick={() => void loadReport()} disabled={reportLoading}>
                    <RefreshCw className={`h-3.5 w-3.5 ${reportLoading ? 'animate-spin' : ''}`} />
                    Run Report
                  </Button>
                  <Button variant="primary" size="sm" onClick={handleExportReport} disabled={rows.length === 0}>
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </Button>
                </div>
              }
            >
              <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <FormField label="Report Type">
                  <Select value={reportType} onChange={e => setReportType(e.target.value as AdvanceReportType)}>
                    {REPORT_DEFINITIONS.map(def => (
                      <option key={def.id} value={def.id}>
                        {def.label}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Customer">
                  <Select value={reportCustomerId} onChange={e => setReportCustomerId(e.target.value)}>
                    <option value="">All Customers</option>
                    {(options?.customers || []).map(c => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="From Date">
                  <Input type="date" value={reportStartDate} onChange={e => setReportStartDate(e.target.value)} />
                </FormField>
                <FormField label="To / As-Of Date">
                  <Input type="date" value={reportEndDate} onChange={e => setReportEndDate(e.target.value)} />
                </FormField>
                <FormField label="Status">
                  <Select value={reportStatus} onChange={e => setReportStatus(e.target.value)}>
                    <option value="">All Statuses</option>
                    <option value="posted">Posted</option>
                    <option value="partially_allocated">Partially Allocated</option>
                    <option value="allocated">Allocated</option>
                    <option value="partially_refunded">Partially Refunded</option>
                    <option value="refunded">Refunded</option>
                    <option value="reversed">Reversed</option>
                    <option value="pending_approval">Pending Approval</option>
                    <option value="approved">Approved</option>
                    <option value="disbursed">Disbursed</option>
                  </Select>
                </FormField>
                <FormField label="Payment Method">
                  <Select value={reportPaymentMethod} onChange={e => setReportPaymentMethod(e.target.value)}>
                    <option value="">All Methods</option>
                    {PAYMENT_METHODS.map(m => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Cash / Bank Account">
                  <Select value={reportAccountId} onChange={e => setReportAccountId(e.target.value)}>
                    <option value="">All Accounts</option>
                    {(options?.financialAccounts || []).map(acc => (
                      <option key={acc.id} value={String(acc.id)}>
                        {acc.code ? `${acc.code} — ` : ''}{acc.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Allocation Status">
                  <Select value={reportAllocStatus} onChange={e => setReportAllocStatus(e.target.value)}>
                    <option value="">All States</option>
                    <option value="unallocated">Unallocated</option>
                    <option value="partially_allocated">Partially Allocated</option>
                    <option value="fully_allocated">Fully Allocated</option>
                  </Select>
                </FormField>
              </div>

              {reportData?.reconciliation && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-muted px-3 py-2 text-xs">
                  <span>
                    As of <strong className="font-mono">{reportData.asOfDate}</strong> · Subledger Liability:{' '}
                    <strong className="font-mono">{formatCurrency(reportData.reconciliation.subledger.netSubledgerLiability, 'MWK')}</strong> · GL {reportData.reconciliation.liabilityAccount.code || '2320'}:{' '}
                    <strong className="font-mono">{formatCurrency(reportData.reconciliation.generalLedger.customerAdvanceModuleBalance, 'MWK')}</strong>
                  </span>
                  <StatusBadge tone={reportData.reconciliation.isReconciled ? 'success' : 'danger'}>
                    {reportData.reconciliation.isReconciled
                      ? 'Reconciled to GL 2320'
                      : `Variance ${formatCurrency(reportData.reconciliation.variance, 'MWK')}`}
                  </StatusBadge>
                </div>
              )}

              {reportData?.summary && (
                <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  {Object.entries(reportData.summary).map(([key, val]) => (
                    <MetricTile
                      key={key}
                      label={key.replace(/([A-Z])/g, ' $1').replace(/^./, s => s.toUpperCase())}
                      value={key.toLowerCase().includes('count') ? String(val) : formatCurrency(Number(val) || 0, 'MWK')}
                      tone="neutral"
                    />
                  ))}
                </div>
              )}

              {reportLoading ? (
                <LoadingState label="Generating report…" />
              ) : rows.length === 0 ? (
                <EmptyState title="No records match this report" description="Adjust filters and re-run the report." />
              ) : (
                <DataTableShell>
                  <table className="table w-full text-xs">
                    <thead>
                      <tr>
                        {columns.map(col => (
                          <th key={col} className={moneyKeys.test(col) ? 'text-right' : undefined}>
                            {col.replace(/([A-Z])/g, ' $1').replace(/^./, s => s.toUpperCase())}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, idx) => (
                        <tr key={row.id ?? idx}>
                          {columns.map(col => {
                            const val = row[col];
                            const isMoney = typeof val === 'number' && moneyKeys.test(col);
                            const isStatus = col === 'status' || col === 'invoiceStatus' || col === 'reconciliationStatus';
                            return (
                              <td key={col} className={isMoney ? 'text-right font-mono' : 'whitespace-nowrap'}>
                                {isStatus && val ? (
                                  <StatusBadge tone={statusTone(String(val))}>{statusLabel(String(val))}</StatusBadge>
                                ) : isMoney ? (
                                  formatCurrency(val, 'MWK')
                                ) : val === null || val === undefined || val === '' ? (
                                  '—'
                                ) : (
                                  String(val)
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>
          </div>
        );
      })()}

      {/* ── RECONCILIATION TAB ─────────────────────────────────────────────── */}
      {activeTab === 'reconciliation' && canReconcile && (
        <div className="space-y-4">
          {!reconciliation ? (
            <EmptyState title="Reconciliation unavailable" description="Could not retrieve GL reconciliation metrics." />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <MetricTile
                  label="Net Subledger Liability"
                  value={formatCurrency(reconciliation.subledger.netSubledgerLiability, 'MWK')}
                  hint="Receipts − Net Allocations − Disbursed Refunds"
                  tone="blue"
                />
                <MetricTile
                  label={`GL ${reconciliation.liabilityAccount.code || '2320'} Module Balance`}
                  value={formatCurrency(reconciliation.generalLedger.customerAdvanceModuleBalance, 'MWK')}
                  hint={`Total GL Balance: ${formatCurrency(reconciliation.generalLedger.totalAccountBalance, 'MWK')}`}
                  tone="neutral"
                />
                <MetricTile
                  label="Subledger vs GL Variance"
                  value={formatCurrency(reconciliation.variance, 'MWK')}
                  hint={reconciliation.isReconciled ? 'Fully reconciled' : 'Variance detected'}
                  tone={reconciliation.isReconciled ? 'emerald' : 'rose'}
                />
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Panel title="Subledger Breakdown">
                  <div className="space-y-2 text-xs">
                    <SummaryRow label="Active Receipts" value={formatCurrency(reconciliation.subledger.activeReceipts, 'MWK')} />
                    <SummaryRow label="Reversed Receipts" value={formatCurrency(reconciliation.subledger.reversedReceipts, 'MWK')} />
                    <SummaryRow label="Gross Allocations" value={formatCurrency(reconciliation.subledger.grossAllocations, 'MWK')} />
                    <SummaryRow label="Allocation Reversals" value={formatCurrency(reconciliation.subledger.allocationReversals, 'MWK')} />
                    <SummaryRow label="Net Allocations" value={formatCurrency(reconciliation.subledger.netAllocations, 'MWK')} />
                    <SummaryRow
                      label="Approved Transfers (Zero Cash Movement)"
                      value={`${reconciliation.subledger.approvedTransfersCount} (${formatCurrency(reconciliation.subledger.approvedTransfersTotal, 'MWK')})`}
                    />
                    <SummaryRow label="Disbursed Refunds" value={formatCurrency(reconciliation.subledger.disbursedRefunds, 'MWK')} />
                    <SummaryRow label="Approved Undisbursed Refunds" value={formatCurrency(reconciliation.subledger.approvedUndisbursedRefunds, 'MWK')} />
                    <SummaryRow label="Pending Refund Requests" value={formatCurrency(reconciliation.subledger.pendingRefundRequests, 'MWK')} />
                  </div>
                </Panel>

                <Panel title="General Ledger & Control Checks">
                  <div className="space-y-3 text-xs">
                    <SummaryRow
                      label="Liability Account"
                      value={`${reconciliation.liabilityAccount.code || '2320'} — ${reconciliation.liabilityAccount.name}`}
                    />
                    <SummaryRow
                      label="Total Account GL Balance"
                      value={formatCurrency(reconciliation.generalLedger.totalAccountBalance, 'MWK')}
                    />
                    <SummaryRow
                      label="Customer Advance Module GL Balance"
                      value={formatCurrency(reconciliation.generalLedger.customerAdvanceModuleBalance, 'MWK')}
                    />
                    <SummaryRow
                      label="Unreclassified Legacy Balance (Non-2320)"
                      value={formatCurrency(reconciliation.generalLedger.unreclassifiedLegacyBalance ?? 0, 'MWK')}
                    />
                    <SummaryRow
                      label="Other Liability Activity on Account"
                      value={formatCurrency(reconciliation.generalLedger.otherLiabilityActivity, 'MWK')}
                    />
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <StatusBadge tone={reconciliation.isReconciled ? 'success' : 'danger'} showIcon>
                        {reconciliation.isReconciled ? 'Subledger & GL Reconciled' : 'Reconciliation Variance'}
                      </StatusBadge>
                      <StatusBadge tone={reconciliation.allocationParityOk ? 'success' : 'danger'} showIcon>
                        {reconciliation.allocationParityOk ? 'Allocation Ledger Parity OK' : 'Allocation Parity Mismatch'}
                      </StatusBadge>
                    </div>
                  </div>
                </Panel>
              </div>
            </>
          )}
        </div>
      )}
        </>
      )}

      {/* ── MODAL: RECORD ADVANCE RECEIPT ──────────────────────────────────── */}
      <ModalShell open={createOpen} onClose={() => setCreateOpen(false)} size="3xl" className="min-[600px]:!max-w-[920px]">
        <ModalHeader
          title="Record Customer Advance Receipt"
          subtitle="Manual entry after verifying actual funds received. Posts Dr Bank/Cash, Cr Customer Advances Liability (2320)."
          icon={<Landmark className="h-4 w-4" />}
          onClose={() => setCreateOpen(false)}
        />
        <form onSubmit={e => void handleCreateReceipt(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 min-[600px]:grid-cols-2 min-[900px]:grid-cols-3">
              <FormField label="Customer / Department Account" required>
                <Select
                  value={formCustomerId}
                  onChange={e => {
                    setFormCustomerId(e.target.value);
                    setFormBranchId('');
                    setFormSourceId('');
                  }}
                  required
                >
                  <option value="">Select customer…</option>
                  {(options?.customers || []).map(c => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name}
                      {c.departmentCode ? ` [${c.departmentCode}]` : ''}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField label="Receiving Branch" hint="Must belong to the selected customer">
                <Select
                  value={formBranchId}
                  onChange={e => setFormBranchId(e.target.value)}
                  disabled={!formCustomerId || filteredBranches.length === 0}
                >
                  <option value="">Head Office / None</option>
                  {filteredBranches.map(b => (
                    <option key={b.id} value={String(b.id)}>
                      {b.branchName}
                      {b.branchCode ? ` (${b.branchCode})` : ''}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField label="Receipt / Source Mode" required>
                <Select
                  value={formSourceType}
                  onChange={e => {
                    setFormSourceType(e.target.value as AdvanceSourceType);
                    setFormSourceId('');
                  }}
                >
                  <option value="unallocated">Standalone / Unallocated Advance (Recommended)</option>
                  <option value="quote">Link to Accepted Quotation</option>
                  <option value="sales_order">Link to Confirmed Sales Order</option>
                </Select>
              </FormField>

              {formSourceType !== 'unallocated' ? (
                <FormField label={formSourceType === 'quote' ? 'Accepted Quotation' : 'Confirmed Sales Order'} required>
                  <Select
                    value={formSourceId}
                    onChange={e => setFormSourceId(e.target.value)}
                    disabled={!formCustomerId}
                    required
                  >
                    <option value="">Select eligible document…</option>
                    {(formSourceType === 'quote' ? filteredQuotesForReceipt : filteredSosForReceipt).map(doc => {
                      const num = 'quoteNumber' in doc ? doc.quoteNumber : doc.salesOrderNumber;
                      return (
                        <option key={doc.id} value={String(doc.id)}>
                          {num} — {formatCurrency(doc.total, 'MWK')} ({doc.status})
                        </option>
                      );
                    })}
                  </Select>
                </FormField>
              ) : (
                <div className="flex items-end pb-2 text-xs text-text-muted">
                  Standalone advance held in GL 2320 liability with no auto-allocation. Optional references below are metadata only.
                </div>
              )}

              <FormField label="Amount Received (MWK)" required hint="Excess over quote value is retained as unallocated liability">
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={formAmount}
                  onChange={e => setFormAmount(e.target.value)}
                  placeholder="0.00"
                  required
                />
              </FormField>

              <FormField label="Payment Date" required>
                <Input
                  type="date"
                  value={formPaymentDate}
                  onChange={e => setFormPaymentDate(e.target.value)}
                  required
                />
              </FormField>

              <FormField label="Deposit Bank / Cash Account" required>
                <Select value={formAccountId} onChange={e => setFormAccountId(e.target.value)} required>
                  <option value="">Select account…</option>
                  {(options?.financialAccounts || []).map(acc => (
                    <option key={acc.id} value={String(acc.id)}>
                      {acc.code ? `${acc.code} — ` : ''}
                      {acc.name}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField label="Payment Method" required>
                <Select value={formPaymentMethod} onChange={e => setFormPaymentMethod(e.target.value)}>
                  {PAYMENT_METHODS.map(m => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField label="Receipt / Bank Reference #" hint="Unique per company — prevents duplicate posting">
                <Input
                  value={formRefNumber}
                  onChange={e => setFormRefNumber(e.target.value)}
                  placeholder="e.g. NBM-2026-00412"
                />
              </FormField>

              <FormField label="External Payment Reference">
                <Input
                  value={formExternalPaymentRef}
                  onChange={e => setFormExternalPaymentRef(e.target.value)}
                  placeholder="e.g. Bank EFT / Mobile Money TXN ID"
                />
              </FormField>

              <FormField label="Description" className="min-[600px]:col-span-2">
                <Input
                  value={formDescription}
                  onChange={e => setFormDescription(e.target.value)}
                  placeholder="Purpose or summary of this customer advance"
                />
              </FormField>

              <FormField label="Supporting Evidence URL">
                <Input
                  value={formEvidenceUrl}
                  onChange={e => setFormEvidenceUrl(e.target.value)}
                  placeholder="https://... or /files/..."
                />
              </FormField>

              <FormField label="Verification / Evidence Note" className="min-[600px]:col-span-2">
                <Input
                  value={formEvidenceNote}
                  onChange={e => setFormEvidenceNote(e.target.value)}
                  placeholder="Statement verified by finance officer"
                />
              </FormField>

              <FormField label="Memo" className="min-[600px]:col-span-2 min-[900px]:col-span-3">
                <Textarea value={formMemo} onChange={e => setFormMemo(e.target.value)} rows={2} />
              </FormField>

              <div className="min-[600px]:col-span-2 min-[900px]:col-span-3 rounded-lg border border-border bg-surface-muted/50 p-3">
                <div className="mb-2 text-xs font-semibold text-text-primary">
                  Optional Commercial References (Informational Only — Does Not Auto-Allocate)
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <FormField label="Related Quotation">
                    <Select
                      value={formRelatedQuoteId}
                      onChange={e => setFormRelatedQuoteId(e.target.value)}
                      disabled={!formCustomerId}
                    >
                      <option value="">None</option>
                      {filteredQuotesForReceipt.map(q => (
                        <option key={q.id} value={String(q.id)}>
                          {q.quoteNumber} ({formatCurrency(q.total, 'MWK')})
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <FormField label="Related Sales Order">
                    <Select
                      value={formRelatedSoId}
                      onChange={e => setFormRelatedSoId(e.target.value)}
                      disabled={!formCustomerId}
                    >
                      <option value="">None</option>
                      {filteredSosForReceipt.map(so => (
                        <option key={so.id} value={String(so.id)}>
                          {so.salesOrderNumber} ({formatCurrency(so.total, 'MWK')})
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <FormField label="Related Contract">
                    <Select
                      value={formRelatedContractId}
                      onChange={e => setFormRelatedContractId(e.target.value)}
                      disabled={!formCustomerId}
                    >
                      <option value="">None</option>
                      {filteredContractsForReceipt.map(c => (
                        <option key={c.id} value={String(c.id)}>
                          {c.contractNumber} ({c.status})
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <FormField label="Related Invoice">
                    <Select
                      value={formRelatedInvoiceId}
                      onChange={e => setFormRelatedInvoiceId(e.target.value)}
                      disabled={!formCustomerId}
                    >
                      <option value="">None</option>
                      {filteredInvoicesForReceipt.map(inv => (
                        <option key={inv.id} value={String(inv.id)}>
                          {inv.invoiceNumber} (Due {formatCurrency(inv.balanceDue, 'MWK')})
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </div>
              </div>
            </div>
          </div>
          <ModalFooter
            onCancel={() => setCreateOpen(false)}
            submitLabel="Post Advance Receipt"
            busy={saving}
          />
        </form>
      </ModalShell>

      {rowContextMenu && (() => {
        const rec = rowContextMenu.record;
        const defs = buildAdvanceActionDefinitions(rec);
        const ctx = buildAdvanceActionContext(rec, pendingActionId);
        const resolved = resolveActions(defs, ctx);
        return resolved.length > 0 ? (
          <TransactionContextMenu<AdvanceRecord>
            label={`Actions for ${rec.advanceNumber}`}
            actions={resolved}
            executionContext={ctx}
            idempotencyRecordKey={rec.id}
            notify={notifyBanner}
            point={{ x: rowContextMenu.x, y: rowContextMenu.y }}
            onClose={() => setRowContextMenu(null)}
            onExecuteAction={async action => {
              const actionKey = `advance:${rec.id}:${action.definition.id}`;
              setPendingActionId(actionKey);
              try {
                const freshCtx = buildAdvanceActionContext(rec, null);
                const freshEval = resolveActions([action.definition], freshCtx)[0];
                if (!freshEval || !isActionExecutable(freshEval)) {
                  throw new Error(freshEval?.evaluation?.reason || 'Action is no longer available');
                }
                const def = freshEval.definition;
                let reason: string | undefined;
                const confirmation =
                  freshEval.evaluation.confirmation ||
                  (typeof def.confirmation === 'function' ? def.confirmation(freshCtx, def) : def.confirmation);
                if (confirmation) {
                  const res = await confirmActionModal(confirmation);
                  if (!res.confirmed) return;
                  reason = res.reason;
                }
                if (typeof def.execute === 'function') {
                  await def.execute(freshCtx, { notify: notifyBanner, reason });
                }
              } catch (err: any) {
                notifyBanner(err?.message || 'Action failed', 'error');
              } finally {
                setPendingActionId(null);
              }
            }}
          />
        ) : null;
      })()}

      <SendDocumentModal
        open={Boolean(sendDoc)}
        onClose={() => setSendDoc(null)}
        document={sendDoc}
      />

      {/* ── MODAL: REVERSE RECEIPT ─────────────────────────────────────────── */}
      <ModalShell open={Boolean(reverseTarget)} onClose={() => setReverseTarget(null)} size="md">
        <ModalHeader
          title="Reverse Customer Advance Receipt"
          subtitle={reverseTarget ? `Reverse ${reverseTarget.advanceNumber} (${formatCurrency(reverseTarget.amount, 'MWK')}) with reversing journal.` : ''}
          tone="rose"
          icon={<RotateCcw className="h-4 w-4" />}
          onClose={() => setReverseTarget(null)}
        />
        <ModalBody>
          <FormField label="Reversal Reason" required>
            <Textarea
              value={reverseReason}
              onChange={e => setReverseReason(e.target.value)}
              rows={3}
              placeholder="Explain why this posted receipt is being reversed"
              required
            />
          </FormField>
        </ModalBody>
        <ModalFooter
          onCancel={() => setReverseTarget(null)}
          submitLabel="Confirm Reversal"
          tone="rose"
          busy={saving}
          disabled={!reverseReason.trim()}
          onSubmit={() => void handleReverseReceipt()}
        />
      </ModalShell>

      {/* ── MODAL: REVERSE SINGLE ALLOCATION ───────────────────────────────── */}
      <ModalShell open={Boolean(reverseAllocTarget)} onClose={() => setReverseAllocTarget(null)} size="md">
        <ModalHeader
          title="Reverse Invoice Allocation"
          subtitle={
            reverseAllocTarget
              ? `Restore ${formatCurrency(reverseAllocTarget.amount, 'MWK')} from ${reverseAllocTarget.invoiceNumber} back to ${reverseAllocTarget.advanceNumber || 'advance'} (no duplicate cash receipt).`
              : ''
          }
          tone="rose"
          icon={<RotateCcw className="h-4 w-4" />}
          onClose={() => setReverseAllocTarget(null)}
        />
        <ModalBody>
          <FormField label="Reversal Reason" required>
            <Textarea
              value={reverseAllocReason}
              onChange={e => setReverseAllocReason(e.target.value)}
              rows={3}
              placeholder="Explain why this allocation is being reversed (posts Dr AR / Cr GL 2320)"
              required
            />
          </FormField>
        </ModalBody>
        <ModalFooter
          onCancel={() => setReverseAllocTarget(null)}
          submitLabel="Reverse Allocation"
          tone="rose"
          busy={saving}
          disabled={!reverseAllocReason.trim()}
          onSubmit={() => void handleReverseAllocation()}
        />
      </ModalShell>

      {/* ── MODAL: REALLOCATE ADVANCE ──────────────────────────────────────── */}
      <ModalShell open={Boolean(reallocTarget)} onClose={() => setReallocTarget(null)} size="xl">
        <ModalHeader
          title="Reallocate Customer Advance"
          subtitle={
            reallocTarget
              ? `Atomically reverse ${formatCurrency(reallocTarget.amount, 'MWK')} from ${reallocTarget.invoiceNumber} and apply to new invoice(s).`
              : ''
          }
          icon={<ArrowLeftRight className="h-4 w-4" />}
          onClose={() => setReallocTarget(null)}
        />
        <form onSubmit={e => void handleReallocateSubmit(e)}>
          <ModalBody>
            <div className="space-y-2">
              {reallocLines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-7">
                    <Select
                      value={line.invoiceId}
                      onChange={e => {
                        const val = e.target.value;
                        const inv = eligibleInvoicesForRealloc.find(x => String(x.id) === val);
                        setReallocLines(prev =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, invoiceId: val, amount: row.amount || (inv ? inv.balanceDue.toFixed(2) : '') }
                              : row
                          )
                        );
                      }}
                      required
                    >
                      <option value="">Select destination invoice…</option>
                      {eligibleInvoicesForRealloc.map(inv => (
                        <option key={inv.id} value={String(inv.id)}>
                          {inv.invoiceNumber} (Due {formatCurrency(inv.balanceDue, 'MWK')})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="sm:col-span-4">
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={line.amount}
                      onChange={e =>
                        setReallocLines(prev => prev.map((row, i) => (i === idx ? { ...row, amount: e.target.value } : row)))
                      }
                      placeholder="Amount"
                      required
                    />
                  </div>
                  <div className="flex items-center justify-end sm:col-span-1">
                    {reallocLines.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setReallocLines(prev => prev.filter((_, i) => i !== idx))}
                      >
                        <XCircle className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setReallocLines(prev => [...prev, { invoiceId: '', amount: '' }])}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Invoice Line
              </Button>
            </div>
            <FormField label="Reallocation Reason" required>
              <Textarea
                value={reallocReason}
                onChange={e => setReallocReason(e.target.value)}
                rows={2}
                placeholder="Reason for moving this allocation"
                required
              />
            </FormField>
          </ModalBody>
          <ModalFooter onCancel={() => setReallocTarget(null)} submitLabel="Confirm Reallocation" busy={saving} />
        </form>
      </ModalShell>

      {/* ── MODAL: MULTI-INVOICE ALLOCATION ────────────────────────────────── */}
      <ModalShell open={multiAllocOpen} onClose={() => setMultiAllocOpen(false)} size="xl">
        <ModalHeader
          title="Allocate Advance Across Invoices"
          subtitle="Apply one eligible customer advance to one or multiple open invoices atomically."
          icon={<FileSpreadsheet className="h-4 w-4" />}
          onClose={() => setMultiAllocOpen(false)}
        />
        <form onSubmit={e => void handleMultiAllocate(e)}>
          <ModalBody>
            <FormField label="Source Customer Advance" required>
              <Select value={multiAdvId} onChange={e => setMultiAdvId(e.target.value)} required>
                <option value="">Select advance…</option>
                {availableAdvances.map(a => (
                  <option key={a.id} value={String(a.id)}>
                    {a.advanceNumber} — {a.customerName} (Avail {formatCurrency(a.refundableBalance, 'MWK')})
                  </option>
                ))}
              </Select>
            </FormField>

            <div className="space-y-2">
              {multiLines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-7">
                    <Select
                      value={line.invoiceId}
                      onChange={e => {
                        const val = e.target.value;
                        const inv = eligibleInvoicesForMulti.find(x => String(x.id) === val);
                        setMultiLines(prev =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, invoiceId: val, amount: row.amount || (inv ? inv.balanceDue.toFixed(2) : '') }
                              : row
                          )
                        );
                      }}
                      required
                    >
                      <option value="">Select eligible invoice…</option>
                      {eligibleInvoicesForMulti.map(inv => (
                        <option key={inv.id} value={String(inv.id)}>
                          {inv.invoiceNumber} (Due {formatCurrency(inv.balanceDue, 'MWK')})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="sm:col-span-4">
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={line.amount}
                      onChange={e =>
                        setMultiLines(prev => prev.map((row, i) => (i === idx ? { ...row, amount: e.target.value } : row)))
                      }
                      placeholder="Amount"
                      required
                    />
                  </div>
                  <div className="flex items-center justify-end sm:col-span-1">
                    {multiLines.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setMultiLines(prev => prev.filter((_, i) => i !== idx))}
                      >
                        <XCircle className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setMultiLines(prev => [...prev, { invoiceId: '', amount: '' }])}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Invoice Line
              </Button>
            </div>

            <FormField label="Allocation Note">
              <Input value={multiReason} onChange={e => setMultiReason(e.target.value)} placeholder="Optional note" />
            </FormField>
          </ModalBody>
          <ModalFooter onCancel={() => setMultiAllocOpen(false)} submitLabel="Confirm & Post Allocations" busy={saving} />
        </form>
      </ModalShell>

      {/* ── MODAL: REQUEST TRANSFER ────────────────────────────────────────── */}
      <ModalShell open={xferOpen} onClose={() => setXferOpen(false)} size="lg">
        <ModalHeader
          title="Request Same-Department Advance Transfer"
          subtitle="Moves liability reservation only — zero new cash, bank, or revenue movement. Requires independent approval."
          icon={<ArrowLeftRight className="h-4 w-4" />}
          onClose={() => setXferOpen(false)}
        />
        <form onSubmit={e => void handleRequestTransfer(e)}>
          <ModalBody>
            <FormField label="Source Advance" required>
              <Select
                value={xferAdvanceId}
                onChange={e => {
                  setXferAdvanceId(e.target.value);
                  setXferDestId('');
                }}
                required
              >
                <option value="">Select advance…</option>
                {availableAdvances.map(a => (
                  <option key={a.id} value={String(a.id)}>
                    {a.advanceNumber} — {a.customerName} (Avail {formatCurrency(a.refundableBalance, 'MWK')})
                  </option>
                ))}
              </Select>
            </FormField>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="Destination Type" required>
                <Select
                  value={xferDestType}
                  onChange={e => {
                    setXferDestType(e.target.value as AdvanceDestType);
                    setXferDestId('');
                  }}
                >
                  <option value="quote">Accepted Quotation (Same Dept)</option>
                  <option value="sales_order">Confirmed Sales Order (Same Dept)</option>
                </Select>
              </FormField>

              <FormField label="Transfer Amount (MWK)" required>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={selectedTransferAdvance?.refundableBalance}
                  value={xferAmount}
                  onChange={e => setXferAmount(e.target.value)}
                  required
                />
              </FormField>
            </div>

            <FormField label="Destination Document" required hint="Only eligible documents in the same department appear here">
              <Select value={xferDestId} onChange={e => setXferDestId(e.target.value)} required>
                <option value="">Select destination document…</option>
                {transferDestOptions.map(d => (
                  <option key={d.id} value={String(d.id)}>
                    {d.label}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Transfer Reason" required>
              <Textarea
                value={xferReason}
                onChange={e => setXferReason(e.target.value)}
                rows={2}
                placeholder="Reason for reclassifying within the same department"
                required
              />
            </FormField>
            {xferSourceBucket && <input type="hidden" value={xferSourceBucket} />}
          </ModalBody>
          <ModalFooter onCancel={() => setXferOpen(false)} submitLabel="Submit for Approval" busy={saving} />
        </form>
      </ModalShell>

      {/* ── MODAL: REQUEST REFUND ──────────────────────────────────────────── */}
      <ModalShell open={rfdOpen} onClose={() => setRfdOpen(false)} size="lg">
        <ModalHeader
          title="Request Customer Advance Refund"
          subtitle="Approval does not disburse funds. Payout occurs separately after independent approval."
          icon={<Undo2 className="h-4 w-4" />}
          onClose={() => setRfdOpen(false)}
        />
        <form onSubmit={e => void handleRequestRefund(e)}>
          <ModalBody>
            <FormField label="Advance Receipt" required>
              <Select value={rfdAdvanceId} onChange={e => setRfdAdvanceId(e.target.value)} required>
                <option value="">Select advance…</option>
                {availableAdvances.map(a => (
                  <option key={a.id} value={String(a.id)}>
                    {a.advanceNumber} — {a.customerName} (Refundable {formatCurrency(a.refundableBalance, 'MWK')})
                  </option>
                ))}
              </Select>
            </FormField>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="Refund Amount (MWK)" required>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={selectedRefundAdvance?.refundableBalance}
                  value={rfdAmount}
                  onChange={e => setRfdAmount(e.target.value)}
                  required
                />
              </FormField>
              <FormField label="Preferred Payment Method">
                <Select value={rfdMethod} onChange={e => setRfdMethod(e.target.value)}>
                  {PAYMENT_METHODS.map(m => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <FormField label="Refund Reason" required>
              <Textarea value={rfdReason} onChange={e => setRfdReason(e.target.value)} rows={2} required />
            </FormField>

            <FormField label="Supporting Evidence Note">
              <Input value={rfdEvidenceNote} onChange={e => setRfdEvidenceNote(e.target.value)} />
            </FormField>
            <FormField label="Supporting Evidence URL">
              <Input value={rfdEvidenceUrl} onChange={e => setRfdEvidenceUrl(e.target.value)} placeholder="https://..." />
            </FormField>
          </ModalBody>
          <ModalFooter onCancel={() => setRfdOpen(false)} submitLabel="Submit Refund Request" busy={saving} />
        </form>
      </ModalShell>

      {/* ── MODAL: APPROVE / REJECT TRANSFER OR REFUND ─────────────────────── */}
      <ModalShell open={Boolean(decisionModal)} onClose={() => setDecisionModal(null)} size="md">
        <ModalHeader
          title={
            decisionModal
              ? `${decisionModal.decision === 'approve' ? 'Approve' : 'Reject'} ${decisionModal.kind === 'transfer' ? 'Transfer' : 'Refund'}`
              : ''
          }
          subtitle={decisionModal?.label}
          tone={decisionModal?.decision === 'approve' ? 'emerald' : 'rose'}
          icon={<ShieldCheck className="h-4 w-4" />}
          onClose={() => setDecisionModal(null)}
        />
        <ModalBody>
          <FormField label="Decision Note">
            <Textarea
              value={decisionNote}
              onChange={e => setDecisionNote(e.target.value)}
              rows={2}
              placeholder="Optional approval or rejection comment"
            />
          </FormField>
        </ModalBody>
        <ModalFooter
          onCancel={() => setDecisionModal(null)}
          submitLabel={decisionModal?.decision === 'approve' ? 'Confirm Approval' : 'Confirm Rejection'}
          tone={decisionModal?.decision === 'approve' ? 'emerald' : 'rose'}
          busy={saving}
          onSubmit={() => void handleConfirmDecision()}
        />
      </ModalShell>

      {/* ── MODAL: DISBURSE APPROVED REFUND ────────────────────────────────── */}
      <ModalShell open={Boolean(disbTarget)} onClose={() => setDisbTarget(null)} size="lg">
        <ModalHeader
          title="Disburse Approved Refund"
          subtitle={
            disbTarget
              ? `${disbTarget.refundNumber} — ${formatCurrency(disbTarget.amount, 'MWK')}. Posts Dr 2320 / Cr Payout Account and outgoing bank entry.`
              : ''
          }
          icon={<Send className="h-4 w-4" />}
          onClose={() => setDisbTarget(null)}
        />
        <form onSubmit={e => void handleDisburseRefund(e)}>
          <ModalBody columns={2}>
            <FormField label="Payout Bank / Cash Account" required>
              <Select value={disbAccountId} onChange={e => setDisbAccountId(e.target.value)} required>
                <option value="">Select payout account…</option>
                {(options?.financialAccounts || []).map(acc => (
                  <option key={acc.id} value={String(acc.id)}>
                    {acc.code ? `${acc.code} — ` : ''}
                    {acc.name}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Payment Method" required>
              <Select value={disbMethod} onChange={e => setDisbMethod(e.target.value)}>
                {PAYMENT_METHODS.map(m => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField label="Disbursement Date" required>
              <Input type="date" value={disbDate} onChange={e => setDisbDate(e.target.value)} required />
            </FormField>

            <FormField label="Transaction Reference #">
              <Input value={disbRef} onChange={e => setDisbRef(e.target.value)} placeholder="e.g. EFT-REF-9001" />
            </FormField>

            <FormField label="Evidence Note" className="sm:col-span-2">
              <Input value={disbEvidenceNote} onChange={e => setDisbEvidenceNote(e.target.value)} />
            </FormField>

            <FormField label="Evidence URL" className="sm:col-span-2">
              <Input value={disbEvidenceUrl} onChange={e => setDisbEvidenceUrl(e.target.value)} placeholder="https://..." />
            </FormField>
          </ModalBody>
          <ModalFooter onCancel={() => setDisbTarget(null)} submitLabel="Post Refund Disbursement" busy={saving} />
        </form>
      </ModalShell>
    </PageShell>
  );
};

export const CustomerAdvancesView: React.FC = () => (
  <TransactionSelectionProvider>
    <CustomerAdvancesViewInner />
  </TransactionSelectionProvider>
);
