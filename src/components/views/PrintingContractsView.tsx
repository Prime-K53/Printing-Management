import React, { useState, useEffect, useMemo, useRef, useDeferredValue } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ContractAssessmentMilestone, PrintingContract } from '../../types/accounting';
import { documentsApi } from '../../services/documentsApi';
import { printingApi } from '../../services/printingApi';
import { appDialog } from '../../design-system';
import {
  mapApiPreviewToModel,
  mapContractToPreviewModel,
  mapLocalInvoiceToPreviewModel,
} from '../../types/documents';
import {
  computeCompletionReceiptCanonicalHash,
  formatCompletionReceiptNumber,
} from '../../shared/completionReceiptHash';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import {
  AmendContractModal,
  AddAssessmentModal,
  RemoveAssessmentModal,
  ContractInfoModal,
  FundContractModal,
  CancelContractModal,
  TopUpContractModal,
  RenewContractModal,
  RecordAcceptanceModal,
  VoidContractModal,
  AmendmentsModal,
  SignContractModal,
  ReconciliationView,
} from '../modals/ContractActionModals';
import { AttachContractModal, CompleteAssessmentModal, EditAssessmentModal } from '../modals/ContractRecordModals';
import { NewContractModal } from '../contracts/NewContractModal';
import { computeContractIntegrity } from '../../utils/contractIntegrity';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { ModalShell, ModalHeader } from '../common/ui';
import { CustomerBranchSelect, useCustomerBranches, withBranchNote } from '../common/CustomerBranchSelect';
import {
  ArrowLeft,
  FileSpreadsheet,
  Send,
  Plus,
  CheckCircle2,
  Clock,
  Landmark,
  BookOpen,
  Copy,
  X,
  TrendingUp,
  SlidersHorizontal,
  Calendar,
  Eye,
  FileText,
  Paperclip,
  Upload,
  Pencil,
  DollarSign,
  Ban,
  Repeat,
  Play,
  Trash2,
  ClipboardCheck,
  Undo2,
  CalendarDays,
  ReceiptText,
  AlertCircle,
  Loader2,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Download,
} from 'lucide-react';
import { Button, CompactStatusPill, CompactTransactionCard, CompactTxnMeta, formatCompactTxnDate, MetricTile, PageHeader, PageShell, StatusBadge } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { FinancialDataNotice } from '../common/FinancialDataNotice';
import { useFinancialFigureState } from '../common/financialDataState';
import { downloadSafeCsv } from '../../utils/csv';
import { RecordNumberLink } from '../common/RecordNumberLink';
import {
  OPEN_CONTRACT_EVENT,
  consumePendingContractTarget,
  openAdvanceRecord,
  openInvoiceRecord,
  openJournalRecord,
  type GenericRecordOpenTarget,
} from '../../services/recordNavigation';

/** User-facing message for a failed contract mutation, honouring typed ApiError flags. */
function contractMutationErrorMessage(e: any, fallback = 'The request failed. Please try again.'): string {
  if (e?.isSessionExpired) return 'Your session has expired. Please sign in again.';
  if (e?.isForbidden) return 'You do not have permission to perform this action.';
  if (e?.isOffline) return 'You appear to be offline. Check your connection and try again.';
  return e?.message || fallback;
}

/** Stable idempotency key per logical operation: minted on first submit,
 * reused across retries after an uncertain outcome, cleared only on success. */
function useStableIdempotencyKey(prefix: string) {
  const ref = useRef<string | null>(null);
  return {
    get: () => {
      if (!ref.current) {
        ref.current = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      return ref.current;
    },
    clear: () => {
      ref.current = null;
    },
  };
}

export const PrintingContractsView: React.FC = () => {
  const {
    companyProfile,
    customers,
    accounts,
    inventoryItems,
    printingContracts,
    addPrintingContract,
    updateContractAssessment,
    completeContractAssessment,
    linkContractDepositInvoice,
    activatePrintingContract,
    suspendContract,
    resumeContract,
    generateAndSyncWorkflowInvoice,
    getInvoiceById,
    openDocumentPreview,
    openPrimePreview,
    getRawUsageUnitCost,
    getAssessmentActualStats,
    setCurrentView,
    triggerShortcutNotice,
    showTransactionSuccess,
    refreshFinancialData,
  } = useAccounting();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const canInvoice = hasPermission('invoices:write');
  const canManageContracts = hasPermission('printing:contracts:manage');
  const canReadContracts = hasPermission('printing:read');
  const canReadCosts = hasPermission('estimates:read_costs');
  const canUploadAttachment = hasPermission('attachments:write');
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;
  const contractsFigureState = useFinancialFigureState(['printingContracts']);
  const customerById = useMemo(() => new Map(customers.map(c => [String(c.id), c])), [customers]);

  const bankAccounts = useMemo(() => accounts.filter(a => a.type === 'Bank'), [accounts]);
  const rawMaterials = useMemo(
    () => inventoryItems.filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );
  const defaultPaperId =
    rawMaterials.find(r => (r.usageUnit || '').toLowerCase().includes('sheet'))?.id ||
    rawMaterials[0]?.id ||
    '';
  const defaultTonerId =
    rawMaterials.find(
      r => r.id !== defaultPaperId && (r.usageUnit || '').toLowerCase().includes('impression')
    )?.id ||
    rawMaterials.find(r => r.id !== defaultPaperId)?.id ||
    '';

  const [sendContractOpen, setSendContractOpen] = useState(false);
  const [selectedContractId, setSelectedContractId] = useState<string>('');
  const [contractAdvanceAllocations, setContractAdvanceAllocations] = useState<any[]>([]);
  const [loadingAdvanceAllocations, setLoadingAdvanceAllocations] = useState(false);

  // Contract action modal (amend / add / remove / financials / wallet / history /
  // progress / fund / activation / cancel / topup / renew)
  type ContractModalState =
    | {
        type:
          | 'amend'
          | 'add'
          | 'remove'
          | 'financials'
          | 'wallet'
          | 'history'
          | 'progress'
          | 'fund'
          | 'activation'
          | 'cancel'
          | 'topup'
          | 'renew'
          | 'acceptance'
          | 'void'
          | 'amendments'
          | 'sign'
          | 'reconciliation';
        contractId: string;
      }
    | null;
  const [activeModal, setActiveModal] = useState<ContractModalState>(null);
  const activeContract = activeModal
    ? printingContracts.find(c => c.id === activeModal.contractId) || null
    : null;

  const [isNewContractOpen, setIsNewContractOpen] = useState(false);
  // Complete Assessment Deduction Modal State
  const [deductionTarget, setDeductionTarget] = useState<{
    contractId: string;
    milestone: ContractAssessmentMilestone;
  } | null>(null);
  const invoiceIdemKeys = useRef<Map<string, string>>(new Map());
  const invoiceKeyFor = (scope: string) => {
    const existing = invoiceIdemKeys.current.get(scope);
    if (existing) return existing;
    const key = `contract-invoice-${scope}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    invoiceIdemKeys.current.set(scope, key);
    return key;
  };

  // Edit Assessment Date & Paper/Toner Modal
  const [editTarget, setEditTarget] = useState<{
    contractId: string;
    assessmentNumber: number;
    label: string;
    scheduledDate: string;
    agreedAmount: number;
    rawPaperItemId: string;
    rawTonerItemId: string;
    estimatedSheets: number;
    estimatedImpressions: number;
  } | null>(null);

  const selectedContract =
    printingContracts.find(c => c.id === selectedContractId) || null;

  // Attach Contract File Modal & Action State
  const [isAttachModalOpen, setIsAttachModalOpen] = useState(false);
  const [contractActionBusy, setContractActionBusy] = useState(false);

  // Register search / status filter / pagination / sorting / selection
  const [contractSearch, setContractSearch] = useState('');
  const deferredContractSearch = useDeferredValue(contractSearch);
  const [statusFilter, setStatusFilter] = useState<'all' | PrintingContract['status']>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sortKey, setSortKey] = useState<'contractNumber' | 'totalPrepaidAmount' | 'remainingBalance' | 'status' | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedContractIds, setSelectedContractIds] = useState<Set<string>>(new Set());
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; contract: any } | null>(null);
  const [milestoneContextMenu, setMilestoneContextMenu] = useState<{
    x: number;
    y: number;
    contract: any;
    milestone: any;
    profit: number;
  } | null>(null);

  const applyContractTarget = React.useCallback(
    (target: GenericRecordOpenTarget) => {
      const idx = printingContracts.findIndex((c) => {
        if (target.recordId && Number(c.backendId ?? c.id) === target.recordId) return true;
        if (target.recordNumber && c.contractNumber.toLowerCase() === target.recordNumber.toLowerCase()) return true;
        return false;
      });
      if (idx < 0) return;
      const match = printingContracts[idx];
      setContractSearch('');
      setStatusFilter('all');
      setPage(Math.floor(idx / pageSize) + 1);
      // Opening the detail workspace replaces the register, so there is no
      // register row left to highlight/scroll to — open directly.
      setSelectedContractId(match.id);
    },
    [printingContracts, pageSize]
  );

  React.useEffect(() => {
    const pending = consumePendingContractTarget();
    if (pending) applyContractTarget(pending);
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<GenericRecordOpenTarget>).detail;
      if (detail) applyContractTarget(detail);
    };
    window.addEventListener(OPEN_CONTRACT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CONTRACT_EVENT, onOpen);
  }, [applyContractTarget]);

  const statusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of printingContracts) counts.set(c.status, (counts.get(c.status) || 0) + 1);
    return counts;
  }, [printingContracts]);

  const filteredContracts = useMemo(() => {
    const q = deferredContractSearch.trim().toLowerCase();
    const filtered = printingContracts.filter(c => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!q) return true;
      const school = customerById.get(String(c.schoolCustomerId));
      return (
        c.contractNumber.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        (school?.companyName || school?.name || '').toLowerCase().includes(q)
      );
    });
    if (!sortKey) return filtered;
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
    });
  }, [printingContracts, customerById, deferredContractSearch, statusFilter, sortKey, sortDir]);

  const toggleSort = (key: 'contractNumber' | 'totalPrepaidAmount' | 'remainingBalance' | 'status') => {
    if (sortKey === key) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'contractNumber' || key === 'status' ? 'asc' : 'desc');
    }
    setPage(1);
  };

  const toggleSelectContract = (id: string) => {
    setSelectedContractIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const totalPages = Math.max(1, Math.ceil(filteredContracts.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedContracts = filteredContracts.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );
  const allPageSelected = pagedContracts.length > 0 && pagedContracts.every(c => selectedContractIds.has(c.id));
  const selectedContracts = printingContracts.filter(c => selectedContractIds.has(c.id));
  const exportSelectedContracts = () => {
    downloadSafeCsv(
      'contracts-selection.csv',
      ['Contract #', 'School', 'Prepaid Sum', 'Deducted', 'Remaining Bal', 'Status'],
      selectedContracts.map(c => [
        c.contractNumber,
        customerById.get(String(c.schoolCustomerId))?.companyName || '',
        c.totalPrepaidAmount,
        c.totalPrepaidAmount - c.remainingBalance,
        c.remainingBalance,
        c.status,
      ])
    );
    triggerShortcutNotice(`Exported ${selectedContracts.length} contract(s)`);
  };





  const openContractPreview = (contract: PrintingContract) => {
    const school = customerById.get(String(contract.schoolCustomerId));
    openDocumentPreview(
      mapContractToPreviewModel({
        contract,
        customer: school,
        companyProfile,
        companyNameOverride: activeCompany?.name,
        includeCosts: canReadCosts,
        onInvoiceGenerated: ({ apiInvoice, localInvoice }) => {
          if (!contract.depositInvoiceId && !contract.depositBackendInvoiceId) {
            linkContractDepositInvoice(contract.id, {
              invoiceId: localInvoice?.id,
              backendInvoiceId: apiInvoice.id,
              invoiceNumber: apiInvoice.invoiceNumber,
            });
          }
        },
      })
    );
  };

  const openSchedulePreview = async (contract: PrintingContract) => {
    const school = customerById.get(String(contract.schoolCustomerId));
    let hash = '';
    try {
      hash = (await computeContractIntegrity(contract)).hash;
    } catch (err: any) {
      triggerShortcutNotice(contractMutationErrorMessage(err, 'Failed to build the contract schedule preview'), 'error');
      return;
    }
    const schedule = contract.assessments.map((a, i) => ({
      sequence: i + 1,
      assessmentName: a.label,
      assessmentDate: a.scheduledDate,
      status: a.status,
      unitPrice: a.agreedAmount,
    }));
    openPrimePreview(
      'CONTRACT_SCHEDULE',
      {
        contractNumber: contract.contractNumber,
        date: contract.startDate,
        version: 1,
        status: contract.status,
        customerName: school?.companyName || school?.name || '',
        schoolName: school?.companyName,
        academicYear: contract.academicYear,
        periodStart: contract.startDate,
        periodEnd: contract.endDate,
        schedule,
        totalAssessments: contract.totalAssessments,
        scheduleComplete: contract.assessments.every(a => a.scheduledDate),
        missingDateSequences: contract.assessments
          .map((a, i) => (a.scheduledDate ? 0 : i + 1))
          .filter(n => n > 0),
        scheduledCount: contract.assessments.filter(a => a.scheduledDate).length,
        consumedCount: contract.completedAssessments,
        releasedCount: 0,
        contentHash: hash,
        companyName: activeCompany?.name,
      },
      `Schedule · ${contract.contractNumber}`
    );
  };

  const openReceiptPreview = async (
    contract: PrintingContract,
    milestone?: ContractAssessmentMilestone
  ) => {
    const school = customerById.get(String(contract.schoolCustomerId));
    const item =
      milestone ||
      contract.assessments.find(a => a.status === 'completed') ||
      contract.assessments[0];
    if (!item) {
      triggerShortcutNotice('No assessment to build a completion receipt from.', 'error');
      return;
    }

    if (contract.backendId && typeof printingApi.getCompletionReceipt === 'function') {
      try {
        const authoritative = await printingApi.getCompletionReceipt(
          contract.backendId,
          item.assessmentNumber
        );
        if (authoritative && authoritative.receiptNumber) {
          openPrimePreview(
            'CONTRACT_COMPLETION_RECEIPT',
            {
              ...authoritative,
              backendId: authoritative.milestoneId,
              documentId: authoritative.milestoneId,
              documentHash: authoritative.contentHash,
              timezone:
                authoritative.timezone ||
                (companyProfile as any)?.timezone ||
                'Africa/Blantyre',
              companyName: activeCompany?.name,
            },
            `Completion Receipt · ${authoritative.receiptNumber}`
          );
          return;
        }
      } catch {
        // Offline/unit-test fixture fallback continues cleanly below.
      }
    }

    const toCents4 = (n: number | undefined | null) =>
      BigInt(Math.round((Number(n) || 0) * 10000));
    const fromCents4 = (v: bigint) =>
      Math.round(Number(v) / 100) / 100;
    const formatDec4 = (v: bigint) => {
      const sign = v < 0n ? '-' : '';
      const abs = v < 0n ? -v : v;
      const whole = abs / 10000n;
      const frac = String(abs % 10000n).padStart(4, '0');
      return `${sign}${whole}.${frac}`;
    };

    const receiptNumber =
      item.completionReceiptNumber ||
      formatCompletionReceiptNumber(contract.contractNumber, item.assessmentNumber);

    const actualPagesVal = item.actualPagesPerLearner ?? item.pagesPerLearner ?? null;
    const actualSheetsVal = item.actualSheetsPerLearner ?? item.sheetsPerLearner ?? null;
    const learnersCount = item.learnersCount ?? contract.expectedCandidates ?? null;
    const wasteSheets = Math.max(0, Math.round(Number(item.wasteSheets || 0)));
    const wastePages = Math.max(0, Math.round(Number(item.wastePages || 0)));

    let previousConsumption4 = 0n;
    let reservedFunds4 = 0n;
    let completedToDate = 0;
    for (const sib of contract.assessments) {
      const sibAmt4 = toCents4(sib.agreedAmount);
      if (sib.status === 'completed') {
        completedToDate += 1;
        if (sib.assessmentNumber !== item.assessmentNumber) {
          if (item.status !== 'completed') {
            previousConsumption4 += sibAmt4;
          } else {
            const sibDate = String(sib.completedDate || '');
            const curDate = String(item.completedDate || '');
            const earlier =
              (sibDate && curDate && sibDate < curDate) ||
              (sibDate === curDate && sib.assessmentNumber < item.assessmentNumber) ||
              (!sibDate && sib.assessmentNumber < item.assessmentNumber);
            if (earlier) previousConsumption4 += sibAmt4;
          }
        }
      } else if (sib.status === 'pending') {
        reservedFunds4 += sibAmt4;
      }
    }

    const contractValue4 = toCents4(contract.totalPrepaidAmount);
    const currentCharge4 = toCents4(item.agreedAmount);
    const cumulativeConsumption4 =
      item.status === 'completed'
        ? previousConsumption4 + currentCharge4
        : previousConsumption4;
    const remainingBalance4 = contractValue4 - cumulativeConsumption4;
    const unallocated4 =
      (contract.unallocatedAmount ?? 0) > 0
        ? toCents4(contract.unallocatedAmount)
        : remainingBalance4 > reservedFunds4
          ? remainingBalance4 - reservedFunds4
          : 0n;

    const scheduledDate = String(item.scheduledDate || '').slice(0, 10);
    const actualCompletionDate = String(item.completedDate || '').slice(0, 10);
    const financialTransactionDate = actualCompletionDate || scheduledDate;
    const receiptIssuanceDate = actualCompletionDate || scheduledDate || String(contract.startDate || '').slice(0, 10);

    const contractStatusKey = String(contract.status || 'active').toLowerCase();
    const assessmentStatusKey = String(item.status || 'pending').toLowerCase();
    const receiptStatus: 'issued' | 'pending' | 'cancelled' | 'voided' =
      contractStatusKey === 'voided'
        ? 'voided'
        : contractStatusKey === 'cancelled'
          ? 'cancelled'
          : assessmentStatusKey === 'completed'
            ? 'issued'
            : 'pending';

    const contentHash = computeCompletionReceiptCanonicalHash({
      milestoneId: item.id || item.assessmentNumber,
      receiptNumber,
      contractNumber: contract.contractNumber,
      academicYear: contract.academicYear || '',
      schoolCustomerId: Number(contract.schoolCustomerId) || 0,
      assessmentNumber: item.assessmentNumber,
      assessmentLabel: item.label || '',
      status: receiptStatus === 'voided' || receiptStatus === 'cancelled' ? receiptStatus : assessmentStatusKey,
      completedDate: actualCompletionDate,
      financialTransactionDate,
      learnersCount,
      actualPagesPerLearner: actualPagesVal,
      actualSheetsPerLearner: actualSheetsVal,
      wasteSheets4: formatDec4(toCents4(wasteSheets)),
      wastePages4: formatDec4(toCents4(wastePages)),
      contractValue4: formatDec4(contractValue4),
      previousConsumption4: formatDec4(previousConsumption4),
      currentAssessmentCharge4: formatDec4(currentCharge4),
      cumulativeConsumption4: formatDec4(cumulativeConsumption4),
      remainingContractBalance4: formatDec4(remainingBalance4),
      ledgerEntryRef: '',
      walletTxnRef: '',
    });

    const productionDescription = [
      learnersCount ? `${learnersCount.toLocaleString()} learners` : null,
      actualPagesVal ? `${actualPagesVal} pages per copy` : null,
      actualSheetsVal ? `${actualSheetsVal} sheets per copy` : null,
      contract.printSides || contract.printSpec?.sides ? String(contract.printSides || contract.printSpec?.sides) : null,
      `Wastage: ${wasteSheets} sheets (${wastePages} pages)`,
    ]
      .filter(Boolean)
      .join(' · ');

    openPrimePreview(
      'CONTRACT_COMPLETION_RECEIPT',
      {
        ...(item.id ? { backendId: item.id, documentId: item.id } : {}),
        receiptNumber,
        contractNumber: contract.contractNumber,
        contractTitle: contract.title,
        date: receiptIssuanceDate,
        scheduledDate,
        actualCompletionDate,
        financialTransactionDate,
        receiptIssuanceDate,
        version: 1,
        status: receiptStatus === 'voided' || receiptStatus === 'cancelled' ? receiptStatus : assessmentStatusKey,
        contractStatus: contractStatusKey,
        assessmentStatus: assessmentStatusKey,
        receiptStatus,
        customerName: school?.companyName || school?.name || '',
        schoolName: school?.companyName,
        customerAddress: school?.billingAddress || '',
        customerPhone: school?.phone || '',
        academicYear: contract.academicYear,
        learnersCount,
        actualPagesPerLearner: actualPagesVal,
        actualSheetsPerLearner: actualSheetsVal,
        wasteSheets,
        wastePages,
        pricingBasis:
          contract.pricingModel === 'per_candidate' && contract.chargePerCandidate != null
            ? `Per learner (${learnersCount ?? '—'} learners)`
            : 'Agreed contract schedule',
        item: {
          assessmentName: item.label,
          description: productionDescription || undefined,
          consumedAt: actualCompletionDate || undefined,
          unitPrice: fromCents4(currentCharge4),
          learnersCount,
          pagesPerLearner: actualPagesVal,
          sheetsPerLearner: actualSheetsVal,
          wasteSheets,
          wastePages,
        },
        sequence: item.assessmentNumber,
        totalAssessments: contract.totalAssessments,
        completedToDate,
        remainingAssessments: Math.max(0, contract.totalAssessments - completedToDate),
        contractValue: fromCents4(contractValue4),
        previousConsumption: fromCents4(previousConsumption4),
        currentAssessmentCharge: fromCents4(currentCharge4),
        amountDebited: fromCents4(currentCharge4),
        cumulativeConsumption: fromCents4(cumulativeConsumption4),
        totalConsumedToDate: fromCents4(cumulativeConsumption4),
        remainingContractBalance: fromCents4(remainingBalance4),
        remainingReservedFunds: fromCents4(reservedFunds4),
        unallocatedFunds: fromCents4(unallocated4),
        walletBalanceAvailable: false,
        walletBalanceAfter: null,
        actualWalletDebit: 0,
        fundingSource: 'Prepaid Contract Retainer',
        walletTransactionId: '',
        ledgerEntryId: '',
        notes: item.examBatchNote,
        timezone: (companyProfile as any)?.timezone || 'Africa/Blantyre',
        contentHash,
        documentHash: contentHash,
        companyName: activeCompany?.name,
      },
      `Completion Receipt · ${receiptNumber}`
    );
  };

  const openLinkedInvoiceByRef = async (ref: {
    invoiceId?: string;
    backendInvoiceId?: number;
    invoiceNumber?: string;
  }) => {
    if (ref.backendInvoiceId) {
      try {
        const raw = await documentsApi.getDocumentPreview('invoice', ref.backendInvoiceId);
        openDocumentPreview(mapApiPreviewToModel(raw, currency));
        return;
      } catch {
        // fallback to local invoice
      }
    }
    if (ref.invoiceId) {
      const localInv = getInvoiceById(ref.invoiceId);
      if (localInv) {
        const customer = customerById.get(String(localInv.customerId));
        openDocumentPreview(
          mapLocalInvoiceToPreviewModel({
            invoice: localInv,
            customer,
            companyProfile,
            companyNameOverride: activeCompany?.name,
          })
        );
        return;
      }
    }
    setCurrentView('invoices');
  };

  const openGeneratedInvoicePreview = async (apiInvoice: any, localInvoice: any, school: any) => {
    try {
      const raw = await documentsApi.getDocumentPreview('invoice', apiInvoice.id);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch {
      openDocumentPreview(
        mapLocalInvoiceToPreviewModel({
          invoice: localInvoice,
          customer: school,
          companyProfile,
          companyNameOverride: activeCompany?.name,
        })
      );
    }
  };

  const handleGenerateRetainerInvoice = async (contract: PrintingContract) => {
    if (!canInvoice || contractActionBusy) return;
    const school = customerById.get(String(contract.schoolCustomerId));
    const totalCost = contract.assessments.reduce((s, a) => s + (a.totalCost || 0), 0);
    setContractActionBusy(true);
    try {
      const { apiInvoice, localInvoice } = await generateAndSyncWorkflowInvoice(
        {
          sourceKind: 'contract',
          sourceRef: contract.contractNumber,
          customerName: school?.companyName || school?.name || 'School Institution',
          customerEmail: school?.email,
          customerPhone: school?.phone,
          customerAddress: school?.billingAddress,
          customerType: school?.customerType || 'school',
          invoiceDate: contract.startDate,
          dueDate: contract.endDate,
          terms: school?.terms || 'Net 30',
          taxRate: 0,
          notes: `Printing Contract Retainer Invoice for ${contract.contractNumber} (${contract.title}, ${contract.academicYear}).`,
          idempotencyKey: invoiceKeyFor(`retainer-${contract.id}`),
          lines: [
            {
              description: `${contract.contractNumber}: ${contract.title} (${contract.totalAssessments} Assessments Retainer)`,
              quantity: 1,
              rate: contract.totalPrepaidAmount,
              unitCost: Math.round(totalCost * 100) / 100,
              taxable: false,
            },
          ],
        },
        { localCustomerId: contract.schoolCustomerId }
      );
      try {
        await linkContractDepositInvoice(contract.id, {
          invoiceId: localInvoice.id,
          backendInvoiceId: apiInvoice.id,
          invoiceNumber: apiInvoice.invoiceNumber,
          idempotencyKey: invoiceKeyFor(`retainer-${contract.id}`),
        });
      } catch (err: any) {
        triggerShortcutNotice(
          `Retainer invoice ${apiInvoice.invoiceNumber} was generated but linking failed: ${contractMutationErrorMessage(err, 'unknown error')}`,
          'error'
        );
        return;
      }
      invoiceIdemKeys.current.delete(`retainer-${contract.id}`);
      triggerShortcutNotice(
        `Generated retainer invoice ${apiInvoice.invoiceNumber} for ${contract.contractNumber}`
      );
      await openGeneratedInvoicePreview(apiInvoice, localInvoice, school);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to generate retainer invoice', 'error');
    } finally {
      setContractActionBusy(false);
    }
  };


  // KPI metrics
  const totalContracted = printingContracts.reduce((s, c) => s + c.totalPrepaidAmount, 0);
  const totalRemainingRetainer = printingContracts.reduce((s, c) => s + c.remainingBalance, 0);
  const totalContractMaterialCost = printingContracts.reduce(
    (s, c) => s + c.assessments.reduce((as, a) => as + (a.totalCost || 0), 0),
    0
  );
  const totalContractProfit = totalContracted - totalContractMaterialCost;
  const totalCompletedAssessments = printingContracts.reduce(
    (s, c) => s + c.completedAssessments,
    0
  );
  const totalAgreedAssessments = printingContracts.reduce((s, c) => s + c.totalAssessments, 0);

  const buildContractActionContext = (record: any, pendingId?: string | null): ActionEligibilityContext<any> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'printing_contracts',
    entityType: 'contract',
    record,
    recordStatus: record?.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildContractActionDefs = (contract: any, nextPending: any): AdvancedActionDefinition<any>[] => {
    const defs: AdvancedActionDefinition<any>[] = [
      { id: 'preview-contract', label: 'Preview & Print Contract', icon: <Eye className="w-3.5 h-3.5 text-ink-2" />, group: 'view', groupLabel: 'Contract', requiredPermission: 'printing:read', execute: async () => openContractPreview(contract) },
      { id: 'preview-schedule', label: 'Preview Schedule', icon: <CalendarDays className="w-3.5 h-3.5 text-brand-600" />, group: 'view', groupLabel: 'Contract', requiredPermission: 'printing:read', execute: async () => openSchedulePreview(contract) },
      { id: 'preview-receipt', label: 'Preview Completion Receipt', icon: <ReceiptText className="w-3.5 h-3.5 text-success" />, group: 'view', groupLabel: 'Contract', requiredPermission: 'printing:read', execute: async () => openReceiptPreview(contract) },
    ];
    if (!contract.depositInvoiceId && !contract.depositBackendInvoiceId && canInvoice) defs.push({ id: 'generate-retainer-inv', label: 'Generate Retainer Invoice', icon: <FileText className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Invoice', requiredPermission: 'invoices:write', execute: async () => handleGenerateRetainerInvoice(contract) });
    if (contract.depositInvoiceId || contract.depositBackendInvoiceId) defs.push({ id: 'preview-retainer-inv', label: `Preview Retainer Invoice${contract.depositInvoiceNumber ? ` (${contract.depositInvoiceNumber})` : ''}`, icon: <FileText className="w-3.5 h-3.5 text-brand-600" />, group: 'view', groupLabel: 'Invoice', requiredPermission: 'invoices:read', execute: async () => openLinkedInvoiceByRef({ invoiceId: contract.depositInvoiceId, backendInvoiceId: contract.depositBackendInvoiceId, invoiceNumber: contract.depositInvoiceNumber }) });
    if (nextPending) defs.push({ id: 'deduct-next', label: `Complete Production — Assessment #${nextPending.assessmentNumber}`, icon: <CheckCircle2 className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Assessment', requiredPermission: 'printing:write', execute: async () => { setDeductionTarget({ contractId: contract.id, milestone: nextPending }); } });
    defs.push({ id: 'open-exams', label: 'Open Examination Module', icon: <BookOpen className="w-3.5 h-3.5 text-brand-600" />, group: 'view', groupLabel: 'Contract', requiredPermission: 'printing:read', execute: async () => setCurrentView('examinations') });
    defs.push({ id: 'copy-contract', label: 'Copy Contract #', icon: <Copy className="w-3.5 h-3.5" />, group: 'admin', groupLabel: 'Other', requiredPermission: 'printing:read', execute: async () => { await navigator.clipboard?.writeText(contract.contractNumber); triggerShortcutNotice(`Copied ${contract.contractNumber}`); } });
    defs.push({ id: 'contract.view', label: 'View Contract', icon: <Eye className="w-3.5 h-3.5 text-ink-2" />, group: 'view', groupLabel: 'Contract', requiredPermission: 'printing:read', execute: async () => setSelectedContractId(contract.id) });
    defs.push({ id: 'contract.prepaid', label: `View Prepaid Amount (${formatCurrency(contract.totalPrepaidAmount, currency)})`, icon: <DollarSign className="w-3.5 h-3.5 text-success" />, group: 'view', groupLabel: 'Financials', requiredPermission: 'printing:read', execute: async () => setActiveModal({ type: 'financials', contractId: contract.id }) });
    defs.push({ id: 'contract.production-progress', label: 'View Production Progress', icon: <BookOpen className="w-3.5 h-3.5 text-brand-600" />, group: 'view', groupLabel: 'Production', requiredPermission: 'printing:read', execute: async () => setActiveModal({ type: 'progress', contractId: contract.id }) });
    defs.push({ id: 'contract.wallet-tx', label: 'View Wallet Transactions', icon: <FileText className="w-3.5 h-3.5 text-ink-2" />, group: 'view', groupLabel: 'Financials', requiredPermission: 'printing:read', execute: async () => setActiveModal({ type: 'wallet', contractId: contract.id }) });
    defs.push({ id: 'contract.history', label: 'View Contract History', icon: <FileText className="w-3.5 h-3.5 text-ink-2" />, group: 'view', groupLabel: 'Contract', requiredPermission: 'printing:read', execute: async () => setActiveModal({ type: 'history', contractId: contract.id }) });
    defs.push({ id: 'contract.amendments', label: 'View / Manage Amendments', icon: <Pencil className="w-3.5 h-3.5 text-brand-600" />, group: 'view', groupLabel: 'Contract', requiredPermission: 'printing:read', isVisible: () => contract.status !== 'voided' && contract.status !== 'cancelled', execute: async () => setActiveModal({ type: 'amendments', contractId: contract.id }) });
    defs.push({ id: 'contract.sign', label: 'Signing Ceremony', icon: <ClipboardCheck className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', isVisible: () => contract.status === 'draft' || contract.status === 'active', execute: async () => setActiveModal({ type: 'sign', contractId: contract.id }) });

    // Contract-money actions require the dedicated manage permission (G-22).
    if (contract.status === 'draft') {
      const fundLabel =
        contract.fundingSource === 'legacy_wallet'
          ? `Allocate Retainer from Wallet (${formatCurrency(contract.totalPrepaidAmount, currency)})`
          : `Allocate Customer Advance (${formatCurrency(contract.totalPrepaidAmount, currency)})`;
      defs.push({ id: 'contract.fund', label: fundLabel, icon: <DollarSign className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'fund', contractId: contract.id }) });
      if (!contract.customerAcceptanceId && !contract.customerSignedAt) defs.push({ id: 'contract.request-signature', label: 'Request Customer Signature', icon: <ClipboardCheck className="w-3.5 h-3.5 text-brand-600" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'sign', contractId: contract.id }) });
    }
    if (contract.status === 'active') {
      defs.push({ id: 'contract.amend', label: 'Amend Contract', icon: <Pencil className="w-3.5 h-3.5 text-ink-2" />, group: 'admin', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'amend', contractId: contract.id }) });
      defs.push({ id: 'contract.topup', label: 'Top Up Retainer', icon: <DollarSign className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'topup', contractId: contract.id }) });
      defs.push({ id: 'contract.suspend', label: 'Suspend Contract', icon: <Clock className="w-3.5 h-3.5 text-warning" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', idempotency: 'required', confirmation: { title: 'Suspend contract?', message: `Suspend ${contract.contractNumber}? Deductions and new work will be blocked until it is resumed.`, confirmLabel: 'Suspend contract', requireReason: true, reasonLabel: 'Suspension reason', reasonPlaceholder: 'e.g. School requested a pause pending budget approval' }, execute: async (_ctx, helpers) => { await suspendContract(contract.id, helpers.reason || 'Suspended from contract register', helpers.idempotencyKey); triggerShortcutNotice(`Suspended ${contract.contractNumber}`); } });
      const voidLabel =
        contract.fundingSource === 'legacy_wallet'
          ? 'Void Contract (return retainer to wallet)'
          : 'Void Contract (release funds to Customer Advance)';
      defs.push({ id: 'contract.void', label: voidLabel, icon: <Ban className="w-3.5 h-3.5 text-danger" />, group: 'danger', groupLabel: 'Sensitive operations', destructive: true, risk: 'destructive', requiredPermission: 'printing:contracts:manage', isVisible: () => contract.completedAssessments === 0, execute: async () => setActiveModal({ type: 'void', contractId: contract.id }) });
      defs.push({ id: 'contract.cancel', label: 'Cancel Contract', icon: <Ban className="w-3.5 h-3.5 text-danger" />, group: 'danger', groupLabel: 'Sensitive operations', destructive: true, risk: 'destructive', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'cancel', contractId: contract.id }) });
    }
    if (contract.status === 'suspended') {
      defs.push({ id: 'contract.resume', label: 'Resume Contract', icon: <Play className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', idempotency: 'required', execute: async (_ctx, helpers) => { await resumeContract(contract.id, helpers.idempotencyKey); triggerShortcutNotice(`Resumed ${contract.contractNumber}`); } });
      const voidLabel =
        contract.fundingSource === 'legacy_wallet'
          ? 'Void Contract (return retainer to wallet)'
          : 'Void Contract (release funds to Customer Advance)';
      defs.push({ id: 'contract.void', label: voidLabel, icon: <Ban className="w-3.5 h-3.5 text-danger" />, group: 'danger', groupLabel: 'Sensitive operations', destructive: true, risk: 'destructive', requiredPermission: 'printing:contracts:manage', isVisible: () => contract.completedAssessments === 0, execute: async () => setActiveModal({ type: 'void', contractId: contract.id }) });
    }
    if (contract.creditBalance && contract.status === 'active') {
      defs.push({ id: 'contract.credit-refund', label: `Refund Unallocated Retainer (${formatCurrency(contract.remainingBalance, currency)})`, icon: <Undo2 className="w-3.5 h-3.5 text-warning" />, group: 'danger', groupLabel: 'Sensitive operations', destructive: true, risk: 'destructive', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'cancel', contractId: contract.id }) });
      defs.push({ id: 'contract.credit-renew', label: 'Renew to Clear Retainer', icon: <Repeat className="w-3.5 h-3.5 text-brand-600" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'renew', contractId: contract.id }) });
    }
    if (contract.status === 'draft' && (contract.customerAcceptanceId || contract.customerSignedAt) && contract.allocatedAmount >= contract.totalPrepaidAmount) {
      defs.push({ id: 'contract.activate', label: 'Activate Contract', icon: <Play className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', idempotency: 'required', confirmation: { title: 'Activate contract?', message: `Activate ${contract.contractNumber}? The full prepaid retainer becomes available for assessment deductions.`, confirmLabel: 'Activate contract' }, execute: async (_ctx, helpers) => { await activatePrintingContract(contract.id, helpers.idempotencyKey); triggerShortcutNotice(`Activated ${contract.contractNumber}`); } });
    }
    if ((contract.status === 'active' || contract.status === 'completed') && !(contract.creditBalance && contract.status === 'active')) {
      defs.push({ id: 'contract.renew', label: 'Renew Contract', icon: <Repeat className="w-3.5 h-3.5 text-brand-600" />, group: 'process', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', execute: async () => setActiveModal({ type: 'renew', contractId: contract.id }) });
    }
    defs.push({ id: 'contract.edit-draft', label: 'Edit Draft', icon: <Pencil className="w-3.5 h-3.5 text-ink-2" />, group: 'admin', groupLabel: 'Contract management', requiredPermission: 'printing:contracts:manage', isVisible: () => contract.status === 'draft', execute: async () => setActiveModal({ type: 'amend', contractId: contract.id }) });
    defs.push({ id: 'contract.add-assessment', label: 'Add Assessment', icon: <Plus className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Assessments', requiredPermission: 'printing:contracts:manage', isVisible: () => ['draft', 'active'].includes(contract.status), execute: async () => setActiveModal({ type: 'add', contractId: contract.id }) });
    defs.push({ id: 'contract.remove-assessment', label: 'Remove Eligible Assessment', icon: <Trash2 className="w-3.5 h-3.5 text-danger" />, group: 'danger', groupLabel: 'Assessments', destructive: true, requiredPermission: 'printing:contracts:manage', isVisible: () => ['draft', 'active'].includes(contract.status), execute: async () => setActiveModal({ type: 'remove', contractId: contract.id }) });
    defs.push({
      id: 'contract.request-amendment',
      label: 'Request Amendment',
      icon: <FileText className="w-3.5 h-3.5 text-warning" />,
      group: 'process',
      groupLabel: 'Contract management',
      requiredPermission: 'printing:contracts:manage',
      idempotency: 'required',
      isVisible: () => ['active', 'draft'].includes(contract.status),
      execute: async (_ctx, helpers) => {
        const reason = await appDialog.prompt({ title: 'Request Amendment', message: 'Reason for the amendment?', label: 'Reason', required: false });
        if (reason == null) return;
        const changeTypeRaw = await appDialog.prompt({ title: 'Amendment Type', message: 'Change type (terms / schedule / amount)', label: 'Change type', required: false });
        if (changeTypeRaw == null) return;
        const changeType = changeTypeRaw.trim() || 'terms';
        try {
          await printingApi.requestContractAmendment(Number(contract.backendId ?? contract.id), {
            changeType,
            reason,
            idempotencyKey: helpers.idempotencyKey,
          });
          triggerShortcutNotice('Amendment request submitted for approval');
        } catch (e: any) {
          triggerShortcutNotice(contractMutationErrorMessage(e, 'Amendment request failed'), 'error');
        }
      },
    });
    defs.push({
      id: 'contract.request-assessment-change',
      label: 'Request Assessment Change',
      icon: <CalendarDays className="w-3.5 h-3.5 text-warning" />,
      group: 'process',
      groupLabel: 'Assessments',
      requiredPermission: 'printing:contracts:manage',
      idempotency: 'required',
      isVisible: () => ['active', 'draft'].includes(contract.status),
      execute: async (_ctx, helpers) => {
        const numRaw = await appDialog.prompt({ title: 'Assessment Change', message: 'Assessment number to change?', label: 'Assessment #', inputType: 'number', required: true });
        if (numRaw == null) return;
        const num = Number(numRaw);
        if (!num) return;
        const reasonRaw = await appDialog.prompt({ title: 'Assessment Change', message: 'Reason for the change?', label: 'Reason', required: false });
        if (reasonRaw == null) return;
        try {
          await printingApi.requestAssessmentChange(Number(contract.backendId ?? contract.id), {
            assessmentNumber: num,
            reason: reasonRaw,
            idempotencyKey: helpers.idempotencyKey,
          });
          triggerShortcutNotice('Assessment change requested for approval');
        } catch (e: any) {
          triggerShortcutNotice(contractMutationErrorMessage(e, 'Assessment change request failed'), 'error');
        }
      },
    });
    return defs;
  };

  const renderContractActions = (contract: any, nextPending: any) => {
    const ctx = buildContractActionContext(contract, null);
    const resolved = resolveActions(buildContractActionDefs(contract, nextPending), ctx);
    if (resolved.length === 0) return null;
    return (
      <AdvancedActionsMenu<any>
        label={`Actions for ${contract.contractNumber}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={contract.id}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
      />
    );
  };

  const buildMilestoneActionDefs = (selectedContract: any, milestone: any, profit: number, _canInvoice: boolean, defaultPaperId: any, defaultTonerId: any): AdvancedActionDefinition<any>[] => {
    const defs: AdvancedActionDefinition<any>[] = [];
    if (milestone.linkedInvoiceId || milestone.backendInvoiceId) defs.push({ id: 'preview-milestone-inv', label: `Preview Linked Invoice${milestone.linkedInvoiceNumber ? ` (${milestone.linkedInvoiceNumber})` : ''}`, icon: <FileText className="w-3.5 h-3.5 text-brand-600" />, group: 'view', groupLabel: 'Invoice', requiredPermission: 'invoices:read', execute: async () => openLinkedInvoiceByRef({ invoiceId: milestone.linkedInvoiceId, backendInvoiceId: milestone.backendInvoiceId, invoiceNumber: milestone.linkedInvoiceNumber }) });
    defs.push({ id: 'edit-date-costing', label: 'Edit Date & Paper/Toner Calculation', icon: <SlidersHorizontal className="w-3.5 h-3.5 text-brand-600" />, group: 'admin', groupLabel: 'Assessment', requiredPermission: 'printing:write', execute: async () => setEditTarget({ contractId: selectedContract.id, assessmentNumber: milestone.assessmentNumber, label: milestone.label, scheduledDate: milestone.scheduledDate, agreedAmount: milestone.agreedAmount, rawPaperItemId: milestone.rawPaperItemId || defaultPaperId, rawTonerItemId: milestone.rawTonerItemId || defaultTonerId, estimatedSheets: milestone.estimatedSheets || 0, estimatedImpressions: milestone.estimatedImpressions || 0 }) });
    if (milestone.status === 'pending') defs.push({ id: 'complete-deduct', label: `Complete Production (${formatCurrency(milestone.agreedAmount, currency)})`, icon: <CheckCircle2 className="w-3.5 h-3.5 text-success" />, group: 'process', groupLabel: 'Assessment', requiredPermission: 'printing:write', execute: async () => { setDeductionTarget({ contractId: selectedContract.id, milestone }); } });
    if (milestone.status === 'completed') defs.push({ id: 'preview-assessment-receipt', label: 'Preview Completion Receipt', icon: <ReceiptText className="w-3.5 h-3.5 text-success" />, group: 'view', groupLabel: 'Assessment', requiredPermission: 'printing:read', execute: async () => openReceiptPreview(selectedContract, milestone) });
    defs.push({ id: 'go-exam-jobs', label: 'Open Examination Jobs', icon: <BookOpen className="w-3.5 h-3.5 text-brand-600" />, group: 'view', groupLabel: 'Assessment', requiredPermission: 'printing:read', execute: async () => setCurrentView('examinations') });
    defs.push({ id: 'copy-milestone', label: 'Copy Milestone Summary', icon: <Copy className="w-3.5 h-3.5" />, group: 'admin', groupLabel: 'Other', requiredPermission: 'printing:read', execute: async () => { await navigator.clipboard?.writeText(`${selectedContract.contractNumber} - ${milestone.label} (${milestone.scheduledDate} · Amt ${formatCurrency(milestone.agreedAmount, currency)} · Profit ${formatCurrency(profit, currency)})`); triggerShortcutNotice('Copied assessment milestone details'); } });
    return defs;
  };

  const renderMilestoneActions = (selectedContract: any, milestone: any, profit: number, canInvoiceFlag: boolean, defaultPaperId: any, defaultTonerId: any) => {
    const ctx = buildContractActionContext(milestone, null);
    const resolved = resolveActions(buildMilestoneActionDefs(selectedContract, milestone, profit, canInvoiceFlag, defaultPaperId, defaultTonerId), ctx);
    const canWritePrinting = permissions.includes('printing:write') || canManageContracts;
    const inlineButton =
      milestone.status === 'pending' && canWritePrinting ? (
        <button
          type="button"
          onClick={() => setDeductionTarget({ contractId: selectedContract.id, milestone })}
          className="inline-flex min-h-7 items-center gap-1 rounded-md bg-success px-2.5 py-1 text-2xs font-bold text-white shadow-xs transition hover:opacity-90"
        >
          <CheckCircle2 className="h-3 w-3" />
          <span>Complete Production</span>
        </button>
      ) : milestone.status === 'completed' ? (
        <button
          type="button"
          onClick={() => void openReceiptPreview(selectedContract, milestone)}
          className="inline-flex min-h-7 items-center gap-1 rounded-md border border-success/40 bg-success/10 px-2.5 py-1 text-2xs font-semibold text-success transition hover:bg-success/20"
        >
          <ReceiptText className="h-3 w-3" />
          <span>Completion Receipt</span>
        </button>
      ) : null;
    if (!inlineButton && resolved.length === 0) return null;
    return (
      <div className="inline-flex items-center justify-end gap-1.5">
        {inlineButton}
        {resolved.length > 0 && (
          <AdvancedActionsMenu<any>
            label={`Actions for Assessment #${milestone.assessmentNumber}`}
            actions={resolved}
            executionContext={ctx}
            idempotencyRecordKey={milestone.id || milestone.assessmentNumber}
            notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
          />
        )}
      </div>
    );
  };

  return (
    <PageShell>
      {!selectedContract && (
        <>
      {/* Header */}
      <PageHeader
        title="School Printing Contracts & Assessment Profit Schedule"
        subtitle="Manage lump-sum school agreements (2 to 5 assessments), each with a specific scheduled date, prepaid deduction, and paper & toner profit calculation."
        icon={<FileText className="h-5 w-5" />}
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setActiveModal({ type: 'reconciliation', contractId: selectedContractId })}
              icon={<Landmark className="h-3.5 w-3.5" />}
            >
              Reconciliation
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setIsNewContractOpen(true)}
              icon={<Plus className="h-3.5 w-3.5" />}
            >
              New Prepaid School Contract
            </Button>
          </>
        }
      />

      <FinancialDataNotice
        state={contractsFigureState}
        label="contract data"
        onRetry={() => void refreshFinancialData('printingContracts')}
      />

      {/* KPI Strip (only present figures as current when the domain is ready/stale) */}
      {(contractsFigureState === 'ready' || contractsFigureState === 'stale') && (
      <div className="kpi-strip">
        <MetricTile
          compact
          label="Total Contract Deposits"
          value={formatCurrency(totalContracted, currency)}
          hint={`${printingContracts.length} school agreements`}
          tone="blue"
          icon={<FileSpreadsheet className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Remaining Prepaid Balance"
          value={formatCurrency(totalRemainingRetainer, currency)}
          hint={`${totalCompletedAssessments}/${totalAgreedAssessments} assessments completed`}
          tone="amber"
          icon={<Landmark className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Paper & Toner Budget"
          value={formatCurrency(totalContractMaterialCost, currency)}
          hint="Driven from Raw Material costs"
          tone="neutral"
          icon={<CheckCircle2 className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Projected Contract Profit"
          value={formatCurrency(totalContractProfit, currency)}
          hint={`${totalContracted > 0 ? ((totalContractProfit / totalContracted) * 100).toFixed(1) : '0.0'}% contract margin`}
          tone="emerald"
          icon={<TrendingUp className="h-4 w-4" />}
        />
      </div>
      )}

      {/* Contracts Register Table */}
      <div className="register-shell">
        <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
          <h2 className="section-title min-w-0 truncate whitespace-nowrap">
            Active &amp; Historical School Contracts
          </h2>
          <div className="flex shrink-0 flex-nowrap items-center gap-2">
            <div className="relative w-64 shrink-0">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-ink-4" strokeWidth={1.75} aria-hidden="true" />
              <input
                type="text"
                value={contractSearch}
                onChange={e => {
                  setContractSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search contract #, school or title"
                aria-label="Search contracts"
                className="app-input pl-9"
              />
            </div>
            <div className="w-40 min-w-28">
              <select
                aria-label="Filter contracts by status"
                value={statusFilter}
                onChange={e => {
                  setStatusFilter(e.target.value as 'all' | PrintingContract['status']);
                  setPage(1);
                }}
                className="app-input"
              >
                <option value="all">All statuses</option>
                <option value="draft">Draft ({statusCounts.get('draft') || 0})</option>
                <option value="active">Active ({statusCounts.get('active') || 0})</option>
                <option value="suspended">Suspended ({statusCounts.get('suspended') || 0})</option>
                <option value="completed">Completed ({statusCounts.get('completed') || 0})</option>
                <option value="exhausted">Exhausted ({statusCounts.get('exhausted') || 0})</option>
                <option value="cancelled">Cancelled ({statusCounts.get('cancelled') || 0})</option>
                <option value="voided">Voided ({statusCounts.get('voided') || 0})</option>
              </select>
            </div>
            {(contractSearch.trim() !== '' || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setContractSearch('');
                  setStatusFilter('all');
                  setPage(1);
                }}
                className="btn btn-secondary btn-sm inline-flex shrink-0 items-center gap-1"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Clear filters
              </button>
            )}
            <span className="shrink-0 whitespace-nowrap text-2xs font-medium text-ink-3" aria-live="polite">
              {filteredContracts.length} of {printingContracts.length} contracts
            </span>
          </div>
        </div>

        {selectedContractIds.size > 0 && (
          <div
            role="region"
            aria-label="Bulk selection actions"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-4 py-2 text-xs"
          >
            <span className="font-semibold tabular-nums text-ink-2">
              {selectedContractIds.size} selected
            </span>
            <span className="flex items-center gap-2">
              <button
                type="button"
                onClick={exportSelectedContracts}
                className="btn btn-secondary btn-sm inline-flex items-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Export selected ({selectedContractIds.size})
              </button>
              <button
                type="button"
                onClick={() => setSelectedContractIds(new Set())}
                className="btn btn-secondary btn-sm"
              >
                Clear
              </button>
            </span>
          </div>
        )}

        {isCompactCardLayout ? (
          <div className="p-3">
            {contractsFigureState === 'loading' ? (
              <div className="py-10 text-center font-sans text-ink-3">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading contracts…
                </span>
              </div>
            ) : pagedContracts.length === 0 ? (
              <div className="py-10 text-center font-sans text-ink-3">
                {printingContracts.length === 0 ? (
                  'No printing contracts yet. Create the first prepaid school contract to get started.'
                ) : (
                  <>
                    No contracts match the current filters.{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setContractSearch('');
                        setStatusFilter('all');
                        setPage(1);
                      }}
                      className="font-semibold text-brand-600 hover:underline dark:text-brand-400"
                    >
                      Clear filters
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="compact-txn-list">
                {pagedContracts.map(contract => {
                  const school = customerById.get(String(contract.schoolCustomerId));
                  const deducted = contract.totalPrepaidAmount - contract.remainingBalance;
                  const nextPending = contract.assessments.find(a => a.status === 'pending');
                  const contractProfit = contract.assessments.reduce(
                    (s, a) => s + (a.profit ?? a.agreedAmount - (a.totalCost || 0)),
                    0
                  );
                  const statusLabel =
                    contract.status === 'active'
                      ? 'Active'
                      : contract.status === 'draft'
                      ? 'Draft'
                      : contract.status === 'suspended'
                      ? 'Suspended'
                      : contract.status === 'cancelled'
                      ? 'Cancelled'
                      : contract.status === 'voided'
                      ? 'Voided'
                      : contract.status === 'exhausted'
                      ? 'Exhausted'
                      : 'Completed';
                  const isMutedStatus = contract.status === 'cancelled' || contract.status === 'voided';

                  return (
                    <CompactTransactionCard
                      key={contract.id}
                      recordId={`contract-${contract.id}`}
                      selected={selectedContractIds.has(contract.id)}
                      muted={isMutedStatus}
                      onToggleSelect={() => toggleSelectContract(contract.id)}
                      selectLabel={`Select contract ${contract.contractNumber}`}
                      onClick={() => setSelectedContractId(contract.id)}
                      primaryId={contract.contractNumber}
                      badge={
                        <CompactStatusPill
                          tone={
                            contract.status === 'active' || contract.status === 'completed'
                              ? 'paid'
                              : isMutedStatus
                              ? 'neutral'
                              : 'open'
                          }
                        >
                          {statusLabel}
                        </CompactStatusPill>
                      }
                      amount={formatCurrency(contract.remainingBalance, currency)}
                      amountTone={contract.status === 'active' || contract.status === 'completed' || isMutedStatus ? 'paid' : 'open'}
                      subtitle={`${school?.companyName || 'School'} · ${contract.title}`}
                      meta={
                        <CompactTxnMeta
                          items={[
                            contract.creditBalance ? 'Credit balance' : null,
                            `Prepaid ${formatCurrency(contract.totalPrepaidAmount, currency)}`,
                            `Deducted ${formatCurrency(deducted, currency)}`,
                            `Assessments ${contract.completedAssessments} / ${contract.totalAssessments}`,
                            `Est. Profit ${formatCurrency(contractProfit, currency)}`,
                          ]}
                        />
                      }
                      actions={renderContractActions(contract, nextPending)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th className="w-8 text-center">
                  <input
                    type="checkbox"
                    aria-label="Select all contracts on this page"
                    checked={allPageSelected}
                    onChange={() => {
                      setSelectedContractIds(prev => {
                        const next = new Set(prev);
                        if (allPageSelected) pagedContracts.forEach(c => next.delete(c.id));
                        else pagedContracts.forEach(c => next.add(c.id));
                        return next;
                      });
                    }}
                  />
                </th>
                <th aria-sort={sortKey === 'contractNumber' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => toggleSort('contractNumber')} className="inline-flex items-center gap-1">
                    CONTRACT #
                    {sortKey === 'contractNumber' ? (sortDir === 'asc' ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />) : <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />}
                  </button>
                </th>
                <th>SCHOOL / AGREEMENT TITLE</th>
                <th className="text-center">ASSESSMENTS</th>
                <th className="numeric-cell" aria-sort={sortKey === 'totalPrepaidAmount' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => toggleSort('totalPrepaidAmount')} className="inline-flex items-center gap-1">
                    PREPAID SUM
                    {sortKey === 'totalPrepaidAmount' ? (sortDir === 'asc' ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />) : <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />}
                  </button>
                </th>
                <th className="numeric-cell hidden min-[900px]:table-cell">DEDUCTED</th>
                <th className="numeric-cell" aria-sort={sortKey === 'remainingBalance' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => toggleSort('remainingBalance')} className="inline-flex items-center gap-1">
                    REMAINING BAL
                    {sortKey === 'remainingBalance' ? (sortDir === 'asc' ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />) : <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />}
                  </button>
                </th>
                <th className="numeric-cell hidden min-[900px]:table-cell">EST. NET PROFIT</th>
                <th className="text-center" aria-sort={sortKey === 'status' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => toggleSort('status')} className="inline-flex items-center gap-1">
                    STATUS
                    {sortKey === 'status' ? (sortDir === 'asc' ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />) : <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />}
                  </button>
                </th>
                <th className="text-right">ACTIONS</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {contractsFigureState === 'loading' ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center font-sans text-ink-3">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading contracts…
                    </span>
                  </td>
                </tr>
              ) : pagedContracts.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center font-sans text-ink-3">
                    {printingContracts.length === 0 ? (
                      'No printing contracts yet. Create the first prepaid school contract to get started.'
                    ) : (
                      <>
                        No contracts match the current filters.{' '}
                        <button
                          type="button"
                          onClick={() => {
                            setContractSearch('');
                            setStatusFilter('all');
                            setPage(1);
                          }}
                          className="font-semibold text-brand-600 hover:underline dark:text-brand-400"
                        >
                          Clear filters
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ) : (
                pagedContracts.map(contract => {
                const school = customerById.get(String(contract.schoolCustomerId));
                const deducted = contract.totalPrepaidAmount - contract.remainingBalance;
                const nextPending = contract.assessments.find(a => a.status === 'pending');
                const contractProfit = contract.assessments.reduce(
                  (s, a) => s + (a.profit ?? a.agreedAmount - (a.totalCost || 0)),
                  0
                );

                return (
                  <tr
                    key={contract.id}
                    data-record-id={`contract-${contract.id}`}
                    tabIndex={0}
                    aria-label={`Open contract ${contract.contractNumber}`}
                    onClick={() => setSelectedContractId(contract.id)}
                    onContextMenu={e => {
                      e.preventDefault();
                      setContextMenu({ x: e.clientX, y: e.clientY, contract });
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedContractId(contract.id);
                      }
                    }}
                    className="cursor-pointer hover:bg-paper-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500/80 hover:bg-paper-subtle"
                  >
                    <td className="text-center" onClick={e => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select contract ${contract.contractNumber}`}
                        checked={selectedContractIds.has(contract.id)}
                        onChange={() => toggleSelectContract(contract.id)}
                      />
                    </td>
                    <td className="font-bold text-ink-heading whitespace-nowrap">
                      <RecordNumberLink
                        number={contract.contractNumber}
                        onClick={() => setSelectedContractId(contract.id)}
                      />
                    </td>
                    <td className="font-sans">
                      <div className="font-semibold text-ink-heading">
                        {school?.companyName || 'School'}
                      </div>
                      <div className="text-2xs text-ink-3">{contract.title}</div>
                    </td>
                    <td className="text-center font-bold tabular-nums text-ink text-ink-2">
                      {contract.completedAssessments} / {contract.totalAssessments}
                    </td>
                    <td className="text-right tabular-nums text-ink-2 dark:text-ink-2">
                      {formatCurrency(contract.totalPrepaidAmount, currency)}
                    </td>
                    <td className="hidden min-[900px]:table-cell text-right tabular-nums text-brand-600 text-brand-400 font-semibold">
                      {formatCurrency(deducted, currency)}
                    </td>
                    <td className="text-right font-bold tabular-nums text-ink-heading">
                      {formatCurrency(contract.remainingBalance, currency)}
                    </td>
                    <td className="hidden min-[900px]:table-cell text-right font-bold tabular-nums text-success">
                      {formatCurrency(contractProfit, currency)}
                    </td>
                    <td className="text-center font-sans text-2xs font-semibold">
                      {contract.creditBalance && (
                        <StatusBadge tone="warning" className="mr-1">
                          Credit balance
                        </StatusBadge>
                      )}
                      {contract.status === 'active' ? (
                        <StatusBadge tone="success">Active</StatusBadge>
                      ) : contract.status === 'draft' ? (
                        <StatusBadge tone="info">Draft</StatusBadge>
                      ) : contract.status === 'suspended' ? (
                        <StatusBadge tone="warning">Suspended</StatusBadge>
                      ) : contract.status === 'cancelled' ? (
                        <StatusBadge tone="danger">Cancelled</StatusBadge>
                      ) : contract.status === 'voided' ? (
                        <StatusBadge tone="neutral" className="line-through">Voided</StatusBadge>
                      ) : contract.status === 'exhausted' ? (
                        <StatusBadge tone="warning">Exhausted</StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Completed</StatusBadge>
                      )}
                    </td>
                    <td className="text-right font-sans" onClick={e => e.stopPropagation()}>
                      {renderContractActions(contract, nextPending)}
                    </td>
                  </tr>
                );
                })
              )}
            </tbody>
          </table>
        </div>
        )}
        {filteredContracts.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-2 text-2xs text-ink-3">
            <span>
              Showing {(currentPage - 1) * pageSize + 1}–
              {Math.min(currentPage * pageSize, filteredContracts.length)} of {filteredContracts.length}
            </span>
            <span className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5">
                Rows
                <select
                  aria-label="Contracts per page"
                  value={pageSize}
                  onChange={e => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="app-input w-auto"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                </select>
              </label>
              <button
                type="button"
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={currentPage <= 1}
                className="btn btn-secondary btn-sm min-h-8"
              >
                Prev
              </button>
              <span className="font-mono">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage >= totalPages}
                className="btn btn-secondary btn-sm min-h-8"
              >
                Next
              </button>
            </span>
          </div>
        )}
      </div>

      {contextMenu &&
        (() => {
          const ctx = buildContractActionContext(contextMenu.contract, null);
          const resolved = resolveActions(
            buildContractActionDefs(
              contextMenu.contract,
              contextMenu.contract.assessments.find((a: any) => a.status === 'pending')
            ),
            ctx
          );
          if (resolved.length === 0) return null;
          return (
            <AdvancedActionsMenu<any>
              label={`Actions for ${contextMenu.contract.contractNumber}`}
              actions={resolved}
              executionContext={ctx}
              idempotencyRecordKey={contextMenu.contract.id}
              notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
              contextPoint={{ x: contextMenu.x, y: contextMenu.y }}
              onContextClose={() => setContextMenu(null)}
              hideTrigger
            />
          );
        })()}
        </>
      )}

      {/* Selected Contract In-Place Details Workspace */}
      {selectedContract && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setSelectedContractId('')}
              className="btn btn-secondary btn-sm"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Contracts</span>
            </button>
            <div className="flex items-center gap-2 text-2xs font-semibold uppercase tracking-wider text-ink-3">
              <span>Printing Contract</span>
              <span>·</span>
              <span className="font-mono text-ink text-ink-2">{selectedContract.contractNumber}</span>
              <span className="rounded-md border border-hairline bg-paper-subtle px-2 py-0.5 text-[10px] font-bold uppercase text-ink-2 dark:border-white/10 dark:bg-paper/5">
                {selectedContract.status}
              </span>
            </div>
          </div>

          <div className="kpi-strip">
            <MetricTile
              compact
              label="Total Contract Value"
              value={formatCurrency(selectedContract.totalPrepaidAmount, currency)}
              hint={`${selectedContract.academicYear} Academic Year`}
              tone="blue"
            />
            <MetricTile
              compact
              label="Funded / Allocated"
              value={formatCurrency(selectedContract.allocatedAmount ?? 0, currency)}
              hint={
                selectedContract.totalPrepaidAmount > 0
                  ? `${Math.min(100, Math.round(((selectedContract.allocatedAmount ?? 0) / selectedContract.totalPrepaidAmount) * 100))}% funded`
                  : '0% funded'
              }
              tone="emerald"
            />
            <MetricTile
              compact
              label="Remaining Balance"
              value={formatCurrency(selectedContract.remainingBalance, currency)}
              hint="Available for assessments"
              tone="amber"
            />
            <MetricTile
              compact
              label="Assessments Progress"
              value={`${selectedContract.assessments.filter(a => a.status === 'completed').length} / ${selectedContract.assessments.length}`}
              hint={`${selectedContract.startDate} to ${selectedContract.endDate}`}
              tone="neutral"
            />
          </div>

        <div className="register-shell">
          <div className="surface-header flex-col items-stretch justify-between gap-4 p-4 min-[600px]:flex-row min-[600px]:items-center min-[600px]:p-5">
            <div>
              <div className="text-2xs font-mono font-bold text-ink-3">
                {selectedContract.contractNumber} · {selectedContract.academicYear} Academic Year · {selectedContract.startDate} to {selectedContract.endDate}
              </div>
              <h3 className="text-base font-bold text-ink-heading mt-0.5">
                {customerById.get(String(selectedContract.schoolCustomerId))?.companyName} — Dated Assessment & Profit Schedule
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 min-[600px]:gap-3">
              <button
                type="button"
                onClick={() => setSendContractOpen(true)}
                className="btn btn-primary btn-sm"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send Contract</span>
              </button>
              {canReadContracts && (
                <button
                  type="button"
                  onClick={() => openContractPreview(selectedContract)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-hairline-strong border-hairline bg-paper bg-paper-inset text-ink-2 hover:bg-paper-subtle hover:bg-paper-inset text-xs font-semibold transition-colors"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Preview Contract</span>
                </button>
              )}

              <SendDocumentModal
                open={sendContractOpen}
                onClose={() => setSendContractOpen(false)}
                document={(() => {
                  const school = customerById.get(String(selectedContract.schoolCustomerId));
                  return {
                    documentType: 'Printing Contract',
                    documentNumber: selectedContract.contractNumber,
                    title: selectedContract.title || `${selectedContract.academicYear} Academic Year`,
                    documentKind: 'contract',
                    documentId: Number.isFinite(Number(selectedContract.id)) && Number(selectedContract.id) > 0 ? Number(selectedContract.id) : undefined,
                    customerId: selectedContract.schoolCustomerId,
                    sourceModule: 'contracts_workspace',
                    recipientName: school?.companyName || undefined,
                    recipientEmail: school?.email || '',
                    recipientPhone: school?.phone || '',
                    amountLabel: formatCurrency(selectedContract.totalPrepaidAmount, currency),
                    statusLabel: selectedContract.status,
                    dateLabel: `${selectedContract.startDate} to ${selectedContract.endDate}`,
                    summaryText: `Academic Year: ${selectedContract.academicYear}\nAgreed Assessments: ${selectedContract.totalAssessments ?? 0}\nRemaining Prepaid Balance: ${formatCurrency(selectedContract.remainingBalance ?? 0, currency)}`,
                  };
                })()}
              />

              {/* Activation checklist: Customer signature (= approval) / Funded. */}
              {selectedContract.status === 'draft' && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-hairline-strong bg-paper-subtle px-3 py-1.5 text-2xs font-sans border-hairline bg-paper-inset">
                  <span
                    className={
                      selectedContract.customerAcceptanceId || selectedContract.customerSignedAt
                        ? 'text-success font-bold'
                        : 'text-ink-3'
                    }
                  >
                    {selectedContract.customerSignedAt
                      ? '✔ Customer signed (approved)'
                      : selectedContract.customerAcceptanceId
                        ? '✔ Accepted'
                        : '○ Awaiting customer signature'}
                  </span>
                  <span className="text-ink-2">·</span>
                  <span
                    className={
                      (selectedContract.allocatedAmount ?? 0) >= selectedContract.totalPrepaidAmount
                        ? 'text-success font-bold'
                        : 'text-ink-3'
                    }
                  >
                    {(selectedContract.allocatedAmount ?? 0) >= selectedContract.totalPrepaidAmount
                      ? '✔ Funded'
                      : '○ Not funded'}
                  </span>
                  <span className="text-ink-2">·</span>
                  <span className={selectedContract.customerSignedAt ? 'text-success font-bold' : 'text-ink-3'}>
                    {selectedContract.customerSignedAt ? '✔ Approved by signature' : '○ Approval on signature'}
                  </span>
                  {canManageContracts && (
                    <>
                      {(selectedContract.allocatedAmount ?? 0) < selectedContract.totalPrepaidAmount && (
                        <button
                          type="button"
                          onClick={() => setActiveModal({ type: 'fund', contractId: selectedContract.id })}
                          className="ml-1 inline-flex min-h-8 items-center rounded bg-success px-2.5 text-2xs font-bold text-white hover:bg-success"
                        >
                          Allocate
                        </button>
                      )}
                      {!selectedContract.customerSignedAt && (
                        <button
                          type="button"
                          onClick={() => setActiveModal({ type: 'sign', contractId: selectedContract.id })}
                          className="inline-flex min-h-8 items-center rounded bg-brand-600 px-2.5 text-2xs font-bold text-white hover:bg-brand-500"
                        >
                          Request Customer Signature
                        </button>
                      )}
                      {(selectedContract.customerAcceptanceId || selectedContract.customerSignedAt) &&
                        (selectedContract.allocatedAmount ?? 0) >= selectedContract.totalPrepaidAmount && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await activatePrintingContract(
                                  selectedContract.id,
                                  `activate-${selectedContract.id}-${Date.now()}`
                                );
                                triggerShortcutNotice(`Activated ${selectedContract.contractNumber}`);
                              } catch (err: any) {
                                triggerShortcutNotice(
                                  contractMutationErrorMessage(err, 'Could not activate contract'),
                                  'error'
                                );
                              }
                            }}
                            className="inline-flex min-h-8 items-center rounded bg-success px-2.5 text-2xs font-bold text-white hover:bg-success"
                          >
                            Activate Contract
                          </button>
                        )}
                    </>
                  )}
                </div>
              )}

              {canUploadAttachment && (
                <button
                  type="button"
                  onClick={() => setIsAttachModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-hairline-strong border-hairline bg-paper bg-paper-inset text-ink-2 hover:bg-paper-subtle hover:bg-paper-inset text-xs font-semibold transition-colors"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  <span>Attach Contract File</span>
                </button>
              )}

              {!selectedContract.depositInvoiceId && !selectedContract.depositBackendInvoiceId ? (
                canInvoice && (
                  <button
                    type="button"
                    disabled={contractActionBusy}
                    onClick={() => handleGenerateRetainerInvoice(selectedContract)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-success hover:bg-success disabled:opacity-50 text-white text-xs font-bold shadow-xs transition-all"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{contractActionBusy ? 'Generating...' : 'Generate Retainer Invoice'}</span>
                  </button>
                )
              ) : (
                <div className="inline-flex items-center gap-2">
                  {selectedContract.depositInvoiceNumber && (
                    <RecordNumberLink
                      number={selectedContract.depositInvoiceNumber}
                      showIcon
                      title={`Open invoice list and highlight ${selectedContract.depositInvoiceNumber}`}
                      onClick={() => {
                        openInvoiceRecord({
                          invoiceId: selectedContract.depositBackendInvoiceId,
                          invoiceNumber: selectedContract.depositInvoiceNumber,
                          tab: 'invoices',
                          mode: 'highlight',
                        });
                        setCurrentView('invoices');
                      }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      openLinkedInvoiceByRef({
                        invoiceId: selectedContract.depositInvoiceId,
                        backendInvoiceId: selectedContract.depositBackendInvoiceId,
                        invoiceNumber: selectedContract.depositInvoiceNumber,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-brand-300 border-brand-800 bg-brand-50 bg-brand-950/40 text-brand-700 text-brand-300 hover:bg-brand-100 text-xs font-semibold transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Preview Retainer PDF</span>
                  </button>
                </div>
              )}

              <div className="flex w-full items-center gap-6 font-mono min-[600px]:ml-2 min-[600px]:w-auto">
                <div className="text-left min-[600px]:text-right">
                  <div className="text-2xs text-ink-3 uppercase font-sans font-bold">
                    Remaining Prepaid Fund
                  </div>
                  <div className="text-lg font-bold text-brand-600 text-brand-400 tabular-nums">
                    {formatCurrency(selectedContract.remainingBalance, currency)}{' '}
                    <span className="text-xs font-normal text-ink-4">
                      / {formatCurrency(selectedContract.totalPrepaidAmount, currency)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Drawdown Progress Bar */}
          <div className="px-4 py-1.5 min-[600px]:px-5 bg-paper-subtle bg-paper-inset border-b border-hairline">
            {selectedContract.creditBalance && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-xs text-warning">
                <span>
                  All assessments completed but{' '}
                  <strong className="font-mono">
                    {formatCurrency(selectedContract.remainingBalance, currency)}
                  </strong>{' '}
                  of the retainer is unallocated. Refund it to the school or renew the contract.
                </span>
                {canManageContracts && (
                  <span className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveModal({ type: 'cancel', contractId: selectedContract.id })}
                      className="inline-flex min-h-8 items-center rounded bg-warning px-2.5 text-2xs font-bold text-white hover:bg-warning"
                    >
                      Refund
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveModal({ type: 'renew', contractId: selectedContract.id })}
                      className="inline-flex min-h-8 items-center rounded bg-brand-600 px-2.5 text-2xs font-bold text-white hover:bg-brand-500"
                    >
                      Renew
                    </button>
                  </span>
                )}
              </div>
            )}
            <div className="flex justify-between text-2xs font-medium text-ink-2 text-ink-3 mb-1">
              <span>
                Assessments Completed: {selectedContract.completedAssessments} of{' '}
                {selectedContract.totalAssessments}
              </span>
              <span className="font-mono tabular-nums">
                {Math.round(
                  ((selectedContract.totalPrepaidAmount - selectedContract.remainingBalance) /
                    (selectedContract.totalPrepaidAmount || 1)) *
                    100
                )}
                % Consumed
              </span>
            </div>
            <div
              className="w-full h-2 bg-paper-inset rounded overflow-hidden"
              role="progressbar"
              aria-label="Retainer consumed"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(
                Math.min(
                  100,
                  ((selectedContract.totalPrepaidAmount - selectedContract.remainingBalance) /
                    (selectedContract.totalPrepaidAmount || 1)) *
                    100
                )
              )}
            >
              <div
                className="h-full bg-success transition-all duration-300"
                style={{
                  width: `${Math.min(
                    100,
                    ((selectedContract.totalPrepaidAmount - selectedContract.remainingBalance) /
                      (selectedContract.totalPrepaidAmount || 1)) *
                      100
                  )}%`,
                }}
              />
            </div>
          </div>

          {/* Milestones Table / Mobile Cards */}
          {isCompactCardLayout ? (
            <div className="p-3">
              {selectedContract.assessments.length === 0 ? (
                <div className="py-10 text-center font-sans text-ink-3">
                  No assessments scheduled for this contract yet.
                </div>
              ) : (
                <div className="compact-txn-list">
                  {selectedContract.assessments.map(milestone => {
                    const actuals = getAssessmentActualStats(
                      selectedContract.id,
                      milestone.assessmentNumber
                    );
                    const usedCost =
                      actuals.papersCount > 0 ? actuals.totalCost : milestone.totalCost || 0;
                    const usedSheets =
                      actuals.papersCount > 0 ? actuals.sheets : milestone.estimatedSheets || 0;
                    const usedImps =
                      actuals.papersCount > 0
                        ? actuals.impressions
                        : milestone.estimatedImpressions || 0;
                    const profit = Math.round((milestone.agreedAmount - usedCost) * 100) / 100;
                    const marginPct =
                      milestone.agreedAmount > 0 ? (profit / milestone.agreedAmount) * 100 : 0;
                    const isCompleted = milestone.status === 'completed';

                    return (
                      <CompactTransactionCard
                        key={milestone.assessmentNumber}
                        onContextMenu={e => {
                          e.preventDefault();
                          setMilestoneContextMenu({ x: e.clientX, y: e.clientY, contract: selectedContract, milestone, profit });
                        }}
                        primaryId={`#${milestone.assessmentNumber}`}
                        badge={
                          <CompactStatusPill tone={isCompleted ? 'paid' : 'open'}>
                            {isCompleted ? 'Deducted' : 'Pending'}
                          </CompactStatusPill>
                        }
                        amount={formatCurrency(milestone.agreedAmount, currency)}
                        amountTone={isCompleted ? 'paid' : 'open'}
                        subtitle={milestone.label}
                        meta={
                          <CompactTxnMeta
                            items={[
                              formatCompactTxnDate(milestone.scheduledDate),
                              milestone.completedDate ? `Done ${milestone.completedDate}` : null,
                              `Mat. Cost ${formatCurrency(usedCost, currency)}`,
                              `Est. Profit ${formatCurrency(profit, currency)} (${marginPct.toFixed(1)}%)`,
                              `Usage ${usedSheets.toLocaleString()} sh · ${usedImps.toLocaleString()} imp`,
                              milestone.linkedInvoiceNumber ? (
                                <RecordNumberLink
                                  number={milestone.linkedInvoiceNumber}
                                  showIcon
                                  onClick={() => {
                                    openInvoiceRecord({
                                      invoiceId: milestone.backendInvoiceId,
                                      invoiceNumber: milestone.linkedInvoiceNumber,
                                      tab: 'invoices',
                                      mode: 'highlight',
                                    });
                                    setCurrentView('invoices');
                                  }}
                                />
                              ) : null,
                            ]}
                          />
                        }
                        actions={renderMilestoneActions(
                          selectedContract,
                          milestone,
                          profit,
                          canInvoice,
                          defaultPaperId,
                          defaultTonerId
                        )}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>ASSESSMENT MILESTONE</th>
                  <th>SCHEDULED DATE</th>
                  <th className="numeric-cell">PAPER + TONER CALCULATION</th>
                  <th className="numeric-cell">AGREED AMOUNT</th>
                  <th className="numeric-cell">ASSESSMENT PROFIT</th>
                  <th className="text-center">STATUS</th>
                  <th className="text-right">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {selectedContract.assessments.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center font-sans text-ink-3">
                      No assessments scheduled for this contract yet.
                    </td>
                  </tr>
                ) : (
                  selectedContract.assessments.map(milestone => {
                  const actuals = getAssessmentActualStats(
                    selectedContract.id,
                    milestone.assessmentNumber
                  );
                  const usedCost =
                    actuals.papersCount > 0 ? actuals.totalCost : milestone.totalCost || 0;
                  const usedSheets =
                    actuals.papersCount > 0 ? actuals.sheets : milestone.estimatedSheets || 0;
                  const usedImps =
                    actuals.papersCount > 0
                      ? actuals.impressions
                      : milestone.estimatedImpressions || 0;
                  const usedPaperCost =
                    actuals.papersCount > 0 ? actuals.paperCost : milestone.paperCost || 0;
                  const usedTonerCost =
                    actuals.papersCount > 0 ? actuals.tonerCost : milestone.tonerCost || 0;
                  const profit = Math.round((milestone.agreedAmount - usedCost) * 100) / 100;
                  const marginPct =
                    milestone.agreedAmount > 0 ? (profit / milestone.agreedAmount) * 100 : 0;

                  return (
                    <tr
                      key={milestone.assessmentNumber}
                      onContextMenu={e => {
                        e.preventDefault();
                        setMilestoneContextMenu({ x: e.clientX, y: e.clientY, contract: selectedContract, milestone, profit });
                      }}
                    >
                      <td className="font-bold text-ink-3">
                        #{milestone.assessmentNumber}
                      </td>
                      <td className="font-sans">
                        <div className="font-semibold text-ink-heading">
                          {milestone.label}
                        </div>
                        {milestone.examBatchNote && (
                          <div className="text-2xs text-ink-3 mt-0.5">
                            {milestone.examBatchNote}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap">
                        <div className="font-semibold text-ink-heading inline-flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-brand-600" />
                          <span>{milestone.scheduledDate}</span>
                        </div>
                        {milestone.completedDate && (
                          <div className="text-2xs text-success">
                            Completed: {milestone.completedDate}
                          </div>
                        )}
                      </td>
                      <td className="text-right tabular-nums text-warning">
                        <div className="flex items-baseline justify-end gap-1.5 whitespace-nowrap">
                          {actuals.papersCount > 0 && (
                            <span className="text-2xs font-medium text-brand-600 dark:text-brand-400 font-sans">
                              Actual from {actuals.papersCount} linked exam job(s) ·
                            </span>
                          )}
                          <span className="font-bold">{formatCurrency(usedCost, currency)}</span>
                        </div>
                        <div className="text-2xs text-ink-3 whitespace-nowrap">
                          {usedSheets.toLocaleString()} shts ({formatCurrency(usedPaperCost, currency)}) ·{' '}
                          {usedImps.toLocaleString()} imp ({formatCurrency(usedTonerCost, currency)})
                        </div>
                      </td>
                      <td className="text-right font-bold tabular-nums text-ink-heading">
                        {formatCurrency(milestone.agreedAmount, currency)}
                      </td>
                      <td className="text-right font-bold tabular-nums">
                        <div
                          className={
                            profit >= 0
                              ? 'text-success text-success'
                              : 'text-danger text-danger'
                          }
                        >
                          {formatCurrency(profit, currency)}
                        </div>
                        <div className="text-2xs text-ink-3">
                          {marginPct.toFixed(1)}% margin
                        </div>
                      </td>
                      <td className="text-center font-sans text-2xs">
                        {milestone.status === 'completed' ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-success">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Deducted
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-semibold text-warning">
                            <Clock className="w-3.5 h-3.5" /> Pending
                          </span>
                        )}
                        {milestone.completionReceiptNumber && (
                          <div className="mt-0.5 font-mono text-[11px] font-semibold text-success">
                            {milestone.completionReceiptNumber}
                          </div>
                        )}
                        {(milestone.wasteSheets || milestone.wastePages) ? (
                          <div className="mt-0.5 font-mono text-[10px] text-ink-3">
                            Waste: {milestone.wasteSheets || 0} sh · {milestone.wastePages || 0} pp
                          </div>
                        ) : null}
                        {milestone.linkedInvoiceNumber && (
                          <div className="mt-0.5">
                            <RecordNumberLink
                              number={milestone.linkedInvoiceNumber}
                              showIcon
                              onClick={() => {
                                openInvoiceRecord({
                                  invoiceId: milestone.backendInvoiceId,
                                  invoiceNumber: milestone.linkedInvoiceNumber,
                                  tab: 'invoices',
                                  mode: 'highlight',
                                });
                                setCurrentView('invoices');
                              }}
                            />
                          </div>
                        )}
                      </td>
                      <td className="text-right font-sans">
                        {renderMilestoneActions(selectedContract, milestone, profit, canInvoice, defaultPaperId, defaultTonerId)}
                      </td>
                    </tr>
                  );
                  })
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>

        {/* Customer Advance Funding & Allocations Ledger */}
        {selectedContract.backendId && (
          <div className="register-shell">
            <div className="surface-header flex-col items-stretch justify-between gap-3 p-4 min-[600px]:flex-row min-[600px]:items-center">
              <div>
                <h3 className="text-sm font-bold text-ink-heading">
                  Customer Advance Funding &amp; Liability Ledger
                </h3>
                <p className="text-2xs text-ink-3 mt-0.5">
                  Source: {selectedContract.fundingSource === 'legacy_wallet'
                    ? 'Legacy Customer Wallet (GL 2310 → GL 2300)'
                    : 'Customer Advances (GL 2320 → GL 2300)'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!selectedContract.backendId) return;
                  setLoadingAdvanceAllocations(true);
                  printingApi
                    .listContractAdvanceAllocations(selectedContract.backendId)
                    .then(rows => setContractAdvanceAllocations(Array.isArray(rows) ? rows : []))
                    .catch(() => setContractAdvanceAllocations([]))
                    .finally(() => setLoadingAdvanceAllocations(false));
                }}
                className="btn btn-secondary btn-sm"
              >
                {loadingAdvanceAllocations ? 'Loading…' : 'Load Advance Ledger'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4 lg:grid-cols-7 text-xs border-b border-hairline">
              <div>
                <div className="text-2xs text-ink-3">Agreed Value</div>
                <div className="font-mono font-bold text-ink-heading">
                  {formatCurrency(selectedContract.totalPrepaidAmount, currency)}
                </div>
              </div>
              <div>
                <div className="text-2xs text-ink-3">Allocated</div>
                <div className="font-mono font-bold text-success">
                  {formatCurrency(selectedContract.allocatedAmount ?? 0, currency)}
                </div>
              </div>
              <div>
                <div className="text-2xs text-ink-3">Top-Ups</div>
                <div className="font-mono font-semibold text-ink-heading">
                  {formatCurrency(selectedContract.topUpAmount ?? 0, currency)}
                </div>
              </div>
              <div>
                <div className="text-2xs text-ink-3">Consumed</div>
                <div className="font-mono font-semibold text-ink-heading">
                  {formatCurrency(
                    Math.max(
                      0,
                      selectedContract.totalPrepaidAmount -
                        selectedContract.remainingBalance -
                        (selectedContract.releasedToAdvanceAmount ?? 0) -
                        (selectedContract.forfeitedAmount ?? 0)
                    ),
                    currency
                  )}
                </div>
              </div>
              <div>
                <div className="text-2xs text-ink-3">Unearned Liability</div>
                <div className="font-mono font-bold text-amber-600 dark:text-amber-400">
                  {formatCurrency(selectedContract.remainingBalance, currency)}
                </div>
              </div>
              <div>
                <div className="text-2xs text-ink-3">Released / Forfeited</div>
                <div className="font-mono font-semibold text-ink-heading">
                  {formatCurrency(
                    (selectedContract.releasedToAdvanceAmount ?? 0) + (selectedContract.forfeitedAmount ?? 0),
                    currency
                  )}
                </div>
              </div>
              <div>
                <div className="text-2xs text-ink-3">Funding Shortfall</div>
                <div className="font-mono font-bold text-ink-heading">
                  {formatCurrency(
                    Math.max(0, selectedContract.totalPrepaidAmount - (selectedContract.allocatedAmount ?? 0)),
                    currency
                  )}
                </div>
              </div>
            </div>
            {contractAdvanceAllocations.length > 0 && (
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Advance Receipt</th>
                      <th>Type</th>
                      <th>Journal</th>
                      <th className="text-right">Amount</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contractAdvanceAllocations.map((al: any) => (
                      <tr key={al.id}>
                        <td className="text-2xs">{String(al.createdAt || '').slice(0, 10)}</td>
                        <td>
                          <RecordNumberLink
                            number={al.advanceNumber}
                            onClick={() => {
                              openAdvanceRecord({ recordId: al.advanceId, recordNumber: al.advanceNumber });
                              setCurrentView('customer-advances');
                            }}
                          />
                        </td>
                        <td className="text-2xs">{al.entryType === 'reversal' ? 'Reversal' : 'Allocation'}</td>
                        <td>
                          {al.journalEntryNumber || al.journalTxnId ? (
                            <RecordNumberLink
                              number={al.journalEntryNumber || `JE-${al.journalTxnId}`}
                              onClick={() => {
                                if (al.journalTxnId) {
                                  openJournalRecord({
                                    recordId: al.journalTxnId,
                                    recordNumber: al.journalEntryNumber || undefined,
                                  });
                                  setCurrentView('accounts');
                                }
                              }}
                            />
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="text-right font-mono font-semibold">
                          {formatCurrency(al.amount, currency)}
                        </td>
                        <td className="text-2xs text-ink-3">{al.reason || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        </div>
      )}

      {milestoneContextMenu &&
        (() => {
          const ctx = buildContractActionContext(milestoneContextMenu.milestone, null);
          const resolved = resolveActions(
            buildMilestoneActionDefs(
              milestoneContextMenu.contract,
              milestoneContextMenu.milestone,
              milestoneContextMenu.profit,
              canInvoice,
              defaultPaperId,
              defaultTonerId
            ),
            ctx
          );
          if (resolved.length === 0) return null;
          return (
            <AdvancedActionsMenu<any>
              label={`Actions for Assessment #${milestoneContextMenu.milestone.assessmentNumber}`}
              actions={resolved}
              executionContext={ctx}
              idempotencyRecordKey={milestoneContextMenu.milestone.id || milestoneContextMenu.milestone.assessmentNumber}
              notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
              contextPoint={{ x: milestoneContextMenu.x, y: milestoneContextMenu.y }}
              onContextClose={() => setMilestoneContextMenu(null)}
              hideTrigger
            />
          );
        })()}

      <NewContractModal
        open={isNewContractOpen}
        onClose={() => setIsNewContractOpen(false)}
        onOpenCreated={(created: any) => setSelectedContractId(created.id)}
        onPreviewContract={(created: any) => openContractPreview(created)}
      />

      {editTarget && <EditAssessmentModal target={editTarget} onClose={() => setEditTarget(null)} />}

      {deductionTarget && (
        <CompleteAssessmentModal
          target={deductionTarget}
          contract={printingContracts.find(c => c.id === deductionTarget.contractId)}
          onClose={() => setDeductionTarget(null)}
          onCompletedReceipt={(updatedContract, completedAssessmentNumber, meta) => {
            const baseContract =
              updatedContract ||
              printingContracts.find(c => c.id === deductionTarget.contractId);
            if (!baseContract) return;
            const completedMilestone =
              baseContract.assessments.find(a => a.assessmentNumber === completedAssessmentNumber) || {
                ...deductionTarget.milestone,
                status: 'completed' as const,
                completedDate: new Date().toISOString().split('T')[0],
                completionReceiptNumber: formatCompletionReceiptNumber(
                  baseContract.contractNumber,
                  completedAssessmentNumber
                ),
                actualPagesPerLearner: meta.actualPagesPerLearner,
                actualSheetsPerLearner: meta.actualSheetsPerLearner,
                wasteSheets: meta.wastageSheets,
                wastePages: meta.wastagePrintedPages,
                examBatchNote: meta.examBatchNote || undefined,
              };
            void openReceiptPreview(baseContract, completedMilestone);
          }}
        />
      )}
      {isAttachModalOpen && selectedContract && (
        <AttachContractModal contract={selectedContract} onClose={() => setIsAttachModalOpen(false)} />
      )}

      {/* Contract action modals (ERP-grade) */}
      {activeModal?.type === 'amend' && activeContract && (
        <AmendContractModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'add' && activeContract && (
        <AddAssessmentModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'remove' && activeContract && (
        <RemoveAssessmentModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'fund' && activeContract && (
        <FundContractModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'cancel' && activeContract && (
        <CancelContractModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'topup' && activeContract && (
        <TopUpContractModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'renew' && activeContract && (
        <RenewContractModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'acceptance' && activeContract && (
        <RecordAcceptanceModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'void' && activeContract && (
        <VoidContractModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'amendments' && activeContract && (
        <AmendmentsModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'sign' && activeContract && (
        <SignContractModal contract={activeContract} onClose={() => setActiveModal(null)} />
      )}
      {activeModal?.type === 'reconciliation' && (
        <ReconciliationView onClose={() => setActiveModal(null)} />
      )}
      {activeContract &&
        activeModal &&
        (activeModal.type === 'financials' ||
          activeModal.type === 'wallet' ||
          activeModal.type === 'history' ||
          activeModal.type === 'progress') && (
          <ContractInfoModal
            mode={activeModal.type}
            contract={activeContract}
            onClose={() => setActiveModal(null)}
          />
        )}
    </PageShell>
  );
};
